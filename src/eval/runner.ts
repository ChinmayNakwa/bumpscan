import fs from 'node:fs/promises';
import path from 'node:path';
import { runBaselinesFor } from './run-baselines.js';
import { fetchPr } from './github.js';
import { concreteVersion, findVersionChange, goldFiles } from './manifest.js';
import { goldHunks, scoreHunks } from './hunks.js';
import { prf } from './metrics.js';
import { installedVersion, remoteInstalledVersion } from './lockfile.js';
import { typesPackageName } from '../resolve/companion.js';
import { runPlanted } from './planted.js';
import { renderMarkdown, type CaseResult, type Results } from './render.js';
import type { EvalCase } from './cases.js';
import { renderHtml } from '../report/html.js';
import { scan } from '../scan.js';
import { cacheRoot, runOk, run } from '../util/run.js';

/**
 * Replays real migration PRs: GitHub API -> base sha + changed files -> versions from the manifest
 * diff (or case.from/to) -> clone (blob:none) + checkout base into cacheRoot()/repos -> scan() ->
 * predicted files vs filtered gold files -> P/R/F1, plus baselines -> results.json + results.md.
 * Resumable: cases already in results.json are skipped unless force.
 */
export async function runEval(opts: {
  casesFile?: string;
  only?: string[];
  baselines?: string[];
  outDir: string;
  force?: boolean;
  planted?: boolean;
  /** resolve, fetch and pack only: no model calls, no baselines */
  dryRun?: boolean;
  scenariosDir?: string;
  log?: (m: string) => void;
}): Promise<void> {
  const log = opts.log ?? (() => {});
  const cases: EvalCase[] = JSON.parse(await fs.readFile(opts.casesFile ?? 'eval/cases.json', 'utf8'));
  const baselines = opts.baselines ?? ['b1', 'b2'];
  await fs.mkdir(opts.outDir, { recursive: true });
  const jsonPath = path.join(opts.outDir, 'results.json');
  let results: Results = { generatedAt: '', cases: [], planted: [] };
  try {
    results = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
  } catch {
    /* fresh */
  }
  const save = async () => {
    results.generatedAt = new Date().toISOString();
    await fs.writeFile(jsonPath, JSON.stringify(results, null, 2));
    await fs.writeFile(path.join(opts.outDir, 'results.md'), renderMarkdown(results));
  };

  for (const c of cases) {
    if (opts.only?.length && !opts.only.includes(c.id)) continue;
    const prev = results.cases.find((r) => r.id === c.id);
    if (prev && !prev.error && !opts.force) {
      log(`skip ${c.id} (done)`);
      continue;
    }
    log(`case ${c.id}`);
    let r: CaseResult;
    try {
      r = await runCase(c, baselines, opts.outDir, log, !!opts.dryRun);
    } catch (e) {
      r = {
        id: c.id, repo: c.repo, pr: c.pr, pkg: c.pkg, gold: [], goldAll: 0, tokens: 0, latencyMs: 0,
        behaviorHigh: 0, systems: {}, error: (e as Error).message.split('\n')[0],
      };
      log(`  error: ${r.error}`);
    }
    results.cases = [...results.cases.filter((x) => x.id !== c.id), r];
    const order = new Map(cases.map((x, i) => [x.id, i]));
    results.cases.sort((a, b) => (order.get(a.id) ?? 99) - (order.get(b.id) ?? 99));
    await save();
  }

  if (opts.planted !== false && !opts.only?.length) {
    results.planted = await runPlanted(opts.scenariosDir, log);
  }
  await save();
}

export async function ensureCheckout(repo: string, sha: string): Promise<string> {
  const dir = path.join(cacheRoot(), 'repos', repo.replace('/', '__'));
  const exists = await fs.stat(path.join(dir, '.git')).then(() => true, () => false);
  if (!exists) {
    await fs.mkdir(path.dirname(dir), { recursive: true });
    await runOk('git', ['clone', '--filter=blob:none', '--no-checkout', `https://github.com/${repo}`, dir], { timeoutMs: 15 * 60_000 });
  }
  const have = await run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: dir });
  if (have.code !== 0) await runOk('git', ['fetch', 'origin', sha], { cwd: dir, timeoutMs: 15 * 60_000 });
  await runOk('git', ['checkout', '-f', '--detach', sha], { cwd: dir, timeoutMs: 15 * 60_000 });
  return dir;
}

