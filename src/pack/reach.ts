import fs from 'node:fs/promises';
import path from 'node:path';
import type { Ecosystem } from '../types.js';
import { joinNorm, jsSpecs } from '../verify/imports.js';

/**
 * Reachability of files inside ONE package folder: which files can actually run when the package is
 * installed or imported, no matter which directory they sit in (test/, .scripts/, ...).
 *
 * npm seeds: main, module, browser (string or map), bin, exports (every string leaf, conditions
 * included, `*` patterns expanded), default index.js, the commands of the install/prepare lifecycle
 * scripts (path-like tokens, `node -e "require('./x')"`, `npm run <other script>`), and the script
 * inputs named in binding.gyp. From the seeds relative require()/import/import() specifiers are
 * followed transitively (depth <= MAX_DEPTH, at most MAX_FILES files).
 * PyPI: every .py/.pth file is importable, plus whatever entry_points.txt names.
 *
 * Out of scope: data files loaded at runtime with fs.readFileSync (they only count when a
 * require()/import specifier or a script command names them), computed require() arguments.
 */

export const MAX_DEPTH = 8;
export const MAX_FILES = 2000;
const MAX_SCAN_BYTES = 20_000_000;

const HOOKS = ['preinstall', 'install', 'postinstall', 'prepare', 'preprepare', 'postprepare', 'prepublish', 'prepublishOnly', 'prepack'];
const JS_EXT = ['.js', '.cjs', '.mjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'];
const RESOLVE_EXT = ['.js', '.cjs', '.mjs', '.json', '.ts', '.tsx', '.jsx', '.mts', '.cts'];
const SHELL_EXT = new Set(['.sh', '.bash', '.zsh', '.cmd', '.bat', '.ps1']);
const SCRIPT_TOKEN_EXT = /\.(?:c|m)?[jt]sx?$|\.(?:sh|bash|zsh|cmd|bat|ps1|py|json|node|c|cc|cpp|cxx|h)$/i;

const extOf = (p: string) => path.posix.extname(p).toLowerCase();

