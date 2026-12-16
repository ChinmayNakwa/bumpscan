import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import semver from 'semver';
import type { UpgradeSpec } from '../resolve/spec.js';
import { normalizePypiName } from '../resolve/spec.js';

const execFileP = promisify(execFile);

export const MAX_SPECS = 5;

/** path -> file text (undefined/missing = file does not exist at that ref) */
export type FileMap = Record<string, string | undefined>;

const WATCHED = /(^|\/)(package-lock\.json|package\.json|requirements[^/]*\.txt|pyproject\.toml|uv\.lock|poetry\.lock)$/;
export const isWatched = (p: string) => WATCHED.test(p);

function parseJson(text: string | undefined): any {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------- npm ----------

function rootDeps(pkgs: (any | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const p of pkgs) {
    if (!p) continue;
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const n of Object.keys(p[k] ?? {})) out.add(n);
    }
  }
  return out;
}

function lockVersions(lock: any, prefix: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!lock) return out;
  if (lock.packages && typeof lock.packages === 'object') {
    const top = `${prefix}node_modules/`;
    for (const [k, v] of Object.entries<any>(lock.packages)) {
      if (!k.startsWith(top)) continue;
      const name = k.slice(top.length);
      if (name.includes('node_modules/') || !v?.version) continue;
      out.set(name, v.version);
    }
  } else if (lock.dependencies && prefix === '') {
    for (const [name, v] of Object.entries<any>(lock.dependencies)) if (v?.version) out.set(name, v.version);
  }
  return out;
}

function detectNpm(dir: string, base: FileMap, head: FileMap): UpgradeSpec[] {
  const j = (f: string) => (dir ? `${dir}/${f}` : f);
  const bPkg = parseJson(base[j('package.json')]);
  const hPkg = parseJson(head[j('package.json')]);
  const bLock = parseJson(base[j('package-lock.json')]);
  const hLock = parseJson(head[j('package-lock.json')]);
  const deps = rootDeps([bPkg, hPkg]);
  const specs: UpgradeSpec[] = [];

  if (bLock && hLock) {
    const b = lockVersions(bLock, '');
    const h = lockVersions(hLock, '');
    for (const name of deps) {
      const from = b.get(name);
      const to = h.get(name);
      if (from && to && from !== to) specs.push({ eco: 'npm', name, from, to });
    }
    return specs;
  }

  // No usable lockfile pair: compare declared ranges.
  if (!bPkg || !hPkg) return specs;
  for (const name of deps) {
    for (const k of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      const from = bPkg[k]?.[name];
      const to = hPkg[k]?.[name];
      if (typeof from === 'string' && typeof to === 'string' && from !== to) {
        specs.push({ eco: 'npm', name, from, to });
        break;
      }
    }
  }
  return specs;
}

// ---------- PyPI ----------

