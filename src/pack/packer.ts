import fs from 'node:fs/promises';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';
import semver from 'semver';
import type {
  Ecosystem,
  ExcludedFile,
  PackedContext,
  PackedFile,
  PkgFlags,
  SectionKind,
} from '../types.js';
import { SECTION_ORDER } from '../types.js';
import { sha256 } from '../util/run.js';

export interface PackInput {
  target: { eco: Ecosystem; name: string; from: string; to: string };
  oldDir: string;
  newDir: string;
  /** transitive packages whose version changed */
  changed: { name: string; oldVersion: string; newVersion: string; oldDir: string; newDir: string; companion?: boolean }[];
  /** transitive packages that are brand new in the upgrade */
  added: { name: string; version: string; dir: string; companion?: boolean }[];
  repoDir: string;
  /** hard budget for the whole prefix, default 3_400_000 */
  maxTokens: number;
  /** include every old file instead of only files that differ from new */
  fullOld?: boolean;
  flags: PkgFlags[];
}

/**
 * CONTRACT (owner: fetch+pack agent)
 * Builds the single, stable, cacheable context. Section order is SECTION_ORDER from types.ts;
 * files sorted by path inside each section. Context paths:
 *   old/<name>/<rel>  new/<name>/<rel>  depold/<name>@<v>/<rel>  depnew/<name>@<v>/<rel>
 *   dep/<name>@<v>/<rel>  changelog/<name>.md  meta/manifest-diff.json  repo/<rel>
 * Every file is wrapped as:
 *   <file path="new/express/lib/router.js" section="lib-new" lines="120" flags="minified">
 *   1| first line
 *   2| second line
 *   </file>
 * Each section is preceded by a one-line header comment explaining it (e.g. that old/ only holds
 * files that differ from new/ unless fullOld). Budget trimming drops lowest-priority files first
 * and records them in `excluded`. prefixHash = sha256(prefix).
 */

/** CONTRACT: cheap token estimate for code/text (≈ chars / 3.6). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}

// ---------------------------------------------------------------------------
// constants

export const COMPANION_FLAG = 'companion-types';
const LIB_TRUNCATE_TOKENS = 60_000;
const LIB_KEEP_TOKENS = 20_000;
const MAX_RAW_BYTES = 1_500_000;
const REPO_MAX_BYTES = 300_000;
const CHANGELOG_CAP_TOKENS = 30_000;
const MAX_BINARY_RECORDS = 25;

const BINARY_EXT = new Set(
  `png jpg jpeg gif webp ico bmp tif tiff svg avif heic psd ai woff woff2 ttf otf eot zip gz tgz tar bz2 xz 7z rar
  pdf exe dll so dylib node a o obj lib class jar war wasm mp3 mp4 mov avi webm ogg wav flac mkv pyc pyo pyd sqlite
  sqlite3 db bin dat map tsbuildinfo icns cur`.split(/\s+/),
);

const ALWAYS_SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', '.next', 'coverage', '__pycache__', '.venv', 'venv',
  '.bumpscan', '.turbo', '.cache', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.nuxt', '.svelte-kit',
  '.idea',
]);

const LOCKFILES = new Set([
  'package-lock.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lockb', 'bun.lock', 'poetry.lock', 'uv.lock',
  'Pipfile.lock', 'npm-shrinkwrap.json',
]);

const LIB_SKIP_DIRS = new Set([
  'test', 'tests', '__tests__', '__test__', '__mocks__', '__snapshots__', 'spec', 'specs', 'fixtures', 'fixture',
  'examples', 'example', 'docs', 'doc', 'benchmark', 'benchmarks', 'bench', 'coverage', 'node_modules',
  '__pycache__', 'testing', 'e2e',
]);

const ESM_SEGMENTS = new Set(['esm', 'es', 'module', 'esm5', 'es2015', 'es6', 'mjs']);
const CJS_SEGMENTS = new Set(['cjs', 'commonjs', 'lib', 'umd', 'node', 'dist', 'build']);

const DISTINFO_KEEP = new Set(['METADATA', 'entry_points.txt', 'top_level.txt']);

const SOURCE_EXT = new Set(
  '.js .jsx .ts .tsx .mjs .cjs .mts .cts .vue .svelte .astro .py .pyi .ipynb .coffee'.split(' '),
);

// ---------------------------------------------------------------------------
// text helpers

function isBinaryExt(rel: string): boolean {
  const ext = path.posix.extname(rel).slice(1).toLowerCase();
  return BINARY_EXT.has(ext);
}

function hasNul(buf: Buffer): boolean {
  const n = Math.min(buf.length, 8192);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

type ReadResult = { text: string } | { skip: 'binary' | 'too-large' };

async function readText(abs: string, maxBytes: number): Promise<ReadResult> {
  const rel = abs;
  if (isBinaryExt(rel)) return { skip: 'binary' };
  let st;
  try {
    st = await fs.stat(abs);
  } catch {
    return { skip: 'binary' };
  }
  if (!st.isFile()) return { skip: 'binary' };
  if (st.size > maxBytes) return { skip: 'too-large' };
  const buf = await fs.readFile(abs);
  if (hasNul(buf)) return { skip: 'binary' };
  return { text: buf.toString('utf8') };
}

function splitLines(text: string): string[] {
  const lines = text.split('\n').map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l));
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  const n = [...counts.values()].reduce((a, b) => a + b, 0);
  for (const c of counts.values()) {
    const p = c / n;
    h -= p * Math.log2(p);
  }
  return h;
}

/** minified / obfuscated heuristics (see spec). JSON is never "minified". */
export function analyzeFlags(rel: string, text: string): string[] {
  const flags: string[] = [];
  if (rel.endsWith('.json')) return flags;
  const lines = text.split('\n');
  let max = 0;
  for (const l of lines) if (l.length > max) max = l.length;
  const avg = text.length / Math.max(lines.length, 1);
  const minified = text.length > 400 && (avg > 300 || max > 2000);
  if (!minified) return flags;
  flags.push('minified');
  const sample = text.length > 200_000 ? text.slice(0, 200_000) : text;
  const hex = (sample.match(/\\x[0-9a-fA-F]{2}/g) ?? []).length;
  const ox = (sample.match(/\b_0x[0-9a-f]{3,}/g) ?? []).length;
  if (entropy(sample) > 5.2 || hex > 50 || ox > 10) flags.push('obfuscated');
  return flags;
}

