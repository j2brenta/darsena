import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sandbox } from './helpers.ts';

const home = sandbox();
const { fingerprint, LOAD_ERROR, commandRules } = await import('../src/pipeline.ts');
const { cloneUrl, isTestPath } = await import('../src/git.ts');
const { excerpt } = await import('../src/evidence.ts');
const { detect } = await import('../src/detect.ts');

test('a failure looks the same despite times and ids', () => {
  assert.equal(fingerprint('not ok 1 (12.5ms)\nat 0xff12'), fingerprint('not ok 1 (9ms)\nat 0xab99'));
  assert.notEqual(fingerprint('expected a'), fingerprint('expected b'));
});

test('a long log is cut to the part that explains the failure', () => {
  const log = [...Array(80).fill('ok line'), 'def test_x():', '>   assert f() == 2', 'E   assert 1 == 2', ...Array(80).fill('later')].join('\n');
  assert.match(excerpt(log), /^\.\.\.\n[\s\S]*E   assert 1 == 2[\s\S]*\n\.\.\.$/);
  assert.ok(excerpt(log).split('\n').length < 40);
  assert.equal(excerpt('a\nb\n'), 'a\nb');
});

test('load errors are told apart from failing assertions', () => {
  for (const s of ['SyntaxError: Unexpected token', "Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/x'", 'E   ImportError: no name', 'src/a.ts(1,2): error TS2304', 'FAIL pkg [build failed]']) assert.match(s, LOAD_ERROR);
  for (const s of ['AssertionError: expected 1 to be 2', 'Error: not implemented', '✖ throws a SyntaxError on bad input', "TypeError: x is not a function"]) assert.doesNotMatch(s, LOAD_ERROR);
});

test('agents may only run the configured commands', () => {
  const r = { test: 'cd app && pnpm test', test_files: 'pnpm exec vitest run {files}', lint: '', format: '' } as never;
  assert.deepEqual(commandRules(r), ['Bash(pnpm test)', 'Bash(pnpm test *)', 'Bash(pnpm exec vitest run)', 'Bash(pnpm exec vitest run *)']);
});

test('GitHub addresses in every form become one clone address', () => {
  for (const a of ['o/r', 'https://github.com/o/r', 'https://github.com/o/r.git', 'git@github.com:o/r.git', 'https://github.com/o/r/']) assert.equal(cloneUrl(a), 'https://github.com/o/r.git');
  assert.equal(cloneUrl('/tmp/a/b/c'), '/tmp/a/b/c');
});

test('test files are recognised', () => {
  for (const p of ['src/a.test.ts', 'tests/a.py', 'pkg/test_a.py', 'a_test.go', 'spec/a_spec.rb', 'src/__tests__/a.js']) assert.ok(isTestPath(p), p);
  for (const p of ['src/latest.ts', 'src/contest/a.ts', 'src/testing.ts']) assert.ok(!isTestPath(p), p);
});

test('commands are suggested from project files', () => {
  const dir = (n: string, files: Record<string, string>) => { const d = join(home, n); mkdirSync(d); for (const [k, v] of Object.entries(files)) writeFileSync(join(d, k), v); return detect(d); };
  assert.deepEqual(dir('a', { 'pnpm-lock.yaml': '', 'package.json': '{"scripts":{"test":"vitest run","lint":"eslint ."},"devDependencies":{"vitest":"1"}}' }), { setup: 'pnpm install --frozen-lockfile', test: 'pnpm test', test_files: 'pnpm exec vitest run {files}', lint: 'pnpm run lint', format: '' });
  assert.equal(dir('b', { 'pyproject.toml': '[tool.ruff]', 'uv.lock': '' }).test, 'uv run pytest');
  assert.equal(dir('d', { 'pyproject.toml': '[tool.ruff]', Makefile: 'install:\n\tuv sync --all-extras\n' }).setup, 'uv sync --all-extras');
  assert.equal(dir('c', { README: '' }).test, '');
});
