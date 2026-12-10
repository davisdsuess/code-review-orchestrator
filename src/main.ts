import * as dotenv from 'dotenv';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parseCliArgs, validateEnv } from './config/env.js';
import { CodeReviewOrchestrator } from './orchestrator.js';
import { ReportGenerator } from './utils/report-generator.js';
import { formatError, isReviewError, ErrorCodes } from './utils/error-handler.js';
import { renderTraceMarkdown, buildMermaidSequence } from './trace.js';

// Load environment variables
dotenv.config();

/** Exit codes: 0 ok, 2 usage/config error, 1 review failed. */
const EXIT_USAGE = 2;
const EXIT_FAILED = 1;

/** Short hint per error code, so the user knows what to do next. */
const HINTS: Record<string, string> = {
  [ErrorCodes.AGENT_TIMEOUT]: 'The review took too long. Try again, or raise timeoutMs for very large PRs.',
  [ErrorCodes.STRUCTURED_OUTPUT_FAILED]: 'The agent did not return a valid ReviewReport. Re-run; check logs/combined.log for details.',
  [ErrorCodes.RETRY_EXHAUSTED]: 'All attempts failed. Check the API key, ANTHROPIC_BASE_URL, the model name and your network.',
  [ErrorCodes.AGENT_FAILED]: 'The agent run stopped (turn or budget limit, or an API error). See logs/combined.log.',
  [ErrorCodes.INVALID_CONFIG]: 'Check your .env file (see .env.example).'
};

/** Mermaid sequence diagram of the run, appended to the Markdown report (GitHub renders it). */
function traceSection(trace: Parameters<typeof buildMermaidSequence>[0]): string {
  if (trace.length === 0) return '';
  return [
    '', '', '---', '', '## Agent execution trace', '',
    'Which agent called which tool, in order (full table in the `.trace.md` file next to this report).', '',
    '```mermaid', buildMermaidSequence(trace), '```', ''
  ].join('\n');
}

/**
 * Main entry point for the Claude Multi-Agent Code Review System
 * Usage: npm run dev <owner> <repo> <pr-number>
 *
 * Integration check used during development (a real public PR):
 *   npm run dev -- octocat Hello-World 1
 * Submission runs: npm run dev -- udacity cd14715-simple-todo-app 1|2|3
 */
async function main(): Promise<number> {
  // 1. Command-line arguments
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.ok) {
    console.error(`❌ ${args.error}`);
    return EXIT_USAGE;
  }
  const { owner, repo, prNumber } = args.value;

  // 2. Authentication, model and project root
  const env = validateEnv(process.env);
  if (!env.ok) {
    console.error(`❌ Configuration problem:\n${env.error}\n\nCopy .env.example to .env and fill it in.`);
    return EXIT_USAGE;
  }
  console.log(env.value.authMethod === 'bedrock'
    ? '🔐 Using AWS Bedrock authentication'
    : '🔐 Using Anthropic API authentication');
  console.log(`🤖 Model: ${env.value.model}`);
  if (!env.value.hasGithubToken) {
    console.log('ℹ️  No GITHUB_TOKEN set: public repositories only, with GitHub\'s lower anonymous rate limit.');
  }

  // 3. Review
  console.log(`🔍 Reviewing ${owner}/${repo}#${prNumber} ...`);
  const orchestrator = new CodeReviewOrchestrator({ model: env.value.model, projectRoot: env.value.projectRoot });
  try {
    const report = await orchestrator.reviewPullRequest(owner, repo, prNumber);

    // 4. Reports
    const generator = new ReportGenerator();
    const outDir = path.resolve(env.value.projectRoot, 'reports');
    await mkdir(outDir, { recursive: true });
    const base = path.join(outDir, `${owner}_${repo}_${prNumber}`);
    const run = orchestrator.lastRun;
    await Promise.all([
      writeFile(`${base}.json`, generator.generateJSONReport(report), 'utf8'),
      writeFile(`${base}.md`, generator.generateMarkdownReport(report) + traceSection(run.trace), 'utf8'),
      writeFile(`${base}.html`, generator.generateHTMLReport(report), 'utf8'),
      writeFile(`${base}.trace.md`, renderTraceMarkdown(`${owner}/${repo}#${prNumber}`, run.trace, run.stats), 'utf8')
    ]);

    const s = report.summary;
    console.log(`\n✅ Review complete in ${(report.metadata.duration / 1000).toFixed(0)} s`);
    console.log(`   Score ${s.overallScore}/100 | files ${s.totalFiles} | critical issues ${s.criticalIssues} | ` +
      `high-priority tests ${s.highPriorityTests} | refactorings ${s.refactoringOpportunities}`);
    console.log(`   Subagents spawned: ${run.spawnedAgents.join(', ') || 'none'}`);
    if (run.stats) console.log(`   Cost $${run.stats.costUsd.toFixed(4)}, ${run.stats.numTurns} turns`);
    for (const w of run.warnings) console.log(`   ⚠️  ${w}`);
    const rel = path.relative(process.cwd(), base) || base;
    console.log(`\n📄 Reports: ${rel}.json | ${rel}.md | ${rel}.html  (trace: ${rel}.trace.md)`);
    return 0;
  } catch (error) {
    console.error(`\n❌ Review failed: ${formatError(error)}`);
    const hint = isReviewError(error) ? HINTS[error.code] : undefined;
    if (hint) console.error(`   ${hint}`);
    return EXIT_FAILED;
  }
}

main()
  .then(code => { process.exitCode = code; })
  .catch(error => {
    console.error(`❌ Unexpected error: ${formatError(error)}`);
    process.exitCode = EXIT_FAILED;
  });
