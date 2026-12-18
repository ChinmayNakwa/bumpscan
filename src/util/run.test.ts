import { describe, expect, it } from 'vitest';
import { shellArg } from './run.js';

describe('shellArg', () => {
  it('leaves everything alone off Windows', () => {
    expect(shellArg('a b&c', false)).toBe('a b&c');
  });
  it('quotes only unsafe args on Windows', () => {
    expect(shellArg('express@5.1.0', true)).toBe('express@5.1.0');
    expect(shellArg('requests==2.0', true)).toBe('requests==2.0');
    expect(shellArg('C:\\Users\\a b\\tsc.cmd', true)).toBe('"C:\\Users\\a b\\tsc.cmd"');
    expect(shellArg('a>=1', true)).toBe('"a>=1"');
  });
});
