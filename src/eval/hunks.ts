import type { PrFile } from './github.js';
import { goldFiles } from './manifest.js';

/** Inclusive old-side (base commit) line range of one change group. */
export interface Hunk {
  start: number;
  end: number;
}
export interface Cite {
  path: string;
  start: number;
  end: number;
}
export interface HunkScore {
  /** gold hunks with at least one citation within tolerance */
  hit: number;
  hunks: number;
  /** citations within tolerance of some gold hunk */
  citesIn: number;
  cites: number;
  precision: number;
  recall: number;
}

export const HUNK_TOLERANCE = 3;

/**
 * Old-side changed ranges of a unified-diff patch (GitHub `patch` field). Each run of consecutive
 * -/+ lines is one hunk (git's context-padded hunks would be too coarse). A run with removals covers
 * the removed old lines; a pure insertion is a point at the old line it precedes (or the last old line
 * for an insertion at EOF). Line numbers refer to the base commit.
 */
export function parseOldHunks(patch: string | undefined): Hunk[] {
  if (!patch) return [];
  const out: Hunk[] = [];
  let old = 0;
  let inHunk = false;
  type Run = { start: number; end: number; removed: boolean };
  const st: { run: Run | null } = { run: null };
  const flush = () => {
    if (st.run) out.push({ start: st.run.start, end: st.run.end });
    st.run = null;
  };
  for (const line of patch.split('\n')) {
    const m = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line);
    if (m) {
      flush();
      old = Number(m[1]);
      inHunk = true;
      continue;
    }
    if (!inHunk || line.startsWith('\\')) continue;
    const c = line[0];
    if (c === '-') {
      const run = st.run;
      if (!run || !run.removed) {
        // a pending pure insertion point is replaced by the real removed range
        st.run = { start: run ? run.start : old, end: old, removed: true };
      } else run.end = old;
      old++;
    } else if (c === '+') {
      st.run ??= { start: old, end: old, removed: false };
    } else {
      flush();
      old++;
    }
  }
  flush();
  return out;
}

/** Gold hunks per gold file, keyed like goldFiles() (relative to subdir). Added files have no old side. */
export function goldHunks(files: PrFile[], subdir?: string, eco: 'npm' | 'pypi' = 'npm'): Record<string, Hunk[]> {
  const sub = (subdir ?? '').replace(/^\/+|\/+$/g, '');
  const keep = new Set(goldFiles(files.map((f) => f.filename), subdir, eco));
  const out: Record<string, Hunk[]> = {};
  for (const f of files) {
    const rel = sub ? (f.filename.startsWith(sub + '/') ? f.filename.slice(sub.length + 1) : null) : f.filename;
    if (rel === null || !keep.has(rel) || f.status === 'added') continue;
    const h = parseOldHunks(f.patch);
    if (h.length) out[rel] = h;
  }
  return out;
}

const near = (c: Cite, h: Hunk, tol: number) => c.start <= h.end + tol && c.end >= h.start - tol;

export function scoreHunks(cites: Cite[], gold: Record<string, Hunk[]>, tol = HUNK_TOLERANCE): HunkScore {
  const hunks = Object.values(gold).reduce((a, h) => a + h.length, 0);
  let hit = 0;
  for (const [file, hs] of Object.entries(gold)) {
    const mine = cites.filter((c) => c.path === file);
    for (const h of hs) if (mine.some((c) => near(c, h, tol))) hit++;
  }
  const citesIn = cites.filter((c) => (gold[c.path] ?? []).some((h) => near(c, h, tol))).length;
  return hunkRatios({ hit, hunks, citesIn, cites: cites.length });
}

export function hunkRatios(s: Pick<HunkScore, 'hit' | 'hunks' | 'citesIn' | 'cites'>): HunkScore {
  return {
    ...s,
    precision: s.cites ? s.citesIn / s.cites : s.hunks ? 0 : 1,
    recall: s.hunks ? s.hit / s.hunks : s.cites ? 0 : 1,
  };
}

export function microHunks(rows: HunkScore[]): HunkScore {
  const sum = (k: 'hit' | 'hunks' | 'citesIn' | 'cites') => rows.reduce((a, r) => a + r[k], 0);
  return hunkRatios({ hit: sum('hit'), hunks: sum('hunks'), citesIn: sum('citesIn'), cites: sum('cites') });
}
