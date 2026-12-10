import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { READ_FILE_NUMBERED } from '../tools/line-numbered-file.js';
import { CODE_QUALITY_ANALYZER_PROMPT } from '../prompts/code-quality-analyzer.prompt.js';

/**
 * Code Quality Analyzer: security, performance, maintainability and bug risks.
 *
 * Tools (least privilege): read files from GitHub with line numbers (custom tool, GitHub MCP as fallback), load Claude Skills
 * (typescript-patterns / javascript-best-practices / security-analysis).
 * No write, shell or web access.
 */
export const codeQualityAnalyzer: AgentDefinition = {
  description:
    'Code quality reviewer. Use it for every changed source file to find security vulnerabilities, ' +
    'performance problems, bug risks and maintainability issues with exact line numbers and severities. ' +
    'Returns a CodeQualityResult JSON object.',
  prompt: CODE_QUALITY_ANALYZER_PROMPT,
  tools: ['Skill', READ_FILE_NUMBERED, 'mcp__github__get_file_contents'],
  model: 'inherit'
};
