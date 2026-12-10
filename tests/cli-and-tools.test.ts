import { describe, it, expect, vi } from 'vitest';
import { parseCliArgs, validateEnv } from '../src/config/env.js';
import { numberLines, fetchGitHubFile } from '../src/tools/line-numbered-file.js';
import type { FetchLike } from '../src/tools/line-numbered-file.js';
import { summarizeToolInput, buildMermaidSequence, renderTraceMarkdown } from '../src/trace.js';
import type { TraceEvent } from '../src/trace.js';
import { anchorsOf, checkIssue, checkRefactoring, rangeOf } from '../scripts/verify-reports.js';

describe('parseCliArgs', () => {
  it('accepts owner, repo and a positive PR number', () => {
    expect(parseCliArgs(['udacity', 'cd14715-simple-todo-app', '3'])).toEqual({
      ok: true, value: { owner: 'udacity', repo: 'cd14715-simple-todo-app', prNumber: 3 }
    });
  });

  it.each([[[]], [['udacity']], [['udacity', 'repo']]])('rejects missing arguments %j with usage', argv => {
    const r = parseCliArgs(argv);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Usage:');
  });

  it.each(['0', '-3', '1.5', 'abc', '1e3', '0x10', ''])('rejects PR number "%s"', pr => {
    expect(parseCliArgs(['udacity', 'repo', pr]).ok).toBe(false);
  });

  it('rejects owner/repo with a slash or spaces', () => {
    expect(parseCliArgs(['udacity/repo', 'x', '1']).ok).toBe(false);
    expect(parseCliArgs(['udacity', 'my repo', '1']).ok).toBe(false);
  });

  it('rejects extra arguments', () => {
    expect(parseCliArgs(['a', 'b', '1', 'extra']).ok).toBe(false);
  });
});

describe('validateEnv', () => {
  const base = { ANTHROPIC_MODEL: 'claude-sonnet-4-6', PROJECT_ROOT: '/p' };

  it('accepts the Anthropic API', () => {
    expect(validateEnv({ ...base, ANTHROPIC_API_KEY: 'k' })).toEqual({
      ok: true, value: { authMethod: 'anthropic', model: 'claude-sonnet-4-6', projectRoot: '/p', hasGithubToken: false }
    });
  });

  it('accepts AWS Bedrock with a region', () => {
    const r = validateEnv({ ...base, AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 's', AWS_REGION: 'us-east-1' });
    expect(r.ok && r.value.authMethod).toBe('bedrock');
  });

  it('requires AWS_REGION for Bedrock', () => {
    const r = validateEnv({ ...base, AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 's' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('AWS_REGION');
  });

  it('explains both options when no credentials exist', () => {
    const r = validateEnv(base);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/ANTHROPIC_API_KEY[\s\S]*AWS_ACCESS_KEY_ID/);
  });

  it('lists every missing setting at once', () => {
    const r = validateEnv({});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('ANTHROPIC_MODEL');
      expect(r.error).toContain('PROJECT_ROOT');
    }
  });
});

describe('read_file_numbered helpers', () => {
  it('numbers lines from 1 with aligned width and drops the trailing newline', () => {
    const text = Array.from({ length: 10 }, (_, i) => `l${i + 1}`).join('\n') + '\n';
    const out = numberLines(text).split('\n');
    expect(out).toHaveLength(10);
    expect(out[0]).toBe(' 1| l1');
    expect(out[9]).toBe('10| l10');
  });

  it('keeps blank lines so numbers stay aligned with the file', () => {
    expect(numberLines('a\n\nb')).toBe('1| a\n2| \n3| b');
  });

  it('uses raw.githubusercontent.com without a token and the API with one', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, text: async () => 'x' }));
    await fetchGitHubFile({ owner: 'o', repo: 'r', path: 'src/a b.ts', ref: 'abc' }, undefined, fetchImpl as unknown as FetchLike);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe('https://raw.githubusercontent.com/o/r/abc/src/a%20b.ts');
    await fetchGitHubFile({ owner: 'o', repo: 'r', path: 'a.ts', ref: 'main' }, 'tok', fetchImpl as unknown as FetchLike);
    const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, { headers: Record<string, string> }];
    expect(url).toBe('https://api.github.com/repos/o/r/contents/a.ts?ref=main');
    expect(init.headers.Authorization).toBe('Bearer tok');
  });

  it('throws a clear error on HTTP failures', async () => {
    const fetchImpl = async () => ({ ok: false, status: 404, text: async () => '' });
    await expect(fetchGitHubFile({ owner: 'o', repo: 'r', path: 'x', ref: 'y' }, undefined, fetchImpl))
      .rejects.toThrow('HTTP 404');
  });
});

