import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AGENTS_DIR, CLAUDE, getEnvForAgents } from './config.ts';
import { addEvent, changed } from './bus.ts';
import { insert, run as sql, type Role } from './db.ts';
import { exec } from './proc.ts';
import { SCHEMAS, type SchemaName } from './schemas.ts';

export interface AgentSpec { model: string; effort: string; tools: string; body: string }

/** Reads agents/<role>.md on every run. Edits need no restart, but Claude Code keeps the
 *  instructions a chat began with, so they apply to new chats only. */
export function loadAgent(role: Role): AgentSpec {
  const text = readFileSync(join(AGENTS_DIR, `${role}.md`), 'utf8');
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new Error(`agents/${role}.md needs a header between --- lines`);
  const head = Object.fromEntries(m[1].split('\n').filter((l) => l.includes(':')).map((l) => {
    const i = l.indexOf(':');
    return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
  }));
  if (!head.model || !head.tools) throw new Error(`agents/${role}.md must set model and tools`);
  return { model: head.model, effort: head.effort ?? 'high', tools: head.tools, body: m[2].trim() };
}

export interface AgentCall {
  session: number; stage: string; role: Role; schema: SchemaName; prompt: string; cwd: string;
  resume?: string; allow: string[]; canEdit: boolean; tools?: string; userSettings: boolean; mcp: boolean;
  budget: number; signal: AbortSignal; timeoutMs: number; onStart: (sid: string) => void;
}
export type AgentResult =
  | { kind: 'ok'; sid: string; output: Record<string, any> }
  | { kind: 'budget'; sid: string }
  | { kind: 'missing'; sid: string }
  | { kind: 'error'; sid: string; message: string };

const cut = (s: string, n = 20_000) => (s.length > n ? `${s.slice(0, n)}\n... ${s.length - n} more characters` : s);
const asText = (c: unknown): string =>
  typeof c === 'string' ? c : Array.isArray(c) ? c.map((x) => (typeof x === 'string' ? x : x.text ?? x.tool_name ?? '')).join('\n') : JSON.stringify(c);

export async function runAgent(c: AgentCall): Promise<AgentResult> {
  const spec = loadAgent(c.role);
  const sid = c.resume ?? randomUUID();
  const runId = insert('runs', { session: c.session, role: c.role, stage: c.stage, claude_sid: sid, status: 'running', started: Date.now() });
  const event = (kind: string, body: unknown) => addEvent(runId, c.session, kind, body);
  event('prompt', { text: c.prompt });
  c.onStart(sid);
  changed(c.session);

  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--model', spec.model, '--effort', spec.effort,
    ...(c.resume ? ['--resume', sid] : ['--session-id', sid]),
    '--json-schema', JSON.stringify(SCHEMAS[c.schema]),
    '--append-system-prompt', spec.body,
    '--tools', c.tools ?? spec.tools,
    '--permission-mode', c.canEdit ? 'acceptEdits' : 'dontAsk', '--permission-prompts', 'none',
    '--max-budget-usd', c.budget.toFixed(4),
    '--setting-sources', c.userSettings ? 'user,project,local' : 'project,local',
    // Rules go through settings, not --allowedTools, because commands may contain commas.
    // The user's own hooks are meant for their interactive sessions, so they are off here.
    '--settings', JSON.stringify({ permissions: { allow: c.allow }, ...(c.userSettings ? { disableAllHooks: true } : {}) }),
    ...(c.mcp ? [] : ['--strict-mcp-config']),
  ];

  let result: Record<string, any> | undefined;
  let buffer = '';
  const onLine = (line: string) => {
    let d: Record<string, any>;
    try { d = JSON.parse(line); } catch { return; }
    if (d.type === 'result') result = d;
    else if (d.type === 'system' && d.subtype === 'permission_denied') event('denied', { tool: d.tool_name });
    else if ((d.type === 'assistant' || d.type === 'user') && Array.isArray(d.message?.content)) {
      const nested = Boolean(d.parent_tool_use_id);
      for (const b of d.message.content) {
        if (b.type === 'text' && d.type === 'assistant') event('text', { text: b.text, nested });
        else if (b.type === 'tool_use' && b.name !== 'StructuredOutput') event('tool', { id: b.id, name: b.name, input: cut(JSON.stringify(b.input)), nested });
        else if (b.type === 'tool_result' && b.content !== 'Structured output provided successfully') event('result', { id: b.tool_use_id, text: cut(asText(b.content)), error: b.is_error === true, nested });
      }
    }
  };
  const finish = (status: string, summary: string) => {
    sql('UPDATE runs SET status=?, summary=?, cost_total=?, ended=?, pid=NULL WHERE id=?', status, summary, result?.total_cost_usd ?? 0, Date.now(), runId);
    changed(c.session);
  };

  let proc;
  try {
    proc = await exec(CLAUDE, args, {
      cwd: c.cwd, signal: c.signal, timeoutMs: c.timeoutMs, stdin: c.prompt,
      env: { ...getEnvForAgents(), FACTORY_ROLE: c.role, FACTORY_STAGE: c.stage },
      onSpawn: (pid) => sql('UPDATE runs SET pid=? WHERE id=?', pid, runId),
      onStdout: (s) => {
        buffer += s;
        const lines = buffer.split('\n');
        buffer = lines.pop()!;
        lines.filter(Boolean).forEach(onLine);
      },
    });
  } catch (e) {
    finish('interrupted', 'Stopped before finishing');
    throw e;
  }
  if (buffer.trim()) onLine(buffer);

  if (result?.startup_failure_reason === 'resume_target_not_found') { finish('error', 'The earlier chat no longer exists'); return { kind: 'missing', sid }; }
  if (result?.subtype === 'error_max_budget_usd') { finish('error', 'Reached the spend limit'); return { kind: 'budget', sid }; }
  if (!result || result.is_error || !result.structured_output) {
    const message = proc.timedOut ? `The agent ran longer than ${Math.round(c.timeoutMs / 60_000)} minutes and was stopped.`
      : (result?.errors?.join('\n') || result?.result || proc.out.trim().slice(-2000) || `claude exited with code ${proc.code} and no result`);
    event('error', { text: message });
    finish('error', message.slice(0, 300));
    return { kind: 'error', sid, message };
  }
  const output = result.structured_output as Record<string, any>;
  event('output', output);
  finish('ok', String(output.summary ?? ''));
  return { kind: 'ok', sid, output };
}
