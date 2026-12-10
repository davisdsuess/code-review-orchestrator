# Enterprise Multi-Agent Code Review Orchestrator

Udacity *AI Engineering with Claude* (nd7426), course 4 *Bounded Autonomy and Guardrails with Claude
and Claude Code*, final project.

A CLI that reviews a GitHub pull request with the Claude Agent SDK. An orchestrator fetches the PR
through the GitHub MCP server, then spawns three specialist subagents for every changed file, in
parallel. It validates their combined result against a Zod schema and writes JSON, Markdown and
HTML reports. A fourth file records every tool call the agents made.

```
npm run dev -- udacity cd14715-simple-todo-app 1

🔐 Using Anthropic API authentication
🤖 Model: claude-sonnet-4-6
🔍 Reviewing udacity/cd14715-simple-todo-app#1 ...
✅ Review complete in 203 s
   Score 89/100 | files 1 | critical issues 0 | high-priority tests 5 | refactorings 4
   Subagents spawned: code-quality-analyzer, test-coverage-analyzer, refactoring-suggester
   Cost $0.4882, 9 turns
📄 Reports: reports/udacity_cd14715-simple-todo-app_1.json | ….md | ….html  (trace: ….trace.md)
```

## Deliverables

| | |
|---|---|
| **9 required reports** | [`reports/`](reports/): `udacity_cd14715-simple-todo-app_{1,2,3}.{json,md,html}` |
| Execution traces | `reports/*.trace.md`: every tool call per agent, cost and tokens, Mermaid diagram |
| Report verification | [`reports/verification.md`](reports/verification.md): every finding checked against the real code |
| Integration test (octocat/Hello-World #1) | [`docs/integration-octocat/`](docs/integration-octocat/) |
| Tests | `npm test`: 109 passing, 1 live test skipped by default |

### Results of the submission runs (2026-12-10, `claude-sonnet-4-6`)

| PR | File | Score | Critical | High-prio tests | Refactorings | Cost | Verification |
|---|---|---|---|---|---|---|---|
| #1 add clean code fixture | `fixtures/clean-code.ts` | 89 | 0 | 5 | 4 | $0.49 | golden 2/2, 0 hard failures |
| #2 search functionality | `src/todo.ts` | 25 | 3 (SQL injection ×3) | 9 | 4 | $0.46 | golden 4/4, 6 of 7 lines exact |
| #3 premium subscription | `src/premium.ts` | 23 | 1 (chargeCard never charges) | 10 | 4 | $0.82 | golden 5/5, 0 hard failures |

Each run spawned all three subagents; every trace shows 0 tool errors. The PR #2 and #3 runs
took longer (≈ 8–9 min) because four reviews ran in parallel against the same gateway.

## Architecture

```
CLI (src/main.ts)  validate args + env ─► CodeReviewOrchestrator (src/orchestrator.ts)
                                              │ rate limiter ▸ retry (backoff + jitter) ▸ timeout
                                              ▼
                       Claude Agent SDK query()   model = $ANTHROPIC_MODEL, permissionMode 'dontAsk'
                       ├─ MCP github  (npx @modelcontextprotocol/server-github)  get_pull_request, _files, get_file_contents
                       ├─ MCP eslint  (npx @eslint/mcp)                          lint-files (local files only)
                       ├─ MCP code    (in-process, src/tools/line-numbered-file.ts)  read_file_numbered
                       └─ Task ─┬─ code-quality-analyzer   Skill: typescript-patterns / javascript-best-practices + security-analysis
                                ├─ test-coverage-analyzer  Skill: typescript-patterns
                                └─ refactoring-suggester   Skill: typescript-patterns
                                              ▼
              structured output (ReviewReport JSON Schema) ─► Zod safeParse ─► finalizeReport() ─► 3 reports + trace
```

| Requirement | Where |
|---|---|
| MCP servers (GitHub, ESLint), stdio + npx, `GITHUB_TOKEN` → `GITHUB_PERSONAL_ACCESS_TOKEN` | `src/config/mcp.config.ts` |
| Three subagents, `AgentDefinition`, `model: 'inherit'`, least-privilege tools incl. `Skill` | `src/agents/*.ts` |
| Prompts with focus areas, output schema and skill usage | `src/prompts/*.prompt.ts` |
| Skills (`typescript-patterns`, `security-analysis` added; `javascript-best-practices` provided) | `.claude/skills/` |
| Orchestrator: `query`, `Task`, MCP tools, agents, `outputFormat` + zod-to-json-schema, `safeParse` | `src/orchestrator.ts` |
| Failure handling: subagent slot marked `ANALYSIS UNAVAILABLE`, report still produced | prompt step 4 + `finalizeReport()` |
| `withRetry` (exponential backoff + jitter), `withTimeout` (`Promise.race`) | `src/utils/error-handler.ts` |
| Rate limiter (sliding 60 s window, requests + tokens + concurrency) | `src/utils/rate-limiter.ts` |
| CLI validation (args, positive integer PR, Anthropic or Bedrock auth, model) | `src/config/env.ts`, `src/main.ts` |

### Design decisions

- **Bounded autonomy.** The session runs with `permissionMode: 'dontAsk'`: only the tools in
  `allowedTools` can run, and nothing ever prompts. That is right for CI. The tools are read-only
  GitHub calls, the numbered-file reader, skills and `Task`. `Bash`, `Write`, `Edit`, `WebFetch`
  and `WebSearch` are explicitly denied. Each review also has a turn limit (`maxTurns` 60), a
  spending cap (`maxBudgetUsd`, default $3, `MAX_BUDGET_USD`) and a 15-minute timeout that aborts
  the agent.
- **The model writes findings; code computes numbers.** `finalizeReport()` takes the PR reference
  from the CLI arguments and recomputes `summary` from the findings. That means critical issues,
  high/critical untested paths, refactorings, and `overallScore` = the mean code-quality score of
  the analyses that ran. It also fills `metadata` from the run (duration, model, which subagents
  were actually spawned). A missing analysis becomes a `review-incomplete` recommendation instead
  of a silent 0. Test coverage is reported separately and not mixed into the score: PR #1's
  clean-code fixture states that clean code should score ≥ 85 even though it has no tests.
- **Reviews are pinned to the PR head commit (`head.sha`)**, not the branch name. Merged PRs
  (#1) and later pushes cannot change what was reviewed.

## Evaluation: checking the reports instead of trusting them

`npm run verify` (`scripts/verify-reports.ts`) fetches every reviewed file at the PR head commit
and checks each finding against it:
- Does the cited line exist? Is it non-blank? Does it mention the identifier the finding talks
  about?
- Is each refactoring's `before` snippet really in the file, inside the stated range?
- Do the listed test files exist?

It also runs **golden expectations** (`scripts/golden.ts`). These are findings a correct review
must contain, written from my own reading of the code, not from model output. Examples: the three
SQL injections in PR #2 on lines 121/132/143, and the clean-code fixture's own header
("score ≥ 85, no critical/high issues"). The result is [`reports/verification.md`](reports/verification.md).
This is the regression suite from the "stand out" list, run against real PR snapshots.

## What the live runs taught me (and what I changed)

The trace file and a verifier made these problems visible. A passing schema check alone would
have hidden them.

1. **Line numbers were wrong.** In the first PR #2 run every code-quality line number was off by
   1–7 lines. Example: the SQL injection in `searchTodos` is on line 121, but the report said 120.
   One cited line was even blank. Models count lines badly. **Fix:** an in-process MCP tool,
   `read_file_numbered`, returns the file with `N| ` prefixes, and the prompts require the shown
   number. **Result** (`scripts/verify-reports.ts`): from 0 of 7 exact with 1 impossible line, to
   5 of 6 exact with 0 impossible lines, and all refactoring snippets within their stated range.
   The before/after evidence is in [`docs/baseline-run-pr2/`](docs/baseline-run-pr2/).
2. **A skill silently failed to load.** In skill files, Claude Code treats "!" followed by a
   backtick as a shell-command placeholder. My `typescript-patterns` skill described the non-null
   assertion that way, so every load failed with `Bash command permission check failed`. Only the
   trace showed it. **Fix:** I reworded the line.
3. **In-process tools died after about 60 seconds.** In the first PR #3 run every
   `read_file_numbered` call failed with `Stream closed`, and the agents fell back to unnumbered
   files, so the line numbers were wrong again. The prompt stream ended after its single message,
   and the SDK then closes the channel that in-process MCP tools need. **Fix:** the input stream
   stays open until the result arrives.
4. **A rule that finds more also produces false alarms (recall vs. precision).** PR #3's real
   defect is `chargeCard()`, which records a payment as `completed` without charging anyone. It
   was missed until I added a generic rule for functions that promise an effect but do not
   perform it. The same rule then rated the commented-out database call in PR #1's *fixture* as
   critical (score 68, golden 0/2; kept in [`docs/pr1-before-fixture-rule/`](docs/pr1-before-fixture-rule/)).
   **Fix:** a second generic rule: stubs in `fixtures/`, `examples/` and `__mocks__/` are
   scaffolding (at most low). PR #1 was re-run with it (score 89, golden 2/2). The rule cannot
   affect PR #2/#3, whose files are in `src/`, so those reports were not re-run.
5. **Running inside a Claude Code session broke authentication.** The SDK's child process
   inherited the parent session's `CLAUDECODE` / `CLAUDE_CODE_*` variables and authenticated as
   that session. The Vocareum gateway answered `400 This key was not found`. **Fix:**
   `childProcessEnv()` drops those variables (covered by a test).

## Setup

Requirements: Node 18+ (tested with Node 24), npm, network access to GitHub and to the Claude API.

```bash
git clone https://github.com/davisdsuess/code-review-orchestrator.git
cd code-review-orchestrator
npm install
cp .env.example .env     # then edit .env
```

`.env` (never committed, see `.gitignore`):

| Variable | Required | Notes |
|---|---|---|
| `ANTHROPIC_API_KEY` | yes* | or `AWS_ACCESS_KEY_ID` + `AWS_SECRET_ACCESS_KEY` + `AWS_REGION` for Bedrock |
| `ANTHROPIC_BASE_URL` | Vocareum only | `https://claude.vocareum.com` for a Udacity `voc-` key |
| `ANTHROPIC_MODEL` | yes | e.g. `claude-sonnet-4-6` (the course's `claude-sonnet-4-5-20250929` is retired on the gateway) |
| `PROJECT_ROOT` | yes | absolute path of this folder (contains `.claude/skills/`) |
| `GITHUB_TOKEN` | no | public repos work without it, with GitHub's lower anonymous rate limit |
| `MAX_BUDGET_USD` | no | spending cap per review attempt, default 3 |
| `LOG_LEVEL` | no | `error` / `warn` / `info` / `debug` |

## Usage

```bash
npm run dev -- <owner> <repo> <pr-number>        # tsx, no build needed
npm run build && npm start <owner> <repo> <pr>   # compiled
npm test                                         # unit tests, offline
npm run verify                                   # check reports/*.json against the real code
```

Exit codes: `0` success, `2` invalid arguments or configuration, `1` review failed (with a hint
on what to check, no stack trace). Logs go to the console and to `logs/` (git-ignored).

### Reproduce the submission reports

```bash
npm run dev -- udacity cd14715-simple-todo-app 1
npm run dev -- udacity cd14715-simple-todo-app 2
npm run dev -- udacity cd14715-simple-todo-app 3
npm run verify
```

Each run costs about $0.5–1 with `claude-sonnet-4-6` and takes 3–5 minutes. Results vary between
runs; the committed reports are from the runs on 2026-12-10.

## Tests

`npm test` runs 109 tests in `tests/`, offline (the SDK `query` is replaced by a scripted message
stream):

- `schemas.test.ts`: every Zod schema accepts valid data and rejects wrong types, missing fields
  and unknown enum values; edge cases (empty arrays, scores 0 and 100, out-of-range values); the
  JSON Schema export (no `$ref`, required fields, enums, bounds).
- `utils.test.ts`: retry with exponential backoff and jitter (exact delays), no retry on config
  errors, timeout via `Promise.race` with timer cleanup, the rate limiter's sliding window, token
  budget, concurrency handoff and waiting.
- `orchestrator.test.ts`: SDK options (Task + MCP tools, three agents, `outputFormat`, `dontAsk`,
  model from env), subagent definitions and prompts, PR fetch order, parallel spawn, attributing
  subagent tool calls, summary recomputation, schema validation, retry on invalid output, SDK error
  results, tool errors, missing subagents, MCP failures, rate-limiter release on failure, and
  graceful degradation.
- `cli-and-tools.test.ts`: argument and environment validation, the numbered-file tool, the trace
  renderer, and the verifier heuristics.

The live integration test runs with `RUN_LIVE=1 npx vitest run tests/orchestrator.test.ts -t "real small PR"`.
Its recorded result (octocat/Hello-World #1) is in `docs/integration-octocat/`.

## Notes and limits

- `@modelcontextprotocol/server-github` is the package the course specifies. It is archived on
  npm; GitHub's maintained successor is `github/github-mcp-server`. Only read tools are allowed here.
- The ESLint MCP server lints files on the local disk. The PR files live on GitHub, so it is
  configured and allowed but only useful when a reviewed path exists locally (the orchestrator
  prompt says so). Static analysis of remote PRs comes from the subagents and skills.
- Line numbers depend on the model copying the number shown by `read_file_numbered`. The verifier
  still flags the occasional miss (see `reports/verification.md`).
- Starter code © Udacity (from `udacity/cd14715-claude-code-classroom`, `project/starter`). The
  first commit of this repository is the unchanged starter, so `git diff` against it shows my work.
