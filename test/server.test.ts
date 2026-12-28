import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { request } from 'node:http';
import { join } from 'node:path';
import { sandbox, factory, happy, F, GOOD } from './helpers.ts';

sandbox();
const PORT = 20_000 + (process.pid % 20_000);
process.env.FACTORY_PORT = String(PORT);
const f = await factory();
let child: ChildProcess;
const boot = async () => {
  child = spawn(process.execPath, [join(import.meta.dirname, '../src/server.ts')], { env: process.env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise<void>((ok, bad) => { child.stdout!.on('data', (d) => String(d).includes('Software factory') && ok()); child.on('exit', (c) => bad(new Error(`exit ${c}`))); });
};
after(() => child?.kill('SIGKILL'));

const call = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  new Promise<{ status: number; body: any }>((ok, bad) => {
    const r = request({ host: '127.0.0.1', port: PORT, method, path, headers: { host: `localhost:${PORT}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d)).on('end', () => ok({ status: res.statusCode!, body: s.startsWith('{') || s.startsWith('[') ? JSON.parse(s) : s }));
    });
    r.on('error', bad);
    r.end(body ? JSON.stringify(body) : undefined);
  });
const until = async <T>(fn: () => Promise<T | false | undefined>): Promise<T> => {
  for (let i = 0; i < 800; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error('Timed out');
};
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

await boot();

test('other websites cannot reach the server', async () => {
  assert.equal((await call('GET', '/api/state')).status, 200);
  assert.equal((await call('GET', '/api/state', undefined, { host: 'evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/sessions', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('POST', '/api/sessions', {}, { 'content-type': 'text/plain' })).status, 403);
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%2fpackage.json']) assert.doesNotMatch(String((await call('GET', p)).body), /software-factory",/);
});

test('every file a page needs is served with the right type', async () => {
  const get = (path: string) => new Promise<{ status: number; type: string; text: string }>((ok, bad) => {
    request({ host: '127.0.0.1', port: PORT, path, headers: { host: `localhost:${PORT}` } }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d)).on('end', () => ok({ status: res.statusCode!, type: String(res.headers['content-type']), text: s }));
    }).on('error', bad).end();
  });
  const TYPE: Record<string, RegExp> = { js: /javascript/, css: /css/, svg: /svg/, woff2: /^font\/woff2$/ };
  for (const page of ['/', '/needs-you', '/ready', '/settings', '/t/1']) assert.match((await get(page)).text, /app\.js/);
  const files = [...(await get('/')).text.matchAll(/(?:href|src)="(\/[\w.-]+)"/g)].map((m) => m[1]!);
  files.push('/theme.js', '/lib.js', '/next.js', '/dom.js', '/roster.js', ...[...((await get('/fonts.css')).text + (await get('/style.css')).text).matchAll(/url\(([\w.-]+)\)/g)].map((m) => `/${m[1]}`));
  assert.ok(files.length >= 11);
  for (const file of files) {
    const { status, type } = await get(file);
    assert.equal(status, 200, file);
    assert.match(type, TYPE[file.split('.').pop()!]!, file);
  }
});

test('repositories and settings are validated', async () => {
  const repo = { address: f.origin, base: 'main', test: 'npm test' };
  assert.match((await call('POST', '/api/repos', { ...repo, test: '' })).body.error, /Test command is missing/);
  assert.match((await call('POST', '/api/repos', { ...repo, test_files: 'node --test' })).body.error, /\{files\}/);
  assert.match((await call('POST', '/api/repos', { ...repo, address: '--upload-pack=x' })).body.error, /not a repository/);
  assert.equal((await call('POST', '/api/repos', repo)).status, 200);
  const found = await call('POST', '/api/repos/detect', { address: f.origin });
  assert.deepEqual([found.body.base, found.body.test, found.body.test_files], ['main', 'npm test', 'node --test {files}']);
  assert.match((await call('PUT', '/api/settings', { concurrency: 99 })).body.error, /between 1 and 8/);
  assert.deepEqual((await call('GET', '/api/trackers')).body, { jira: 'signin', linear: 'connected' });
});

test('after a crash the stray agent is stopped and the ticket finishes', async () => {
  f.script(happy({ build: [{ sleep: 120_000 }, { write: { [F.src]: GOOD } }] }));
  const { id } = (await call('POST', '/api/sessions', { source: 'pasted', key: 'C-1', title: 'Add double', body: 'b', repoId: f.repoId })).body;
  const run = await until(async () => (await call('GET', `/api/sessions/${id}`)).body.runs.find((r: any) => r.stage === 'build' && r.pid));
  await until(async () => f.calls().some((c) => c.stage === 'build'));
  child.kill('SIGKILL');
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(alive(run.pid), 'the agent outlives a crash');
  await boot();
  const s = await until(async () => { const b = (await call('GET', `/api/sessions/${id}`)).body; return b.status === 'done' && b; });
  assert.ok(!alive(run.pid));
  assert.deepEqual(s.runs.filter((r: any) => r.stage === 'build').map((r: any) => r.status), ['interrupted', 'ok']);
  assert.match((await call('GET', `/api/sessions/${id}/diff`)).body.diff, /n \* 2/);
  const events = (await call('GET', `/api/runs/${s.runs[0].id}/events`)).body;
  assert.equal(events[0].kind, 'prompt');
});

test('a normal exit stops agents and keeps the ticket queued', async () => {
  f.script(happy({ validate: [{ sleep: 120_000 }] as never }));
  const { id } = (await call('POST', '/api/sessions', { source: 'pasted', key: 'C-2', title: 'Add double', body: 'b', repoId: f.repoId })).body;
  const run = await until(async () => (await call('GET', `/api/sessions/${id}`)).body.runs.find((r: any) => r.pid));
  const exit = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  assert.equal(await exit, 0);
  assert.ok(!alive(run.pid));
  assert.equal(f.db.getSession(id).status, 'queued');
});
