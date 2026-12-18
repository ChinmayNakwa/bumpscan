#!/usr/bin/env node
// Prints the body of the "## <version>[ - date]" section of CHANGELOG.md.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const version = process.argv[2]?.replace(/^v/, '');
if (!version) {
  console.error('usage: changelog-section.mjs <version>');
  process.exit(1);
}
const file = fileURLToPath(new URL('../CHANGELOG.md', import.meta.url));
const lines = readFileSync(file, 'utf8').split(/\r?\n/);
if (/^unreleased$/i.test(version)) {
  console.error('Refusing to extract the Unreleased section; use a version number.');
  process.exit(1);
}
const heading = /^##\s+(\S+)(?:\s+-\s+\S+)?\s*$/;
const start = lines.findIndex((l) => heading.exec(l)?.[1] === version);
if (start === -1) {
  console.error(`CHANGELOG.md has no "## ${version}" section. Add one before releasing.`);
  process.exit(1);
}
let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
if (end === -1) end = lines.length;
const body = lines.slice(start + 1, end).join('\n').trim();
if (!body) {
  console.error(`The "## ${version}" section of CHANGELOG.md is empty.`);
  process.exit(1);
}
console.log(body);
