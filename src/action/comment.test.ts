import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Report } from '../types.js';
import { MARKER, MAX_COMMENT, buildComment, buildNoopComment } from './comment.js';
import { parsePackagesInput, shouldFail } from './main.js';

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

  it('noop and errors', () => {
    expect(buildNoopComment()).toContain(MARKER);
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
  it('packages input', () => {
    expect(parsePackagesInput('express@4..5, pypi:openai@0.28.1..1.3.0')).toHaveLength(2);
  });
});
