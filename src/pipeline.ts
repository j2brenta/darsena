import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { DATA } from './config.ts';
import { changed } from './bus.ts';
import { runAgent, loadAgent } from './agent.ts';
import {
  all, getRepo, getSession, getSettings, insert, listQuestions, run as sql, saveReview, saveSession, spent,
  type Finding, type Option, type Question, type Repo, type Role, type Session, type Stage, type Ticket,
} from './db.ts';
import { buildReview, changeEvidence, outputEvidence, placeEvidence, type Evidence, type Place } from './evidence.ts';
import * as g from './git.ts';
import { notify } from './notify.ts';
import * as p from './prompts.ts';
import { shell, Stopped } from './proc.ts';
import type { SchemaName } from './schemas.ts';

type NewQuestion = Pick<Question, 'kind' | 'problem' | 'context' | 'options' | 'recommended'> & Partial<Pick<Question, 'role' | 'claude_sid' | 'reason' | 'stage' | 'evidence'>>;
/** Thrown anywhere in a stage to park the ticket until a human answers. */
class Ask extends Error {
  questions: NewQuestion[];
  constructor(...questions: NewQuestion[]) { super(questions[0].problem); this.questions = questions; }
}
interface Log { title: string; output: string }
/** Thrown to send work back to an earlier stage. */
class Return extends Error {
  to: 'tests' | 'build'; why: string; failure: string | undefined; human: string; logs: Log[]; places: Place[];
  /** The agent gets the feedback with full logs; a human gets the feedback, with the telling part of each log beside it. */
  constructor(to: 'tests' | 'build', why: string, feedback: string, o: { failure?: string; logs?: Log[]; places?: Place[] } = {}) {
    super([feedback, ...(o.logs ?? []).map((l) => `${l.title}\n\n${tail(l.output)}`)].join('\n\n'));
    this.to = to; this.why = why; this.human = feedback; this.failure = o.failure; this.logs = o.logs ?? []; this.places = o.places ?? [];
  }
}

const TAKEOVER: Option = { label: 'Take over', detail: 'The factory stops here and you finish it yourself in the working copy. You can hand it back later.', action: 'takeover' };
const DROP: Option = { label: 'Drop the ticket', detail: 'Stop work and delete the working copy. The branch stays in the local clone, and an open draft PR is left alone.', action: 'drop' };
const RETRY: Option = { label: 'Try again with guidance', detail: 'Resets the limits for this ticket and passes your note to the agent.', action: 'retry' };

const breaker = (problem: string, context: string, stage: Stage, first: Option[] = [RETRY], reason = 'A short hint about what is going wrong is usually enough to get past this.'): Ask =>
  new Ask({ kind: 'breaker', problem, context, stage, options: [...first, TAKEOVER, DROP], recommended: 0, reason });
const blocked = (problem: string, context: string, log?: Log): Ask =>
  new Ask({
    kind: 'blocked', problem, context, evidence: log ? [outputEvidence(log.title, log.output)] : [], recommended: 0, reason: 'The agents cannot fix this from inside the ticket.',
    options: [{ label: 'Try again', detail: 'Use this once you have fixed the cause. The ticket continues from this same step.', action: 'retry' }, TAKEOVER, DROP],
  });

