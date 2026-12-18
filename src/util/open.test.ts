import { describe, expect, it } from 'vitest';
import { openCommand } from './open.js';

describe('openCommand', () => {
  it('windows: empty title and a quoted path with spaces, passed verbatim', () => {
    const c = openCommand('win32', 'C:\\Users\\a b\\bumpscan-out\\x.html');
    expect(c).toEqual({ cmd: 'cmd', args: ['/c', 'start', '""', '"C:\\Users\\a b\\bumpscan-out\\x.html"'], verbatim: true });
    expect([c.cmd, ...c.args].join(' ')).toBe('cmd /c start "" "C:\\Users\\a b\\bumpscan-out\\x.html"');
  });
  it('macOS and Linux', () => {
    expect(openCommand('darwin', '/tmp/a b/x.html')).toEqual({ cmd: 'open', args: ['/tmp/a b/x.html'] });
    expect(openCommand('linux', '/tmp/x.html')).toEqual({ cmd: 'xdg-open', args: ['/tmp/x.html'] });
  });
});