// ---------------------------------------------------------------------------
// library file collection

async function walk(root: string, skipDir: (name: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  async function rec(dir: string, rel: string) {
    let ents;
    try {
      ents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!skipDir(e.name)) await rec(path.join(dir, e.name), r);
      } else if (e.isFile()) out.push(r);
    }
  }
  await rec(root, '');
  return out;
}

function libKeep(rel: string): boolean {
  const segs = rel.split('/');
  const base = segs[segs.length - 1];
  const lower = base.toLowerCase();
  // always keep list
  if (base === 'package.json' || base === 'binding.gyp' || lower.endsWith('.gyp') || lower.endsWith('.gypi')) return true;
  if (base === 'setup.py' || base === 'pyproject.toml' || lower.endsWith('.pth')) return true;
  const distInfo = segs.find((s) => s.endsWith('.dist-info') || s.endsWith('.egg-info'));
  if (distInfo) return segs.length >= 2 && segs[segs.length - 2] === distInfo && DISTINFO_KEEP.has(base);
  if (base === 'PKG-INFO') return true;
  if (lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) {
    return !segs.slice(0, -1).some((s) => LIB_SKIP_DIRS.has(s));
  }
  for (const s of segs.slice(0, -1)) {
    if (LIB_SKIP_DIRS.has(s) || (s.startsWith('.') && s.length > 1)) return false;
  }
  if (isBinaryExt(rel)) return false;
  if (LOCKFILES.has(base)) return false;
  if (/^(licen[sc]e|licen[sc]es|notice|copying|authors|contributors|patents|readme|changelog|changes|history)(\..*)?$/i.test(base)) return false;
  if (/\.(md|markdown|mdx|txt|rst|snap|log)$/i.test(base)) return false;
  if (/^\.(npmignore|gitignore|editorconfig|travis\.yml|eslintrc.*|prettierrc.*|npmrc|gitattributes)$/i.test(base)) return false;
  return true;
}

const normExt = (rel: string) =>
  rel.replace(/\.d\.[mc]ts$/, '.d.ts').replace(/\.[mc]js$/, '.js');