async function runCase(c: EvalCase, baselines: string[], outDir: string, log: (m: string) => void, dryRun = false): Promise<CaseResult> {
  const pr = await fetchPr(c.repo, c.pr);
  let from = c.from;
  let to = c.to;
  if (!from || !to) {
    const vc = findVersionChange(pr.files, c.pkg, c.subdir);
    if (!vc) throw new Error(`no manifest change for ${c.pkg} in PR files`);
    from = await concreteVersion(c.pkg, vc.from);
    to = await concreteVersion(c.pkg, vc.to);
  }
  const gold = goldFiles(pr.files.map((f) => f.filename), c.subdir, c.eco);
  const hunks = goldHunks(pr.files, c.subdir, c.eco);
  const checkout = await ensureCheckout(c.repo, pr.baseSha);
  const repoDir = c.subdir ? path.join(checkout, c.subdir) : checkout;
  if (!c.from) {
    const locked = await installedVersion(repoDir, checkout, c.pkg);
    if (locked) {
      log(`  lockfile at base: ${c.pkg}@${locked} (manifest range gave ${from})`);
      from = locked;
    }
  }
  if (!c.to && pr.headSha) {
    const locked = await remoteInstalledVersion(pr.headRepo ?? c.repo, pr.headSha, c.subdir, c.pkg);
    if (locked) {
      log(`  lockfile at head: ${c.pkg}@${locked} (manifest range gave ${to})`);
      to = locked;
    }
  }
  // companion @types: replay what the PR really did to @types/<pkg> in the head lockfile
  let typesTo: string | undefined;
  let companionTypes: boolean | undefined;
  const typesName = c.eco === 'npm' ? typesPackageName(c.pkg) : null;
  if (typesName && pr.headSha) {
    const [atBase, atHead] = [
      await installedVersion(repoDir, checkout, typesName),
      await remoteInstalledVersion(pr.headRepo ?? c.repo, pr.headSha, c.subdir, typesName),
    ];
    if (atHead && atBase && atHead !== atBase) {
      typesTo = atHead;
      log(`  head lockfile: ${typesName} ${atBase} -> ${atHead}`);
    } else if (atHead && atBase) {
      companionTypes = false;
      log(`  head lockfile: ${typesName} unchanged at ${atHead}; no companion`);
    }
  }
  log(`  ${c.pkg} ${from} -> ${to}, gold ${gold.length}/${pr.files.length}`);

  const t0 = Date.now();
  const { report } = await scan({
    spec: { eco: c.eco, name: c.pkg, from, to },
    repoDir,
    typesTo,
    companionTypes,
    dryRun,
    calls: { breakage: true, behavior: true },
  });
  const latencyMs = Date.now() - t0;
  const sitePaths = (st: string[]) => [
    ...new Set(report.breaks.filter((b) => st.includes(b.status)).map((b) => b.finding.user_site.path.replace(/^repo\//, ''))),
  ];
  const verified = sitePaths(['verified']);
  const weak = sitePaths(['verified', 'weak']);
  const caseDir = path.join(outDir, c.id);
  await fs.mkdir(caseDir, { recursive: true });
  await fs.writeFile(path.join(caseDir, 'report.json'), JSON.stringify(report, null, 2));
  await fs.writeFile(path.join(caseDir, 'report.html'), await renderHtml(report));
  const cites = report.breaks
    .filter((b) => b.status === 'verified')
    .flatMap((b) => [b.finding.user_site, ...b.finding.cause])
    .filter((ct) => ct.path.startsWith('repo/'))
    .map((ct) => ({ path: ct.path.replace(/^repo\//, ''), start: ct.start, end: ct.end }));
  const systems: CaseResult['systems'] = {
    bumpscan: { predicted: verified, prf: prf(verified, gold), prfWeak: prf(weak, gold), cites, hunk: scoreHunks(cites, hunks), tokens: report.context.totalTokens, latencyMs },
  };
  const bl = dryRun ? {} : await runBaselinesFor(baselines, { caseId: c.id, eco: c.eco, pkg: c.pkg, from, to, repoDir }, gold, hunks, log);
  for (const [n, sr] of Object.entries(bl)) {
    await fs.writeFile(path.join(caseDir, `${n}.json`), JSON.stringify(sr, null, 2));
  }
  Object.assign(systems, bl);
  return {
    id: c.id, repo: c.repo, pr: c.pr, pkg: c.pkg, from, to, baseSha: pr.baseSha, subdir: c.subdir,
    gold, goldHunks: hunks, goldAll: pr.files.length, tokens: report.context.totalTokens, latencyMs,
    behaviorHigh: report.behaviors.filter((b) => b.status === 'verified' && b.finding.severity === 'high').length,
    systems,
  };
}
