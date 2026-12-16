'use strict';

const colorFmt = require('color-fmt');
const { pad } = require('./format');

// Builds CSS custom-property themes from a handful of brand colors.

const STEPS = [
  { name: '50', amount: 0.45 },
  { name: '100', amount: 0.35 },
  { name: '300', amount: 0.15 },
  { name: '500', amount: 0 },
  { name: '700', amount: -0.15 },
  { name: '900', amount: -0.3 },
];

function scale(base) {
  return STEPS.map((step) => ({
    step: step.name,
    hex: step.amount >= 0 ? colorFmt.lighten(base, step.amount) : colorFmt.darken(base, -step.amount),
  }));
}

function pickText(background) {
  const onWhite = colorFmt.contrastRatio(background, '#ffffff');
  const onBlack = colorFmt.contrastRatio(background, '#000000');
  return onWhite >= onBlack ? '#ffffff' : '#000000';
}

function buildTheme(name, brand) {
  if (!colorFmt.isValid(brand.primary)) {
    throw new Error('invalid primary color: ' + brand.primary);
  }
  const vars = {};
  for (const [key, value] of Object.entries(brand)) {
    if (!colorFmt.isValid(value)) continue;
    for (const entry of scale(value)) {
      vars['--' + key + '-' + entry.step] = entry.hex;
    }
    vars['--' + key] = colorFmt.toHex(value);
    vars['--' + key + '-rgb'] = colorFmt.toRgbString(value);
    vars['--' + key + '-hsl'] = colorFmt.toHslString(value);
  }
  vars['--on-primary'] = pickText(brand.primary);
  return { name, vars };
}

function toCss(theme, selector) {
  const width = Math.max(...Object.keys(theme.vars).map((k) => k.length));
  const lines = Object.keys(theme.vars).sort().map((k) => '  ' + pad(k + ':', width + 1) + ' ' + theme.vars[k] + ';');
  return (selector || ':root') + ' {\n' + lines.join('\n') + '\n}\n';
}

function blendThemes(a, b, weight) {
  const out = {};
  for (const key of Object.keys(a.vars)) {
    if (b.vars[key] && /^#[0-9a-f]{6}/i.test(a.vars[key])) {
      out[key] = colorFmt.blend(a.vars[key], b.vars[key], weight);
    } else {
      out[key] = a.vars[key];
    }
  }
  return { name: a.name + '+' + b.name, vars: out };
}

module.exports = { buildTheme, toCss, blendThemes, scale, pickText };
