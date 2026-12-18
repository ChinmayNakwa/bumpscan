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
import { computeReachable, riskyContent } from './reach.js';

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
  /**
   * Registry/manifest flags. pack() APPENDS `unreviewed-code:<n>` entries for the target (new version)
   * and for added deps when some code that can run could not be shown in full; callers share this array
   * with the report, so the verdict sees them.
   */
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
/** a library file over LIB_TRUNCATE_TOKENS keeps this many tokens at its head and tail */
const LIB_HEAD_TOKENS = 14_000;
const LIB_TAIL_TOKENS = 6_000;
const MAX_RAW_BYTES = 1_500_000;
/** files over MAX_RAW_BYTES are read as head + tail of this many bytes (never silently skipped) */
const PARTIAL_BYTES = 200_000;
/** beyond this size a file is only recorded in `excluded` */
const MAX_PARTIAL_FILE_BYTES = 200_000_000;
/** at most this many unreachable skip-dir files per folder are content-scanned / kept as risky */
const MAX_SKIP_SCAN = 5000;
const MAX_RISKY_KEPT = 40;
/** individual `lib-skip-dir` excluded records per package (the rest is aggregated) */
const MAX_SKIP_RECORDS = 25;
/** priority of risky-looking skipped files and importable-but-test-dir PyPI modules: dropped first */
const HIDDEN_PRIORITY = 55;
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

type LibClass = 'keep' | 'skip-dir' | 'drop';

/**
 * keep: shown to the model; skip-dir: only excluded because it sits in a test/docs/example or dot
 * directory (a candidate for the reachability and risky-content rescue); drop: noise (binary,
 * lockfile, license/readme, docs) that is never packed unless something can load it.
 */
function libClass(rel: string): LibClass {
  const segs = rel.split('/');
  const base = segs[segs.length - 1];
  const lower = base.toLowerCase();
  // always keep list
  if (base === 'package.json' || base === 'binding.gyp' || lower.endsWith('.gyp') || lower.endsWith('.gypi')) return 'keep';
  if (base === 'setup.py' || base === 'pyproject.toml' || lower.endsWith('.pth')) return 'keep';
  const distInfo = segs.find((s) => s.endsWith('.dist-info') || s.endsWith('.egg-info'));
  if (distInfo) return segs.length >= 2 && segs[segs.length - 2] === distInfo && DISTINFO_KEEP.has(base) ? 'keep' : 'drop';
  if (base === 'PKG-INFO') return 'keep';
  if (lower.endsWith('.d.ts') || lower.endsWith('.d.mts') || lower.endsWith('.d.cts')) {
    return segs.slice(0, -1).some((s) => LIB_SKIP_DIRS.has(s)) ? 'drop' : 'keep';
  }
  if (isBinaryExt(rel)) return 'drop';
  if (LOCKFILES.has(base)) return 'drop';
  if (/^(licen[sc]e|licen[sc]es|notice|copying|authors|contributors|patents|readme|changelog|changes|history)(\..*)?$/i.test(base)) return 'drop';
  if (/\.(md|markdown|mdx|txt|rst|snap|log)$/i.test(base)) return 'drop';
  if (/^\.(npmignore|gitignore|editorconfig|travis\.yml|eslintrc.*|prettierrc.*|npmrc|gitattributes)$/i.test(base)) return 'drop';
  for (const s of segs.slice(0, -1)) {
    if (LIB_SKIP_DIRS.has(s) || (s.startsWith('.') && s.length > 1)) return 'skip-dir';
  }
  return 'keep';
}

const normExt = (rel: string) =>
  rel.replace(/\.d\.[mc]ts$/, '.d.ts').replace(/\.[mc]js$/, '.js');

/**
 * Drop duplicate builds, d.mts/d.cts twins and *.min.js twins. Files in `protect` (the reachable
 * set: anything the manifest or an install script points at) are never dropped.
 */
