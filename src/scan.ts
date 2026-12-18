import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type {
  BehaviorFinding,
  RawBreakFinding,
  CallStats,
  PackedContext,
  PkgFlags,
  Report,
  ResolvedPkg,
  ScanMode,
  Tree,
} from './types.js';
import type { UpgradeSpec } from './resolve/spec.js';
import { diffTrees } from './resolve/diff.js';
import { typosquatOf } from './resolve/typosquat.js';
import { resolveNpmTree, resolveNpmVersion, npmFlags } from './resolve/npm.js';
import { resolvePypiTree, resolvePypiTrees, resolvePypiVersion, pypiFlags } from './resolve/pypi.js';
import { resolveLocalTree } from './resolve/local.js';
import { resolveCompanion, type CompanionTypes } from './resolve/companion.js';
import { fetchPkg } from './fetch/fetcher.js';
import { pack } from './pack/packer.js';
import { callSavant } from './llm/savant.js';
import { SYSTEM_PROMPT, addBehaviorTask, behaviorTask, breakageTask } from './llm/prompts.js';
import { BEHAVIOR_SCHEMA, BREAKAGE_SCHEMA } from './llm/schema.js';
import { buildSnippets, verifyBehaviors, verifyBreaks } from './verify/verifier.js';
import { expandBreaks } from './verify/expand.js';
import { computeVerdict } from './report/verdict.js';
import { collectSignals } from './signals/index.js';
import type { Signal } from './signals/types.js';
import { makePatch } from './patch/patcher.js';
import { fmtTokens, mapLimit } from './util/run.js';

export interface ScanOptions {
  spec: UpgradeSpec;
  /** for eco 'local': folders of the old and new package */
  localOld?: string;
  localNew?: string;
  repoDir: string;
  maxTokens?: number;
  effort?: 'low' | 'high' | 'max';
  fullOld?: boolean;
  /** only resolve, fetch and pack; no LLM call */
  dryRun?: boolean;
  /** which calls to make */
  calls?: { breakage?: boolean; behavior?: boolean; patch?: boolean };
  /** npm only: explicit @types/<pkg> target version (--types-to) */
  typesTo?: string;
  /** npm only: set false to skip the companion @types upgrade */
  companionTypes?: boolean;
  /** default 'upgrade'. 'add': spec.from is the previous release or '' (no previous release: empty baseline) */
  mode?: ScanMode;
  /** default true: add every other use of each broken API found by search (src/verify/expand.ts); false = model sites only */
  expand?: boolean;
  /** run tsc on the patched temp copy */
  typecheck?: boolean;
  /** cooldown signal: versions younger than this many days get a review signal (default 7, 0 disables) */
  minAgeDays?: number;
  log?: (msg: string) => void;
}

export interface ScanResult {
  report: Report;
  ctx: PackedContext;
}

export const TOOL_VERSION: string = (createRequire(import.meta.url)('../package.json') as { version: string }).version;

async function hasNativeFile(dir: string, depth = 0): Promise<boolean> {
  if (depth > 4) return false;
  let ents;
  try {
    ents = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of ents) {
    if (e.isSymbolicLink() || e.name === 'node_modules') continue;
    if (e.isFile() && (e.name === 'binding.gyp' || e.name.endsWith('.node'))) return true;
    if (e.isDirectory() && (await hasNativeFile(path.join(dir, e.name), depth + 1))) return true;
  }
  return false;
}

export async function localFlags(p: ResolvedPkg, isAdded = false): Promise<PkgFlags> {
  const flags: string[] = [];
  const dir = p.localDir;
  if (dir) {
    try {
      const m = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
      for (const hook of ['preinstall', 'install', 'postinstall']) if (m.scripts?.[hook]) flags.push(`${hook}-script`);
      if (m.gypfile) flags.push('native-build');
      if (isAdded && !m.repository) flags.push('no-repository');
    } catch {
      /* no manifest */
    }
    if (!flags.includes('native-build') && (await hasNativeFile(dir))) flags.push('native-build');
  }
  return { name: p.name, version: p.version, flags };
}

