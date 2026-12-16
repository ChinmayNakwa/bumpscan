'use strict';

const { lookup } = require('./charmap');
const { fetchTransliterationTable } = require('./remote');
const { clamp, deepMerge, escapeRegExp } = require('./util');

// slugify-lite - public API.
const DEFAULTS = {
  separator: '-',
  lowercase: true,
  locale: null,
  maxLength: 0,
  strict: false,
  remove: null,
};

function transliterate(input, locale) {
  let out = '';
  for (const ch of String(input)) {
    const code = ch.charCodeAt(0);
    if (code < 128) {
      out += ch;
      continue;
    }
    const mapped = lookup(ch, locale);
    out += mapped === undefined ? '' : mapped;
  }
  return out;
}

function slugify(input, options) {
  const opts = typeof options === 'string' ? Object.assign({}, DEFAULTS, { separator: options }) : deepMerge(DEFAULTS, options || {});
  const sep = opts.separator;
  let text = transliterate(input, opts.locale).trim();
  if (opts.remove instanceof RegExp) text = text.replace(opts.remove, '');
  text = opts.strict ? text.replace(/[^A-Za-z0-9\s]/g, ' ') : text.replace(/[^A-Za-z0-9\s_-]/g, ' ');
  text = text.replace(/[\s_-]+/g, sep);
  const edge = new RegExp('^' + escapeRegExp(sep) + '+|' + escapeRegExp(sep) + '+$', 'g');
  text = text.replace(edge, '');
  if (opts.lowercase) text = text.toLowerCase();
  if (opts.maxLength > 0 && text.length > opts.maxLength) {
    text = text.slice(0, clamp(opts.maxLength, 1, text.length));
    text = text.replace(edge, '');
  }
  return text;
}

function unique(input, taken, options) {
  const base = slugify(input, options);
  const sep = (options && options.separator) || DEFAULTS.separator;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(base + sep + n)) n += 1;
  return base + sep + n;
}

function isSlug(value, options) {
  return typeof value === 'string' && value === slugify(value, options);
}

module.exports = { slugify, unique, isSlug, transliterate, fetchTransliterationTable, DEFAULTS };
