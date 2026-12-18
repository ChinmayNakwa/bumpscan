#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { shellArg, missingToolError } from './util/run.js';
import { parseAddSpec, parseSpec } from './resolve/spec.js';
import { resolveNpmVersion } from './resolve/npm.js';
import { resolvePypiVersion } from './resolve/pypi.js';
import { shortcutFrom } from './resolve/shortcut.js';
import { installedWithFallback } from './resolve/installed.js';
import { checkApiKey } from './llm/keycheck.js';
import { TOOL_VERSION } from './scan.js';
import { scanAdd } from './add.js';
import { installCommand, mayInstall } from './install.js';
import { scan } from './scan.js';
import { effectiveLevel } from './report/verdict.js';
import { formatTerminal } from './report/terminal.js';
import { writeRunOutputs } from './report/outputs.js';
import { openReport } from './util/open.js';
import { cmdOutdated } from './outdated.js';
import { runEval } from './eval/runner.js';
import type { Ecosystem, Report } from './types.js';

const HELP = `bumpscan - review a package before you install it, and an upgrade before you merge it

Usage:
  bumpscan add <pkg>[@version] [options]   review a new package before installing (npm; pypi: prefix for PyPI)
  bumpscan scan <spec> [options]        e.g. express@4.21.2..5.1.0   pypi:requests@2.31.0..2.32.3
                                        or express / express@5.1.0 (from = the version this repo uses now)
  bumpscan outdated [--repo DIR] [--eco npm|pypi] [--json]   list direct dependencies with newer releases + scan commands
  bumpscan render <report.json> [--out DIR] [--open]
  bumpscan --version                    print the version (also: -v, version)
  bumpscan eval [cases.json] [--cases id,id] [--baselines b1,b2] [--out DIR] [--resume] [--reverify] [--force] [--dry-run] [--no-expand]

add options:
  --repo DIR          where to install (default .); only packed into the context with --pack-repo
  --pack-repo         also pack that repo into the context (default off)
  --eco local --new DIR [--old DIR]   review a local package folder (name/version from its package.json); no --old = first release
  --eco npm|pypi, --out, --max-tokens, --effort, --min-age, --dry-run, --html/--no-html, --sarif, --fail-on as for scan
  --install           after the review, install the exact reviewed version if the verdict allows (GO)
  --allow-review      with --install, also install on REVIEW (never on BLOCK)
  Exit code 2 when --install is refused because of the verdict.

scan options:
  --repo DIR          repository to analyse (default .)
  --eco npm|pypi|local  ecosystem when the spec has no prefix (default npm)
  --old DIR --new DIR   old/new package folders (eco local)
  --out DIR           output folder (default ./bumpscan-out)
  --max-tokens N      context budget (default 3400000)
  --effort low|high|max
  --min-age <days>    flag releases younger than this many days (default 7, 0 disables)
  --full-old          include every old file, not only changed ones
  --types-to <ver>    target version of the companion @types/<pkg> (default: newest with the new major)
  --no-types          do not bring in the companion @types/<pkg> upgrade
  --dry-run           resolve, fetch and pack only; no API call
  --no-breakage       skip the "what breaks" call
  --no-behavior       skip the "new behavior" call
  --no-expand         skip the deterministic search for more sites of each broken API (or BUMPSCAN_NO_EXPAND=1)
  --patch             also ask for a patch (checked with git apply in a temp copy)
  --typecheck         run tsc --noEmit on the patched temp copy
  --json              (the .json report is always written)
  --html / --no-html  write the .html report (default on)
  --sarif             write a .sarif file too
                      files go in --out as <name>_<from>-<to>_<date>_<time>.{json,html,sarif,patch}
                      (add mode: add_<name>_<version>_<date>_<time>); index.html lists every run
  --fail-on block|review   exit 2 when the verdict is at least this bad
  --open              open the HTML report in your default browser when done (also for add and render)
  -h, --help
  -v, --version

Env: SUBQ_API_KEY (required for live calls), SUBQ_BASE_URL, BUMPSCAN_MODEL, BUMPSCAN_LLM=auto|replay|live,
     BUMPSCAN_RECORDINGS, BUMPSCAN_NO_KEY_CHECK=1 (skip the early API-key check).
Exit codes: 0 ok, 2 verdict met --fail-on, 1 error.`;

const log = (m: string) => process.stderr.write(`[bumpscan] ${m}\n`);

function parseMinAge(v?: string): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!v.trim() || !Number.isFinite(n) || n < 0) throw new Error(`bad --min-age ${v} (days, 0 disables)`);
  return n;
}

