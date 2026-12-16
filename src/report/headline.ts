import type { Report } from '../types.js';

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
