import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DATA, DEFAULT_SETTINGS, type Settings } from './config.ts';
import type { Evidence, Review } from './evidence.ts';

mkdirSync(DATA, { recursive: true });
export const db = new DatabaseSync(join(DATA, 'factory.db'));
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS repos (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, base TEXT NOT NULL,
  setup TEXT NOT NULL DEFAULT '', test TEXT NOT NULL, test_files TEXT NOT NULL DEFAULT '',
  lint TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT '',
  skill TEXT NOT NULL DEFAULT '', instructions TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY, source TEXT NOT NULL, ref TEXT NOT NULL, title TEXT NOT NULL,
  repo_id INTEGER NOT NULL REFERENCES repos(id), stage TEXT NOT NULL, status TEXT NOT NULL,
  returns INTEGER NOT NULL DEFAULT 0, test_returns INTEGER NOT NULL DEFAULT 0,
  spend_limit REAL NOT NULL, branch TEXT, worktree TEXT, base_sha TEXT, lock_sha TEXT, pr_url TEXT,
  data TEXT NOT NULL DEFAULT '{}', created INTEGER NOT NULL, active INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions(id), role TEXT NOT NULL, stage TEXT NOT NULL,
  claude_sid TEXT NOT NULL, status TEXT NOT NULL, pid INTEGER, cost_total REAL NOT NULL DEFAULT 0,
  summary TEXT, started INTEGER NOT NULL, ended INTEGER);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, run INTEGER NOT NULL REFERENCES runs(id), ts INTEGER NOT NULL, kind TEXT NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS events_run ON events(run, id);
