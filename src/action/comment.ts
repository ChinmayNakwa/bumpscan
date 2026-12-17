import { sortSignals } from '../signals/index.js';
import { addSubtitle, contextHeadline, isAdd } from '../report/headline.js';
import { explainFlag, targetFlags } from '../report/flags.js';
import type { Report, Citation, VerdictLevel } from '../types.js';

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

const cell = (s: string) =>
  s
    .replace(/\r?\n/g, ' ')
    .replace(/\|/g, '\\|')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/@(?=[A-Za-z0-9])/g, '@\u200d')
    .trim();
/** For third-party text (advisory summaries): also neutralise images, links and code spans. */
const untrusted = (s: string) => cell(s.replace(/[\\[\]!`]/g, (c) => '\\' + c));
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

/** "Upgrade: express 4.21.2 -> 5.1.0" or "New dependency: left-pad@1.3.0". */
export function heading(r: Report): string {
  const t = r.target;
  return isAdd(r) ? `New dependency: ${t.name}@${t.to}` : `Upgrade: ${t.name} ${t.from} -> ${t.to}`;
}

const MAX_SIGNAL_ROWS = 15;

function signalRows(r: Report): string[] {
  const sigs = sortSignals(r.signals ?? []);
  if (!sigs.length) return [];
  const rows = sigs.slice(0, MAX_SIGNAL_ROWS).map((s) => {
    const ref = s.id ? ` (${s.url && /^https?:\/\//.test(s.url) ? `[${code(s.id)}](${s.url})` : code(s.id)})` : '';
    return `- **${s.level}** ${code(`${s.package}${s.version ? '@' + s.version : ''}`)} ${untrusted(s.title)}${ref}`;
  });
  if (sigs.length > MAX_SIGNAL_ROWS) rows.push(`- +${sigs.length - MAX_SIGNAL_ROWS} more`);
  return [`**Checks (deterministic) (${sigs.length})**`, '', ...rows, ''];
}

export function renderPackage(r: Report, o: CommentOptions, withDropped = true): string {
  const out: string[] = [];
  const add = isAdd(r);
  out.push(`### ${heading(r)} : **${r.verdict.level}**`, '');
  if (add) out.push(`_${addSubtitle(r)}_`, '');
  out.push(
    `${contextHeadline(r)} · ${r.context.files} files read`,
    '',
  );
  const sum = [add ? '' : r.summary.breakage, r.summary.behavior].filter(Boolean).join(' ');
  if (sum) out.push(sum, '');

  out.push(...signalRows(r));
  if (add) {
    const flags = targetFlags(r);
    if (flags.length) {
      out.push(`**Flags (${flags.length})**`, '');
      for (const f of flags) out.push(`- ${code(f)}${explainFlag(f) ? `: ${explainFlag(f)}` : ''}`);
      out.push('');
    }
  } else {
    const breaks = r.breaks.filter((b) => b.status !== 'dropped');
    out.push(`**Breaks in your code (${breaks.length})**`, '');
    if (breaks.length) {
      out.push('| Location | Severity | Issue | Fix |', '| --- | --- | --- | --- |');
      for (const b of breaks) {
        const f = b.finding;
        out.push(`| ${cite(f.user_site, o)}${f.more_sites?.length ? ` (+${f.more_sites.length} more sites)` : ''}${f.expanded?.length ? ` (+${f.expanded.length} found by search)` : ''} | ${f.severity}${b.status === 'weak' ? ' (weak)' : ''} | ${cell(f.title)} | ${cell(f.fix)} |`);
      }
    } else out.push('None found.');
    out.push('');
  }

  const behaviors = r.behaviors.filter((b) => b.status !== 'dropped');
  out.push(`**${add ? 'Hidden behavior' : 'New hidden behavior'} (${behaviors.length})**`, '');
  if (behaviors.length) {
    out.push(
      add ? '| Capability | Package | Flow | Changelog |' : '| Capability | Package | Flow | Reachable from | Changelog |',
      add ? '| --- | --- | --- | --- |' : '| --- | --- | --- | --- | --- |',
    );
    for (const b of behaviors) {
      const f = b.finding;
      const flow = f.flow.length ? [...f.flow.map(short), f.capability].join(' → ') : f.capability;
      const reach = f.reachable_from.length ? f.reachable_from.map((c) => cite(c, o)).join(', ') : 'unknown';
      const cl = f.in_changelog ? 'disclosed' : 'not mentioned';
      out.push(
        add
          ? `| ${f.capability} (${f.severity}) | ${cell(f.package)} | ${cell(flow)} | ${cl} |`
          : `| ${f.capability} (${f.severity}) | ${cell(f.package)} | ${cell(flow)} | ${reach} | ${cl} |`,
      );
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

export const WORST = { 'DRY RUN': 0, GO: 0, REVIEW: 1, BLOCK: 2 } as const;

export function worstVerdict(rs: Report[]): VerdictLevel {
  let w: VerdictLevel = 'GO';
  for (const r of rs) if (WORST[r.verdict.level] > WORST[w]) w = r.verdict.level;
  return w;
}

export function buildNoopComment(): string {
  return `${MARKER}\n## bumpscan\n\nThis pull request does not add or bump any dependency that bumpscan can review.\n`;
}

function build(items: PackageOutcome[], o: CommentOptions, withDropped: boolean, compact: boolean): string {
  const reports = items.flatMap((i) => (i.report ? [i.report] : []));
  const head = [MARKER, `## bumpscan: **${reports.length ? worstVerdict(reports) : 'ERROR'}**`, ''];
  const body = items.map((i) => {
    if (!i.report) return `### ${i.name}\n\nScan failed: ${cell(i.error ?? 'unknown error')}\n`;
    if (compact) {
      const r = i.report;
      const beh = r.behaviors.filter((b) => b.status !== 'dropped').length;
      const counts = isAdd(r) ? `${beh} behavior findings` : `${r.breaks.filter((b) => b.status !== 'dropped').length} breaks, ${beh} behavior findings`;
      return `### ${heading(r)} : **${r.verdict.level}**\n\n${counts}. ${statsLine(r)}\n`;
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
