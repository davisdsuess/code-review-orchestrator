import { describe, it, expect, vi } from 'vitest';
import type { Options, SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import {
  CodeReviewOrchestrator,
  finalizeReport,
  childProcessEnv,
  ALLOWED_TOOLS,
  DISALLOWED_TOOLS
} from '../src/orchestrator.js';
import type { QueryFn } from '../src/orchestrator.js';
import { subagents } from '../src/agents/index.js';
import { buildMcpServersConfig } from '../src/config/mcp.config.js';
import { buildOrchestratorPrompt } from '../src/prompts/index.js';
import { ReviewReportSchema, ReviewReportJSONSchema } from '../src/types/report-types.js';
import { ErrorCodes } from '../src/utils/error-handler.js';
import { sampleReport, codeQuality, testCoverage, refactorings } from './fixtures.js';

/**
 * Tests for CodeReviewOrchestrator
 *
 * The SDK's query() is replaced by a scripted message stream (queryFn), so no
 * API key, network or MCP server is needed. The real end-to-end runs are the
 * reports in reports/ (see README "Integration test").
 */

const ENV = { ANTHROPIC_MODEL: 'test-model', PROJECT_ROOT: '/tmp/project', GITHUB_TOKEN: 'ghp_test' };

const init = (): SDKMessage => ({
  type: 'system', subtype: 'init', apiKeySource: 'user', claude_code_version: 'x', cwd: '/tmp', tools: [],
  mcp_servers: [{ name: 'github', status: 'connected' }, { name: 'eslint', status: 'connected' }, { name: 'code', status: 'connected' }],
  model: 'test-model', permissionMode: 'dontAsk', slash_commands: [], output_style: 'default',
  skills: ['security-analysis', 'typescript-patterns'], agents: Object.keys(subagents), plugins: [],
  uuid: 'u0', session_id: 's'
} as unknown as SDKMessage);

const toolUse = (id: string, name: string, input: unknown, parent: string | null = null): SDKMessage => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', id, name, input }] },
  parent_tool_use_id: parent, uuid: `a-${id}`, session_id: 's'
} as unknown as SDKMessage);

const toolError = (id: string, text: string): SDKMessage => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, is_error: true, content: text }] },
  parent_tool_use_id: null, session_id: 's'
} as unknown as SDKMessage);

const success = (structured: unknown): SDKMessage => ({
  type: 'result', subtype: 'success', duration_ms: 1000, duration_api_ms: 900, is_error: false, num_turns: 6,
  result: '', total_cost_usd: 0.12, usage: { input_tokens: 1000, output_tokens: 200 }, modelUsage: {},
  permission_denials: [], structured_output: structured, uuid: 'r', session_id: 's'
} as unknown as SDKMessage);

/** A normal run: fetch PR, spawn the three subagents, one skill call, structured output. */
function happyStream(structured: unknown = sampleReport()): SDKMessage[] {
  return [
    init(),
    toolUse('t1', 'mcp__github__get_pull_request', { owner: 'udacity', repo: 'r', pull_number: 2 }),
    toolUse('t2', 'mcp__github__get_pull_request_files', { owner: 'udacity', repo: 'r', pull_number: 2 }),
    toolUse('task-cq', 'Task', { subagent_type: 'code-quality-analyzer', description: 'Quality of src/todo.ts', prompt: '...' }),
    toolUse('task-tc', 'Task', { subagent_type: 'test-coverage-analyzer', description: 'Coverage of src/todo.ts', prompt: '...' }),
    toolUse('task-rf', 'Task', { subagent_type: 'refactoring-suggester', description: 'Refactor src/todo.ts', prompt: '...' }),
    toolUse('s1', 'Skill', { skill: 'security-analysis' }, 'task-cq'),
    toolUse('f1', 'mcp__code__read_file_numbered', { path: 'src/todo.ts', ref: 'abc' }, 'task-tc'),
    success(structured)
  ];
}