CREATE TABLE IF NOT EXISTS checks (
  id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions(id), stage TEXT NOT NULL, name TEXT NOT NULL,
  command TEXT NOT NULL, ok INTEGER NOT NULL, output TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions(id), kind TEXT NOT NULL, role TEXT, claude_sid TEXT,
  stage TEXT NOT NULL, problem TEXT NOT NULL, context TEXT NOT NULL DEFAULT '', options TEXT NOT NULL, recommended INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', choice INTEGER, answer TEXT, created INTEGER NOT NULL, answered INTEGER);
CREATE TABLE IF NOT EXISTS reviews (session INTEGER PRIMARY KEY REFERENCES sessions(id), body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS log (
  id INTEGER PRIMARY KEY, session INTEGER NOT NULL REFERENCES sessions(id), ts INTEGER NOT NULL, stage TEXT NOT NULL, text TEXT NOT NULL);
`);

// Databases made by an earlier version lack these columns.
for (const [table, name, type] of [['questions', 'evidence', "TEXT NOT NULL DEFAULT '[]'"], ['sessions', 'pr_state', 'TEXT'], ['sessions', 'pr_ended', 'INTEGER'], ['sessions', 'cleared', 'INTEGER']])
  if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);

export const STAGES = ['intake', 'validate', 'tests', 'test_review', 'red', 'build', 'checks', 'review', 'pr', 'pr_review', 'ready'] as const;
export type Stage = (typeof STAGES)[number];
export type Status = 'queued' | 'running' | 'waiting' | 'paused' | 'handed_over' | 'done' | 'dropped';
export type Role = 'checker' | 'tester' | 'builder' | 'reviewer';

export interface Repo {
  id: number; name: string; address: string; base: string; setup: string; test: string; test_files: string;
  lint: string; format: string; skill: string; instructions: string;
}
export interface Ticket { key: string; title: string; url: string; body: string; comments: string }
export interface Requirement { id: string; text: string }
export interface Finding { severity: 'must_fix' | 'nit'; file: string; line: number; title: string; detail: string; stage?: string }

/** Everything about a ticket that later stages need and that is not worth its own column. */
export interface SessionData {
  ticket?: Ticket;
  requirements?: Requirement[];
  decisions?: string[];
  testFiles?: string[];
  testSummary?: string;
  buildSummary?: string;
  feedback?: string;
  guidance?: string;
  lastFailure?: string;
  sizeAccepted?: boolean;
  redAccepted?: boolean;
  unlocked?: string[];
  nits?: Finding[];
  sids?: Partial<Record<Role, string>>;
  /** The message an agent must be given next, or was given when it got interrupted. */
  pending?: { role: Role; sid: string; text: string; started: boolean };
}
export interface Session {
  id: number; source: 'jira' | 'linear' | 'pasted'; ref: string; title: string; repo_id: number; stage: Stage; status: Status;
  returns: number; test_returns: number; spend_limit: number; branch: string | null; worktree: string | null;
  base_sha: string | null; lock_sha: string | null; pr_url: string | null; data: SessionData; created: number; active: number;
  /** What became of the PR on GitHub, and when. Empty while it is open. */
  pr_state: 'merged' | 'closed' | null; pr_ended: number | null;
  /** When you took the finished ticket off your list yourself. */
  cleared: number | null;
}
export type Action = 'reply' | 'retry' | 'accept' | 'unlock' | 'keep' | 'takeover' | 'drop';
export interface Option { label: string; detail: string; action: Action }
export interface Question {
  id: number; session: number; kind: 'agent' | 'test_change' | 'breaker' | 'blocked'; role: Role | null; claude_sid: string | null;
  stage: Stage; problem: string; context: string; options: Option[]; recommended: number; reason: string; evidence: Evidence[];
  status: 'open' | 'answered' | 'cancelled'; choice: number | null; answer: string | null; created: number; answered: number | null;
}

type Row = Record<string, any>;
type Val = string | number | null;
export const all = (sql: string, ...p: Val[]): Row[] => db.prepare(sql).all(...p) as Row[];
export const one = (sql: string, ...p: Val[]): Row | undefined => db.prepare(sql).get(...p) as Row | undefined;
export const run = (sql: string, ...p: Val[]): number => Number(db.prepare(sql).run(...p).lastInsertRowid);

export function insert(table: string, row: Record<string, Val>): number {
  const k = Object.keys(row);
  return run(`INSERT INTO ${table} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`, ...Object.values(row));
}

const toSession = (r: Row): Session => ({ ...r, data: JSON.parse(r.data) }) as Session;
const toQuestion = (r: Row): Question => ({ ...r, options: JSON.parse(r.options), evidence: JSON.parse(r.evidence) }) as Question;

export const getSession = (id: number): Session => {
  const r = one('SELECT * FROM sessions WHERE id = ?', id);
  if (!r) throw new Error(`No session ${id}`);
  return toSession(r);
};
export const listSessions = (): Session[] => all('SELECT * FROM sessions ORDER BY active DESC').map(toSession);
export function saveSession(s: Session): void {
  s.active = Date.now();
  run(`UPDATE sessions SET ref=?, title=?, stage=?, status=?, returns=?, test_returns=?, spend_limit=?, branch=?, worktree=?,
       base_sha=?, lock_sha=?, pr_url=?, data=?, active=? WHERE id=?`,
    s.ref, s.title, s.stage, s.status, s.returns, s.test_returns, s.spend_limit, s.branch, s.worktree,
    s.base_sha, s.lock_sha, s.pr_url, JSON.stringify(s.data), s.active, s.id);
}
export const getRepo = (id: number): Repo => {
  const r = one('SELECT * FROM repos WHERE id = ?', id);
  if (!r) throw new Error(`No repo ${id}`);
  return r as Repo;
};
export const listQuestions = (where = "status = 'open'", ...p: Val[]): Question[] =>
  all(`SELECT * FROM questions WHERE ${where} ORDER BY created, id`, ...p).map(toQuestion);

export const saveReview = (session: number, r: Review): void => {
  run('INSERT INTO reviews (session, body) VALUES (?, ?) ON CONFLICT(session) DO UPDATE SET body = excluded.body', session, JSON.stringify(r));
};
/** Tickets reviewed before places were recorded still have the reviewer's words. */
export function getReview(s: Session): Review | undefined {
  const r = one('SELECT body FROM reviews WHERE session = ?', s.id);
  if (r) return JSON.parse(r.body);
  if (s.status !== 'done') return undefined;
  const old = one("SELECT e.body FROM events e JOIN runs r ON r.id = e.run WHERE r.session = ? AND r.stage IN ('review', 'pr_review') AND e.kind = 'output' ORDER BY e.id DESC LIMIT 1", s.id);
  const said: { id: string; evidence: string }[] = old ? JSON.parse(old.body).requirements ?? [] : [];
  return said.length ? { sha: '', loose: [], requirements: (s.data.requirements ?? []).map((q) => ({ ...q, evidence: said.find((x) => x.id === q.id)?.evidence ?? '', tests: [], code: [], missing: [] })) } : undefined;
}

/** Claude reports the running total of a chat, including earlier runs that were resumed,
 *  so a chat costs its highest total, not the sum of its runs. */
export const spent = (session: number): number =>
  one('SELECT COALESCE(SUM(m), 0) AS s FROM (SELECT MAX(cost_total) AS m FROM runs WHERE session = ? GROUP BY claude_sid)', session)!.s;

export function getSettings(): Settings {
  const r = one("SELECT value FROM settings WHERE key = 'settings'");
  const v = r ? JSON.parse(r.value) : {};
  const { jira, linear } = DEFAULT_SETTINGS.trackers;
  // Only the server name is a setting. Which tools are allowed always comes from the code.
  return { ...DEFAULT_SETTINGS, ...v, trackers: { jira: { ...jira, server: v.trackers?.jira?.server ?? jira.server }, linear: { ...linear, server: v.trackers?.linear?.server ?? linear.server } } };
}
export const saveSettings = (s: Settings): void => {
  run("INSERT INTO settings (key, value) VALUES ('settings', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", JSON.stringify(s));
};