/** Drop duplicate builds, d.mts/d.cts twins and *.min.js twins. */
export function dedupeBuilds(files: string[]): string[] {
  const set = new Set(files);
  const drop = new Set<string>();

  for (const f of files) {
    const dir = path.posix.dirname(f);
    const j = (name: string) => (dir === '.' ? name : `${dir}/${name}`);
    const base = path.posix.basename(f);
    let m: RegExpMatchArray | null;
    if ((m = base.match(/^(.*)\.d\.[mc]ts$/))) {
      if (set.has(j(`${m[1]}.d.ts`))) drop.add(f);
    } else if ((m = base.match(/^(.*)\.mjs$/))) {
      if (set.has(j(`${m[1]}.js`)) || set.has(j(`${m[1]}.cjs`))) drop.add(f);
    } else if ((m = base.match(/^(.*)\.min\.(js|css|cjs|mjs)$/))) {
      if (set.has(j(`${m[1]}.${m[2]}`))) drop.add(f);
    }
  }

  // esm-dir vs cjs-dir twins: keep the non-esm one
  const otherKeys = new Set<string>();
  for (const f of files) {
    if (drop.has(f)) continue;
    const segs = normExt(f).split('/');
    for (let i = 0; i < segs.length - 1; i++) {
      if (CJS_SEGMENTS.has(segs[i]) && !ESM_SEGMENTS.has(segs[i])) {
        const k = [...segs];
        k[i] = '*';
        otherKeys.add(k.join('/'));
      }
    }
  }
  for (const f of files) {
    if (drop.has(f)) continue;
    const segs = normExt(f).split('/');
    for (let i = 0; i < segs.length - 1; i++) {
      if (ESM_SEGMENTS.has(segs[i])) {
        const k = [...segs];
        k[i] = '*';
        if (otherKeys.has(k.join('/'))) {
          drop.add(f);
          break;
        }
      }
    }
  }
  return files.filter((f) => !drop.has(f));
}

/** Read a library folder with all lib filters applied: rel -> raw text. */
export async function readLibDir(dir: string): Promise<Map<string, string>> {
  const all = await walk(dir, (n) => n === 'node_modules' || n === '__pycache__');
  const kept = dedupeBuilds(all.filter(libKeep));
  const out = new Map<string, string>();
  for (const rel of kept) {
    const r = await readText(path.join(dir, rel), MAX_RAW_BYTES);
    if ('text' in r) out.set(rel, r.text);
  }
  return out;
}

// ---------------------------------------------------------------------------
// rendering

interface Cand extends PackedFile {
  rawTokens: number;
}

function truncateText(text: string): { text: string; truncated: boolean } {
  const tokens = estimateTokens(text);
  if (tokens <= LIB_TRUNCATE_TOKENS) return { text, truncated: false };
  const keepChars = Math.floor(LIB_KEEP_TOKENS * 3.6);
  let cut = text.lastIndexOf('\n', keepChars);
  if (cut < keepChars / 2) cut = keepChars;
  const kept = text.slice(0, cut);
  const removed = tokens - estimateTokens(kept);
  return { text: `${kept}\n[bumpscan: truncated ${removed} tokens]`, truncated: true };
}

function renderBlock(f: { path: string; section: SectionKind; text: string; lines: number; flags: string[] }): string {
  const lines = splitLines(f.text);
  const flagAttr = f.flags.length ? ` flags="${f.flags.join(',')}"` : '';
  const body = lines.map((l, i) => `${i + 1}| ${l}`).join('\n');
  return `<file path="${f.path}" section="${f.section}" lines="${f.lines}"${flagAttr}>\n${body}\n</file>`;
}

function makeFile(
  section: SectionKind,
  ctxPath: string,
  rawText: string,
  priority: number,
  opts: { lib: boolean; extraFlags?: string[]; importsTarget?: boolean },
): PackedFile {
  let text = rawText;
  const flags = [...(opts.extraFlags ?? [])];
  flags.push(...analyzeFlags(ctxPath, rawText));
  if (opts.lib) {
    const t = truncateText(rawText);
    if (t.truncated) {
      text = t.text;
      flags.push('truncated');
    }
  }
  const lines = splitLines(text).length;
  const f: PackedFile = { section, path: ctxPath, text, lines, tokens: 0, flags, priority };
  if (opts.importsTarget !== undefined) f.importsTarget = opts.importsTarget;
  f.tokens = estimateTokens(renderBlock(f));
  return f;
}

/** appended to the dep sections when companion @types packages are included */
const COMPANION_NOTE =
  ' Packages flagged companion-types are companion type definitions (@types) for the upgraded package: type-level breaks matter.';

