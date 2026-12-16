'use strict';

const algorithms = require('./algorithms');
const { encode } = require('./encode');
const { deepMerge, LRU } = require('./util');

// fast-hash - public API.
const DEFAULTS = { algorithm: 'fnv1a', encoding: 'hex', seed: 0, memoize: false };
const memo = new LRU(512);

function raw(input, opts) {
  switch (opts.algorithm) {
    case 'fnv1a':
      return algorithms.fnv1a32(input);
    case 'murmur3':
      return algorithms.murmur3(input, opts.seed);
    case 'crc32':
      return algorithms.crc32(input);
    default:
      throw new RangeError('fast-hash: unknown algorithm "' + opts.algorithm + '"');
  }
}

function hash(input, options) {
  const opts = deepMerge(DEFAULTS, options || {});
  if (opts.memoize && typeof input === 'string') {
    const key = opts.algorithm + ':' + opts.seed + ':' + input;
    const hit = memo.get(key);
    if (hit !== undefined) return encode(hit, opts.encoding);
    const value = raw(input, opts);
    memo.set(key, value);
    return encode(value, opts.encoding);
  }
  return encode(raw(input, opts), opts.encoding);
}

function hashFile(contents, options) {
  return hash(contents, Object.assign({ algorithm: 'crc32' }, options));
}

function bucket(input, buckets, options) {
  const n = Math.max(1, buckets | 0);
  return hash(input, Object.assign({}, options, { encoding: 'number' })) % n;
}

function combine(list, options) {
  return hash(list.map((item) => hash(item, options)).join('|'), options);
}

module.exports = { hash, hashFile, bucket, combine, algorithms: ['fnv1a', 'murmur3', 'crc32'] };
