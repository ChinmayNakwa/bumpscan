import fs from 'node:fs/promises';
import path from 'node:path';
import { fetchPkg } from '../fetch/fetcher.js';
import { callSavant } from '../llm/savant.js';
import { estimateTokens, extractChangelog, importNames, importsAny } from '../pack/packer.js';
import { resolveNpmTree } from '../resolve/npm.js';
import { mapLimit } from '../util/run.js';

const SRC_EXT = /\.(?:[cm]?[jt]sx?|vue|svelte|py)$/;
const CONFIG_FILE =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|\.eslintrc[^/]*|[^/]*\.config\.[cm]?[jt]s|jest\.config[^/]*|babel\.config[^/]*|\.babelrc|webpack[^/]*|vite[^/]*|pyproject\.toml|requirements[^/]*\.txt|setup\.py)$/;
const SKIP_DIR = new Set(['node_modules', '.git', 'dist', 'build', 'coverage', '.next', 'out', '__pycache__', '.venv', 'vendor']);
const MAX_FILE_BYTES = 200_000;

export interface RepoFile {
  rel: string;
  text: string;
}

export async function listRepoFiles(root: string): Promise<RepoFile[]> {
  const out: RepoFile[] = [];
  async function walk(dir: string) {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (e.isSymbolicLink()) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIR.has(e.name)) await walk(abs);
      } else if (e.isFile()) {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        if (!SRC_EXT.test(rel) && !CONFIG_FILE.test(rel)) continue;
        const st = await fs.stat(abs);
        if (st.size > MAX_FILE_BYTES) continue;
        out.push({ rel, text: await fs.readFile(abs, 'utf8') });
      }
    }
  }
  await walk(root);
  return out.sort((a, b) => a.rel.localeCompare(b.rel));
}

export interface BaselineInput {
  caseId: string;
  eco: 'npm' | 'pypi';
  pkg: string;
  from: string;
  to: string;
  repoDir: string;
}

export interface BaselineOutput {
  predicted: string[];
  /** line citations (1-based, base commit); files without lines get no hunk credit */
  cites: { path: string; start: number; end: number }[];
  tokens: number;
  latencyMs: number;
  notes: string[];
}

async function newPkgDir(i: BaselineInput): Promise<string> {
  if (i.eco !== 'npm') throw new Error('baselines only support npm for now');
  const tree = await resolveNpmTree(i.pkg, i.to);
  return fetchPkg(tree.root);
}

// ---------- b2: changelog + grep ----------

const STOP = new Set(
  `the and for with that this from have has had not are was were will would can could should may might also but you your use used using when then than into out all any new old now only one two more most some such these those its it's their there here which what where while about after before above below over under between each other both either neither just like see see also add added adds fix fixed fixes remove removed removes update updated updates change changed changes support supports supported default defaults breaking deprecated deprecate version versions release released major minor patch node module modules function functions method methods option options value values true false null undefined return returns returned call calls called error errors object objects string number array type types class instance example note notes issue issues pull request requests thanks via now no longer instead make makes made allow allows allowed require required requires import imports export exports const let var async await promise callback callbacks file files path name names data code test tests docs documentation readme feature features bug bugs performance internal behavior behaviour api apis`
    .split(/\s+/),
);