/** queryFn that replays scripted streams (one per call) and records the call arguments. */
function scripted(...runs: SDKMessage[][]) {
  const calls: { prompt: unknown; options?: Options }[] = [];
  const fn: QueryFn = params => {
    calls.push(params);
    const msgs = runs[Math.min(calls.length - 1, runs.length - 1)] ?? [];
    return (async function* () { for (const m of msgs) yield m; })();
  };
  return { fn, calls };
}

const make = (queryFn: QueryFn, extra = {}) =>
  new CodeReviewOrchestrator({ env: ENV, queryFn, maxAttempts: 2, retryDelayMs: 1, rateLimits: { maxConcurrent: 5 }, ...extra });

describe('CodeReviewOrchestrator', () => {
  describe('Configuration', () => {
    it('should initialize with default options', () => {
      const o = make(scripted().fn);
      expect(o.model).toBe('test-model');           // from ANTHROPIC_MODEL, not hardcoded
      expect(o.projectRoot).toBe('/tmp/project');
      expect(o.maxTurns).toBeGreaterThanOrEqual(30);
      expect(o.maxAttempts).toBe(2);
    });

    it('fails fast without ANTHROPIC_MODEL', () => {
      expect(() => new CodeReviewOrchestrator({ env: {} })).toThrow(/ANTHROPIC_MODEL/);
    });

    it('should accept custom rate limit configuration', async () => {
      const o = make(scripted().fn, { rateLimits: { maxRequestsPerMinute: 7, maxTokensPerMinute: 5000, maxConcurrent: 1 } });
      await o.rateLimiter.acquire(1000);
      expect(o.rateLimiter.getStatus()).toMatchObject({ availableRequests: 6, availableTokens: 4000 });
    });

    it('builds SDK options: Task + MCP tools, three subagents, structured output, no prompts', () => {
      const opts = make(scripted().fn).buildQueryOptions();
      expect(opts.allowedTools).toEqual(expect.arrayContaining([
        'Task', 'Skill', 'mcp__github__get_pull_request', 'mcp__github__get_pull_request_files',
        'mcp__github__get_file_contents', 'mcp__eslint__lint-files', 'mcp__code__read_file_numbered'
      ]));
      expect(opts.disallowedTools).toEqual(expect.arrayContaining(['Bash', 'Write', 'Edit', 'WebFetch']));
      expect(Object.keys(opts.agents ?? {})).toEqual(['code-quality-analyzer', 'test-coverage-analyzer', 'refactoring-suggester']);
      expect(Object.keys(opts.mcpServers ?? {})).toEqual(['github', 'eslint', 'code']);
      expect(opts.outputFormat).toEqual({ type: 'json_schema', schema: ReviewReportJSONSchema });
      expect(opts.permissionMode).toBe('dontAsk');
      expect(opts.settingSources).toEqual(['project']);
      expect(opts.cwd).toBe('/tmp/project');
      expect(opts.model).toBe('test-model');
      expect(opts.maxBudgetUsd).toBeGreaterThan(0);
    });

    it('no allowed tool is also disallowed', () => {
      expect(ALLOWED_TOOLS.filter(t => DISALLOWED_TOOLS.includes(t))).toEqual([]);
    });
  });

  describe('Subagent definitions', () => {
    it.each(Object.entries(subagents))('%s inherits the model, has a description and the Skill tool', (_name, def) => {
      expect(def.model).toBe('inherit');
      expect(def.description.length).toBeGreaterThan(40);
      expect(def.tools).toContain('Skill');
      expect(def.tools).not.toEqual(expect.arrayContaining(['Bash']));
      expect(def.tools?.every(t => ALLOWED_TOOLS.includes(t))).toBe(true);
    });

    it('code-quality prompt names the skills, its focus and the output schema', () => {
      const p = subagents['code-quality-analyzer'].prompt;
      for (const word of ['typescript-patterns', 'javascript-best-practices', 'security-analysis', 'SECURITY', 'PERFORMANCE', 'overallScore', '"severity"']) {
        expect(p).toContain(word);
      }
    });

    it('test-coverage prompt covers gaps, assertions and the schema', () => {
      const p = subagents['test-coverage-analyzer'].prompt;
      for (const word of ['GAPS', 'ASSERTIONS', 'coverageEstimate', 'untestedPaths', 'suggestedTest']) expect(p).toContain(word);
    });

    it('refactoring prompt covers patterns, modernisation and before/after code', () => {
      const p = subagents['refactoring-suggester'].prompt;
      for (const word of ['DESIGN PATTERNS', 'MODERN LANGUAGE FEATURES', '"before"', '"after"']) expect(p).toContain(word);
    });
  });

  describe('Orchestrator prompt', () => {
    const p = buildOrchestratorPrompt({ owner: 'udacity', repo: 'todo', prNumber: 3 });
    it('fetches the PR through GitHub MCP first', () => {
      expect(p).toContain('mcp__github__get_pull_request with owner="udacity", repo="todo", pull_number=3');
      expect(p).toContain('mcp__github__get_pull_request_files');
    });
    it('invokes every subagent explicitly and in parallel', () => {
      for (const n of Object.keys(subagents)) expect(p).toContain(`Use the ${n} agent to analyze`);
      expect(p).toContain('SAME message');
    });
  });

  describe('MCP configuration', () => {
    it('maps GITHUB_TOKEN to GITHUB_PERSONAL_ACCESS_TOKEN and runs both servers via npx over stdio', () => {
      const cfg = buildMcpServersConfig({ GITHUB_TOKEN: 'ghp_x', PATH: '/bin' });
      expect(cfg.github).toMatchObject({ type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] });
      expect(cfg.github.env?.GITHUB_PERSONAL_ACCESS_TOKEN).toBe('ghp_x');
      expect(cfg.eslint).toMatchObject({ type: 'stdio', command: 'npx', args: ['-y', '@eslint/mcp@latest'] });
    });
    it('works without a token (public repositories)', () => {
      expect(buildMcpServersConfig({}).github.env?.GITHUB_PERSONAL_ACCESS_TOKEN).toBe('');
    });
  });

  describe('reviewPullRequest', () => {
    it('should fetch PR files from GitHub MCP', async () => {
      const { fn } = scripted(happyStream());
      const o = make(fn);
      await o.reviewPullRequest('udacity', 'cd14715-simple-todo-app', 2);
      const tools = o.lastRun.trace.filter(e => e.actor === 'orchestrator').map(e => e.tool);
      expect(tools.slice(0, 2)).toEqual(['mcp__github__get_pull_request', 'mcp__github__get_pull_request_files']);
    });

    it('should spawn all 3 subagents in parallel', async () => {
      const { fn } = scripted(happyStream());
      const o = make(fn);
      await o.reviewPullRequest('udacity', 'cd14715-simple-todo-app', 2);
      expect(o.lastRun.spawnedAgents).toEqual(['code-quality-analyzer', 'test-coverage-analyzer', 'refactoring-suggester']);
      expect(o.lastRun.warnings).toEqual([]);
    });

    it('attributes subagent tool calls to the right agent', async () => {
      const { fn } = scripted(happyStream());
      const o = make(fn);
      await o.reviewPullRequest('udacity', 'cd14715-simple-todo-app', 2);
      expect(o.lastRun.trace.find(e => e.tool === 'Skill')).toMatchObject({ actor: 'code-quality-analyzer', detail: 'security-analysis' });
      expect(o.lastRun.trace.find(e => e.tool === 'mcp__code__read_file_numbered')?.actor).toBe('test-coverage-analyzer');
      expect(o.lastRun.stats).toMatchObject({ numTurns: 6, costUsd: 0.12, inputTokens: 1000, outputTokens: 200 });
    });

    it('should aggregate results into ReviewReport', async () => {
      const { fn } = scripted(happyStream());
      const report = await make(fn).reviewPullRequest('udacity', 'cd14715-simple-todo-app', 2);
      // Summary is recomputed from the findings, not copied from the model (which said 99).
      expect(report.summary).toEqual({
        totalFiles: 1,
        overallScore: 70,          // mean code-quality score
        criticalIssues: 1,
        highPriorityTests: 1,
        refactoringOpportunities: 1
      });
      expect(report.metadata.agentVersions).toMatchObject({
        orchestrator: 'test-model',
        'code-quality-analyzer': 'inherit (test-model)'
      });
      expect(report.metadata.duration).toBeGreaterThanOrEqual(0);
    });

    it('should validate output with Zod schema', async () => {
      const { fn } = scripted(happyStream());
      const report = await make(fn).reviewPullRequest('udacity', 'cd14715-simple-todo-app', 2);
      expect(ReviewReportSchema.safeParse(report).success).toBe(true);
    });

    it('retries once when the structured output is invalid, then succeeds', async () => {
      const bad = happyStream({ pullRequest: { owner: 'x' } });
      const { fn, calls } = scripted(bad, happyStream());
      const o = make(fn);
      const report = await o.reviewPullRequest('udacity', 'cd14715-simple-todo-app', 2);
      expect(calls).toHaveLength(2);
      expect(o.lastRun.attempts).toBe(2);
      expect(report.fileReviews).toHaveLength(1);
    });

    it('gives up with RETRY_EXHAUSTED when every attempt returns invalid output', async () => {
      const { fn } = scripted(happyStream({ nope: true }));
      const err = await make(fn).reviewPullRequest('udacity', 'r', 2).catch(e => e);
      expect(err.code).toBe(ErrorCodes.RETRY_EXHAUSTED);
      expect(err.message).toContain('STRUCTURED_OUTPUT_FAILED');
    });

    it('turns an SDK error result (e.g. budget exceeded) into a ReviewError', async () => {
      const failed = { ...success(undefined), subtype: 'error_max_budget_usd', errors: ['budget'] } as unknown as SDKMessage;
      const { fn } = scripted([init(), failed]);
      const err = await make(fn, { maxAttempts: 1 }).reviewPullRequest('udacity', 'r', 2).catch(e => e);
      expect(err.message).toContain('error_max_budget_usd');
    });

    it('records tool errors in the trace without failing the review', async () => {
      const stream = happyStream();
      stream.splice(7, 0, toolError('s1', 'Skill failed to load'));
      const o = make(scripted(stream).fn);
      await o.reviewPullRequest('udacity', 'r', 2);
      expect(o.lastRun.trace.find(e => e.toolUseId === 's1')?.error).toContain('Skill failed');
    });

    it('warns when a subagent was never spawned', async () => {
      const stream = happyStream().filter(m => !(m.type === 'assistant' && JSON.stringify(m).includes('refactoring-suggester')));
      const o = make(scripted(stream).fn);
      const report = await o.reviewPullRequest('udacity', 'r', 2);
      expect(o.lastRun.warnings.join()).toContain('refactoring-suggester was never spawned');
      expect(report.metadata.agentVersions['refactoring-suggester']).toBe('not spawned');
    });

    it('warns when an MCP server is not connected', async () => {
      const stream = happyStream();
      (stream[0] as any).mcp_servers = [{ name: 'github', status: 'failed' }];
      const o = make(scripted(stream).fn);
      await o.reviewPullRequest('udacity', 'r', 2);
      expect(o.lastRun.warnings.join()).toContain('github=failed');
    });

    it('rejects an invalid PR number before calling the API', async () => {
      const q = vi.fn();
      const err = await make(q as unknown as QueryFn).reviewPullRequest('udacity', 'r', 0).catch(e => e);
      expect(err.code).toBe(ErrorCodes.VALIDATION_FAILED);
      expect(q).not.toHaveBeenCalled();
    });

    it('releases the rate-limiter slot even when the review fails', async () => {
      const { fn } = scripted(happyStream({ nope: true }));
      const o = make(fn);
      await o.reviewPullRequest('udacity', 'r', 2).catch(() => undefined);
      expect(o.rateLimiter.getStatus().activeRequests).toBe(0);
    });
  });

  describe('finalizeReport (graceful degradation)', () => {
    const ctx = { owner: 'o', repo: 'r', prNumber: 5, durationMs: 1234, model: 'm', spawnedAgents: ['code-quality-analyzer'] };

    it('takes the PR reference from the caller, not the model', () => {
      const r = finalizeReport(sampleReport(), ctx);
      expect(r.pullRequest).toEqual({ owner: 'o', repo: 'r', number: 5 });
      expect(r.metadata.duration).toBe(1234);
    });

    it('turns an unavailable analysis into a recommendation and leaves it out of the score', () => {
      const report = sampleReport({
        fileReviews: [{
          file: 'a.ts',
          codeQuality: codeQuality({ file: 'a.ts', overallScore: 80 }),
          testCoverage: testCoverage({ file: 'a.ts', coverageEstimate: 0, untestedPaths: [], summary: 'ANALYSIS UNAVAILABLE: timeout' }),
          refactorings: refactorings({ file: 'a.ts' })
        }]
      });
      const r = finalizeReport(report, ctx);
      expect(r.summary.overallScore).toBe(80);
      expect(r.recommendations[0]).toMatchObject({ priority: 'high', category: 'review-incomplete', files: ['a.ts'] });
    });

    it('leaves an unavailable code-quality analysis out of the average instead of counting 0', () => {
      const ok = { file: 'a.ts', codeQuality: codeQuality({ file: 'a.ts', overallScore: 90 }), testCoverage: testCoverage(), refactorings: refactorings() };
      const missing = { file: 'b.ts', codeQuality: codeQuality({ file: 'b.ts', issues: [], overallScore: 0, summary: 'ANALYSIS UNAVAILABLE: error' }), testCoverage: testCoverage(), refactorings: refactorings() };
      expect(finalizeReport(sampleReport({ fileReviews: [ok, missing] }), ctx).summary.overallScore).toBe(90);
    });

    it('scores 0 for an empty review', () => {
      expect(finalizeReport(sampleReport({ fileReviews: [] }), ctx).summary).toMatchObject({ totalFiles: 0, overallScore: 0 });
    });
  });

  describe('childProcessEnv', () => {
    it('drops parent Claude Code session variables but keeps credentials and CLAUDE_CONFIG_DIR', () => {
      const env = childProcessEnv({
        ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', PATH: '/bin',
        CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CONFIG_DIR: '/cfg'
      });
      expect(env).toEqual({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u', PATH: '/bin', CLAUDE_CONFIG_DIR: '/cfg' });
    });
  });

  describe('Integration', () => {
    // Needs a real API key and network; run by hand:
    //   RUN_LIVE=1 npx vitest run tests/orchestrator.test.ts -t "real small PR"
    // Recorded results of real runs: reports/ (udacity/cd14715-simple-todo-app #1-#3) and
    // docs/integration-octocat/ (octocat/Hello-World #1).
    it.skipIf(!process.env.RUN_LIVE)('should review a real small PR', async () => {
      const dotenv = await import('dotenv');
      dotenv.config();
      const o = new CodeReviewOrchestrator();
      const report = await o.reviewPullRequest('octocat', 'Hello-World', 1);
      expect(ReviewReportSchema.safeParse(report).success).toBe(true);
      expect(o.lastRun.spawnedAgents.length).toBe(3);
    }, 15 * 60_000);
  });
});
