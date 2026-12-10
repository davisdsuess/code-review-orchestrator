/**
 * Model Context Protocol (MCP) server configurations
 *
 * Required MCP Servers:
 * 1. GitHub - For PR/repo operations
 * 2. ESLint - For code linting and style analysis
 *
 * Documentation:
 * - MCP Protocol: https://modelcontextprotocol.io
 * - GitHub MCP: https://github.com/github/github-mcp-server
 * - ESLint MCP: https://eslint.org/docs/latest/use/mcp
 *
 * Both servers run as local child processes that speak MCP over stdin/stdout
 * ("stdio" transport). `npx -y` downloads and runs the package without a
 * global install. No secret is written here: the GitHub token is read from the
 * environment at runtime.
 */

import type { McpStdioServerConfig } from '@anthropic-ai/claude-agent-sdk';

/**
 * Build the MCP server map from an environment (defaults to process.env).
 * A function instead of a constant so the token is read when a review starts,
 * after dotenv has loaded .env, and so tests can pass their own environment.
 */
export function buildMcpServersConfig(
  env: NodeJS.ProcessEnv = process.env
): { github: McpStdioServerConfig; eslint: McpStdioServerConfig } {
  return {
    /**
     * GitHub MCP Server: tools for PRs, files and repository contents.
     * The server expects GITHUB_PERSONAL_ACCESS_TOKEN; we map our GITHUB_TOKEN to it.
     * Without a token it still works for public repositories (lower rate limit).
     */
    github: {
      type: 'stdio' as const,
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: {
        GITHUB_PERSONAL_ACCESS_TOKEN: env.GITHUB_TOKEN || '',
        // npx needs PATH (and HOME for its cache) inside the child process.
        PATH: env.PATH || '',
        HOME: env.HOME || ''
      }
    },

    /**
     * ESLint MCP Server: lints files on the local file system. No authentication.
     */
    eslint: {
      type: 'stdio' as const,
      command: 'npx',
      args: ['-y', '@eslint/mcp@latest'],
      env: {
        PATH: env.PATH || '',
        HOME: env.HOME || ''
      }
    }
  };
}

export const mcpServersConfig = buildMcpServersConfig();

/**
 * MCP tools the orchestrator may call. The SDK exposes MCP tools as
 * mcp__<server>__<tool>. Only read operations are listed: the reviewer never
 * writes to GitHub.
 */
export const GITHUB_READ_TOOLS = [
  'mcp__github__get_pull_request',
  'mcp__github__get_pull_request_files',
  'mcp__github__get_file_contents'
] as const;

export const ESLINT_TOOLS = ['mcp__eslint__lint-files'] as const;