async function resolveTrees(opts: ScanOptions, log: (m: string) => void): Promise<{ from: string; to: string; oldTree: Tree; newTree: Tree }> {
  const { spec } = opts;
  if (spec.eco === 'local') {
    if (opts.mode === 'add' && opts.localNew && !opts.localOld) {
      // add mode without --old: first release, empty baseline
      const newTree = await resolveLocalTree(opts.localNew);
      return { from: '', to: newTree.root.version, oldTree: { root: { eco: 'local', name: newTree.root.name, version: '' }, pkgs: new Map(), notes: [] }, newTree };
    }
    if (!opts.localOld || !opts.localNew) throw new Error('local mode needs --old and --new folders');
    const [oldTree, newTree] = await Promise.all([resolveLocalTree(opts.localOld), resolveLocalTree(opts.localNew)]);
    return { from: oldTree.root.version, to: newTree.root.version, oldTree, newTree };
  }
  const resolveVersion = spec.eco === 'npm' ? resolveNpmVersion : resolvePypiVersion;
  if (opts.mode === 'add' && spec.from === '') {
    // first release ever: empty baseline, nothing to resolve or fetch on the old side
    const to = await resolveVersion(spec.name, spec.to);
    log(`resolved ${spec.name} ${to} (no previous release)`);
    const newTree = spec.eco === 'npm' ? await resolveNpmTree(spec.name, to) : await resolvePypiTree(spec.name, to);
    const root: ResolvedPkg = { eco: spec.eco, name: spec.name, version: '' };
    return { from: '', to, oldTree: { root, pkgs: new Map(), notes: [] }, newTree };
  }
  const [from, to] = await Promise.all([resolveVersion(spec.name, spec.from), resolveVersion(spec.name, spec.to)]);
  log(`resolved ${spec.name} ${from} -> ${to}`);
  const [oldTree, newTree] =
    spec.eco === 'npm'
      ? await Promise.all([resolveNpmTree(spec.name, from), resolveNpmTree(spec.name, to)])
      : await resolvePypiTrees(spec.name, from, to);
  for (const n of [...oldTree.notes, ...newTree.notes]) log(`note: ${n}`);
  return { from, to, oldTree, newTree };
}

/**
 * resolve old/new trees -> diffTrees -> flags -> fetch -> pack -> calls A and B (shared cacheKey =
 * ctx.prefixHash) -> verify -> snippets -> verdict -> Report. dryRun returns an empty GO report.
 */
