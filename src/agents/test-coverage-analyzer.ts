import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { READ_FILE_NUMBERED } from '../tools/line-numbered-file.js';
import { TEST_COVERAGE_ANALYZER_PROMPT } from '../prompts/test-coverage-analyzer.prompt.js';

/**
 * Test Coverage Analyzer: compares a changed file with its test files and
 * proposes concrete missing tests.
 *
 * Tools (least privilege): read the source and test files from GitHub with line numbers, load
 * Claude Skills. It never executes tests or code.
 */
export const testCoverageAnalyzer: AgentDefinition = {
  description:
    'Test coverage analyst. Use it for every changed source file to estimate test coverage, list untested ' +
    'functions, branches and edge cases by priority, and suggest specific test cases with assertions. ' +
    'Returns a TestCoverageResult JSON object.',
  prompt: TEST_COVERAGE_ANALYZER_PROMPT,
  tools: ['Skill', READ_FILE_NUMBERED, 'mcp__github__get_file_contents'],
  model: 'inherit'
};
