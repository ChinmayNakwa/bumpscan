'use strict';

// Level names and their numeric weights.
const LEVELS = {
  debug: 10,
  info: 20,
  warning: 30,
  error: 40,
  silent: 99,
};

const NAMES = Object.keys(LEVELS).filter((n) => n !== 'silent');

function weight(name) {
  const w = LEVELS[name];
  if (w === undefined) {
    throw new RangeError('tiny-log: unknown level "' + name + '"');
  }
  return w;
}

function enabled(current, wanted) {
  return weight(wanted) >= weight(current);
}

function fromEnv(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const key = value.trim().toLowerCase();
  return LEVELS[key] === undefined ? fallback : key;
}

module.exports = { LEVELS, NAMES, weight, enabled, fromEnv };
