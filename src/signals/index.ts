import type { Ecosystem, ScanMode } from '../types.js';
import type { UpgradeSpec } from '../resolve/spec.js';
import type { Signal } from './types.js';
import { cooldownSignals } from './cooldown.js';
import { exportsSignals } from './exports.js';
import { osvSignals } from './osv.js';
import { patternSignals } from './patterns.js';

export type { Signal, SignalKind, SignalLevel } from './types.js';

/** A dependency that is new in the diff (its dir is undefined when the fetch failed). */
export interface SignalAdded {
  name: string;
  version: string;
  dir?: string;
}
/** A dependency whose version changed in the diff (dirs are undefined when a fetch failed). */
export interface SignalChanged {
  name: string;
  oldVersion: string;
  newVersion: string;
  oldDir?: string;
  newDir?: string;
}

export interface SignalContext {
  spec: UpgradeSpec;
  mode: ScanMode;
  /** the reviewed package: from is '' when there is no previous release */
  target: { eco: Ecosystem; name: string; from: string; to: string };
  /** unpacked old / new target; oldDir is undefined when there is no old version (add mode, empty baseline) */
  oldDir?: string;
  newDir?: string;
  added: SignalAdded[];
  changed: SignalChanged[];
  /** injected clock, so tests are deterministic */
  now: Date;
  opts: {
    /** --min-age in days; undefined means the default (7), 0 disables the cooldown signal */
    minAgeDays?: number;
    log?: (msg: string) => void;
  };
}

/**
 * Deterministic checks computed by code, OUTSIDE the prompt. A producer must never change anything that
 * is sent to the model (no edits to Report.deps.flags). It may throw: scan logs a warning and carries on.
 */
export type SignalProducer = (ctx: SignalContext) => Promise<Signal[]>;

/**
 * REGISTRATION POINT. Add one import above and one entry here per producer, e.g.
 *   import { osvSignals } from './osv.js';  ->  osvSignals,
 *   import { patternSignals } from './patterns.js';  ->  patternSignals,
 */
/** OSV advisories (MAL-* malware, new / fixed vulnerabilities) for the target and every changed or added dependency. */
export const osvProducer: SignalProducer = (ctx) =>
  osvSignals({
    eco: ctx.target.eco,
    target: { name: ctx.target.name, from: ctx.target.from, to: ctx.target.to },
    changed: ctx.changed.map((c) => ({ name: c.name, from: c.oldVersion, to: c.newVersion })),
    added: ctx.added.map((a) => ({ name: a.name, version: a.version })),
  });

/** Max dependency packages the pattern scan reads (the target is always scanned). */
const MAX_PATTERN_DEPS = 60;

/**
 * Newly introduced supply-chain code patterns in the target AND in changed / added dependencies
 * (the Sept 2025 chalk/debug and Shai-Hulud releases mostly reached users as transitive deps).
 * Path prefixes match the packer's paths, so evidence lines up with the report.
 */
export const patternProducer: SignalProducer = async (ctx) => {
  const jobs: Parameters<typeof patternSignals>[0][] = [];
  if (ctx.newDir) jobs.push({ pkg: ctx.target.name, version: ctx.target.to, oldDir: ctx.oldDir, newDir: ctx.newDir, pathPrefix: `new/${ctx.target.name}/` });
  const deps = [
    ...ctx.changed.filter((c) => c.newDir).map((c) => ({ pkg: c.name, version: c.newVersion, oldDir: c.oldDir, newDir: c.newDir!, pathPrefix: `depnew/${c.name}@${c.newVersion}/` })),
    ...ctx.added.filter((a) => a.dir).map((a) => ({ pkg: a.name, version: a.version, oldDir: undefined, newDir: a.dir!, pathPrefix: `depnew/${a.name}@${a.version}/` })),
  ];
  jobs.push(...deps.slice(0, MAX_PATTERN_DEPS));
  const out: Signal[] = [];
  for (const j of jobs) out.push(...(await patternSignals(j)));
  return out;
};

export const PRODUCERS: SignalProducer[] = [cooldownSignals, exportsSignals, osvProducer, patternProducer];

/** Runs all producers concurrently; a producer that fails is logged as a warning and never fails the scan. */
export async function collectSignals(ctx: SignalContext, producers: SignalProducer[] = PRODUCERS): Promise<Signal[]> {
  const results = await Promise.allSettled(producers.map((p) => p(ctx)));
  const out: Signal[] = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') out.push(...r.value);
    else {
      const msg = r.reason instanceof Error ? r.reason.message : String(r.reason);
      (ctx.opts.log ?? (() => {}))(`warning: signal producer ${producers[i].name || i} failed: ${msg.split('\n')[0]}`);
    }
  });
  return out;
}

const RANK = { block: 0, review: 1, info: 2 } as const;

/** Stable order for display: block, then review, then info. */
export function sortSignals(signals: Signal[]): Signal[] {
  return signals
    .map((s, i) => ({ s, i }))
    .sort((a, b) => RANK[a.s.level] - RANK[b.s.level] || a.i - b.i)
    .map((x) => x.s);
}