/** `name==1.2.3` pins; ignores comments, options, extras and markers. */
export function parseRequirements(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  for (const raw of (text ?? '').split(/\r?\n/)) {
    const line = raw.replace(/(^|\s)#.*$/, '').trim();
    if (!line || line.startsWith('-')) continue;
    const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*===?\s*([A-Za-z0-9._!+*-]+)/.exec(line);
    if (m) out.set(normalizePypiName(m[1]), m[2]);
  }
  return out;
}

/** `[[package]]` blocks with name/version, as in uv.lock and poetry.lock. */
export function parseTomlPackages(text: string | undefined): Map<string, string> {
  const out = new Map<string, string>();
  if (!text) return out;
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const head = block.split(/^\[/m)[0];
    const name = /^name\s*=\s*["']([^"']+)["']/m.exec(head)?.[1];
    const version = /^version\s*=\s*["']([^"']+)["']/m.exec(head)?.[1];
    if (name && version) out.set(normalizePypiName(name), version);
  }
  return out;
}

function mentioned(pyproject: string, name: string): boolean {
  const norm = normalizePypiName(pyproject);
  return new RegExp(`(^|[^a-z0-9])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(norm);
}

function diffMaps(b: Map<string, string>, h: Map<string, string>, only?: (n: string) => boolean): UpgradeSpec[] {
  const out: UpgradeSpec[] = [];
  for (const [name, to] of h) {
    const from = b.get(name);
    if (from && from !== to && (!only || only(name))) out.push({ eco: 'pypi', name, from, to });
  }
  return out;
}

function detectPypiLock(dir: string, file: 'uv.lock' | 'poetry.lock', base: FileMap, head: FileMap): UpgradeSpec[] {
  const j = (f: string) => (dir ? `${dir}/${f}` : f);
  const b = parseTomlPackages(base[j(file)]);
  const h = parseTomlPackages(head[j(file)]);
  const pyproject = head[j('pyproject.toml')];
  // Only direct dependencies when pyproject.toml tells us which those are.
  return diffMaps(b, h, pyproject ? (n) => mentioned(pyproject, n) : undefined);
}

// ---------- ranking ----------

function jumpScore(s: UpgradeSpec): number {
  const a = semver.coerce(s.from);
  const b = semver.coerce(s.to);
  if (!a || !b) return 0.5; // unknown: rank after real jumps of >= 1 patch
  return (b.major - a.major) * 1_000_000 + (b.minor - a.minor) * 1_000 + (b.patch - a.patch);
}

export function rankAndCap(specs: UpgradeSpec[], cap = MAX_SPECS): UpgradeSpec[] {
  const seen = new Set<string>();
  const unique = specs.filter((s) => {
    const k = `${s.eco}:${s.name}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return unique
    .map((s, i) => ({ s, i, score: Math.abs(jumpScore(s)) }))
    .sort((x, y) => y.score - x.score || x.i - y.i)
    .slice(0, cap)
    .map((x) => x.s);
}

/** Pure core: compare file contents at base and head. */
export function detectFromFiles(base: FileMap, head: FileMap, cap = MAX_SPECS): UpgradeSpec[] {
  const paths = new Set([...Object.keys(base), ...Object.keys(head)].filter(isWatched));
  const dirs = new Set<string>();
  for (const p of paths) {
    const d = path.posix.dirname(p);
    dirs.add(d === '.' ? '' : d);
  }
  const specs: UpgradeSpec[] = [];
  for (const dir of dirs) {
    specs.push(...detectNpm(dir, base, head));
    for (const lock of ['uv.lock', 'poetry.lock'] as const) specs.push(...detectPypiLock(dir, lock, base, head));
  }
  for (const p of paths) {
    if (/(^|\/)requirements[^/]*\.txt$/.test(p)) {
      specs.push(...diffMaps(parseRequirements(base[p]), parseRequirements(head[p])));
    }
  }
  return rankAndCap(specs, cap);
}

// ---------- git wrapper (never runs package code) ----------

async function git(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileP('git', args, { cwd, maxBuffer: 256 * 1024 * 1024 });
    return stdout;
  } catch {
    return undefined;
  }
}

export async function detectBumps(repoDir: string, baseRef: string, headRef: string, cap = MAX_SPECS): Promise<UpgradeSpec[]> {
  const mergeBase = (await git(repoDir, ['merge-base', baseRef, headRef]))?.trim() || baseRef;
  const names = await git(repoDir, [
    'diff', '--name-only', `${baseRef}...${headRef}`, '--',
    'package-lock.json', 'package.json', 'requirements*.txt', 'pyproject.toml', 'uv.lock', 'poetry.lock',
    '**/package-lock.json', '**/package.json', '**/requirements*.txt', '**/pyproject.toml', '**/uv.lock', '**/poetry.lock',
  ]);
  const changed = (names ?? '').split('\n').map((s) => s.trim()).filter(isWatched);
  if (!changed.length) return [];
  // also read siblings in the same directories (e.g. package.json next to a changed lockfile)
  const want = new Set<string>();
  for (const p of changed) {
    const d = path.posix.dirname(p);
    for (const f of ['package.json', 'package-lock.json', 'pyproject.toml', 'uv.lock', 'poetry.lock']) {
      want.add(d === '.' ? f : `${d}/${f}`);
    }
    want.add(p);
  }
  const base: FileMap = {};
  const head: FileMap = {};
  await Promise.all(
    [...want].map(async (p) => {
      base[p] = await git(repoDir, ['show', `${mergeBase}:${p}`]);
      head[p] = await git(repoDir, ['show', `${headRef}:${p}`]);
    }),
  );
  return detectFromFiles(base, head, cap);
}
