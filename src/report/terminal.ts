import { sortSignals } from '../signals/index.js';
import { addSubtitle, breaksHeadline, contextHeadline, isAdd, reportTitle } from './headline.js';
import { explainFlag, targetFlags } from './flags.js';
import { effectiveLevel } from './verdict.js';
import { TODO_CAP, nothingToDo, reportView } from './summary.js';
import pc from 'picocolors';
import type { BehaviorFinding, BreakFinding, Checked, Citation, Report, SectionKind, Severity } from '../types.js';
import { SECTION_ORDER } from '../types.js';

const W = 100;
const SECTION_LABEL: Record<SectionKind, string> = {
  'lib-old': 'old',
  'lib-new': 'new',
  'dep-changed-old': 'deps-old',
  'dep-changed-new': 'deps-new',
  'dep-new': 'new deps',
  changelog: 'changelog',
  meta: 'meta',
  repo: 'your repo',
};
const SECTION_COLOR: Record<SectionKind, (s: string) => string> = {
  'lib-old': pc.white,
  'lib-new': pc.blue,
  'dep-changed-old': pc.magenta,
  'dep-changed-new': pc.magenta,
  'dep-new': pc.yellow,
  changelog: pc.cyan,
  meta: pc.gray,
  repo: pc.green,
};

