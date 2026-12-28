import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { CLAUDE, DATA, PORT, type Settings } from './config.ts';
import { bus } from './bus.ts';
import { all, getRepo, getReview, getSession, getSettings, insert, listQuestions, listSessions, one, run as sql, saveSettings, spent, type Repo, type Session } from './db.ts';
import { detect } from './detect.ts';
import { ensureClone, git, diff } from './git.ts';
import { answer, cleanup, createSession, drop, recover, resume, shutdown, stop, tick } from './pipeline.ts';
import { exec } from './proc.ts';
import { checkPrs, prProblem, setAside } from './prs.ts';

class Bad extends Error {}
const PUBLIC = join(import.meta.dirname, '..', 'public');
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8' };

const text = (v: unknown, name: string, required = false): string => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (required && !s) throw new Bad(`${name} is missing.`);
  return s;
};
const num = (v: unknown, name: string, min: number, max: number): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Bad(`${name} must be between ${min} and ${max}.`);
  return n;
};

function overview() {
  const sessions = listSessions().map((full) => { const { data, ...s } = full; return { ...s, spent: spent(s.id), handover: handover(full), now: activity(full) }; });
  const keys = new Map(sessions.map((s) => [s.id, s]));
  const settings = getSettings();
  return {
    sessions, settings,
    questions: listQuestions().map((q) => ({ ...q, ref: keys.get(q.session)!.ref, title: keys.get(q.session)!.title })),
    running: sessions.filter((s) => s.status === 'running').length,
    repos: all('SELECT * FROM repos ORDER BY name'),
    prProblem: prProblem(),
  };
}

/** What you need to judge a finished ticket before opening its PR. */
function handover(s: Session) {
  if (s.status !== 'done' || s.pr_state || s.cleared) return undefined;
  const review = getReview(s);
  const checks = new Map(all("SELECT name, ok FROM checks WHERE session = ? AND stage = 'checks' ORDER BY id", s.id).map((c) => [c.name as string, !!c.ok]));
  return {
    checks: [...checks].map(([name, ok]) => ({ name, ok })), requirements: s.data.requirements?.length ?? 0, nits: s.data.nits?.length ?? 0, built: s.data.buildSummary ?? '',
    look: review?.sha ? review.requirements.filter((r) => !r.tests.length || !r.code.length || r.missing.length).map((r) => r.id) : [],
  };
}

/** The agent at work on a ticket and the last thing it did. */
function activity(s: Session) {
  const r = s.status === 'running' && one("SELECT id, role, started FROM runs WHERE session = ? AND status = 'running' ORDER BY id DESC LIMIT 1", s.id);
  if (!r) return undefined;
  const step = one("SELECT body FROM events WHERE run = ? AND kind = 'tool' ORDER BY id DESC LIMIT 1", r.id);
  return { role: r.role, started: r.started, step: step && JSON.parse(step.body) };
}

function detail(id: number) {
  const s = getSession(id);
  const { data, ...rest } = s;
  const { sids, pending, ...shown } = data;
  return {
    ...rest, ...shown, spent: spent(id), repo: getRepo(s.repo_id), review: getReview(s),
    questions: listQuestions('session = ?', id),
    runs: all('SELECT * FROM runs WHERE session = ? ORDER BY id', id),
    checks: all('SELECT * FROM checks WHERE session = ? ORDER BY id', id),
    log: all('SELECT * FROM log WHERE session = ? ORDER BY id', id),
  };
}

