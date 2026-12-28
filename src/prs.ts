import { DATA } from './config.ts';
import { changed } from './bus.ts';
import { all, getSession, insert, run as sql } from './db.ts';
import { gh } from './git.ts';

const WEEK = 7 * 86_400_000;
let last = 0, busy: Promise<void> | undefined, problem = '';
/** Why GitHub could not be asked the last time, or nothing. */
export const prProblem = (): string => problem;

/** Asks GitHub what became of the pull requests that are waiting for you. It only reads. */
export function checkPrs(minAge = 0): Promise<void> {
  if (busy) return busy;
  if (Date.now() - last < minAge) return Promise.resolve();
  return (busy = look().finally(() => { last = Date.now(); busy = undefined; }));
}

async function look(): Promise<void> {
  const before = problem;
  problem = '';
  for (const { id, pr_url } of all("SELECT id, pr_url FROM sessions WHERE status = 'done' AND pr_url LIKE 'https://%' AND pr_state IS NULL AND (cleared IS NULL OR cleared > ?) ORDER BY id", Date.now() - WEEK)) {
    try {
      const out = await gh(DATA, ['pr', 'view', pr_url, '--json', 'state,mergedAt,closedAt'], { timeoutMs: 20_000 });
      // gh may print advice around the answer.
      const line = out.split('\n').findLast((l) => l.startsWith('{'));
      if (!line) throw new Error('GitHub gave no answer.');
      const pr = JSON.parse(line) as { state: string; mergedAt: string | null; closedAt: string | null };
      if (pr.state !== 'MERGED' && pr.state !== 'CLOSED') continue;
      const merged = pr.state === 'MERGED';
      sql('UPDATE sessions SET pr_state = ?, pr_ended = ? WHERE id = ?', merged ? 'merged' : 'closed', Date.parse((merged ? pr.mergedAt : pr.closedAt) ?? '') || Date.now(), id);
      insert('log', { session: id, ts: Date.now(), stage: 'ready', text: merged ? 'The PR was merged on GitHub' : 'The PR was closed on GitHub without merging' });
      changed(id);
    } catch (e) {
      // The others would fail the same way.
      problem = e instanceof Error ? e.message : String(e);
      break;
    }
  }
  if (problem !== before) changed(0);
}

/** Takes a ready ticket off your list, or puts it back. Nothing changes on GitHub or in the ticket system. */
export function setAside(id: number, on: boolean): void {
  if (getSession(id).status !== 'done') throw new Error('Only a ready ticket can be set aside.');
  sql('UPDATE sessions SET cleared = ? WHERE id = ?', on ? Date.now() : null, id);
  insert('log', { session: id, ts: Date.now(), stage: 'ready', text: on ? 'You marked this ticket as done' : 'You put this ticket back in Ready' });
  changed(id);
}
