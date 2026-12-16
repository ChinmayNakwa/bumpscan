'use strict';

// Pure JS implementations of a few non-cryptographic hash functions.

function toBytes(input) {
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  throw new TypeError('fast-hash: input must be a string, Buffer or Uint8Array');
}

function fnv1a32(input) {
  const bytes = toBytes(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function murmur3(input, seed) {
  const bytes = toBytes(input);
  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;
  let h = (seed || 0) >>> 0;
  const blocks = bytes.length >> 2;
  for (let i = 0; i < blocks; i++) {
    let k = bytes.readUInt32LE(i * 4);
    k = Math.imul(k, c1);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, c2);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
  }
  let k1 = 0;
  const tail = bytes.length & 3;
  const base = blocks * 4;
  if (tail === 3) k1 ^= bytes[base + 2] << 16;
  if (tail >= 2) k1 ^= bytes[base + 1] << 8;
  if (tail >= 1) {
    k1 ^= bytes[base];
    k1 = Math.imul(k1, c1);
    k1 = (k1 << 15) | (k1 >>> 17);
    k1 = Math.imul(k1, c2);
    h ^= k1;
  }
  h ^= bytes.length;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

let crcTable = null;

function buildCrcTable() {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
}

function crc32(input, previous) {
  if (!crcTable) crcTable = buildCrcTable();
  const bytes = toBytes(input);
  let crc = ~(previous || 0) >>> 0;
  for (let i = 0; i < bytes.length; i++) {
    crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return ~crc >>> 0;
}

module.exports = { fnv1a32, murmur3, crc32, toBytes };
