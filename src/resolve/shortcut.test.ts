import { describe, expect, it } from 'vitest';
import { shortcutFrom } from './shortcut.js';

describe('shortcutFrom', () => {
  it('passes npm ranges and exact versions through', () => {
    expect(shortcutFrom('npm', 'express', '^4.18.0')).toBe('^4.18.0');
    expect(shortcutFrom('npm', 'express', '4.18.2')).toBe('4.18.2');
  });
  it('accepts exact PyPI versions', () => {
    expect(shortcutFrom('pypi', 'requests', '2.31.0')).toBe('2.31.0');
    expect(shortcutFrom('pypi', 'x', '1.0rc1')).toBe('1.0rc1');
  });
  it('rejects PyPI specifiers and latest', () => {
    for (const v of ['>=0.26', '~=2.31', 'latest', '>=1,<2']) {
      expect(() => shortcutFrom('pypi', 'httpx', v)).toThrow(/declared as '.*' with no locked version.*pypi:httpx@<from>\.\.<to>/);
    }
  });
});
