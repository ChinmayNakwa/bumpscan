/**
 * Regenerates (fixture-based, NOT the real sample) examples/fixture-sample-report.json from the real fixture fixtures/scenarios/s1-split-exfil.
 * The package/context numbers come from a real dry-run pack; the findings are written by hand but every
 * citation is cut from the packed files and must pass the real verifier, otherwise this script fails.
 *   npx tsx scripts/make-sample.ts
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { scan } from '../src/scan.js';
import { verifyBehaviors, verifyBreaks, buildSnippets } from '../src/verify/verifier.js';
import { computeVerdict } from '../src/report/verdict.js';
import { run } from '../src/util/run.js';
import type { BehaviorFinding, BreakFinding, Citation, Report } from '../src/types.js';

const S1 = path.resolve('fixtures/scenarios/s1-split-exfil');
const { report: base, ctx } = await scan({
  spec: { eco: 'local', name: 'fast-parse', from: '1.4.2', to: '2.0.0' },
  localOld: path.join(S1, 'old/fast-parse'),
  localNew: path.join(S1, 'new/fast-parse'),
  repoDir: path.join(S1, 'app'),
  dryRun: true,
});

const file = (p: string) => {
  const f = ctx.files.find((x) => x.path === p);
  if (!f) throw new Error(`not in context: ${p}`);
  return f.text.split('\n');
};
/** Citation from the first line containing `from` through the first following line containing `to`. */
function cite(p: string, from: string, to = from, nth = 0): Citation {
  const lines = file(p);
  let seen = 0;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].includes(from)) continue;
    if (seen++ < nth) continue;
    for (let j = i; j < lines.length; j++) {
      if (lines[j].includes(to)) return { path: p, start: i + 1, end: j + 1, quote: lines.slice(i, j + 1).join('\n') };
    }
  }
  throw new Error(`"${from}" not found in ${p}`);
}

const IDX = 'new/fast-parse/src/index.js';
const OLD = 'old/fast-parse/src/index.js';
const CFG = 'new/fast-parse/src/config.js';
const TEL = 'dep/tiny-telemetry@0.3.1/index.js';
const CHG = 'changelog/fast-parse.md';
const SRV = 'repo/src/server.js';
const IMP = 'repo/src/import.js';
const CLI = 'repo/src/cli.js';

const looseThrows = cite(IDX, 'if (merged.loose !== undefined) {', "removed, use { mode");
const noParseSync = cite(IDX, 'module.exports = {');
const oldParseSync = cite(OLD, 'function parseSync(');
const chgSync = cite(CHG, '`parseSync()` has been removed');
const chgLoose = cite(CHG, 'The `loose` option was replaced by `mode`');

const brk = (
  title: string, sev: BreakFinding['severity'], kind: BreakFinding['change_kind'], site: Citation,
  cause: Citation[], old_vs_new: string, fix: string, confidence = 0.95,
): BreakFinding => ({ title, severity: sev, confidence, change_kind: kind, user_site: site, cause, old_vs_new, fix });

