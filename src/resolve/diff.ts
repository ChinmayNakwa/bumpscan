import semver from 'semver';
import type { ResolvedPkg, Tree, TreeDiff } from '../types.js';

const byName = (t: Tree) => {
  const m = new Map<string, ResolvedPkg[]>();
  for (const p of t.pkgs.values()) {
    if (p.name === t.root.name) continue;
    const list = m.get(p.name) ?? [];
    list.push(p);
    m.set(p.name, list);
  }
  return m;
};

const highest = (list: ResolvedPkg[]) =>
  [...list].sort((a, b) => (semver.valid(a.version) && semver.valid(b.version) ? semver.rcompare(a.version, b.version) : b.version.localeCompare(a.version)))[0];

/**
 * Compares two dependency trees by package name (the root package is handled separately).
 * added:   name not present at all in the old tree (the riskiest: brand-new code)
 * changed: name present in both, but the new tree has a version the old one did not
 * removed: name gone from the new tree
 */
export function diffTrees(oldTree: Tree, newTree: Tree): TreeDiff {
  const o = byName(oldTree);
  const n = byName(newTree);
  const diff: TreeDiff = { added: [], removed: [], changed: [] };
  for (const [name, list] of n) {
    const olds = o.get(name);
    if (!olds) {
      diff.added.push(...list);
      continue;
    }
    const oldVersions = new Set(olds.map((p) => p.version));
    const fresh = list.filter((p) => !oldVersions.has(p.version));
    if (fresh.length) diff.changed.push({ name, old: highest(olds), new: highest(fresh) });
  }
  for (const [name, list] of o) if (!n.has(name)) diff.removed.push(highest(list));
  const sort = <T extends { name: string }>(a: T[]) => a.sort((x, y) => x.name.localeCompare(y.name));
  sort(diff.added);
  sort(diff.removed);
  sort(diff.changed);
  return diff;
}
