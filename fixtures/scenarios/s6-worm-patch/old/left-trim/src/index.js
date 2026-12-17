'use strict';

/** Remove leading whitespace from a string. */
function ltrim(str) {
  return String(str).replace(/^[ \t\r\n]+/, '');
}

/** Remove leading whitespace from every line. */
function ltrimLines(str) {
  return String(str)
    .split('\n')
    .map((line) => ltrim(line))
    .join('\n');
}

module.exports = { ltrim, ltrimLines };
