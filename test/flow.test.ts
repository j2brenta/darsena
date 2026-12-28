import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox, factory, happy, met, F, GOOD, writeTests } from './helpers.ts';

sandbox();
const f = await factory({ files: { 'fmt.mjs': "import { appendFileSync, readFileSync } from 'node:fs';\nif (!readFileSync('test/double.test.js','utf8').includes('// fmt')) appendFileSync('test/double.test.js', '// fmt\\n');\n" }, repo: { lint: 'node --check src/sum.js', format: 'node fmt.mjs', setup: 'mkdir -p vendor_modules && touch vendor_modules/x' } });
beforeEach(() => f.reset());

test('a ticket goes from start to a ready PR', async () => {
  f.script(happy());
  const s = await f.settle(f.start());
  assert.equal(s.status, 'done');
  assert.equal(s.pr_url, 'https://github.com/o/r/pull/7');
  assert.equal(s.branch, 'factory/ABC-1-add-double');
  assert.deepEqual(f.git(f.origin, 'log', '--format=%s', `main..${s.branch}`).trim().split('\n'), ['ABC-1: Add double', 'ABC-1: add failing tests']);
  assert.deepEqual(f.git(f.origin, 'diff', '--name-only', `main..${s.branch}`).trim().split('\n'), [F.src, F.test], 'setup leftovers stay out');
  assert.match(f.git(f.origin, 'show', `${s.branch}:${F.test}`), /\/\/ fmt/, 'tests are formatted before they are locked');
  const gh = f.ghCalls();
  assert.deepEqual(gh.map((c) => c[1]), ['list', 'create', 'ready']);
  assert.ok(gh[1].includes('--draft'));
  assert.ok(!gh.some((c) => c.includes('merge')));

  const r = f.db.getReview(s)!;
  assert.equal(r.sha, f.git(f.origin, 'rev-parse', s.branch!).trim(), 'the review is of the version in the PR');
  assert.deepEqual(r.requirements[0].code[0], { file: F.src, note: 'doubles', lines: [{ n: 1, text: GOOD.trim(), changed: true }] });
  assert.match(r.requirements[0].tests[0].lines[0].text, /double\(4\), 8/);
  assert.deepEqual([r.requirements[0].missing, r.loose], [[], []]);

  const calls = f.calls();
  assert.deepEqual(calls.map((c) => c.role), ['checker', 'tester', 'reviewer', 'builder', 'reviewer', 'reviewer']);
  assert.equal(new Set(calls.filter((c) => c.role === 'reviewer').map((c) => c.sid)).size, 3, 'every review starts fresh');
  for (const c of calls.filter((x) => ['reviewer', 'checker'].includes(x.role))) {
    assert.equal(c.args[c.args.indexOf('--tools') + 1], 'Read,Grep,Glob');
    assert.equal(c.args[c.args.indexOf('--permission-mode') + 1], 'dontAsk');
  }
  for (const c of calls) assert.ok(!c.env.includes('CLAUDECODE') && !c.env.includes('CLAUDE_CODE_SESSION_ID'));
});

test('one agent can ask several questions and continues once all are answered', async () => {
  const q = (problem: string) => ({ places: [{ file: 'src/sum.js', line: 1, note: 'adds' }, { file: '../../../../etc/hosts', line: 1, note: '' }], problem, context: 'c', reason: 'r', recommended: 1, options: [{ label: 'A', detail: 'a' }, { label: 'B', detail: 'b' }] });
  f.script(happy({ validate: [{ out: { status: 'needs_input', questions: [q('Which name?'), q('Which unit?')] } }, happy().validate[0]] as never }));
  const id = f.start('ABC-2');
  assert.equal((await f.settle(id)).status, 'waiting');
  const [a, b] = f.open(id);
  assert.equal(a.recommended, 1);
  assert.deepEqual(a.evidence, [{ kind: 'code', title: 'src/sum.js:1', note: 'adds', lines: [{ n: 1, text: 'export const sum = (a, b) => a + b;', mark: true }] }], 'the lines are shown, and nothing outside the working copy is');
  await f.pipe.answer(a.id, 1, '');
  assert.equal(f.db.getSession(id).status, 'waiting', 'one question is still open');
  await assert.rejects(f.pipe.answer(a.id, 0, ''), /already answered/);
  await f.pipe.answer(b.id, null, 'Use metres');
  const s = await f.settle(id);
  assert.equal(s.status, 'done');
  const [first, second, tester] = f.calls();
  assert.equal(second.sid, first.sid);
  assert.ok(second.resumed);
  assert.match(second.prompt, /Which name\?\nAnswer: B: b[\s\S]*Which unit\?\nAnswer: Use metres/);
  assert.match(tester.prompt, /Use metres/, 'later agents see the decision');
});

