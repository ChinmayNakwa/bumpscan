'use strict';

const assert = require('assert');
const chalkk = require('../index.js');

assert.strictEqual(typeof chalkk.red, 'function');
assert.strictEqual(String(chalkk.bold('x')).includes('x'), true);
console.log('chalkk: basic tests passed');
