import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  CodeQualityResultSchema,
  TestCoverageResultSchema,
  RefactoringSuggestionSchema,
  CodeQualityResultJSONSchema,
  TestCoverageResultJSONSchema,
  RefactoringSuggestionJSONSchema,
  ReviewReportSchema,
  ReviewReportJSONSchema
} from '../src/types/index.js';
import { codeQuality, testCoverage, refactorings, sampleReport } from './fixtures.js';

describe('CodeQualityResultSchema', () => {
  it('accepts a valid result', () => {
    expect(() => CodeQualityResultSchema.parse(codeQuality())).not.toThrow();
  });

  it('accepts an empty issue list (clean code)', () => {
    expect(CodeQualityResultSchema.parse(codeQuality({ issues: [] })).issues).toEqual([]);
  });

  it.each([0, 100])('accepts boundary score %i', score => {
    expect(CodeQualityResultSchema.parse(codeQuality({ overallScore: score })).overallScore).toBe(score);
  });

  it.each([-1, 101])('rejects out-of-range score %i', score => {
    expect(() => CodeQualityResultSchema.parse(codeQuality({ overallScore: score }))).toThrow(ZodError);
  });

  it('rejects an unknown severity', () => {
    const bad = { ...codeQuality(), issues: [{ ...codeQuality().issues[0], severity: 'blocker' }] };
    expect(() => CodeQualityResultSchema.parse(bad)).toThrow(ZodError);
  });

  it('rejects an unknown category', () => {
    const bad = { ...codeQuality(), issues: [{ ...codeQuality().issues[0], category: 'vibes' }] };
    expect(() => CodeQualityResultSchema.parse(bad)).toThrow(ZodError);
  });

  it('rejects a line number given as a string', () => {
    const bad = { ...codeQuality(), issues: [{ ...codeQuality().issues[0], line: '121' }] };
    expect(() => CodeQualityResultSchema.parse(bad)).toThrow(ZodError);
  });

  it('rejects a missing summary', () => {
    const { summary: _omit, ...bad } = codeQuality();
    expect(() => CodeQualityResultSchema.parse(bad)).toThrow(ZodError);
  });
});

describe('TestCoverageResultSchema', () => {
  it('accepts a valid result', () => {
    expect(() => TestCoverageResultSchema.parse(testCoverage())).not.toThrow();
  });

  it('accepts a file without tests (empty arrays, 0 %)', () => {
    const r = TestCoverageResultSchema.parse(testCoverage({ hasTests: false, testFiles: [], untestedPaths: [], coverageEstimate: 0 }));
    expect(r.coverageEstimate).toBe(0);
  });

  it('rejects coverage above 100', () => {
    expect(() => TestCoverageResultSchema.parse(testCoverage({ coverageEstimate: 120 }))).toThrow(ZodError);
  });

  it('rejects an unknown untested-path type', () => {
    const bad = { ...testCoverage(), untestedPaths: [{ ...testCoverage().untestedPaths[0], type: 'module' }] };
    expect(() => TestCoverageResultSchema.parse(bad)).toThrow(ZodError);
  });

  it('rejects hasTests given as a string', () => {
    expect(() => TestCoverageResultSchema.parse({ ...testCoverage(), hasTests: 'yes' })).toThrow(ZodError);
  });
});

describe('RefactoringSuggestionSchema', () => {
  it('accepts a valid result and an empty list', () => {
    expect(() => RefactoringSuggestionSchema.parse(refactorings())).not.toThrow();
    expect(() => RefactoringSuggestionSchema.parse(refactorings({ suggestions: [] }))).not.toThrow();
  });

  it('rejects an unknown impact', () => {
    const bad = { ...refactorings(), suggestions: [{ ...refactorings().suggestions[0], impact: 'huge' }] };
    expect(() => RefactoringSuggestionSchema.parse(bad)).toThrow(ZodError);
  });

  it('rejects a suggestion without before/after code', () => {
    const { before: _b, after: _a, ...rest } = refactorings().suggestions[0]!;
    expect(() => RefactoringSuggestionSchema.parse({ ...refactorings(), suggestions: [rest] })).toThrow(ZodError);
  });
});

describe('ReviewReportSchema', () => {
  it('accepts a complete report', () => {
    expect(() => ReviewReportSchema.parse(sampleReport())).not.toThrow();
  });

  it('accepts a report with no files and no recommendations', () => {
    expect(() => ReviewReportSchema.parse(sampleReport({ fileReviews: [], recommendations: [] }))).not.toThrow();
  });

  it('rejects a PR number given as a string', () => {
    const bad = { ...sampleReport(), pullRequest: { owner: 'o', repo: 'r', number: '2' } };
    expect(() => ReviewReportSchema.parse(bad)).toThrow(ZodError);
  });

  it('rejects a recommendation with an unknown priority', () => {
    const bad = sampleReport({ recommendations: [{ priority: 'urgent' as 'high', category: 'x', description: 'y', files: [] }] });
    expect(ReviewReportSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects a file review with an invalid nested analysis', () => {
    const report = sampleReport();
    const bad = { ...report, fileReviews: [{ ...report.fileReviews[0], codeQuality: { file: 'x' } }] };
    expect(ReviewReportSchema.safeParse(bad).success).toBe(false);
  });
});

describe('JSON Schema export for SDK structured outputs', () => {
  const schemas = {
    ReviewReport: ReviewReportJSONSchema,
    CodeQualityResult: CodeQualityResultJSONSchema,
    TestCoverageResult: TestCoverageResultJSONSchema,
    RefactoringSuggestion: RefactoringSuggestionJSONSchema
  };

  it.each(Object.entries(schemas))('%s is a plain object schema without $ref', (_name, schema) => {
    expect(schema.type).toBe('object');
    expect(JSON.stringify(schema)).not.toContain('"$ref"');
  });

  it('marks the top-level ReviewReport fields as required', () => {
    expect(ReviewReportJSONSchema.required).toEqual(
      expect.arrayContaining(['pullRequest', 'fileReviews', 'summary', 'recommendations', 'metadata'])
    );
  });

  it('keeps enums and score bounds', () => {
    const issue = (CodeQualityResultJSONSchema as any).properties.issues.items;
    expect(issue.properties.severity.enum).toEqual(['critical', 'high', 'medium', 'low', 'info']);
    expect((CodeQualityResultJSONSchema as any).properties.overallScore).toMatchObject({ minimum: 0, maximum: 100 });
  });

  it('survives a JSON round trip (what the SDK sends to the CLI)', () => {
    expect(JSON.parse(JSON.stringify(ReviewReportJSONSchema))).toEqual(ReviewReportJSONSchema);
  });
});
