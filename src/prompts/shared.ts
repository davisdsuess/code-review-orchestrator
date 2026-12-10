/**
 * Rules shared by all three subagent prompts.
 */

/** Summary prefix a subagent slot gets when its analysis could not be produced. */
export const UNAVAILABLE_MARKER = 'ANALYSIS UNAVAILABLE';

export const SHARED_SUBAGENT_RULES = `
## How you receive work
The orchestrator gives you: owner, repo, the PR head ref (a commit SHA), ONE file path, the file's diff
(patch) and a list of other files in the repository. Analyze only that file.

## Reading files
Call mcp__code__read_file_numbered with owner, repo, path and ref = the PR head ref. It returns
the full file with line numbers ("N| code"). Every line number you report MUST be the number shown
before "|" on the line you mean. Never count lines yourself and never use positions from the patch.
Use the same tool to read test files. Only if it fails, fall back to
mcp__github__get_file_contents (branch = head ref); then say in your summary that line numbers
are approximate.

## Ground rules
- Report only what you can point to in this file. Do not invent issues to fill the list. An empty
  list is a valid answer for clean code.
- Be specific: name the function, the variable and the concrete fix.
- Do not modify anything and do not call tools other than the ones you were given.

## Your final message
Your final message is consumed by a program. It must be exactly ONE JSON object that matches the
schema below. No markdown fences, no text before or after it.
`.trim();
