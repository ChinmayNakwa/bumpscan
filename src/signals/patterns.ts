/**
 * Deterministic supply-chain code-pattern signals.
 *
 * Files are only ever read as text (never required, imported or executed). A rule counts only when it
 * is NEWLY introduced: it matches in a file of the new version but not in the same relative path of the
 * old version (a new file counts as new; a first release makes everything new).
 *
 * Nothing here is sent to the LLM, so recorded runs keep replaying.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import type { Signal, SignalLevel } from './types.js';

export interface PatternInput {
  pkg: string;
  version: string;
  oldDir?: string;
  newDir: string;
  /** how report paths look, e.g. "new/chalkk/" */
  pathPrefix: string;
}

interface Rule {
  id: string;
  title: string;
  level: SignalLevel;
  /** tested per line of each scanned file (comment-only lines are skipped) */
  test: RegExp | ((line: string) => boolean);
}

const RE_B64 = /(Buffer\.from\([^)]*['"]base64['"]|\batob\s*\(|\bb64decode\s*\(|base64\s+(-d|--decode)|base64\.decode)/;
const RE_EXEC = /(\beval\s*\(|\bnew\s+Function\s*\(|\bFunction\s*\(|\bexec(Sync)?\s*\(|\bspawn(Sync)?\s*\(|child_process|\bos\.system\b|\bsubprocess\b|\bexec\s*\(|\|\s*(ba)?sh\b)/;

/*
 * Rule table. References:
 *  - Shai-Hulud npm worm (Sept 2025): npmrc/CI token theft, trufflehog download, npm publish
 *    propagation, .github/workflows persistence, postinstall hook.
 *  - chalk/debug compromise (Sept 2025): browser wallet hooking (window.ethereum, fetch/XHR override)
 *    and crypto address replacement.
 *  - GuardDog (https://github.com/DataDog/guarddog) heuristics: npm-exec-base64, npm-install-script,
 *    npm-exfiltrate-sensitive-data, shady-links, bundled-binary and similar.
 */
export const RULES: Rule[] = [
  {
    id: 'npmrc-read',
    title: 'Reads ~/.npmrc (npm token)',
    level: 'review',
    // GuardDog npm-exfiltrate-sensitive-data; Shai-Hulud token theft
    test: (l) => /\.npmrc\b/.test(l) && /(read|open|cat\b|homedir|\bHOME\b|~[\/\\]|USERPROFILE)/i.test(l),
  },
  {
    id: 'ci-token-read',
    title: 'Reads CI/registry tokens from the environment',
    level: 'review',
    // Shai-Hulud harvests GITHUB_TOKEN / NPM_TOKEN / cloud keys
    test: /(process\.env(\.|\s*\[\s*['"])|os\.environ(\.get\(|\s*\[)|os\.getenv\()\s*['"]?(GITHUB_TOKEN|NPM_TOKEN|NODE_AUTH_TOKEN|ACTIONS_RUNTIME_TOKEN|AWS_SECRET_ACCESS_KEY)\b/,
  },
  {
    id: 'npm-publish-api',
    title: 'Publishes to npm or calls npm registry token/publish APIs',
    level: 'review',
    // Shai-Hulud worm propagation: republish victim packages
    test: (l) =>
      /registry\.npmjs\.org\/-\/(npm\/v1|v1|user)\b/.test(l) || /['"`][^'"`]*\bnpm\s+publish\b/.test(l),
  },
  {
    id: 'secret-scanner-download',
    title: 'Uses a secret scanner (trufflehog/gitleaks) in code',
    level: 'review',
    // Shai-Hulud downloads trufflehog to sweep the host for secrets
    test: /\b(trufflehog|gitleaks)\b/i,
  },
  {
    id: 'wallet-hook',
    title: 'Hooks browser wallet or network APIs (window.ethereum, fetch/XHR override)',
    level: 'review',
    // chalk/debug compromise (Sept 2025) crypto drainer
    test: (l) =>
      /\bwindow\.ethereum\b/.test(l) ||
      /\b(window|globalThis|self|global)\.fetch\s*=(?!=)/.test(l) ||
      /XMLHttpRequest\.prototype\.(open|send)\s*=(?!=)/.test(l),
  },
  {
    id: 'crypto-address-regex',
    title: 'Contains a regex for crypto wallet addresses (BTC/ETH/SOL)',
    level: 'review',
    // chalk/debug drainer swaps addresses it finds in responses
    test: /0x\[(a-fA-F0-9|0-9a-fA-F)\]\{40\}|\[a-km-zA-HJ-NP-Z1-9\]\{2[5-9],|\[1-9A-HJ-NP-Za-km-z\]\{(32|43),|\bbc1\[/,
  },
  {
    id: 'exec-base64',
    title: 'Decodes base64 and executes it',
    level: 'review',
    // GuardDog npm-exec-base64
    test: (l) => RE_B64.test(l) && RE_EXEC.test(l),
  },
  {
    id: 'gh-workflow-write',
    title: 'Writes into .github/workflows (CI persistence)',
    level: 'review',
    // Shai-Hulud pushes a workflow that exfiltrates secrets
    test: (l) => /\.github[\/\\'"`, ]+workflows/.test(l) && /(write|mkdir|append|copy|create|>\s|tee\b)/i.test(l),
  },
];

const MINIFIED_ID = 'new-minified-blob';
const MINIFIED_TITLE = 'Adds a large minified/obfuscated file';
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall'];

const CODE_EXT = new Set(['.js', '.cjs', '.mjs', '.ts', '.py', '.sh']);
const CODE_NAMES = new Set(['package.json', 'setup.py', 'pyproject.toml']);
const MAX_FILE = 2 * 1024 * 1024;
const MAX_FILES = 3000;
const MIN_BLOB = 100 * 1024;
const BLOB_AVG_LINE = 500;

interface Hit {
  line: number;
  text: string;
}

async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    if (out.length >= MAX_FILES) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= MAX_FILES) return;
      if (e.name === 'node_modules' || e.name === '.git') continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && (CODE_EXT.has(path.extname(e.name).toLowerCase()) || CODE_NAMES.has(e.name))) {
        out.push(path.relative(root, full).split(path.sep).join('/'));
      }
    }
  };
  await walk(root);
  return out;
}

async function readText(file: string): Promise<string | undefined> {
  try {
    const st = await stat(file);
    if (!st.isFile() || st.size > MAX_FILE) return undefined;
    const buf = await readFile(file);
    if (buf.subarray(0, 8000).includes(0)) return undefined; // binary
    return buf.toString('utf8');
  } catch {
    return undefined;
  }
}

function isCommentOnly(l: string): boolean {
  const t = l.trimStart();
  return t.startsWith('//') || t.startsWith('#') || t.startsWith('*') || t.startsWith('/*');
}

function matchRule(rule: Rule, text: string): Hit[] {
  const hits: Hit[] = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.length > 5000 && !(rule.test instanceof RegExp)) continue; // keep function rules cheap on blobs
    if (isCommentOnly(l)) continue;
    const ok = rule.test instanceof RegExp ? rule.test.test(l) : rule.test(l);
    if (ok) hits.push({ line: i + 1, text: l.trim().slice(0, 120) });
  }
  return hits;
}

function isBlob(text: string): boolean {
  if (text.length < MIN_BLOB) return false;
  const lines = text.split('\n').length;
  return text.length / lines > BLOB_AVG_LINE;
}

function hooks(pkgJson: string | undefined): Record<string, string> {
  if (!pkgJson) return {};
  try {
    const scripts = (JSON.parse(pkgJson) as { scripts?: Record<string, unknown> }).scripts ?? {};
    const out: Record<string, string> = {};
    for (const h of INSTALL_HOOKS) if (typeof scripts[h] === 'string') out[h] = scripts[h] as string;
    return out;
  } catch {
    return {};
  }
}

export async function patternSignals(input: PatternInput): Promise<Signal[]> {
  const prefix = input.pathPrefix && !input.pathPrefix.endsWith('/') ? input.pathPrefix + '/' : input.pathPrefix;
  const files = await listFiles(input.newDir);
  const found = new Map<string, { title: string; level: SignalLevel; ev: { path: string; line: number; text?: string }[] }>();

  const add = (id: string, title: string, level: SignalLevel, rel: string, hit: Hit) => {
    let e = found.get(id);
    if (!e) found.set(id, (e = { title, level, ev: [] }));
    if (e.ev.length < 3) e.ev.push({ path: prefix + rel, line: hit.line, text: hit.text });
  };

  for (const rel of files) {
    const text = await readText(path.join(input.newDir, rel));
    if (text === undefined) continue;
    const oldText = input.oldDir ? await readText(path.join(input.oldDir, rel)) : undefined;

    for (const rule of RULES) {
      const hits = matchRule(rule, text);
      if (hits.length === 0) continue;
      if (oldText !== undefined && matchRule(rule, oldText).length > 0) continue; // not new
      add(rule.id, `${rule.title}, new in this release`, rule.level, rel, hits[0]);
      for (const h of hits.slice(1, 3)) add(rule.id, '', rule.level, rel, h);
    }

    if (isBlob(text) && oldText === undefined) {
      add(MINIFIED_ID, `${MINIFIED_TITLE}, new in this release`, 'review', rel, {
        line: 1,
        text: `${Math.round(text.length / 1024)} KB, avg line ${Math.round(text.length / text.split('\n').length)} chars`,
      });
    }
  }

  const signals: Signal[] = [...found.entries()].map(([id, e]) => ({
    kind: 'code-pattern',
    level: e.level,
    package: input.pkg,
    version: input.version,
    title: e.title,
    evidence: e.ev,
    id,
  }));

  // Escalation: a newly added install hook plus any other pattern is the Shai-Hulud shape.
  if (signals.length > 0) {
    const newHooks = hooks(await readText(path.join(input.newDir, 'package.json')));
    const oldHooks = input.oldDir ? hooks(await readText(path.join(input.oldDir, 'package.json'))) : {};
    const added = Object.keys(newHooks).filter((h) => oldHooks[h] === undefined);
    if (added.length > 0) {
      const ids = signals.map((s) => s.id).join(', ');
      for (const s of signals) s.level = 'block';
      signals.push({
        kind: 'code-pattern',
        level: 'block',
        package: input.pkg,
        version: input.version,
        title: `New install hook plus ${ids}: matches the Shai-Hulud worm pattern`,
        detail: `package.json adds ${added.map((h) => `${h}: ${newHooks[h]}`).join('; ')}`,
        evidence: [{ path: prefix + 'package.json', line: 1, text: added.map((h) => h).join(', ') }],
        id: 'install-hook-escalation',
      });
    }
  }
  return signals;
}

/** Minimal shape of what the scan pipeline hands to producers; the merger adapts this to the real ctx. */
export interface PatternCtx {
  eco: string;
  target: { name: string; to: string };
  oldDir?: string;
  newDir: string;
}

export async function patternProducer(ctx: PatternCtx): Promise<Signal[]> {
  // TODO: also scan changed dependencies (prefix `depnew/<name>@<version>/`).
  return patternSignals({
    pkg: ctx.target.name,
    version: ctx.target.to,
    oldDir: ctx.oldDir,
    newDir: ctx.newDir,
    pathPrefix: `new/${ctx.target.name}/`,
  });
}
