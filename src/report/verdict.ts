import type { Signal } from '../signals/types.js';
import type { BehaviorFinding, BreakFinding, Capability, Checked, PkgFlags, Report, ScanMode, VerdictLevel } from '../types.js';

/**
 * Ignores 'dropped'.
 * BLOCK: a verified behavior with severity high and a capability other than 'other', or severity medium that is not in the changelog and
 *        whose capability is network/env/process/eval/install-hook/native-build.
 * REVIEW: a high-severity behavior with capability 'other' (a high-impact change, e.g. a breaking
 *         behavior change, not a security block), any verified break, any other verified behavior, or any weak finding.
 * GO: nothing left. reasons: short human sentences.
 */
const RISKY: Capability[] = ['network', 'env', 'process', 'eval', 'install-hook', 'native-build'];

export function computeVerdict(
  breaks: Checked<BreakFinding>[],
  behaviors: Checked<BehaviorFinding>[],
  opts: { flags?: PkgFlags[]; mode?: ScanMode; signals?: Signal[] } = {},
): { level: VerdictLevel; reasons: string[] } {
  const block: string[] = [];
  const review: string[] = [];
  for (const h of behaviors) {
    if (h.status === 'dropped') continue;
    const f = h.finding;
    if (h.status === 'verified') {
      if (f.severity === 'high' && f.capability === 'other')
        review.push(`${h.id}: high-impact change in ${f.package} to review (not a security block): ${f.title}`);
      else if (f.severity === 'high') block.push(`${h.id}: high-severity new behavior (${f.capability}) in ${f.package}: ${f.title}`);
      else if (f.severity === 'medium' && !f.in_changelog && RISKY.includes(f.capability))
        block.push(`${h.id}: undisclosed new ${f.capability} behavior in ${f.package}: ${f.title}`);
      else review.push(`${h.id}: new ${f.capability} behavior in ${f.package}: ${f.title}`);
    } else {
      review.push(`${h.id}: unverified behavior finding needs a manual look: ${f.title}`);
    }
  }
  for (const b of breaks) {
    if (b.status === 'dropped') continue;
    if (b.status === 'verified') review.push(`${b.id}: likely break at ${b.finding.user_site.path}:${b.finding.user_site.start}: ${b.finding.title}`);
    else review.push(`${b.id}: possible break needs a manual look: ${b.finding.title}`);
  }
  const addMode = opts.mode === 'add';
  const typo = (f: PkgFlags) => f.flags.find((x) => x.startsWith('typosquat-of:'));
  for (const pf of opts.flags ?? []) {
    const id = `${pf.name}@${pf.version}`;
    const t = typo(pf);
    if (t) {
      const young = pf.flags.includes('new-package<30d') || pf.flags.includes('first-release');
      if (addMode && young) block.push(`${id} looks like a typosquat of ${t.slice('typosquat-of:'.length)} and is a brand-new package`);
      else review.push(`${id} has a name very close to the popular package ${t.slice('typosquat-of:'.length)}: check it is the one you meant`);
    }
    if (!addMode) continue;
    for (const fl of pf.flags) {
      if (/^(pre|post)?install-script$/.test(fl)) review.push(`${id} runs a ${fl.replace('-script', '')} script when installed`);
      else if (fl.startsWith('new-publisher:')) review.push(`${id} was published by a new maintainer (${fl.slice('new-publisher:'.length)})`);
      else if (fl.startsWith('unreviewed-code:')) {
        const n = Number(fl.slice('unreviewed-code:'.length));
        review.push(`${n} file${n === 1 ? '' : 's'} of ${id} that can run could not be fully reviewed (too large, binary, or bundled dependencies)`);
      } else if (fl === 'provenance-dropped') review.push(`${id} dropped its build provenance attestation`);
    }
  }
  for (const s of opts.signals ?? []) {
    if (s.level === 'info') continue;
    (s.level === 'block' ? block : review).push(`${s.package}@${s.version}: ${s.title}`);
  }
  if (block.length) return { level: 'BLOCK', reasons: [...block, ...review] };
  if (review.length) return { level: 'REVIEW', reasons: review };
  return { level: 'GO', reasons: ['No verified breaking changes or new risky behavior found.'] };
}

/** Level used for exit codes: a DRY RUN has no model verdict, but deterministic signals still gate it. */
export function effectiveLevel(report: Pick<Report, 'verdict' | 'signals'>): VerdictLevel {
  const lvl = report.verdict.level;
  if (lvl !== 'DRY RUN') return lvl;
  const sig = report.signals ?? [];
  if (sig.some((s) => s.level === 'block')) return 'BLOCK';
  if (sig.some((s) => s.level === 'review')) return 'REVIEW';
  return 'GO';
}
