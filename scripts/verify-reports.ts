/**
 * Check generated reports against the real code: evaluate the output, don't trust it.
 *
 *   npx tsx scripts/verify-reports.ts [reports/*.json ...]
 *
 * For every report it fetches the PR's head commit and each reviewed file, then checks:
 * - code-quality issues: the cited line exists and is not blank, and an identifier the
 *   description quotes in backticks appears on that line ("exact") or within 3 lines ("near");
 * - refactorings: the first real line of `before` exists in the file and lies inside the
 *   stated location range;
 * - test coverage: every listed test file exists at that commit.
 * Writes reports/verification.md and exits non-zero if a hard check fails.
 */
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import * as dotenv from 'dotenv';
import { ReviewReportSchema } from '../src/types/report-types.js';
import type { ReviewReport } from '../src/types/report-types.js';
import { fetchGitHubFile } from '../src/tools/line-numbered-file.js';
import { goldenChecks } from './golden.js';

dotenv.config();
const TOKEN = process.env.GITHUB_TOKEN || undefined;

type Verdict = 'exact' | 'near' | 'no-anchor' | 'out-of-range' | 'blank';

interface IssueCheck { line: number; severity: string; verdict: Verdict; anchors: string[]; code: string }
interface RefCheck { location: string; verdict: 'in-range' | 'found-elsewhere' | 'not-found'; foundAt?: number; probe: string }

async function headSha(owner: string, repo: string, n: number): Promise<string> {
  const headers: Record<string, string> = { 'User-Agent': 'code-review-orchestrator', Accept: 'application/vnd.github+json' };
  if (TOKEN) headers.Authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${owner}/${repo}/pulls/${n}`, { headers });
  if (!res.ok) throw new Error(`GitHub API HTTP ${res.status} for PR ${owner}/${repo}#${n}`);
  return ((await res.json()) as { head: { sha: string } }).head.sha;
}

// Words that appear everywhere and prove nothing about a location.
const STOP = new Set(['string', 'number', 'boolean', 'any', 'unknown', 'void', 'null', 'undefined',
  'true', 'false', 'and', 'or', 'in', 'of', 'if', 'else', 'return', 'const', 'let', 'var', 'new',
  'async', 'await', 'function', 'export', 'import', 'type', 'interface', 'class', 'this', 'Promise',
  'Date', 'Error', 'Math', 'JSON', 'Array', 'Object', 'id', 'db', 'query', 'rows', 'sql']);

/**
 * Identifiers quoted in backticks that look like code names and occur in the
 * file itself (so English words and generic type names do not count).
 */
