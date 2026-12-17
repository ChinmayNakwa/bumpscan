import fs from 'node:fs/promises';
import path from 'node:path';
import { scan } from '../scan.js';
import { scanAdd } from '../add.js';
import { parseAddSpec, parseSpec, type AddSpec, type UpgradeSpec } from '../resolve/spec.js';
import { renderHtml } from '../report/html.js';
import { toSarif } from '../report/sarif.js';
import { formatTerminal } from '../report/terminal.js';
import type { Report, VerdictLevel } from '../types.js';
import { detectChanges } from './detect.js';
import { MARKER, buildComment, buildNoopComment, worstVerdict, WORST, type PackageOutcome } from './comment.js';

type FailOn = 'none' | 'review' | 'block';

const env = (k: string) => process.env[k]?.trim() || undefined;
const flag = (k: string, d: boolean) => {
  const v = env(k);
  return v === undefined ? d : !/^(false|0|no|off)$/i.test(v);
};
const safeName = (s: string) => s.replace(/^@/, '').replace(/[^A-Za-z0-9._-]+/g, '_');

/** `name@a..b` is an upgrade; `name`, `name@ver` and `pypi:name@ver` (no "..") are new dependencies. */
export function parsePackagesInput(input: string | undefined): { upgrades: UpgradeSpec[]; adds: AddSpec[] } {
  const upgrades: UpgradeSpec[] = [];
  const adds: AddSpec[] = [];
  for (const s of (input ?? '').split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)) {
    if (s.includes('..')) upgrades.push(parseSpec(s));
    else adds.push(parseAddSpec(s));
  }
  return { upgrades, adds };
}

const upgradeLabel = (s: UpgradeSpec) => `${s.name} ${s.from} -> ${s.to}`;
const addLabel = (s: AddSpec) => `new: ${s.name} ${s.version}`;

export function shouldFail(failOn: FailOn, worst: VerdictLevel): boolean {
  if (failOn === 'none') return false;
  return WORST[worst] >= WORST[failOn === 'review' ? 'REVIEW' : 'BLOCK'];
}

