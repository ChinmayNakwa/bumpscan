import fs from 'node:fs/promises';
import path from 'node:path';
import type { Ecosystem } from '../types.js';
import { normalizePypiName } from './spec.js';
import { EXACT } from './shortcut.js';
import {
  NPM_DEP_KEYS,
  lockVersions,
  parseJson,
  parsePyprojectDeps,
  parseRequirementDecls,
  parseRequirements,
  parseTomlPackages,
  pnpmLockVersion,
  yarnLockVersion,
} from './lockfiles.js';

const read = (p: string) => fs.readFile(p, 'utf8').catch(() => undefined);

/**
 * The version of `name` that repoDir currently uses, read from files only (never runs code):
 * npm: package-lock.json (packages["node_modules/<name>"].version), else pnpm-lock.yaml / yarn.lock if easy,
 * else the package.json range (returned as-is, e.g. "^4.18.0", resolved later like any range).
 * pypi: uv.lock, poetry.lock, requirements*.txt (== pins), pyproject.toml.
 * undefined when the repo does not depend on it.
 */
export async function installedVersion(eco: Ecosystem, name: string, repoDir: string): Promise<string | undefined> {
  if (eco === 'npm') return installedNpm(name, repoDir);
  if (eco === 'pypi') return installedPypi(name, repoDir);
  return undefined;
}

async function installedNpm(name: string, dir: string): Promise<string | undefined> {
  const pkg = parseJson(await read(path.join(dir, 'package.json')));
  const declared = NPM_DEP_KEYS.map((k) => pkg?.[k]?.[name]).find((v) => typeof v === 'string') as string | undefined;
  const lock = parseJson(await read(path.join(dir, 'package-lock.json')));
  const locked = lockVersions(lock, '').get(name);
  if (locked && (declared || !pkg)) return locked;
  if (declared) {
    const v = pnpmLockVersion(await read(path.join(dir, 'pnpm-lock.yaml')), name) ?? yarnLockVersion(await read(path.join(dir, 'yarn.lock')), name);
    return v ?? declared;
  }
  return undefined; // a lockfile entry alone is a transitive dependency, not a dependency of the repo
}

async function installedPypi(name: string, dir: string): Promise<string | undefined> {
  const n = normalizePypiName(name);
  const pyproject = parsePyprojectDeps(await read(path.join(dir, 'pyproject.toml')));
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  const reqFiles = entries.filter((f) => /^requirements[^/]*\.txt$/.test(f)).sort();
  const reqs = await Promise.all(reqFiles.map(async (f) => parseRequirementDecls(await read(path.join(dir, f)))));
  const direct = pyproject.has(n) || reqs.some((m) => m.has(n));

  for (const lock of ['uv.lock', 'poetry.lock']) {
    const v = parseTomlPackages(await read(path.join(dir, lock))).get(n);
    if (v && (direct || (pyproject.size === 0 && !reqs.length))) return v;
  }
  for (const f of reqFiles) {
    const v = parseRequirements(await read(path.join(dir, f))).get(n);
    if (v) return v;
  }
  // declared but unconstrained (e.g. "requests" with no specifier): 'latest'
  if (pyproject.has(n)) return pyproject.get(n) || 'latest';
  for (const m of reqs) if (m.has(n)) return m.get(n) || 'latest';
  return undefined;
}

/* ---------- installed-package fallback (reads files only, never runs python/pip/node) ---------- */

export interface InstalledFound {
  version: string;
  /** where it was read from, for the log line, e.g. ".venv" or "node_modules" */
  source: string;
}

/** The version physically installed in a virtualenv / node_modules near repoDir, or undefined. */
export async function installedOnDisk(eco: Ecosystem, name: string, repoDir: string): Promise<InstalledFound | undefined> {
  if (eco === 'npm') return diskNpm(name, repoDir);
  if (eco === 'pypi') return diskPypi(name, repoDir);
  return undefined;
}

async function diskNpm(name: string, dir: string): Promise<InstalledFound | undefined> {
  const pkg = parseJson(await read(path.join(path.resolve(dir), 'node_modules', ...name.split('/'), 'package.json')));
  return typeof pkg?.version === 'string' ? { version: pkg.version, source: 'node_modules' } : undefined;
}

const isDir = (p: string) => fs.stat(p).then((s) => s.isDirectory(), () => false);
const exists = (p: string) => fs.stat(p).then(() => true, () => false);
const collapse = (s: string) => s.toLowerCase().replace(/[-_.]+/g, '_');

/** repoDir and its ancestors up to (and including) the first one containing .git. */
async function dirsUpToGitRoot(start: string): Promise<string[]> {
  const out: string[] = [];
  let d = path.resolve(start);
  for (;;) {
    out.push(d);
    if (await exists(path.join(d, '.git'))) break;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return out;
}

async function sitePackagesOf(venv: string): Promise<string[]> {
  const sp: string[] = [];
  const win = path.join(venv, 'Lib', 'site-packages');
  if (await isDir(win)) sp.push(win);
  const libs = await fs.readdir(path.join(venv, 'lib')).catch(() => [] as string[]);
  for (const l of libs.sort()) {
    const p = path.join(venv, 'lib', l, 'site-packages');
    if (/^python3/.test(l) && (await isDir(p))) sp.push(p);
  }
  return sp;
}

async function diskPypi(name: string, dir: string): Promise<InstalledFound | undefined> {
  const want = collapse(name);
  const venvs: { dir: string; label: string }[] = [];
  for (const d of await dirsUpToGitRoot(dir)) {
    for (const v of ['.venv', 'venv', 'env']) {
      const p = path.join(d, v);
      if (await exists(path.join(p, 'pyvenv.cfg'))) venvs.push({ dir: p, label: v });
    }
  }
  if (process.env.VIRTUAL_ENV) venvs.push({ dir: process.env.VIRTUAL_ENV, label: '$VIRTUAL_ENV' });
  for (const v of venvs) {
    for (const sp of await sitePackagesOf(v.dir)) {
      for (const e of await fs.readdir(sp).catch(() => [] as string[])) {
        const m = /^(.+)-([^-]+)\.dist-info$/.exec(e);
        if (!m || collapse(m[1]) !== want) continue;
        const meta = await read(path.join(sp, e, 'METADATA'));
        const ver = meta && /^Version:\s*(\S+)/m.exec(meta)?.[1];
        return { version: ver || m[2], source: v.label };
      }
    }
  }
  return undefined;
}

/** Lock/pin first; when that is missing or not a plain version, the version installed on disk. `source` is set only for the disk case. */
export async function installedWithFallback(eco: Ecosystem, name: string, repoDir: string): Promise<{ version: string; source?: string } | undefined> {
  const v = await installedVersion(eco, name, repoDir);
  if (v && EXACT.test(v)) return { version: v };
  const disk = await installedOnDisk(eco, name, repoDir);
  if (disk) return disk;
  return v ? { version: v } : undefined;
}
