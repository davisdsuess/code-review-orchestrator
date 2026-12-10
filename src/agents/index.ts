/**
 * Subagent exports
 */
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { codeQualityAnalyzer } from './code-quality-analyzer.js';
import { testCoverageAnalyzer } from './test-coverage-analyzer.js';
import { refactoringSuggester } from './refactoring-suggester.js';

export { codeQualityAnalyzer, testCoverageAnalyzer, refactoringSuggester };

/** Agent names as the orchestrator prompt and the Task tool refer to them. */
export const AGENT_NAMES = [
  'code-quality-analyzer',
  'test-coverage-analyzer',
  'refactoring-suggester'
] as const;
export type AgentName = typeof AGENT_NAMES[number];

/** The map passed to the SDK's `agents` option. */
export const subagents: Record<AgentName, AgentDefinition> = {
  'code-quality-analyzer': codeQualityAnalyzer,
  'test-coverage-analyzer': testCoverageAnalyzer,
  'refactoring-suggester': refactoringSuggester
};