export function dedupeBuilds(files: string[], protect?: ReadonlySet<string>): string[] {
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
  return files.filter((f) => !drop.has(f) || protect?.has(f));
}

/** A library file as read from disk (possibly only head + tail of a very large file). */
export interface LibFile {
  /** the whole text, or only the head when `partial` is set */
  text: string;
  flags: string[];
  /** can run when the package is installed/imported (npm reachability), or is risky-looking */
  important: boolean;
  /** priority override (default: the section's normal priority) */
  prio?: number;
  /** file over MAX_RAW_BYTES: `text` is its head, `tail` the end */
  partial?: { tail: string; tailStartLine: number; totalLines: number; totalTokens: number };
}

export interface LibRead {
  files: Map<string, LibFile>;
  /** unreachable, non-risky files skipped because of a test/docs/example/dot directory */
  skipDir: { rel: string; tokens: number }[];
  /** risky files that did not fit under MAX_RISKY_KEPT */
  riskyOverflow: number;
  /** reachable files that cannot be shown (binary extension, NUL bytes, too large) */
  unseen: { rel: string; tokens: number }[];
  /** source files in nested node_modules / __pycache__ inside the package (not packed) */
  bundled: number;
}

const SCAN_EXT = new Set([...SOURCE_EXT, '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd']);

async function countNewlines(abs: string): Promise<number> {
  const fh = await fs.open(abs, 'r');
  try {
    const buf = Buffer.alloc(1 << 20);
    let n = 0;
    let pos = 0;
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      for (let i = 0; i < bytesRead; i++) if (buf[i] === 10) n++;
      pos += bytesRead;
    }
    return n;
  } finally {
    await fh.close();
  }
}

type FileRead = { file: Omit<LibFile, 'important' | 'prio' | 'flags'> & { flags: string[] } } | { skip: 'binary' | 'too-large' };

/** Reads a whole file, or head + tail of a file over MAX_RAW_BYTES (with its original line numbers). */
async function readLibFile(abs: string): Promise<FileRead> {
  if (isBinaryExt(abs)) return { skip: 'binary' };
  let st;
  try {
    st = await fs.stat(abs);
  } catch {
    return { skip: 'binary' };
  }
  if (!st.isFile()) return { skip: 'binary' };
  if (st.size <= MAX_RAW_BYTES) {
    const buf = await fs.readFile(abs);
    if (hasNul(buf)) return { skip: 'binary' };
    return { file: { text: buf.toString('utf8'), flags: [] } };
  }
  if (st.size > MAX_PARTIAL_FILE_BYTES) return { skip: 'too-large' };
  const fh = await fs.open(abs, 'r');
  let head: Buffer, tail: Buffer;
  try {
    head = Buffer.alloc(PARTIAL_BYTES);
    tail = Buffer.alloc(PARTIAL_BYTES);
    const h = await fh.read(head, 0, PARTIAL_BYTES, 0);
    const t = await fh.read(tail, 0, PARTIAL_BYTES, st.size - PARTIAL_BYTES);
    head = head.subarray(0, h.bytesRead);
    tail = tail.subarray(0, t.bytesRead);
  } finally {
    await fh.close();
  }
  if (hasNul(head)) return { skip: 'binary' };
  const newlines = await countNewlines(abs);
  const last = tail.length ? tail[tail.length - 1] : 10;
  const totalLines = newlines + (last === 10 ? 0 : 1);
  let headText = head.toString('utf8');
  const hc = headText.lastIndexOf('\n');
  if (hc > 0) headText = headText.slice(0, hc);
  let tailText = tail.toString('utf8');
  const tc = tailText.indexOf('\n');
  if (tc >= 0 && tc < tailText.length - 1) tailText = tailText.slice(tc + 1);
  const tailLines = splitLines(tailText).length;
  return {
    file: {
      text: headText,
      flags: ['too-large'],
      partial: { tail: tailText, tailStartLine: Math.max(1, totalLines - tailLines + 1), totalLines, totalTokens: Math.ceil(st.size / 3.6) },
    },
  };
}

