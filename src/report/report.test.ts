import { targetFlags } from './flags.js';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import type { Report } from '../types.js';
import { renderHtml } from './html.js';
import { addSubtitle, reportTitle } from './headline.js';
import { toSarif } from './sarif.js';
import { formatTerminal } from './terminal.js';

const sample = (): Report => JSON.parse(readFileSync('examples/fixture-sample-report.json', 'utf8'));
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

describe('more_sites reporting', () => {
  const withSites = (): Report => {
    const r = sample();
    const b = r.breaks.find((x) => x.status !== 'dropped')!;
    b.finding.more_sites = Array.from({ length: 7 }, (_, i) => ({ path: `repo/src/m${i}.js`, start: i + 1, end: i + 1, quote: 'q' }));
    return r;
  };
  it('terminal shows +N more with the first 5', () => {
    const t = strip(formatTerminal(withSites()));
    expect(t).toContain('+7 more sites: src/m0.js:1, src/m1.js:2, src/m2.js:3, src/m3.js:4, src/m4.js:5, ...');
    expect(t).not.toContain('m5.js');
    expect(t).toMatch(/Breaks in your code \(\d+ breaks? across \d+ files?\)/);
  });
  it('sarif emits a location per site', () => {
    const r = withSites();
    const n = (toSarif(r) as any).runs[0].results.map((x: any) => x.locations.length);
    expect(Math.max(...n)).toBeGreaterThanOrEqual(8);
  });
  it('html embeds the sites', async () => {
    expect(await renderHtml(withSites())).toContain('src/m6.js');
  });
});

const addSample = (): Report => JSON.parse(readFileSync('examples/sample-add-report.json', 'utf8'));

/** Runs the report template against a tiny fake DOM and returns the rendered text and document title. */
async function runTemplate(r: Report): Promise<{ text: string; title: string }> {
  class El {
    children: any[] = [];
    nodeType = 1;
    attrs: Record<string, string> = {};
    constructor(public tag: string, public data = '') {}
    setAttribute(k: string, v: string) { this.attrs[k] = v; }
    appendChild(c: any) { this.children.push(c); return c; }
    addEventListener() {}
    focus() {}
    set textContent(v: string) { this.children = [new El('#text', v)]; }
    get text(): string { return this.tag === '#text' ? this.data : this.children.map((c) => c.text).join(' '); }
  }
  const root = new El('div');
  const doc: any = {
    title: '',
    getElementById: () => root,
    createElement: (t: string) => new El(t),
    createElementNS: (_: string, t: string) => new El(t),
    createTextNode: (d: string) => Object.assign(new El('#text', d), { nodeType: 3 }),
  };
  const html = await renderHtml(r);
  const src = html.match(/<script>([\s\S]*)<\/script>/)![1];
  vm.runInNewContext(src, { document: doc, location: { hash: '' }, history: { replaceState() {} }, Date, Math, JSON });
  return { text: root.text.replace(/\s+/g, ' '), title: doc.title };
}

describe('memo headline', () => {
  const headline = async (mut: (r: Report) => void) => {
    const r = sample();
    mut(r);
    const t = (await runTemplate(r)).text;
    return t;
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

describe('add mode', () => {
  it('upgrade report is unaffected by the add-mode code paths', async () => {
    const { text, title } = await runTemplate(sample());
    expect(title).toContain('fast-parse 1.4.2 → 2.0.0');
    expect(text).toContain('in your code');
    expect(text).not.toContain('Install review');
  });

  it('headline helpers', () => {
    const r = addSample();
    expect(reportTitle(r)).toBe('Install review: chalkk@5.3.1');
    expect(addSubtitle(r)).toBe('compared with previous release 5.3.0');
    r.target.from = '';
    expect(addSubtitle(r)).toBe('first release: no previous version to compare');
    expect(addSubtitle(sample())).toBe('');
  });

  it('html: install-review title, flags with explanations, no breakage section', async () => {
    const { text, title } = await runTemplate(addSample());
    expect(title).toBe('bumpscan: Install review: chalkk@5.3.1 (BLOCK)');
    expect(text).toContain('Install review · chalkk@5.3.1 · compared with 5.3.0');
    expect(text).toContain('before you install.');
    expect(text).toContain('typosquat-of:chalk');
    expect(text).toContain('one character away from the popular package "chalk"');
    expect(text).not.toContain('in your code');
    expect(text).not.toContain('No breaks found');
  });

  it('terminal: add-mode layout', () => {
    const out = strip(formatTerminal(addSample()));
    expect(out).toContain('Install review: chalkk@5.3.1');
    expect(out).toContain('compared with previous release 5.3.0');
    expect(out).toContain('Flags (6)');
    expect(out).toContain('typosquat-of:chalk');
    expect(out).not.toContain('Breaks in your code');
    expect(out).not.toContain('no call path from your code');
    for (const l of out.split('\n')) expect(l.length).toBeLessThanOrEqual(104);
    const first = addSample();
    first.target.from = '';
    expect(strip(formatTerminal(first))).toContain('first release: no previous version to compare');
  });

  it('sarif: flags become results, upgrade results carry no mode', () => {
    const log = toSarif(addSample()) as any;
    const rs = log.runs[0].results;
    expect(rs.filter((x: any) => x.ruleId.startsWith('bumpscan/flag/'))).toHaveLength(6);
    expect(rs.some((x: any) => x.ruleId === 'bumpscan/behavior/install-hook')).toBe(true);
    expect((toSarif(sample()) as any).runs[0].results[0].properties.mode).toBeUndefined();
  });

  it('hides the repo label when the add report has no packed repo', async () => {
    expect(strip(formatTerminal(addSample()))).toContain('repo: ');
    const r = addSample();
    r.repo = { name: '', files: 0 };
    expect(strip(formatTerminal(r))).not.toContain('repo:');
    const without = (await runTemplate(r)).text;
    expect(without).not.toContain(addSample().repo.name + ' ·');
    expect((await runTemplate(addSample())).text).toContain(addSample().repo.name + ' ·');
  });

  it('targetFlags matches PyPI names after normalization', () => {
    const r = addSample();
    r.target.eco = 'pypi';
    r.target.name = 'Foo_Bar';
    r.deps.flags = [{ name: 'foo-bar', version: r.target.to, flags: ['sdist-only'] }];
    expect(targetFlags(r)).toEqual(['sdist-only']);
  });
});