class Ctx {
  s: Session; repo: Repo; signal: AbortSignal;
  constructor(s: Session, repo: Repo, signal: AbortSignal) { this.s = s; this.repo = repo; this.signal = signal; }
  get dir(): string { return this.s.worktree!; }
  get io() { return { signal: this.signal }; }
  /** Agents name files in different ways; git names them relative to the root. */
  paths(files: string[] = []): string[] { return files.map((f) => f.replace(`${this.dir}/`, '').replace(/^\.\//, '')); }
  clean(places: Place[] = []): Place[] { return places.map((x) => ({ ...x, file: this.paths([x.file])[0] })); }
  save() { saveSession(this.s); changed(this.s.id); }
  log(text: string) { insert('log', { session: this.s.id, ts: Date.now(), stage: this.s.stage, text }); changed(this.s.id); }

  /** Runs a repo command and records the outcome for the ticket page. */
  async check(name: string, command: string): Promise<{ ok: boolean; output: string }> {
    const started = Date.now();
    const r = await shell(command, { cwd: this.dir, signal: this.signal, timeoutMs: getSettings().commandMinutes * 60_000, env: { CI: '1', NO_COLOR: '1', FORCE_COLOR: '0' } });
    const output = r.out.slice(-60_000) + (r.timedOut ? `\nStopped after ${getSettings().commandMinutes} minutes.` : '');
    const ok = r.code === 0 && !r.timedOut;
    insert('checks', { session: this.s.id, stage: this.s.stage, name, command, ok: ok ? 1 : 0, output, started, ended: Date.now() });
    changed(this.s.id);
    if (r.code === 127) throw blocked(`The ${name} command could not be found.`, command, { title: command, output });
    return { ok, output };
  }

  /** Runs one agent turn. A chat that is waiting for an answer, or was cut off by a restart,
   *  is continued first; otherwise `prompt` starts a new chat or continues `resume`. */
  async agent(role: Role, schema: SchemaName, prompt: string, o: { resume?: string; cwd?: string; allow?: string[]; tools?: string; canEdit?: boolean; userSettings?: boolean; mcp?: boolean } = {}): Promise<Record<string, any>> {
    const { s } = this;
    let waiting = s.data.pending?.role === role ? s.data.pending : undefined;
    let resume = waiting?.sid ?? o.resume, nagged = false;
    let text = waiting ? (waiting.started ? `You were interrupted before you finished. Look at the current state, continue, and return your result. The last message to you was:\n\n${waiting.text}` : waiting.text) : prompt;
    if (s.data.guidance) {
      const note = `\n\nThe human added this guidance:\n${s.data.guidance}`;
      text += note;
      if (waiting) waiting.text += note;
      delete s.data.guidance;
    }
    for (;;) {
      const left = s.spend_limit - spent(s.id);
      if (left <= 0.01) throw this.overBudget();
      const r = await runAgent({
        session: s.id, stage: s.stage, role, schema, prompt: text, cwd: o.cwd ?? this.dir, resume, allow: o.allow ?? [], tools: o.tools,
        canEdit: o.canEdit ?? false, userSettings: o.userSettings ?? false, mcp: o.mcp ?? false, budget: left, signal: this.signal,
        timeoutMs: getSettings().agentMinutes * 60_000,
        onStart: (sid) => { s.data.pending = { role, sid, text: waiting?.text ?? text, started: true }; s.data.sids = { ...s.data.sids, [role]: sid }; this.save(); },
      });
      if (r.kind === 'missing') { delete s.data.pending; waiting = undefined; resume = undefined; text = prompt; continue; }
      if (r.kind === 'budget') throw this.overBudget();
      if (r.kind === 'error') throw blocked(`The ${NAMES[role]} stopped with an error.`, r.message);
      delete s.data.pending;
      this.save();
      if (r.output.status === 'needs_input') {
        const qs = (r.output.questions ?? []) as Record<string, any>[];
        if (!qs.length) {
          if (nagged) throw blocked(`The ${NAMES[role]} says it needs input but asks nothing.`, r.output.summary);
          nagged = true; waiting = undefined; resume = r.sid;
          text = 'You returned needs_input without questions. Return them, or finish the task.';
          continue;
        }
        throw new Ask(...qs.map((q): NewQuestion => ({
          kind: 'agent', role, claude_sid: r.sid, problem: q.problem, context: q.context, reason: q.reason, evidence: placeEvidence(s.worktree, this.clean(q.places)),
          options: q.options.map((x: Record<string, string>) => ({ label: x.label, detail: x.detail, action: 'reply' as const })),
          recommended: Math.min(Math.max(q.recommended, 0), q.options.length - 1),
        })));
      }
      return r.output;
    }
  }
  overBudget() {
    return breaker(`This ticket reached its spend limit of $${this.s.spend_limit.toFixed(2)}.`, `Estimated spend so far: $${spent(this.s.id).toFixed(2)}.`, this.s.stage,
      [{ label: `Allow another $${getSettings().maxSpendUsd}`, detail: 'Continue from the same step, with your note if you add one.', action: 'retry' }], 'The work so far is kept, and the agent continues where it was cut off.');
  }
}

export const NAMES: Record<Role, string> = { checker: 'ticket checker', tester: 'test writer', builder: 'builder', reviewer: 'reviewer' };
const tail = (s: string, n = 6000) => (s.length > n ? `...${s.slice(-n)}` : s).trim();
const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
/** The same failure prints different times, ids and paths each run; strip those before comparing. */
export const fingerprint = (out: string): string =>
  out.split('\n').map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').replace(/0x[0-9a-f]+|\b[0-9a-f]{7,}\b/gi, '#').replace(/\d+(\.\d+)?/g, '#').trim()).filter(Boolean).sort().join('\n').slice(0, 20_000);

/** Output that means the tests never got to run, as opposed to running and failing. */
export const LOAD_ERROR = /^(E\s+|\s*)(SyntaxError|ImportError|ModuleNotFoundError|IndentationError):|Cannot find (module|package) '|ERR_MODULE_NOT_FOUND|does not provide an export named|error TS\d+|Failed to resolve import|Transform failed|errors? during collection|\[build failed\]|\[setup failed\]|error\[E\d+\]|could not compile|cannot find symbol|COMPILATION ERROR/m;

/** Permission rules that let an agent run the repo's own commands and nothing else. */
export function commandRules(r: Repo): string[] {
  const parts = [r.test, r.test_files.replace('{files}', '').trim(), r.lint, r.format].filter(Boolean).flatMap((c) => c.split(/&&|\|\||;/)).map((c) => c.trim()).filter((c) => c && !/^cd /.test(c));
  return [...new Set(parts)].flatMap((c) => [`Bash(${c})`, `Bash(${c} *)`]);
}
const quote = (f: string) => `'${f.replaceAll("'", "'\\''")}'`;
const prefix = (s: Session) => (s.data.ticket!.key ? `${s.data.ticket!.key}: ` : '');

type Handler = (c: Ctx) => Promise<Stage | 'done'>;
const handlers: Record<Stage, Handler> = {
  async intake(c) {
    const { s, repo } = c;
    const folder = join(DATA, 'tickets', String(s.id));
    mkdirSync(folder, { recursive: true });
    if (!s.data.ticket) {
      const source = s.source as 'jira' | 'linear';
      const t = getSettings().trackers[source];
      const out = await c.agent('checker', 'fetch', p.fetchPrompt(source, s.ref, t.server), {
        cwd: folder, tools: 'ToolSearch', userSettings: true, mcp: true, allow: t.allow.map((a) => `mcp__${t.server}__${a}`),
      });
      if (out.status !== 'done' || !out.title) throw blocked(`The ticket ${s.ref} could not be read.`, `${out.summary}\n\nThe factory expects a Claude Code MCP server named "${t.server}". Check it on the Settings page.`);
      s.data.ticket = { key: out.key ?? '', title: out.title, url: out.url ?? '', body: out.body ?? '', comments: out.comments ?? '' } satisfies Ticket;
      s.title = out.title;
      s.ref = out.key || s.ref;
      c.save();
    }
    writeFileSync(join(folder, 'ticket.md'), p.ticketText(s.data.ticket));
    c.log('Preparing a working copy');
    if (s.worktree && existsSync(s.worktree)) {
      s.base_sha = await g.refreshWorktree(repo, s.worktree, s.base_sha!, c.io);
    } else {
      const name = [s.data.ticket.key.replace(/[^\w-]+/g, '-'), slug(s.data.ticket.title)].filter(Boolean).join('-') || `ticket-${s.id}`;
      const w = await g.addWorktree(repo, s.id, `factory/${name}`, c.io);
      Object.assign(s, { worktree: w.dir, branch: w.branch, base_sha: w.base });
    }
    c.save();
    // Files that setup or a test run leave behind are ignored, unless a human has been working here.
    const tidy = (await g.dirty(c.dir)).length ? async () => {} : () => g.ignoreLeftovers(c.dir);
    if (repo.setup) {
      const r = await c.check('setup', repo.setup);
      await tidy();
      if (!r.ok) throw blocked('The setup command failed in a fresh working copy.', 'Check the setup command in Settings.', { title: repo.setup, output: r.output });
    }
    const base = await c.check('tests before any change', repo.test);
    await tidy();
    if (!base.ok) throw blocked(`Tests already fail on ${repo.base}, before any change.`, `Without passing tests to start from, the factory cannot tell its own mistakes from old ones.`, { title: repo.test, output: base.output });
    if (repo.lint) {
      const lint = await c.check('lint before any change', repo.lint);
      await tidy();
      if (!lint.ok) throw blocked(`Lint already fails on ${repo.base}, before any change.`, `The builder would be sent back for problems it did not cause. Fix them on ${repo.base}, or change the lint command in Settings, then try again.`, { title: repo.lint, output: lint.output });
    }
    return 'validate';
  },

  async validate(c) {
    const out = await c.agent('checker', 'validate', p.validatePrompt(c.s));
    if (!out.requirements?.length) throw blocked('The ticket checker found nothing to build in this ticket.', out.summary);
    c.s.data.requirements = out.requirements;
    c.log(`${out.requirements.length} requirements agreed`);
    return 'tests';
  },

  async tests(c) {
    const { s, repo } = c, d = s.data;
    const again = d.feedback && d.sids?.tester;
    const out = await c.agent('tester', 'tests', again ? d.feedback! : p.testsPrompt(s, repo), { resume: again || undefined, canEdit: true, allow: commandRules(repo) });
    const touched = new Set(await g.dirty(c.dir));
    // A later round may only mention what it changed, so earlier files are kept.
    const tests = [...new Set([...(d.testFiles ?? []), ...c.paths(out.test_files)])].filter((f) => touched.has(f));
    const stubs = new Set<string>(c.paths(out.stub_files));
    const unlisted = [...touched].filter((f) => !tests.includes(f) && !stubs.has(f));
    const missing = (d.requirements ?? []).filter((r) => !(out.coverage ?? []).some((x: { requirement: string }) => x.requirement === r.id));
    const problems = [
      !tests.length && 'No test file was created or changed.',
      unlisted.length && `These changed files are in neither test_files nor stub_files: ${unlisted.join(', ')}. List or revert them.`,
      missing.length && `coverage has no entry for: ${missing.map((r) => r.id).join(', ')}.`,
    ].filter(Boolean);
    d.testFiles = tests;
    d.testSummary = out.summary;
    if (problems.length) throw new Return('tests', 'The test list is incomplete', problems.join('\n'), { failure: problems.join('\n') });
    return 'test_review';
  },

  async test_review(c) {
    const { s } = c;
    // Untracked files only show in a diff once git knows about them.
    await g.git(c.dir, ['add', '-A', '--intent-to-add']);
    const out = await c.agent('reviewer', 'test_review', p.testReviewPrompt(s, await g.diff(c.dir, s.base_sha!)));
    const must = keepNits(c, out.findings);
    if (must.length) throw new Return('tests', `The reviewer wants ${count(must.length, 'more test case', 'more test cases')}`, p.findingsText(must, []), { places: findingPlaces(must) });
    return 'red';
  },

  async red(c) {
    const { s, repo } = c, files = s.data.testFiles!;
    if (repo.format) await c.check('format', repo.format);
    // One file at a time where possible, so a passing file cannot hide behind a failing one.
    const runs = repo.test_files ? files.map((f) => ({ name: `must fail: ${f}`, cmd: repo.test_files.replace('{files}', quote(f)) })) : [{ name: 'must fail: all tests', cmd: repo.test }];
    for (const r of runs) {
      const { ok, output } = await c.check(r.name, r.cmd);
      if (s.data.redAccepted) continue;
      if (ok) throw new Return('tests', 'New tests pass without the change', 'These tests pass before the feature exists, so they prove nothing. Every new test file must have a test that fails until the feature is built.', { failure: `passes ${r.cmd}`, logs: [{ title: r.cmd, output }] });
      const load = LOAD_ERROR.exec(output);
      if (load) throw new Return('tests', 'New tests fail to load', `The tests do not run at all (${load[0].trim()}). They must load and then fail because behaviour is missing. Fix the error, or add a minimal stub for what they import.`, { failure: fingerprint(output), logs: [{ title: r.cmd, output }] });
    }
    await g.commitAll(c.dir, `${prefix(s)}add failing tests`);
    s.lock_sha = await g.head(c.dir);
    Object.assign(s, { test_returns: 0 });
    delete s.data.feedback; delete s.data.lastFailure;
    c.log(`Tests fail as they should; ${count(files.length, 'file', 'files')} locked`);
    return 'build';
  },

  async build(c) {
    const { s, repo } = c, d = s.data;
    const again = d.feedback && d.sids?.builder;
    const out = await c.agent('builder', 'build', again ? d.feedback! : [p.buildPrompt(s, repo), d.feedback].filter(Boolean).join('\n\n'), {
      resume: again || undefined, canEdit: true, userSettings: Boolean(repo.skill), allow: [...commandRules(repo), 'Skill'],
    });
    if (out.status === 'needs_test_change' && out.test_change) {
      const t = out.test_change;
      d.unlocked = c.paths(t.files);
      throw new Ask({
        kind: 'test_change', role: 'builder', claude_sid: d.sids!.builder, problem: `The builder wants to change a locked test: ${t.problem}`,
        context: `Files: ${t.files.join(', ')}\n\nProposed change:\n${t.proposal}`, recommended: 1,
        evidence: placeEvidence(c.dir, t.places?.length ? c.clean(t.places) : d.unlocked!.map((file) => ({ file }))),
        reason: 'Locked tests are what keeps the builder honest, so allow this only if the test really is wrong.',
        options: [{ label: 'Allow this change', detail: 'Unlocks only the files listed. They are locked again afterwards.', action: 'unlock' }, { label: 'Keep the test as it is', detail: 'The builder has to meet the test as written.', action: 'keep' }],
      });
    }
    d.buildSummary = out.change || out.summary;
    const broken = (await g.lockedChanges(c.dir, s.lock_sha!, d.testFiles!)).filter((f) => !d.unlocked?.includes(f));
    if (broken.length) {
      await g.git(c.dir, ['checkout', s.lock_sha!, '--', ...broken]);
      await g.commitAll(c.dir, `${prefix(s)}${s.title}`);
      throw new Return('build', 'The builder changed locked tests', `You changed locked test files, and they have been restored: ${broken.join(', ')}. Make them pass unchanged, or return needs_test_change.`, { failure: `locked ${broken.join()}`, places: broken.map((file) => ({ file })) });
    }
    await g.commitAll(c.dir, `${prefix(s)}${s.title}`);
    if (d.unlocked?.length) { s.lock_sha = await g.head(c.dir); delete d.unlocked; }
    delete d.feedback;
    return 'checks';
  },

  async checks(c) {
    const { s, repo } = c;
    const lines = await g.productionLines(c.dir, s.base_sha!), max = getSettings().maxProdLines;
    if (lines > max && !s.data.sizeAccepted)
      throw breaker(`The change is ${lines} production lines, over the limit of ${max}.`, 'Tests and lock files are not counted. A change this large is hard to review and may do more than the ticket asks.', 'build',
        [{ ...RETRY, label: 'Make it smaller', detail: 'Sends it back to the builder with your note.' }, { label: 'Accept this size', detail: 'Continue to the checks and do not ask about size again for this ticket.', action: 'accept' }], 'Small changes get better reviews. Accept it if the ticket really needs this much code.');
    const failed: Log[] = [];
    const step = async (name: string, cmd: string) => {
      if (!cmd) return;
      const r = await c.check(name, cmd);
      if (!r.ok) failed.push({ title: `${name} failed: ${cmd}`, output: r.output });
    };
    await step('format', repo.format);
    // Formatting may touch the tests too, which is fine; lock them as they are now.
    if (await g.commitAll(c.dir, `${prefix(s)}apply formatting`) && (await g.lockedChanges(c.dir, s.lock_sha!, s.data.testFiles!)).length) s.lock_sha = await g.head(c.dir);
    await step('lint', repo.lint);
    await step('tests', repo.test);
    if (failed.length) throw new Return('build', failed.map((f) => f.title.split(':')[0]).join(', '), 'The factory ran the checks and they do not pass.', { failure: fingerprint(failed.map((f) => `${f.title}\n${tail(f.output)}`).join('\n')), logs: failed });
    delete s.data.lastFailure;
    return 'review';
  },

  async review(c) {
    const { s, repo } = c;
    const out = await c.agent('reviewer', 'review', p.reviewPrompt(s, repo, await g.diff(c.dir, s.base_sha!)));
    judge(c, out);
    await recordReview(c, out);
    c.log('Code review passed and every requirement is met');
    return 'pr';
  },

  async pr(c) {
    const { s, repo } = c;
    const { title, body } = prText(c);
    await g.git(c.dir, ['push', '-u', 'origin', s.branch!], c.io);
    if (s.pr_url) await g.gh(c.dir, ['pr', 'edit', s.pr_url, '--title', title, '--body', body], c.io);
    else {
      // A restart may land between opening the PR and saving its address.
      const open = JSON.parse(await g.gh(c.dir, ['pr', 'list', '--head', s.branch!, '--state', 'open', '--json', 'url'], c.io) || '[]');
      s.pr_url = open[0]?.url ?? (await g.gh(c.dir, ['pr', 'create', '--draft', '--base', repo.base, '--head', s.branch!, '--title', title, '--body', body], c.io)).split('\n').pop()!;
      c.log('Draft PR opened');
    }
    return 'pr_review';
  },

  async pr_review(c) {
    const { s } = c;
    const { title, body } = prText(c);
    const out = await c.agent('reviewer', 'review', p.prReviewPrompt(s, title, body, await g.diff(c.dir, s.base_sha!)));
    judge(c, out);
    await recordReview(c, out);
    return 'ready';
  },

  async ready(c) {
    const { s } = c;
    const remote = (await g.git(c.dir, ['ls-remote', 'origin', `refs/heads/${s.branch}`], c.io)).split('\t')[0].trim();
    if (remote !== (await g.head(c.dir))) throw blocked('The PR branch on GitHub differs from the version that was reviewed.', `GitHub has ${remote || 'no such branch'}. Someone may have pushed to ${s.branch}.`);
    await g.gh(c.dir, ['pr', 'ready', s.pr_url!], c.io);
    c.log('PR marked ready for your review');
    notify('PR ready for review', `${prefix(s)}${s.title}`);
    return 'done';
  },
};

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function keepNits(c: Ctx, findings: Finding[] = []): Finding[] {
  const nits = findings.filter((f) => f.severity === 'nit').map((f) => ({ ...f, stage: c.s.stage }));
  c.s.data.nits = [...(c.s.data.nits ?? []).filter((n) => n.stage !== c.s.stage), ...nits];
  return findings.filter((f) => f.severity === 'must_fix');
}

/** The reviewer reports; this decides. A requirement it did not mention counts as unmet. */
function judge(c: Ctx, out: Record<string, any>): void {
  const must = keepNits(c, out.findings);
  const said = new Map<string, { met: boolean; evidence: string }>((out.requirements ?? []).map((r: any) => [r.id, r]));
  const unmet = (c.s.data.requirements ?? []).filter((r) => !said.get(r.id)?.met).map((r) => ({ id: r.id, evidence: said.get(r.id)?.evidence ?? 'the reviewer did not confirm it' }));
  if (must.length || unmet.length) throw new Return('build', `Review found ${count(must.length + unmet.length, 'problem', 'problems')}`, p.findingsText(must, unmet), { places: findingPlaces(must) });
}

const findingPlaces = (fs: Finding[]): Place[] => fs.filter((f) => f.file).map((f) => ({ file: f.file, line: f.line, note: f.title }));

/** Keeps the requirement-by-requirement view of the version that passed, so it outlives the working copy. */
async function recordReview(c: Ctx, out: Record<string, any>): Promise<void> {
  const { s } = c;
  saveReview(s.id, await buildReview(c.dir, s.base_sha!, await g.head(c.dir), s.data.requirements ?? [], out.requirements ?? [], s.data.testFiles ?? []));
}

function prText(c: Ctx): { title: string; body: string } {
  const { s, repo } = c;
  const nWritten = s.data.testFiles?.length ?? 0;
  return {
    title: `${prefix(s)}${s.title}`,
    body: p.prBody(s, [`${count(nWritten, 'test file', 'test files')} written first and confirmed to fail without the change`, `\`${repo.test}\` passes`, ...(repo.lint ? [`\`${repo.lint}\` passes`] : []), 'Code review and requirement check by a separate agent']),
  };
}

/** Applies a return, or asks the human once the limits are used up. */
function sendBack(c: Ctx, r: Return): void {
  const { s } = c, max = getSettings().maxReturns;
  const from = s.stage;
  s.data.feedback = r.message;
  const same = r.failure !== undefined && s.data.lastFailure === r.failure;
  s.data.lastFailure = r.failure;
  const n = r.to === 'build' ? s.returns : s.test_returns;
  c.log(r.why);
  // The check that tests fail properly reads test output, so a human must be able to overrule it.
  const first = from === 'red' ? [RETRY, { label: 'Accept these tests', detail: 'They are fine as they are. Lock them and start building.', action: 'accept' as const }] : [RETRY];
  const stopped = (problem: string): Ask => {
    const ask = breaker(problem, r.human, r.to, first);
    ask.questions[0].evidence = [...r.logs.map((l) => outputEvidence(l.title, l.output)), ...placeEvidence(s.worktree, c.clean(r.places))];
    return ask;
  };
  if (same) throw stopped('The same failure came back twice in a row.');
  if (n >= max) throw stopped(`This ticket has gone back ${n} times and still does not pass.`);
  if (r.to === 'build') s.returns++; else s.test_returns++;
  s.stage = r.to;
  c.log(`Back to ${r.to === 'build' ? 'the builder' : 'the test writer'} from ${from.replace('_', ' ')}`);
}

const live = new Map<number, { abort: AbortController; done: Promise<void> }>();
let closing = false;

async function drive(id: number, signal: AbortSignal): Promise<void> {
  const s = getSession(id);
  const c = new Ctx(s, getRepo(s.repo_id), signal);
  s.status = 'running';
  c.save();
  try {
    while (s.status === 'running') {
      if (signal.aborted) throw new Stopped();
      try {
        const next = await handlers[s.stage](c);
        if (next === 'done') s.status = 'done';
        else s.stage = next;
      } catch (e) {
        if (e instanceof Return) sendBack(c, e); else throw e;
      }
      c.save();
    }
  } catch (e) {
    if (e instanceof Stopped) s.status = closing ? 'queued' : 'paused';
    else {
      const ask = e instanceof Ask ? e : blocked(`The ${s.stage.replace('_', ' ')} step failed.`, e instanceof Error ? e.message : String(e));
      if (!(e instanceof Ask) && !(e instanceof g.CommandFailed)) console.error(e);
      // Limits are about the work so far, so show it. An agent's question is about something else.
      const work = ask.questions[0].kind === 'breaker' && s.worktree && s.base_sha
        ? await changeEvidence(s.worktree, s.lock_sha ?? s.base_sha, s.lock_sha ? 'What the builder changed' : 'What the test writer changed').catch((): Evidence[] => []) : [];
      for (const q of ask.questions) insert('questions', {
        session: s.id, kind: q.kind, role: q.role ?? null, claude_sid: q.claude_sid ?? null, stage: q.stage ?? s.stage, problem: q.problem, context: q.context,
        options: JSON.stringify(q.options), recommended: q.recommended, reason: q.reason ?? '', evidence: JSON.stringify([...(q.evidence ?? []), ...work]), created: Date.now(),
      });
      s.status = 'waiting';
      c.log(ask.questions.length > 1 ? `${ask.questions.length} questions for you` : `Question for you: ${ask.questions[0].problem}`);
      notify('The factory needs you', `${s.data.ticket ? prefix(s) : ''}${ask.questions[0].problem}`);
    }
    c.save();
  }
}

/** Starts queued tickets while there are free slots. */
export function tick(): void {
  if (closing) return;
  const queued = all("SELECT id FROM sessions WHERE status = 'queued' ORDER BY active, id");
  for (const { id } of queued) {
    if (live.size >= getSettings().concurrency) return;
    if (live.has(id)) continue;
    const abort = new AbortController();
    const done = drive(id, abort.signal).catch((e) => console.error(`Ticket ${id}:`, e)).finally(() => { live.delete(id); changed(id); tick(); });
    live.set(id, { abort, done });
  }
}

export function createSession(o: { source: Session['source']; ref: string; repoId: number; ticket?: Ticket }): number {
  getRepo(o.repoId);
  const now = Date.now();
  const id = insert('sessions', {
    source: o.source, ref: o.ref, title: o.ticket?.title ?? o.ref, repo_id: o.repoId, stage: 'intake', status: 'queued',
    spend_limit: getSettings().maxSpendUsd, data: JSON.stringify(o.ticket ? { ticket: o.ticket } : {}), created: now, active: now,
  });
  changed(id);
  tick();
  return id;
}

function requeue(s: Session): void { s.status = 'queued'; saveSession(s); changed(s.id); tick(); }

export async function answer(qid: number, choice: number | null, text: string): Promise<void> {
  const q = listQuestions('id = ?', qid)[0];
  if (!q) throw new Error('That question no longer exists.');
  if (q.status !== 'open') throw new Error('That question is already answered.');
  const option = choice === null ? undefined : q.options[choice];
  if (choice !== null && !option) throw new Error('That option does not exist.');
  if (!option && !text) throw new Error('Pick an option or write an answer.');
  if (!option && q.kind === 'test_change') throw new Error('Choose whether the locked test may change. You can add a note to either option.');
  sql("UPDATE questions SET status='answered', choice=?, answer=?, answered=? WHERE id=?", choice, text, Date.now(), qid);
  const s = getSession(q.session);
  insert('log', { session: s.id, ts: Date.now(), stage: s.stage, text: `You answered: ${[option?.label, text].filter(Boolean).join('. ')}` });
  const act = option?.action ?? (q.kind === 'agent' ? 'reply' : 'retry');

  if (act === 'drop') return drop(s);
  if (act === 'takeover') { sql("UPDATE questions SET status='cancelled' WHERE session=? AND status='open'", s.id); s.status = 'handed_over'; saveSession(s); changed(s.id); return; }
  if (act === 'reply') {
    // An agent may have asked several things; it continues once all are answered.
    if (listQuestions("session = ? AND status = 'open'", s.id).length) { saveSession(s); return changed(s.id); }
    const batch = listQuestions("session = ? AND claude_sid = ? AND kind = 'agent' AND created >= ? ", s.id, q.claude_sid!, q.created - 1000);
    const lines = batch.map((b) => ({ q: b.problem, a: [b.choice === null ? '' : `${b.options[b.choice].label}: ${b.options[b.choice].detail}`, b.answer].filter(Boolean).join('\n') }));
    s.data.decisions = [...(s.data.decisions ?? []), ...lines.map((l) => `${l.q} Answer: ${l.a}`)];
    s.data.pending = { role: q.role!, sid: q.claude_sid!, started: false, text: `The human answered:\n\n${lines.map((l) => `Question: ${l.q}\nAnswer: ${l.a}`).join('\n\n')}\n\nContinue the task with this and return your result. Ask again only if something essential is still open.` };
  } else if (act === 'unlock' || act === 'keep') {
    if (act === 'keep') delete s.data.unlocked;
    const verdict = act === 'unlock' ? `The human allowed your change to: ${s.data.unlocked!.join(', ')}. Make exactly that change, touch no other test, and finish the task.` : 'The human wants the test kept as it is. Restore it if you edited it, meet it as written, and finish the task.';
    s.data.pending = { role: 'builder', sid: q.claude_sid!, started: false, text: [verdict, text && `Their note: ${text}`].filter(Boolean).join('\n') };
    if (act === 'unlock') s.data.decisions = [...(s.data.decisions ?? []), `Changing the locked test was allowed. ${q.problem}`];
  } else if (act === 'accept') {
    if (s.stage === 'red') s.data.redAccepted = true; else s.data.sizeAccepted = true;
  } else {
    if (q.kind === 'breaker') {
      Object.assign(s, { returns: 0, test_returns: 0, stage: q.stage, spend_limit: Math.max(s.spend_limit, spent(s.id) + getSettings().maxSpendUsd) });
      delete s.data.lastFailure;
      if (q.stage === 'build' && !s.data.feedback) s.data.feedback = `The human stopped this change: ${q.problem}`;
    }
    if (text && q.kind === 'breaker') { s.data.guidance = text; s.data.decisions = [...(s.data.decisions ?? []), text]; }
    else if (text) s.data.guidance = text;
  }
  requeue(s);
}

export async function stop(id: number): Promise<void> {
  const l = live.get(id);
  if (l) { l.abort.abort(); await l.done; return; }
  const s = getSession(id);
  if (s.status !== 'queued') throw new Error('This ticket is not running.');
  s.status = 'paused'; saveSession(s); changed(id);
}

/** Continues a stopped ticket, or takes one back after the human worked on it. */
export async function resume(id: number): Promise<void> {
  const s = getSession(id);
  if (live.has(id) || !['paused', 'handed_over'].includes(s.status)) throw new Error('This ticket is not stopped.');
  if (s.status === 'handed_over') {
    delete s.data.pending; delete s.data.lastFailure; delete s.data.unlocked;
    if (s.lock_sha) {
      await g.commitAll(s.worktree!, `${prefix(s)}${s.title}`);
      s.lock_sha = await g.head(s.worktree!);
      s.stage = 'checks';
      Object.assign(s, { returns: 0, spend_limit: Math.max(s.spend_limit, spent(id) + getSettings().maxSpendUsd) });
      s.data.decisions = [...(s.data.decisions ?? []), 'The human changed the code by hand. Keep those changes unless they break a requirement.'];
      delete s.data.feedback;
    }
  }
  insert('log', { session: id, ts: Date.now(), stage: s.stage, text: 'You continued this ticket' });
  requeue(s);
}

export async function drop(s: Session): Promise<void> {
  if (live.has(s.id) || ['done', 'dropped'].includes(s.status)) throw new Error('Stop the ticket before dropping it.');
  if (s.worktree && existsSync(s.worktree)) await g.commitAll(s.worktree, `${s.data.ticket ? prefix(s) : ''}unfinished work, ticket dropped`);
  s.status = 'dropped';
  sql("UPDATE questions SET status='cancelled' WHERE session=? AND status='open'", s.id);
  saveSession(s);
  await cleanup(s.id);
}

export async function cleanup(id: number): Promise<void> {
  const s = getSession(id);
  if (!['done', 'dropped'].includes(s.status)) throw new Error('Only finished tickets can be cleaned up.');
  if (s.worktree) {
    if (existsSync(s.worktree)) await g.commitAll(s.worktree, `${s.data.ticket ? prefix(s) : ''}leftover changes`);
    await g.removeWorktree(s.repo_id, s.worktree);
    s.worktree = null;
    saveSession(s);
  }
  changed(id);
}

/** After a crash: stop agents that outlived the factory, then queue their tickets again. */
export async function recover(): Promise<void> {
  const { exec } = await import('./proc.ts');
  for (const r of all("SELECT id, pid, claude_sid FROM runs WHERE status = 'running'")) {
    if (r.pid) {
      const ps = await exec('ps', ['-o', 'command=', '-p', String(r.pid)]);
      // Process ids get reused, so only stop it if it really is this agent.
      if (ps.out.includes(r.claude_sid)) try { process.kill(-r.pid, 'SIGTERM'); } catch { /* gone */ }
    }
    sql("UPDATE runs SET status='interrupted', summary='The factory closed before it finished', ended=?, pid=NULL WHERE id=?", Date.now(), r.id);
  }
  sql("UPDATE sessions SET status='queued' WHERE status='running'");
  (['checker', 'tester', 'builder', 'reviewer'] as Role[]).forEach(loadAgent);
}

export async function shutdown(): Promise<void> {
  closing = true;
  const running = [...live.values()];
  running.forEach((l) => l.abort.abort());
  await Promise.all(running.map((l) => l.done));
}
export const isIdle = (): boolean => live.size === 0;
