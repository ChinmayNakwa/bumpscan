import { packument } from '../resolve/npm.js';
import { pypiUploadTime } from '../resolve/pypi.js';
import { mapLimit } from '../util/run.js';
import type { Ecosystem } from '../types.js';
import type { SignalContext } from './index.js';
import type { Signal } from './types.js';

export const DEFAULT_MIN_AGE_DAYS = 7;
const MAX_DEP_LOOKUPS = 30;
const CONCURRENCY = 6;

/** "5 hours ago" under 2 days, otherwise "3 days ago". */
export function humanAge(ms: number): string {
  const hours = Math.floor(Math.max(0, ms) / 3_600_000);
  if (hours < 1) return 'less than an hour ago';
  if (hours < 48) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** ISO publish time of name@version, or undefined when unknown. */
export async function publishTime(eco: Ecosystem, name: string, version: string): Promise<string | undefined> {
  if (eco === 'npm') return (await packument(name)).time?.[version];
  if (eco === 'pypi') return pypiUploadTime(name, version);
  return undefined;
}

/** Review signal for every version (the target and the added/changed dependencies) younger than --min-age days. */
export async function cooldownSignals(ctx: SignalContext): Promise<Signal[]> {
  const days = ctx.opts.minAgeDays ?? DEFAULT_MIN_AGE_DAYS;
  const eco = ctx.target.eco;
  if (!(days > 0) || eco === 'local') return [];
  const minMs = days * 86_400_000;

  const lookups: { name: string; version: string; dep: boolean }[] = [{ name: ctx.target.name, version: ctx.target.to, dep: false }];
  const seen = new Set(lookups.map((l) => `${l.name}@${l.version}`));
  const deps = [
    ...ctx.added.map((a) => ({ name: a.name, version: a.version })),
    ...ctx.changed.map((c) => ({ name: c.name, version: c.newVersion })),
  ];
  for (const d of deps) {
    const key = `${d.name}@${d.version}`;
    if (seen.has(key)) continue;
    seen.add(key);
    lookups.push({ ...d, dep: true });
  }
  const capped = [lookups[0], ...lookups.slice(1, 1 + MAX_DEP_LOOKUPS)];
  if (lookups.length > capped.length) ctx.opts.log?.(`cooldown: checked ${MAX_DEP_LOOKUPS} of ${lookups.length - 1} changed dependencies`);

  const found = await mapLimit(capped, CONCURRENCY, async (l) => {
    try {
      const iso = await publishTime(eco, l.name, l.version);
      const t = iso ? Date.parse(iso) : NaN;
      return Number.isFinite(t) ? { l, age: ctx.now.getTime() - t } : undefined;
    } catch {
      return undefined; // registry unreachable for this one: no signal
    }
  });
  const out: Signal[] = [];
  for (const f of found) {
    if (!f || f.age >= minMs) continue;
    out.push({
      kind: 'cooldown',
      level: 'review',
      package: f.l.name,
      version: f.l.version,
      title: `Published ${humanAge(f.age)}, younger than the ${days}-day minimum age`,
      ...(f.l.dep ? { detail: `Dependency of ${ctx.target.name}@${ctx.target.to}. Fresh releases are where most supply-chain attacks live; wait or pin an older version.` } : {}),
      id: 'min-age',
    });
  }
  return out;
}
