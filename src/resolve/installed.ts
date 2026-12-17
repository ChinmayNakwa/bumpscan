import fs from 'node:fs/promises';
import path from 'node:path';
import type { Ecosystem } from '../types.js';
import { normalizePypiName } from './spec.js';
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