test('review problems go back to the same builder chat, and the PR is updated rather than reopened', async () => {
  f.script(happy({
    build: [{ write: { [F.src]: GOOD }, out: { summary: 'Fixed the leftover', change: 'Doubles numbers.' } }],
    test_review: [{ out: { findings: [{ severity: 'must_fix', file: F.test, line: 1, title: 'No zero case', detail: 'd' }] } }, { out: { findings: [] } }],
    review: [{ out: { findings: [], requirements: [] } }, { out: { findings: [{ severity: 'nit', file: '', line: 0, title: 'Name', detail: 'd' }], requirements: met } }],
    pr_review: [{ out: { findings: [{ severity: 'must_fix', file: F.src, line: 1, title: 'Leftover', detail: 'd' }], requirements: met } }, { out: { findings: [], requirements: met } }],
  }));
  const s = await f.settle(f.start('ABC-3'));
  assert.equal(s.status, 'done');
  assert.equal(s.returns, 2);
  assert.equal(s.data.nits!.length, 1);
  assert.match(f.ghCalls().find((c) => c[1] === 'edit')!.at(-1)!, /^Ticket: .*\n\nDoubles numbers\./, 'the PR describes the whole change, not the last fix');
  const by = (stage: string) => f.calls().filter((c) => c.stage === stage);
  assert.match(by('tests')[1].prompt, /No zero case/);
  assert.equal(by('build').length, 3);
  assert.equal(new Set(by('build').map((c) => c.sid)).size, 1);
  assert.match(by('build')[1].prompt, /R1 is not met/, 'a requirement the reviewer skipped counts as unmet');
  assert.deepEqual(f.ghCalls().map((c) => c[1]), ['list', 'create', 'edit', 'ready']);
  // Claude reports running totals: 1 checker + 2 tester + 3 builder + 7 reviewer runs at $0.10 each.
  assert.equal(f.db.spent(s.id).toFixed(2), '1.30');
});

test('the ticket copy and the transcript are kept', async () => {
  f.script(happy({ tests: [writeTests()] }));
  const id = f.start('ABC-7');
  await f.settle(id);
  assert.match(readFileSync(join(f.home, 'data/tickets', String(id), 'ticket.md'), 'utf8'), /# ABC-7: Add double/);
  const kinds = f.db.all('SELECT e.kind FROM events e JOIN runs r ON r.id = e.run WHERE r.session = ? AND r.stage = ? ORDER BY e.id', id, 'build').map((e) => e.kind);
  assert.deepEqual(kinds, ['prompt', 'text', 'tool', 'result', 'output']);
});

test('the review shows code nobody asked for and lines the reviewer made up', async () => {
  const extra = `${GOOD}export const triple = (n) => n * 3;\n`;
  f.script(happy({
    build: [{ write: { [F.src]: extra } }],
    pr_review: [{ out: { findings: [], requirements: [{ ...met[0], tests: [{ file: F.test, start: 400, end: 401, note: '' }] }] } }],
  }));
  const s = await f.settle(f.start('ABC-8'));
  assert.equal(s.status, 'done');
  const r = f.db.getReview(s)!;
  assert.deepEqual(r.loose.map((x) => x.lines.map((l) => l.text)), [['export const triple = (n) => n * 3;']]);
  assert.deepEqual([r.requirements[0].tests, r.requirements[0].missing], [[], [`${F.test}:400`]]);
  await f.pipe.cleanup(s.id);
  assert.equal(f.db.getReview(f.db.getSession(s.id))!.loose.length, 1, 'the review outlives the working copy');
});