/**
 * Read a library folder: files that are shown to the model (rel -> LibFile) and what was skipped.
 * Kept: everything libClass keeps, plus every file that can run (reachability, see reach.ts) even
 * under test/docs/dot dirs, plus unreachable skip-dir source files whose content looks risky.
 * Files over MAX_RAW_BYTES are kept as head + tail, never silently dropped.
 */
export async function readLibDirEx(dir: string, eco: Ecosystem = 'npm'): Promise<LibRead> {
  const all = await walk(dir, (n) => n === 'node_modules' || n === '__pycache__');
  const nested = await walk(dir, () => false);
  const bundled = nested.filter((rel) => {
    const segs = rel.split('/');
    if (segs.slice(0, -1).includes('node_modules')) return SOURCE_EXT.has(path.posix.extname(rel).toLowerCase());
    return segs.slice(0, -1).includes('__pycache__') && rel.endsWith('.pyc');
  }).length;
  const reach = await computeReachable(dir, eco, all);
  const cls = new Map(all.map((rel) => [rel, libClass(rel)] as const));
  const isReach = (rel: string) => reach.has(rel) && !isBinaryExt(rel);
  const keepList = all.filter((rel) => cls.get(rel) === 'keep' || isReach(rel));
  const kept = dedupeBuilds(keepList, reach);

  const files = new Map<string, LibFile>();
  const unseen: LibRead['unseen'] = [];
  const unseenTokens = async (rel: string) => {
    try {
      return Math.ceil((await fs.stat(path.join(dir, rel))).size / 3.6);
    } catch {
      return 0;
    }
  };
  // reachable files that can execute but are never shown (binary extension)
  for (const rel of all) if (reach.has(rel) && isBinaryExt(rel)) unseen.push({ rel, tokens: await unseenTokens(rel) });
  for (const rel of kept) {
    const r = await readLibFile(path.join(dir, rel));
    if ('skip' in r) {
      if (reach.has(rel)) unseen.push({ rel, tokens: await unseenTokens(rel) });
      continue;
    }
    const c = cls.get(rel)!;
    const hidden = c !== 'keep';
    const f: LibFile = { ...r.file, important: reach.has(rel) };
    // PyPI: every .py is importable, but one in a tests dir is rarely what runs: show it, drop it first
    if (eco === 'pypi' && hidden) {
      f.important = false;
      f.prio = HIDDEN_PRIORITY;
    }
    files.set(rel, f);
  }

  const skipDir: LibRead['skipDir'] = [];
  let riskyKept = 0;
  let riskyOverflow = 0;
  let scanned = 0;
  for (const rel of all) {
    if (cls.get(rel) !== 'skip-dir' || isReach(rel)) continue;
    const abs = path.join(dir, rel);
    let tokens = 0;
    if (SCAN_EXT.has(path.posix.extname(rel).toLowerCase()) && scanned++ < MAX_SKIP_SCAN) {
      const r = await readText(abs, MAX_RAW_BYTES);
      if ('text' in r) {
        tokens = estimateTokens(r.text);
        const hit = riskyContent(r.text);
        if (hit) {
          if (riskyKept < MAX_RISKY_KEPT) {
            riskyKept++;
            files.set(rel, { text: r.text, flags: ['skipped-dir-risky'], important: true, prio: HIDDEN_PRIORITY });
            continue;
          }
          riskyOverflow++;
        }
      }
    } else {
      try {
        tokens = Math.ceil((await fs.stat(abs)).size / 3.6);
      } catch {
        /* ignore */
      }
    }
    skipDir.push({ rel, tokens });
  }
  return { files, skipDir, riskyOverflow, unseen, bundled };
}

/** Read a library folder with all lib filters applied: rel -> raw text (head only for huge files). */
export async function readLibDir(dir: string, eco: Ecosystem = 'npm'): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const [rel, f] of (await readLibDirEx(dir, eco)).files) out.set(rel, f.text);
  return out;
}

