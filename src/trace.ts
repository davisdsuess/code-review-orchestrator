/**
 * Execution trace: which agent called which tool, in order.
 *
 * Collected from the SDK message stream. Subagent messages carry
 * parent_tool_use_id = the id of the Task call that spawned them, which is how
 * a tool call is attributed to the right agent.
 */

export interface TraceEvent {
  /** Milliseconds since the review started. */
  atMs: number;
  /** "orchestrator" or the subagent name. */
  actor: string;
  /** Tool name as the SDK reports it, e.g. Task, Skill, mcp__github__get_pull_request. */
  tool: string;
  /** Short, human-readable argument summary (never file contents). */
  detail: string;
  /** Set when the tool result came back as an error. */
  error?: string;
  toolUseId: string;
}

export interface RunStats {
  model: string;
  numTurns: number;
  durationMs: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  mcpServers: { name: string; status: string }[];
  skillsAvailable: string[];
  agentsAvailable: string[];
}

const MAX_DETAIL = 90;

/** Summarise tool input for logs and the trace without dumping prompts or code. */
export function summarizeToolInput(tool: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  let s: string;
  if (tool === 'Task') {
    s = `${String(i.subagent_type ?? '?')}: ${String(i.description ?? '')}`;
  } else if (tool === 'Skill') {
    s = String(i.skill ?? i.command ?? i.name ?? '?');
  } else if (tool.startsWith('mcp__github__') || tool.startsWith('mcp__code__')) {
    const ref = typeof (i.ref ?? i.branch) === 'string' ? String(i.ref ?? i.branch).slice(0, 10) : undefined;
    const parts = [i.path, ref, i.pull_number !== undefined ? `#${String(i.pull_number)}` : undefined]
      .filter(v => v !== undefined && v !== '')
      .map(String);
    s = parts.join(' @ ');
  } else {
    s = Object.keys(i).slice(0, 3).join(', ');
  }
  s = s.replace(/\s+/g, ' ').trim();
  return s.length > MAX_DETAIL ? `${s.slice(0, MAX_DETAIL - 1)}…` : s;
}

/** Friendly participant label for the sequence diagram. */
function participantFor(tool: string): string {
  if (tool === 'Skill') return 'Skills';
  if (tool.startsWith('mcp__github__')) return 'GitHubMCP';
  if (tool.startsWith('mcp__eslint__')) return 'ESLintMCP';
  return tool;
}

const mermaidSafe = (s: string): string => s.replace(/[;#:<>"]/g, ' ').replace(/\s+/g, ' ').trim();
const idFor = (actor: string): string => actor.replace(/[^A-Za-z0-9]/g, '');

/**
 * Mermaid sequence diagram of the run (rendered by GitHub in .md files).
 * Task calls become arrows from the orchestrator to the subagent.
 */
export function buildMermaidSequence(events: TraceEvent[]): string {
  const lines = ['sequenceDiagram', '  autonumber', '  participant orchestrator as Orchestrator'];
  const declared = new Set(['orchestrator']);
  const declare = (id: string, label: string) => {
    if (!declared.has(id)) {
      declared.add(id);
      lines.push(`  participant ${id} as ${label}`);
    }
  };
  for (const e of events) {
    const from = idFor(e.actor);
    declare(from, e.actor);
    if (e.tool === 'Task') {
      const sub = e.detail.split(':')[0] ?? 'subagent';
      declare(idFor(sub), sub);
      lines.push(`  ${from}->>${idFor(sub)}: Task ${mermaidSafe(e.detail.slice(sub.length + 1))}${e.error ? ' (error)' : ''}`);
    } else {
      const target = participantFor(e.tool);
      declare(idFor(target), target);
      const short = e.tool.replace(/^mcp__[a-z]+__/, '');
      lines.push(`  ${from}->>${idFor(target)}: ${mermaidSafe(short)} ${mermaidSafe(e.detail)}${e.error ? ' (error)' : ''}`);
    }
  }
  return lines.join('\n');
}

/** Markdown document with run statistics, the Mermaid diagram and a table of every tool call. */
export function renderTraceMarkdown(title: string, events: TraceEvent[], stats?: RunStats): string {
  const counts = new Map<string, number>();
  for (const e of events) counts.set(`${e.actor} → ${e.tool}`, (counts.get(`${e.actor} → ${e.tool}`) ?? 0) + 1);
  const statsBlock = stats
    ? [
        `| Model | Turns | Duration | Cost (USD) | Input tokens | Output tokens |`,
        `|---|---|---|---|---|---|`,
        `| ${stats.model} | ${stats.numTurns} | ${(stats.durationMs / 1000).toFixed(1)} s | ${stats.costUsd.toFixed(4)} | ${stats.inputTokens} | ${stats.outputTokens} |`,
        '',
        `MCP servers: ${stats.mcpServers.map(s => `${s.name}=${s.status}`).join(', ') || 'n/a'}  `,
        `Skills available: ${stats.skillsAvailable.join(', ') || 'n/a'}  `,
        `Subagents available: ${stats.agentsAvailable.join(', ') || 'n/a'}`
      ].join('\n')
    : '';
  const table = [
    '| # | t (s) | Agent | Tool | Detail |',
    '|---|---|---|---|---|',
    ...events.map((e, n) =>
      `| ${n + 1} | ${(e.atMs / 1000).toFixed(1)} | ${e.actor} | ${e.tool} | ${e.detail.replace(/\|/g, '\\|')}${e.error ? ` ⚠️ ${e.error.replace(/\|/g, '\\|').slice(0, 80)}` : ''} |`
    )
  ].join('\n');
  return [
    `# Execution trace: ${title}`,
    '',
    statsBlock,
    '',
    '## Tool calls per agent',
    '',
    ...[...counts.entries()].map(([k, v]) => `- ${k}: ${v}`),
    '',
    '## Sequence',
    '',
    '```mermaid',
    buildMermaidSequence(events),
    '```',
    '',
    '## All tool calls',
    '',
    table,
    ''
  ].join('\n');
}
