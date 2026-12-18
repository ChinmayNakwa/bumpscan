import { describe, expect, it } from 'vitest';
import { fmtElapsed, makeProgress } from './savant.js';

describe('fmtElapsed', () => {
  it('formats', () => {
    expect(fmtElapsed(0)).toBe('0s');
    expect(fmtElapsed(45_000)).toBe('45s');
    expect(fmtElapsed(60_000)).toBe('1m 0s');
    expect(fmtElapsed(134_000)).toBe('2m 14s');
    expect(fmtElapsed(3_720_000)).toBe('1h 02m');
  });
});

describe('makeProgress', () => {
  it('non-TTY prints one line per 60s', () => {
    const out: string[] = [];
    const p = makeProgress({ tty: false, label: 'x', write: (m) => out.push(m), t0: 0 });
    for (let s = 1; s <= 190; s++) p(s * 1000, 'reasoning');
    expect(out).toEqual(['[bumpscan]   still reasoning (1m)\n', '[bumpscan]   still reasoning (2m)\n', '[bumpscan]   still reasoning (3m)\n']);
  });
  it('TTY rewrites one line', () => {
    const out: string[] = [];
    makeProgress({ tty: true, label: 'breakage', write: (m) => out.push(m), t0: 0 })(134_000, 'reasoning');
    expect(out).toEqual(['\r\x1b[2K[bumpscan]   breakage · reasoning · 2m 14s']);
  });
});
