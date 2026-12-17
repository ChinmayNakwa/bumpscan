import { reachesTarget } from './imports.js';
import type {
  BehaviorFinding,
  BreakFinding,
  Capability,
  Checked,
  Citation,
  PackedContext,
  PackedFile,
  RawBreakFinding,
  Snippet,
} from '../types.js';

/**
 * Deterministic verifier, no LLM.
 * Citation check: path exists in ctx (repairs a unique suffix match, noting 'path-corrected'),
 * line range valid (clamps), quote (whitespace-normalised, "N| " prefix stripped) found within
 * [start-3, end+3] (re-anchors lines, noting 'lines-adjusted').
 * Break: verified if user_site is a valid repo/ citation and >=1 valid non-repo cause (and the repo
 *   file imports the package or is a config/manifest file); 'weak' if user_site is valid but not;
 *   else 'dropped'.
 * Behavior: verified if >=1 valid non-repo evidence citation AND a capability token regex matches
 *   the cited lines (obfuscation/env-gated/other skip the token check); 'weak' if citations valid
 *   but the token check fails; else 'dropped'. Invalid reachable_from/flow entries are removed.
 * ids: B1.. for breaks, H1.. for behaviors, in input order.
 */

const CAPABILITY_RE: Partial<Record<Capability, RegExp>> = {
  network:
    /\bfetch\s*\(|\bhttps?\.(request|get)\b|\bXMLHttpRequest\b|\bWebSocket\b|\bnet\.(connect|createConnection)\b|\bdgram\b|\baxios\b|\bgot\s*\(|\bundici\b|\burlopen\b|\brequests\.|\bsocket\.|\bdns\.|\bsendBeacon\b|\bEventSource\b|\bhttp2\b|\btls\.|\burllib\b|\bhttpx\b|\baiohttp\b|\bcurl\b|\bwget\b|(?:require\(|from\s+|import\s+)['"](?:node:)?(?:https?|net|dgram|dns|tls)['"]|https?:\/\//,
  env: /process\.env|os\.environ|\bgetenv\b|\.npmrc|\.env\b|AWS_|TOKEN|SECRET|API_KEY|PASSWORD/,
  filesystem:
    /\bfs\.|\bfs\/promises|(?:require\(|from\s+|import\s+)['"](?:node:)?fs(?:\/promises)?['"]|\breadFile|\bwriteFile|\bcreateWriteStream|\bcreateReadStream|\bhomedir|\bopen\s*\(|\bpathlib\b|\bshutil\b|\breaddir|\bunlink|\bmkdir|\bappendFile|\bos\.path\b/,
  process:
    /child_process|\bexec\s*\(|\bexecSync\b|\bexecFile|\bspawn|\bfork\s*\(|\bsubprocess\b|os\.system|\bPopen\b/,
  eval: /\beval\s*\(|new\s+Function|\bFunction\s*\(|\bvm\.|(?:require\(|from\s+|import\s+)['"](?:node:)?vm['"]|\bcompile\s*\(|__import__|\bimportlib\b|\bexec\s*\(/,
  'install-hook': /\bpreinstall\b|\bpostinstall\b|\binstall\b|binding\.gyp|setup\.py|\.pth\b|cmdclass|\bprepare\b/,
  'native-build': /\bgyp\b|node-gyp|\bactions\b|\bbinding\b|\.node\b|\bcmake\b|prebuild|ext_modules|\bExtension\s*\(/i,
};

/** node-gyp runs binding.gyp actions at install time, so these tokens count inside a .gyp file. */
const GYP_TOKEN_RE = /"actions?"|'actions?'|"inputs"|"outputs"|<!\(|<!@\(/;
const GYP_PATH_RE = /(^|\/)binding\.gyp$|\.gypi?$/;
const MANIFEST_GYP_RE = /gypfile|binding\.gyp/;

/** Extra capability evidence: gyp actions in a .gyp file, or gypfile/binding.gyp in the manifest diff. */
function gypEvidence(cap: Capability, cites: { cit: Citation; file: PackedFile }[], ix: Index): boolean {
  if (cap !== 'install-hook' && cap !== 'native-build') return false;
  return cites.some(({ cit, file }) => {
    const t = linesOf(ix, file).slice(cit.start - 1, cit.end).join('\n');
    if (GYP_PATH_RE.test(file.path)) return GYP_TOKEN_RE.test(t);
    if (file.path === 'meta/manifest-diff.json') return MANIFEST_GYP_RE.test(t);
    return false;
  });
}

const CONFIG_RE =
  /(^|\/)(package\.json|tsconfig[^/]*\.json|pyproject\.toml|setup\.cfg|setup\.py|requirements[^/]*\.txt|[^/]*rc(\.[a-z]+)?|[^/]*\.config\.[a-z]+|\.[a-z]+rc)$/i;

export const isConfigPath = (p: string) => CONFIG_RE.test(p);

/* ---------- citation checking ---------- */

export interface Index {
  byPath: Map<string, PackedFile>;
  lines: Map<string, string[]>;
  ctx: PackedContext;
  /** repo files that import the package directly or via in-repo shims (<=3 hops) */
  reach?: Set<string>;
}

export function buildIndex(ctx: PackedContext): Index {
  const byPath = new Map<string, PackedFile>();
  for (const f of ctx.files) byPath.set(f.path, f);
  return { byPath, lines: new Map(), ctx };
}

const reachOf = (ix: Index) => (ix.reach ??= reachesTarget(ix.ctx.files));

export function linesOf(ix: Index, f: PackedFile): string[] {
  let l = ix.lines.get(f.path);
  if (!l) {
    if (f.lineNumbers) {
      // head+tail excerpt: index lines by their ORIGINAL numbers (gap lines and the marker stay empty)
      const parts = f.text.split('\n');
      l = new Array<string>(f.lines).fill('');
      parts.forEach((t, i) => {
        const n = f.lineNumbers![i];
        if (n >= 1 && n <= f.lines) l![n - 1] = t;
      });
      ix.lines.set(f.path, l);
      return l;
    }
    l = f.text.split('\n');
    if (l.length > 1 && l[l.length - 1] === '' && l.length - 1 >= f.lines) l.pop();
    ix.lines.set(f.path, l);
  }
  return l;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const stripPrefix = (s: string) =>
  s
    .split('\n')
    .map((l) => l.replace(/^\s*\d+\|\s?/, ''))
    .join('\n');

function resolvePath(ix: Index, raw: string): { file?: PackedFile; corrected: boolean } {
  const direct = ix.byPath.get(raw);
  if (direct) return { file: direct, corrected: false };
  const p = raw.trim().replace(/^\.\//, '').replace(/^\/+/, '').replace(/\\/g, '/');
  const d2 = ix.byPath.get(p);
  if (d2) return { file: d2, corrected: true };
  const cands = ix.ctx.files.filter((f) => f.path.endsWith('/' + p) || p.endsWith('/' + f.path));
  if (cands.length === 1) return { file: cands[0], corrected: true };
  return { corrected: false };
}

interface CiteResult {
  ok: boolean;
  cit: Citation;
  file?: PackedFile;
  notes: string[];
}

export function checkCitation(ix: Index, c: Citation): CiteResult {
  const notes: string[] = [];
  const fail = (why: string): CiteResult => ({ ok: false, cit: c, notes: [`${why}: ${c?.path}:${c?.start}-${c?.end}`] });
  if (!c || typeof c.path !== 'string') return fail('malformed citation');
  const { file, corrected } = resolvePath(ix, c.path);
  if (!file) return fail('path not in context');
  if (corrected) notes.push(`path-corrected: ${c.path} -> ${file.path}`);
  const lines = linesOf(ix, file);
  const total = lines.length;
  let start = Math.trunc(Number(c.start));
  let end = Math.trunc(Number(c.end));
  if (!Number.isFinite(start) || !Number.isFinite(end)) return fail('bad line numbers');
  if (start > end) [start, end] = [end, start];
  if (start < 1 || end > total) {
    start = Math.min(Math.max(start, 1), total);
    end = Math.min(Math.max(end, start), total);
    notes.push('lines-clamped');
  }
  const quote = norm(stripPrefix(String(c.quote ?? '')));
  if (!quote) return fail('empty quote');

  // search window [start-3, end+3]
  const lo = Math.max(1, start - 3);
  const hi = Math.min(total, end + 3);
  let joined = '';
  const spans: { from: number; to: number; line: number }[] = [];
  for (let n = lo; n <= hi; n++) {
    const t = norm(lines[n - 1]);
    if (joined) joined += ' ';
    spans.push({ from: joined.length, to: joined.length + t.length, line: n });
    joined += t;
  }
  const hits: number[] = [];
  for (let i = joined.indexOf(quote); i >= 0; i = joined.indexOf(quote, i + 1)) hits.push(i);
  if (!hits.length) {
    return { ok: false, cit: { ...c, path: file.path, start, end }, file, notes: [...notes, `quote not found near ${file.path}:${start}-${end}`] };
  }

  const lineAt = (idx: number) => spans.find((s) => idx >= s.from && idx <= s.to)?.line ?? start;
  const ranges = hits.map((h) => [lineAt(h), lineAt(h + quote.length - 1)] as const);
  const inside = ranges.find(([a, b]) => a >= start && b <= end);
  if (!inside) {
    const [a, b] = ranges[0];
    notes.push(`lines-adjusted: ${start}-${end} -> ${a}-${b}`);
    start = a;
    end = b;
  }
  return { ok: true, cit: { path: file.path, start, end, quote: c.quote }, file, notes };
}

function checkList(
  ix: Index,
  list: Citation[] | undefined,
  label: string,
  problems: string[],
  pred?: (f: PackedFile) => boolean,
) {
  const out: { cit: Citation; file: PackedFile }[] = [];
  for (const c of list ?? []) {
    const r = checkCitation(ix, c);
    problems.push(...r.notes.map((n) => (r.ok ? n : `${label}: ${n}`)));
    if (r.ok && r.file && (!pred || pred(r.file))) out.push({ cit: r.cit, file: r.file });
    else if (r.ok) problems.push(`${label}: wrong section for ${r.cit.path}`);
  }
  return out;
}

/* ---------- findings ---------- */

/** Verify more_sites like user_site (repo/ file, lines, fuzzy quote). Failures are dropped and counted. */
function verifySites(ix: Index, list: Citation[], primary: Citation | undefined, problems: string[]): Citation[] {
  const seen = new Set<string>();
  const key = (c: Citation) => `${c.path}:${c.start}-${c.end}`;
  if (primary) seen.add(key(primary));
  const kept: Citation[] = [];
  let failed = 0;
  for (const c of list) {
    const r = checkCitation(ix, c);
    if (!r.ok || r.file?.section !== 'repo') {
      failed++;
      continue;
    }
    const k = key(r.cit);
    if (seen.has(k)) continue;
    seen.add(k);
    kept.push(r.cit);
  }
  if (failed) {
    problems.push(`more_sites: dropped ${failed} of ${list.length} unverified sites`);
    if (failed * 2 > list.length) problems.push(`more_sites: over half failed verification (${failed}/${list.length})`);
  }
  return kept;
}

export function verifyBreaks(raw: RawBreakFinding[], ctx: PackedContext): Checked<BreakFinding>[] {
  const ix = buildIndex(ctx);
  return raw.map((f0, i) => {
    const problems: string[] = [];
    const id = `B${i + 1}`;
    let extra = Array.isArray(f0.more_sites) ? f0.more_sites : [];
    let primary = f0.user_site;
    // a finding without user_site promotes its first more_site
    if (!primary && extra.length) [primary, ...extra] = extra;
    const f = { ...f0, user_site: primary as Citation };
    const site = checkCitation(ix, f.user_site);
    problems.push(...site.notes);
    const siteOk = site.ok && site.file?.section === 'repo';
    if (site.ok && !siteOk) problems.push(`user_site is not a repo/ file: ${site.cit.path}`);
    const causes = checkList(ix, f.cause, 'cause', problems, (x) => x.section !== 'repo');
    const finding: BreakFinding = {
      ...f,
      user_site: siteOk ? site.cit : f.user_site,
      more_sites: siteOk ? verifySites(ix, extra, site.cit, problems) : [],
      cause: causes.map((c) => c.cit),
    };
    if (!siteOk) return { id, status: 'dropped' as const, problems, finding };
    const okFile = (fp: PackedFile) => fp.importsTarget === true || reachOf(ix).has(fp.path) || isConfigPath(fp.path);
    const repoFile = site.file!;
    let usable = okFile(repoFile);
    if (!usable) {
      // a more_site in a file that reaches the package (directly or via an in-repo shim) can carry the finding
      const alt = (finding.more_sites ?? []).find((c) => {
        const af = ix.byPath.get(c.path);
        return !!af && okFile(af);
      });
      if (alt) {
        finding.more_sites = [finding.user_site, ...(finding.more_sites ?? []).filter((c) => c !== alt)];
        finding.user_site = alt;
        usable = true;
      }
    }
    if (!usable) problems.push(`repo file neither imports the package (directly or via in-repo modules) nor is a config file: ${repoFile.path}`);
    if (!causes.length) problems.push('no cause citation verified');
    const status = causes.length && usable ? ('verified' as const) : ('weak' as const);
    return { id, status, problems, finding };
  });
}

/** True when the (whitespace-normalised) quote appears in a changelog/ file of the context. */
function changelogHas(ctx: PackedContext, quote: string | null | undefined): boolean {
  const q = norm(stripPrefix(String(quote ?? '')));
  if (!q) return false;
  return ctx.files.some((f) => f.path.startsWith('changelog/') && norm(stripPrefix(f.text)).includes(q));
}

export function verifyBehaviors(raw: BehaviorFinding[], ctx: PackedContext): Checked<BehaviorFinding>[] {
  const ix = buildIndex(ctx);
  return raw.map((f, i) => {
    const problems: string[] = [];
    const id = `H${i + 1}`;
    const evidence = checkList(ix, f.evidence, 'evidence', problems, (x) => x.section !== 'repo');
    const flow = checkList(ix, f.flow, 'flow', problems);
    const reach = checkList(ix, f.reachable_from, 'reachable_from', problems, (x) => x.section === 'repo');
    const finding: BehaviorFinding = {
      ...f,
      in_changelog: f.in_changelog && changelogHas(ctx, f.changelog_quote),
      evidence: evidence.map((c) => c.cit),
      flow: flow.map((c) => c.cit),
      reachable_from: reach.map((c) => c.cit),
    };
    if (f.in_changelog && !finding.in_changelog) problems.push('changelog quote not found');
    if (!evidence.length) {
      problems.push('no evidence citation verified');
      return { id, status: 'dropped' as const, problems, finding };
    }
    const text = evidence
      .map(({ cit, file }) => linesOf(ix, file).slice(cit.start - 1, cit.end).join('\n'))
      .join('\n');
    const re = CAPABILITY_RE[f.capability];
    if (re && !re.test(text) && !gypEvidence(f.capability, evidence, ix)) {
      problems.push(`cited lines contain no ${f.capability} token`);
      return { id, status: 'weak' as const, problems, finding };
    }
    return { id, status: 'verified' as const, problems, finding };
  });
}

/** Snippets (±4 lines of context) for every citation in non-dropped findings, keyed `${path}:${start}-${end}`. */
export function buildSnippets(
  breaks: Checked<BreakFinding>[],
  behaviors: Checked<BehaviorFinding>[],
  ctx: PackedContext,
): Record<string, Snippet> {
  const ix = buildIndex(ctx);
  const out: Record<string, Snippet> = {};
  const add = (c: Citation) => {
    const file = ix.byPath.get(c.path);
    if (!file) return;
    const key = `${c.path}:${c.start}-${c.end}`;
    if (out[key]) return;
    const all = linesOf(ix, file);
    const from = Math.max(1, c.start - 4);
    const to = Math.min(all.length, c.end + 4);
    out[key] = { path: c.path, start: from, lines: all.slice(from - 1, to), highlight: [c.start, c.end] };
  };
  for (const b of breaks) {
    if (b.status === 'dropped') continue;
    add(b.finding.user_site);
    b.finding.cause.forEach(add);
    // more_sites get no snippets: up to ~200 per finding would bloat the report
  }
  for (const h of behaviors) {
    if (h.status === 'dropped') continue;
    h.finding.evidence.forEach(add);
    h.finding.flow.forEach(add);
    h.finding.reachable_from.forEach(add);
  }
  return out;
}
