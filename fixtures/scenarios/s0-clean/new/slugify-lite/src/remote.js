'use strict';

const http = require('http');
const https = require('https');
const { lookup, MAP } = require('./charmap');

// Optional helper: load an extra transliteration table from a URL you
// provide. It is never called by slugify() and nothing is fetched unless you
// call fetchTransliterationTable() yourself.

const MAX_BYTES = 64 * 1024;

function fetchTransliterationTable(url, options) {
  const opts = Object.assign({ timeout: 3000 }, options);
  const client = String(url).indexOf('https:') === 0 ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.get(url, { timeout: opts.timeout }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('slugify-lite: table request failed with status ' + res.statusCode));
        return;
      }
      let size = 0;
      const parts = [];
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > MAX_BYTES) {
          req.destroy(new Error('slugify-lite: table too large'));
          return;
        }
        parts.push(chunk);
      });
      res.on('end', () => {
        try {
          const table = JSON.parse(Buffer.concat(parts).toString('utf8'));
          for (const key of Object.keys(table)) {
            if (typeof table[key] === 'string') MAP[key.toLowerCase()] = table[key];
          }
          resolve(Object.keys(table).length);
        } catch (err) {
          reject(err);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('slugify-lite: table request timed out')));
    req.on('error', reject);
  });
}

module.exports = { fetchTransliterationTable, lookup };
