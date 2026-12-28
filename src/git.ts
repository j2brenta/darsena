import { existsSync, mkdirSync, appendFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DATA, GH } from './config.ts';
import { exec, type ProcOptions } from './proc.ts';
import type { Repo } from './db.ts';

export class CommandFailed extends Error {}

export async function git(cwd: string, args: string[], o: ProcOptions = {}): Promise<string> {
  const auth = ['-c', 'credential.https://github.com.helper=', '-c', `credential.https://github.com.helper=!${GH} auth git-credential`];
  const r = await exec('git', [...auth, ...args], { cwd, timeoutMs: 10 * 60_000, ...o, env: { GIT_TERMINAL_PROMPT: '0', ...o.env } });
  if (r.code !== 0) throw new CommandFailed(`git ${args.join(' ')} failed:\n${r.out.trim().slice(-3000)}`);
  return r.out;
}

export async function gh(cwd: string, args: string[], o: ProcOptions = {}): Promise<string> {
  const r = await exec(GH, args, { cwd, timeoutMs: 5 * 60_000, ...o });
  if (r.code !== 0) throw new CommandFailed(`gh ${args.slice(0, 2).join(' ')} failed:\n${r.out.trim().slice(-3000)}`);
  return r.out.trim();
}

/** "owner/name" and GitHub URLs become an https clone address; anything else is used as given. */
export function cloneUrl(address: string): string {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(address);
  return m && !existsSync(address) ? `https://github.com/${m[1]}.git` : address;
}

const queues = new Map<number, Promise<unknown>>();
/** Tickets on the same repo share one clone, so work on the clone itself takes turns. */
function inTurn<T>(repoId: number, work: () => Promise<T>): Promise<T> {
  const p = (queues.get(repoId) ?? Promise.resolve()).catch(() => { /* reported to its own caller */ }).then(work);
  queues.set(repoId, p);
  return p;
}
const cloneDir = (repoId: number) => join(DATA, 'repos', String(repoId));

async function cloneOrFetch(repo: Pick<Repo, 'id' | 'address'>, o: ProcOptions): Promise<string> {
  const dir = cloneDir(repo.id);
  if (existsSync(join(dir, '.git'))) await git(dir, ['fetch', '--prune', 'origin'], o);
  else {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(join(DATA, 'repos'), { recursive: true });
    await git(DATA, ['clone', cloneUrl(repo.address), dir], o);
  }
  return dir;
}
export const ensureClone = (repo: Pick<Repo, 'id' | 'address'>, o: ProcOptions = {}): Promise<string> => inTurn(repo.id, () => cloneOrFetch(repo, o));

export const addWorktree = (repo: Repo, sessionId: number, wanted: string, o: ProcOptions): Promise<{ dir: string; branch: string; base: string }> =>
  inTurn(repo.id, async () => {
    const clone = await cloneOrFetch(repo, o);
    const dir = join(DATA, 'worktrees', String(sessionId));
    mkdirSync(join(DATA, 'worktrees'), { recursive: true });
    await git(clone, ['worktree', 'prune'], o);
    const taken = new Set((await git(clone, ['for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes/origin'], o))
      .split('\n').map((b) => b.replace(/^refs\/(heads|remotes\/origin)\//, '')));
    let branch = wanted;
    for (let i = 2; taken.has(branch); i++) branch = `${wanted}-${i}`;
    await git(clone, ['worktree', 'add', '--no-track', '-b', branch, dir, `origin/${repo.base}`], o);
    return { dir, branch, base: await head(dir) };
  });

/** Moves an untouched working copy to the newest base. One that a human has worked in stays as it is. */
export const refreshWorktree = (repo: Repo, dir: string, base: string, o: ProcOptions): Promise<string> =>
  inTurn(repo.id, async () => {
    await cloneOrFetch(repo, o);
    if ((await dirty(dir)).length || (await head(dir)) !== base) return base;
    await git(dir, ['reset', '--hard', `origin/${repo.base}`], o);
    return head(dir);
  });

export async function removeWorktree(repoId: number, dir: string): Promise<void> {
  if (existsSync(dir)) await git(cloneDir(repoId), ['worktree', 'remove', '--force', dir]);
}

export const head = async (dir: string): Promise<string> => (await git(dir, ['rev-parse', 'HEAD'])).trim();

/** Every path that differs from the last commit, including new files. */
export async function dirty(dir: string): Promise<string[]> {
  const out = await git(dir, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']);
  return out.split('\0').filter(Boolean).map((l) => l.slice(3));
}

/** The factory's own commits skip hooks: tests, lint and formatting run as separate stages,
 *  and the first commit holds tests that are meant to fail. */
export async function commitAll(dir: string, message: string): Promise<boolean> {
  if ((await dirty(dir)).length === 0) return false;
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '--no-verify', '-m', message]);
  return true;
}

/** What the setup command leaves behind (node_modules and the like) must never reach a commit. */
export async function ignoreLeftovers(dir: string): Promise<void> {
  await git(dir, ['checkout', '--', '.']);
  const left = (await git(dir, ['status', '--porcelain', '-z', '--untracked-files=normal'])).split('\0').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3));
  if (!left.length) return;
  const file = (await git(dir, ['rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'])).trim();
  mkdirSync(join(file, '..'), { recursive: true });
  appendFileSync(file, left.map((p) => `/${p}\n`).join(''));
}

export const changedSince = async (dir: string, sha: string, files: string[] = []): Promise<string[]> =>
  (await git(dir, ['diff', '--name-only', '--no-renames', '-z', sha, '--', ...files])).split('\0').filter(Boolean);

/** Tests that existed when the lock was set and have been edited or deleted since. New test files are fine. */
export const lockedChanges = async (dir: string, lock: string, testFiles: string[]): Promise<string[]> =>
  (await git(dir, ['diff', '--name-only', '--no-renames', '--diff-filter=MD', '-z', lock])).split('\0').filter((f) => f && (testFiles.includes(f) || isTestPath(f)));

const NOISE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$|\.(snap|map|min\.js)$/;
const TESTY = /(^|\/)(tests?|specs?|__tests__|__mocks__|fixtures)\/|(\.|_)(test|spec)s?\.\w+$|(^|\/)test_[^/]+\.py$|(^|\/)conftest\.py$/i;
/** Lock files and generated files say little about a change. */
export const isCounted = (p: string): boolean => !NOISE.test(p);
export const isTestPath = (p: string): boolean => TESTY.test(p);

/** Added plus deleted lines, leaving out tests and lock files. */
export async function productionLines(dir: string, base: string): Promise<number> {
  const out = await git(dir, ['diff', '--numstat', '--no-renames', '-z', `${base}..HEAD`]);
  let n = 0;
  for (const row of out.split('\0').filter(Boolean)) {
    const [add, del, file] = row.split('\t');
    if (file && !NOISE.test(file) && !isTestPath(file)) n += (Number(add) || 0) + (Number(del) || 0);
  }
  return n;
}

export async function diff(dir: string, base: string): Promise<string> {
  const files = (await changedSince(dir, base)).filter((f) => !NOISE.test(f));
  return files.length ? git(dir, ['diff', '--no-renames', base, '--', ...files]) : '';
}
