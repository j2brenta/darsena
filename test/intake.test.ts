import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, factory, happy, F, GOOD } from './helpers.ts';

sandbox();
const f = await factory({ files: { 'test/flag.test.js': "import { test } from 'node:test';\nimport { existsSync } from 'node:fs';\nimport assert from 'node:assert';\ntest('flag', () => assert.ok(!existsSync('broken')));\n" } });
beforeEach(() => f.reset());

test('a Linear ticket is read with read-only tools and copied', async () => {
  f.script(happy({ intake: [{ out: { key: 'ENG-9', title: 'Add double', url: 'https://linear.app/x/ENG-9', body: 'Body `code`', comments: 'Ann: ok' } }] }));
  const id = f.pipe.createSession({ source: 'linear', ref: 'https://linear.app/x/issue/ENG-9', repoId: f.repoId });
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  assert.equal(s.ref, 'ENG-9');
  const [fetch, check] = f.calls();
  const settings = JSON.parse(fetch.args[fetch.args.indexOf('--settings') + 1]);
  assert.deepEqual(settings.permissions.allow, ['Get*', 'List*', 'Search*', 'Retrieve*', 'Describe*'].map((t) => `mcp__linear-server__${t}`));
  assert.ok(!fetch.args.includes('--strict-mcp-config'));
  assert.ok(check.args.includes('--strict-mcp-config'), 'later agents get no MCP servers');
  assert.match(check.prompt, /Body `code`[\s\S]*Ann: ok/);
});

test('an unreadable ticket asks for help', async () => {
  f.script(happy({ intake: [{ out: { status: 'not_found', summary: 'Not signed in' } }] }));
  const id = f.pipe.createSession({ source: 'jira', ref: 'X-1', repoId: f.repoId });
  assert.equal((await f.settle(id)).status, 'waiting');
  assert.match(f.open(id)[0].context, /Not signed in[\s\S]*"atlassian"/);
});

test('two tickets run side by side and a third waits', async () => {
  f.script(happy({ validate: [{ sleep: 700, out: happy().validate[0].out }] as never }));
  const ids = ['P-1', 'P-2', 'P-3'].map((k) => f.start(k));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(ids.map((i) => f.db.getSession(i).status), ['running', 'running', 'queued']);
  for (const i of ids) assert.equal((await f.settle(i)).status, 'done');
});

test('failing tests on the base branch stop the ticket until the base is fixed', async () => {
  f.script(happy({ build: [{ write: { [F.src]: GOOD } }] }));
  const work = join(f.home, 'work');
  const push = (msg: string) => { f.git(work, 'add', '-A'); f.git(work, 'commit', '-qm', msg); f.git(work, 'push', '-q', f.origin, 'main'); };
  writeFileSync(join(work, 'broken'), ''); push('break');
  const id = f.start('B-1');
  await f.settle(id);
  assert.match(f.open(id)[0].problem, /already fail on main/);
  f.git(work, 'rm', '-q', 'broken'); push('fix');
  await f.pipe.answer(f.open(id)[0].id, 0, '');
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  assert.equal(s.base_sha, f.git(work, 'rev-parse', 'HEAD').trim(), 'the retry starts from the fixed base');
});

test('lint that already fails on the base branch is not blamed on the builder', async () => {
  f.script(happy());
  f.db.run("UPDATE repos SET lint = 'echo old problem; exit 1' WHERE id = ?", f.repoId);
  const id = f.start('B-2');
  await f.settle(id);
  assert.match(f.open(id)[0].problem, /Lint already fails on main/);
  assert.equal(f.calls().length, 0, 'no agent has been paid for');
  f.db.run("UPDATE repos SET lint = '' WHERE id = ?", f.repoId);
  await f.pipe.answer(f.open(id)[0].id, 0, '');
  assert.equal((await f.settle(id)).status, 'done');
});
