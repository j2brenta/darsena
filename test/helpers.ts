import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Must run before anything from src is imported, because src reads these on load. */
export function sandbox() {
  const home = mkdtempSync(join(tmpdir(), 'factory-test-'));
  Object.assign(process.env, {
    FAKE_HOME: home, FACTORY_DATA: join(home, 'data'), FACTORY_NOTIFY: '0',
    FACTORY_CLAUDE: join(import.meta.dirname, 'fake-claude.mjs'), FACTORY_GH: join(import.meta.dirname, 'fake-gh.mjs'),
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com',
  });
  // `node --test` inside a test run would otherwise report to the outer runner.
  delete process.env.NODE_TEST_CONTEXT;
  process.on('exit', () => rmSync(home, { recursive: true, force: true }));
  return home;
}

const sh = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' });

export function makeRepo(home: string, files: Record<string, string> = {}): string {
  const work = join(home, 'work'), origin = join(home, 'origin.git');
  const all: Record<string, string> = {
    'package.json': '{"name":"demo","type":"module","scripts":{"test":"node --test"}}',
    'src/sum.js': 'export const sum = (a, b) => a + b;\n',
    'test/sum.test.js': "import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { sum } from '../src/sum.js';\ntest('sum', () => assert.equal(sum(1, 2), 3));\n",
    ...files,
  };
  for (const [f, body] of Object.entries(all)) { mkdirSync(join(work, f, '..'), { recursive: true }); writeFileSync(join(work, f), body); }
  sh(work, 'init', '-q', '-b', 'main'); sh(work, 'add', '-A'); sh(work, 'commit', '-qm', 'init');
  sh(home, 'clone', '-q', '--bare', work, origin);
  return origin;
}

const TEST = (body: string) => `import { test } from 'node:test';\nimport assert from 'node:assert';\nimport { double } from '../src/double.js';\ntest('double', () => { ${body} });\n`;
export const F = { test: 'test/double.test.js', src: 'src/double.js' };
export const GOOD_TEST = TEST('assert.equal(double(4), 8);');
export const STUB = "export const double = () => { throw new Error('not implemented'); };\n";
export const GOOD = 'export const double = (n) => n * 2;\n';
export const wrong = (n: number) => `export const double = () => '${'x'.repeat(n)}';\n`;
const coverage = [{ requirement: 'R1', tests: 'double' }];
export const met = [{ id: 'R1', met: true, evidence: 'src/double.js', code: [{ file: F.src, start: 1, end: 1, note: 'doubles' }], tests: [{ file: F.test, start: 4, end: 4, note: '4 gives 8' }] }];
export const writeTests = (test = GOOD_TEST, stub = STUB) => ({ write: { [F.test]: test, [F.src]: stub }, out: { test_files: [F.test], stub_files: [F.src], coverage } });

/** A ticket where everything goes right; tests override single stages. */
export const happy = (over: Record<string, unknown[]> = {}) => ({
  validate: [{ out: { requirements: [{ id: 'R1', text: 'double(n) returns 2n' }] } }],
  tests: [writeTests()],
  test_review: [{ out: { findings: [] } }],
  build: [{ write: { [F.src]: GOOD } }],
  review: [{ out: { findings: [], requirements: met } }],
  pr_review: [{ out: { findings: [], requirements: met } }],
  ...over,
});

export async function factory(o: { files?: Record<string, string>; repo?: Record<string, string> } = {}) {
  const home = process.env.FAKE_HOME!;
  const origin = makeRepo(home, o.files);
  const db = await import('../src/db.ts');
  const pipe = await import('../src/pipeline.ts');
  const repoId = db.insert('repos', { name: 'demo', address: origin, base: 'main', test: 'npm test', test_files: 'node --test {files}', lint: '', format: '', setup: '', ...o.repo });
  const lines = (f: string) => (existsSync(join(home, f)) ? readFileSync(join(home, f), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    home, origin, db, pipe, repoId,
    script: (s: object) => writeFileSync(join(home, 'script.json'), JSON.stringify(s)),
    /** Forgets earlier calls and the fake PR, so tests in one file do not affect each other. */
    reset() { for (const f of ['calls.jsonl', 'gh.jsonl', 'pr', 'gh-fail']) rmSync(join(home, f), { force: true }); },
    start: (key = 'ABC-1', title = 'Add double') => pipe.createSession({ source: 'pasted', ref: key, repoId, ticket: { key, title, url: 'https://t/ABC-1', body: 'Add double(n)', comments: '' } }),
    async settle(id: number, ms = 25_000) {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const s = db.getSession(id);
        if (!['queued', 'running'].includes(s.status) && pipe.isIdle()) return s;
        await new Promise((r) => setTimeout(r, 25));
      }
      throw new Error(`Still ${db.getSession(id).stage}/${db.getSession(id).status}`);
    },
    open: (id: number) => db.listQuestions("session = ? AND status = 'open'", id),
    calls: () => lines('calls.jsonl'), ghCalls: () => lines('gh.jsonl') as string[][],
    git: (cwd: string, ...a: string[]) => sh(cwd, ...a),
  };
}
