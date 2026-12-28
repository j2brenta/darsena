#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const home = process.env.FAKE_HOME, a = process.argv.slice(2), pr = join(home, 'pr');
appendFileSync(join(home, 'gh.jsonl'), JSON.stringify(a) + '\n');
if (existsSync(join(home, 'gh-fail'))) { console.error('HTTP 401: Bad credentials'); process.exit(1); }
if (a[1] === 'list') console.log(existsSync(pr) ? '[{"url":"https://github.com/o/r/pull/7"}]' : '[]');
if (a[1] === 'view') {
  const f = join(home, 'pr-state'), [state, at = null] = existsSync(f) ? readFileSync(f, 'utf8').trim().split(' ') : ['OPEN'];
  console.log(`hint: some advice\n${JSON.stringify({ closedAt: at, mergedAt: state === 'MERGED' ? at : null, state })}`);
}
if (a[1] === 'create') { writeFileSync(pr, ''); console.log('https://github.com/o/r/pull/7'); }