export function extractIdentifiers(changelog: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    for (const tok of raw.split(/[^A-Za-z0-9_$]+/)) {
      if (tok.length < 3 || /^\d+$/.test(tok)) continue;
      if (STOP.has(tok.toLowerCase())) continue;
      found.add(tok);
    }
  };
  for (const m of changelog.matchAll(/`([^`\n]+)`/g)) add(m[1]);
  for (const m of changelog.matchAll(/\b([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+)\s*\(?\)?/g)) add(m[1]);
  for (const m of changelog.matchAll(/\b([A-Za-z_$][\w$]*)\(\)/g)) add(m[1]);
  return [...found].sort();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\$]/g, '\\$&');

export function containsIdentifier(text: string, ids: string[]): boolean {
  return ids.some((id) => new RegExp(`(?<![\\w$])${escapeRe(id)}(?![\\w$])`).test(text));
}

/** 1-based lines of `text` containing any of the identifiers (the grep hits). */
export function grepLines(text: string, ids: string[]): number[] {
  const re = new RegExp(`(?<![\\w$])(?:${ids.map(escapeRe).join('|')})(?![\\w$])`);
  const out: number[] = [];
  if (!ids.length) return out;
  text.split('\n').forEach((l, k) => {
    if (re.test(l)) out.push(k + 1);
  });
  return out;
}

export async function runB2(i: BaselineInput): Promise<BaselineOutput> {
  const t0 = Date.now();
  const dir = await newPkgDir(i);
  const log = (await extractChangelog(dir, i.from, i.to)) ?? '';
  const ids = extractIdentifiers(log);
  const names = await importNames(i.eco, i.pkg, dir);
  const files = await listRepoFiles(i.repoDir);
  const predicted = files
    .filter((f) => importsAny(f.text, names) && containsIdentifier(f.text, ids))
    .map((f) => f.rel);
  const cites = files
    .filter((f) => predicted.includes(f.rel))
    .flatMap((f) => grepLines(f.text, ids).map((n) => ({ path: f.rel, start: n, end: n })));
  return { predicted, cites, tokens: 0, latencyMs: Date.now() - t0, notes: [`${ids.length} identifiers`] };
}

// ---------- b1: same model, small context ----------

const B1_SYSTEM =
  'You review one source file of a repository for a dependency upgrade. Using only the changelog and the file shown, decide whether this file must change for the upgrade to work. Be strict: answer affected=true only if the file uses an API, option or behavior the changelog says was removed or changed.';
const B1_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['affected', 'lines', 'reason'],
  properties: {
    affected: { type: 'boolean' },
    lines: { type: 'array', items: { type: 'integer' } },
    reason: { type: 'string' },
  },
};
const CHANGELOG_CAP_TOKENS = 30_000;

const numbered = (text: string) =>
  text
    .split('\n')
    .map((l, k) => `${k + 1}| ${l}`)
    .join('\n');

export function pickB1Candidates(files: RepoFile[], names: string[], cap = 80): RepoFile[] {
  const imp = files.filter((f) => importsAny(f.text, names));
  const impSet = new Set(imp.map((f) => f.rel));
  const cfg = files.filter((f) => !impSet.has(f.rel) && CONFIG_FILE.test(f.rel));
  return [...imp, ...cfg].slice(0, cap);
}

export async function runB1(i: BaselineInput, concurrency = 4): Promise<BaselineOutput> {
  const t0 = Date.now();
  const dir = await newPkgDir(i);
  let log = (await extractChangelog(dir, i.from, i.to)) ?? '(no changelog found in the package)';
  if (estimateTokens(log) > CHANGELOG_CAP_TOKENS) log = log.slice(0, Math.floor(CHANGELOG_CAP_TOKENS * 3.6));
  const names = await importNames(i.eco, i.pkg, dir);
  const cands = pickB1Candidates(await listRepoFiles(i.repoDir), names);
  let tokens = 0;
  const notes: string[] = [`${cands.length} candidate files`];
  const res = await mapLimit(cands, concurrency, async (f) => {
    const prefix = `Upgrade: ${i.pkg} ${i.from} -> ${i.to}\n\n<changelog>\n${log}\n</changelog>\n\n<file path="${f.rel}">\n${numbered(f.text)}\n</file>`;
    tokens += estimateTokens(prefix);
    try {
      const r = await callSavant<{ affected: boolean; lines: number[]; reason: string }>({
        label: `b1:${f.rel}`,
        system: B1_SYSTEM,
        prefix,
        task: `Does ${f.rel} need changes to work with ${i.pkg} ${i.to} (upgrading from ${i.from})? Cite line numbers.`,
        schemaName: 'b1_file_check',
        schema: B1_SCHEMA,
        cacheKey: `b1-${i.caseId}`,
        effort: 'low',
      });
      if (!r.data.affected) return null;
      const lines = (r.data.lines ?? []).filter((n) => Number.isInteger(n) && n >= 1);
      return { rel: f.rel, lines };
    } catch (e) {
      notes.push(`${f.rel}: ${(e as Error).message.split('\n')[0]}`);
      return null;
    }
  });
  const hits = res.filter((x): x is { rel: string; lines: number[] } => !!x);
  return {
    predicted: hits.map((h) => h.rel),
    cites: hits.flatMap((h) => h.lines.map((n) => ({ path: h.rel, start: n, end: n }))),
    tokens,
    latencyMs: Date.now() - t0,
    notes: notes.slice(0, 10),
  };
}
