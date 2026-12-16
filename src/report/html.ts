import type { Report } from '../types.js';
/**
 * CONTRACT (owner: report/UI agent): reads web/report.template.html (resolved relative to this
 * module, works from src/ via tsx and from dist/), injects the report JSON safely (escape "<"),
 * returns a single self-contained HTML string (no external requests).
 */
export async function renderHtml(report: Report): Promise<string> {
  throw new Error('TODO');
}
