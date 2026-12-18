import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import semver from 'semver';
import pc from 'picocolors';
import type { Ecosystem } from './types.js';
import { fetchJson, mapLimit, shellArg } from './util/run.js';
import { packument } from './resolve/npm.js';
import { comparePep440, isPypiPrerelease } from './resolve/previous.js';
import { installedWithFallback } from './resolve/installed.js';
import { parseJson, parsePyprojectDeps, parseRequirementDecls } from './resolve/lockfiles.js';
import { EXACT } from './resolve/shortcut.js';

export type Jump = 'major' | 'minor' | 'patch';
export interface OutdatedRow {
  eco: 'npm' | 'pypi';
  name: string;
  current: string;
  latest: string;
  jump: Jump;
  dev: boolean;
  command: string;
}
export interface OutdatedResult {
  total: number;
  rows: OutdatedRow[];
  upToDate: number;
  unknownCurrent: { eco: 'npm' | 'pypi'; name: string }[];
  failed: { eco: 'npm' | 'pypi'; name: string; current?: string }[];
}
export type LatestLookup = (eco: 'npm' | 'pypi', name: string) => Promise<string>;

const PYPI = process.env.BUMPSCAN_PYPI ?? 'https://pypi.org/pypi';
const LOOKUP_TIMEOUT_MS = 20_000;

const withTimeout = <T>(p: Promise<T>, ms: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => (clearTimeout(t), resolve(v)), (e) => (clearTimeout(t), reject(e)));
  });

/** Newest release from the registry: npm `latest` dist-tag; PyPI highest non-yanked, non-pre-release. */
export const registryLatest: LatestLookup = (eco, name) =>
  withTimeout(
    (async () => {
      if (eco === 'npm') {
        const v = (await packument(name))['dist-tags']?.latest;
        if (typeof v !== 'string') throw new Error(`no latest tag for ${name}`);
        return v;
      }
      const doc = await fetchJson(`${PYPI}/${encodeURIComponent(name)}/json`);
      const rel: Record<string, any[]> = doc.releases ?? {};
      const ok = Object.keys(rel)
        .filter((v) => (rel[v] ?? []).length > 0 && !rel[v].every((f) => f.yanked) && !isPypiPrerelease(v) && !Number.isNaN(comparePep440(v, v)))
        .sort((a, b) => comparePep440(b, a));
      const best = ok[0] ?? doc.info?.version;
      if (!best) throw new Error(`no release of ${name}`);
      return best;
    })(),
    LOOKUP_TIMEOUT_MS,
  );

const exists = (p: string) => fs.stat(p).then(() => true, () => false);

async function detectEcos(dir: string): Promise<('npm' | 'pypi')[]> {
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  const out: ('npm' | 'pypi')[] = [];
  if (entries.includes('package.json')) out.push('npm');
  if (entries.includes('pyproject.toml') || entries.some((f) => /^requirements[^/]*\.txt$/.test(f))) out.push('pypi');
  return out;
}

interface Direct {
  name: string;
  dev: boolean;
}

async function directDeps(eco: 'npm' | 'pypi', dir: string): Promise<Direct[]> {
  const read = (f: string) => fs.readFile(path.join(dir, f), 'utf8').catch(() => undefined);
  if (eco === 'npm') {
    const pkg = parseJson(await read('package.json'));
    const out = new Map<string, Direct>();
    for (const k of ['devDependencies', 'dependencies'] as const) {
      for (const name of Object.keys(pkg?.[k] ?? {})) out.set(name, { name, dev: k === 'devDependencies' });
    }
    return [...out.values()];
  }
  const names = new Set<string>(parsePyprojectDeps(await read('pyproject.toml')).keys());
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  for (const f of entries.filter((f) => /^requirements[^/]*\.txt$/.test(f))) {
    for (const n of parseRequirementDecls(await read(f)).keys()) names.add(n);
  }
  return [...names].map((name) => ({ name, dev: false }));
}

function classify(eco: 'npm' | 'pypi', current: string, latest: string): Jump | undefined {
  if (eco === 'npm') {
    if (!semver.valid(current) || !semver.valid(latest) || !semver.gt(latest, current)) return undefined;
    const d = semver.diff(current, latest);
    return d === 'major' || d === 'premajor' ? 'major' : d === 'minor' || d === 'preminor' ? 'minor' : 'patch';
  }
  if (Number.isNaN(comparePep440(latest, current)) || comparePep440(latest, current) <= 0) return undefined;
  const nums = (v: string) => v.replace(/^\d+!/, '').split('.').map((x) => parseInt(x, 10) || 0);
  const [a, b] = [nums(current), nums(latest)];
  if ((b[0] ?? 0) !== (a[0] ?? 0)) return 'major';
  if ((b[1] ?? 0) !== (a[1] ?? 0)) return 'minor';
  return 'patch';
}

const valid = (eco: 'npm' | 'pypi', v: string) => (eco === 'npm' ? !!semver.valid(v) : EXACT.test(v));
const ORDER: Record<Jump, number> = { major: 0, minor: 1, patch: 2 };

