import { spawn } from 'node:child_process';

export class Stopped extends Error { constructor() { super('Stopped'); } }

/** Variables a parent Claude Code session sets for its own children; agents must not inherit them. */
const PARENT_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(ENTRYPOINT|EXECPATH|SESSION_ID|CHILD_\w+|MESSAGING_\w+|SESSION_ATTENDED|STARTER_\w+|SSE_PORT))$/;
export const cleanEnv = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !PARENT_VARS.test(k))), ...extra,
});

export interface ProcResult { code: number; out: string; timedOut: boolean }
export interface ProcOptions {
  cwd?: string; env?: Record<string, string>; signal?: AbortSignal; timeoutMs?: number; stdin?: string;
  onStdout?: (chunk: string) => void; onSpawn?: (pid: number) => void;
}

const KEEP = 400_000;

/** Runs a program in its own process group, so stopping it also stops whatever it started. */
export function exec(cmd: string, args: string[], o: ProcOptions = {}): Promise<ProcResult> {
  return new Promise((resolve, reject) => {
    if (o.signal?.aborted) return reject(new Stopped());
    const child = spawn(cmd, args, { cwd: o.cwd, env: cleanEnv(o.env), detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', timedOut = false, killTimer: NodeJS.Timeout | undefined;
    const kill = () => {
      const send = (sig: NodeJS.Signals) => { try { process.kill(-child.pid!, sig); } catch { /* already gone */ } };
      send('SIGTERM');
      killTimer = setTimeout(() => send('SIGKILL'), 5000);
    };
    const timer = o.timeoutMs ? setTimeout(() => { timedOut = true; kill(); }, o.timeoutMs) : undefined;
    o.signal?.addEventListener('abort', kill, { once: true });
    const done = () => { clearTimeout(timer); clearTimeout(killTimer); o.signal?.removeEventListener('abort', kill); };
    const add = (s: string) => { out += s; if (out.length > KEEP * 2) out = out.slice(-KEEP); };
    child.stdout.setEncoding('utf8').on('data', (s: string) => { o.onStdout ? o.onStdout(s) : add(s); });
    child.stderr.setEncoding('utf8').on('data', add);
    child.on('spawn', () => o.onSpawn?.(child.pid!));
    child.on('error', (e) => { done(); reject(e); });
    child.on('close', (code) => {
      done();
      if (o.signal?.aborted) reject(new Stopped());
      else resolve({ code: code ?? 1, out, timedOut });
    });
    child.stdin.on('error', () => { /* the program did not read its input */ });
    child.stdin.end(o.stdin ?? '');
  });
}

export const shell = (command: string, o: ProcOptions = {}): Promise<ProcResult> => exec('/bin/sh', ['-c', command], o);
