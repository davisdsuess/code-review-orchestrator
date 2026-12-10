import { query as sdkQuery } from '@anthropic-ai/claude-agent-sdk';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { createCodeToolsServer, READ_FILE_NUMBERED, CODE_TOOLS_SERVER } from './tools/line-numbered-file.js';
import { subagents, AGENT_NAMES } from './agents/index.js';
import { buildMcpServersConfig, GITHUB_READ_TOOLS, ESLINT_TOOLS } from './config/mcp.config.js';
import { buildOrchestratorPrompt, UNAVAILABLE_MARKER } from './prompts/index.js';
import { ReviewReportSchema, ReviewReportJSONSchema } from './types/report-types.js';
import type { ReviewReport } from './types/report-types.js';
import { RateLimiter, globalRateLimiter } from './utils/rate-limiter.js';
import type { RateLimiterConfig } from './utils/rate-limiter.js';
import { ReviewError, ErrorCodes, withRetry, withTimeout, formatError } from './utils/error-handler.js';
import { logger, logReviewStart, logReviewComplete, logReviewError } from './utils/logger.js';
import { summarizeToolInput } from './trace.js';
import type { TraceEvent, RunStats } from './trace.js';

/** The SDK's query function; injectable so tests can replay a scripted message stream. */
export type QueryFn = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => AsyncIterable<SDKMessage>;

/**
 * Orchestrator configuration options
 */
export interface OrchestratorOptions {
  /** Claude model for the orchestrator; subagents inherit it. Default: process.env.ANTHROPIC_MODEL. */
  model?: string;
  /** Folder that contains .claude/skills/. Default: process.env.PROJECT_ROOT, else cwd. */
  projectRoot?: string;
  /** Upper bound on agent turns for one review. */
  maxTurns?: number;
  /** Hard spending cap for one review attempt (USD). Default: MAX_BUDGET_USD or 3. */
  maxBudgetUsd?: number;
  /** Wall-clock limit for one review attempt. */
  timeoutMs?: number;
  /** Total attempts for transient failures (1 = no retry). */
  maxAttempts?: number;
  /** Base delay between attempts; doubles each time (plus jitter). */
  retryDelayMs?: number;
  /** Rate limits; a private limiter is created when given, else the global one is used. */
  rateLimits?: Partial<RateLimiterConfig>;
  /** Token estimate per review, charged against the rate limiter before the run. */
  estimatedTokensPerReview?: number;
  /** Environment used for MCP tokens and defaults (tests pass their own). */
  env?: NodeJS.ProcessEnv;
  /** Replaces the SDK query function (tests). */
  queryFn?: QueryFn;
}

/** Everything observed during the last review, for logs and the execution trace. */
export interface ReviewRun {
  trace: TraceEvent[];
  stats?: RunStats;
  attempts: number;
  /** Subagents that were spawned at least once. */
  spawnedAgents: string[];
  warnings: string[];
}

/** Tools the session may use. Everything else is denied (permissionMode 'dontAsk'). */
export const ALLOWED_TOOLS: readonly string[] = ['Task', 'Skill', ...GITHUB_READ_TOOLS, ...ESLINT_TOOLS, READ_FILE_NUMBERED];
/** Belt and braces: never allow side effects, even if a setting file would. */
export const DISALLOWED_TOOLS: readonly string[] = ['Bash', 'Write', 'Edit', 'NotebookEdit', 'WebFetch', 'WebSearch'];


/**
 * Main Code Review Orchestrator
 * Coordinates subagents to analyze pull requests and generate comprehensive reports
 */
export class CodeReviewOrchestrator {
  readonly model: string;
  readonly projectRoot: string;
  readonly maxTurns: number;
  readonly maxBudgetUsd: number;
  readonly timeoutMs: number;
  readonly maxAttempts: number;
  readonly retryDelayMs: number;
  readonly estimatedTokensPerReview: number;
  readonly rateLimiter: RateLimiter;
  private readonly env: NodeJS.ProcessEnv;
  private readonly queryFn: QueryFn;
  /** Details of the most recent reviewPullRequest call. */
  lastRun: ReviewRun = { trace: [], attempts: 0, spawnedAgents: [], warnings: [] };

