import fs from 'node:fs/promises';
import path from 'node:path';
import type { SignalContext } from './index.js';
import type { Signal } from './types.js';

type Pj = Record<string, any>;

async function readPj(dir?: string): Promise<Pj | undefined> {
  if (!dir) return undefined;
  try {
    const v = JSON.parse(await fs.readFile(path.join(dir, 'package.json'), 'utf8'));
    return v && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}

const norm = (s: unknown) => (typeof s === 'string' ? s.replace(/^\.\//, '').replace(/\.js$/, '') : s);

/** Subpath keys of an exports field: a string or a conditions-only object is the "." entry. */
function subpaths(exp: unknown): string[] {
  if (exp == null) return [];
  if (typeof exp === 'object' && !Array.isArray(exp)) {
    const keys = Object.keys(exp as object);
    if (keys.some((k) => k.startsWith('.'))) return keys.filter((k) => k.startsWith('.'));
  }
  return ['.'];
}

/** True when `key` is exported by the subpath list (exact, or via a "./x/*" pattern). */
function covers(keys: string[], key: string): boolean {
  if (keys.includes(key)) return true;
  return keys.some((k) => {
    const star = k.indexOf('*');
    if (star < 0) return false;
    const pre = k.slice(0, star);
    const post = k.slice(star + 1);
    return key.startsWith(pre) && key.endsWith(post) && key.length >= k.length - 1;
  });
}

/** Does any condition key with this name appear anywhere inside the exports value? */
function hasCondition(exp: unknown, cond: string): boolean {
  if (exp == null || typeof exp !== 'object') return false;
  return Object.entries(exp as object).some(([k, v]) => k === cond || hasCondition(v, cond));
}

/** Compares two package.json objects. Pure. Returns the changes as { id, title } pairs. */
export function diffManifests(oldPj: Pj, newPj: Pj): { id: string; title: string }[] {
  const out: { id: string; title: string }[] = [];
  const oldExp = oldPj.exports;
  const newExp = newPj.exports;
  const oldEsm = oldPj.type === 'module';
  const newEsm = newPj.type === 'module';

  if (!oldEsm && newEsm) out.push({ id: 'type-module', title: "package.json 'type' is now 'module': .js files are ESM, so require() of this package can fail" });

  if (oldPj.main && !newPj.main) out.push({ id: 'main-removed', title: `'main' removed (was '${oldPj.main}'): tools that read 'main' find no entry point` });
  else if (oldPj.main && newPj.main && norm(oldPj.main) !== norm(newPj.main))
    out.push({ id: 'main-changed', title: `'main' changed from '${oldPj.main}' to '${newPj.main}'` });

  if (oldExp == null && newExp != null)
    out.push({ id: 'exports-added', title: `Now has an 'exports' map (${subpaths(newExp).join(', ')}): deep imports like 'pkg/lib/x' are closed off unless listed` });

  if (oldExp != null && newExp != null) {
    const newKeys = subpaths(newExp);
    const removed = subpaths(oldExp).filter((k) => !covers(newKeys, k));
    if (removed.length)
      out.push({ id: 'exports-subpath-removed', title: `exports no longer has ${removed.slice(0, 4).map((k) => `'${k}'`).join(', ')}${removed.length > 4 ? ` and ${removed.length - 4} more` : ''}: those imports will fail` });
  }

  // require() support: with an exports map, an explicit 'require' condition; without one, anything that is not type=module
  const oldRequire = oldExp != null ? hasCondition(oldExp, 'require') || (!hasCondition(oldExp, 'import') && !oldEsm) : !oldEsm;
  const newEsmOnly = newExp != null && !hasCondition(newExp, 'require') && (newEsm || hasCondition(newExp, 'import'));
  if (oldRequire && newEsmOnly) out.push({ id: 'esm-only', title: "Now ESM-only: exports has no 'require' condition (require() will fail)" });

  const hasTypes = (p: Pj) => Boolean(p.types || p.typings || hasCondition(p.exports, 'types'));
  if (hasTypes(oldPj) && !hasTypes(newPj)) out.push({ id: 'types-removed', title: "'types'/'typings' removed: no TypeScript declarations are advertised any more" });
  return out;
}

/** Per entry-point change: review for the target (your code imports it), info for transitive deps. Compares the old and new package.json of the target and of changed deps. */
export async function exportsSignals(ctx: SignalContext): Promise<Signal[]> {
  const pairs = [
    { name: ctx.target.name, version: ctx.target.to, oldDir: ctx.oldDir, newDir: ctx.newDir, isTarget: true },
    ...ctx.changed.map((c) => ({ name: c.name, version: c.newVersion, oldDir: c.oldDir, newDir: c.newDir, isTarget: false })),
  ];
  const out: Signal[] = [];
  for (const p of pairs) {
    if (!p.oldDir || !p.newDir) continue;
    const [o, n] = await Promise.all([readPj(p.oldDir), readPj(p.newDir)]);
    if (!o || !n) continue;
    for (const c of diffManifests(o, n))
      out.push({ kind: 'exports-changed', level: p.isTarget ? 'review' : 'info', package: p.name, version: p.version, title: c.title, id: c.id });
  }
  return out;
}
