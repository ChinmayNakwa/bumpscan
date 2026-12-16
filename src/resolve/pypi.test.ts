import { describe, expect, it } from 'vitest';
import { excludeNewerCutoff, uvCompileArgs } from './pypi.js';

describe('uv args', () => {
  it('adds exclude-newer one day after upload, RFC 3339, and keeps only-binary', () => {
    expect(excludeNewerCutoff('2023-05-22T15:12:44.123Z')).toBe('2023-05-23T15:12:44Z');
    const a = uvCompileArgs('3.12', '2023-05-22T15:12:44.000Z');
    expect(a).toContain('--only-binary');
    expect(a[a.indexOf('--exclude-newer') + 1]).toBe('2023-05-23T15:12:44Z');
  });
  it('omits exclude-newer when upload time unknown', () => {
    expect(uvCompileArgs('3.12')).not.toContain('--exclude-newer');
  });
});
