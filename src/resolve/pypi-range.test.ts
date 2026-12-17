import { describe, expect, it, vi } from 'vitest';

vi.mock('../util/run.js', () => ({
  fetchJson: async () => {
    const f = (yanked = false) => [{ yanked }];
    return {
      info: { version: '3.0' },
      releases: {
        '1.3.0': f(), '1.4.0': f(), '1.4.5': f(), '1.5.0': f(), '2.0': f(), '2.1.0': f(), '2.2.0': f(true),
        '2.3.0rc1': f(), '2.3.0': [],
      },
    };
  },
  run: async () => ({ code: 0, stdout: '', stderr: '' }),
}));
const { resolvePypiVersion } = await import('./pypi.js');

describe('resolvePypiVersion with specifiers', () => {
  it.each([
    ['>=2.0', '2.1.0'],
    ['~=1.4', '1.5.0'],
    ['~=1.4.0', '1.4.5'],
    ['>=1,<2', '1.5.0'],
    ['^2.0', '2.1.0'],
    ['~1.4', '1.4.5'],
    ['!=2.1.0,>=2', '2.0'],
    ['<1.4', '1.3.0'],
    ['==1.4.*', '1.4.5'],
  ])('%s -> %s', async (spec, want) => {
    expect(await resolvePypiVersion('x', spec)).toBe(want);
  });
  it('keeps exact and latest behaviour', async () => {
    expect(await resolvePypiVersion('x', '1.2.3')).toBe('1.2.3');
    expect(await resolvePypiVersion('x', 'latest')).toBe('3.0');
    expect(await resolvePypiVersion('x', '*')).toBe('3.0');
  });
  it('throws when nothing satisfies', async () => {
    await expect(resolvePypiVersion('x', '>=9')).rejects.toThrow(/satisfies/);
  });
});