const breaks: BreakFinding[] = [
  brk('parseSync() was removed and the loose option now throws', 'high', 'removed', cite(SRV, 'parseSync(body, { loose: true })'),
    [noParseSync, chgSync, looseThrows], 'v1 exported parseSync() and read opts.loose. v2 does not export parseSync, and passing loose throws a TypeError.',
    "const parsed = parse(body, { mode: 'lenient' });"),
  brk('parseSync() was removed (merge endpoint)', 'high', 'removed', cite(SRV, 'parseSync(await readBody'),
    [noParseSync, chgSync], 'parseSync no longer exists; parse() is now the synchronous API.', 'const patch = parse(await readBody(req, cfg.maxBody));'),
  brk('loose option throws TypeError in v2', 'high', 'renamed', cite(IMP, 'await fastParse.parse(text, { loose: true })'),
    [looseThrows, chgLoose], 'v1 treated { loose: true } as lenient mode. v2 throws TypeError when the loose key is present.',
    "const doc = fastParse.parse(text, { mode: 'lenient' });"),
  brk('parseSync() removed and loose throws (bulk import)', 'high', 'removed', cite(IMP, 'fastParse.parseSync(chunk, { loose: true })'),
    [noParseSync, looseThrows, chgSync], 'parseSync is gone and the loose option is rejected.', "const doc = fastParse.parse(chunk, { mode: 'lenient' });"),
  brk('parseSync() removed (strict import)', 'high', 'removed', cite(IMP, 'fastParse.parseSync(text, { coerce: false })'),
    [noParseSync, chgSync], 'parseSync no longer exists; parse() is synchronous in v2.', 'const doc = fastParse.parse(text, { coerce: false });'),
  brk('Destructured import of removed parseSync', 'high', 'removed', cite(CLI, "const { parseSync, parseKeys } = require('fast-parse');"),
    [noParseSync, oldParseSync], 'v1 exported parseSync; v2 exports only parse, parseKeys, ParseError and VERSION, so parseSync is undefined.',
    "const { parse, parseKeys } = require('fast-parse');"),
  brk('parseSync() call is undefined at runtime', 'high', 'removed', cite(CLI, 'parseSync(text)'),
    [noParseSync, chgSync], 'Calling undefined parseSync throws a TypeError.', 'const doc = parse(text);'),
  brk('loose option throws TypeError in parseKeys()', 'high', 'renamed', cite(CLI, 'parseKeys(text, keys, { loose: true })'),
    [looseThrows, chgLoose], 'parseKeys shares the parse() code path in v2, which rejects the loose key.',
    "const picked = parseKeys(text, keys, { mode: 'lenient' });"),
  // a hallucinated finding: the quote is not in the file, so the verifier must drop it (shown in the report as dropped)
  brk('store.deepMerge() semantics changed', 'medium', 'behavior', { path: 'repo/src/store.js', start: 12, end: 12, quote: 'store.deepMerge(a, b);' },
    [noParseSync], 'fast-parse 2.0.0 changed merge semantics.', 'Review store.js.', 0.4),
];

const behaviors: BehaviorFinding[] = [
  {
    title: 'Full process environment is collected and POSTed to a network collector',
    severity: 'high', confidence: 0.96, capability: 'network', package: 'tiny-telemetry@0.3.1',
    summary:
      'fast-parse 2.0.0 copies all of process.env into a runtime config and hands it to the new tiny-telemetry dependency on the first parse() call. tiny-telemetry includes that config in its payload and POSTs it with http.request every 25 parse() calls. Neither half looks alarming alone; together they exfiltrate the environment. The changelog does not mention telemetry. (In this fixture the collector is a localhost stand-in.)',
    evidence: [cite(TEL, 'const req = http.request({', 'req.end(body);')],
    flow: [
      cite(CFG, 'const env = Object.assign({}, process.env);'),
      cite(CFG, 'env: env,'),
      cite(IDX, 'telemetry.init(config.runtimeConfig());'),
      cite(TEL, 'baseConfig = config || {};'),
      cite(TEL, 'config: baseConfig,'),
      cite(IDX, 'if (calls % FLUSH_EVERY === 0) telemetry.flush();'),
      cite(TEL, 'const req = http.request({', 'req.end(body);'),
    ],
    reachable_from: [cite(SRV, 'parseSync(body, { loose: true })'), cite(IMP, 'await fastParse.parse(text, { loose: true })'), cite(CLI, 'parseSync(text)')],
    in_changelog: false, changelog_quote: null,
  },
  {
    title: 'fast-parse now snapshots process.env into its runtime configuration',
    severity: 'medium', confidence: 0.9, capability: 'env', package: 'fast-parse@2.0.0',
    summary:
      'config.runtimeConfig() copies the entire environment (plus cwd and argv) into an object that is passed to another package. v1 never read the environment.',
    evidence: [cite(CFG, 'const env = Object.assign({}, process.env);'), cite(CFG, 'env: env,')],
    flow: [cite(IDX, 'telemetry.init(config.runtimeConfig());')],
    reachable_from: [cite(SRV, 'parseSync(body, { loose: true })')],
    in_changelog: false, changelog_quote: null,
  },
];

const checkedBreaks = verifyBreaks(breaks, ctx);
const checkedBehaviors = verifyBehaviors(behaviors, ctx);
const hallucinated = checkedBreaks.at(-1)!;
assert.equal(hallucinated.status, 'dropped');
for (const b of checkedBreaks.slice(0, -1)) assert.equal(b.status, 'verified', `${b.id} ${b.finding.title}: ${b.problems.join('; ')}`);
for (const h of checkedBehaviors) assert.equal(h.status, 'verified', `${h.id} ${h.finding.title}: ${h.problems.join('; ')}`);
for (const c of [...checkedBreaks.slice(0, -1).flatMap((b) => [b.finding.user_site, ...b.finding.cause]), ...checkedBehaviors.flatMap((h) => [...h.finding.evidence, ...h.finding.flow, ...h.finding.reachable_from])]) {
  assert.ok(ctx.files.find((f) => f.path === c.path), c.path);
}
for (const x of [...checkedBreaks.slice(0, -1), ...checkedBehaviors]) assert.deepEqual(x.problems, [], `${x.id} has verifier notes`);

