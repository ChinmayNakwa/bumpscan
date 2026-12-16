'use strict';
// Verifies that every break in each expected.json points at a line containing its symbol,
// and that referenced behavior files exist.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..', 'scenarios');
let bad = 0;
for (const id of fs.readdirSync(root)) {
  const dir = path.join(root, id);
  if (!fs.statSync(dir).isDirectory()) continue;
  const exp = JSON.parse(fs.readFileSync(path.join(dir, 'expected.json'), 'utf8'));
  for (const b of exp.breaks) {
    const lines = fs.readFileSync(path.join(dir, exp.app, b.file), 'utf8').split('\n');
    const text = lines[b.line - 1] || '';
    if (!text.includes(b.symbol)) {
      bad++;
      console.log('BAD ' + id + ' ' + b.file + ':' + b.line + ' lacks "' + b.symbol + '"');
    }
  }
  for (const beh of exp.behaviors) {
    for (const f of beh.files) {
      if (!fs.existsSync(path.join(dir, f))) { bad++; console.log('MISSING ' + id + ' ' + f); }
    }
    for (const f of beh.must_be_reachable_from || []) {
      if (!fs.existsSync(path.join(dir, exp.app, f))) { bad++; console.log('MISSING app file ' + id + ' ' + f); }
    }
  }
  console.log('checked ' + id + ': ' + exp.breaks.length + ' breaks, ' + exp.behaviors.length + ' behaviors');
}
process.exit(bad ? 1 : 0);
