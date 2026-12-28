#!/usr/bin/env node
// Stands in for the claude CLI. Each stage plays its scripted steps in order; the last one repeats.
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const home = process.env.FAKE_HOME;
const args = process.argv.slice(2);
if (args[0] === 'mcp') { console.log('Checking...\n\nlinear-server: https://mcp.linear.app/mcp (HTTP) - ✔ Connected\natlassian: https://x (HTTP) - ! Needs authentication'); process.exit(0); }
const opt = (n) => { const i = args.indexOf(n); return i < 0 ? undefined : args[i + 1]; };
const prompt = readFileSync(0, 'utf8');
const stage = process.env.FACTORY_STAGE, sid = opt('--resume') ?? opt('--session-id');
const load = (f, d) => (existsSync(join(home, f)) ? JSON.parse(readFileSync(join(home, f), 'utf8')) : d);
const key = process.cwd().split('/').pop();
const n = load(`n-${key}-${stage}.json`, 0);
writeFileSync(join(home, `n-${key}-${stage}.json`), String(n + 1));
appendFileSync(join(home, 'calls.jsonl'), JSON.stringify({ stage, role: process.env.FACTORY_ROLE, sid, resumed: args.includes('--resume'), args, prompt, cwd: process.cwd(), env: Object.keys(process.env) }) + '\n');

const steps = load('script.json', {})[stage] ?? [];
const step = steps[Math.min(n, steps.length - 1)] ?? {};
const emit = (o) => console.log(JSON.stringify({ session_id: sid, ...o }));
const costs = load(`cost-${sid}.json`, 0) + (step.cost ?? 0.1);
writeFileSync(join(home, `cost-${sid}.json`), String(costs));
emit({ type: 'system', subtype: 'init' });
emit({ type: 'assistant', message: { content: [{ type: 'text', text: `Working on ${stage}` }, { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'x' } }] } });
emit({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } });
if (step.sleep) await new Promise((r) => setTimeout(r, step.sleep));
for (const [f, body] of Object.entries(step.write ?? {})) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, body); }
for (const f of step.remove ?? []) rmSync(f);
if (step.crash) { console.error(step.crash); process.exit(1); }
if (step.budget) { emit({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: costs, errors: ['Reached maximum budget'] }); process.exit(1); }
emit({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: costs, structured_output: { status: 'done', summary: `${stage} done`, ...step.out } });
