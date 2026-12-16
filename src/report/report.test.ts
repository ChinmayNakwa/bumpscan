import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Report } from '../types.js';
import { renderHtml } from './html.js';
import { toSarif } from './sarif.js';
import { formatTerminal } from './terminal.js';

const sample = (): Report => JSON.parse(readFileSync('examples/sample-report.json', 'utf8'));
const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('renderHtml', () => {
  it('injects the data and escapes script terminators', async () => {
    const r = sample();
    r.summary.breakage = 'evil </script><script>alert(1)</script> $& $1';
    const html = await renderHtml(r);
    expect(html).not.toContain('/*__BUMPSCAN_DATA__*/null');
    expect(html).toContain('\\u003c/script>');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
    const m = html.match(/const REPORT = (.*);\n/);
    const parsed = JSON.parse(m![1]);
    expect(parsed.summary.breakage).toBe(r.summary.breakage);
    expect(parsed.target.name).toBe('fast-parse');
  });
  it('has no external requests', async () => {
    expect(await renderHtml(sample())).not.toMatch(/(src|href)=["']https?:/);
  });
  it('template script parses', async () => {
    const html = await renderHtml(sample());
    const src = html.match(/<script>([\s\S]*)<\/script>/)![1];
    expect(() => new Function(src)).not.toThrow();
  });
});

describe('formatTerminal', () => {
  const out = strip(formatTerminal(sample()));
  it('contains the key sections', () => {
    expect(out).toContain('fast-parse 1.4.2 -> 2.0.0');
    expect(out).toContain('BLOCK');
    expect(out).toContain('src/server.js:25  [high]');
    expect(out).toContain('[high] network [tiny-telemetry@0.3.1]');
    expect(out).toContain('NOT mentioned');
    expect(out).toMatch(/11 proposed -> 10 kept -> 1 dropped/);
  });
  it('stays within ~100 columns', () => {
    for (const l of out.split('\n')) expect(l.length).toBeLessThanOrEqual(104);
  });
});

describe('toSarif', () => {
  const log = toSarif(sample()) as any;
  it('has SARIF 2.1.0 shape', () => {
    expect(log.version).toBe('2.1.0');
    const run = log.runs[0];
    expect(run.tool.driver.name).toBe('bumpscan');
    expect(run.results).toHaveLength(10);
    expect(run.tool.driver.rules.length).toBeGreaterThan(1);
  });
  it('strips repo/ and maps levels', () => {
    const rs = log.runs[0].results;
    expect(rs[0].locations[0].physicalLocation.artifactLocation.uri).toBe('src/server.js');
    expect(rs[0].level).toBe('error');
    expect(rs.find((x: any) => x.ruleId === 'bumpscan/behavior/env').level).toBe('warning');
    expect(rs.find((x: any) => x.ruleId === 'bumpscan/behavior/network').level).toBe('error');
  });
});