export function anchorsOf(text: string, fileText = ''): string[] {
  const found = [
    ...[...text.matchAll(/`([^`]{2,60})`/g)].map(m => m[1]!.trim()),
    // function calls named in prose: chargeCard(), JSON.parse(, console.error(
    ...[...text.matchAll(/\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\(/g)].map(m => m[1]!)
  ];
  return [...new Set(found
    .filter(a => /^[A-Za-z_$][\w$.]*(\(\))?$/.test(a))
    .map(a => a.replace(/\(\)$/, ''))
    .filter(a => !STOP.has(a) && a.length >= 3)
    .filter(a => !fileText || fileText.includes(a.split('.').pop() ?? a)))];
}

export function checkIssue(lines: string[], line: number, description: string): Omit<IssueCheck, 'severity'> {
  const anchors = anchorsOf(description, lines.join('\n'));
  if (line < 1 || line > lines.length) return { line, verdict: 'out-of-range', anchors, code: '' };
  const code = lines[line - 1] ?? '';
  if (code.trim() === '') return { line, verdict: 'blank', anchors, code };
  if (anchors.length === 0) return { line, verdict: 'no-anchor', anchors, code };
  const hit = (l: string) => anchors.some(a => l.includes(a.split('.').pop() ?? a));
  if (hit(code)) return { line, verdict: 'exact', anchors, code };
  for (let d = 1; d <= 3; d++) {
    if (hit(lines[line - 1 - d] ?? '') || hit(lines[line - 1 + d] ?? '')) return { line, verdict: 'near', anchors, code };
  }
  return { line, verdict: 'no-anchor', anchors, code };
}

/** Parse "fn (lines 40-58)", "line 12", "lines 3–9" into a [from, to] range. */
export function rangeOf(location: string): [number, number] | undefined {
  const m = location.match(/lines?\s+(\d+)(?:\s*[-–]\s*(\d+))?/i);
  if (!m) return undefined;
  const a = Number(m[1]);
  return [a, m[2] ? Number(m[2]) : a];
}

export function checkRefactoring(lines: string[], location: string, before: string): RefCheck {
  const probe = before.split('\n').map(l => l.trim())
    .find(l => l.length > 8 && !l.startsWith('//') && !l.startsWith('*') && !l.startsWith('/*') && l !== '...') ?? '';
  if (!probe) return { location, verdict: 'not-found', probe };
  const idx = lines.findIndex(l => l.trim() === probe || l.includes(probe));
  if (idx < 0) return { location, verdict: 'not-found', probe };
  const at = idx + 1;
  const r = rangeOf(location);
  const verdict = r && at >= r[0] - 1 && at <= r[1] + 1 ? 'in-range' : 'found-elsewhere';
  return { location, verdict, foundAt: at, probe };
}

async function verify(file: string): Promise<{ md: string; hardFailures: number }> {
  const report: ReviewReport = ReviewReportSchema.parse(JSON.parse(await readFile(file, 'utf8')));
  const { owner, repo, number } = report.pullRequest;
  const sha = await headSha(owner, repo, number);
  const out: string[] = [`## ${owner}/${repo}#${number}`, '', `Head commit: \`${sha.slice(0, 10)}\` · report: \`${path.basename(file)}\``, ''];
  let hard = 0;
  const tally: Record<string, number> = {};
  const issueRows: string[] = [];
  const refRows: string[] = [];
  const testRows: string[] = [];

  for (const fr of report.fileReviews) {
    const lines = (await fetchGitHubFile({ owner, repo, path: fr.file, ref: sha }, TOKEN)).replace(/\r\n/g, '\n').split('\n');
    for (const issue of fr.codeQuality.issues) {
      const c = checkIssue(lines, issue.line, issue.description);
      tally[c.verdict] = (tally[c.verdict] ?? 0) + 1;
      if (c.verdict === 'out-of-range' || c.verdict === 'blank') hard++;
      issueRows.push(`| ${fr.file} | ${issue.line} | ${issue.severity} | ${c.verdict} | ${c.anchors.slice(0, 3).join(', ')} | \`${c.code.trim().slice(0, 70).replace(/\|/g, '\\|').replace(/`/g, "'")}\` |`);
    }
    for (const s of fr.refactorings.suggestions) {
      const c = checkRefactoring(lines, s.location, s.before);
      tally[`refactoring ${c.verdict}`] = (tally[`refactoring ${c.verdict}`] ?? 0) + 1;
      refRows.push(`| ${fr.file} | ${s.location.replace(/\|/g, '\\|')} | ${c.verdict}${c.foundAt ? ` (line ${c.foundAt})` : ''} | \`${c.probe.slice(0, 60).replace(/\|/g, '\\|').replace(/`/g, "'")}\` |`);
    }
    for (const t of fr.testCoverage.testFiles) {
      let ok = true;
      try { await fetchGitHubFile({ owner, repo, path: t, ref: sha }, TOKEN); } catch { ok = false; hard++; }
      testRows.push(`| ${fr.file} | ${t} | ${ok ? 'exists' : 'MISSING'} |`);
    }
  }

  const golden = goldenChecks(report);
  const goldenFailed = golden.filter(g => !g.pass).length;
  if (golden.length) {
    tally[`golden ${golden.length - goldenFailed}/${golden.length}`] = 1;
  }
  out.push(`Result: ${Object.entries(tally).map(([k, v]) => k.startsWith('golden') ? k : `${k} ${v}`).join(' · ') || 'nothing to check'} · hard failures ${hard}`, '');
  if (golden.length) out.push('### Golden expectations', '', '| Expectation | Pass | Detail |', '|---|---|---|',
    ...golden.map(g => `| ${g.name} | ${g.pass ? '✅' : '❌'} | ${g.detail.replace(/\|/g, '\\|')} |`), '');
  if (issueRows.length) out.push('### Code-quality issues', '', '| File | Line | Severity | Verdict | Anchors | Code on that line |', '|---|---|---|---|---|---|', ...issueRows, '');
  if (refRows.length) out.push('### Refactoring snippets', '', '| File | Location | Verdict | First line of `before` |', '|---|---|---|---|', ...refRows, '');
  if (testRows.length) out.push('### Test files', '', '| File | Test file | Status |', '|---|---|---|', ...testRows, '');
  return { md: out.join('\n'), hardFailures: hard };
}

async function main(): Promise<void> {
  let files = process.argv.slice(2);
  if (files.length === 0) {
    files = (await readdir('reports')).filter(f => f.endsWith('.json')).sort().map(f => path.join('reports', f));
  }
  const sections: string[] = [];
  let hard = 0;
  for (const f of files) {
    const r = await verify(f);
    sections.push(r.md);
    hard += r.hardFailures;
  }
  const md = [
    '# Report verification',
    '',
    'Generated by `npx tsx scripts/verify-reports.ts`. Each finding is checked against the file at the PR head commit.',
    '',
    '- **exact**: an identifier the issue quotes in backticks is on the cited line. **near**: within 3 lines.',
    '- **no-anchor**: the line exists but no quoted identifier was found near it (check by hand; not necessarily wrong).',
    '- **out-of-range / blank**: hard failure, the cited line cannot be right.',
    '- Refactoring **in-range**: the first real line of `before` is in the file inside the stated range (±1).',
    '- **Golden expectations** (scripts/golden.ts): findings a correct review must contain, written from reading the code, not from model output. Failures are reported, not hidden.',
    '',
    `Generated: ${new Date().toISOString()}`,
    '',
    ...sections
  ].join('\n');
  await writeFile(path.join('reports', 'verification.md'), md + '\n', 'utf8');
  console.log(md);
  process.exitCode = hard > 0 ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).endsWith(path.join('scripts', 'verify-reports.ts'));
if (isMain) {
  main().catch(e => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; });
}
