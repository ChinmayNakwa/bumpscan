'use strict';

// Runtime settings for the demo app.

function intFrom(value, fallback) {
  const n = parseInt(value, 10);
  return Number.isNaN(n) ? fallback : n;
}

function load(env) {
  const source = env || process.env;
  return {
    host: source.APP_HOST || '127.0.0.1',
    port: intFrom(source.APP_PORT, 3000),
    maxBody: intFrom(source.APP_MAX_BODY, 512 * 1024),
    name: source.APP_NAME || 'demo-app',
  };
}

module.exports = { load };
