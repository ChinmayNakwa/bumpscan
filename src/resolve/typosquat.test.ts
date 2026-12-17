import { describe, expect, it } from 'vitest';
import { typosquatOf } from './typosquat.js';

describe('typosquatOf', () => {
  it('catches typos', () => {
    expect(typosquatOf('npm', 'expres')).toBe('express');
    expect(typosquatOf('npm', 'lodahs')).toBe('lodash');
    expect(typosquatOf('pypi', 'reqeusts')).toBe('requests');
    expect(typosquatOf('pypi', 'requets')).toBe('requests');
  });
  it('catches separator, affix, scope and digit tricks', () => {
    expect(typosquatOf('npm', 'reactdom')).toBe('react-dom');
    expect(typosquatOf('npm', 'lodash-js')).toBe('lodash');
    expect(typosquatOf('npm', 'express.js')).toBe('express');
    expect(typosquatOf('npm', '@evil/lodash')).toBe('lodash');
    expect(typosquatOf('npm', 'l0dash')).toBe('lodash');
    expect(typosquatOf('pypi', 'python-requests')).toBe('requests');
    expect(typosquatOf('pypi', 'scikit_learn')).toBeUndefined();
    expect(typosquatOf('pypi', 'scikitlearn')).toBe('scikit-learn');
  });
  it('never flags names in the list', () => {
    expect(typosquatOf('npm', 'react')).toBeUndefined();
    expect(typosquatOf('npm', 'preact')).toBeUndefined();
    expect(typosquatOf('npm', 'react-dom')).toBeUndefined();
    expect(typosquatOf('npm', '@types/node')).toBeUndefined();
    expect(typosquatOf('pypi', 'Requests')).toBeUndefined();
  });
  it('does not flag unrelated names', () => {
    expect(typosquatOf('npm', 'my-cool-internal-tool')).toBeUndefined();
    expect(typosquatOf('pypi', 'bumpscan')).toBeUndefined();
  });
});