const SECTION_HEADERS: Record<SectionKind, (full: boolean, companion?: boolean) => string> = {
  'lib-old': (full) =>
    full
      ? '<!-- SECTION lib-old: every file of the OLD version of the upgraded package (old/<name>/...). -->'
      : '<!-- SECTION lib-old: OLD version of the upgraded package (old/<name>/...). Only files that differ from new/ or were removed in new/ are included; files absent here are unchanged. -->',
  'lib-new': () => '<!-- SECTION lib-new: NEW version of the upgraded package (new/<name>/...), every relevant file. -->',
  'dep-changed-old': (full, c) =>
    `<!-- SECTION dep-changed-old: OLD versions of transitive dependencies whose version changed (depold/<name>@<version>/...).${full ? '' : ' Only files that differ from depnew/ or were removed.'}${c ? COMPANION_NOTE : ''} -->`,
  'dep-changed-new': (_f, c) =>
    `<!-- SECTION dep-changed-new: NEW versions of changed transitive dependencies (depnew/<name>@<version>/...); only files that differ from the old version.${c ? COMPANION_NOTE : ''} -->`,
  'dep-new': (_f, c) =>
    `<!-- SECTION dep-new: transitive dependencies that are brand new in this upgrade (dep/<name>@<version>/...), in full.${c ? COMPANION_NOTE : ''} -->`,
  changelog: () => '<!-- SECTION changelog: changelog entries for versions after the old version up to and including the new one. -->',
  meta: () => '<!-- SECTION meta: manifest diff (install hooks, bin, exports, engines, dependencies, native builds) and precomputed flags. -->',
  repo: () => "<!-- SECTION repo: the user's repository (repo/<path>). importsTarget files use the upgraded package. -->",
};

// ---------------------------------------------------------------------------
// repo walk

const MANIFEST_RE = [
  /^package\.json$/, /^tsconfig.*\.json$/, /^jsconfig.*\.json$/, /^\..*rc(\.[a-z]+)?$/, /\.config\.[a-z]+$/,
  /^pyproject\.toml$/, /^setup\.cfg$/, /^setup\.py$/, /^requirements.*\.txt$/, /^Pipfile$/, /^tox\.ini$/,
];

function isManifest(rel: string): boolean {
  const base = path.posix.basename(rel);
  return MANIFEST_RE.some((r) => r.test(base));
}

function isTestOrDoc(rel: string): boolean {
  const segs = rel.split('/');
  if (segs.slice(0, -1).some((s) => /^(tests?|__tests__|spec|specs|e2e|docs?|examples?|fixtures?)$/i.test(s))) return true;
  const base = segs[segs.length - 1];
  return /\.(test|spec)\.[a-z]+$/i.test(base) || /(^|_)test\.py$|^test_.*\.py$/.test(base) || /\.(md|mdx|rst|txt|markdown)$/i.test(base);
}

interface RepoScan {
  files: PackedFile[];
  excluded: ExcludedFile[];
}

async function scanRepo(repoDir: string, names: string[]): Promise<RepoScan> {
  const files: PackedFile[] = [];
  const excluded: ExcludedFile[] = [];
  let binaryRecorded = 0;
  type Ig = { base: string; ig: Ignore };

  const ignored = (stack: Ig[], rel: string, isDir: boolean): boolean => {
    for (const { base, ig } of stack) {
      const sub = base ? rel.slice(base.length + 1) : rel;
      if (!sub || sub.startsWith('..')) continue;
      if (ig.ignores(isDir ? `${sub}/` : sub)) return true;
    }
    return false;
  };

  async function rec(dir: string, rel: string, stack: Ig[]) {
    let ents;
    try {
      ents = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    ents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    let here = stack;
    if (ents.some((e) => e.name === '.gitignore' && e.isFile())) {
      try {
        const ig = ignore().add(await fs.readFile(path.join(dir, '.gitignore'), 'utf8'));
        here = [...stack, { base: rel, ig }];
      } catch {
        /* ignore unreadable .gitignore */
      }
    }
    for (const e of ents) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (ALWAYS_SKIP_DIRS.has(e.name) || e.name.endsWith('.egg-info')) continue;
        if (ignored(here, r, true)) continue;
        await rec(path.join(dir, e.name), r, here);
        continue;
      }
      if (!e.isFile()) continue;
      if (LOCKFILES.has(e.name) || e.name.endsWith('.snap')) continue;
      if (ignored(here, r, false)) continue;
      const abs = path.join(dir, e.name);
      const ctxPath = `repo/${r}`;
      if (isBinaryExt(r)) {
        if (binaryRecorded++ < MAX_BINARY_RECORDS) excluded.push({ path: ctxPath, reason: 'binary', tokens: 0 });
        continue;
      }
      const res = await readText(abs, REPO_MAX_BYTES);
      if ('skip' in res) {
        if (res.skip === 'binary' && binaryRecorded++ >= MAX_BINARY_RECORDS) continue;
        let tokens = 0;
        if (res.skip === 'too-large') {
          try {
            tokens = estimateTokens('x'.repeat(Math.min((await fs.stat(abs)).size, 50_000_000)));
          } catch {
            /* ignore */
          }
        }
        excluded.push({ path: ctxPath, reason: res.skip, tokens });
        continue;
      }
      const flags = analyzeFlags(r, res.text);
      if (flags.includes('minified')) {
        excluded.push({ path: ctxPath, reason: 'minified', tokens: estimateTokens(res.text) });
        continue;
      }
      const ext = path.posix.extname(r).toLowerCase();
      const imports = SOURCE_EXT.has(ext) && importsAny(res.text, names);
      let priority = 50;
      if (imports) priority = 95;
      else if (isManifest(r)) priority = 92;
      else if (isTestOrDoc(r)) priority = 40;
      files.push(makeFile('repo', ctxPath, res.text, priority, { lib: false, importsTarget: imports }));
    }
  }
  await rec(repoDir, '', []);
  return { files, excluded };
}