function normRel(p: string): string | null {
  const n = path.posix.normalize(p.replace(/\\/g, '/').replace(/^\.\//, ''));
  if (!n || n === '.' || n.startsWith('../') || n === '..' || n.startsWith('/')) return null;
  return n.replace(/\/$/, '');
}

class Graph {
  readonly files: Set<string>;
  private dirs = new Set<string>();
  constructor(files: string[], private root: string) {
    this.files = new Set(files);
    for (const f of files) {
      const segs = f.split('/');
      for (let i = 1; i < segs.length; i++) this.dirs.add(segs.slice(0, i).join('/'));
    }
  }
  /** Existing file(s) a path/specifier may refer to (exact, + extension, directory index / package main). */
  async resolve(rel: string | null, depth = 0): Promise<string[]> {
    if (rel === null) return [];
    const n = normRel(rel);
    if (!n) return [];
    if (this.files.has(n)) return [n];
    for (const e of RESOLVE_EXT) if (this.files.has(n + e)) return [n + e];
    if (this.dirs.has(n)) {
      if (depth < 2 && this.files.has(`${n}/package.json`)) {
        const pj = await readJsonSafe(path.join(this.root, n, 'package.json'));
        if (pj && typeof pj.main === 'string') {
          const hit = await this.resolve(`${n}/${pj.main}`, depth + 1);
          if (hit.length) return hit;
        }
      }
      for (const e of RESOLVE_EXT) if (this.files.has(`${n}/index${e}`)) return [`${n}/index${e}`];
    }
    return [];
  }
  /** `*` patterns of exports/browser maps, e.g. ./lib/* -> every file below ./lib/ */
  glob(pattern: string): string[] {
    const n = normRel(pattern);
    if (!n || !n.includes('*')) return [];
    const re = new RegExp(`^${n.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
    return [...this.files].filter((f) => re.test(f));
  }
}

async function readJsonSafe(file: string): Promise<any | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function readTextSafe(file: string): Promise<string> {
  try {
    const st = await fs.stat(file);
    if (st.size > MAX_SCAN_BYTES) return '';
    return await fs.readFile(file, 'utf8');
  } catch {
    return '';
  }
}

/** Path-like tokens of a shell command line or script. */
export function commandPathTokens(cmd: string): string[] {
  const out: string[] = [];
  for (const raw of cmd.split(/[\s;&|<>()"'`=,]+/)) {
    let t = raw.trim();
    if (!t || t.startsWith('-') || t.includes('://') || t.startsWith('$') || t.startsWith('%')) continue;
    t = t.replace(/^\.\//, '').replace(/^\$\{?\w+\}?\//, '');
    if (!t || (!t.includes('/') && !SCRIPT_TOKEN_EXT.test(t))) continue;
    out.push(t);
  }
  // `node -e "require('./x')"` and friends
  for (const s of jsSpecs(cmd)) out.push(s);
  return out;
}

/** Quoted string literals in JS that name a script/module file. */
function scriptLiterals(text: string): string[] {
  const out: string[] = [];
  const lit = /['"`]((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:c|m)?js|\.{1,2}\/[\w@./-]+\.sh)['"`]/g;
  for (let m; (m = lit.exec(text)); ) out.push(m[1]);
  const dn = /__dirname[^\n]{0,120}?['"`]\/?((?:\.{1,2}\/)?[\w@.-]+(?:\/[\w@.-]+)*\.(?:c|m)?js)['"`]/g;
  for (let m; (m = dn.exec(text)); ) out.push(m[1]);
  return out;
}

function addExportLeaves(v: unknown, out: string[]) {
  if (typeof v === 'string') out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => addExportLeaves(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => addExportLeaves(x, out));
}

/** package.json -> every string that names an entry file (not yet resolved). */
export function manifestEntries(pj: any): string[] {
  const out: string[] = [];
  if (!pj || typeof pj !== 'object') return out;
  for (const k of ['main', 'module', 'jsnext:main', 'esnext', 'es2015', 'unpkg', 'jsdelivr']) if (typeof pj[k] === 'string') out.push(pj[k]);
  if (typeof pj.browser === 'string') out.push(pj.browser);
  else if (pj.browser && typeof pj.browser === 'object') {
    for (const [k, v] of Object.entries(pj.browser)) {
      if (k.startsWith('.')) out.push(k);
      if (typeof v === 'string') out.push(v);
    }
  }
  if (typeof pj.bin === 'string') out.push(pj.bin);
  else if (pj.bin && typeof pj.bin === 'object') for (const v of Object.values(pj.bin)) if (typeof v === 'string') out.push(v);
  if (pj.exports !== undefined) addExportLeaves(pj.exports, out);
  if (Array.isArray(pj.files)) for (const f of pj.files) if (typeof f === 'string' && /\.(?:c|m)?js$/.test(f) && !f.includes('*')) out.push(f);
  return out;
}

/** Commands of the lifecycle scripts, following `npm run <name>` / `yarn <name>` into other scripts. */
export function hookCommands(pj: any): string[] {
  const scripts: Record<string, unknown> = pj && typeof pj.scripts === 'object' && pj.scripts ? pj.scripts : {};
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (name: string, depth: number) => {
    if (seen.has(name) || depth > 4) return;
    seen.add(name);
    const cmd = scripts[name];
    if (typeof cmd !== 'string') return;
    out.push(cmd);
    const re = /\b(?:npm|yarn|pnpm|bun)\b([^;&|\n]*)/g;
    for (let m; (m = re.exec(cmd)); ) {
      const toks = m[1].split(/\s+/).filter(Boolean);
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if (t.startsWith('-')) {
          if (!t.includes('=') && /^(?:--prefix|--workspace|--cwd|--filter|-C|-w|-F)$/.test(t)) i++;
          continue;
        }
        if (t === 'run' || t === 'run-script') continue;
        if (/^[\w:.-]+$/.test(t)) {
          // npm also runs the implicit pre<name> / post<name> scripts
          visit(`pre${t}`, depth + 1);
          visit(t, depth + 1);
          visit(`post${t}`, depth + 1);
        }
        break;
      }
    }
  };
  for (const h of HOOKS) visit(h, 0);
  return out;
}

/** Quoted strings of a binding.gyp that name scripts or compiled sources. */
export function gypInputs(text: string): string[] {
  const out: string[] = [];
  const re = /['"]([^'"\n]+\.(?:c?js|mjs|py|sh|cc|cpp|cxx|c|h|gypi?))['"]/g;
  for (let m; (m = re.exec(text)); ) {
    out.push(m[1].replace(/^<\([\w]+\)\//, '').replace(/^<!?@?\([\w]+\)\//, ''));
  }
  return out;
}

async function npmReachable(dir: string, files: string[]): Promise<Set<string>> {
  const g = new Graph(files, dir);
  const reached = new Set<string>();
  let queue: string[] = [];
  const push = (f: string, _depth: number) => {
    if (reached.has(f) || reached.size >= MAX_FILES) return;
    reached.add(f);
    queue.push(f);
  };
  const seedMany = async (rels: string[], base: string) => {
    for (const r of rels) {
      const tries = base ? [joinNorm(base, r), r] : [r];
      for (const t of tries) {
        if (t === null) continue;
        const hits = [...(t.includes('*') ? g.glob(t) : []), ...(await g.resolve(t))];
        for (const f of hits) push(f, 0);
        if (hits.length) break;
      }
    }
  };

  const pj = g.files.has('package.json') ? await readJsonSafe(path.join(dir, 'package.json')) : null;
  await seedMany(manifestEntries(pj), '');
  await seedMany(['index.js'], '');
  if (pj) for (const cmd of hookCommands(pj)) await seedMany(commandPathTokens(cmd), '');
  for (const gyp of files.filter((f) => path.posix.basename(f) === 'binding.gyp' || extOf(f) === '.gyp' || extOf(f) === '.gypi')) {
    const base = path.posix.dirname(gyp) === '.' ? '' : path.posix.dirname(gyp);
    await seedMany(gypInputs(await readTextSafe(path.join(dir, gyp))), base);
  }

  for (let depth = 0; depth < MAX_DEPTH && queue.length; depth++) {
    const cur = queue;
    queue = [];
    for (const f of cur) {
      const ext = extOf(f);
      const fdir = path.posix.dirname(f) === '.' ? '' : path.posix.dirname(f);
      let cands: string[] = [];
      if (JS_EXT.includes(ext)) {
        const text = await readTextSafe(path.join(dir, f));
        cands = [...jsSpecs(text), ...[...text.matchAll(/\brequire\.resolve\s*\(\s*(['"`])(\.{1,2}\/[^'"`\n]*)\1/g)].map((m) => m[2])];
        for (const lit of scriptLiterals(text)) cands.push(lit);
      } else if (SHELL_EXT.has(ext)) {
        cands = commandPathTokens(await readTextSafe(path.join(dir, f)));
      } else continue;
      for (const spec of cands) {
        const rels = [joinNorm(fdir, spec), spec.startsWith('.') ? null : spec];
        for (const r of rels) {
          if (r === null) continue;
          const hit = await g.resolve(r);
          for (const h of hit) push(h, depth + 1);
          if (hit.length) break;
        }
      }
    }
  }
  return reached;
}

async function pypiReachable(dir: string, files: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const f of files) if (f.endsWith('.py') || f.endsWith('.pth')) out.add(f);
  const set = new Set(files);
  for (const ep of files.filter((f) => f.endsWith('entry_points.txt'))) {
    const text = await readTextSafe(path.join(dir, ep));
    for (const m of text.matchAll(/^\s*[\w.-]+\s*=\s*([\w.]+)(?::[\w.]+)?/gm)) {
      const rel = m[1].replace(/\./g, '/');
      for (const c of [`${rel}.py`, `${rel}/__init__.py`]) if (set.has(c)) out.add(c);
    }
  }
  return out;
}

/** Relative paths (of `files`) that can run in this package folder. */
export async function computeReachable(dir: string, eco: Ecosystem, files: string[]): Promise<Set<string>> {
  return eco === 'pypi' ? pypiReachable(dir, files) : npmReachable(dir, files);
}

/** Cheap content patterns that make an otherwise-skipped (test/docs/dot-dir) file worth showing. */
const RISKY_PATTERNS: [string, RegExp][] = [
  ['child_process', /\bchild_process\b/],
  ['process.env', /\bprocess\.env\b/],
  ['http-request', /\bhttps?\.(?:request|get)\s*\(/],
  ['fetch-url', /\b(?:fetch|axios(?:\.\w+)?|got|request)\s*\(\s*['"`]https?:\/\//],
  ['eval', /\beval\s*\(|\bnew\s+Function\s*\(/],
  ['base64-blob', /Buffer\.from\(\s*['"`][A-Za-z0-9+/=]{40,}['"`]\s*,\s*['"`]base64['"`]|\batob\(\s*['"`][A-Za-z0-9+/=]{40,}['"`]/],
  ['os.environ', /\bos\.environ\b|\bos\.getenv\s*\(/],
  ['subprocess', /\bsubprocess\b|\bos\.system\s*\(|\bos\.popen\s*\(/],
];

/** Name of the first risky pattern the text matches, else null. */
export function riskyContent(text: string): string | null {
  for (const [name, re] of RISKY_PATTERNS) if (re.test(text)) return name;
  return null;
}
