import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import semver from 'semver';
import type { AddSpec, UpgradeSpec } from '../resolve/spec.js';
import { normalizePypiName } from '../resolve/spec.js';
import {
  NPM_DEP_KEYS,
  lockVersions,
  parseJson,
  parsePyprojectDeps,
  parseRequirementDecls,
  parseRequirements,
  parseTomlPackages,
} from '../resolve/lockfiles.js';

// one implementation, shared with src/resolve/installed.ts
export { parseRequirements, parseTomlPackages };

const execFileP = promisify(execFile);

export const MAX_SPECS = 5;

/** path -> file text (undefined/missing = file does not exist at that ref) */
export type FileMap = Record<string, string | undefined>;

const WATCHED = /(^|\/)(package-lock\.json|package\.json|requirements[^/]*\.txt|pyproject\.toml|uv\.lock|poetry\.lock)$/;
export const isWatched = (p: string) => WATCHED.test(p);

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

function collectUpgrades(base: FileMap, head: FileMap, cap: number): UpgradeSpec[] {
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

/** Pure core: compare file contents at base and head. Upgrades only. */
export function detectFromFiles(base: FileMap, head: FileMap, cap = MAX_SPECS): UpgradeSpec[] {
  return collectUpgrades(base, head, cap);
}

// ---------- newly added root dependencies ----------

/** Not a registry package: git/file/link/workspace/url specs and npm aliases. */
const NON_REGISTRY = /^(git(\+|:)|github:|gitlab:|bitbucket:|file:|link:|workspace:|portal:|patch:|https?:|npm:|\.{0,2}\/|~\/)/;

function npmRootNames(pkg: any, keys: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const k of keys) for (const n of Object.keys(pkg?.[k] ?? {})) out.add(n);
  return out;
}

function detectNpmAdds(dir: string, base: FileMap, head: FileMap): AddSpec[] {
  const j = (f: string) => (dir ? `${dir}/${f}` : f);
  const hPkg = parseJson(head[j('package.json')]);
  if (!hPkg) return [];
  const bPkg = parseJson(base[j('package.json')]);
  const before = npmRootNames(bPkg, [...NPM_DEP_KEYS, 'peerDependencies']); // dev -> prod moves are not adds
  const locked = lockVersions(parseJson(head[j('package-lock.json')]), '');
  const out: AddSpec[] = [];
  for (const name of npmRootNames(hPkg, NPM_DEP_KEYS)) {
    if (before.has(name)) continue;
    const declared = NPM_DEP_KEYS.map((k) => hPkg[k]?.[name]).find((v) => typeof v === 'string') as string;
    if (NON_REGISTRY.test(declared.trim())) continue;
    const d = declared.trim();
    out.push({ eco: 'npm', name, version: locked.get(name) ?? (d && d !== '*' ? d : 'latest') });
  }
  return out;
}

/** Names of the packages the root project depends on directly, per uv.lock (virtual/editable "." package). */
function uvRootDeps(text: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const block of (text ?? '').split(/^\[\[package\]\]\s*$/m).slice(1)) {
    if (!/^source\s*=\s*\{[^}]*(virtual|editable)\s*=\s*"\."/m.test(block)) continue;
    for (const m of block.matchAll(/\{\s*name\s*=\s*"([^"]+)"/g)) out.add(normalizePypiName(m[1]));
  }
  return out;
}

function pypiDeclared(dir: string, files: FileMap): Map<string, string> {
  const out = new Map<string, string>();
  const j = (f: string) => (dir ? `${dir}/${f}` : f);
  for (const [n, v] of parsePyprojectDeps(files[j('pyproject.toml')])) out.set(n, v);
  for (const [p, text] of Object.entries(files)) {
    if (path.posix.dirname(p) !== (dir || '.') || !/(^|\/)requirements[^/]*\.txt$/.test(p)) continue;
    for (const [n, v] of parseRequirementDecls(text)) if (!out.has(n)) out.set(n, v);
  }
  for (const n of uvRootDeps(files[j('uv.lock')])) if (!out.has(n)) out.set(n, '');
  return out;
}

function detectPypiAdds(dir: string, base: FileMap, head: FileMap): AddSpec[] {
  const j = (f: string) => (dir ? `${dir}/${f}` : f);
  const before = pypiDeclared(dir, base);
  const after = pypiDeclared(dir, head);
  const locks = [parseTomlPackages(head[j('uv.lock')]), parseTomlPackages(head[j('poetry.lock')])];
  const out: AddSpec[] = [];
  for (const [name, declared] of after) {
    if (before.has(name)) continue;
    const version = locks.map((l) => l.get(name)).find(Boolean) ?? (declared || 'latest');
    out.push({ eco: 'pypi', name, version });
  }
  return out;
}