// ---------------------------------------------------------------------------
// manifest diff

async function readJson(file: string): Promise<any | null> {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function exists(p: string) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'prepack'];

async function summarizeNpm(dir: string | null) {
  if (!dir) return null;
  const pj = await readJson(path.join(dir, 'package.json'));
  if (!pj) return null;
  const hooks: Record<string, string> = {};
  for (const h of INSTALL_HOOKS) if (pj.scripts?.[h]) hooks[h] = pj.scripts[h];
  return {
    installHooks: hooks,
    bin: pj.bin ?? null,
    main: pj.main ?? null,
    module: pj.module ?? null,
    exports: pj.exports ?? null,
    types: pj.types ?? pj.typings ?? null,
    type: pj.type ?? null,
    engines: pj.engines ?? null,
    peerDependencies: pj.peerDependencies ?? null,
    dependencies: pj.dependencies ?? null,
    optionalDependencies: pj.optionalDependencies ?? null,
    gypfile: pj.gypfile ?? null,
    hasBindingGyp: await exists(path.join(dir, 'binding.gyp')),
  };
}

async function summarizePypi(dir: string | null) {
  if (!dir) return null;
  const all = await walk(dir, (n) => n === '__pycache__' || n === 'node_modules');
  const find = (re: RegExp) => all.filter((f) => re.test(f)).sort();
  const metaFile = find(/(^|\/)[^/]+\.dist-info\/METADATA$/)[0] ?? find(/(^|\/)PKG-INFO$/)[0];
  const epFile = find(/(^|\/)[^/]+\.(dist|egg)-info\/entry_points\.txt$/)[0];
  const requires: string[] = [];
  if (metaFile) {
    const t = await fs.readFile(path.join(dir, metaFile), 'utf8').catch(() => '');
    for (const l of t.split('\n')) if (/^Requires-Dist:/i.test(l)) requires.push(l.replace(/^Requires-Dist:\s*/i, '').trim());
  }
  const entryPoints = epFile ? await fs.readFile(path.join(dir, epFile), 'utf8').catch(() => null) : null;
  return {
    entryPoints,
    pthFiles: find(/\.pth$/),
    requiresDist: requires.sort(),
    hasSetupPy: all.includes('setup.py'),
    hasPyproject: all.includes('pyproject.toml'),
  };
}

function setDiff(a: string[], b: string[]) {
  const sa = new Set(a);
  const sb = new Set(b);
  return { added: b.filter((x) => !sa.has(x)), removed: a.filter((x) => !sb.has(x)) };
}

async function summarize(eco: Ecosystem, dir: string | null) {
  return eco === 'pypi' ? summarizePypi(dir) : summarizeNpm(dir);
}

async function buildManifestDiff(input: PackInput): Promise<string> {
  const { eco } = input.target;
  const [o, n] = await Promise.all([summarize(eco, input.oldDir), summarize(eco, input.newDir)]);
  const main: any = { old: o, new: n };
  if (eco === 'pypi' && o && n) main.requiresDistDiff = setDiff((o as any).requiresDist, (n as any).requiresDist);
  const addedDeps = [];
  for (const d of [...input.added].sort((a, b) => a.name.localeCompare(b.name))) {
    addedDeps.push({ name: d.name, version: d.version, ...(d.companion ? { companionTypes: true } : {}), summary: await summarize(eco, d.dir) });
  }
  const changedDeps = [];
  for (const d of [...input.changed].sort((a, b) => a.name.localeCompare(b.name))) {
    changedDeps.push({
      name: d.name,
      from: d.oldVersion,
      to: d.newVersion,
      ...(d.companion ? { companionTypes: true } : {}),
      old: await summarize(eco, d.oldDir),
      new: await summarize(eco, d.newDir),
    });
  }
  return JSON.stringify(
    { target: input.target, main, addedDeps, changedDeps, flags: input.flags },
    null,
    2,
  );
}

