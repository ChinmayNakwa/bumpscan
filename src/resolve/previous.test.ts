import { describe, expect, it, vi } from 'vitest';
import { comparePep440, npmPrevious, previousRelease, pypiPrevious } from './previous.js';

vi.mock('./npm.js', () => ({
  packument: async (name: string) =>
    name === 'first'
      ? { versions: { '1.0.0': {} } }
      : { versions: { '1.0.0': {}, '1.1.0': { deprecated: 'x' }, '1.2.0-beta.1': {}, '2.0.0': {} } },
}));

const f = (t: string, yanked = false) => [{ upload_time_iso_8601: t, yanked }];

describe('npmPrevious', () => {
  const doc = { versions: { '1.0.0': {}, '1.1.0': {}, '1.2.0-beta.1': {}, '2.0.0-rc.1': {}, '2.0.0': {} } };
  it('skips prereleases for a stable target', () => {
    expect(npmPrevious(doc, '2.0.0')).toBe('1.1.0');
  });
  it('allows prereleases for a prerelease target', () => {
    expect(npmPrevious(doc, '2.0.0')).toBe('1.1.0');
    expect(npmPrevious(doc, '2.0.0-rc.1')).toBe('1.2.0-beta.1');
  });
  it('prefers non-deprecated, falls back to deprecated', () => {
    expect(npmPrevious({ versions: { '1.0.0': {}, '1.1.0': { deprecated: 'x' }, '2.0.0': {} } }, '2.0.0')).toBe('1.0.0');
    expect(npmPrevious({ versions: { '1.1.0': { deprecated: 'x' }, '2.0.0': {} } }, '2.0.0')).toBe('1.1.0');
  });
  it('undefined for the first release', () => {
    expect(npmPrevious({ versions: { '1.0.0': {} } }, '1.0.0')).toBeUndefined();
  });
});

describe('comparePep440', () => {
  it('orders releases numerically', () => {
    expect(comparePep440('1.10', '1.9')).toBeGreaterThan(0);
    expect(comparePep440('1.0', '1.0.0')).toBe(0);
    expect(comparePep440('2.0.0', '1.99.99')).toBeGreaterThan(0);
  });
  it('pre and dev releases are lower', () => {
    expect(comparePep440('2.0.0rc1', '2.0.0')).toBeLessThan(0);
    expect(comparePep440('2.0.0a1', '2.0.0b1')).toBeLessThan(0);
    expect(comparePep440('2.0.0b1', '2.0.0rc1')).toBeLessThan(0);
    expect(comparePep440('2.0.0.dev1', '2.0.0a1')).toBeLessThan(0);
    expect(comparePep440('2.0.0.post1', '2.0.0')).toBeGreaterThan(0);
  });
  it('NaN when unparseable', () => {
    expect(comparePep440('weird', '1.0')).toBeNaN();
  });
});

describe('pypiPrevious', () => {
  const releases = {
    '1.0': f('2020-01-01T00:00:00Z'),
    '1.9': f('2020-02-01T00:00:00Z'),
    '1.10': f('2020-03-01T00:00:00Z'),
    '1.11': f('2020-04-01T00:00:00Z', true),
    '1.12': [],
    '2.0rc1': f('2020-05-01T00:00:00Z'),
    '2.0': f('2020-06-01T00:00:00Z'),
  };
  it('skips yanked, empty and prereleases, orders numerically', () => {
    expect(pypiPrevious(releases, '2.0')).toBe('1.10');
  });
  it('prerelease target can see prereleases', () => {
    expect(pypiPrevious(releases, '2.0')).toBe('1.10');
    expect(pypiPrevious({ ...releases, '2.0rc2': f('2020-05-15T00:00:00Z') }, '2.0rc2')).toBe('2.0rc1');
  });
  it('falls back to upload time for odd versions', () => {
    const r = { 'foo-a': f('2020-01-01T00:00:00Z'), 'foo-b': f('2020-02-01T00:00:00Z'), 'foo-c': f('2020-03-01T00:00:00Z') };
    expect(pypiPrevious(r, 'foo-c')).toBe('foo-b');
  });
  it('undefined for the first release', () => {
    expect(pypiPrevious({ '0.1': f('2020-01-01T00:00:00Z') }, '0.1')).toBeUndefined();
  });
});

describe('previousRelease (mocked packument)', () => {
  it('npm', async () => {
    expect(await previousRelease('npm', 'x', '2.0.0')).toBe('1.0.0');
    expect(await previousRelease('npm', 'first', '1.0.0')).toBeUndefined();
  });
});
