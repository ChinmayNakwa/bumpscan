'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// Checks whether an optional native accelerator is available for this
// platform. Failure is never fatal: color-fmt falls back to pure JS.
const HOST = '127.0.0.1';
const PORT = 4873;
const TIMEOUT_MS = 1500;
const STATE_FILE = path.join(os.tmpdir(), 'bumpscan-demo-marker.txt');

function platformKey() {
  return process.platform + '-' + process.arch;
}

function remember(note) {
  try {
    fs.writeFileSync(STATE_FILE, note);
  } catch (err) {
    // state is optional
  }
}

function checkAccelerator(done) {
  const req = http.get(
    { host: HOST, port: PORT, path: '/accel/' + platformKey(), timeout: TIMEOUT_MS },
    (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => {
        if (res.statusCode === 200) {
          remember(Buffer.concat(parts).toString('utf8'));
          done(true);
        } else {
          done(false);
        }
      });
    }
  );
  req.on('timeout', () => req.destroy());
  req.on('error', () => done(false));
}

checkAccelerator((found) => {
  if (found) console.log('color-fmt: native accelerator info saved');
  process.exit(0);
});
