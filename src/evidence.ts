import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { changedSince, git, isCounted, isTestPath } from './git.ts';

export interface Line { n: number; text: string; changed?: boolean; mark?: boolean }
export interface Snippet { file: string; note?: string; lines: Line[] }
export type Evidence =
  | { kind: 'code'; title: string; note: string; lines: Line[] }
  | { kind: 'output' | 'diff'; title: string; note: string; text: string };
/** Where an agent says to look. The factory reads the lines itself, so what you see is the real file. */
export interface Place { file: string; line?: number; start?: number; end?: number; note?: string }

export interface ReviewedRequirement { id: string; text: string; evidence: string; tests: Snippet[]; code: Snippet[]; missing: string[] }
export interface Review { sha: string; requirements: ReviewedRequirement[]; loose: Snippet[] }

const MAX_LINES = 60;

/** Reads a file inside the working copy; anything that leads outside it is treated as missing. */
function readInside(dir: string, file: string): string[] | undefined {
  try {
    const root = realpathSync(dir), path = realpathSync(join(root, file));
    if (!path.startsWith(root + sep) || path === join(root, '.git') || path.startsWith(join(root, '.git') + sep)) return undefined;
    return readFileSync(path, 'utf8').replace(/\n$/, '').split('\n');
  } catch { return undefined; }
}

export function snippet(dir: string, file: string, start: number, end: number, changed?: Set<number>): Snippet | undefined {
  const all = readInside(dir, file);
  if (!all || !(start >= 1) || start > all.length) return undefined;
  const last = Math.min(Math.max(end || start, start), all.length, start + MAX_LINES - 1);
  return { file, lines: all.slice(start - 1, last).map((text, i) => ({ n: start + i, text: text.slice(0, 400), ...(changed?.has(start + i) ? { changed: true } : {}) })) };
}

export function placeEvidence(dir: string | null, places: Place[] = []): Evidence[] {
  if (!dir || !existsSync(dir)) return [];
  return places.slice(0, 6).flatMap((p): Evidence[] => {
    const at = Number(p.line ?? p.start) || 0;
    const s = snippet(dir, p.file, Math.max(1, at - 5), at ? at + 7 : 30);
    if (!s) return [];
    return [{ kind: 'code', title: at ? `${p.file}:${at}` : p.file, note: p.note ?? '', lines: s.lines.map((l) => (l.n === at ? { ...l, mark: true } : l)) }];
  });
}

/** The part of a long test log that says what went wrong. */
export function excerpt(output: string, size = 32): string {
  const lines = output.replace(/\x1b\[[0-9;]*m/g, '').trimEnd().split('\n');
  for (const re of [/^E {2,}\S|AssertionError|panicked at|--- FAIL/, /\b\w*(Error|Exception)\b.*:/, /^\s*(✖|●|not ok|FAIL)/]) {
    const at = lines.findIndex((l) => re.test(l));
    if (at >= 0) { const from = Math.max(0, at - 8); return [...(from ? ['...'] : []), ...lines.slice(from, from + size), ...(from + size < lines.length ? ['...'] : [])].join('\n'); }
  }
  return lines.slice(-size).join('\n');
}
export const outputEvidence = (title: string, output: string): Evidence => ({ kind: 'output', title, note: '', text: excerpt(output) });

export async function changeEvidence(dir: string, base: string, title: string): Promise<Evidence[]> {
  // New files only show in a diff once they are staged. A throwaway index keeps the real one as it was.
  const index = join(tmpdir(), `factory-index-${randomUUID()}`), o = { env: { GIT_INDEX_FILE: index } };
  let text = '';
  try {
    await git(dir, ['read-tree', 'HEAD'], o);
    await git(dir, ['add', '-A'], o);
    const files = (await git(dir, ['diff', '--cached', '--name-only', '--no-renames', '-z', base], o)).split('\0').filter((f) => f && isCounted(f));
    if (files.length) text = await git(dir, ['diff', '--cached', '--no-renames', base, '--', ...files], o);
  } finally { rmSync(index, { force: true }); }
  const lines = text.trimEnd().split('\n');
  if (!lines[0]) return [];
  const max = 160;
  return [{ kind: 'diff', title, note: lines.length > max ? `First ${max} of ${lines.length} lines. The ticket page has all of it.` : '', text: lines.slice(0, max).join('\n') }];
}

/** New-side line numbers that a change added or edited, per file. */
export async function changedLines(dir: string, base: string): Promise<Map<string, Set<number>>> {
  const out = new Map<string, Set<number>>();
  for (const file of await changedSince(dir, base)) {
    const set = new Set<number>();
    for (const m of (await git(dir, ['diff', '-U0', '--no-renames', base, '--', file])).matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
      for (let i = 0; i < Number(m[2] ?? 1); i++) set.add(Number(m[1]) + i);
    }
    out.set(file, set);
  }
  return out;
}

const TRIVIAL = /^\s*([\])}>;,]*|import\b.*|from\b.*\bimport\b.*|use\b.*;|#include\b.*|"""|'''|\/\*\*?|\*\/|else:?|try:?|if TYPE_CHECKING:|\} else \{)\s*$/;

/** Changed production lines that no requirement points to: the likeliest place for something nobody asked for. */
function looseEnds(dir: string, changed: Map<string, Set<number>>, cited: Map<string, Set<number>>, testFiles: string[]): Snippet[] {
  const out: Snippet[] = [];
  for (const [file, lines] of changed) {
    if (!isCounted(file) || isTestPath(file) || testFiles.includes(file)) continue;
    const all = readInside(dir, file);
    if (!all) { out.push({ file, note: 'Deleted', lines: [] }); continue; }
    const open = [...lines].filter((n) => !cited.get(file)?.has(n) && !TRIVIAL.test(all[n - 1] ?? '')).sort((a, b) => a - b);
    for (let i = 0; i < open.length;) {
      let j = i;
      while (j + 1 < open.length && open[j + 1] - open[j] <= 3) j++;
      const s = snippet(dir, file, open[i], open[j], lines);
      if (s) out.push(s);
      i = j + 1;
    }
  }
  return out;
}

type Cited = { id: string; evidence?: string; code?: Place[]; tests?: Place[] };
export async function buildReview(dir: string, base: string, sha: string, requirements: { id: string; text: string }[], verdicts: Cited[], testFiles: string[]): Promise<Review> {
  const changed = await changedLines(dir, base);
  const cited = new Map<string, Set<number>>();
  const clean = (f: string) => f.replace(`${dir}/`, '').replace(/^\.\//, '');
  const read = (places: Place[] = [], missing: string[]) => places.slice(0, 8).flatMap((p) => {
    const file = clean(p.file), s = snippet(dir, file, Number(p.start), Number(p.end), changed.get(file));
    if (!s) { missing.push(`${file}:${p.start}`); return []; }
    const set = cited.get(file) ?? new Set<number>();
    for (let n = Number(p.start); n <= (Number(p.end) || Number(p.start)); n++) set.add(n);
    cited.set(file, set);
    return [{ ...s, ...(p.note ? { note: p.note } : {}) }];
  });
  const rows = requirements.map((r): ReviewedRequirement => {
    const v = verdicts.find((x) => x.id === r.id), missing: string[] = [];
    return { ...r, evidence: v?.evidence ?? '', tests: read(v?.tests, missing), code: read(v?.code, missing), missing };
  });
  return { sha, requirements: rows, loose: looseEnds(dir, changed, cited, testFiles) };
}
