import { describe, expect, it } from 'vitest';
import { lockVersion } from './lockfile.js';

describe('lockVersion', () => {
  it('package-lock v3 / v1', () => {
    const v3 = JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/express': { version: '4.18.2' }, 'node_modules/a/node_modules/express': { version: '3.0.0' } } });
    expect(lockVersion('package-lock.json', v3, 'express')).toBe('4.18.2');
    const v1 = JSON.stringify({ lockfileVersion: 1, dependencies: { express: { version: '4.17.1' } } });
    expect(lockVersion('package-lock.json', v1, 'express')).toBe('4.17.1');
    expect(lockVersion('package-lock.json', v3, 'zod')).toBeNull();
  });
  it('yarn classic and berry', () => {
    const classic = 'express@^4.17.0, express@^4.18.0:\n  version "4.18.2"\n  resolved "x"\n\nexpress-session@^1.0.0:\n  version "1.0.0"\n';
    expect(lockVersion('yarn.lock', classic, 'express')).toBe('4.18.2');
    const berry = '"express@npm:^4.18.0":\n  version: 4.18.3\n  resolution: "express@npm:4.18.3"\n';
    expect(lockVersion('yarn.lock', berry, 'express')).toBe('4.18.3');
  });
  it('pnpm importers and packages', () => {
    const imp = "importers:\n  .:\n    dependencies:\n      express:\n        specifier: ^4.18.0\n        version: 4.18.2(supports-color@5.5.0)\n";
    expect(lockVersion('pnpm-lock.yaml', imp, 'express')).toBe('4.18.2');
    const pk = "packages:\n  /express@4.17.1:\n    resolution: {}\n  /express-session@1.0.0:\n    resolution: {}\n";
    expect(lockVersion('pnpm-lock.yaml', pk, 'express')).toBe('4.17.1');
  });
});
