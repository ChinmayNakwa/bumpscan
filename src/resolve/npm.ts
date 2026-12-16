import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import semver from 'semver';
import type { PkgFlags, ResolvedPkg, Tree } from '../types.js';
import { fetchJson, run } from '../util/run.js';

const REGISTRY = process.env.BUMPSCAN_NPM_REGISTRY ?? 'https://registry.npmjs.org';

const encodeName = (name: string) => name.replace('/', '%2f');

const packumentCache = new Map<string, Promise<any>>();
export function packument(name: string): Promise<any> {
  let p = packumentCache.get(name);
  if (!p) {
    p = fetchJson(`${REGISTRY}/${encodeName(name)}`);
    packumentCache.set(name, p);
  }
  return p;
}

/** "4" or "^4.18" or "4.21.2" -> highest published version that matches. */
export async function resolveNpmVersion(name: string, range: string): Promise<string> {
  if (semver.valid(range)) return range;
  const doc = await packument(name);
  if (doc['dist-tags']?.[range]) return doc['dist-tags'][range];
  const versions = Object.keys(doc.versions ?? {});
  const best = semver.maxSatisfying(versions, range);
  if (!best) throw new Error(`No published version of ${name} matches "${range}"`);
  return best;
}

/**
 * Resolves the full dependency tree of name@version without running any package code:
 * `npm install --package-lock-only --ignore-scripts` in an empty temp project, then read the lockfile.
 */
export async function resolveNpmTree(name: string, version: string): Promise<Tree> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bumpscan-npm-'));
  try {
    await fs.writeFile(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'bumpscan-probe', version: '0.0.0', private: true, dependencies: { [name]: version } }),
    );
    const args = ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund', '--loglevel=error'];
    const notes: string[] = [];
    const first = await run('npm', args, { cwd: dir, timeoutMs: 5 * 60_000 });
    if (first.code !== 0) {
      const retry = await run('npm', [...args, '--legacy-peer-deps'], { cwd: dir, timeoutMs: 5 * 60_000 });
      if (retry.code !== 0) {
        const head = (t: string) => t.split('\n').slice(0, 20).join('\n');
        throw new Error(
          `npm install ${name}@${version} failed (${first.code}); retry with --legacy-peer-deps failed (${retry.code}):\n${head(first.stderr || first.stdout)}\n--- retry:\n${head(retry.stderr || retry.stdout)}`,
        );
      }
      notes.push(`resolved ${name}@${version} with --legacy-peer-deps (peer-dependency conflict in the default resolution)`);
    }
    const lock = JSON.parse(await fs.readFile(path.join(dir, 'package-lock.json'), 'utf8'));
    const tree = treeFromLock(lock, name);
    tree.notes.push(...notes);
    return tree;
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

export function treeFromLock(lock: any, rootName: string): Tree {
  const pkgs = new Map<string, ResolvedPkg>();
  let root: ResolvedPkg | undefined;
  for (const [key, v] of Object.entries<any>(lock.packages ?? {})) {
    if (key === '' || v.link) continue;
    const name: string = v.name ?? key.split('node_modules/').pop()!;
    const pkg: ResolvedPkg = {
      eco: 'npm',
      name,
      version: v.version,
      url: v.resolved,
      integrity: v.integrity,
      optional: Boolean(v.optional),
    };
    pkgs.set(`${name}@${v.version}`, pkg);
    if (key === `node_modules/${rootName}`) root = pkg;
  }
  if (!root) throw new Error(`Lockfile did not contain ${rootName}`);
  return { root, pkgs, notes: [] };
}

/** Registry-level signals: new publisher, missing provenance, very young release, install scripts, gyp. */
export async function npmFlags(name: string, version: string, prevVersion?: string): Promise<PkgFlags> {
  const flags: string[] = [];
  try {
    const doc = await packument(name);
    const v = doc.versions?.[version];
    if (v) {
      const scripts = v.scripts ?? {};
      for (const hook of ['preinstall', 'install', 'postinstall']) {
        if (scripts[hook]) flags.push(`${hook}-script`);
      }
      if (v.gypfile) flags.push('native-build');
      const published = doc.time?.[version];
      if (published && Date.now() - Date.parse(published) < 7 * 86_400_000) flags.push('published<7d');
      const prev = prevVersion ? doc.versions?.[prevVersion] : undefined;
      if (prev) {
        if (prev._npmUser?.name && v._npmUser?.name && prev._npmUser.name !== v._npmUser.name) {
          flags.push(`new-publisher:${v._npmUser.name}`);
        }
        if (prev.dist?.attestations && !v.dist?.attestations) flags.push('provenance-dropped');
      } else if (!prevVersion) {
        const created = doc.time?.created;
        if (created && Date.now() - Date.parse(created) < 30 * 86_400_000) flags.push('new-package<30d');
      }
    }
  } catch (e) {
    flags.push('registry-metadata-unavailable');
  }
  return { name, version, flags };
}
