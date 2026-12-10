import type { ReviewReport } from '../src/types/report-types.js';
import type { CodeQualityResult, TestCoverageResult, RefactoringSuggestion } from '../src/types/analysis-results.js';

export const codeQuality = (over: Partial<CodeQualityResult> = {}): CodeQualityResult => ({
  file: 'src/todo.ts',
  issues: [
    { line: 121, severity: 'critical', category: 'security', description: 'SQL injection via `keyword`', suggestion: 'Use a parameterized query' },
    { line: 152, severity: 'medium', category: 'security', description: '`Math.random` IDs', suggestion: 'Use crypto.randomUUID()' }
  ],
  overallScore: 70,
  summary: 'Two issues.',
  ...over
});

export const testCoverage = (over: Partial<TestCoverageResult> = {}): TestCoverageResult => ({
  file: 'src/todo.ts',
  hasTests: true,
  testFiles: ['src/todo.test.ts'],
  untestedPaths: [
    { type: 'function', location: 'searchTodos (line 119)', priority: 'critical', reasoning: 'new query', suggestedTest: "expect(await searchTodos('milk')).toEqual([])" },
    { type: 'edge-case', location: 'searchTodos (line 119)', priority: 'low', reasoning: 'empty keyword', suggestedTest: "expect(await searchTodos('')).toHaveLength(2)" }
  ],
  coverageEstimate: 40,
  summary: 'Partly tested.',
  ...over
});

export const refactorings = (over: Partial<RefactoringSuggestion> = {}): RefactoringSuggestion => ({
  file: 'src/todo.ts',
  suggestions: [
    { type: 'extract-function', location: 'searchTodos (lines 119-124)', impact: 'medium', description: 'shared query helper', before: 'const rows = await db.query(query);', after: 'return queryTodos(sql, params);', benefits: 'less duplication' }
  ],
  summary: 'One suggestion.',
  ...over
});

export function sampleReport(over: Partial<ReviewReport> = {}): ReviewReport {
  return {
    pullRequest: { owner: 'udacity', repo: 'cd14715-simple-todo-app', number: 2 },
    fileReviews: [
      { file: 'src/todo.ts', codeQuality: codeQuality(), testCoverage: testCoverage(), refactorings: refactorings() }
    ],
    summary: { totalFiles: 99, overallScore: 99, criticalIssues: 0, highPriorityTests: 0, refactoringOpportunities: 0 },
    recommendations: [
      { priority: 'critical', category: 'security', description: 'Fix SQL injection', files: ['src/todo.ts'] }
    ],
    metadata: { analyzedAt: '2026-01-01T00:00:00.000Z', duration: 0, agentVersions: {} },
    ...over
  };
}