export function scanCommand(eco: 'npm' | 'pypi', name: string, current: string, latest: string, repo: string): string {
  const spec = `${eco === 'pypi' ? 'pypi:' : ''}${name}@${current}..${latest}`;
  return `bumpscan scan ${shellArg(spec)}${repo && repo !== '.' ? ` --repo ${shellArg(repo)}` : ''}`;
}

/** Collects direct dependencies with a newer release. `lookup` is injectable so tests stay offline. */
export async function collectOutdated(
  dir: string,
  opts: { eco?: 'npm' | 'pypi'; repoArg?: string; lookup?: LatestLookup } = {},
): Promise<OutdatedResult> {
  const lookup = opts.lookup ?? registryLatest;
  const ecos = opts.eco ? [opts.eco] : await detectEcos(dir);
  if (!ecos.length) throw new Error(`no package.json, requirements*.txt or pyproject.toml in ${dir}`);
  const result: OutdatedResult = { total: 0, rows: [], upToDate: 0, unknownCurrent: [], failed: [] };
  for (const eco of ecos) {
    if (eco === 'npm' && !(await exists(path.join(dir, 'package.json')))) throw new Error(`no package.json in ${dir}`);
    const deps = await directDeps(eco, dir);
    const items = await mapLimit(deps, 8, async (d) => {
      const inst = await installedWithFallback(eco as Ecosystem, d.name, dir);
      const current = inst && valid(eco, inst.version) ? inst.version : undefined;
      let latest: string | undefined;
      try {
        latest = await lookup(eco, d.name);
      } catch {
        latest = undefined;
      }
      return { d, current, latest };
    });
    result.total += items.length;
    for (const { d, current, latest } of items) {
      if (!current) {
        result.unknownCurrent.push({ eco, name: d.name });
        continue;
      }
      if (!latest) {
        result.failed.push({ eco, name: d.name, current });
        continue;
      }
      const jump = classify(eco, current, latest);
      if (!jump) {
        result.upToDate++;
        continue;
      }
      result.rows.push({ eco, name: d.name, current, latest, jump, dev: d.dev, command: scanCommand(eco, d.name, current, latest, opts.repoArg ?? '.') });
    }
  }
  result.rows.sort((a, b) => ORDER[a.jump] - ORDER[b.jump] || a.name.localeCompare(b.name) || a.eco.localeCompare(b.eco));
  return result;
}

export function formatOutdated(r: OutdatedResult, grouped: boolean): string {
  const lines: string[] = [];
  const n = r.rows.length;
  lines.push(`[bumpscan] ${r.total} direct ${r.total === 1 ? 'dependency' : 'dependencies'}, ${n} ${n === 1 ? 'has a newer release' : 'have newer releases'}`);
  const rows = [...r.rows, ...r.failed.map((f) => ({ ...f, latest: '?', jump: undefined, dev: false, command: '' }))];
  if (rows.length) {
    const label = (x: { eco: string; name: string; dev?: boolean }) => `${grouped ? `${x.eco}:` : ''}${x.name}${x.dev ? ' (dev)' : ''}`;
    const w = (f: (x: (typeof rows)[number]) => string, head: string) => Math.max(head.length, ...rows.map((x) => f(x).length));
    const wn = w(label, 'package');
    const wc = w((x) => x.current ?? '', 'current');
    const wl = w((x) => x.latest, 'latest');
    lines.push('');
    lines.push(pc.dim(`${'package'.padEnd(wn)}  ${'current'.padEnd(wc)}  ${'latest'.padEnd(wl)}  ${'jump'.padEnd(5)}  command`));
    for (const x of rows) {
      const jump = x.jump ?? '?';
      const paint = jump === 'major' ? pc.red : jump === 'minor' ? pc.yellow : (s: string) => s;
      lines.push(`${label(x).padEnd(wn)}  ${(x.current ?? '').padEnd(wc)}  ${x.latest.padEnd(wl)}  ${paint(jump.padEnd(5))}  ${x.command}`.trimEnd());
    }
  }
  if (r.unknownCurrent.length) {
    lines.push('');
    lines.push(`current version unknown: ${r.unknownCurrent.map((u) => (grouped ? `${u.eco}:` : '') + u.name).join(', ')} (${r.unknownCurrent.length === 1 ? 'install it' : 'install them'} or pin with ==)`);
  }
  if (r.upToDate) lines.push(`up to date: ${r.upToDate}`);
  return lines.join('\n');
}

export async function cmdOutdated(args: string[]): Promise<number> {
  const { values } = parseArgs({
    args,
    options: { repo: { type: 'string', default: '.' }, eco: { type: 'string' }, json: { type: 'boolean', default: false } },
    allowPositionals: false,
  });
  if (values.eco && values.eco !== 'npm' && values.eco !== 'pypi') throw new Error('--eco must be npm or pypi');
  const dir = path.resolve(values.repo as string);
  const r = await collectOutdated(dir, { eco: values.eco as 'npm' | 'pypi' | undefined, repoArg: values.repo as string });
  if (values.json) {
    console.log(JSON.stringify(r.rows, null, 2));
    return 0;
  }
  const ecos = new Set([...r.rows, ...r.unknownCurrent, ...r.failed].map((x) => x.eco));
  console.log(formatOutdated(r, ecos.size > 1));
  return 0;
}