export async function scan(opts: ScanOptions): Promise<ScanResult> {
  const log = opts.log ?? (() => {});
  const { spec } = opts;
  const { from, to, oldTree, newTree } = await resolveTrees(opts, log);
  const diff = diffTrees(oldTree, newTree);
  log(`dependency diff: +${diff.added.length} -${diff.removed.length} ~${diff.changed.length}`);
  const name = spec.eco === 'local' ? oldTree.root.name : newTree.root.name;

  const flagFn = async (p: ResolvedPkg, prev?: string): Promise<PkgFlags> =>
    spec.eco === 'npm' ? npmFlags(p.name, p.version, prev) : spec.eco === 'pypi' ? pypiFlags(p.name, p.version, prev) : localFlags(p, prev === undefined);
  const flagged = [
    { p: newTree.root, prev: oldTree.root.version || undefined },
    ...diff.added.map((p) => ({ p, prev: undefined as string | undefined })),
  ];
  const allFlags = await mapLimit(flagged, 6, (x) => flagFn(x.p, x.prev));
  if (opts.mode === 'add') {
    const rootFlags = allFlags[0];
    const squat = typosquatOf(spec.eco, name);
    if (squat) rootFlags.flags.push(`typosquat-of:${squat}`);
    if (from === '') rootFlags.flags.push('first-release');
  }
  const flags = allFlags.filter((f) => f.flags.length > 0);

  // companion @types/<pkg> upgrade (npm only)
  let companion: CompanionTypes | undefined;
  let companionDiff: ReturnType<typeof diffTrees> | undefined;
  let companionTrees: { o: ResolvedPkg; n: ResolvedPkg } | undefined;
  if (spec.eco === 'npm' && opts.companionTypes !== false) {
    try {
      const r = await resolveCompanion({ repoDir: opts.repoDir, name, newVersion: to, typesTo: opts.typesTo });
      if (r && 'note' in r) log(`note: ${r.note}`);
      else if (r) {
        companion = r.companion;
        const [ot, nt] = await Promise.all([
          resolveNpmTree(companion.name, companion.from),
          resolveNpmTree(companion.name, companion.to),
        ]);
        companionDiff = diffTrees(ot, nt);
        companionTrees = { o: ot.root, n: nt.root };
        log(`companion types: ${companion.name} ${companion.from} -> ${companion.to} (+${companionDiff.added.length} ~${companionDiff.changed.length} deps)`);
      }
    } catch (e) {
      log(`warning: companion types skipped: ${(e as Error).message.split('\n')[0]}`);
      companion = undefined;
      companionDiff = undefined;
    }
  }

  log('fetching packages');
  const emptyBaseline = opts.mode === 'add' && from === '';
  const tmpDirs: string[] = [];
  const mkEmpty = async () => {
    const d = await fs.mkdtemp(path.join(os.tmpdir(), 'bumpscan-empty-'));
    tmpDirs.push(d);
    return d;
  };
  const compExtra: { name: string; from: string; to: string }[] = [];
  let oldDir!: string, newDir!: string, ctx!: PackedContext;
  let signals: Signal[] = [];
  try {
  [oldDir, newDir] = await Promise.all([emptyBaseline ? mkEmpty() : fetchPkg(oldTree.root), fetchPkg(newTree.root)]);
  const tryFetch = async (p: ResolvedPkg): Promise<string | undefined> => {
    try {
      return await fetchPkg(p);
    } catch (e) {
      log(`warning: could not fetch ${p.name}@${p.version}: ${(e as Error).message.split('\n')[0]}`);
      return undefined;
    }
  };
  const addedDirs = await mapLimit(diff.added, 6, async (p) => ({ p, dir: await tryFetch(p) }));
  const changedDirs = await mapLimit(diff.changed, 6, async (c) => ({
    c,
    o: await tryFetch(c.old),
    n: await tryFetch(c.new),
  }));

  // companion packages go into the dep sections, flagged; skip anything the main diff already covers
  const compChanged: { name: string; oldVersion: string; newVersion: string; oldDir: string; newDir: string; companion: true }[] = [];
  const compAdded: { name: string; version: string; dir: string; companion: true }[] = [];
  if (companion && companionDiff && companionTrees) {
    const covered = new Set([...diff.changed.map((c) => `${c.name}@${c.new.version}`), ...diff.added.map((p) => `${p.name}@${p.version}`)]);
    const pairs = [
      { name: companion.name, o: companionTrees.o, n: companionTrees.n },
      ...companionDiff.changed.map((c) => ({ name: c.name, o: c.old, n: c.new })),
    ].filter((x) => !covered.has(`${x.name}@${x.n.version}`));
    const fetched = await mapLimit(pairs, 4, async (x) => ({ x, od: await tryFetch(x.o), nd: await tryFetch(x.n) }));
    for (const { x, od, nd } of fetched) {
      if (!od || !nd) continue;
      compChanged.push({ name: x.name, oldVersion: x.o.version, newVersion: x.n.version, oldDir: od, newDir: nd, companion: true });
      if (x.name !== companion.name) compExtra.push({ name: x.name, from: x.o.version, to: x.n.version });
    }
    const addedFetched = await mapLimit(companionDiff.added.filter((p) => !covered.has(`${p.name}@${p.version}`)), 4, async (p) => ({ p, dir: await tryFetch(p) }));
    for (const { p, dir } of addedFetched) {
      if (!dir) continue;
      compAdded.push({ name: p.name, version: p.version, dir, companion: true });
      compExtra.push({ name: p.name, from: '', to: p.version });
    }
    if (!compChanged.some((c) => c.name === companion!.name)) companion = undefined;
  }

  log('packing context');
  ctx = await pack({
    target: { eco: spec.eco, name, from, to },
    oldDir,
    newDir,
    changed: [
      ...changedDirs
        .filter((x) => x.o && x.n)
        .map((x) => ({ name: x.c.name, oldVersion: x.c.old.version, newVersion: x.c.new.version, oldDir: x.o!, newDir: x.n! })),
      ...compChanged,
    ],
    added: [...addedDirs.filter((x) => x.dir).map((x) => ({ name: x.p.name, version: x.p.version, dir: x.dir! })), ...compAdded],
    repoDir: opts.repoDir,
    maxTokens: opts.maxTokens ?? 3_400_000,
    fullOld: opts.fullOld,
    flags,
  });

  // deterministic signals: computed by code, never part of the packed prompt or the LLM calls (must stay inside the try: the empty baseline dir is removed below)
  signals = await collectSignals({
    spec,
    mode: opts.mode ?? 'upgrade',
    target: { eco: spec.eco, name, from, to },
    oldDir: emptyBaseline ? undefined : oldDir,
    newDir,
    added: addedDirs.map((x) => ({ name: x.p.name, version: x.p.version, dir: x.dir })),
    changed: changedDirs.map((x) => ({ name: x.c.name, oldVersion: x.c.old.version, newVersion: x.c.new.version, oldDir: x.o, newDir: x.n })),
    now: new Date(),
    opts: { minAgeDays: opts.minAgeDays, log },
  });
  log(`signals: ${signals.length}`);
  } finally {
    await Promise.all(tmpDirs.map((d) => fs.rm(d, { recursive: true, force: true })));
  }
  log(`packed ${ctx.files.length} files, ~${ctx.totalTokens} tokens (${ctx.excluded.length} excluded)`);

  const target = { eco: spec.eco, name, from, to };
  const report: Report = {
    tool: { name: 'bumpscan', version: TOOL_VERSION },
    createdAt: new Date().toISOString(),
    mode: opts.mode ?? 'upgrade',
    target,
    repo: { name: path.basename(path.resolve(opts.repoDir)), files: ctx.files.filter((f) => f.section === 'repo').length },
    deps: {
      added: diff.added.map((p) => ({ name: p.name, version: p.version })),
      removed: diff.removed.map((p) => ({ name: p.name, version: p.version })),
      changed: diff.changed.map((c) => ({ name: c.name, from: c.old.version, to: c.new.version })),
      flags,
      ...(companion ? { companionTypes: { ...companion, deps: compExtra } } : {}),
    },
    context: {
      totalTokens: ctx.totalTokens,
      tokensBySection: ctx.tokensBySection,
      files: ctx.files.length,
      excluded: ctx.excluded,
      requests: 0,
    },
    calls: [],
    summary: { breakage: '', behavior: '' },
    breaks: [],
    behaviors: [],
    verdict: { level: 'DRY RUN', reasons: ['Dry run: nothing was sent to the model, so there is no verdict.'] },
    snippets: {},
    ...(signals.length ? { signals } : {}),
  };
  if (opts.dryRun) return { report, ctx };

  const want = { breakage: true, behavior: true, patch: false, ...opts.calls };
  const stats = (label: string, r: Awaited<ReturnType<typeof callSavant>>): CallStats => ({
    label,
    model: process.env.BUMPSCAN_MODEL ?? 'subq-savant-1.4',
    effort: opts.effort ?? 'high',
    inputTokens: r.usage.inputTokens,
    cachedTokens: r.usage.cachedTokens,
    outputTokens: r.usage.outputTokens,
    reasoningTokens: r.usage.reasoningTokens,
    latencyMs: r.latencyMs,
    fromRecording: r.fromRecording,
  });
  const base = { system: SYSTEM_PROMPT, prefix: ctx.prefix, cacheKey: ctx.prefixHash, effort: opts.effort ?? ('high' as const) };

  const nReq = (want.breakage ? 1 : 0) + (want.behavior ? 1 : 0);
  if (nReq) log(`sending ~${fmtTokens(ctx.totalTokens)} tokens in ${nReq} request${nReq > 1 ? 's' : ''}${nReq > 1 ? ' (second mostly from cache)' : ''}`);
  let rawBreaks: RawBreakFinding[] = [];
  let rawBehaviors: BehaviorFinding[] = [];
  if (want.breakage) {
    log('call A: what breaks');
    const r = await callSavant<{ summary: string; findings: RawBreakFinding[] }>({
      ...base, label: 'breakage', task: breakageTask(target), schemaName: 'breakage', schema: BREAKAGE_SCHEMA,
    });
    rawBreaks = r.data.findings ?? [];
    report.summary.breakage = r.data.summary ?? '';
    report.calls.push(stats('breakage', r));
    log(`  ${rawBreaks.length} raw findings`);
  }
  if (want.behavior) {
    log('call B: new behavior');
    const r = await callSavant<{ summary: string; findings: BehaviorFinding[] }>({
      ...base, label: 'behavior', task: opts.mode === 'add' ? addBehaviorTask(target) : behaviorTask(target), schemaName: 'behavior', schema: BEHAVIOR_SCHEMA,
    });
    rawBehaviors = r.data.findings ?? [];
    report.summary.behavior = r.data.summary ?? '';
    report.calls.push(stats('behavior', r));
    log(`  ${rawBehaviors.length} raw findings`);
  }

  report.breaks = verifyBreaks(rawBreaks, ctx);
  if (want.breakage) {
    const proposed = rawBreaks.reduce((a, f) => a + (Array.isArray(f.more_sites) ? f.more_sites.length : 0), 0);
    const kept = report.breaks.reduce((a, b) => a + (b.finding.more_sites?.length ?? 0), 0);
    log(`  more_sites: ${proposed} proposed, ${kept} verified`);
  }
  if (want.breakage && opts.expand !== false && process.env.BUMPSCAN_NO_EXPAND !== '1') {
    const x = expandBreaks(report.breaks, ctx);
    log(`  search: ${x.added} more sites from ${x.symbols} symbols in ${x.breaks} breaks (${x.tooGeneric} too generic)`);
  }
  report.behaviors = verifyBehaviors(rawBehaviors, ctx);
  report.snippets = buildSnippets(report.breaks, report.behaviors, ctx);
  report.verdict = computeVerdict(report.breaks, report.behaviors, { flags, mode: opts.mode, signals });

  const patchable = report.breaks.filter((b) => b.status !== 'dropped').map((b) => b.finding);
  if (want.patch && patchable.length) {
    log('call C: patch');
    report.patch = await makePatch({
      target, breaks: patchable, ctx, repoDir: opts.repoDir, newPkgDir: newDir,
      typecheck: !!opts.typecheck, effort: opts.effort, log,
    });
  }
  report.context.requests = report.calls.length + (report.patch ? 1 : 0);
  return { report, ctx };
}
