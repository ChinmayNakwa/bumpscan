import fs from 'node:fs/promises';
import path from 'node:path';
import { renderHtml } from './html.js';
import { containsPath, ensureGitignore } from '../util/gitignore.js';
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
  o: { out: string; html: boolean; sarif?: boolean; patch?: boolean; repoDir?: string },
): Promise<WrittenOutputs> {
  const dir = path.resolve(o.out);
  await fs.mkdir(dir, { recursive: true });
  if (!containsPath(dir, o.repoDir ?? process.cwd())) await ensureGitignore(dir, 'keeps reports out of git');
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

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Local time, locale-independent: `19 Dec 2026, 00:31`. Empty for an unparseable date. */
export function readableDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const INDEX_CSS = `:root{color-scheme:light dark;--bg:#fff;--ink:#1a1a1a;--muted:#6b6b6b;--line:#e6e6e6;--block:#b3261e;--review:#a15c00;--go:#1f6f43;--dry:#6b6b6b;--serif:"Iowan Old Style","Charter","Source Serif Pro",Georgia,serif;--sans:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--ink:#ececec;--muted:#a0a0a0;--line:#2c2c2c;--block:#ff8a80;--review:#f0b45a;--go:#6fcf97;--dry:#a0a0a0}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 var(--sans)}
.page{max-width:720px;margin:0 auto;padding:32px 24px 72px}
.top{display:flex;justify-content:space-between;gap:4px 24px;flex-wrap:wrap;font-size:14px;color:var(--muted);padding-bottom:12px;border-bottom:1px solid var(--ink)}
h1{font:500 44px/1.08 var(--serif);letter-spacing:-.01em;margin:40px 0 12px}
p.sub{color:var(--muted);margin:0 0 32px}
a{color:inherit;text-decoration:underline;text-decoration-color:var(--muted);text-underline-offset:3px}a:hover{text-decoration-color:var(--ink)}
:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
.tw{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:15px}
th,td{text-align:left;vertical-align:top;padding:10px 14px 10px 0;border-bottom:1px solid var(--line)}
th{font-weight:500;font-size:14px;color:var(--muted);border-bottom:1px solid var(--ink);white-space:nowrap}
td.n,th.n{text-align:right;font-variant-numeric:tabular-nums}td.when{white-space:nowrap;font-size:14px;color:var(--muted)}
td.v{white-space:nowrap;font-weight:600;color:var(--vc)}.v-BLOCK{--vc:var(--block)}.v-REVIEW{--vc:var(--review)}.v-GO{--vc:var(--go)}.v-DRY{--vc:var(--dry)}
.sec{display:block;font-size:14px;color:var(--muted)}.hot{color:var(--block)}
@media (max-width:520px){h1{font-size:34px}.page{padding:24px 20px 56px}}`;

const WORD: Record<string, string> = { BLOCK: 'Block', REVIEW: 'Review', GO: 'Go', 'DRY RUN': 'Dry run' };
const ECO: Record<string, string> = { npm: 'npm', pypi: 'PyPI', local: 'local' };

export function renderIndex(rows: Row[], dirName = ''): string {
  const blocked = rows.filter((x) => x.report.verdict.level === 'BLOCK').length;
  const title = rows.length === 1 ? '1 run' : `${rows.length} runs, ${blocked ? `${blocked} blocked` : 'all clear'}`;
  const version = rows[0]?.report.tool.version ?? '';
  const body = rows
    .map(({ report: r, html, file, time }) => {
      const lvl = r.verdict.level;
      const cls = lvl === 'DRY RUN' ? 'DRY' : lvl;
      const add = r.mode === 'add';
      const breaks = (r.breaks ?? []).filter((x) => x.status === 'verified').length;
      const behaviors = (r.behaviors ?? []).filter((x) => x.status === 'verified').length;
      const link = html ?? file;
      const href = esc(encodeURI(link).replace(/#/g, '%23').replace(/\?/g, '%3F'));
      const sub = add ? `install review · ${esc(r.target.to)}` : `${esc(r.target.from)} &rarr; ${esc(r.target.to)} · ${esc(ECO[r.target.eco] ?? r.target.eco)}`;
      const w = time ? esc(readableDate(r.createdAt)) : '?';
      return `<tr><td class="v v-${esc(cls)}">${esc(WORD[lvl] ?? lvl)}</td>` +
        `<td><a href="${href}">${esc(r.target.name)}</a><span class="sec">${sub}</span></td>` +
        `<td class="n">${breaks}</td><td class="n${behaviors ? ' hot' : ''}">${behaviors}</td><td class="when">${w}</td></tr>`;
    })
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>bumpscan runs</title>
<style>
${INDEX_CSS}
</style></head><body><div class="page">
<div class="top"><span>bumpscan ${esc(version)}</span><span>${esc(dirName)}</span></div>
<h1>${esc(title)}</h1><p class="sub">Newest first. Each row opens its full report.</p>
<div class="tw"><table>
<thead><tr><th scope="col">Verdict</th><th scope="col">Package</th><th scope="col" class="n">Breaks</th><th scope="col" class="n">Behaviors</th><th scope="col">Run</th></tr></thead>
<tbody>
${body}
</tbody></table></div>
</div></body></html>
`;
}

/** Rebuilds index.html from every bumpscan report .json in dir. Never deletes anything. */
export async function writeIndex(dir: string): Promise<string> {
  const file = path.join(dir, 'index.html');
  await fs.writeFile(file, renderIndex(await readRows(dir), path.basename(dir)));
  return file;
}
