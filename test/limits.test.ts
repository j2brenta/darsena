import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, factory, happy, wrong, F, GOOD } from './helpers.ts';

sandbox();
const f = await factory();
beforeEach(() => f.reset());
const pick = (id: number, action: string, text = '') => {
  const q = f.open(id)[0];
  return f.pipe.answer(q.id, q.options.findIndex((o) => o.action === action), text);
};

test('the same failure twice stops the loop, and guidance gets it going again', async () => {
  f.script(happy({ build: [{ write: { [F.src]: wrong(3) } }, { write: { [F.src]: wrong(3) } }, { write: { [F.src]: GOOD } }] }));
  const id = f.start('L-1');
  const s = await f.settle(id);
  assert.equal(s.status, 'waiting');
  const q = f.open(id)[0];
  assert.equal(q.kind, 'breaker');
  assert.match(q.problem, /same failure/);
  assert.deepEqual(q.evidence.map((e) => e.kind), ['output', 'diff']);
  assert.match((q.evidence[0] as { text: string }).text, /AssertionError|not ok|✖/);
  assert.match((q.evidence[1] as { text: string }).text, /\+export const double = \(\) => 'xxx'/);
  assert.doesNotMatch(q.context, /AssertionError/, 'the log is shown once');
  assert.equal(f.git(f.db.getSession(id).worktree!, 'diff', '--cached', '--name-only'), '', 'collecting evidence stages nothing');
  assert.equal(f.calls().filter((c) => c.stage === 'build').length, 2);
  await pick(id, 'retry', 'Multiply by two');
  assert.equal((await f.settle(id)).status, 'done');
  assert.match(f.calls().filter((c) => c.stage === 'build')[2].prompt, /tests failed[\s\S]*Multiply by two/);
});

test('three returns with different failures stop the loop', async () => {
  f.script(happy({ build: [1, 2, 3, 4, 5].map((n) => ({ write: { [F.src]: `export const double = () => { throw new Error('${'abcde'.slice(0, n)}'); };\n` } })) }));
  const id = f.start('L-2');
  const s = await f.settle(id);
  assert.match(f.open(id)[0].problem, /gone back 3 times/);
  assert.equal(s.returns, 3);
  assert.equal(f.calls().filter((c) => c.stage === 'build').length, 4);
});

test('the spend limit stops the ticket and can be raised', async () => {
  f.script(happy({ build: [{ cost: 9.9, budget: true }, { write: { [F.src]: GOOD } }] }));
  const id = f.start('L-3');
  await f.settle(id);
  assert.match(f.open(id)[0].problem, /spend limit of \$10\.00/);
  const budget = f.calls().find((c) => c.stage === 'build')!;
  assert.equal(budget.args[budget.args.indexOf('--max-budget-usd') + 1], '9.7000', 'an agent only gets what is left');
  await pick(id, 'retry');
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  assert.ok(s.spend_limit > 20);
});

test('an oversized change needs approval once', async () => {
  f.script(happy({ build: [{ write: { [F.src]: GOOD + '// line\n'.repeat(1001) } }] }));
  const id = f.start('L-4');
  const s = await f.settle(id);
  assert.equal(s.stage, 'checks');
  assert.match(f.open(id)[0].problem, /over the limit of 1000/);
  await pick(id, 'accept');
  assert.equal((await f.settle(id)).status, 'done');
});

test('stopping interrupts the agent and continuing resumes its chat', async () => {
  f.script(happy({ build: [{ sleep: 60_000 }, { write: { [F.src]: GOOD } }] }));
  const id = f.start('L-10');
  while (!f.calls().some((c) => c.stage === 'build')) await new Promise((r) => setTimeout(r, 25));
  await f.pipe.stop(id);
  assert.equal(f.db.getSession(id).status, 'paused');
  await f.pipe.resume(id);
  assert.equal((await f.settle(id)).status, 'done');
  const [a, b] = f.calls().filter((c) => c.stage === 'build');
  assert.equal(a.sid, b.sid);
  assert.match(b.prompt, /You were interrupted/);
});
