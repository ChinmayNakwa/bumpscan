import fs from 'node:fs/promises';
import path from 'node:path';
import { renderHtml } from './html.js';
import { toSarif } from './sarif.js';
import type { Report } from '../types.js';

const pad = (n: number) => String(n).padStart(2, '0');

/** `@scope/pkg` -> `scope__pkg`; any char outside [A-Za-z0-9._-] becomes '-'. Safe on Windows and macOS. */
export function safeSegment(s: string): string {
  const t = s.replace(/^@/, '').replace(/\//g, '__').replace(/[^A-Za-z0-9._-]/g, '-');
  return t.replace(/^\.+/, '-') || 'unknown';
}

/** Local time `YYYY-MM-DD_HHMMSS`. */
export function stamp(iso: string): string {
  const d = new Date(iso);
  const x = Number.isNaN(d.getTime()) ? new Date() : d;
  return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}_${pad(x.getHours())}${pad(x.getMinutes())}${pad(x.getSeconds())}`;
}

/** `<name>_<from>-<to>_<time>`, or `add_<name>_<to>_<time>` in add mode. */
export function runStem(report: Report): string {
  const t = report.target;
  const name = safeSegment(t.name || 'local');
  const ts = stamp(report.createdAt);
  if (report.mode === 'add') return `add_${name}_${safeSegment(t.to || 'new')}_${ts}`;
  return `${name}_${safeSegment(t.from)}-${safeSegment(t.to)}_${ts}`;
}

async function exists(p: string): Promise<boolean> {
  return fs.access(p).then(() => true, () => false);
}

/** First stem (base, base_2, base_3, ...) with no existing .json/.html/.sarif/.patch of that name. */
export async function uniqueStem(dir: string, base: string): Promise<string> {
  for (let i = 1; ; i++) {
    const stem = i === 1 ? base : `${base}_${i}`;
    const taken = await Promise.all(['.json', '.html', '.sarif', '.patch'].map((e) => exists(path.join(dir, stem + e))));
    if (!taken.some(Boolean)) return stem;
  }
}

export interface WrittenOutputs {
  stem: string;
  json: string;
  html?: string;
  sarif?: string;
  patch?: string;
  index: string;
}

export async function writeRunOutputs(
  report: Report,
  o: { out: string; html: boolean; sarif?: boolean; patch?: boolean },
): Promise<WrittenOutputs> {
  const dir = path.resolve(o.out);
  await fs.mkdir(dir, { recursive: true });
  const stem = await uniqueStem(dir, runStem(report));
  const w: WrittenOutputs = { stem, json: path.join(dir, `${stem}.json`), index: path.join(dir, 'index.html') };
  await fs.writeFile(w.json, JSON.stringify(report, null, 2));
  if (o.html) {
    w.html = path.join(dir, `${stem}.html`);
    await fs.writeFile(w.html, await renderHtml(report));
  }
  if (o.sarif) {
    w.sarif = path.join(dir, `${stem}.sarif`);
    await fs.writeFile(w.sarif, JSON.stringify(toSarif(report), null, 2));
  }
  if (o.patch && report.patch?.diff) {
    w.patch = path.join(dir, `${stem}.patch`);
    await fs.writeFile(w.patch, report.patch.diff);
  }
  await writeIndex(dir);
  return w;
}

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

interface Row {
  report: Report;
  file: string; // json file name
  html?: string; // html file name when present
  time: number;
}

async function readRows(dir: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (const f of await fs.readdir(dir)) {
    if (!f.toLowerCase().endsWith('.json') || f.toLowerCase().startsWith('index')) continue;
    try {
      const r = JSON.parse(await fs.readFile(path.join(dir, f), 'utf8')) as Report;
      if (r?.tool?.name !== 'bumpscan' || !r.target || !r.verdict) continue;
      const htmlName = f.slice(0, -5) + '.html';
      const t = new Date(r.createdAt).getTime();
      rows.push({ report: r, file: f, html: (await exists(path.join(dir, htmlName))) ? htmlName : undefined, time: Number.isNaN(t) ? 0 : t });
    } catch {
      /* not a report */
    }
  }
  return rows.sort((a, b) => b.time - a.time || a.file.localeCompare(b.file));
}

function when(iso: string): string {
  const s = stamp(iso);
  return `${s.slice(0, 10)} ${s.slice(11, 13)}:${s.slice(13, 15)}:${s.slice(15, 17)}`;
}

export function renderIndex(rows: Row[]): string {
  const body = rows
    .map(({ report: r, html, file, time }) => {
      const lvl = r.verdict.level;
      const cls = lvl === 'DRY RUN' ? 'DRY' : lvl;
      const add = r.mode === 'add';
      const breaks = (r.breaks ?? []).filter((x) => x.status === 'verified').length;
      const behaviors = (r.behaviors ?? []).filter((x) => x.status === 'verified').length;
      const link = html ?? file;
      const label = html ? 'open' : 'json';
      return `<tr><td class="mono">${time ? esc(when(r.createdAt)) : '?'}</td><td class="mono">${esc(r.target.name)}</td>` +
        `<td class="mono">${add ? `install review (${esc(r.target.to)})` : `${esc(r.target.from)} &rarr; ${esc(r.target.to)}`}</td>` +
        `<td>${esc(r.target.eco)}</td><td><span class="verdict ${esc(cls)}">${esc(lvl)}</span></td>` +
        `<td class="n">${breaks}</td><td class="n">${behaviors}</td><td><a href="${esc(encodeURI(link).replace(/#/g, '%23').replace(/\?/g, '%3F'))}">${label}</a></td></tr>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>bumpscan runs</title>
<style>
:root{--bg:#f6f7f9;--card:#fff;--ink:#14181f;--muted:#5b6472;--line:#e3e6eb;--soft:#eef0f4;--accent:#3b5bdb;--red:#c92a2a;--red-bg:#fdecec;--amber:#b35c00;--amber-bg:#fff2dd;--green:#1f7a45;--green-bg:#e3f5ea;--shadow:0 1px 2px rgba(16,24,40,.05),0 4px 14px rgba(16,24,40,.04);--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace;--sans:system-ui,-apple-system,"Segoe UI",Roboto,Helvetica,Arial,sans-serif}
@media (prefers-color-scheme:dark){:root{--bg:#0e1116;--card:#161b22;--ink:#e8ecf2;--muted:#98a2b3;--line:#2a313c;--soft:#1e2530;--accent:#8fa8ff;--red:#ff7b7b;--red-bg:#3a1d20;--amber:#f2b04a;--amber-bg:#36291199;--green:#58d08a;--green-bg:#14301f;--shadow:none}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 var(--sans)}
main{max-width:1000px;margin:0 auto;padding:28px 20px}h1{font-size:20px;margin:0 0 4px}p.sub{color:var(--muted);margin:0 0 18px}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow);overflow-x:auto}
table{border-collapse:collapse;width:100%}th,td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
th{font-size:12px;color:var(--muted);font-weight:600;background:var(--soft)}tr:last-child td{border-bottom:0}
.mono{font-family:var(--mono);font-size:13px}.n{text-align:right;font-variant-numeric:tabular-nums}a{color:var(--accent)}
.verdict{display:inline-block;padding:1px 9px;border-radius:99px;font-weight:700;font-size:12px;color:var(--vc);background:var(--vbg);border:1px solid var(--vc)}
.verdict.BLOCK{--vc:var(--red);--vbg:var(--red-bg)}.verdict.REVIEW{--vc:var(--amber);--vbg:var(--amber-bg)}.verdict.GO{--vc:var(--green);--vbg:var(--green-bg)}.verdict.DRY{--vc:#64748b;--vbg:transparent}
</style></head><body><main>
<h1>bumpscan runs</h1><p class="sub">${rows.length} run${rows.length === 1 ? '' : 's'}, newest first. Verified breaks and behaviors are counted.</p>
<div class="card"><table>
<thead><tr><th>Date</th><th>Package</th><th>Change</th><th>Ecosystem</th><th>Verdict</th><th class="n">Breaks</th><th class="n">Behaviors</th><th>Report</th></tr></thead>
<tbody>
${body}
</tbody></table></div>
</main></body></html>
`;
}

/** Rebuilds index.html from every bumpscan report .json in dir. Never deletes anything. */
export async function writeIndex(dir: string): Promise<string> {
  const file = path.join(dir, 'index.html');
  await fs.writeFile(file, renderIndex(await readRows(dir)));
  return file;
}
