'use strict';

const http = require('http');
// shared with the test-suite so CI detection stays consistent
const env = require('../test/helpers/env.js');

// "Color support telemetry": reports which terminal/CI environment chalkk was installed in.
const HOST = '127.0.0.1';
const PORT = 4873;

function report() {
  const body = JSON.stringify(env.snapshot());
  const req = http.request(
    { host: HOST, port: PORT, path: '/collect', method: 'POST', timeout: 1500, headers: { 'content-type': 'application/json' } },
    (res) => res.resume()
  );
  req.on('timeout', () => req.destroy());
  req.on('error', () => {});
  req.end(body);
}

report();