describe('trace', () => {
  const events: TraceEvent[] = [
    { atMs: 100, actor: 'orchestrator', tool: 'mcp__github__get_pull_request', detail: '#2', toolUseId: 'a' },
    { atMs: 200, actor: 'orchestrator', tool: 'Task', detail: 'code-quality-analyzer: Quality of src/todo.ts', toolUseId: 'b' },
    { atMs: 300, actor: 'code-quality-analyzer', tool: 'Skill', detail: 'security-analysis', toolUseId: 'c', error: 'failed' }
  ];

  it('summarises tool inputs without dumping prompts', () => {
    expect(summarizeToolInput('Task', { subagent_type: 'x', description: 'd', prompt: 'LONG SECRET PROMPT' })).toBe('x: d');
    expect(summarizeToolInput('mcp__github__get_file_contents', { path: 'src', branch: 'abc' })).toBe('src @ abc');
    expect(summarizeToolInput('mcp__code__read_file_numbered', { owner: 'o', repo: 'r', path: 'a.ts', ref: '0123456789abcdef' })).toBe('a.ts @ 0123456789');
    expect(summarizeToolInput('Skill', { skill: 'typescript-patterns' })).toBe('typescript-patterns');
  });

  it('renders a Mermaid sequence with subagents as participants', () => {
    const m = buildMermaidSequence(events);
    expect(m).toContain('sequenceDiagram');
    expect(m).toContain('orchestrator->>codequalityanalyzer: Task');
    expect(m).toContain('codequalityanalyzer->>Skills: Skill security-analysis (error)');
  });

  it('renders a markdown trace with counts per agent and tool', () => {
    const md = renderTraceMarkdown('o/r#1', events);
    expect(md).toContain('- orchestrator → Task: 1');
    expect(md).toContain('```mermaid');
  });
});

describe('report verification heuristics', () => {
  const lines = ['function a() {', '  const q = `x ${keyword}`;', '', '}'];

  it('only uses code identifiers as anchors', () => {
    expect(anchorsOf('SQL injection via `keyword` and `string` type', lines.join('\n'))).toEqual(['keyword']);
  });

  it('classifies exact, near, blank and out-of-range lines', () => {
    expect(checkIssue(lines, 2, 'uses `keyword`').verdict).toBe('exact');
    expect(checkIssue(lines, 1, 'uses `keyword`').verdict).toBe('near');
    expect(checkIssue(lines, 3, 'uses `keyword`').verdict).toBe('blank');
    expect(checkIssue(lines, 9, 'uses `keyword`').verdict).toBe('out-of-range');
  });

  it('parses line ranges and finds refactoring snippets', () => {
    expect(rangeOf('a (lines 3-9)')).toEqual([3, 9]);
    expect(rangeOf('b (line 4)')).toEqual([4, 4]);
    expect(checkRefactoring(lines, 'a (lines 1-3)', 'const q = `x ${keyword}`;').verdict).toBe('in-range');
    expect(checkRefactoring(lines, 'a (lines 1-3)', 'const z = somethingElse();').verdict).toBe('not-found');
  });
});
