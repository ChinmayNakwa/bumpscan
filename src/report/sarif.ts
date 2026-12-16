import type { Report } from '../types.js';
/** CONTRACT (owner: report/UI agent): SARIF 2.1.0 log; repo/ citations become locations (strip "repo/"). */
export function toSarif(report: Report): object {
  throw new Error('TODO');
}
