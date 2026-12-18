import type { Report } from '../types.js';
import { explainFlag, targetFlags } from './flags.js';
import { sortSignals } from '../signals/index.js';

/** How many "What to do" items the HTML and the terminal show before "and N more below". */
export const TODO_CAP = 6;

export interface ReportView {
  headline: string;
  todo: string[];
}

const plural = (n: number, one: string, many?: string) => `${n} ${n === 1 ? one : (many ?? one + 's')}`;
const stripPrefix = (p: string) =>
  p.replace(/^(old|new)\/(.+?)\/(.*)$/, '$2/$3').replace(/^dep\/([^/@]+)@[^/]+\//, '$1/').replace(/^repo\//, '');

type Parts = ReturnType<typeof parts>;

function parts(r: Report) {
  const by = <T extends { status: string }>(l: T[], s: string) => (l ?? []).filter((x) => x.status === s);
  const hot = sortSignals(r.signals ?? []).filter((s) => s.level !== 'info');
  return {
    add: r.mode === 'add',
    flags: r.mode === 'add' ? targetFlags(r) : [],
    vBreaks: by(r.breaks, 'verified'),
    wBreaks: by(r.breaks, 'weak'),
    vBeh: by(r.behaviors, 'verified'),
    wBeh: by(r.behaviors, 'weak'),
    hot,
  };
}

/** One plain sentence, deterministic. Mirrors the fallback in web/report.template.html. */
export function headline(r: Report, p: Parts = parts(r)): string {
  const nb = p.vBreaks.length, nh = p.vBeh.length;
  const nv = nb + nh + p.hot.length + p.flags.length;
  const nw = p.wBreaks.length + p.wBeh.length;
  const when = p.add ? 'install' : 'merge';
  const plus = nw ? `, plus ${plural(nw, 'unverified note')}` : '';
  const level = r.verdict.level;
  if (level === 'DRY RUN') return 'Dry run: nothing was sent to the model.';
  if (level === 'GO') return p.add ? 'No risky behavior found in this release.' : 'No breaks in your code and no risky new behavior.';
  if (nb === 0 && nv === 0 && nw > 0) return `Probably safe, but ${plural(nw, 'unverified note')} ${nw === 1 ? 'needs' : 'need'} a look before you ${when}.`;
  if (level === 'REVIEW') {
    const n = Math.max(nv, 1);
    return `Probably fine, but ${plural(n, 'item')} ${n === 1 ? 'needs' : 'need'} a look before you ${when}${plus}.`;
  }
  if (nb > 0) return `${plural(nb, 'break')} in your code${nh ? ` and ${plural(nh, 'risky behavior')}` : ''}: do not merge as is.`;
  const m = Math.max(nv, 1);
  return `${p.add ? '' : 'Safe for your code, but '}${plural(m, 'finding')} ${m === 1 ? 'needs' : 'need'} a decision before you ${when}${plus}.`;
}

/** The full "What to do" list (uncapped), built only from the data. */
export function todoItems(r: Report, p: Parts = parts(r)): string[] {
  const todo: string[] = [];
  for (const c of p.vBreaks) todo.push(`Fix ${stripPrefix(c.finding.user_site.path)}:${c.finding.user_site.start}: ${c.finding.title}`);
  for (const c of p.vBeh) todo.push(c.finding.title);
  for (const s of p.hot) todo.push((s.package ? s.package + (s.version ? '@' + s.version : '') + ': ' : '') + s.title);
  for (const c of [...p.wBreaks, ...p.wBeh]) todo.push(`Check (not verified): ${c.finding.title}`);
  for (const f of p.flags) {
    const help = explainFlag(f);
    todo.push(f + (help ? ': ' + help : ''));
  }
  return todo;
}

export function reportView(r: Report): ReportView {
  const p = parts(r);
  return { headline: headline(r, p), todo: todoItems(r, p) };
}

/** What to print when the list is empty. */
export function nothingToDo(r: Report): string {
  if (r.verdict.level === 'DRY RUN') return 'Nothing to do. Run again without --dry-run to get findings.';
  return `Nothing to do. Safe to ${r.mode === 'add' ? 'install.' : 'merge.'}`;
}
