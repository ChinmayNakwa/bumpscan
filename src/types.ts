import type { Signal } from './signals/types.js';
export type Ecosystem = 'npm' | 'pypi' | 'local';

export interface PkgRef {
  eco: Ecosystem;
  name: string;
  version: string;
}

/** A package version we know how to fetch. Never executed, only read. */
export interface ResolvedPkg extends PkgRef {
  url?: string;
  /** npm SRI string, e.g. "sha512-..." */
  integrity?: string;
  /** PyPI sha256 hex digest */
  sha256?: string;
  filename?: string;
  /** for eco === 'local': the folder holding the package */
  localDir?: string;
  optional?: boolean;
}

export interface Tree {
  root: ResolvedPkg;
  /** key: `${name}@${version}` */
  pkgs: Map<string, ResolvedPkg>;
  notes: string[];
}

export interface ChangedPkg {
  name: string;
  old: ResolvedPkg;
  new: ResolvedPkg;
}

export interface TreeDiff {
  added: ResolvedPkg[];
  removed: ResolvedPkg[];
  changed: ChangedPkg[];
}

/** Cheap, deterministic signals from registry metadata and manifests. */
export interface PkgFlags {
  name: string;
  version: string;
  flags: string[];
}

export type SectionKind =
  | 'lib-old'
  | 'lib-new'
  | 'dep-changed-old'
  | 'dep-changed-new'
  | 'dep-new'
  | 'changelog'
  | 'meta'
  | 'repo';

export const SECTION_ORDER: SectionKind[] = [
  'lib-old',
  'lib-new',
  'dep-changed-old',
  'dep-changed-new',
  'dep-new',
  'changelog',
  'meta',
  'repo',
];

export interface PackedFile {
  section: SectionKind;
  /** path as the model sees it, e.g. "new/express/lib/router.js" */
  path: string;
  text: string;
  lines: number;
  tokens: number;
  flags: string[];
  /** repo files only: does it import the upgraded package? */
  importsTarget?: boolean;
  priority: number;
  /**
   * Set when `text` is a head + tail excerpt of a longer file: the ORIGINAL 1-based line number of
   * every line of `text` (0 for the "[bumpscan: truncated N tokens]" marker line, which is rendered
   * without a number). `lines` is then the line count of the original file. Citations use these
   * original numbers, so the verifier maps them back through this table.
   */
  lineNumbers?: number[];
}

export interface ExcludedFile {
  path: string;
  reason: string;
  tokens: number;
}

export interface PackedContext {
  files: PackedFile[];
  excluded: ExcludedFile[];
  tokensBySection: Record<SectionKind, number>;
  totalTokens: number;
  /** the full, stable, cacheable context string */
  prefix: string;
  prefixHash: string;
}

export interface Citation {
  path: string;
  start: number;
  end: number;
  quote: string;
}

export type ChangeKind =
  | 'removed'
  | 'renamed'
  | 'signature'
  | 'behavior'
  | 'default'
  | 'type'
  | 'config'
  | 'module-format'
  | 'peer'
  | 'other';

/** A break finding as returned by the model: user_site and more_sites may be missing. */
export type RawBreakFinding = Omit<BreakFinding, 'user_site'> & { user_site?: Citation };

export type Severity = 'high' | 'medium' | 'low';

export interface BreakFinding {
  title: string;
  severity: Severity;
  confidence: number;
  change_kind: ChangeKind;
  user_site: Citation;
  /** every OTHER repo location affected by the same break (verified ones only after verification) */
  more_sites?: Citation[];
  /** other uses of the same API found by the deterministic search pass (src/verify/expand.ts), not by the model */
  expanded?: Citation[];
  /** the exact API identifiers whose change causes the break (optional model output), e.g. "app.del" */
  symbols?: string[];
  cause: Citation[];
  old_vs_new: string;
  fix: string;
}

/** user_site plus more_sites (model) plus expanded (search pass). */
export const allSites = (f: Pick<BreakFinding, 'user_site' | 'more_sites' | 'expanded'>): Citation[] => [
  f.user_site,
  ...(f.more_sites ?? []),
  ...(f.expanded ?? []),
];

export type Capability =
  | 'network'
  | 'env'
  | 'filesystem'
  | 'process'
  | 'eval'
  | 'install-hook'
  | 'native-build'
  | 'obfuscation'
  | 'env-gated'
  | 'other';

export interface BehaviorFinding {
  title: string;
  severity: Severity;
  confidence: number;
  capability: Capability;
  package: string;
  summary: string;
  evidence: Citation[];
  flow: Citation[];
  reachable_from: Citation[];
  in_changelog: boolean;
  changelog_quote: string | null;
}

export type VerifyStatus = 'verified' | 'weak' | 'dropped';

export interface Checked<T> {
  id: string;
  status: VerifyStatus;
  problems: string[];
  finding: T;
}

export interface CallStats {
  label: string;
  model: string;
  effort: string;
  inputTokens?: number;
  cachedTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  latencyMs: number;
  fromRecording: boolean;
}

/** 'upgrade': name@from..to already in the repo. 'add': a package the repo does not depend on yet
 *  (from = its previous published release, or '' when this is its first release). */
export type ScanMode = 'upgrade' | 'add';

export type VerdictLevel = 'GO' | 'REVIEW' | 'BLOCK' | 'DRY RUN';

export interface Snippet {
  path: string;
  start: number;
  lines: string[];
  highlight: [number, number];
}

export interface Report {
  tool: { name: string; version: string };
  createdAt: string;
  sample?: boolean;
  /** absent in reports written before add mode existed: treat as 'upgrade' */
  mode?: ScanMode;
  target: { eco: Ecosystem; name: string; from: string; to: string };
  repo: { name: string; files: number };
  deps: {
    added: { name: string; version: string }[];
    removed: { name: string; version: string }[];
    changed: { name: string; from: string; to: string }[];
    flags: PkgFlags[];
    /** companion @types upgrade packed alongside the target, e.g. @types/express 4.17.21 -> 5.0.0 */
    companionTypes?: { name: string; from: string; to: string; deps: { name: string; from: string; to: string }[] };
  };
  context: {
    totalTokens: number;
    tokensBySection: Record<SectionKind, number>;
    files: number;
    excluded: ExcludedFile[];
    requests: number;
  };
  calls: CallStats[];
  summary: { breakage: string; behavior: string };
  breaks: Checked<BreakFinding>[];
  behaviors: Checked<BehaviorFinding>[];
  /** deterministic signals computed by code, outside the prompt (cooldown, OSV, exports, code patterns) */
  signals?: Signal[];
  verdict: { level: VerdictLevel; reasons: string[] };
  /** keyed by `${path}:${start}-${end}` */
  snippets: Record<string, Snippet>;
  patch?: { diff: string; applies: boolean; typecheck?: 'pass' | 'fail' | 'skipped'; log: string[] };
}
