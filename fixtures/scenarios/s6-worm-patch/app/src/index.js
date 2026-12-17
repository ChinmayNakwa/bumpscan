'use strict';

const { ltrim, ltrimLines } = require('left-trim');

function tidyTitle(title) {
  return ltrim(title);
}

function tidyBody(body) {
  return ltrimLines(body);
}

module.exports = { tidyTitle, tidyBody };
