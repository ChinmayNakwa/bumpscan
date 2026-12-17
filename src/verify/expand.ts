import type { BreakFinding, Checked, Citation, PackedContext, PackedFile } from '../types.js';
import { reachesTarget } from './imports.js';
import { buildIndex, checkCitation, isConfigPath, linesOf, type Index } from './verifier.js';

/**
 * Deterministic site expansion (no LLM). The model finds the right breaking APIs but under-lists the
 * places that use them (README eval: file precision 0.91, recall 0.29). For every verified/weak break:
 *   1. derive the API symbols the break is about, from text we already have: identifiers in the
 *      user_site/more_sites quotes that ALSO appear in the cited cause lines or in code-like text of the
 *      finding (title, old_vs_new, fix), plus the optional model `symbols`;
 *   2. turn each into a usage regex (member `.del(`, dotted `req.param`, bare/imported `useHistory`);
 *   3. grep repo files that reach the package (importsTarget or shim-following reach set; config files
 *      too for config/manifest breaks), skipping comment lines;
 *   4. add every hit not already claimed by a break as `expanded` (a site belongs to the first break
 *      that claims it); each hit is re-checked with the verifier's checkCitation.
 * Guardrails: a symbol with more than `maxHits` hits, or hitting more than `maxFileFraction` of the
 * reaching files, is treated as too generic: nothing is added for it and a problem note says so.
 * Generic names (get, set, json, ...) are never used alone, only qualified by their receiver (`res.json(`).
 */

export interface ExpandOptions {
  /** per symbol: more hits than this -> too generic */
  maxHits?: number;
  /** per symbol: hit lines in more than this share of the reaching files -> too generic (only when >= minReachFiles reach) */
  maxFileFraction?: number;
  minReachFiles?: number;
  /** at most this many symbols per break */
  maxSymbols?: number;
}

/**
 * Break kinds where merely using the symbol proves the site is affected (removed, renamed, re-signed,
 * re-typed, re-formatted, config). For 'behavior', 'default' and 'peer' the symbol is still used correctly
 * at most sites (`req.query` after a parser default change), so only the model's own sites count.
 */
export const EXPAND_KINDS = new Set<string>(['removed', 'renamed', 'signature', 'type', 'module-format', 'config', 'other']);

export const EXPAND_DEFAULTS = { maxHits: 60, maxFileFraction: 0.4, minReachFiles: 10, maxSymbols: 8 } satisfies Required<ExpandOptions>;

/** names too generic to search alone (as a member after `.`, or bare) */
export const GENERIC = new Set(
  (
    'get set use on off once emit then catch finally json send map filter reduce forEach push pop shift slice splice concat join split ' +
    'length size keys values entries has add delete remove clear find some every includes indexOf call apply bind toString valueOf ' +
    'data value values error err result results response request req res next done callback cb options opts config conf settings props state ' +
    'args params param query body headers header status code message name names type types id key path url uri file files dir text content ' +
    'default init start stop run open close read write create update list test item items node element event events handler handlers ' +
    'app server router route routes client app context ctx input output info log warn debug trace fn func function method methods ' +
    'replace trim lower upper startsWith endsWith match test exec string number boolean object array date promise map self this null undefined true false none ' +
    'cookie cookies session user users parse stringify assign copy clone merge each count first last index main module exports require import export ' +
    'new old model models schema schemas field fields table tables column row rows base meta tag tags label labels mode level format get_value'
  ).split(/\s+/),
);

/** language keywords and builtins that are never API symbols */
const KEYWORDS = new Set(
  (
    'if else for while do switch case break continue return throw try catch finally new delete typeof instanceof void in of with yield await async ' +
    'var let const function class extends super static public private protected readonly abstract interface type enum namespace declare ' +
    'import export from as default require module exports null undefined true false this ' +
    'def lambda pass raise except with None True False self cls print and or not is elif ' +
    'string number boolean any unknown never object symbol bigint void Object Array String Number Boolean Promise Date Error Map Set JSON Math ' +
    'console process Buffer window document global globalThis'
  ).split(/\s+/),
);

/** receivers too vague to qualify a generic member on their own */
const VAGUE_RECEIVER = new Set(['this', 'self', 'cls', 'props', 'state', 'data', 'result', 'obj', 'item', 'ctx', 'args', 'options', 'opts', 'config', 'e', 'err']);

