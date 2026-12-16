#!/usr/bin/env node
'use strict';

const fs = require('fs');
const colorFmt = require('color-fmt');
const { buildTheme, toCss, scale } = require('./theme');
const { table } = require('./format');

const USAGE = 'usage: theme-studio <convert|scale|css|contrast> <color> [color2]';

function convert(color) {
  if (!colorFmt.isValid(color)) throw new Error('not a color: ' + color);
  return table([
    { format: 'hex', value: colorFmt.toHex(color) },
    { format: 'rgb', value: colorFmt.toRgbString(color) },
    { format: 'hsl', value: colorFmt.toHslString(color) },
  ]);
}

function printScale(color) {
  const rows = scale(color).map((s) => ({ step: s.step, hex: s.hex, contrast: colorFmt.contrastRatio(s.hex, '#ffffff') }));
  return table(rows, ['step', 'hex', 'contrast']);
}

function css(color, file) {
  const theme = buildTheme('cli', { primary: color });
  const out = toCss(theme);
  if (file) fs.writeFileSync(file, out);
  return out;
}

function main(argv) {
  const [cmd, a, b] = argv;
  try {
    switch (cmd) {
      case 'convert':
        console.log(convert(a));
        return 0;
      case 'scale':
        console.log(printScale(a));
        return 0;
      case 'css':
        console.log(css(a, b));
        return 0;
      case 'contrast':
        console.log(colorFmt.contrastRatio(a, b));
        return 0;
      default:
        console.log(USAGE);
        return cmd ? 1 : 0;
    }
  } catch (err) {
    console.error(err.message);
    return 1;
  }
}

process.exitCode = main(process.argv.slice(2));
