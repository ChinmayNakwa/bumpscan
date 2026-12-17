import type { Report } from '../types.js';
import { normalizePypiName } from '../resolve/spec.js';

/** One-line human explanations for the deterministic registry flags. */
const EXPLAIN: Record<string, string> = {
  'first-release': 'First published release: there is no previous version to compare against.',
  'install-script': 'Runs a script at install time, before any of your code imports it.',
  'preinstall-script': 'Runs a preinstall script at install time, before any of your code imports it.',
  'postinstall-script': 'Runs a postinstall script at install time, before any of your code imports it.',
  'install-script-added': 'This release adds an install-time script that the previous one did not have.',
  'new-publisher': 'Published by an account that has not published this package before.',
  'provenance-dropped': 'Earlier releases had build provenance attestations; this one does not.',
  'published<7d': 'Published less than 7 days ago; malicious releases are usually caught within days.',
  'new-package<30d': 'The package itself is less than 30 days old.',
  'native-build': 'Compiles native code during install.',
  'sdist-only': 'Source distribution only (no wheel): setup code runs during install.',
  'skipped-dir-risky': 'A file in a test/docs/example/dot directory that nothing loads still contains risky calls (process, network, eval, env), so it was packed anyway.',
  'registry-metadata-unavailable': 'Registry metadata could not be fetched, so age and publisher checks were skipped.',
};

/** Explanation for a flag such as "typosquat-of:express", or undefined if it is not a known flag. */
export function explainFlag(flag: string): string | undefined {
  const t = /^typosquat-of:(.+)$/.exec(flag);
  if (t) return `Name is one character away from the popular package "${t[1]}". Check that this is the one you meant.`;
  const u = /^unreviewed-code:(\d+)$/.exec(flag);
  if (u) return `${u[1]} file(s) that can run were too large or over budget to show the model in full, so they were only partly reviewed.`;
  return EXPLAIN[flag];
}

/** Flags attached to the reviewed package itself (add mode: this is what the user is about to install). */
export function targetFlags(r: Pick<Report, 'target' | 'deps'>): string[] {
  const out: string[] = [];
  const norm = (n: string) => (r.target.eco === 'pypi' ? normalizePypiName(n) : n);
  for (const f of r.deps.flags ?? []) {
    if (norm(f.name) === norm(r.target.name) && (!f.version || f.version === r.target.to)) for (const x of f.flags) if (!out.includes(x)) out.push(x);
  }
  return out;
}
