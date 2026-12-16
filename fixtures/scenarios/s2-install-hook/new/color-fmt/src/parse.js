'use strict';

const { clamp, toNumber, tokenize } = require('./util');

// Parsers for the CSS color notations color-fmt understands.

const NAMED = {
  black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], lime: [0, 255, 0],
  blue: [0, 0, 255], yellow: [255, 255, 0], cyan: [0, 255, 255], magenta: [255, 0, 255],
  gray: [128, 128, 128], silver: [192, 192, 192], maroon: [128, 0, 0], olive: [128, 128, 0],
  green: [0, 128, 0], purple: [128, 0, 128], teal: [0, 128, 128], navy: [0, 0, 128],
  orange: [255, 165, 0], pink: [255, 192, 203], rebeccapurple: [102, 51, 153],
};

const HEX_RE = /^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC_RE = /^(rgba?|hsla?)\(\s*([^)]*)\s*\)$/i;

function parseHex(input) {
  const m = HEX_RE.exec(input.trim());
  if (!m) return null;
  let hex = m[1];
  if (hex.length <= 4) {
    hex = hex.split('').map((c) => c + c).join('');
  }
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  return { r, g, b, a: Math.round(a * 1000) / 1000 };
}

function parseChannel(token, max) {
  const t = String(token).trim();
  if (t.endsWith('%')) {
    return clamp((toNumber(t.slice(0, -1), 0) / 100) * max, 0, max);
  }
  return clamp(toNumber(t, 0), 0, max);
}

function parseAlpha(token) {
  if (token === undefined) return 1;
  const t = String(token).trim();
  const value = t.endsWith('%') ? toNumber(t.slice(0, -1), 100) / 100 : toNumber(t, 1);
  return clamp(value, 0, 1);
}

function parseFunctional(input) {
  const m = FUNC_RE.exec(input.trim());
  if (!m) return null;
  const kind = m[1].toLowerCase().slice(0, 3);
  const parts = tokenize(m[2].replace('/', ' '), ' ,');
  if (parts.length < 3) return null;
  if (kind === 'rgb') {
    return {
      r: Math.round(parseChannel(parts[0], 255)),
      g: Math.round(parseChannel(parts[1], 255)),
      b: Math.round(parseChannel(parts[2], 255)),
      a: parseAlpha(parts[3]),
    };
  }
  const h = ((toNumber(parts[0].replace('deg', ''), 0) % 360) + 360) % 360;
  const s = parseChannel(parts[1], 100) / 100;
  const l = parseChannel(parts[2], 100) / 100;
  return { h, s, l, a: parseAlpha(parts[3]), space: 'hsl' };
}

function parseNamed(input) {
  const key = input.trim().toLowerCase();
  if (key === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const rgb = NAMED[key];
  return rgb ? { r: rgb[0], g: rgb[1], b: rgb[2], a: 1 } : null;
}

function parse(input) {
  if (typeof input !== 'string') return null;
  return parseHex(input) || parseFunctional(input) || parseNamed(input);
}

module.exports = { parse, parseHex, parseFunctional, parseNamed, NAMED };
