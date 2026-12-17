/**
 * Deterministic signals: checks computed by code, never by the model.
 *
 * They are NOT part of the packed prompt (unlike Report.deps.flags, which the packer
 * shows the model). Adding a signal must never change the request sent to Savant,
 * so recorded runs keep replaying.
 */
export type SignalKind =
  | 'cooldown' // version published less than --min-age days ago
  | 'exports-changed' // package.json exports/main/module/type/types changed between versions
  | 'osv-malware' // OSV MAL-* advisory for this exact version
  | 'osv-vuln-new' // known vulnerability affecting the NEW version
  | 'osv-vuln-fixed' // known vulnerability in the OLD version that the new version no longer has
  | 'code-pattern'; // deterministic suspicious-code pattern newly introduced in this release

/** block -> verdict BLOCK, review -> verdict REVIEW, info -> shown only, no effect on the verdict */
export type SignalLevel = 'block' | 'review' | 'info';

export interface Signal {
  kind: SignalKind;
  level: SignalLevel;
  /** package the signal is about (the target or one of its dependencies) */
  package: string;
  version?: string;
  /** one short human line, e.g. "Published 2 hours ago (min age 7 days)" */
  title: string;
  /** optional longer explanation */
  detail?: string;
  /** cited lines inside the package, paths as in the report (e.g. "new/chalkk/index.js") */
  evidence?: { path: string; line: number; text?: string }[];
  /** advisory id or rule id, e.g. "MAL-2025-1234", "GHSA-xxxx", "npmrc-read" */
  id?: string;
  /** link for more information, e.g. https://osv.dev/vulnerability/<id> */
  url?: string;
}