// ---------------------------------------------------------------------------
// rendering

interface Cand extends PackedFile {
  rawTokens: number;
}

interface Truncated {
  text: string;
  lineNumbers: number[];
  totalLines: number;
  omittedTokens: number;
}

const countChar = (s: string, ch: string, end = s.length) => {
  let n = 0;
  for (let i = s.indexOf(ch); i >= 0 && i < end; i = s.indexOf(ch, i + 1)) n++;
  return n;
};

/**
 * Head + tail excerpt with a marker in between. `head` and `tail` are text of the same file;
 * `tailStartLine` is the original (1-based) line number of the first line of `tail`. The tail keeps
 * its ORIGINAL line numbers (see PackedFile.lineNumbers). Falls back to head only when the two
 * excerpts would touch (e.g. a single huge minified line).
 */
function headTail(head: string, tail: string, tailStartLine: number, totalLines: number, totalTokens: number): Truncated {
  const headChars = Math.floor(LIB_HEAD_TOKENS * 3.6);
  const tailChars = Math.floor(LIB_TAIL_TOKENS * 3.6);
  let h = head;
  if (h.length > headChars) {
    let cut = h.lastIndexOf('\n', headChars);
    if (cut < headChars / 2) cut = headChars;
    h = h.slice(0, cut);
  }
  let t = tail;
  let startLine = tailStartLine;
  if (t.length > tailChars) {
    const removed = t.length - tailChars;
    startLine += countChar(t, '\n', removed);
    const atLineStart = t[removed - 1] === '\n';
    t = t.slice(removed);
    if (!atLineStart) {
      const nl = t.indexOf('\n');
      if (nl >= 0 && nl < t.length - 1) {
        t = t.slice(nl + 1);
        startLine += 1;
      }
    }
  }
  const hLines = splitLines(h);
  let tLines = t ? splitLines(t) : [];
  if (startLine <= hLines.length) tLines = [];
  const omittedTokens = Math.max(1, totalTokens - estimateTokens(h) - estimateTokens(tLines.join('\n')));
  const marker = `[bumpscan: truncated ${omittedTokens} tokens]`;
  const lineNumbers = [...hLines.map((_, i) => i + 1), 0, ...tLines.map((_, i) => startLine + i)];
  return { text: [...hLines, marker, ...tLines].join('\n'), lineNumbers, totalLines, omittedTokens };
}

function truncateText(text: string): Truncated | null {
  const tokens = estimateTokens(text);
  if (tokens <= LIB_TRUNCATE_TOKENS) return null;
  return headTail(text, text, 1, splitLines(text).length, tokens);
}

function renderBlock(f: { path: string; section: SectionKind; text: string; lines: number; flags: string[]; lineNumbers?: number[] }): string {
  const lines = splitLines(f.text);
  const flagAttr = f.flags.length ? ` flags="${f.flags.join(',')}"` : '';
  const body = lines
    .map((l, i) => {
      const n = f.lineNumbers ? f.lineNumbers[i] : i + 1;
      return n === 0 ? l : `${n}| ${l}`;
    })
    .join('\n');
  return `<file path="${f.path}" section="${f.section}" lines="${f.lines}"${flagAttr}>\n${body}\n</file>`;
}