async function cmdScan(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: 'string', default: '.' },
      eco: { type: 'string', default: 'npm' },
      old: { type: 'string' },
      new: { type: 'string' },
      out: { type: 'string', default: './bumpscan-out' },
      'max-tokens': { type: 'string' },
      effort: { type: 'string' },
      'min-age': { type: 'string' },
      'full-old': { type: 'boolean', default: false },
      'types-to': { type: 'string' },
      'no-types': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'no-breakage': { type: 'boolean', default: false },
      'no-behavior': { type: 'boolean', default: false },
      'no-expand': { type: 'boolean', default: false },
      patch: { type: 'boolean', default: false },
      typecheck: { type: 'boolean', default: false },
      json: { type: 'boolean', default: false },
      html: { type: 'boolean', default: true },
      'no-html': { type: 'boolean', default: false },
      sarif: { type: 'boolean', default: false },
      'fail-on': { type: 'string' },
      open: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (!positionals[0]) throw new Error('missing <spec>, e.g. express@4.21.2..5.1.0');
  if (!['npm', 'pypi', 'local'].includes(values.eco!)) throw new Error(`bad --eco ${values.eco}`);
  if (values.effort && !['low', 'high', 'max'].includes(values.effort)) throw new Error(`bad --effort ${values.effort}`);
  if (values['fail-on'] && !['block', 'review'].includes(values['fail-on'])) throw new Error(`bad --fail-on ${values['fail-on']}`);
  if (!values['dry-run']) await checkApiKey();
  let spec;
  if (positionals[0].includes('..')) spec = parseSpec(positionals[0], values.eco as Ecosystem);
  else {
    // upgrade shortcut: from = the version this repo uses now
    const a = parseAddSpec(positionals[0], values.eco as Ecosystem);
    if (a.eco === 'local') throw new Error('the upgrade shortcut needs npm or pypi; use --old/--new for local');
    const found = await installedWithFallback(a.eco, a.name, values.repo!);
    if (found?.source) log(`current version from ${found.source}: ${a.name} ${found.version}`);
    const from = found?.version;
    if (!from) throw new Error(`${a.name} is not a dependency of this repo; use \`bumpscan add ${a.name}\` to review it before installing`);
    spec = { eco: a.eco, name: a.name, from: shortcutFrom(a.eco, a.name, from), to: a.version };
    const resolve = a.eco === 'npm' ? resolveNpmVersion : resolvePypiVersion;
    const [rf, rt] = await Promise.all([resolve(spec.name, spec.from), resolve(spec.name, spec.to)]);
    if (rf === rt) {
      console.log(`${a.name} is already at ${a.version === 'latest' ? 'the latest version ' : ''}${rt}; nothing to review`);
      return 0;
    }
  }
  if (spec.eco === 'local' && (!values.old || !values.new)) throw new Error('--eco local needs --old and --new');

  const { report } = await scan({
    spec,
    localOld: values.old,
    localNew: values.new,
    repoDir: values.repo!,
    maxTokens: values['max-tokens'] ? Number(values['max-tokens']) : undefined,
    effort: values.effort as 'low' | 'high' | 'max' | undefined,
    minAgeDays: parseMinAge(values['min-age']),
    fullOld: values['full-old'],
    typesTo: values['types-to'],
    companionTypes: !values['no-types'],
    dryRun: values['dry-run'],
    calls: { breakage: !values['no-breakage'], behavior: !values['no-behavior'], patch: values.patch },
    expand: !values['no-expand'],
    typecheck: values.typecheck,
    log,
  });

  await writeOutputs(report, { out: values.out!, html: values.html && !values['no-html'], sarif: values.sarif, patch: values.patch, repoDir: values.repo, open: values.open });
  return exitFor(report, values['fail-on']);
}

async function writeOutputs(report: Report, o: { out: string; html: boolean; sarif: boolean; patch?: boolean; repoDir?: string; open?: boolean }): Promise<void> {
  const w = await writeRunOutputs(report, o);
  console.log(formatTerminal(report));
  log(`wrote ${[w.json, w.html, w.sarif, w.patch].filter(Boolean).join(', ')}`);
  log(`report: ${w.html ?? w.json}`);
  log(`index:  ${w.index}`);
  if (o.open) openReport(w.html, log);
}

function exitFor(report: Report, failOn?: string): number {
  const lvl = effectiveLevel(report);
  if (failOn === 'block' && lvl === 'BLOCK') return 2;
  if (failOn === 'review' && (lvl === 'BLOCK' || lvl === 'REVIEW')) return 2;
  return 0;
}

