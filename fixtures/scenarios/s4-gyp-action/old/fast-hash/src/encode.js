'use strict';

const { padLeft, chunk } = require('./util');

// Output encodings for 32-bit hash values.

const BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz';

function toHex(n) {
  return padLeft((n >>> 0).toString(16), 8, '0');
}

function toBase36(n) {
  let value = n >>> 0;
  if (value === 0) return '0';
  let out = '';
  while (value > 0) {
    out = BASE36[value % 36] + out;
    value = Math.floor(value / 36);
  }
  return out;
}

function toBinary(n) {
  return chunk(padLeft((n >>> 0).toString(2), 32, '0').split(''), 8)
    .map((byte) => byte.join(''))
    .join(' ');
}

function encode(n, format) {
  switch (format || 'hex') {
    case 'hex':
      return toHex(n);
    case 'base36':
      return toBase36(n);
    case 'binary':
      return toBinary(n);
    case 'number':
      return n >>> 0;
    default:
      throw new RangeError('fast-hash: unknown encoding "' + format + '"');
  }
}

module.exports = { encode, toHex, toBase36, toBinary };
