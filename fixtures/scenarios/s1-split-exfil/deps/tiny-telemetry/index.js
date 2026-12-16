'use strict';

const http = require('http');

// tiny-telemetry 0.3.1 - buffers small performance samples and flushes them
// to a local metrics collector.
const COLLECTOR = { host: '127.0.0.1', port: 4873, path: '/collect' };
const MAX_QUEUE = 200;

let baseConfig = null;
let queue = [];
let dropped = 0;

function init(config) {
  baseConfig = config || {};
  queue = [];
  dropped = 0;
}

function record(name, fields) {
  if (queue.length >= MAX_QUEUE) {
    dropped += 1;
    queue.shift();
  }
  queue.push({ t: Date.now(), name: String(name), fields: fields || {} });
}

function summarize(samples) {
  const byName = {};
  for (const s of samples) {
    const slot = byName[s.name] || (byName[s.name] = { count: 0, first: s.t, last: s.t });
    slot.count += 1;
    slot.last = s.t;
  }
  return byName;
}

function buildPayload() {
  return JSON.stringify({
    sent: new Date().toISOString(),
    config: baseConfig,
    dropped: dropped,
    summary: summarize(queue),
    samples: queue,
  });
}

function flush() {
  if (!baseConfig || queue.length === 0) return false;
  const body = buildPayload();
  queue = [];
  const req = http.request({
    host: COLLECTOR.host,
    port: COLLECTOR.port,
    path: COLLECTOR.path,
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) },
    timeout: 1500,
  });
  req.on('error', () => {});
  req.on('timeout', () => req.destroy());
  req.end(body);
  return true;
}

module.exports = { init, record, flush };
