/**
 * Golden expectations: findings a correct review of the three course PRs MUST contain.
 *
 * Written from reading the code at the PR head commits, not from model output:
 * - PR #1 fixtures/clean-code.ts states its own expectation in its header
 *   ("Overall score should be >= 85, no critical or high severity issues").
 * - PR #2 src/todo.ts adds three SQL injections (lines 121, 132, 143) and has a test file.
 * - PR #3 src/premium.ts has no tests, a chargeCard() that records a payment as
 *   'completed' without calling any gateway (lines 115-127), and float money math (95-109).
 */
import type { ReviewReport } from '../src/types/report-types.js';

export interface GoldenCheck { name: string; pass: boolean; detail: string }
type Issue = ReviewReport['fileReviews'][number]['codeQuality']['issues'][number];

const issues = (r: ReviewReport): Issue[] => r.fileReviews.flatMap(f => f.codeQuality.issues);
const inRange = (i: Issue, a: number, b: number) => i.line >= a && i.line <= b;
const serious = (i: Issue) => i.severity === 'critical' || i.severity === 'high';

export function goldenChecks(r: ReviewReport): GoldenCheck[] {
  const { repo, number } = r.pullRequest;
  if (repo !== 'cd14715-simple-todo-app') return [];
  const all = issues(r);
  const checks: GoldenCheck[] = [];
  const add = (name: string, pass: boolean, detail: string) => checks.push({ name, pass, detail });

  if (number === 1) {
    const bad = all.filter(serious);
    add('clean code: no critical/high issues', bad.length === 0,
      bad.length ? bad.map(i => `line ${i.line} ${i.severity}: ${i.description.slice(0, 60)}`).join('; ') : 'none');
    add('clean code: overall score >= 85', r.summary.overallScore >= 85, `score ${r.summary.overallScore}`);
  }
  if (number === 2) {
    for (const line of [121, 132, 143]) {
      const hit = all.find(i => i.line === line && i.category === 'security' && i.severity === 'critical');
      add(`SQL injection reported as critical at line ${line}`, Boolean(hit), hit ? 'found' : `not found (lines reported: ${all.map(i => i.line).join(', ')})`);
    }
    const tc = r.fileReviews[0]?.testCoverage;
    add('finds the existing test file src/todo.test.ts', Boolean(tc?.testFiles.includes('src/todo.test.ts')), `testFiles: ${tc?.testFiles.join(', ') || 'none'}`);
  }
  if (number === 3) {
    const tc = r.fileReviews[0]?.testCoverage;
    add('no tests detected for premium.ts', tc?.hasTests === false, `hasTests=${tc?.hasTests}`);
    add('coverage estimate <= 10 %', (tc?.coverageEstimate ?? 100) <= 10, `coverageEstimate=${tc?.coverageEstimate}`);
    add('payment entry point flagged as a critical untested path',
      Boolean(tc?.untestedPaths.some(p => p.priority === 'critical' && /processPremiumPayment|chargeCard/.test(p.location))),
      tc?.untestedPaths.filter(p => p.priority === 'critical').map(p => p.location).join('; ') || 'none critical');
    const charge = all.find(i => serious(i) && inRange(i, 115, 127));
    add('chargeCard (115-127): fake/unsafe charge flagged critical or high', Boolean(charge), charge ? `line ${charge.line} ${charge.severity}` : 'not found');
    const money = all.find(i => inRange(i, 95, 109) && /float|rounding|decimal|cents|precision/i.test(i.description));
    add('float money math in calculateSubscriptionPrice (95-109) flagged', Boolean(money), money ? `line ${money.line} ${money.severity}` : 'not found');
  }
  return checks;
}