function makeFile(
  section: SectionKind,
  ctxPath: string,
  rawText: string,
  priority: number,
  opts: { lib: boolean; extraFlags?: string[]; importsTarget?: boolean; partial?: LibFile['partial'] },
): PackedFile {
  let text = rawText;
  const flags = [...(opts.extraFlags ?? [])];
  flags.push(...analyzeFlags(ctxPath, rawText));
  let lineNumbers: number[] | undefined;
  let lines = 0;
  if (opts.lib) {
    const p = opts.partial;
    const t = p ? headTail(rawText, p.tail, p.tailStartLine, p.totalLines, p.totalTokens) : truncateText(rawText);
    if (t) {
      text = t.text;
      lineNumbers = t.lineNumbers;
      lines = t.totalLines;
      flags.push('truncated');
    }
  }
  if (!lineNumbers) lines = splitLines(text).length;
  const f: PackedFile = { section, path: ctxPath, text, lines, tokens: 0, flags, priority };
  if (lineNumbers) f.lineNumbers = lineNumbers;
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

const SECRET_RES = [
  /^\.env$/, /^\.env\.(?!(example|sample|template)$).+/, /\.(pem|key|p12|pfx|jks|keystore|tfvars|secret)$/,
  /^id_(rsa|ed25519|ecdsa|dsa)(?!.*\.pub$)/, /^\.(npmrc|pypirc|netrc|git-credentials|htpasswd)$/,
  /^credentials\.json$/, /^service-account.*\.json$/, /^secrets\.(json|ya?ml|toml|ini|env|txt|cfg|conf)$/,
];

/** hard, always-on: files that likely hold credentials are never read or sent (user repo only) */
export function isSecretFile(name: string): boolean {
  const b = name.toLowerCase();
  return SECRET_RES.some((r) => r.test(b));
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
  /** `up`: for ancestor .gitignore files, posix path from that ancestor down to repoDir */
  type Ig = { base: string; ig: Ignore; up?: string };

  const ignored = (stack: Ig[], rel: string, isDir: boolean): boolean => {
    for (const { base, ig, up } of stack) {
      const sub = up !== undefined ? `${up}/${rel}` : base ? rel.slice(base.length + 1) : rel;
      if (!sub || sub.startsWith('..')) continue;
      if (ig.ignores(isDir ? `${sub}/` : sub)) return true;
    }
    return false;
  };

  /** .gitignore files above repoDir, from the git root down (empty when not inside a git repo) */
  async function ancestorIgnores(start: string): Promise<Ig[]> {
    const root = path.resolve(start);
    const chain: string[] = [];
    let gitRoot: string | null = null;
    let probe = root;
    for (;;) {
      if (probe !== root) chain.push(probe);
      try {
        await fs.stat(path.join(probe, '.git'));
        gitRoot = probe;
        break;
      } catch {
        /* keep climbing */
      }
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    if (!gitRoot || gitRoot === root) return [];
    const out: Ig[] = [];
    for (const anc of chain.reverse()) {
      try {
        const ig = ignore().add(await fs.readFile(path.join(anc, '.gitignore'), 'utf8'));
        out.push({ base: '', ig, up: path.relative(anc, root).replace(/\\/g, '/') });
      } catch {
        /* no or unreadable .gitignore */
      }
    }
    return out;
  }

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
      if (isSecretFile(e.name)) {
        excluded.push({ path: ctxPath, reason: 'secret', tokens: 0 });
        continue;
      }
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
      // the user's own code outranks changed-dep files (60/70): trim deps before the user's repo
      let priority = 75;
      if (imports) priority = 95;
      else if (isManifest(r)) priority = 92;
      else if (isTestOrDoc(r)) priority = 65;
      files.push(makeFile('repo', ctxPath, res.text, priority, { lib: false, importsTarget: imports }));
    }
  }
  await rec(repoDir, '', await ancestorIgnores(repoDir));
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

/** which files of one package are "can run / risky" and which of them were only partly shown */
interface Track {
  key: string;
  important: Set<string>;
  partial: Set<string>;
  overflow: number;
}

interface LibCollect {
  eco: Ecosystem;
  excluded: ExcludedFile[];
  extraFlags?: string[];
  /** only for the new side of the upgraded package and for added deps */
  track?: Track;
}

const DEP_TEST_DIRS = new Set(['tests', 'test', '__tests__']);
const DEP_SECTIONS = new Set<SectionKind>(['dep-changed-old', 'dep-changed-new', 'dep-new']);

/**
 * Test dirs of a transitive dependency that are safe to leave out of the context: directories named
 * tests/test/__tests__ whose files nothing reaches (not `important`) and that no kept file of the
 * package imports (cheap text heuristic, errs on keeping). Returns dirRel -> files inside.
 */
function skippableTestDirs(read: LibRead): Map<string, string[]> {
  const dirs = new Map<string, string[]>();
  const kept: string[] = [];
  const testDirOf = (rel: string) => {
    const segs = rel.split('/').slice(0, -1);
    const i = segs.findIndex((x) => DEP_TEST_DIRS.has(x.toLowerCase()));
    return i < 0 ? null : segs.slice(0, i + 1).join('/');
  };
  const blocked = new Set<string>();
  for (const [rel, f] of read.files) {
    const d = testDirOf(rel);
    if (d === null) kept.push(rel);
    else if (f.important) blocked.add(d);
    else (dirs.get(d) ?? dirs.set(d, []).get(d)!).push(rel);
  }
  for (const d of blocked) dirs.delete(d);
  for (const d of [...dirs.keys()]) {
    const name = escRe(d.split('/').pop()!);
    const re = new RegExp(
      `(?:\\bfrom\\s+[\\w.]*\\.?${name}\\b|\\bimport\\s+[\\w.]*\\.?${name}\\b|\\bfrom\\s+[\\w.]+\\s+import\\s+[^\\n]*\\b${name}\\b|(?:require\\(|\\bfrom\\s*|import\\()\\s*['"][^'"]*\\/${name}(?:\\/|['"]))`,
      'i',
    );
    if (kept.some((k) => re.test(read.files.get(k)!.text))) dirs.delete(d);
  }
  return dirs;
}

const skipDirLabel = (n: number) => `(${n} files in test/docs/examples dirs)`;

function collectLib(
  read: LibRead,
  prefix: string,
  section: SectionKind,
  prio: (rel: string) => number,
  c: LibCollect,
  out: PackedFile[],
  keep: (rel: string, f: LibFile) => boolean,
) {
  let testSkip: Map<string, string[]> | undefined;
  if (DEP_SECTIONS.has(section) && !c.extraFlags?.includes(COMPANION_FLAG)) {
    testSkip = skippableTestDirs(read);
    for (const [d, rels] of testSkip) {
      let tokens = 0;
      for (const r of rels) {
        const f = read.files.get(r)!;
        tokens += f.partial ? f.partial.totalTokens : estimateTokens(f.text);
      }
      c.excluded.push({ path: `${prefix}/${d}/`, reason: 'dependency-tests', tokens });
    }
  }
  const skippedFile = new Set([...(testSkip?.values() ?? [])].flat());
  for (const [rel, f] of read.files) {
    if (skippedFile.has(rel) || !keep(rel, f)) continue;
    const ctxPath = `${prefix}/${rel}`;
    const file = makeFile(section, ctxPath, f.text, f.prio ?? prio(rel), {
      lib: true,
      extraFlags: [...(c.extraFlags ?? []), ...f.flags],
      partial: f.partial,
    });
    out.push(file);
    if (f.partial) {
      c.excluded.push({ path: ctxPath, reason: 'too-large-partial', tokens: Math.max(0, f.partial.totalTokens - estimateTokens(file.text)) });
      c.track?.partial.add(ctxPath);
    }
    if (f.important) c.track?.important.add(ctxPath);
  }
  if (c.track) c.track.overflow += read.riskyOverflow;
  for (const u of read.unseen) {
    const ctxPath = `${prefix}/${u.rel}`;
    c.excluded.push({ path: ctxPath, reason: 'binary', tokens: u.tokens });
    c.track?.partial.add(ctxPath);
  }
  if (read.bundled) {
    c.excluded.push({ path: `${prefix}/(bundled node_modules: ${read.bundled} files)`, reason: 'lib-skip-dir', tokens: 0 });
    if (c.track) c.track.overflow += read.bundled;
  }
  // skipped test/docs/example/dot-dir files: individual records for tracked packages, else one aggregate
  const n = read.skipDir.length;
  if (!n) return;
  const individual = c.track ? Math.min(n, MAX_SKIP_RECORDS) : 0;
  for (const s of read.skipDir.slice(0, individual)) c.excluded.push({ path: `${prefix}/${s.rel}`, reason: 'lib-skip-dir', tokens: s.tokens });
  if (n > individual) c.excluded.push({ path: `${prefix}/${skipDirLabel(n - individual)}`, reason: 'lib-skip-dir', tokens: 0 });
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
  c: LibCollect,
) {
  const [oldRead, newRead, entries] = await Promise.all([readLibDirEx(oldDir, c.eco), readLibDirEx(newDir, c.eco), entryFiles(newDir)]);
  const sig = (f: LibFile | undefined) => (f ? (f.partial ? `${f.text}\u0000${f.partial.tail}\u0000${f.partial.totalLines}` : f.text) : undefined);
  collectLib(newRead, newPrefix, newSection, (rel) => newPrio(rel, entries), c, out, (rel, f) => {
    if (newSection === 'dep-changed-new' && !fullOld && sig(oldRead.files.get(rel)) === sig(f)) return false;
    return true;
  });
  collectLib(oldRead, oldPrefix, oldSection, () => oldPrio, { ...c, track: undefined }, out, (rel, f) => fullOld || sig(newRead.files.get(rel)) !== sig(f));
}

export async function pack(input: PackInput): Promise<PackedContext> {
  const maxTokens = input.maxTokens ?? 3_400_000;
  const fullOld = !!input.fullOld;
  const { target } = input;
  const all: PackedFile[] = [];
  const libExcluded: ExcludedFile[] = [];
  const eco = target.eco;
  const tracks: Track[] = [];
  const newTrack = (key: string): Track => {
    const t: Track = { key, important: new Set(), partial: new Set(), overflow: 0 };
    tracks.push(t);
    return t;
  };

  // main package: new = everything, old = only differing files (unless fullOld)
  await diffSections(
    input.oldDir, input.newDir, `old/${target.name}`, `new/${target.name}`, 'lib-old', 'lib-new', 75,
    (rel, entries) => (isEntryLike(rel, entries) ? 90 : 80), fullOld, all,
    { eco, excluded: libExcluded, track: newTrack(`${target.name}@${target.to}`) },
  );

  for (const c of input.changed) {
    await diffSections(
      c.oldDir, c.newDir, `depold/${c.name}@${c.oldVersion}`, `depnew/${c.name}@${c.newVersion}`,
      'dep-changed-old', 'dep-changed-new', c.companion ? 72 : 60, () => (c.companion ? 72 : 60), fullOld, all,
      { eco, excluded: libExcluded, extraFlags: c.companion ? [COMPANION_FLAG] : undefined },
    );
  }
  for (const a of input.added) {
    const read = await readLibDirEx(a.dir, eco);
    collectLib(
      read, `dep/${a.name}@${a.version}`, 'dep-new', () => (a.companion ? 72 : 70),
      { eco, excluded: libExcluded, extraFlags: a.companion ? [COMPANION_FLAG] : undefined, track: a.companion ? undefined : newTrack(`${a.name}@${a.version}`) },
      all, () => true,
    );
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
  const excluded: ExcludedFile[] = [...libExcluded, ...repo.excluded];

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

  // code that can run (or looks risky) but could not be shown in full: too-large head+tail, or dropped by the budget
  const keptPaths = new Set(kept.map((f) => f.path));
  for (const t of tracks) {
    const unseen = new Set<string>(t.partial);
    for (const p of t.important) if (!keptPaths.has(p)) unseen.add(p);
    const n = unseen.size + t.overflow;
    if (!n) continue;
    const at = t.key.lastIndexOf('@');
    const name = t.key.slice(0, at);
    const version = t.key.slice(at + 1);
    let pf = input.flags.find((x) => x.name === name && x.version === version);
    if (!pf) input.flags.push((pf = { name, version, flags: [] }));
    pf.flags.push(`unreviewed-code:${n}`);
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