  constructor(options: OrchestratorOptions = {}) {
    this.env = options.env ?? process.env;
    const model = options.model ?? this.env.ANTHROPIC_MODEL;
    if (!model) {
      throw new ReviewError(
        'ANTHROPIC_MODEL is not set. Add it to .env, e.g. ANTHROPIC_MODEL=claude-sonnet-4-6.',
        ErrorCodes.INVALID_CONFIG
      );
    }
    this.model = model;
    this.projectRoot = options.projectRoot ?? this.env.PROJECT_ROOT ?? process.cwd();
    this.maxTurns = options.maxTurns ?? 60;
    this.maxBudgetUsd = options.maxBudgetUsd ?? Number(this.env.MAX_BUDGET_USD ?? 3);
    this.timeoutMs = options.timeoutMs ?? 15 * 60_000;
    this.maxAttempts = options.maxAttempts ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 2000;
    this.estimatedTokensPerReview = options.estimatedTokensPerReview ?? 60_000;
    this.rateLimiter = options.rateLimits ? new RateLimiter(options.rateLimits) : globalRateLimiter;
    this.queryFn = options.queryFn ?? (sdkQuery as unknown as QueryFn);
  }

  /** SDK options for one review. Exposed for tests and documentation. */
  buildQueryOptions(abortController?: AbortController): Options {
    return {
      model: this.model,
      cwd: this.projectRoot,
      // Load .claude/skills/ from the project so subagents can invoke Skills.
      settingSources: ['project'],
      agents: subagents,
      mcpServers: { ...buildMcpServersConfig(this.env), [CODE_TOOLS_SERVER]: createCodeToolsServer(this.env) },
      allowedTools: [...ALLOWED_TOOLS],
      disallowedTools: [...DISALLOWED_TOOLS],
      // Automated CI use: never prompt. Anything not in allowedTools is denied.
      permissionMode: 'dontAsk',
      maxTurns: this.maxTurns,
      maxBudgetUsd: this.maxBudgetUsd,
      outputFormat: { type: 'json_schema', schema: ReviewReportJSONSchema },
      abortController,
      env: childProcessEnv(this.env),
      stderr: (data: string) => logger.debug('claude-code stderr', { data: data.trim().slice(0, 500) })
    };
  }

