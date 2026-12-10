import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

/**
 * In-process MCP tool: read a file from a GitHub ref WITH line numbers.
 *
 * Why: in the first live run the subagents read files through the GitHub MCP
 * server (raw text) and had to count lines themselves. Every reported line in
 * PR #2 was off by 1 to 7 lines. Numbering lines in code removes the counting.
 */

export const CODE_TOOLS_SERVER = 'code';
export const READ_FILE_NUMBERED = `mcp__${CODE_TOOLS_SERVER}__read_file_numbered`;

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{
  ok: boolean;
  status: number;
  text(): Promise<string>;
}>;

/**
 * Fetch a file's text at a ref. Public repos: raw.githubusercontent.com (no API
 * rate limit). With a token: the contents API in raw mode (works for private repos).
 */
export async function fetchGitHubFile(
  args: { owner: string; repo: string; path: string; ref: string },
  token?: string,
  fetchImpl: FetchLike = fetch as unknown as FetchLike
): Promise<string> {
  const encPath = args.path.split('/').map(encodeURIComponent).join('/');
  const url = token
    ? `https://api.github.com/repos/${args.owner}/${args.repo}/contents/${encPath}?ref=${encodeURIComponent(args.ref)}`
    : `https://raw.githubusercontent.com/${args.owner}/${args.repo}/${encodeURIComponent(args.ref)}/${encPath}`;
  const headers: Record<string, string> = { 'User-Agent': 'code-review-orchestrator' };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers.Accept = 'application/vnd.github.raw+json';
  }
  const res = await fetchImpl(url, { headers });
  if (!res.ok) {
    throw new Error(`GitHub returned HTTP ${res.status} for ${args.owner}/${args.repo}/${args.path}@${args.ref}`);
  }
  return res.text();
}

/** Prefix every line with its 1-based number: "  7| const x = 1;". */
export function numberLines(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop(); // trailing newline
  const width = String(lines.length).length;
  return lines.map((line, i) => `${String(i + 1).padStart(width)}| ${line}`).join('\n');
}

export function createCodeToolsServer(
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: FetchLike
): McpSdkServerConfigWithInstance {
  return createSdkMcpServer({
    name: CODE_TOOLS_SERVER,
    version: '1.0.0',
    tools: [
      tool(
        'read_file_numbered',
        'Read a file from a GitHub repository at a branch or commit and return it with 1-based line ' +
          'numbers ("N| code"). Use the number before "|" as the line number in findings.',
        {
          owner: z.string().describe('Repository owner, e.g. "udacity"'),
          repo: z.string().describe('Repository name'),
          path: z.string().describe('File path inside the repository'),
          ref: z.string().describe('Branch name or commit SHA (use the PR head branch)')
        },
        async args => {
          try {
            const text = await fetchGitHubFile(args, env.GITHUB_TOKEN || undefined, fetchImpl);
            const numbered = numberLines(text);
            const total = numbered.split('\n').length;
            return {
              content: [{ type: 'text' as const, text: `${args.path} @ ${args.ref} (${total} lines)\n${numbered}` }]
            };
          } catch (error) {
            return {
              content: [{ type: 'text' as const, text: `Error: ${(error as Error).message}` }],
              isError: true
            };
          }
        }
      )
    ]
  });
}