function collectAdds(base: FileMap, head: FileMap): AddSpec[] {
  const dirs = new Set<string>();
  for (const p of Object.keys({ ...base, ...head }).filter(isWatched)) {
    const d = path.posix.dirname(p);
    dirs.add(d === '.' ? '' : d);
  }
  const out: AddSpec[] = [];
  const seen = new Set<string>();
  for (const dir of dirs) {
    for (const a of [...detectNpmAdds(dir, base, head), ...detectPypiAdds(dir, base, head)]) {
      const k = `${a.eco}:${a.name}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(a);
    }
  }
  return out;
}

/**
 * Pure core: upgrades (locked/declared version changes) and adds (root dependencies new at head).
 * The cap applies across both lists; adds come first because they carry the higher supply-chain risk.
 */
export function detectChangesFromFiles(
  base: FileMap,
  head: FileMap,
  cap = MAX_SPECS,
): { upgrades: UpgradeSpec[]; adds: AddSpec[] } {
  const adds = collectAdds(base, head).slice(0, cap);
  const addKeys = new Set(adds.map((a) => `${a.eco}:${a.name}`));
  const upgrades = collectUpgrades(base, head, cap)
    .filter((u) => !addKeys.has(`${u.eco}:${u.name}`))
    .slice(0, Math.max(0, cap - adds.length));
  return { upgrades, adds };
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

async function loadChangedFiles(repoDir: string, baseRef: string, headRef: string): Promise<{ base: FileMap; head: FileMap } | undefined> {
  const mergeBase = (await git(repoDir, ['merge-base', baseRef, headRef]))?.trim() || baseRef;
  const names = await git(repoDir, [
    'diff', '--name-only', `${baseRef}...${headRef}`, '--',
    'package-lock.json', 'package.json', 'requirements*.txt', 'pyproject.toml', 'uv.lock', 'poetry.lock',
    '**/package-lock.json', '**/package.json', '**/requirements*.txt', '**/pyproject.toml', '**/uv.lock', '**/poetry.lock',
  ]);
  const changed = (names ?? '').split('\n').map((s) => s.trim()).filter(isWatched);
  if (!changed.length) return undefined;
  // also read siblings in the same directories (e.g. package.json next to a changed lockfile)
  const want = new Set<string>();
  for (const p of changed) {
    const d = path.posix.dirname(p);
    for (const f of ['package.json', 'package-lock.json', 'pyproject.toml', 'uv.lock', 'poetry.lock']) {
      want.add(d === '.' ? f : `${d}/${f}`);
    }
    want.add(p);
    // requirements files next to it (a dependency can move between requirements.txt and pyproject.toml)
    for (const ref of [mergeBase, headRef]) {
      const ls = await git(repoDir, ['ls-tree', '--name-only', ref, ...(d === '.' ? [] : [`${d}/`])]);
      for (const f of (ls ?? '').split('\n')) if (/(^|\/)requirements[^/]*\.txt$/.test(f.trim())) want.add(f.trim());
    }
  }
  const base: FileMap = {};
  const head: FileMap = {};
  await Promise.all(
    [...want].map(async (p) => {
      base[p] = await git(repoDir, ['show', `${mergeBase}:${p}`]);
      head[p] = await git(repoDir, ['show', `${headRef}:${p}`]);
    }),
  );
  return { base, head };
}

export async function detectBumps(repoDir: string, baseRef: string, headRef: string, cap = MAX_SPECS): Promise<UpgradeSpec[]> {
  const f = await loadChangedFiles(repoDir, baseRef, headRef);
  return f ? detectFromFiles(f.base, f.head, cap) : [];
}

/** Upgrades and newly added root dependencies between two refs. Reads git objects only. */
export async function detectChanges(
  repoDir: string,
  baseRef: string,
  headRef: string,
  cap = MAX_SPECS,
): Promise<{ upgrades: UpgradeSpec[]; adds: AddSpec[] }> {
  const f = await loadChangedFiles(repoDir, baseRef, headRef);
  return f ? detectChangesFromFiles(f.base, f.head, cap) : { upgrades: [], adds: [] };
}
