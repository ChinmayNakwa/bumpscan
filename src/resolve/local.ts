import fs from 'node:fs/promises';
import path from 'node:path';
import type { ResolvedPkg, Tree } from '../types.js';

/**
 * Local mode: the "old" and "new" package are folders on disk (used for the planted
 * demo scenarios in fixtures/). Dependencies declared as `file:` paths are followed.
 */
export async function resolveLocalTree(dir: string): Promise<Tree> {
  const pkgs = new Map<string, ResolvedPkg>();
  const visit = async (d: string): Promise<ResolvedPkg> => {
    const abs = path.resolve(d);
    const manifest = JSON.parse(await fs.readFile(path.join(abs, 'package.json'), 'utf8'));
    const pkg: ResolvedPkg = { eco: 'local', name: manifest.name, version: manifest.version, localDir: abs };
    const key = `${pkg.name}@${pkg.version}`;
    if (pkgs.has(key)) return pkgs.get(key)!;
    pkgs.set(key, pkg);
    for (const spec of Object.values<string>(manifest.dependencies ?? {})) {
      if (spec.startsWith('file:')) await visit(path.resolve(abs, spec.slice(5)));
    }
    return pkg;
  };
  const root = await visit(dir);
  return { root, pkgs, notes: [] };
}
