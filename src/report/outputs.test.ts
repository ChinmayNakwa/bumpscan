import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Report } from '../types.js';
import { readableDate, runStem, safeSegment, stamp, writeRunOutputs } from './outputs.js';

const base = (): Report => JSON.parse(fs.readFileSync('examples/sample-report.json', 'utf8'));
const mk = (over: Partial<Report> & { name?: string; level?: string } = {}): Report => {
  const r = base();
  r.createdAt = over.createdAt ?? new Date(2026, 11, 19, 1, 2, 33).toISOString();
  r.target = { eco: 'npm', name: over.name ?? 'langchain-google-genai', from: '4.2.7', to: '4.6.0' };
  if (over.mode) r.mode = over.mode;
  if (over.level) r.verdict = { level: over.level as any, reasons: [] };
  return r;
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bs-out-'));

describe('run stems', () => {
  it('formats upgrade, scoped and add names', () => {
    expect(stamp(new Date(2026, 11, 19, 1, 2, 33).toISOString())).toBe('2026-12-19_010233');
    expect(runStem(mk())).toBe('langchain-google-genai_4.2.7-4.6.0_2026-12-19_010233');
    expect(runStem(mk({ name: '@scope/pkg' }))).toBe('scope__pkg_4.2.7-4.6.0_2026-12-19_010233');
    expect(runStem(mk({ mode: 'add' }))).toBe('add_langchain-google-genai_4.6.0_2026-12-19_010233');
    expect(safeSegment('a:b*c?')).toBe('a-b-c-');
  });
  it('appends _2, _3 on collision', async () => {
    const d = tmp();
    const a = await writeRunOutputs(mk(), { out: d, html: true });
    const b = await writeRunOutputs(mk(), { out: d, html: true });
    const c = await writeRunOutputs(mk(), { out: d, html: true });
    expect(path.basename(b.html!)).toMatch(/_010233_2\.html$/);
    expect(path.basename(c.html!)).toMatch(/_010233_3\.html$/);
    expect(a.stem).not.toBe(b.stem);
  });
});

describe('index.html', () => {
  it('lists both runs with verdicts, ignores junk, escapes names', async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'junk.json'), '{not json');
    fs.writeFileSync(path.join(d, 'other.json'), JSON.stringify({ tool: { name: 'x' } }));
    await writeRunOutputs(mk({ level: 'GO' }), { out: d, html: true });
    const w = await writeRunOutputs(mk({ name: '<img src=x onerror=alert(1)>', level: 'BLOCK', createdAt: new Date(2026, 11, 19, 2, 0, 0).toISOString() }), { out: d, html: true, sarif: true });
    expect(fs.readdirSync(d).filter((f) => f.endsWith('.html') && f !== 'index.html')).toHaveLength(2);
    expect(w.sarif).toBeTruthy();
    const idx = fs.readFileSync(path.join(d, 'index.html'), 'utf8');
    expect(idx).toContain('v-GO');
    expect(idx).toContain('v-BLOCK');
    expect(idx).not.toContain('<img src=x');
    expect(idx).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(idx).toContain('2 runs, 1 blocked');
    expect(idx.indexOf('>Block<')).toBeLessThan(idx.indexOf('>Go<')); // newest first
  });
  it('includes legacy report.json', async () => {
    const d = tmp();
    fs.writeFileSync(path.join(d, 'report.json'), JSON.stringify(mk()));
    await writeRunOutputs(mk({ mode: 'add' }), { out: d, html: false });
    const idx = fs.readFileSync(path.join(d, 'index.html'), 'utf8');
    expect(idx).toContain('2 runs');
    expect(idx).toContain('install review');
    expect(fs.existsSync(path.join(d, 'report.json'))).toBe(true);
  });
});

describe('readableDate', () => {
  it('formats local time with English month names and 24-hour clock', () => {
    expect(readableDate(new Date(2026, 11, 19, 0, 31, 59).toISOString())).toBe('19 Dec 2026, 00:31');
    expect(readableDate(new Date(2027, 0, 5, 14, 5).toISOString())).toBe('5 Jan 2027, 14:05');
    expect(readableDate('nope')).toBe('');
  });
});
