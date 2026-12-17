import { describe, expect, it } from 'vitest';
import { parseAddSpec } from './spec.js';

describe('parseAddSpec', () => {
  it('defaults to latest', () => {
    expect(parseAddSpec('express')).toEqual({ eco: 'npm', name: 'express', version: 'latest' });
  });
  it('versions, scopes, ecosystems', () => {
    expect(parseAddSpec('express@5.1.0').version).toBe('5.1.0');
    expect(parseAddSpec('@scope/pkg')).toEqual({ eco: 'npm', name: '@scope/pkg', version: 'latest' });
    expect(parseAddSpec('@scope/pkg@^2')).toEqual({ eco: 'npm', name: '@scope/pkg', version: '^2' });
    expect(parseAddSpec('pypi:requests@2.32.3')).toEqual({ eco: 'pypi', name: 'requests', version: '2.32.3' });
    expect(parseAddSpec('npm:zod@next').version).toBe('next');
    expect(parseAddSpec('requests', 'pypi').eco).toBe('pypi');
  });
  it('rejects ranges', () => {
    expect(() => parseAddSpec('express@4..5')).toThrow(/upgrade/);
  });
});
