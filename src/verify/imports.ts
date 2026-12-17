import type { PackedFile } from '../types.js';

/**
 * In-repo import graph (regex level). A repo file "reaches the package" when it imports it directly
 * (importsTarget) or imports, within `maxHops`, another repo module that does. This follows shims
 * such as `from pyairtable._compat import pydantic` or a TS barrel/wrapper file.
 */

const JS_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'];
const PY_EXT = ['.py', '.pyi'];

const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const extOf = (p: string) => {
  const m = /\.[A-Za-z]+$/.exec(p);
  return m ? m[0].toLowerCase() : '';
};

export function joinNorm(base: string, rel: string): string | null {
  const parts = base ? base.split('/') : [];
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join('/');
}

export function jsSpecs(text: string): string[] {
  const out: string[] = [];
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)(['"`])(\.{1,2}(?:\/[^'"`\n]*)?)\1/g;
  for (let m; (m = re.exec(text)); ) out.push(m[2]);
  return out;
}

/** Python: [dots, dotted module, imported names] per import statement. */
function pyImports(text: string): { dots: number; mod: string; names: string[] }[] {
  const out: { dots: number; mod: string; names: string[] }[] = [];
  const fromRe = /^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]*)/gm;
  for (let m; (m = fromRe.exec(text)); ) {
    if (!m[1] && !m[2]) continue;
    const names = m[3]
      .replace(/[()]/g, ' ')
      .split(',')
      .map((s) => s.trim().split(/\s+/)[0])
      .filter((s) => /^\w+$/.test(s));
    out.push({ dots: m[1].length, mod: m[2], names });
  }
  const impRe = /^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)[ \t]*(?:#.*)?$/gm;
  for (let m; (m = impRe.exec(text)); ) {
    for (const part of m[1].split(',')) out.push({ dots: 0, mod: part.trim().split(/\s+/)[0], names: [] });
  }
  return out;
}

export function reachesTarget(files: PackedFile[], maxHops = 3): Set<string> {
  const repo = files.filter((f) => f.section === 'repo');
  const byPath = new Map(repo.map((f) => [f.path, f]));
  const all = repo.map((f) => f.path);

  const resolveJs = (from: string, spec: string): string[] => {
    const base = joinNorm(dirname(from), spec);
    if (base === null) return [];
    const stem = base.replace(/\.(m|c)?jsx?$/, '');
    const hits: string[] = [];
    for (const b of new Set([base, stem])) {
      for (const e of ['', ...JS_EXT]) if (byPath.has(b + e) && extOf(b + e) && JS_EXT.includes(extOf(b + e))) hits.push(b + e);
      for (const e of JS_EXT) if (byPath.has(`${b}/index${e}`)) hits.push(`${b}/index${e}`);
    }
    return hits;
  };

  // python modules: dotted name -> file paths (suffix match handles src/ layouts and subdirs)
  const pyIndex = new Map<string, string[]>();
  for (const p of all) {
    if (!PY_EXT.includes(extOf(p))) continue;
    const noExt = p.replace(/^repo\//, '').replace(/\.pyi?$/, '');
    const segs = noExt.split('/');
    if (segs[segs.length - 1] === '__init__') segs.pop();
    for (let i = 0; i < segs.length; i++) {
      const k = segs.slice(i).join('.');
      if (!k) continue;
      const l = pyIndex.get(k) ?? [];
      l.push(p);
      pyIndex.set(k, l);
    }
  }
  const resolvePy = (from: string, imp: { dots: number; mod: string; names: string[] }): string[] => {
    const mods = [imp.mod, ...imp.names.map((n) => (imp.mod ? `${imp.mod}.${n}` : n))].filter(Boolean);
    if (imp.dots) {
      let dir = dirname(from);
      for (let i = 1; i < imp.dots; i++) dir = dirname(dir);
      const out: string[] = [];
      const cands = imp.mod || imp.names.length ? mods : [];
      if (!imp.mod) cands.push(...imp.names);
      for (const m of new Set(cands)) {
        const rel = m.replace(/\./g, '/');
        for (const c of [`${dir}/${rel}.py`, `${dir}/${rel}.pyi`, `${dir}/${rel}/__init__.py`]) if (byPath.has(c)) out.push(c);
      }
      if (imp.mod === '' || imp.dots) {
        const init = `${dir}/__init__.py`;
        if (imp.mod === '' && byPath.has(init)) out.push(init);
      }
      return out;
    }
    const out: string[] = [];
    for (const m of mods) {
      const hit = pyIndex.get(m);
      if (hit && hit.length <= 3) out.push(...hit);
    }
    return out;
  };

  const edges = new Map<string, string[]>();
  for (const f of repo) {
    const ext = extOf(f.path);
    const deps: string[] = [];
    if (JS_EXT.includes(ext)) for (const s of jsSpecs(f.text)) deps.push(...resolveJs(f.path, s));
    else if (PY_EXT.includes(ext)) for (const i of pyImports(f.text)) deps.push(...resolvePy(f.path, i));
    edges.set(f.path, [...new Set(deps)].filter((d) => d !== f.path));
  }

  const reach = new Set(repo.filter((f) => f.importsTarget === true).map((f) => f.path));
  for (let hop = 0; hop < maxHops; hop++) {
    const add: string[] = [];
    for (const [p, deps] of edges) if (!reach.has(p) && deps.some((d) => reach.has(d))) add.push(p);
    if (!add.length) break;
    for (const p of add) reach.add(p);
  }
  return reach;
}
