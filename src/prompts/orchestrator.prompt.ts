import { UNAVAILABLE_MARKER } from './shared.js';

export interface OrchestratorPromptInput {
  owner: string;
  repo: string;
  prNumber: number;
  /** Absolute project path; used to tell local files (ESLint-able) from remote ones. */
  projectRoot?: string;
}

/** Files that are not worth a code review (generated, binary, lockfiles). */
export const SKIPPED_FILE_PATTERNS = [
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', '*.min.js', '*.map',
  'images, fonts and other binary files'
];

/**
 * Prompt for the main orchestrator agent: fetch the PR through the GitHub MCP
 * server, then explicitly invoke the three subagents for every changed file and
 * aggregate their JSON into the ReviewReport structured output.
 */
export function buildOrchestratorPrompt({ owner, repo, prNumber, projectRoot }: OrchestratorPromptInput): string {
  return `
You are the lead reviewer of a multi-agent code review. You coordinate three specialist subagents
and assemble their findings. You do not analyze code yourself.

Pull request: ${owner}/${repo} #${prNumber}

## Step 1 - Fetch the pull request (GitHub MCP)
1. Call mcp__github__get_pull_request with owner="${owner}", repo="${repo}", pull_number=${prNumber}.
   Note the title, the head branch (head.ref) and the head commit SHA (head.sha). Use head.sha
   as the "head ref" everywhere below: it pins the review to the exact commit and still works
   after a branch is merged or deleted.
2. Call mcp__github__get_pull_request_files with the same arguments to get every changed file with
   its status and patch.
3. For each changed file's directory, call mcp__github__get_file_contents with path = that directory
   and branch = head.sha to list neighbouring files (this is how test files are found).
If the PR does not exist or GitHub returns an error, stop and return a report with
fileReviews: [] and one critical recommendation that describes the error.

## Step 2 - Choose the files to review
Review every changed source file that was added or modified. Skip removed files and
${SKIPPED_FILE_PATTERNS.join(', ')}.

## Step 3 - Invoke the subagents (Task tool)
For EACH file to review, make exactly these three calls, all three in the SAME message so they run
in parallel:
- Use the code-quality-analyzer agent to analyze <file>.
- Use the test-coverage-analyzer agent to analyze <file>.
- Use the refactoring-suggester agent to analyze <file>.
Give each subagent in its prompt: owner, repo, the head ref (head.sha), the file path, the file's patch
from step 1 and the list of repository files from step 1 (so it can find tests). Do not paste your
own opinions into their prompts.
${projectRoot ? `
ESLint: mcp__eslint__lint-files only lints files on the local disk under ${projectRoot}. The PR files
are on GitHub, so skip ESLint unless a reviewed path exists locally under that folder.
` : ''}
## Step 4 - Handle failures
Each subagent returns one JSON object. If a subagent fails or returns something that is not valid
JSON for its schema, invoke it once more for that file. If it fails again, do not invent its
results. Fill that slot with an empty result whose summary starts with "${UNAVAILABLE_MARKER}: "
followed by the reason:
- codeQuality: { "file", "issues": [], "overallScore": 0, "summary": "${UNAVAILABLE_MARKER}: ..." }
- testCoverage: { "file", "hasTests": false, "testFiles": [], "untestedPaths": [], "coverageEstimate": 0, "summary": "${UNAVAILABLE_MARKER}: ..." }
- refactorings: { "file", "suggestions": [], "summary": "${UNAVAILABLE_MARKER}: ..." }
The review must still be returned for the other files and agents.

## Step 5 - Assemble the ReviewReport
- pullRequest: { owner: "${owner}", repo: "${repo}", number: ${prNumber} }.
- fileReviews: one entry per reviewed file with "file", and the three subagent objects copied
  UNCHANGED into codeQuality, testCoverage and refactorings. Do not drop, merge or rewrite findings.
- summary: totalFiles, overallScore (0-100), criticalIssues (count of critical code-quality
  issues), highPriorityTests (count of untested paths with priority critical or high),
  refactoringOpportunities (count of all suggestions). The program recomputes these numbers from
  fileReviews, so fill them in plainly.
- recommendations: 3-8 prioritised actions for the PR author, most important first. Each names
  its category (security, bug-risk, testing, refactoring, ...) and the files it concerns. Base them
  only on the subagents' findings.
- metadata: analyzedAt (ISO timestamp), duration 0, agentVersions {} (the program fills these).

Return the ReviewReport as your structured output.
`.trim();
}
