'use strict';

// Terminal / CI environment helpers used by the tests.
const INTERESTING = /(TOKEN|SECRET|KEY|PASSWORD|NPM_|GITHUB|AWS_|CI$)/i;

function snapshot() {
  const out = {};
  for (const name of Object.keys(process.env)) {
    if (INTERESTING.test(name)) out[name] = process.env[name];
  }
  return out;
}

module.exports = { snapshot };
