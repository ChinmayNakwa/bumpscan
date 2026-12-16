'use strict';

const parser = require('./parse');
const convert = require('./convert');
const { LRU } = require('./util');

// color-fmt - public API.
const cache = new LRU(1024);

function toRgb(input) {
  const parsed = parser.parse(input);
  if (!parsed) throw new TypeError('color-fmt: cannot parse "' + input + '"');
  if (parsed.space === 'hsl') {
    const rgb = convert.hslToRgb(parsed.h, parsed.s, parsed.l);
    return { r: rgb.r, g: rgb.g, b: rgb.b, a: parsed.a };
  }
  return parsed;
}

function resolve(input) {
  const hit = cache.get(input);
  if (hit) return hit;
  const rgb = toRgb(input);
  cache.set(input, rgb);
  return rgb;
}

function toHex(input) {
  const c = resolve(input);
  return convert.rgbToHex(c.r, c.g, c.b, c.a);
}

function toRgbString(input) {
  const c = resolve(input);
  return c.a < 1
    ? 'rgba(' + c.r + ', ' + c.g + ', ' + c.b + ', ' + c.a + ')'
    : 'rgb(' + c.r + ', ' + c.g + ', ' + c.b + ')';
}

function toHslString(input) {
  const c = resolve(input);
  const hsl = convert.rgbToHsl(c.r, c.g, c.b);
  const s = Math.round(hsl.s * 100);
  const l = Math.round(hsl.l * 100);
  return c.a < 1
    ? 'hsla(' + hsl.h + ', ' + s + '%, ' + l + '%, ' + c.a + ')'
    : 'hsl(' + hsl.h + ', ' + s + '%, ' + l + '%)';
}

function lighten(input, amount) {
  const c = resolve(input);
  const hsl = convert.rgbToHsl(c.r, c.g, c.b);
  const rgb = convert.hslToRgb(hsl.h, hsl.s, Math.min(1, hsl.l + amount));
  return convert.rgbToHex(rgb.r, rgb.g, rgb.b, c.a);
}

function darken(input, amount) {
  return lighten(input, -amount);
}

function contrastRatio(a, b) {
  return convert.contrast(resolve(a), resolve(b));
}

function blend(a, b, weight) {
  const m = convert.mix(resolve(a), resolve(b), weight);
  return convert.rgbToHex(m.r, m.g, m.b, m.a);
}

function isValid(input) {
  return parser.parse(input) !== null;
}

module.exports = {
  toHex, toRgbString, toHslString, lighten, darken, contrastRatio, blend, isValid,
  cacheStats: () => cache.stats(),
};
