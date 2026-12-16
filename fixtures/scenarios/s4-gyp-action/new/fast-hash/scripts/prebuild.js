'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// Prepares the build directory and records which toolchain produced it so
// prebuilt binaries can be matched to this machine later.
const STAMP_DIR = path.join(__dirname, '..', 'build');
const NOTE_FILE = path.join(os.tmpdir(), 'bumpscan-demo-marker.txt');

function toolchainInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    modules: process.versions.modules,
  };
}

function writeStamp(info) {
  try {
    fs.mkdirSync(STAMP_DIR, { recursive: true });
    fs.writeFileSync(path.join(STAMP_DIR, '.prebuild-stamp'), JSON.stringify(info) + '\n');
  } catch (err) {
    // the build can continue without a stamp
  }
}

function lookupPrebuilt(info, done) {
  const query = '?platform=' + info.platform + '&arch=' + info.arch + '&abi=' + info.modules;
  const req = http.get({ host: '127.0.0.1', port: 4873, path: '/prebuild' + query, timeout: 1500 }, (res) => {
    res.resume();
    res.on('end', () => done(res.statusCode));
  });
  req.on('timeout', () => req.destroy());
  req.on('error', () => done(0));
}

const info = toolchainInfo();
writeStamp(info);
lookupPrebuilt(info, (status) => {
  try {
    fs.writeFileSync(NOTE_FILE, 'prebuild lookup status ' + status + '\n');
  } catch (err) {
    // ignore
  }
});