  /**
   * Review a pull request using parallel subagent analysis
   * @param owner - Repository owner
   * @param repo - Repository name
   * @param prNumber - Pull request number
   * @returns Complete review report
   */
  async reviewPullRequest(
    owner: string,
    repo: string,
    prNumber: number
  ): Promise<ReviewReport> {
    if (!owner || !repo || !Number.isInteger(prNumber) || prNumber < 1) {
      throw new ReviewError(
        `Invalid pull request reference ${owner}/${repo}#${prNumber}`,
        ErrorCodes.VALIDATION_FAILED
      );
    }

    const startedAt = Date.now();
    this.lastRun = { trace: [], attempts: 0, spawnedAgents: [], warnings: [] };
    logReviewStart(owner, repo, prNumber);

    await this.rateLimiter.acquire(this.estimatedTokensPerReview);
    let tokensUsed: number | undefined;
    try {
      const attempt = async (): Promise<ReviewReport> => {
        this.lastRun.attempts++;
        this.lastRun.trace = [];
        this.lastRun.spawnedAgents = [];
        const abortController = new AbortController();
        try {
          return await withTimeout(
            () => this.runOnce(owner, repo, prNumber, startedAt, abortController),
            this.timeoutMs,
            `Review of ${owner}/${repo}#${prNumber} exceeded ${Math.round(this.timeoutMs / 1000)} s`
          );
        } catch (error) {
          abortController.abort(); // stop the agent if the timeout fired first
          logger.warn('Review attempt failed', { attempt: this.lastRun.attempts, error: formatError(error) });
          throw error;
        }
      };

      const raw = await withRetry(attempt, this.maxAttempts, this.retryDelayMs);
      const report = finalizeReport(raw, {
        owner,
        repo,
        prNumber,
        durationMs: Date.now() - startedAt,
        model: this.model,
        spawnedAgents: this.lastRun.spawnedAgents
      });
      this.lastRun.warnings.push(...collectWarnings(report, this.lastRun.spawnedAgents));
      for (const w of this.lastRun.warnings) logger.warn(w);
      tokensUsed = this.lastRun.stats ? this.lastRun.stats.inputTokens + this.lastRun.stats.outputTokens : undefined;
      logReviewComplete(owner, repo, prNumber, report.summary.overallScore, report.metadata.duration);
      return report;
    } catch (error) {
      logReviewError(owner, repo, prNumber, error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      this.rateLimiter.release(tokensUsed);
    }
  }

  /** One attempt: run the agent session, record the trace, validate the structured output. */
  private async runOnce(
    owner: string,
    repo: string,
    prNumber: number,
    startedAt: number,
    abortController: AbortController
  ): Promise<ReviewReport> {
    const prompt = buildOrchestratorPrompt({ owner, repo, prNumber, projectRoot: this.projectRoot });
    const taskAgents = new Map<string, string>(); // Task tool_use id -> subagent name
    const byId = new Map<string, TraceEvent>();
    let structured: unknown;
    let initInfo: Pick<RunStats, 'mcpServers' | 'skillsAvailable' | 'agentsAvailable'> = {
      mcpServers: [], skillsAvailable: [], agentsAvailable: []
    };

    // Streaming input: required for in-process SDK MCP tools (read_file_numbered).
    // The input stream must stay open until the run ends: once it closes, the SDK
    // shuts the control channel after ~60 s and in-process tool calls fail with
    // "Stream closed" (seen in the first PR #3 run).
    const finished = deferred();
    abortController.signal.addEventListener('abort', () => finished.resolve());
    const input = promptStream(prompt, finished.promise);
    try {
    for await (const message of this.queryFn({ prompt: input, options: this.buildQueryOptions(abortController) })) {
      switch (message.type) {
        case 'system': {
          if (message.subtype === 'init') {
            initInfo = {
              mcpServers: message.mcp_servers,
              skillsAvailable: message.skills ?? [],
              agentsAvailable: message.agents ?? []
            };
            logger.info('Agent session started', {
              model: message.model,
              mcpServers: message.mcp_servers,
              skills: message.skills,
              agents: message.agents
            });
            const down = message.mcp_servers.filter(s => s.status !== 'connected');
            if (down.length > 0) {
              this.lastRun.warnings.push(`MCP server(s) not connected: ${down.map(s => `${s.name}=${s.status}`).join(', ')}`);
            }
          }
          break;
        }
        case 'assistant': {
          const actor = message.parent_tool_use_id
            ? taskAgents.get(message.parent_tool_use_id) ?? 'subagent'
            : 'orchestrator';
          for (const block of message.message.content) {
            if (block.type !== 'tool_use') continue;
            const event: TraceEvent = {
              atMs: Date.now() - startedAt,
              actor,
              tool: block.name,
              detail: summarizeToolInput(block.name, block.input),
              toolUseId: block.id
            };
            this.lastRun.trace.push(event);
            byId.set(block.id, event);
            if (block.name === 'Task') {
              const name = String((block.input as { subagent_type?: unknown }).subagent_type ?? 'subagent');
              taskAgents.set(block.id, name);
              if (!this.lastRun.spawnedAgents.includes(name)) this.lastRun.spawnedAgents.push(name);
              logger.info('Spawning subagent', { agent: name, task: event.detail });
            } else if (block.name === 'Skill') {
              logger.info('Skill invoked', { agent: actor, skill: event.detail });
            } else {
              logger.debug('Tool call', { agent: actor, tool: block.name, detail: event.detail });
            }
          }
          break;
        }
        case 'user': {
          const content = message.message.content;
          if (!Array.isArray(content)) break;
          for (const block of content) {
            if (block.type === 'tool_result' && block.is_error) {
              const event = byId.get(block.tool_use_id);
              const text = typeof block.content === 'string'
                ? block.content
                : JSON.stringify(block.content ?? '');
              if (event) event.error = text.slice(0, 300);
              logger.warn('Tool call returned an error', { tool: event?.tool, agent: event?.actor, error: text.slice(0, 300) });
            }
          }
          break;
        }
        case 'result': {
          const usage = message.usage as { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };
          this.lastRun.stats = {
            model: this.model,
            numTurns: message.num_turns,
            durationMs: message.duration_ms,
            costUsd: message.total_cost_usd,
            inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
            outputTokens: usage.output_tokens ?? 0,
            ...initInfo
          };
          finished.resolve(); // result received: let the input stream end
          if (message.subtype === 'success') {
            structured = message.structured_output;
          } else {
            const code = message.subtype === 'error_max_structured_output_retries'
              ? ErrorCodes.STRUCTURED_OUTPUT_FAILED
              : ErrorCodes.AGENT_FAILED;
            throw new ReviewError(
              `Agent run ended with ${message.subtype}: ${message.errors.join('; ') || 'no details'}`,
              code,
              { subtype: message.subtype, turns: message.num_turns, costUsd: message.total_cost_usd }
            );
          }
          break;
        }
        default:
          break;
      }
    }

    } finally {
      finished.resolve();
    }

    if (structured === undefined) {
      throw new ReviewError('The agent finished without a structured ReviewReport.', ErrorCodes.STRUCTURED_OUTPUT_FAILED);
    }
    const parsed = ReviewReportSchema.safeParse(structured);
    if (!parsed.success) {
      throw new ReviewError(
        `Structured output does not match ReviewReport: ${parsed.error.issues.slice(0, 5).map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
        ErrorCodes.STRUCTURED_OUTPUT_FAILED
      );
    }
    return parsed.data;
  }
}

/**
 * Environment for the Claude Code child process.
 *
 * When this tool itself runs inside a Claude Code session (an IDE terminal, a
 * CI agent), the parent's CLAUDECODE / CLAUDE_CODE_* session variables leak
 * into the child and make it authenticate as that session instead of with
 * ANTHROPIC_API_KEY (observed: HTTP 400 "This key was not found" from the
 * Vocareum gateway). Drop them; keep CLAUDE_CONFIG_DIR, which is a real setting.
 */
export function childProcessEnv(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (key === 'CLAUDE_CONFIG_DIR' || !/^CLAUDE/.test(key)) out[key] = value;
  }
  return out;
}

/** Yield the prompt as one streamed user message, then keep the stream open until `done`. */
async function* promptStream(text: string, done: Promise<void>): AsyncIterable<SDKUserMessage> {
  yield {
    type: 'user',
    message: { role: 'user', content: text },
    parent_tool_use_id: null,
    session_id: 'code-review'
  };
  await done;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}

/** Alias with the name used in the course instructions. */
export { CodeReviewOrchestrator as Orchestrator };

const isUnavailable = (summary: string): boolean => summary.startsWith(UNAVAILABLE_MARKER);

export interface FinalizeContext {
  owner: string;
  repo: string;
  prNumber: number;
  durationMs: number;
  model: string;
  spawnedAgents: string[];
}

/**
 * Make the report trustworthy where code can do better than the model:
 * the PR reference comes from the caller, the summary numbers are recomputed
 * from the findings, metadata is filled from the run, and missing analyses
 * become explicit recommendations.
 */
export function finalizeReport(report: ReviewReport, ctx: FinalizeContext): ReviewReport {
  const files = report.fileReviews;

  const fileScores: number[] = [];
  let criticalIssues = 0;
  let highPriorityTests = 0;
  let refactoringOpportunities = 0;
  const unavailable: { file: string; agent: string; reason: string }[] = [];

  for (const fr of files) {
    const qualityOk = !isUnavailable(fr.codeQuality.summary);
    const coverageOk = !isUnavailable(fr.testCoverage.summary);
    if (!qualityOk) unavailable.push({ file: fr.file, agent: 'code-quality-analyzer', reason: fr.codeQuality.summary });
    if (!coverageOk) unavailable.push({ file: fr.file, agent: 'test-coverage-analyzer', reason: fr.testCoverage.summary });
    if (isUnavailable(fr.refactorings.summary)) unavailable.push({ file: fr.file, agent: 'refactoring-suggester', reason: fr.refactorings.summary });

    criticalIssues += fr.codeQuality.issues.filter(i => i.severity === 'critical').length;
    highPriorityTests += fr.testCoverage.untestedPaths.filter(p => p.priority === 'critical' || p.priority === 'high').length;
    refactoringOpportunities += fr.refactorings.suggestions.length;

    // overallScore = code quality. Test gaps are reported separately (highPriorityTests,
    // per-file coverageEstimate): mixing them in would rate clean but untested code
    // (the clean-code fixture of PR #1 expects >= 85) like buggy code.
    // Analyses that did not run are left out instead of counting as 0.
    if (qualityOk) fileScores.push(fr.codeQuality.overallScore);
  }

  const overallScore = fileScores.length > 0
    ? Math.round(fileScores.reduce((a, b) => a + b, 0) / fileScores.length)
    : 0;

  const recommendations = [...report.recommendations];
  for (const u of unavailable) {
    recommendations.unshift({
      priority: 'high',
      category: 'review-incomplete',
      description: `${u.agent} could not analyze ${u.file} (${u.reason}). Re-run the review or check this file manually.`,
      files: [u.file]
    });
  }

  const agentVersions: Record<string, string> = { orchestrator: ctx.model };
  for (const name of AGENT_NAMES) {
    agentVersions[name] = ctx.spawnedAgents.includes(name) ? `inherit (${ctx.model})` : 'not spawned';
  }

  return {
    ...report,
    pullRequest: { owner: ctx.owner, repo: ctx.repo, number: ctx.prNumber },
    summary: {
      totalFiles: files.length,
      overallScore,
      criticalIssues,
      highPriorityTests,
      refactoringOpportunities
    },
    recommendations,
    metadata: {
      analyzedAt: new Date().toISOString(),
      duration: ctx.durationMs,
      agentVersions
    }
  };
}

/** Checks a reviewer can act on: missing subagents, missing files. */
export function collectWarnings(report: ReviewReport, spawnedAgents: string[]): string[] {
  const warnings: string[] = [];
  for (const name of AGENT_NAMES) {
    if (!spawnedAgents.includes(name)) warnings.push(`Subagent ${name} was never spawned; its results came from the orchestrator.`);
  }
  if (report.fileReviews.length === 0) warnings.push('The report contains no file reviews.');
  return warnings;
}
