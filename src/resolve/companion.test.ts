import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { declaredRange, pickTypesVersion, typesPackageName } from './companion.js';

describe('typesPackageName', () => {
  it('maps plain and scoped names', () => {
    expect(typesPackageName('express')).toBe('@types/express');
    expect(typesPackageName('@a/b')).toBe('@types/a__b');
    expect(typesPackageName('@types/node')).toBeNull();
  });
});

describe('pickTypesVersion', () => {
  const vs = ['4.17.21', '5.0.0', '5.0.1', '5.0.2-beta.1', '5.0.3', '6.0.0-rc.1'];
  it('picks the newest stable of the major', () => {
    expect(pickTypesVersion(vs, 5)).toBe('5.0.3');
    expect(pickTypesVersion(vs, 4)).toBe('4.17.21');
  });
  it('falls back to a prerelease only when no stable exists', () => {
    expect(pickTypesVersion(vs, 6)).toBe('6.0.0-rc.1');
  });
  it('returns null when the major has no types', () => {
    expect(pickTypesVersion(vs, 7)).toBeNull();
  });
});

describe('declaredRange', () => {
  it('reads dependencies and devDependencies', async () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bs-co-'));
    fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ dependencies: { a: '^1' }, devDependencies: { '@types/a': '^1.2.0' } }));
    expect(await declaredRange(d, '@types/a')).toBe('^1.2.0');
    expect(await declaredRange(d, 'a')).toBe('^1');
    expect(await declaredRange(d, 'zzz')).toBeNull();
  });
});
