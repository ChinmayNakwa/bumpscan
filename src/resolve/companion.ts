import fs from 'node:fs/promises';
import path from 'node:path';
import semver from 'semver';
import { installedVersion } from '../eval/lockfile.js';
import { packument, resolveNpmVersion } from './npm.js';

export interface CompanionTypes {
  /** e.g. "@types/express" */
  name: string;
  from: string;
  to: string;
}

/** express -> @types/express, @a/b -> @types/a__b. Null for packages that are themselves @types. */
export function typesPackageName(name: string): string | null {
  if (name.startsWith('@types/')) return null;
  if (name.startsWith('@')) {
    const [scope, rest] = name.slice(1).split('/');
    return rest ? `@types/${scope}__${rest}` : null;
  }
  return `@types/${name}`;
}

/**
 * Newest @types version whose major equals `major`. Stable releases win over prereleases;
 * a prerelease is used only when the major has no stable release. Null when nothing matches.
 */
export function pickTypesVersion(versions: string[], major: number): string | null {
  const ofMajor = versions.filter((v) => semver.valid(v) && semver.major(v) === major);
  const stable = ofMajor.filter((v) => !semver.prerelease(v));
  const pool = stable.length ? stable : ofMajor;
  return pool.sort(semver.rcompare)[0] ?? null;
}

/** Declared range of `pkg` in the repo's package.json (dependencies or devDependencies). */
export async function declaredRange(repoDir: string, pkg: string): Promise<string | null> {
  try {
    const pj = JSON.parse(await fs.readFile(path.join(repoDir, 'package.json'), 'utf8'));
    return pj.dependencies?.[pkg] ?? pj.devDependencies?.[pkg] ?? null;
  } catch {
    return null;
  }
}

export type CompanionResult = { companion: CompanionTypes } | { note: string } | null;

/**
 * Decides whether an upgrade of npm package `name` (newVersion) brings a companion @types upgrade.
 * Returns null when the repo does not declare @types/<name> at all (nothing to report).
 */
export async function resolveCompanion(opts: {
  repoDir: string;
  name: string;
  newVersion: string;
  typesTo?: string;
}): Promise<CompanionResult> {
  const types = typesPackageName(opts.name);
  if (!types) return null;
  const range = await declaredRange(opts.repoDir, types);
  if (!range) return null;

  let to: string | null = null;
  if (opts.typesTo) {
    to = await resolveNpmVersion(types, opts.typesTo);
  } else {
    const major = semver.major(opts.newVersion);
    const doc = await packument(types).catch(() => null);
    if (doc) to = pickTypesVersion(Object.keys(doc.versions ?? {}), major);
    if (!to) return { note: `no ${types} version with major ${major} was found; companion types skipped` };
  }

  let from = await installedVersion(opts.repoDir, opts.repoDir, types).catch(() => null);
  if (!from) {
    try {
      from = await resolveNpmVersion(types, range);
    } catch {
      return { note: `could not resolve ${types}@${range}; companion types skipped` };
    }
  }
  if (from === to) return { note: `${types} is already at ${to}; no companion upgrade` };
  return { companion: { name: types, from, to } };
}
