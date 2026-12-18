import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Report } from '../types.js';
import { reportView } from './summary.js';

const sample = (): Report => JSON.parse(readFileSync('examples/fixture-sample-report.json', 'utf8'));

describe('headline', () => {
  const headline = async (mut: (r: Report) => void) => {
    const r = sample();
    mut(r);
    return reportView(r).headline;
  };
  it('GO and DRY RUN', async () => {
    expect(await headline((r) => { r.verdict.level = 'GO'; r.breaks = []; r.behaviors = []; r.signals = []; })).toContain('No breaks in your code and no risky new behavior.');
    expect(await headline((r) => { r.verdict.level = 'DRY RUN'; r.breaks = []; r.behaviors = []; })).toContain('Dry run: nothing was sent to the model.');
  });
  it('BLOCK with breaks and with none', async () => {
    const t = await headline(() => {});
    expect(t).toMatch(/\d+ breaks? in your code( and \d+ risky behaviors?)?: do not merge as is\./);
    const t2 = await headline((r) => { r.breaks = []; r.behaviors = r.behaviors.slice(0, 1); r.signals = []; });
    expect(t2).toContain('Safe for your code, but 1 finding needs a decision before you merge.');
  });
  const sig = (): any => ({ level: 'review', kind: 'osv-vuln-new', title: 'New advisory', package: 'x', version: '1.0.0', evidence: [] });
  const weak = (r: Report, n: number) => {
    r.breaks = [];
    r.behaviors = r.behaviors.slice(0, 1 + n).map((b, i) => ({ ...b, status: i === 0 ? 'verified' : 'weak' })) as any;
  };
  it('counts only verified items, unverified listed separately', async () => {
    const t = await headline((r) => { weak(r, 2); r.behaviors.push({ ...r.behaviors[0], status: 'weak' } as any); r.behaviors.length = 3; r.signals = [sig()]; r.verdict.level = 'BLOCK'; });
    expect(t).toContain('Safe for your code, but 2 findings need a decision before you merge, plus 2 unverified notes.');
  });
  it('singular forms', async () => {
    const t = await headline((r) => { weak(r, 1); r.signals = []; r.verdict.level = 'BLOCK'; });
    expect(t).toContain('Safe for your code, but 1 finding needs a decision before you merge, plus 1 unverified note.');
  });
  it('only unverified notes', async () => {
    const t = await headline((r) => { r.breaks = []; r.behaviors = r.behaviors.slice(0, 2).map((b) => ({ ...b, status: 'weak' })) as any; r.signals = []; r.verdict.level = 'REVIEW'; });
    expect(t).toContain('Probably safe, but 2 unverified notes need a look before you merge.');
    const t1 = await headline((r) => { r.breaks = []; r.behaviors = r.behaviors.slice(0, 1).map((b) => ({ ...b, status: 'weak' })) as any; r.signals = []; r.verdict.level = 'BLOCK'; });
    expect(t1).toContain('Probably safe, but 1 unverified note needs a look before you merge.');
  });
  it('REVIEW', async () => {
    const t = await headline((r) => { r.verdict.level = 'REVIEW'; r.breaks = []; r.behaviors = r.behaviors.slice(0, 2); r.signals = []; });
    expect(t).toMatch(/Probably fine, but \d+ items? needs? a look before you merge\./);
  });
});


describe('todo', () => {
  it('lists verified items first, then unverified checks', () => {
    const r = sample();
    const t = reportView(r).todo;
    expect(t[0]).toMatch(/^Fix /);
    expect(t.length).toBeGreaterThan(0);
  });
  it('is empty when nothing is found', () => {
    const r = sample();
    r.breaks = []; r.behaviors = []; r.signals = [];
    expect(reportView(r).todo).toEqual([]);
  });
});