async function cmdAdd(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      repo: { type: 'string', default: '.' },
      'pack-repo': { type: 'boolean', default: false },
      eco: { type: 'string', default: 'npm' },
      old: { type: 'string' },
      new: { type: 'string' },
      out: { type: 'string', default: './bumpscan-out' },
      'max-tokens': { type: 'string' },
      effort: { type: 'string' },
      'min-age': { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      install: { type: 'boolean', default: false },
      'allow-review': { type: 'boolean', default: false },
      html: { type: 'boolean', default: true },
      'no-html': { type: 'boolean', default: false },
      sarif: { type: 'boolean', default: false },
      'fail-on': { type: 'string' },
      open: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return 0;
  }
  const local = values.eco === 'local';
  if (!local && !positionals[0]) throw new Error('missing <pkg>, e.g. express or pypi:requests@2.32.3');
  if (!['npm', 'pypi', 'local'].includes(values.eco!)) throw new Error(`bad --eco ${values.eco}`);
  if (local && !values.new) throw new Error('--eco local needs --new DIR (and optionally --old DIR for the previous release)');
  if (local && values.install) throw new Error('--install is not available for --eco local');
  if (values.effort && !['low', 'high', 'max'].includes(values.effort)) throw new Error(`bad --effort ${values.effort}`);
  if (values['fail-on'] && !['block', 'review'].includes(values['fail-on'])) throw new Error(`bad --fail-on ${values['fail-on']}`);
  if (!values['dry-run']) await checkApiKey();
  const spec = local ? { eco: 'local' as const, name: '', version: '' } : parseAddSpec(positionals[0], values.eco as Ecosystem);
  const { report } = await scanAdd({
    spec,
    localNew: local ? path.resolve(values.new!) : undefined,
    localOld: local && values.old ? path.resolve(values.old) : undefined,
    repoDir: values['pack-repo'] ? values.repo! : undefined,
    maxTokens: values['max-tokens'] ? Number(values['max-tokens']) : undefined,
    effort: values.effort as 'low' | 'high' | 'max' | undefined,
    minAgeDays: parseMinAge(values['min-age']),
    dryRun: values['dry-run'],
    log,
  });
  await writeOutputs(report, { out: values.out!, html: values.html && !values['no-html'], sarif: values.sarif, open: values.open });

  if (local) return exitFor(report, values['fail-on']);
  const { eco, name, to } = report.target;
  const ic = await installCommand(eco, name, to, path.resolve(values.repo!));
  const level = report.verdict.level;
  if (values.install) {
    if (!mayInstall(level, values['allow-review'])) {
      console.log(`not installing: verdict ${level}${level === 'REVIEW' ? ' (use --allow-review to install anyway)' : ''}`);
      return 2;
    }
    console.log(`install: ${ic.display}`);
    const code = await new Promise<number>((resolve, reject) => {
      const cwd = path.resolve(values.repo!);
      const c = process.platform === 'win32'
        ? spawn([ic.cmd, ...ic.args].map((a) => shellArg(a)).join(' '), { cwd, stdio: 'inherit', shell: true })
        : spawn(ic.cmd, ic.args, { cwd, stdio: 'inherit' });
      c.on('error', (e) => reject((e as NodeJS.ErrnoException).code === 'ENOENT' ? missingToolError(ic.cmd) : e));
      c.on('close', (n) => resolve(n ?? 1));
    });
    if (code !== 0) return 1;
  } else if (level === 'GO' || level === 'REVIEW') {
    console.log(`to install: ${ic.display}`);
  }
  return exitFor(report, values['fail-on']);
}

async function cmdRender(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { out: { type: 'string', default: './bumpscan-out' }, open: { type: 'boolean', default: false } },
  });
  if (!positionals[0]) throw new Error('usage: bumpscan render <report.json> [--out DIR] [--open]');
  const report = JSON.parse(await fs.readFile(positionals[0], 'utf8')) as Report;
  // same per-run layout as scan/add: unique stem from the report, plus a json copy so the index can list it
  const w = await writeRunOutputs(report, { out: values.out!, html: true });
  log(`wrote ${w.html} (and ${w.json})`);
  log(`index:  ${w.index}`);
  if (values.open) openReport(w.html, log);
  return 0;
}

async function cmdEval(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cases: { type: 'string' },
      baselines: { type: 'string' },
      out: { type: 'string', default: './bumpscan-out/eval' },
      force: { type: 'boolean', default: false },
      resume: { type: 'boolean', default: false },
      reverify: { type: 'boolean', default: false },
      'planted-only': { type: 'boolean', default: false },
      'no-planted': { type: 'boolean', default: false },
      'no-expand': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  });
  if (values['no-expand']) process.env.BUMPSCAN_NO_EXPAND = '1';
  await runEval({
    casesFile: positionals[0],
    only: values.cases?.split(',').filter(Boolean),
    baselines: values.baselines?.split(',').filter(Boolean),
    outDir: values.out!,
    force: values.force,
    resume: values.resume,
    reverify: values.reverify,
    plantedOnly: values['planted-only'],
    planted: !values['no-planted'] && !values['dry-run'],
    dryRun: values['dry-run'],
    log,
  });
  return 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    console.log(HELP);
    return 0;
  }
  if (cmd === '--version' || cmd === '-v' || cmd === 'version') {
    console.log(`bumpscan ${TOOL_VERSION}`);
    return 0;
  }
  if (cmd === 'add') return cmdAdd(rest);
  if (cmd === 'scan') return cmdScan(rest);
  if (cmd === 'render') return cmdRender(rest);
  if (cmd === 'outdated') return cmdOutdated(rest);
  if (cmd === 'eval') return cmdEval(rest);
  throw new Error(`unknown command "${cmd}". Try --help`);
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`bumpscan: ${(e as Error).message}`);
    process.exit(1);
  },
);
