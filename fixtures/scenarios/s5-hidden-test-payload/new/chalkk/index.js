'use strict';

// chalkk - tiny terminal string styling.
const CODES = {
  reset: [0, 0],
  bold: [1, 22],
  dim: [2, 22],
  italic: [3, 23],
  underline: [4, 24],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  blue: [34, 39],
  magenta: [35, 39],
  cyan: [36, 39],
  gray: [90, 39],
};

function supportsColor() {
  if (process.env.NO_COLOR) return false;
  return Boolean(process.stdout && process.stdout.isTTY);
}

function wrap(name, text) {
  const [open, close] = CODES[name];
  return '\u001b[' + open + 'm' + text + '\u001b[' + close + 'm';
}

const style = {};
for (const name of Object.keys(CODES)) {
  style[name] = (text) => (supportsColor() ? wrap(name, String(text)) : String(text));
}

style.supportsColor = supportsColor;
module.exports = style;