const ID = '[A-Za-z_$][\\w$]*';
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const isGeneric = (s: string) => s.length < 3 || GENERIC.has(s) || KEYWORDS.has(s);

export interface Sym {
  /** display form: ".del(", "req.param", "useHistory" */
  label: string;
  re: RegExp;
}

/** strip string literals, keeping their quotes (so `'a.b'` does not yield member accesses) */
const stripStrings = (s: string) => s.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');

interface Token {
  name: string;
  /** immediate receiver identifier for `recv.name` */
  recv?: string;
  /** `a.b.c` chain up to and including this token */
  chain?: string[];
  call: boolean;
  imported: boolean;
}

/** identifiers of a code line with their member-access context */
export function tokenize(code: string): Token[] {
  const src = stripStrings(code);
  const out: Token[] = [];
  const imported = new Set<string>();
  // JS/TS: import { a, b as c } from ...; import d from ...; Python: from x import a, b
  for (const m of src.matchAll(/\bimport\s*(?:type\s+)?([\w$]+)?\s*,?\s*(?:\{([^}]*)\})?\s*from\b/g)) {
    if (m[1]) imported.add(m[1]);
    for (const part of (m[2] ?? '').split(',')) {
      const nm = part.trim().split(/\s+as\s+/)[0].replace(/^type\s+/, '');
      if (new RegExp(`^${ID}$`).test(nm)) imported.add(nm);
    }
  }
  for (const m of src.matchAll(/^\s*from\s+[\w.]+\s+import\s+\(?([^)#\n]*)/gm)) {
    for (const part of m[1].split(',')) {
      const nm = part.trim().split(/\s+as\s+/)[0];
      if (new RegExp(`^${ID}$`).test(nm)) imported.add(nm);
    }
  }
  // chains a.b.c with optional call parens
  const re = new RegExp(`(${ID})((?:\\s*\\??\\.\\s*${ID})*)(\\s*\\()?`, 'g');
  for (const m of src.matchAll(re)) {
    const head = m[1];
    const rest = [...(m[2] ?? '').matchAll(new RegExp(ID, 'g'))].map((x) => x[0]);
    const names = [head, ...rest];
    const prevCh = src[(m.index ?? 0) - 1];
    if (prevCh === '.') continue; // tail of a chain whose head we did not see (e.g. after `)`); skip
    names.forEach((name, i) => {
      out.push({
        name,
        recv: i > 0 ? names[i - 1] : undefined,
        chain: names.slice(0, i + 1),
        call: i === names.length - 1 && !!m[3],
        imported: imported.has(name),
      });
    });
  }
  return out;
}

/** identifiers that appear in `text` (any position) */
const identsOf = (text: string): Set<string> => new Set([...stripStrings(text).matchAll(new RegExp(ID, 'g'))].map((m) => m[0]));

/** identifiers from backticked spans plus code-like words (camelCase, snake_case, dotted, called) of prose */
export function codeWords(prose: string): Set<string> {
  const out = new Set<string>();
  for (const m of prose.matchAll(/`([^`\n]+)`/g)) for (const w of identsOf(m[1])) out.add(w);
  const bare = prose.replace(/`[^`\n]*`/g, ' ');
  for (const m of bare.matchAll(new RegExp(`(${ID})((?:\\.${ID})+)?(\\()?`, 'g'))) {
    const whole = m[0];
    if (/[a-z][A-Z]|_|\(/.test(whole) || m[2]) for (const w of identsOf(whole)) out.add(w);
  }
  return out;
}

const textOfCite = (ix: Index, c: Citation): string => {
  const f = ix.byPath.get(c.path);
  if (!f) return c.quote ?? '';
  return linesOf(ix, f).slice(Math.max(0, c.start - 1), c.end).join('\n');
};

/**
 * Symbols a break is about. `recvOf` builds qualified regexes. Only identifiers that occur in both a
 * site quote and the cause/prose evidence qualify (plus explicit model symbols).
 */
export function extractSymbols(f: BreakFinding, ix: Index, max = EXPAND_DEFAULTS.maxSymbols): Sym[] {
  const cause = new Set<string>();
  for (const c of f.cause) for (const w of identsOf(textOfCite(ix, c) + '\n' + (c.quote ?? ''))) cause.add(w);
  // strong evidence: the title names it, or old_vs_new names it as code AND the cause lines show it.
  // The fix text is ignored (it shows the NEW API and incidental parameter names).
  const titleIds = identsOf(f.title);
  const titleCode = codeWords(f.title);
  const strong = new Set<string>([...titleIds, ...titleCode]);
  for (const w of codeWords(f.old_vs_new ?? '')) if (cause.has(w)) strong.add(w);

  // `recv.member(` forms the fix spells out in code (router.get, app.get) qualify an otherwise generic member
  const fixDotted = new Set<string>();
  for (const m of String(f.fix ?? '').matchAll(/`([^`\n]+)`/g)) for (const t of tokenize(m[1])) if (t.recv) fixDotted.add(`${t.recv}.${t.name}`);

  const mk = (t: Token): Sym | undefined => {
    if (KEYWORDS.has(t.name) || t.name.length < 2) return;
    if (t.recv) {
      const recv = t.recv;
      if (isGeneric(t.name)) {
        // generic member: only qualified by a concrete receiver, e.g. res.json(
        if (VAGUE_RECEIVER.has(recv) || KEYWORDS.has(recv) || recv.length < 2) return;
        return { label: `${recv}.${t.name}`, re: new RegExp(`(?<![\\w$.])${esc(recv)}\\s*\\??\\.\\s*${esc(t.name)}\\b`) };
      }
      return { label: `.${t.name}${t.call ? '(' : ''}`, re: new RegExp(`\\??\\.\\s*${esc(t.name)}\\b${t.call ? '\\s*\\(' : ''}`) };
    }
    // bare identifier. A receiver (`app` in `app.del(`) is not a symbol: it is everywhere.
    if (t.chain && t.chain.length > 1) return;
    if (isGeneric(t.name) || t.name.length < 4) return;
    return { label: t.name, re: new RegExp(`(?<![\\w$])${esc(t.name)}(?![\\w$])`) };
  };
  // weak evidence (cause lines only): the bare word must look like an API name, not an ordinary word
  const distinctive = (t: Token) => t.recv ? true : t.imported || t.call || /[A-Z_]/.test(t.name.slice(1)) || /^[A-Z]/.test(t.name);

  const tiers: Map<string, Sym>[] = [new Map(), new Map()];
  const quotes = [f.user_site.quote, ...(f.more_sites ?? []).slice(0, 25).map((c) => c.quote)];
  for (const q of quotes) {
    const toks = tokenize(String(q ?? '').replace(/^\s*\d+\|\s?/gm, ''));
    const heads = new Set<string>();
    for (const t of toks) if (t.recv) heads.add(t.recv);
    for (const t of toks) {
      if (!t.recv && heads.has(t.name) && !t.imported) continue;
      const tier = (strong.has(t.name) && (t.recv || distinctive(t) || titleCode.has(t.name))) || (t.recv && isGeneric(t.name) && fixDotted.has(`${t.recv}.${t.name}`)) ? 0 : cause.has(t.name) && distinctive(t) ? 1 : -1;
      if (tier < 0) continue;
      const sym = mk(t);
      if (sym && !tiers[tier].has(sym.label)) tiers[tier].set(sym.label, sym);
    }
  }
  const found = new Map<string, Sym>();
  for (const s of f.symbols ?? []) {
    const names = String(s).replace(/\([^)]*\)\s*$/, '').split(/[.\s]+/).filter((n) => new RegExp(`^${ID}$`).test(n));
    if (!names.length) continue;
    const last = names[names.length - 1];
    if (names.length === 1) {
      if (!isGeneric(last) && last.length >= 3) found.set(last, { label: last, re: new RegExp(`(?<![\\w$])${esc(last)}(?![\\w$])`) });
    } else if (isGeneric(last)) {
      const recv = names[names.length - 2];
      if (!VAGUE_RECEIVER.has(recv)) found.set(`${recv}.${last}`, { label: `${recv}.${last}`, re: new RegExp(`(?<![\\w$.])${esc(recv)}\\s*\\??\\.\\s*${esc(last)}\\b`) });
    } else found.set(`.${last}`, { label: `.${last}`, re: new RegExp(`\\??\\.\\s*${esc(last)}\\b`) });
  }
  // strong symbols win; weak ones only when nothing strong was found
  const rest = tiers[0].size ? tiers[0] : tiers[1];
  for (const [k, v] of rest) if (!found.has(k)) found.set(k, v);
  return [...found.values()].slice(0, max);
}

const HASH_COMMENT = /\.(?:pyi?|ya?ml|toml|cfg|ini|sh|rb|txt)$/;
const SLASH_COMMENT = /\.(?:[mc]?[jt]sx?|vue|svelte|java|go|rs|c|cc|cpp|h|cs|php|swift|kt)$/;

/** the code part of a line: '' for whole-line comments, a trailing // or # comment removed */
export function codePart(line: string, path: string): string {
  const t = line.trim();
  if (!t) return '';
  if (/^(?:\/\/|\/\*|\*(?!\w)|<!--)/.test(t)) return '';
  if (HASH_COMMENT.test(path)) return t.startsWith('#') ? '' : line.replace(/\s+#\s.*$/, '');
  if (SLASH_COMMENT.test(path)) return line.replace(/\s+\/\/\s.*$/, '');
  return line;
}

export interface ExpandStats {
  breaks: number;
  symbols: number;
  added: number;
  tooGeneric: number;
}

/**
 * Adds `expanded` sites to every verified/weak break (mutates `breaks`). Pass a per-break `notes` sink via
 * Checked.problems. Returns counters for logging.
 */
export function expandBreaks(breaks: Checked<BreakFinding>[], ctx: PackedContext, opts: ExpandOptions = {}): ExpandStats {
  const o = { ...EXPAND_DEFAULTS, ...opts };
  const stats: ExpandStats = { breaks: 0, symbols: 0, added: 0, tooGeneric: 0 };
  const ix = buildIndex(ctx);
  const repo = ctx.files.filter((f) => f.section === 'repo');
  const reach = reachesTarget(ctx.files);
  const reaching = repo.filter((f) => f.importsTarget === true || reach.has(f.path));
  const configFiles = repo.filter((f) => isConfigPath(f.path) && !reaching.includes(f));

  // lines already claimed by model sites of any live break
  const claimed = new Set<string>();
  const claim = (c: Citation) => {
    for (let n = c.start; n <= c.end; n++) claimed.add(`${c.path}:${n}`);
  };
  for (const b of breaks) if (b.status !== 'dropped') [b.finding.user_site, ...(b.finding.more_sites ?? [])].forEach(claim);

  for (const b of breaks) {
    if (b.status === 'dropped') continue;
    const f = b.finding;
    f.expanded = [];
    if (!EXPAND_KINDS.has(f.change_kind) && !f.symbols?.length) continue;
    const syms = extractSymbols(f, ix, o.maxSymbols);
    if (!syms.length) continue;
    stats.breaks++;
    stats.symbols += syms.length;
    const isConfig = f.change_kind === 'config' || isConfigPath(f.user_site.path);
    const files: PackedFile[] = isConfig ? [...reaching, ...configFiles] : reaching;
    const added: Citation[] = [];
    const generic: string[] = [];
    for (const s of syms) {
      const hits: { file: PackedFile; line: number; text: string }[] = [];
      for (const file of files) {
        const lines = linesOf(ix, file);
        for (let i = 0; i < lines.length; i++) {
          const code = codePart(lines[i], file.path);
          if (code && /[(){}[\]=;<>:.,]/.test(code) && s.re.test(stripStrings(code))) hits.push({ file, line: i + 1, text: lines[i] });
        }
      }
      const hitFiles = new Set(hits.map((h) => h.file.path)).size;
      if (hits.length > o.maxHits || (reaching.length >= o.minReachFiles && hitFiles > o.maxFileFraction * reaching.length)) {
        generic.push(`${s.label} (${hits.length} hits in ${hitFiles} files)`);
        stats.tooGeneric++;
        continue;
      }
      for (const h of hits) {
        const key = `${h.file.path}:${h.line}`;
        if (claimed.has(key)) continue;
        const quote = h.text.trim().slice(0, 160);
        const cit: Citation = { path: h.file.path, start: h.line, end: h.line, quote };
        const r = checkCitation(ix, cit);
        if (!r.ok || r.file?.section !== 'repo') continue;
        claimed.add(key);
        added.push({ ...r.cit, start: h.line, end: h.line, quote });
      }
    }
    f.expanded = added;
    stats.added += added.length;
    if (added.length) b.problems.push(`search: ${added.length} more site${added.length === 1 ? '' : 's'} found for ${syms.map((s) => s.label).join(', ')}`);
    if (generic.length) b.problems.push(`search: skipped too-generic symbol${generic.length === 1 ? '' : 's'}: ${generic.join(', ')}`);
  }
  return stats;
}