async function gh(method: string, url: string, token: string, body?: unknown): Promise<any> {
  const res = await fetch(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'bumpscan-action',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`GitHub API ${method} ${url} -> ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? undefined : res.json();
}

async function upsertComment(api: string, repo: string, pr: number, token: string, body: string): Promise<void> {
  let existing: number | undefined;
  for (let page = 1; page < 20 && !existing; page++) {
    const list = await gh('GET', `${api}/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`, token);
    existing = list.find((c: any) => typeof c.body === 'string' && c.body.includes(MARKER))?.id;
    if (list.length < 100) break;
  }
  if (existing) await gh('PATCH', `${api}/repos/${repo}/issues/comments/${existing}`, token, { body });
  else await gh('POST', `${api}/repos/${repo}/issues/${pr}/comments`, token, { body });
}

async function setOutputs(o: Record<string, string>): Promise<void> {
  const f = env('GITHUB_OUTPUT');
  const text = Object.entries(o).map(([k, v]) => `${k}=${v}\n`).join('');
  if (f) await fs.appendFile(f, text);
  else process.stdout.write(text);
}

export async function main(): Promise<number> {
  const log = (m: string) => process.stderr.write(`[bumpscan] ${m}\n`);
  const workspace = env('GITHUB_WORKSPACE') ?? process.cwd();
  const failOn = (env('INPUT_FAIL_ON') ?? 'block').toLowerCase() as FailOn;
  if (!['none', 'review', 'block'].includes(failOn)) throw new Error(`fail-on must be none, review or block (got "${failOn}")`);
  const wantComment = flag('INPUT_COMMENT', true);
  const wantSarif = flag('INPUT_SARIF', true);
  const maxTokens = env('INPUT_MAX_TOKENS') ? Number(env('INPUT_MAX_TOKENS')) : undefined;
  const effort = (env('INPUT_EFFORT') ?? 'high') as 'low' | 'high' | 'max';
  const minAgeDays = env('INPUT_MIN_AGE') !== undefined && Number.isFinite(Number(env('INPUT_MIN_AGE'))) && Number(env('INPUT_MIN_AGE')) >= 0 ? Number(env('INPUT_MIN_AGE')) : undefined;
  if (env('INPUT_SUBQ_API_KEY')) process.env.SUBQ_API_KEY = env('INPUT_SUBQ_API_KEY');

  const repo = env('GITHUB_REPOSITORY');
  const token = env('GITHUB_TOKEN');
  const api = env('GITHUB_API_URL') ?? 'https://api.github.com';
  const serverUrl = env('GITHUB_SERVER_URL') ?? 'https://github.com';

  let event: any = {};
  const eventPath = env('GITHUB_EVENT_PATH');
  if (eventPath) event = JSON.parse(await fs.readFile(eventPath, 'utf8').catch(() => '{}'));
  const pr = event.pull_request;
  const headSha: string | undefined = pr?.head?.sha ?? env('GITHUB_SHA');

  let upgrades: UpgradeSpec[] = [];
  let adds: AddSpec[] = [];
  const explicit = parsePackagesInput(env('INPUT_PACKAGES'));
  if (explicit.upgrades.length || explicit.adds.length) ({ upgrades, adds } = explicit);
  else if (pr?.base?.sha && pr?.head?.sha) ({ upgrades, adds } = await detectChanges(workspace, pr.base.sha, pr.head.sha));
  else log('no pull_request event and no `packages` input; nothing to scan');

  const outRoot = path.resolve(workspace, 'bumpscan-out');
  const post = async (body: string) => {
    const summary = env('GITHUB_STEP_SUMMARY');
    if (summary) await fs.appendFile(summary, body.replace(MARKER, '') + '\n').catch(() => {});
    if (!wantComment || !pr?.number || !repo || !token) return;
    try {
      await upsertComment(api, repo, pr.number, token, body);
    } catch (e) {
      log(`warning: could not post PR comment (fork PRs have a read-only token): ${(e as Error).message}`);
    }
  };

  if (!upgrades.length && !adds.length) {
    log('this PR adds or bumps no dependency bumpscan can review');
    await post(buildNoopComment());
    await setOutputs({ verdict: 'GO', 'report-path': '' });
    return 0;
  }
  log(`scanning ${adds.length} new dependenc${adds.length === 1 ? 'y' : 'ies'}: ${adds.map(addLabel).join(', ') || 'none'}`);
  log(`scanning ${upgrades.length} upgrade(s): ${upgrades.map((s) => `${s.name} ${s.from}..${s.to}`).join(', ') || 'none'}`);

  const outcomes: PackageOutcome[] = [];
  const reports: Report[] = [];
  const sarifRuns: unknown[] = [];
  let errors = 0;
  const jobs: { label: string; name: string; run: (l: (m: string) => void) => Promise<{ report: Report }> }[] = [
    ...adds.map((spec) => ({
      label: addLabel(spec),
      name: spec.name,
      run: (l: (m: string) => void) => scanAdd({ spec, maxTokens, effort, minAgeDays, log: l }), // no repoDir: add mode does not pack the repo
    })),
    ...upgrades.map((spec) => ({
      label: upgradeLabel(spec),
      name: spec.name,
      run: (l: (m: string) => void) => scan({ spec, repoDir: workspace, maxTokens, effort, minAgeDays, log: l }),
    })),
  ];
  for (const { label, name, run } of jobs) {
    try {
      const { report } = await run((m) => log(`${name}: ${m}`));
      const dir = path.join(outRoot, safeName(report.mode === 'add' ? `new-${name}` : name));
      await fs.mkdir(dir, { recursive: true });
      const sarif: any = toSarif(report);
      await fs.writeFile(path.join(dir, 'report.json'), JSON.stringify(report, null, 2));
      await fs.writeFile(path.join(dir, 'report.html'), await renderHtml(report));
      await fs.writeFile(path.join(dir, 'report.sarif'), JSON.stringify(sarif, null, 2));
      sarifRuns.push(...(sarif.runs ?? []));
      reports.push(report);
      outcomes.push({ name: label, report });
      process.stderr.write(formatTerminal(report) + '\n');
    } catch (e) {
      errors++;
      const msg = (e as Error).message.split('\n')[0];
      log(`error scanning ${label}: ${msg}`);
      outcomes.push({ name: label, error: msg });
    }
  }

  const verdict = reports.length ? worstVerdict(reports) : 'GO';
  const outputs: Record<string, string> = { verdict, 'report-path': outRoot };
  if (wantSarif && sarifRuns.length) {
    const file = path.join(outRoot, 'bumpscan.sarif');
    await fs.mkdir(outRoot, { recursive: true });
    await fs.writeFile(
      file,
      JSON.stringify({ version: '2.1.0', $schema: 'https://json.schemastore.org/sarif-2.1.0.json', runs: sarifRuns }, null, 2),
    );
    outputs['sarif-path'] = file;
  }
  await setOutputs(outputs);
  await post(buildComment(outcomes, { serverUrl, repository: repo, headSha }));

  if (shouldFail(failOn, verdict)) {
    log(`verdict ${verdict} meets fail-on=${failOn}`);
    return 1;
  }
  if (errors && failOn !== 'none') {
    log(`${errors} scan(s) failed`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`[bumpscan] ${(e as Error).stack ?? e}\n`);
      process.exit(1);
    },
  );
}
