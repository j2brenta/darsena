import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { sandbox, factory, happy, writeTests, F, GOOD, GOOD_TEST } from './helpers.ts';

sandbox();
const f = await factory();
beforeEach(() => f.reset());
const pick = (id: number, action: string, text = '') => {
  const q = f.open(id)[0];
  return f.pipe.answer(q.id, q.options.findIndex((o) => o.action === action), text);
};

test('edited or deleted tests are restored, including ones that existed before', async () => {
  f.script(happy({ build: [
    { write: { [F.src]: GOOD, [F.test]: '// gone\n' }, remove: ['test/sum.test.js'] },
    { write: { 'test/extra.test.js': GOOD_TEST } },
  ] }));
  const id = f.start('L-5');
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  assert.match(f.calls().filter((c) => c.stage === 'build')[1].prompt, /restored: test\/double\.test\.js, test\/sum\.test\.js/);
  assert.match(f.git(f.origin, 'show', `${s.branch}:${F.test}`), /double\(4\), 8/);
  assert.match(f.git(f.origin, 'show', `${s.branch}:test/sum.test.js`), /sum/);
  assert.match(f.git(f.origin, 'show', `${s.branch}:test/extra.test.js`), /double/, 'new tests are welcome');
});

test('a locked test changes only with approval', async () => {
  const changed = GOOD_TEST.replace('4', '5').replace('8', '10');
  f.script(happy({ build: [
    { out: { status: 'needs_test_change', test_change: { files: [`./${F.test}`], problem: 'wrong number', proposal: '5 and 10' } } },
    { write: { [F.src]: GOOD, [F.test]: changed } },
  ] }));
  const id = f.start('L-6');
  await f.settle(id);
  assert.equal(f.open(id)[0].kind, 'test_change');
  await assert.rejects(f.pipe.answer(f.open(id)[0].id, null, 'sure'), /Choose whether/);
  await pick(id, 'unlock');
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  assert.equal(s.returns, 0);
  assert.match(f.git(f.origin, 'show', `${s.branch}:${F.test}`), /double\(5\), 10/);
});

test('tests that pass too early or do not load go back to the test writer', async () => {
  f.script(happy({ tests: [writeTests(GOOD_TEST, GOOD), writeTests(GOOD_TEST.replace('double.js', 'nope.js')), writeTests()] }));
  const id = f.start('L-7');
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  const t = f.calls().filter((c) => c.stage === 'tests');
  assert.match(t[1].prompt, /pass before the feature exists/);
  assert.match(t[2].prompt, /do not run at all/);
});

test('a human can overrule the check that tests fail properly', async () => {
  f.script(happy({ tests: [writeTests(GOOD_TEST, GOOD)] }));
  const id = f.start('L-8');
  assert.equal((await f.settle(id)).stage, 'red');
  await pick(id, 'accept');
  assert.equal((await f.settle(id)).status, 'done');
});

test('files the test writer does not declare are sent back', async () => {
  const sneaky = writeTests();
  f.script(happy({ tests: [{ ...sneaky, write: { ...sneaky.write, 'src/other.js': 'x' } }, { ...sneaky, remove: ['src/other.js'] }] }));
  const s = await f.settle(f.start('L-9'));
  assert.equal(s.status, 'done');
  assert.match(f.calls().filter((c) => c.stage === 'tests')[1].prompt, /src\/other\.js/);
});
