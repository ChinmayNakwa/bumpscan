import fs from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { Report } from '../types.js';
import { MARKER, MAX_COMMENT, buildComment, buildNoopComment } from './comment.js';
import { parsePackagesInput, shouldFail } from './main.js';

const addSample = JSON.parse(fs.readFileSync(new URL('../../examples/sample-add-report.json', import.meta.url), 'utf8')) as Report;

const sample = JSON.parse(fs.readFileSync(new URL('../../examples/sample-report.json', import.meta.url), 'utf8')) as Report;
const opts = { repository: 'acme/app', headSha: 'abc123', serverUrl: 'https://github.com' };

describe('comment', () => {
  it('renders sample report', () => {
    const md = buildComment([{ name: 'x', report: sample }], opts);
    expect(md.startsWith(MARKER)).toBe(true);
    expect(md).toContain('**BLOCK**');
    expect(md).toContain('-token context · 2 questions (2nd served from cache)');
    expect(md).toContain('https://github.com/acme/app/blob/abc123/src/server.js#L25');
    expect(md).toContain('→ network');
    expect(md).toContain('Verifier:');
    expect(md.length).toBeLessThan(MAX_COMMENT);
  });

  it('stays under the cap', () => {
    const big: Report = structuredClone(sample);
    big.breaks = Array.from({ length: 600 }, (_, i) => {
      const b = structuredClone(sample.breaks[0]);
      b.finding.title = `break ${i} ` + 'x'.repeat(200);
      return b;
    });
    const md = buildComment([{ name: 'x', report: big }, { name: 'y', report: big }], opts);
    expect(md.length).toBeLessThanOrEqual(MAX_COMMENT);
    expect(md).toContain('truncated');
    expect(md.startsWith(MARKER)).toBe(true);
  });

  it('labels upgrades and new dependencies differently', () => {
    expect(buildComment([{ name: 'x', report: sample }], opts)).toContain('### Upgrade: fast-parse 1.4.2 -> 2.0.0 : **BLOCK**');
    const md = buildComment([{ name: 'x', report: addSample }, { name: 'y', report: sample }], opts);
    expect(md).toContain('### New dependency: chalkk@5.3.1 : **BLOCK**');
    expect(md).toContain('compared with previous release 5.3.0');
    expect(md).toContain('`typosquat-of:chalk`: Name is one character away');
    expect(md).toContain('### Upgrade: fast-parse');
  });

  it('add mode: no breaks section, first release wording', () => {
    const first: Report = structuredClone(addSample);
    first.target.from = '';
    const md = buildComment([{ name: 'x', report: first }], opts);
    expect(md).toContain('first release: no previous version to compare');
    expect(md).not.toContain('Breaks in your code');
    expect(md).not.toContain('Reachable from');
    const compact = buildComment([{ name: 'x', report: first }], opts, 10);
    expect(compact).toContain('New dependency: chalkk@5.3.1');
  });

  it('noop and errors', () => {
    expect(buildNoopComment()).toContain(MARKER);
    expect(buildNoopComment()).toContain('add or bump');
    expect(buildComment([{ name: 'p', error: 'boom' }], opts)).toContain('Scan failed: boom');
  });
});

describe('main helpers', () => {
  it('fail-on', () => {
    expect(shouldFail('block', 'REVIEW')).toBe(false);
    expect(shouldFail('block', 'BLOCK')).toBe(true);
    expect(shouldFail('review', 'REVIEW')).toBe(true);
    expect(shouldFail('none', 'BLOCK')).toBe(false);
  });
  it('packages input: upgrades and adds', () => {
    const r = parsePackagesInput('express@4..5, pypi:openai@0.28.1..1.3.0 left-pad@1.3.0 pypi:requests');
    expect(r.upgrades).toHaveLength(2);
    expect(r.adds).toEqual([
      { eco: 'npm', name: 'left-pad', version: '1.3.0' },
      { eco: 'pypi', name: 'requests', version: 'latest' },
    ]);
    expect(parsePackagesInput(undefined)).toEqual({ upgrades: [], adds: [] });
  });
});

describe('comment escaping of signal titles', () => {
  it('neutralises images, html, links and mentions', () => {
    const r = JSON.parse(JSON.stringify(sample)) as Report;
    r.signals = [{ level: 'high', package: 'p', title: '![x](https://attacker/beacon) <img src=x> [a](b) @octocat `c`' } as any];
    const body = buildComment([{ report: r, name: 'p' } as any], opts);
    expect(body).not.toContain('![x]');
    expect(body).not.toContain('<img');
    expect(body).not.toContain('[a]');
    expect(body).not.toContain('@octocat');
    expect(body).toContain('\\!\\[x\\]');
  });
  it('leaves backticks in trusted break titles intact', () => {
    const r = JSON.parse(JSON.stringify(sample)) as Report;
    r.breaks[0].finding.title = '`app.del` removed';
    const body = buildComment([{ report: r, name: 'p' } as any], opts);
    expect(body).toContain('| `app.del` removed |');
    expect(body).not.toContain('\\`app.del');
  });
});
