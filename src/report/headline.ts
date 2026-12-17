import { allSites, type Report } from '../types.js';

export function fmtTokensShort(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(2).replace(/0$/, '') + 'M';
  if (n >= 1000) return Math.round(n / 1000) + 'K';
  return String(n);
}

/** One context reused by several questions; dry runs send nothing. */
export function contextHeadline(r: Pick<Report, 'context' | 'calls'>): string {
  const head = `${fmtTokensShort(r.context.totalTokens)}-token context`;
  const q = r.context.requests;
  if (q === 0) return `${head} · dry run (no request sent)`;
  const cached = (r.calls ?? []).slice(1).some((c) => (c.cachedTokens ?? 0) > 0);
  const base = `${head} · ${q} question${q === 1 ? '' : 's'}`;
  return q > 1 && cached ? `${base} (2nd served from cache)` : base;
}

/** "N breaks across M files" (non-dropped breaks; sites = user_site + verified more_sites), or null when none. */
export function breaksHeadline(r: Pick<Report, 'breaks'>): string | null {
  const live = r.breaks.filter((b) => b.status !== 'dropped');
  if (!live.length) return null;
  const files = new Set(live.flatMap((b) => allSites(b.finding).map((s) => s.path)));
  return `${live.length} break${live.length === 1 ? '' : 's'} across ${files.size} file${files.size === 1 ? '' : 's'}`;
}

export const isAdd = (r: Pick<Report, 'mode'>) => r.mode === 'add';

/** "Install review: left-pad@1.3.0" in add mode, "express 4.21.2 -> 5.1.0" for upgrades. */
export function reportTitle(r: Pick<Report, 'mode' | 'target'>): string {
  const t = r.target;
  return isAdd(r) ? `Install review: ${t.name}@${t.to}` : `${t.name} ${t.from} -> ${t.to}`;
}

/** What an add-mode review was compared against. Empty for upgrades. */
export function addSubtitle(r: Pick<Report, 'mode' | 'target'>): string {
  if (!isAdd(r)) return '';
  return r.target.from ? `compared with previous release ${r.target.from}` : 'first release: no previous version to compare';
}
