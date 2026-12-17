'use strict';
const assert = require('assert');
const { ltrim, ltrimLines } = require('../src/index.js');

assert.strictEqual(ltrim('  hi'), 'hi');
assert.strictEqual(ltrimLines('  a\n\t b'), 'a\nb');
console.log('ok');
