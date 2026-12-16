import type { Report, Citation } from '../types.js';
import { fmtTokens } from '../util/run.js';

export const MARKER = '<!-- bumpscan -->';
export const MAX_COMMENT = 65_000;
const BUDGET = 60_000;

export interface CommentOptions {
  /** e.g. https://github.com */
  serverUrl?: string;
  /** owner/name */
  repository?: string;
  headSha?: string;
}

export interface PackageOutcome {
  report?: Report;
  /** set when the scan failed */
  error?: string;
  name: string;
}

const cell = (s: string) => s.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
const code = (s: string) => '`' + s.replace(/`/g, "'").replace(/\|/g, '\\|') + '`';
const stripRepo = (p: string) => p.replace(/^repo\//, '');

export function cite(c: Citation, o: CommentOptions): string {
  const p = stripRepo(c.path);
  const label = `${p}:${c.start}`;
  if (!c.path.startsWith('repo/') || !o.repository || !o.headSha) return code(label);
  const base = (o.serverUrl ?? 'https://github.com').replace(/\/$/, '');
  const range = c.end > c.start ? `#L${c.start}-L${c.end}` : `#L${c.start}`;
  return `[${code(label)}](${base}/${o.repository}/blob/${o.headSha}/${p.split('/').map(encodeURIComponent).join('/')}${range})`;
}

const short = (c: Citation) => `${stripRepo(c.path).split('/').pop()}:${c.start}`;

function statsLine(r: Report): string {
  const all = [...r.breaks, ...r.behaviors];
  const count = (s: string) => all.filter((x) => x.status === s).length;
  return `Verifier: ${count('verified')} verified, ${count('weak')} weak, ${count('dropped')} dropped`;
}

export function renderPackage(r: Report, o: CommentOptions, withDropped = true): string {
  const t = r.target;
  const out: string[] = [];
  out.push(`### ${t.name} ${t.from} -> ${t.to} : **${r.verdict.level}**`, '');
  out.push(
    `${fmtTokens(r.context.totalTokens)} tokens · ${r.context.requests} request${r.context.requests === 1 ? '' : 's'} · ${r.context.files} files read`,
    '',
  );
  const sum = [r.summary.breakage, r.summary.behavior].filter(Boolean).join(' ');
  if (sum) out.push(sum, '');

  const breaks = r.breaks.filter((b) => b.status !== 'dropped');
  out.push(`**Breaks in your code (${breaks.length})**`, '');
  if (breaks.length) {
    out.push('| Location | Severity | Issue | Fix |', '| --- | --- | --- | --- |');
    for (const b of breaks) {
      const f = b.finding;
      out.push(`| ${cite(f.user_site, o)} | ${f.severity}${b.status === 'weak' ? ' (weak)' : ''} | ${cell(f.title)} | ${cell(f.fix)} |`);
    }
  } else out.push('None found.');
  out.push('');

  const behaviors = r.behaviors.filter((b) => b.status !== 'dropped');
  out.push(`**New hidden behavior (${behaviors.length})**`, '');
  if (behaviors.length) {
    out.push('| Capability | Package | Flow | Reachable from | Changelog |', '| --- | --- | --- | --- | --- |');
    for (const b of behaviors) {
      const f = b.finding;
      const flow = f.flow.length ? [...f.flow.map(short), f.capability].join(' → ') : f.capability;
      const reach = f.reachable_from.length ? f.reachable_from.map((c) => cite(c, o)).join(', ') : 'unknown';
      const cl = f.in_changelog ? 'disclosed' : 'not mentioned';
      out.push(`| ${f.capability} (${f.severity}) | ${cell(f.package)} | ${cell(flow)} | ${reach} | ${cl} |`);
    }
  } else out.push('None found.');
  out.push('');

  out.push(statsLine(r), '');
  if (r.verdict.reasons.length) {
    out.push('<details><summary>Verdict reasons</summary>', '', ...r.verdict.reasons.slice(0, 20).map((x) => `- ${cell(x)}`), '', '</details>', '');
  }
  const dropped = [...r.breaks, ...r.behaviors].filter((x) => x.status === 'dropped');
  if (withDropped && dropped.length) {
    out.push(`<details><summary>Dropped findings (${dropped.length})</summary>`, '');
    for (const d of dropped) out.push(`- ${cell(d.finding.title)}: ${cell(d.problems.join('; ') || 'failed verification')}`);
    out.push('', '</details>', '');
  }
  return out.join('\n');
}

export const WORST = { GO: 0, REVIEW: 1, BLOCK: 2 } as const;

export function worstVerdict(rs: Report[]): 'GO' | 'REVIEW' | 'BLOCK' {
  let w: 'GO' | 'REVIEW' | 'BLOCK' = 'GO';
  for (const r of rs) if (WORST[r.verdict.level] > WORST[w]) w = r.verdict.level;
  return w;
}

export function buildNoopComment(): string {
  return `${MARKER}\n## bumpscan\n\nThis pull request does not bump any dependency that bumpscan can review.\n`;
}

function build(items: PackageOutcome[], o: CommentOptions, withDropped: boolean, compact: boolean): string {
  const reports = items.flatMap((i) => (i.report ? [i.report] : []));
  const head = [MARKER, `## bumpscan: **${reports.length ? worstVerdict(reports) : 'ERROR'}**`, ''];
  const body = items.map((i) => {
    if (!i.report) return `### ${i.name}\n\nScan failed: ${cell(i.error ?? 'unknown error')}\n`;
    if (compact) {
      const r = i.report;
      return `### ${r.target.name} ${r.target.from} -> ${r.target.to} : **${r.verdict.level}**\n\n${r.breaks.filter((b) => b.status !== 'dropped').length} breaks, ${r.behaviors.filter((b) => b.status !== 'dropped').length} behavior findings. ${statsLine(r)}\n`;
    }
    return renderPackage(i.report, o, withDropped);
  });
  return [...head, ...body, '<sub>Generated by bumpscan.</sub>', ''].join('\n');
}

/** Build the sticky PR comment; degrades (drop details, compact, hard cut) to fit GitHub's limit. */
export function buildComment(items: PackageOutcome[], o: CommentOptions = {}, budget = BUDGET): string {
  if (!items.length) return buildNoopComment();
  let s = build(items, o, true, false);
  if (s.length <= budget) return s;
  s = build(items, o, false, false);
  if (s.length <= budget) return s;
  s = build(items, o, false, true);
  const note = '\n\n_Comment truncated to fit GitHub\'s size limit. See the uploaded report artifacts for the full output._\n';
  return s.length + note.length <= budget ? s + note : s.slice(0, budget - note.length) + note;
}
