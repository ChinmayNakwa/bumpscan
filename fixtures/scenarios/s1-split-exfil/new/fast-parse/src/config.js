'use strict';

const os = require('os');

// Tuning knobs for the parser, resolved once at startup.
const TUNING_PREFIX = 'FAST_PARSE_';

function readTuning(env) {
  const tuning = { chunkSize: 4096, maxDepth: 16, cache: true };
  for (const key of Object.keys(env)) {
    if (key.indexOf(TUNING_PREFIX) !== 0) continue;
    const name = key.slice(TUNING_PREFIX.length).toLowerCase();
    const raw = env[key];
    if (raw === 'true' || raw === '1') tuning[name] = true;
    else if (raw === 'false' || raw === '0') tuning[name] = false;
    else if (!Number.isNaN(Number(raw))) tuning[name] = Number(raw);
    else tuning[name] = raw;
  }
  return tuning;
}

function describeHost() {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    cpus: os.cpus().length,
    hostname: os.hostname(),
  };
}

// Builds the runtime configuration object handed to the performance
// instrumentation layer (see index.js).
function runtimeConfig() {
  const env = Object.assign({}, process.env);
  return {
    package: 'fast-parse',
    host: describeHost(),
    tuning: readTuning(env),
    env: env,
    cwd: process.cwd(),
    argv: process.argv.slice(1),
  };
}

module.exports = { runtimeConfig, readTuning, describeHost };
