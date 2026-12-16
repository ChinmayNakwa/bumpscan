import { afterEach, describe, expect, it } from 'vitest';
import { excludeNewerCutoff, pythonForDate, uvCompileArgs } from './pypi.js';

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

describe('pythonForDate', () => {
  const orig = process.env.BUMPSCAN_PYTHON;
  afterEach(() => {
    if (orig === undefined) delete process.env.BUMPSCAN_PYTHON;
    else process.env.BUMPSCAN_PYTHON = orig;
  });
  it('picks CPython by upload date', () => {
    delete process.env.BUMPSCAN_PYTHON;
    expect(pythonForDate('2019-06-01T00:00:00Z')).toBe('3.7');
    expect(pythonForDate('2020-04-01T00:00:00Z')).toBe('3.8');
    expect(pythonForDate('2021-12-01T00:00:00Z')).toBe('3.9');
    expect(pythonForDate('2023-03-31T00:00:00Z')).toBe('3.10');
    expect(pythonForDate('2023-09-01T00:00:00Z')).toBe('3.11');
    expect(pythonForDate('2024-06-01T00:00:00Z')).toBe('3.12');
    expect(pythonForDate('2025-04-01T00:00:00Z')).toBe('3.13');
    expect(pythonForDate(undefined)).toBe('3.12');
  });
  it('honours BUMPSCAN_PYTHON', () => {
    process.env.BUMPSCAN_PYTHON = '3.9';
    expect(pythonForDate('2025-09-01T00:00:00Z')).toBe('3.9');
  });
});
