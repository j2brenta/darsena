import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, factory, happy } from './helpers.ts';

sandbox();
const f = await factory();
const prs = await import('../src/prs.ts');
const state = (s: string) => writeFileSync(join(f.home, 'pr-state'), s);
const views = () => f.ghCalls().filter((c) => c[1] === 'view');
beforeEach(() => { f.reset(); rmSync(join(f.home, 'pr-state'), { force: true }); });
const finished = async (key: string) => { f.script(happy()); const id = f.start(key); assert.equal((await f.settle(id)).status, 'done'); return id; };

test('a merged PR is noticed once, with the time from GitHub, by reading only', async () => {
  const id = await finished('PR-1');
  await prs.checkPrs();
  assert.equal(f.db.getSession(id).pr_state, null);
  const active = f.db.getSession(id).active;
  state('MERGED 2026-12-29T10:00:00Z');
  await prs.checkPrs();
  const s = f.db.getSession(id);
  assert.equal(s.pr_state, 'merged');
  assert.equal(s.pr_ended, Date.parse('2026-12-29T10:00:00Z'));
  assert.equal(s.active, active, 'merging is not work on the ticket');
  await prs.checkPrs();
  assert.equal(views().length, 2);
  assert.ok(views().every((c) => c.join(' ').startsWith('pr view https://github.com/')));
});

test('a closed PR and one you marked as done leave the list, and marking can be undone', async () => {
  const closed = await finished('PR-2');
  state('CLOSED 2026-12-29T10:00:00Z');
  await prs.checkPrs();
  assert.equal(f.db.getSession(closed).pr_state, 'closed');
  f.reset(); rmSync(join(f.home, 'pr-state'));
  const id = await finished('PR-3');
  prs.setAside(id, true);
  assert.ok(f.db.getSession(id).cleared);
  prs.setAside(id, false);
  assert.equal(f.db.getSession(id).cleared, null);
  prs.setAside(id, true);
  state('MERGED 2026-12-29T11:00:00Z');
  await prs.checkPrs();
  assert.equal(f.db.getSession(id).pr_state, 'merged', 'a ticket marked as done can still be seen to merge');
});

test('when GitHub cannot be asked, the ticket stays and the reason is kept', async () => {
  const id = await finished('PR-4');
  writeFileSync(join(f.home, 'gh-fail'), '');
  await prs.checkPrs();
  assert.equal(f.db.getSession(id).pr_state, null);
  assert.match(prs.prProblem(), /Bad credentials/);
  f.reset();
  await prs.checkPrs();
  assert.equal(prs.prProblem(), '');
});
