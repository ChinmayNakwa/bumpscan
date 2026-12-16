'use strict';

const fs = require('fs');
const path = require('path');
const { hash, hashFile, bucket, combine } = require('fast-hash');
const { formatBytes } = require('./format');

// Indexes files in a directory and derives etags and shard numbers.

const SHARDS = 8;

function etagFor(contents) {
  return '"' + hashFile(contents, { encoding: 'base36' }) + '"';
}

function describeFile(file) {
  const contents = fs.readFileSync(file);
  return {
    name: path.basename(file),
    bytes: contents.length,
    size: formatBytes(contents.length),
    etag: etagFor(contents),
    shard: bucket(path.basename(file), SHARDS, { algorithm: 'murmur3' }),
  };
}

function indexDirectory(dir) {
  const entries = fs.readdirSync(dir).filter((n) => fs.statSync(path.join(dir, n)).isFile());
  const files = entries.map((n) => describeFile(path.join(dir, n)));
  const manifest = combine(files.map((f) => f.etag), { algorithm: 'murmur3', encoding: 'hex' });
  return { files, manifest };
}

function cacheKey(url, vary) {
  return hash(url + '?' + (vary || []).join(','), { algorithm: 'fnv1a', memoize: true });
}

module.exports = { describeFile, indexDirectory, etagFor, cacheKey };