function repoFields(b: Record<string, unknown>): Omit<Repo, 'id'> {
  const test_files = text(b.test_files, 'Command for specific tests');
  if (test_files && !test_files.includes('{files}')) throw new Bad('The command for specific test files must contain {files}.');
  const address = text(b.address, 'GitHub address', true);
  if (address.startsWith('-')) throw new Bad('That is not a repository address.');
  const base = text(b.base, 'Base branch', true);
  if (!/^[\w][\w./-]*$/.test(base)) throw new Bad('That is not a branch name.');
  return {
    address, base, test_files, name: text(b.name, 'Name') || address.replace(/\.git$/, '').split(/[/:]/).filter(Boolean).slice(-1)[0],
    setup: text(b.setup, ''), test: text(b.test, 'Test command', true), lint: text(b.lint, ''), format: text(b.format, ''),
    skill: text(b.skill, '').replace(/^\//, ''), instructions: text(b.instructions, ''),
  };
}

function settingsFrom(b: any): Settings {
  const old = getSettings();
  const tracker = (k: 'jira' | 'linear') => {
    const server = text(b.trackers?.[k]?.server, 'MCP server name') || old.trackers[k].server;
    if (!/^[\w-]+$/.test(server)) throw new Bad('An MCP server name can only contain letters, digits, - and _.');
    return { ...old.trackers[k], server };
  };
  return {
    concurrency: Math.round(num(b.concurrency, 'Tickets at once', 1, 8)), maxReturns: Math.round(num(b.maxReturns, 'Returns', 1, 10)),
    maxSpendUsd: num(b.maxSpendUsd, 'Spend limit', 0.5, 200), maxProdLines: Math.round(num(b.maxProdLines, 'Line limit', 50, 20_000)),
    agentMinutes: num(b.agentMinutes, 'Agent minutes', 1, 480), commandMinutes: num(b.commandMinutes, 'Command minutes', 1, 240),
    trackers: { jira: tracker('jira'), linear: tracker('linear') },
  };
}

type Api = (id: number, body: any, url: URL) => unknown;
const routes: [string, RegExp, Api][] = [
  ['GET', /^\/api\/state$/, overview],
  ['GET', /^\/api\/sessions\/(\d+)$/, (id) => detail(id)],
  ['GET', /^\/api\/runs\/(\d+)\/events$/, (id) => all('SELECT * FROM events WHERE run = ? ORDER BY id', id).map((e) => ({ ...e, body: JSON.parse(e.body) }))],
  ['GET', /^\/api\/sessions\/(\d+)\/diff$/, async (id) => {
    const s = getSession(id);
    if (!s.base_sha) return { diff: '' };
    if (s.worktree && existsSync(s.worktree)) return { diff: await diff(s.worktree, s.base_sha) };
    return { diff: await git(join(DATA, 'repos', String(s.repo_id)), ['diff', '--no-renames', `${s.base_sha}..${s.branch}`]) };
  }],
  ['POST', /^\/api\/sessions$/, (_, b) => {
    const repoId = num(b.repoId, 'Repository', 1, 1e9);
    if (!one('SELECT id FROM repos WHERE id = ?', repoId)) throw new Bad('Add a repository first.');
    if (b.source === 'pasted') {
      const title = text(b.title, 'Title', true);
      return { id: createSession({ source: 'pasted', ref: text(b.key, '') || 'Pasted', repoId, ticket: { key: text(b.key, ''), title, url: '', body: text(b.body, 'Description', true), comments: '' } }) };
    }
    if (b.source !== 'jira' && b.source !== 'linear') throw new Bad('Choose Jira or Linear.');
    return { id: createSession({ source: b.source, ref: text(b.ref, 'Ticket link or key', true), repoId }) };
  }],
  ['POST', /^\/api\/questions\/(\d+)\/answer$/, async (id, b) => { await answer(id, b.choice === null || b.choice === undefined ? null : Number(b.choice), text(b.text, '')); return {}; }],
  ['POST', /^\/api\/sessions\/(\d+)\/stop$/, async (id) => { await stop(id); return {}; }],
  ['POST', /^\/api\/sessions\/(\d+)\/continue$/, async (id) => { await resume(id); return {}; }],
  ['POST', /^\/api\/sessions\/(\d+)\/drop$/, async (id) => { await drop(getSession(id)); return {}; }],
  ['POST', /^\/api\/sessions\/(\d+)\/cleanup$/, async (id) => { await cleanup(id); return {}; }],
  ['POST', /^\/api\/sessions\/(\d+)\/clear$/, (id) => { setAside(id, true); return {}; }],
  ['POST', /^\/api\/sessions\/(\d+)\/unclear$/, (id) => { setAside(id, false); return {}; }],
  ['POST', /^\/api\/prs\/check$/, () => { void checkPrs(5_000); return {}; }],
  ['POST', /^\/api\/repos$/, (_, b) => ({ id: insert('repos', { ...repoFields(b) }) })],
  ['PUT', /^\/api\/repos\/(\d+)$/, (id, b) => {
    const f = repoFields(b);
    if (f.address !== getRepo(id).address && one('SELECT id FROM sessions WHERE repo_id = ?', id)) throw new Bad('This repository already has tickets. Add the new address as a separate repository.');
    sql(`UPDATE repos SET ${Object.keys(f).map((k) => `${k}=?`).join(', ')} WHERE id = ?`, ...Object.values(f), id);
    return {};
  }],
  ['POST', /^\/api\/repos\/detect$/, async (_, b) => {
    // Cloned once under a throwaway id, only to read the default branch and project files.
    const address = text(b.address, 'GitHub address', true);
    if (address.startsWith('-')) throw new Bad('That is not a repository address.');
    const { rmSync } = await import('node:fs');
    const id = -Date.now();
    const dir = join(DATA, 'repos', String(id));
    try {
      await ensureClone({ id, address });
      const base = (await git(dir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
      return { base, ...detect(dir) };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }],
  ['PUT', /^\/api\/settings$/, (_, b) => { saveSettings(settingsFrom(b)); tick(); return {}; }],
  ['GET', /^\/api\/trackers$/, async () => {
    const r = await exec(CLAUDE, ['mcp', 'list'], { cwd: DATA, timeoutMs: 60_000 });
    const t = getSettings().trackers;
    const state = (name: string) => {
      const line = r.out.split('\n').find((l) => l.startsWith(`${name}:`));
      return !line ? 'missing' : /Connected/.test(line) ? 'connected' : 'signin';
    };
    return { jira: state(t.jira.server), linear: state(t.linear.server) };
  }],
];

async function readBody(req: IncomingMessage): Promise<unknown> {
  let s = '';
  for await (const chunk of req) { s += chunk; if (s.length > 2_000_000) throw new Bad('That is too long.'); }
  try { return s ? JSON.parse(s) : {}; } catch { throw new Bad('The request was not valid JSON.'); }
}

const send = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

/** This server can run code on the machine, so other websites open in the same browser must not reach it. */
function allowed(req: IncomingMessage): boolean {
  const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`];
  if (!hosts.includes(req.headers.host ?? '')) return false;
  const origin = req.headers.origin;
  if (origin && !hosts.some((h) => origin === `http://${h}`)) return false;
  return req.method === 'GET' || /^application\/json/.test(req.headers['content-type'] ?? '');
}

const server = createServer(async (req, res) => {
  try {
    if (!allowed(req)) return send(res, 403, { error: 'Requests are only accepted from the factory page itself.' });
    const url = new URL(req.url!, `http://localhost:${PORT}`);
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
      res.write('retry: 1000\n\n');
      const push = (m: unknown) => res.write(`data: ${JSON.stringify(m)}\n\n`);
      const beat = setInterval(() => res.write(': \n\n'), 20_000);
      bus.on('push', push);
      void checkPrs(30_000);
      req.on('close', () => { clearInterval(beat); bus.off('push', push); });
      return;
    }
    for (const [method, re, fn] of routes) {
      const m = re.exec(url.pathname);
      if (m && method === req.method) return send(res, 200, await fn(Number(m[1]), method === 'GET' ? {} : await readBody(req), url));
    }
    if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found.' });
    // Pages are drawn by app.js; only plain file names are served, so no path can leave the folder.
    const name = /^\/[\w-]+\.\w+$/.test(url.pathname) ? url.pathname.slice(1) : 'index.html';
    const file = join(PUBLIC, name);
    if (!existsSync(file)) return send(res, 404, { error: 'Not found.' });
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache', 'content-security-policy': "default-src 'self'; style-src 'self'" });
    res.end(readFileSync(file));
  } catch (e) {
    if (res.headersSent) return void res.end();
    send(res, 400, { error: e instanceof Error ? e.message : String(e) });
  }
});

server.on('error', (e: NodeJS.ErrnoException) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Is the factory already running? Set FACTORY_PORT to use another one.` : e.message);
  process.exit(1);
});
// Listen first: a second copy must fail on the port before it touches the first one's tickets.
server.listen(PORT, '127.0.0.1', async () => {
  await recover();
  tick();
  // GitHub is only asked while someone has a page open.
  setInterval(() => { if (bus.listenerCount('push')) void checkPrs(); }, 120_000).unref();
  console.log(`Software factory: http://localhost:${PORT}\nData: ${DATA}`);
});

let leaving = false;
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, async () => {
  if (leaving) process.exit(1);
  leaving = true;
  console.log('\nStopping agents. Tickets continue from here next time.');
  await shutdown();
  process.exit(0);
});