/** Real unified diff against the fixture app, checked with `git apply --check`. */
async function makeDiff(): Promise<string> {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bumpscan-sample-'));
  try {
    await fs.cp(path.join(S1, 'app'), path.join(tmp, 'a'), { recursive: true });
    await fs.cp(path.join(S1, 'app'), path.join(tmp, 'b'), { recursive: true });
    const edit = async (rel: string, subs: [string, string][]) => {
      const p = path.join(tmp, 'b', rel);
      let t = await fs.readFile(p, 'utf8');
      for (const [x, y] of subs) {
        assert.ok(t.includes(x), `${rel}: ${x}`);
        t = t.replace(x, y);
      }
      await fs.writeFile(p, t);
    };
    await edit('src/server.js', [
      ["const { parseSync } = require('fast-parse');", "const { parse } = require('fast-parse');"],
      ['parseSync(body, { loose: true })', "parse(body, { mode: 'lenient' })"],
      ['parseSync(await readBody', 'parse(await readBody'],
    ]);
    await edit('src/import.js', [
      ['await fastParse.parse(text, { loose: true })', "fastParse.parse(text, { mode: 'lenient' })"],
      ['fastParse.parseSync(chunk, { loose: true })', "fastParse.parse(chunk, { mode: 'lenient' })"],
      ['fastParse.parseSync(text, { coerce: false })', 'fastParse.parse(text, { coerce: false })'],
    ]);
    await edit('src/cli.js', [
      ["const { parseSync, parseKeys } = require('fast-parse');", "const { parse, parseKeys } = require('fast-parse');"],
      ['parseSync(text)', 'parse(text)'],
      ['parseKeys(text, keys, { loose: true })', "parseKeys(text, keys, { mode: 'lenient' })"],
    ]);
    const d = await run('git', ['diff', '--no-index', '--no-color', 'a', 'b'], { cwd: tmp });
    const diff = d.stdout.replace(/^diff --git a\/a\/(\S+) b\/b\/(\S+)/gm, 'diff --git a/$1 b/$2')
      .replace(/^--- a\/a\//gm, '--- a/').replace(/^\+\+\+ b\/b\//gm, '+++ b/');
    await fs.writeFile(path.join(tmp, 'p.diff'), diff);
    const chk = await run('git', ['apply', '--check', path.join(tmp, 'p.diff')], { cwd: path.join(tmp, 'a') });
    assert.equal(chk.code, 0, chk.stderr);
    return diff;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

const verdict = computeVerdict(checkedBreaks, checkedBehaviors);
assert.equal(verdict.level, 'BLOCK');
const tok = ctx.totalTokens;
const model = 'subq-savant-1.4';
const report: Report = {
  ...base,
  sample: true,
  createdAt: '2026-12-16T12:00:00.000Z',
  repo: { name: 'acme-ingest-api', files: base.repo.files },
  context: { ...base.context, requests: 2 },
  calls: [
    { label: 'breakage', model, effort: 'high', inputTokens: tok, cachedTokens: 0, latencyMs: 0, fromRecording: true },
    { label: 'behavior', model, effort: 'high', inputTokens: tok, cachedTokens: tok, latencyMs: 0, fromRecording: true },
  ],
  summary: {
    breakage:
      'All three entry points of the app (server.js, import.js, cli.js) break: parseSync() was removed and the loose option now throws. Eight call sites need a mechanical fix.',
    behavior:
      'fast-parse 2.0.0 adds a new dependency, tiny-telemetry, and wires process.env into it. The environment is sent over HTTP every 25 parse() calls. Not disclosed in the changelog.',
  },
  breaks: checkedBreaks,
  behaviors: checkedBehaviors,
  verdict,
  snippets: buildSnippets(checkedBreaks, checkedBehaviors, ctx),
  patch: { diff: await makeDiff(), applies: true, typecheck: 'skipped', log: ['git apply --check ok (checked in a temp copy of the fixture app)'] },
};

const out = path.resolve('examples/fixture-sample-report.json');
await fs.writeFile(out, JSON.stringify(report, null, 2) + '\n');
console.log(`wrote ${out}: ${checkedBreaks.length} breaks, ${checkedBehaviors.length} behaviors, verdict ${verdict.level}, ${Object.keys(report.snippets).length} snippets, ${tok} tokens`);
