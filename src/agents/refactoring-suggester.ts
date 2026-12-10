import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { READ_FILE_NUMBERED } from '../tools/line-numbered-file.js';
import { REFACTORING_SUGGESTER_PROMPT } from '../prompts/refactoring-suggester.prompt.js';

/**
 * Refactoring Suggester: design patterns, modern language features, extract
 * function/class candidates, dead code.
 *
 * Tools (least privilege): read files from GitHub with line numbers (custom tool, GitHub MCP as fallback), load Claude Skills.
 */
export const refactoringSuggester: AgentDefinition = {
  description:
    'Refactoring advisor. Use it for every changed source file to propose actionable refactorings ' +
    '(extract function, modernize syntax, simplify logic, apply design patterns, remove dead code) with ' +
    'before/after code. Returns a RefactoringSuggestion JSON object.',
  prompt: REFACTORING_SUGGESTER_PROMPT,
  tools: ['Skill', READ_FILE_NUMBERED, 'mcp__github__get_file_contents'],
  model: 'inherit'
};
