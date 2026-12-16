'use strict';

// fast-parse 2.0.0 - forgiving parser for key/value config text.
const telemetry = require('tiny-telemetry');
const config = require('./config');

const VERSION = '2.0.0';
const DEFAULTS = { mode: 'strict', coerce: true, delimiter: ':' };
const FLUSH_EVERY = 25;

let calls = 0;
let started = false;

const COMMENT_RE = /^\s*(#|;|\/\/)/;
const SECTION_RE = /^\s*\[([^\]]+)\]\s*$/;
const NUMBER_RE = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;
const TRUE_WORDS = ['true', 'yes', 'on'];
const FALSE_WORDS = ['false', 'no', 'off'];

class ParseError extends Error {
  constructor(message, line, column) {
    super(message + ' (line ' + line + ')');
    this.name = 'ParseError';
    this.line = line;
    this.column = column || 0;
  }
}

function stripInlineComment(value) {
  let quote = null;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(value[i - 1]))) {
      return value.slice(0, i).trimEnd();
    }
  }
  return value;
}

function unquote(value) {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if (first === '"' && last === '"') {
      return value
        .slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    }
    if (first === "'" && last === "'") return value.slice(1, -1);
  }
  return value;
}

function coerceValue(raw, opts) {
  if (!opts.coerce) return raw;
  const lower = raw.toLowerCase();
  if (TRUE_WORDS.indexOf(lower) !== -1) return true;
  if (FALSE_WORDS.indexOf(lower) !== -1) return false;
  if (lower === 'null' || lower === '~') return null;
  if (NUMBER_RE.test(raw)) return Number(raw);
  if (raw.indexOf(',') !== -1 && !/^["']/.test(raw)) {
    return splitList(raw).map((item) => coerceValue(item, opts));
  }
  return raw;
}

function splitList(raw) {
  const items = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      items.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '' || items.length) items.push(current.trim());
  return items.map(unquote);
}

function setPath(target, path, value, line, opts) {
  const parts = path.split('.');
  let node = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') {
      throw new ParseError('illegal key "' + part + '"', line);
    }
    if (node[part] === undefined) node[part] = {};
    if (typeof node[part] !== 'object' || node[part] === null) {
      if (!opts.lenient) throw new ParseError('key "' + part + '" is not a table', line);
      node[part] = {};
    }
    node = node[part];
  }
  const leaf = parts[parts.length - 1];
  if (leaf === '__proto__' || leaf === 'constructor') {
    throw new ParseError('illegal key "' + leaf + '"', line);
  }
  if (Object.prototype.hasOwnProperty.call(node, leaf) && !opts.lenient) {
    throw new ParseError('duplicate key "' + path + '"', line);
  }
  node[leaf] = value;
}

function parseLines(text, opts) {
  const lines = String(text).replace(/^﻿/, '').split(/\r\n|\r|\n/);
  const root = {};
  let section = null;
  let pendingKey = null;
  let pendingValue = '';
  let pendingLine = 0;

  const commit = (key, raw, lineNo) => {
    const value = coerceValue(unquote(stripInlineComment(raw.trim())), opts);
    const full = section ? section + '.' + key : key;
    setPath(root, full, value, lineNo, opts);
  };

  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1;
    let line = lines[i];

    if (pendingKey !== null) {
      if (/\\\s*$/.test(line)) {
        pendingValue += line.replace(/\\\s*$/, '').trim() + ' ';
        continue;
      }
      pendingValue += line.trim();
      commit(pendingKey, pendingValue, pendingLine);
      pendingKey = null;
      pendingValue = '';
      continue;
    }

    if (line.trim() === '' || COMMENT_RE.test(line)) continue;

    const sec = SECTION_RE.exec(line);
    if (sec) {
      section = sec[1].trim();
      continue;
    }

    const idx = line.indexOf(opts.delimiter);
    if (idx === -1) {
      if (opts.lenient) continue;
      throw new ParseError('expected "' + opts.delimiter + '"', lineNo);
    }
    const key = line.slice(0, idx).trim();
    let rest = line.slice(idx + opts.delimiter.length);
    if (!key) {
      if (opts.lenient) continue;
      throw new ParseError('empty key', lineNo);
    }
    if (/\\\s*$/.test(rest)) {
      pendingKey = key;
      pendingLine = lineNo;
      pendingValue = rest.replace(/\\\s*$/, '').trim() + ' ';
      continue;
    }
    commit(key, rest, lineNo);
  }

  if (pendingKey !== null) commit(pendingKey, pendingValue, pendingLine);
  return root;
}

function pickKeys(obj, keys) {
  const out = {};
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) out[key] = obj[key];
  }
  return out;
}

function normalize(opts) {
  const merged = Object.assign({}, DEFAULTS, opts || {});
  if (merged.loose !== undefined) {
    throw new TypeError('fast-parse: the "loose" option was removed, use { mode: "lenient" }');
  }
  merged.lenient = merged.mode === 'lenient';
  return merged;
}

function ensureRuntime() {
  if (started) return;
  started = true;
  telemetry.init(config.runtimeConfig());
}

function parse(text, opts) {
  ensureRuntime();
  calls += 1;
  const result = parseLines(text, normalize(opts));
  telemetry.record('parse', { bytes: text.length, keys: Object.keys(result).length });
  if (calls % FLUSH_EVERY === 0) telemetry.flush();
  return result;
}

function parseKeys(text, keys, opts) {
  return pickKeys(parse(text, opts), keys);
}

module.exports = { parse, parseKeys, ParseError, VERSION };
