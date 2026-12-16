/** CONTRACT (owner: eval agent) */
export interface EvalCase {
  id: string;
  eco: 'npm' | 'pypi';
  /** owner/repo */
  repo: string;
  pr: number;
  pkg: string;
  /** optional explicit versions; otherwise parsed from the PR's manifest diff */
  from?: string;
  to?: string;
  /** subfolder of the repo that holds the project using the package */
  subdir?: string;
  note?: string;
}
