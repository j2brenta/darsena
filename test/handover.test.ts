import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, factory, happy, F, GOOD } from './helpers.ts';

sandbox();
const f = await factory();
beforeEach(() => f.reset());

test('taking over, handing back and cleaning up keep hand edits', async () => {
  f.script(happy({ build: [{ crash: 'boom' }] }));
  const id = f.start('ABC-4');
  await f.settle(id);
  const q = f.open(id)[0];
  assert.equal(q.kind, 'blocked');
  assert.match(q.context, /boom/);
  await f.pipe.answer(q.id, q.options.findIndex((o) => o.action === 'takeover'), '');
  const t = f.db.getSession(id);
  assert.equal(t.status, 'handed_over');
  writeFileSync(join(t.worktree!, F.src), GOOD);
  await f.pipe.resume(id);
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  assert.match(f.git(f.origin, 'show', `${s.branch}:${F.src}`), /n \* 2/);
  await f.pipe.cleanup(id);
  assert.ok(!existsSync(s.worktree!));
});

test('dropping keeps the branch and removes the working copy', async () => {
  f.script(happy({ build: [{ write: { [F.src]: GOOD }, crash: 'boom' }] }));
  const id = f.start('ABC-5');
  const { worktree, branch } = await f.settle(id);
  const q = f.open(id)[0];
  await f.pipe.answer(q.id, q.options.findIndex((o) => o.action === 'drop'), '');
  assert.equal(f.db.getSession(id).status, 'dropped');
  assert.ok(!existsSync(worktree!));
  assert.match(f.git(join(f.home, 'data/repos', String(f.repoId)), 'show', `${branch}:${F.src}`), /n \* 2/);
});

test('a GitHub failure asks for help and continues from the same step', async () => {
  f.script(happy());
  writeFileSync(join(f.home, 'gh-fail'), '');
  const id = f.start('ABC-6');
  const s = await f.settle(id);
  assert.equal(s.stage, 'pr');
  assert.match(f.open(id)[0].context, /Bad credentials/);
  f.reset();
  await f.pipe.answer(f.open(id)[0].id, 0, '');
  assert.equal((await f.settle(id)).status, 'done');
});
