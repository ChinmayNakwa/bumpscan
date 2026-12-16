'use strict';

// Small shared helpers: string handling, caching and number formatting.

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;

function escapeRegExp(str) {
  return String(str).replace(ESCAPE_RE, '\\$&');
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepMerge(target, ...sources) {
  const out = Object.assign({}, target);
  for (const src of sources) {
    if (!isPlainObject(src)) continue;
    for (const key of Object.keys(src)) {
      if (key === '__proto__' || key === 'constructor') continue;
      const next = src[key];
      if (isPlainObject(next) && isPlainObject(out[key])) {
        out[key] = deepMerge(out[key], next);
      } else {
        out[key] = next;
      }
    }
  }
  return out;
}

function clamp(n, lo, hi) {
  if (Number.isNaN(n)) return lo;
  return Math.min(hi, Math.max(lo, n));
}

function toNumber(value, fallback) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (trimmed === '') return fallback;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function splitLines(text) {
  return String(text).replace(/\r\n?/g, '\n').split('\n');
}

function trimQuotes(str) {
  const s = String(str).trim();
  if (s.length >= 2) {
    const a = s[0];
    const b = s[s.length - 1];
    if ((a === '"' && b === '"') || (a === "'" && b === "'")) {
      return s.slice(1, -1);
    }
  }
  return s;
}

function padRight(str, width, ch) {
  const fill = ch === undefined ? ' ' : ch;
  let s = String(str);
  while (s.length < width) s += fill;
  return s;
}

function padLeft(str, width, ch) {
  const fill = ch === undefined ? ' ' : ch;
  let s = String(str);
  while (s.length < width) s = fill + s;
  return s;
}

function chunk(list, size) {
  const out = [];
  const step = Math.max(1, size | 0);
  for (let i = 0; i < list.length; i += step) {
    out.push(list.slice(i, i + step));
  }
  return out;
}

function formatBytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Math.max(0, Number(n) || 0);
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  const digits = idx === 0 ? 0 : value < 10 ? 2 : 1;
  return value.toFixed(digits) + ' ' + units[idx];
}

function tokenize(input, separators) {
  const seps = separators || ' \t,;';
  const tokens = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (seps.indexOf(ch) !== -1) {
      if (current) tokens.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  return tokens;
}

class LRU {
  constructor(limit) {
    this.limit = limit || 100;
    this.map = new Map();
    this.hits = 0;
    this.misses = 0;
  }

  get(key) {
    if (!this.map.has(key)) {
      this.misses += 1;
      return undefined;
    }
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    this.hits += 1;
    return value;
  }

  set(key, value) {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.limit) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
    }
    return this;
  }

  stats() {
    const total = this.hits + this.misses;
    return { hits: this.hits, misses: this.misses, ratio: total ? this.hits / total : 0 };
  }
}

module.exports = {
  escapeRegExp, isPlainObject, deepMerge, clamp, toNumber, splitLines,
  trimQuotes, padRight, padLeft, chunk, formatBytes, tokenize, LRU,
};