function tok(n?: number): string {
  if (n == null) return '-';
  if (n >= 1e6) return (n / 1e6).toFixed(2).replace(/0$/, '') + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(n);
}
const secs = (ms: number) => (ms / 1000).toFixed(ms >= 10000 ? 0 : 1) + 's';
const strip = (p: string) =>
  p.replace(/^(old|new)\/(.+?)\/(.*)$/, '$2/$3').replace(/^dep\/([^/@]+)@[^/]+\//, '$1/').replace(/^repo\//, '');
const at = (c: Citation) => `${strip(c.path)}:${c.start}`;
const sev = (s: Severity) => {
  const t = `[${s}]`;
  return s === 'high' ? pc.red(pc.bold(t)) : s === 'medium' ? pc.yellow(t) : pc.dim(t);
};

/** Greedy word wrap to the given width, indenting continuation lines. */
function wrap(text: string, indent: number, width = W): string {
  const pad = ' '.repeat(indent);
  const lines: string[] = [];
  let cur = '';
  for (const w of text.split(/\s+/)) {
    if (cur && indent + cur.length + 1 + w.length > width) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) lines.push(cur);
  return lines.map((l) => pad + l).join('\n');
}

function sink(f: BehaviorFinding): string {
  const m = [...f.evidence, ...f.flow].map((c) => c.quote).join('\n').match(/https?:\/\/([^\s'"`/]+)/);
  return f.capability + (f.capability === 'network' && m ? `: ${m[1]}` : '');
}

export function formatTerminal(report: Report): string {
  const out: string[] = [];
  const t = report.target;
  const rule = pc.dim('-'.repeat(W));
  const add = isAdd(report);
  out.push(
    `${pc.bold('bumpscan')} ${pc.bold(reportTitle(report))} ${pc.dim(`(${t.eco})`)}  ${report.repo.name ? pc.dim(`repo: ${report.repo.name}`) : ''}${report.sample ? '  ' + pc.inverse(' SAMPLE DATA ') : ''}`,
  );
  if (add) out.push(pc.dim(addSubtitle(report)));

  // verdict banner
  const lvl = report.verdict.level;
  const color = lvl === 'BLOCK' ? pc.red : lvl === 'REVIEW' ? pc.yellow : lvl === 'DRY RUN' ? pc.cyan : pc.green;
  // the same headline and "What to do" list the HTML report opens with; the verdict reasons are
  // the same items, so they are not repeated here (they stay in the .json)
  const view = reportView(report);
  out.push('', color(pc.bold(pc.inverse(` ${lvl} `.padEnd(9)))) + '  ' + pc.bold(wrap(view.headline, 11).trimStart()));
  if (lvl === 'DRY RUN') {
    const eff = effectiveLevel(report);
    if (eff === 'BLOCK' || eff === 'REVIEW') out.push(wrap(`Signal-based level: ${eff} (from deterministic checks; no model verdict).`, 11));
  }
  out.push('', pc.bold('What to do'));
  if (!view.todo.length) out.push(pc.dim('  ' + nothingToDo(report)));
  view.todo.slice(0, TODO_CAP).forEach((t, i) => out.push(wrap(t, 5).replace(/^ {5}/, `  ${i + 1}. `)));
  if (view.todo.length > TODO_CAP) out.push(pc.dim(`  and ${view.todo.length - TODO_CAP} more below.`));

  // deterministic flags (add mode: the headline signal for a package nobody has vetted yet)
  const tflags = add ? targetFlags(report) : [];
  if (tflags.length) {
    out.push('', rule, pc.bold(`Flags (${tflags.length})`));
    for (const f of tflags) {
      out.push(`  ${pc.red(pc.bold(f))}`);
      const why = explainFlag(f);
      if (why) out.push(pc.dim(wrap(why, 4)));
    }
  }

  // deterministic checks (computed by code, not by the model)
  const sigs = sortSignals(report.signals ?? []);
  if (sigs.length) {
    out.push('', rule, pc.bold(`Checks (deterministic) (${sigs.length})`));
    for (const s of sigs) {
      const lab = s.level === 'block' ? pc.red(pc.bold('BLOCK ')) : s.level === 'review' ? pc.yellow(pc.bold('REVIEW')) : pc.dim('info  ');
      const ref = s.id ? '  ' + pc.dim(s.url ? `${s.id} <${s.url}>` : s.id) : '';
      out.push(`  ${lab} ${pc.bold(`${s.package}${s.version ? '@' + s.version : ''}`)}  ${s.title}${ref}`);
    }
  }

  // context bar
  const ctx = report.context;
  const BAR = 60;
  let bar = '';
  let used = 0;
  SECTION_ORDER.forEach((k, i) => {
    const n = ctx.tokensBySection[k] ?? 0;
    const target = Math.round(((SECTION_ORDER.slice(0, i + 1).reduce((a, s) => a + (ctx.tokensBySection[s] ?? 0), 0)) / (ctx.totalTokens || 1)) * BAR);
    const cells = n > 0 ? Math.max(1, target - used) : 0;
    bar += SECTION_COLOR[k]('█'.repeat(cells));
    used += cells;
  });
  out.push('', `${pc.bold(contextHeadline(report))} ${pc.dim(`· ${ctx.files} files, ${ctx.excluded.length} excluded`)}`, bar);
  out.push(
    SECTION_ORDER.filter((k) => (ctx.tokensBySection[k] ?? 0) > 0)
      .map((k) => `${SECTION_COLOR[k]('■')} ${SECTION_LABEL[k]} ${pc.dim(tok(ctx.tokensBySection[k]))}`)
      .join('  '),
  );

  // deps
  const d = report.deps;
  const flags = (n: string) => report.deps.flags.filter((f) => f.name === n).flatMap((f) => f.flags).map((f) => pc.red(`(${f})`));
  const rootFlags = flags(report.target.name);
  const chips = [
    ...(!add && rootFlags.length && !d.changed.some((c) => c.name === report.target.name)
      ? [[pc.bold(`${report.target.name} ${report.target.to}`), ...rootFlags].join(' ')]
      : []),
    ...d.added.map((p) => [pc.green(`+ ${p.name}@${p.version}`), ...flags(p.name)].join(' ')),
    ...d.changed.map((p) => [pc.yellow(`~ ${p.name} ${p.from} -> ${p.to}`), ...flags(p.name)].join(' ')),
    ...d.removed.map((p) => pc.red(`- ${p.name}@${p.version}`)),
    ...(d.companionTypes ? [companionLine(d.companionTypes)] : []),
  ];
  out.push('', rule, pc.bold('Dependency changes'), chips.length ? '  ' + chips.join('   ') : pc.dim('  none'));

  // breaks (not part of an install review: there is no code of yours using the package yet)
  if (!add) {
  const breaks = report.breaks.filter((b) => b.status !== 'dropped');
  out.push('', rule, pc.bold(`Breaks in your code (${breaksHeadline(report) ?? '0'})`));
  if (!breaks.length) out.push(pc.dim('  none'));
  const groups = new Map<string, Checked<BreakFinding>[]>();
  for (const b of breaks) groups.set(b.finding.user_site.path, [...(groups.get(b.finding.user_site.path) ?? []), b]);
  for (const [file, list] of groups) {
    out.push(pc.cyan(`  ${file.replace(/^repo\//, '')}`));
    for (const b of list) {
      const f = b.finding;
      const weak = b.status === 'weak' ? pc.yellow(' (weak)') : '';
      out.push(`    ${pc.bold(`${strip(f.user_site.path)}:${f.user_site.start}`)}  ${sev(f.severity)}${weak}`);
      out.push(wrap(f.title, 6));
      const more = f.more_sites ?? [];
      if (more.length) {
        const shown = more.slice(0, 5).map((s) => `${strip(s.path)}:${s.start}`).join(', ');
        out.push(pc.dim(wrap(`+${more.length} more site${more.length === 1 ? '' : 's'}: ${shown}${more.length > 5 ? ', ...' : ''}`, 6)));
      }
      const found = f.expanded ?? [];
      if (found.length) {
        const shown = found.slice(0, 5).map((s) => `${strip(s.path)}:${s.start}`).join(', ');
        out.push(pc.dim(wrap(`+${found.length} site${found.length === 1 ? '' : 's'} found by search: ${shown}${found.length > 5 ? ', ...' : ''}`, 6)));
      }
      out.push(pc.dim(wrap(f.old_vs_new, 6, W)));
      out.push(wrap(`fix: ${f.fix.split('\n')[0]}`, 6).replace(/^( {6})fix:/, `$1${pc.green('fix:')}`));
      if (b.problems.length) out.push(pc.yellow(`      verifier: ${b.problems.join('; ')}`));
    }
  }
  }

  // behaviors
  const beh = report.behaviors.filter((b) => b.status !== 'dropped');
  out.push('', rule, pc.bold(`${add ? 'Behavior to review' : 'Hidden behavior'} (${beh.length})`));
  if (!beh.length) out.push(pc.dim('  none'));
  for (const b of beh) {
    const f = b.finding;
    out.push(`  ${sev(f.severity)} ${pc.bold(f.capability)} ${pc.dim(`[${f.package}]`)}${b.status === 'weak' ? pc.yellow(' (weak)') : ''}`);
    out.push(wrap(f.title, 4).replace(/^ {4}/, '    ' ));
    if (f.flow.length) out.push(wrap('flow: ' + [...f.flow.map(at), sink(f)].join(' -> '), 4).replace(/-> /g, pc.dim('-> ')));
    if (!add) {
      out.push(
        `    ${f.reachable_from.length ? 'reachable from: ' + f.reachable_from.map(at).join(', ') : pc.dim('no call path from your code found')}`,
      );
    }
    out.push(
      '    changelog: ' + (f.in_changelog ? pc.green(`mentioned ("${f.changelog_quote ?? ''}")`) : pc.red(pc.bold('NOT mentioned'))),
    );
  }

  // verifier + calls
  const all = [...report.breaks, ...report.behaviors];
  const dropped = all.filter((x) => x.status === 'dropped');
  out.push('', rule);
  out.push(
    `${pc.bold('Verifier')}  ${all.length} proposed -> ${all.length - dropped.length} kept -> ${dropped.length} dropped` +
      (dropped.length ? pc.dim(`  (${dropped.map((x) => x.problems[0]).join('; ')})`) : ''),
  );
  for (const c of report.calls) {
    out.push(
      `${pc.bold('Call')}      ${c.label}: ${tok(c.inputTokens)} in${c.cachedTokens ? ` (${tok(c.cachedTokens)} cached)` : ''}, ${tok(c.outputTokens)} out, ${secs(c.latencyMs)}${c.fromRecording ? pc.dim(' (recorded)') : ''}`,
    );
  }
  if (report.patch) out.push(`${pc.bold('Patch')}     ${report.patch.applies ? pc.green('applies') : pc.red('does not apply')}${report.patch.typecheck ? `, typecheck ${report.patch.typecheck}` : ''}`);
  return out.join('\n') + '\n';
}

function companionLine(c: NonNullable<Report['deps']['companionTypes']>): string {
  const extra = c.deps.map((x) => `${x.name} ${x.from ? `${x.from} -> ` : ''}${x.to}`);
  return pc.cyan(`+ types: ${c.name} ${c.from} -> ${c.to}${extra.length ? ` (also ${extra.join(', ')})` : ''}`);
}