// ---------------------------------------------------------------------------
// pack

function isEntryLike(rel: string, entries: Set<string>): boolean {
  const base = path.posix.basename(rel);
  if (entries.has(rel)) return true;
  if (/\.d\.[mc]?ts$/.test(rel)) return true;
  if (['package.json', 'binding.gyp', 'setup.py', 'pyproject.toml', 'METADATA', 'entry_points.txt', 'PKG-INFO'].includes(base)) return true;
  if (base.endsWith('.gyp') || base.endsWith('.pth')) return true;
  if (base === '__init__.py' && rel.split('/').length <= 2) return true;
  if (/^index\.[cm]?js$/.test(rel)) return true;
  return false;
}

async function entryFiles(dir: string): Promise<Set<string>> {
  const out = new Set<string>();
  const pj = await readJson(path.join(dir, 'package.json'));
  if (!pj) return out;
  const visit = (v: unknown) => {
    if (typeof v === 'string') out.add(path.posix.normalize(v.replace(/^\.\//, '')));
    else if (Array.isArray(v)) v.forEach(visit);
    else if (v && typeof v === 'object') Object.values(v).forEach(visit);
  };
  for (const k of ['main', 'module', 'types', 'typings', 'bin', 'exports', 'browser']) visit(pj[k]);
  if (typeof pj.main === 'string') {
    const m = path.posix.normalize(pj.main.replace(/^\.\//, ''));
    out.add(`${m}.js`);
    out.add(`${m}/index.js`);
  }
  return out;
}

function sortFiles(files: PackedFile[]): PackedFile[] {
  return files.sort((a, b) => {
    const s = SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section);
    if (s) return s;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });
}

async function diffSections(
  oldDir: string,
  newDir: string,
  oldPrefix: string,
  newPrefix: string,
  oldSection: SectionKind,
  newSection: SectionKind,
  oldPrio: number,
  newPrio: (rel: string, entries: Set<string>) => number,
  fullOld: boolean,
  out: PackedFile[],
  extraFlags?: string[],
) {
  const [oldFiles, newFiles, entries] = await Promise.all([readLibDir(oldDir), readLibDir(newDir), entryFiles(newDir)]);
  for (const [rel, text] of newFiles) {
    if (newSection === 'dep-changed-new' && !fullOld && oldFiles.get(rel) === text) continue;
    out.push(makeFile(newSection, `${newPrefix}/${rel}`, text, newPrio(rel, entries), { lib: true, extraFlags }));
  }
  for (const [rel, text] of oldFiles) {
    if (!fullOld && newFiles.get(rel) === text) continue;
    out.push(makeFile(oldSection, `${oldPrefix}/${rel}`, text, oldPrio, { lib: true, extraFlags }));
  }
}

export async function pack(input: PackInput): Promise<PackedContext> {
  const maxTokens = input.maxTokens ?? 3_400_000;
  const fullOld = !!input.fullOld;
  const { target } = input;
  const all: PackedFile[] = [];

  // main package: new = everything, old = only differing files (unless fullOld)
  await diffSections(
    input.oldDir, input.newDir, `old/${target.name}`, `new/${target.name}`, 'lib-old', 'lib-new', 75,
    (rel, entries) => (isEntryLike(rel, entries) ? 90 : 80), fullOld, all,
  );

  for (const c of input.changed) {
    await diffSections(
      c.oldDir, c.newDir, `depold/${c.name}@${c.oldVersion}`, `depnew/${c.name}@${c.newVersion}`,
      'dep-changed-old', 'dep-changed-new', c.companion ? 72 : 60, () => (c.companion ? 72 : 60), fullOld, all,
      c.companion ? [COMPANION_FLAG] : undefined,
    );
  }
  for (const a of input.added) {
    const files = await readLibDir(a.dir);
    for (const [rel, text] of files) {
      all.push(makeFile('dep-new', `dep/${a.name}@${a.version}/${rel}`, text, a.companion ? 72 : 70, { lib: true, extraFlags: a.companion ? [COMPANION_FLAG] : undefined }));
    }
  }

  const changelog = await extractChangelog(input.newDir, target.from, target.to).catch(() => null);
  if (changelog) {
    const capped = capText(changelog, CHANGELOG_CAP_TOKENS);
    all.push(makeFile('changelog', `changelog/${target.name}.md`, capped, 85, { lib: false }));
  }

  all.push(makeFile('meta', 'meta/manifest-diff.json', await buildManifestDiff(input), 100, { lib: false }));

  const names = await importNames(target.eco, target.name, input.newDir).catch(() => [target.name]);
  const repo = await scanRepo(input.repoDir, names);
  all.push(...repo.files);
  const excluded: ExcludedFile[] = [...repo.excluded];

  // budget
  const hasCompanion = all.some((f) => f.flags.includes(COMPANION_FLAG));
  const headerTokens = (sections: Set<SectionKind>) =>
    [...sections].reduce((n, s) => n + estimateTokens(SECTION_HEADERS[s](fullOld, hasCompanion)) + 2, 0);
  let kept = [...all];
  const present = () => new Set(kept.map((f) => f.section));
  let total = kept.reduce((n, f) => n + f.tokens, 0) + headerTokens(present());
  if (total > maxTokens) {
    const order = [...kept].sort((a, b) => a.priority - b.priority || b.tokens - a.tokens || (a.path < b.path ? -1 : 1));
    const dropped = new Set<PackedFile>();
    for (const f of order) {
      if (total <= maxTokens) break;
      dropped.add(f);
      total -= f.tokens;
      excluded.push({ path: f.path, reason: 'budget', tokens: f.tokens });
    }
    kept = kept.filter((f) => !dropped.has(f));
  }

  sortFiles(kept);
  const tokensBySection = Object.fromEntries(SECTION_ORDER.map((s) => [s, 0])) as Record<SectionKind, number>;
  const parts: string[] = [];
  for (const section of SECTION_ORDER) {
    const inSec = kept.filter((f) => f.section === section);
    if (!inSec.length) continue;
    const header = SECTION_HEADERS[section](fullOld, hasCompanion);
    parts.push(header);
    tokensBySection[section] += estimateTokens(header) + 2;
    for (const f of inSec) {
      parts.push(renderBlock(f));
      tokensBySection[section] += f.tokens;
    }
  }
  const prefix = parts.join('\n') + '\n';
  const totalTokens = SECTION_ORDER.reduce((n, s) => n + tokensBySection[s], 0);
  return { files: kept, excluded, tokensBySection, totalTokens, prefix, prefixHash: sha256(prefix) };
}

function capText(text: string, maxTokens: number): string {
  if (estimateTokens(text) <= maxTokens) return text;
  const keepChars = Math.floor(maxTokens * 3.6);
  let cut = text.lastIndexOf('\n', keepChars);
  if (cut < keepChars / 2) cut = keepChars;
  const kept = text.slice(0, cut);
  return `${kept}\n[bumpscan: truncated ${estimateTokens(text) - estimateTokens(kept)} tokens]`;
}

// ---------------------------------------------------------------------------
// imports

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * CONTRACT: module/import names a repo would use for this package.
 * npm: [name]. PyPI: top_level.txt from *.dist-info if present, else name normalised to a module.
 */
export async function importNames(eco: Ecosystem, name: string, pkgDir: string): Promise<string[]> {
  if (eco !== 'pypi') return [name];
  const names = new Set<string>();
  try {
    for (const e of await fs.readdir(pkgDir)) {
      if (!/\.(dist|egg)-info$/.test(e)) continue;
      const t = await fs.readFile(path.join(pkgDir, e, 'top_level.txt'), 'utf8').catch(() => '');
      for (const l of t.split('\n')) if (l.trim()) names.add(l.trim().replace(/[-.]/g, '_'));
    }
  } catch {
    /* ignore */
  }
  if (!names.size) names.add(name.toLowerCase().replace(/[-.]+/g, '_'));
  return [...names].sort();
}

/** CONTRACT: does this source text import/require one of `names`? (JS/TS and Python syntaxes) */
export function importsAny(text: string, names: string[]): boolean {
  if (!names.length) return false;
  const alt = names.map(escRe).join('|');
  const js = new RegExp(
    `(?:\\bfrom\\s*|\\bimport\\s*\\(?\\s*|\\brequire\\s*\\(\\s*|\\brequire\\.resolve\\s*\\(\\s*)(['"\`])(?:${alt})(?:/[^'"\`]*)?\\1`,
  );
  if (js.test(text)) return true;
  const set = new Set(names);
  const matches = (mod: string) => {
    for (const n of set) if (mod === n || mod.startsWith(`${n}.`)) return true;
    return false;
  };
  const fromRe = /^[ \t]*from[ \t]+([A-Za-z_][\w.]*)[ \t]+import\b/gm;
  for (let m; (m = fromRe.exec(text)); ) if (matches(m[1])) return true;
  const impRe = /^[ \t]*import[ \t]+([\w.]+(?:[ \t]+as[ \t]+\w+)?(?:[ \t]*,[ \t]*[\w.]+(?:[ \t]+as[ \t]+\w+)?)*)[ \t]*(?:#.*)?$/gm;
  for (let m; (m = impRe.exec(text)); ) {
    for (const part of m[1].split(',')) if (matches(part.trim().split(/\s+/)[0])) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// changelog

const CHANGELOG_NAME = /^(changelog|changes|history|releases?|release[-_ ]?notes|news)(\.(md|markdown|rst|txt))?$/i;
const CHANGELOG_RANK = ['changelog', 'changes', 'history', 'release', 'news'];
const VERSION_RE = /\bv?(\d+\.\d+(?:\.\d+)?(?:[-+.][0-9A-Za-z][0-9A-Za-z.+-]*)?)/;

function toVersion(s: string): semver.SemVer | null {
  const t = s.replace(/^v/, '').replace(/[.,;:)\]]+$/, '');
  const v = semver.valid(t);
  if (v) return new semver.SemVer(v);
  return semver.coerce(t);
}

interface Candidate {
  line: number;
  level: number;
  version: semver.SemVer;
}

/**
 * CONTRACT: changelog text for versions in (from, to], found in the new package folder
 * (CHANGELOG/HISTORY/CHANGES/RELEASES/NEWS .md/.rst/.txt, any case). Returns null when none.
 * Falls back to the whole file (capped ~30K tokens) when version headings cannot be parsed.
 */
export async function extractChangelog(pkgDir: string, from: string, to: string): Promise<string | null> {
  let names: string[];
  try {
    names = await fs.readdir(pkgDir);
  } catch {
    return null;
  }
  const found = names
    .filter((n) => CHANGELOG_NAME.test(n))
    .sort((a, b) => {
      const ra = CHANGELOG_RANK.findIndex((r) => a.toLowerCase().startsWith(r));
      const rb = CHANGELOG_RANK.findIndex((r) => b.toLowerCase().startsWith(r));
      const ma = /\.md$/i.test(a) ? 0 : 1;
      const mb = /\.md$/i.test(b) ? 0 : 1;
      return ra - rb || ma - mb || (a < b ? -1 : 1);
    });
  if (!found.length) return null;
  let text: string;
  try {
    text = await fs.readFile(path.join(pkgDir, found[0]), 'utf8');
  } catch {
    return null;
  }
  const lines = text.split('\n').map((l) => l.replace(/\r$/, ''));
  const lo = toVersion(from);
  const hi = toVersion(to);

  const cands: Candidate[] = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let heading: string | null = null;
    let level = 0;
    let m: RegExpMatchArray | null;
    if ((m = l.match(/^(#{1,4})\s+(.*)$/))) {
      heading = m[2];
      level = m[1].length;
    } else if (
      l.trim() && !/^[\s\-*>+=~^#]/.test(l) && i + 1 < lines.length && /^(=+|-+|~+|\^+)\s*$/.test(lines[i + 1]) && lines[i + 1].trim().length >= 3
    ) {
      heading = l;
      level = 0;
    } else if (/^\[?v?\d+\.\d+(?:\.\d+)?[\w.+-]*\]?\s+(?:\/|-|–|—|\()\s*\d{4}[-/.]\d/.test(l)) {
      heading = l;
      level = 0;
    }
    if (heading === null) continue;
    const vm = heading.match(VERSION_RE);
    if (!vm) continue;
    const version = toVersion(vm[1]);
    if (!version) continue;
    cands.push({ line: i, level, version });
  }

  const cap = (s: string) => capText(s, CHANGELOG_CAP_TOKENS);
  if (!cands.length || !lo || !hi) return cap(text);

  // keep only the dominant heading level so sub-headings that mention versions do not split sections
  const freq = new Map<number, number>();
  for (const c of cands) freq.set(c.level, (freq.get(c.level) ?? 0) + 1);
  const mode = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
  const heads = cands.filter((c) => c.level <= Math.max(mode, 0) || c.level === 0);
  const picked: string[] = [];
  for (let k = 0; k < heads.length; k++) {
    const h = heads[k];
    if (!(semver.gt(h.version, lo) && semver.lte(h.version, hi))) continue;
    const end = k + 1 < heads.length ? heads[k + 1].line : lines.length;
    picked.push(lines.slice(h.line, end).join('\n').trimEnd());
  }
  if (!picked.length) return null;
  return cap(picked.join('\n\n'));
}
