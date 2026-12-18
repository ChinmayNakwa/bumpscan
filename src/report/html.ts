import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { Report } from '../types.js';
import { explainFlag, targetFlags } from './flags.js';
import { reportView, type ReportView } from './summary.js';

const TOKEN = '/*__BUMPSCAN_DATA__*/null';

/**
 * Reads web/report.template.html (resolved relative to this module; works from src/report via tsx
 * and from dist/report after build), injects the report JSON safely and returns one
 * self-contained HTML string.
 */
export async function renderHtml(report: Report, view: ReportView | null = reportView(report)): Promise<string> {
  const path = fileURLToPath(new URL('../../web/report.template.html', import.meta.url));
  const template = await readFile(path, 'utf8');
  if (!template.includes(TOKEN)) throw new Error('report template is missing the data token');
  // add mode: ship the flag explanations with the data so the template has one source of truth
  const flagHelp: Record<string, string> = {};
  if (report.mode === 'add') for (const f of targetFlags(report)) flagHelp[f] = explainFlag(f) ?? '';
  const json = JSON.stringify({ ...report, ...(report.mode === 'add' ? { flagHelp } : {}), view })
    .replace(/</g, '\\u003c')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  // function replacer: avoid "$&" style patterns in the JSON being interpreted
  return template.replace(TOKEN, () => json);
}
