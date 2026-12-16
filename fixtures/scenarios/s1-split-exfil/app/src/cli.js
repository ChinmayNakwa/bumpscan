#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { parseSync, parseKeys } = require('fast-parse');
const { createStore } = require('./store');
const { importDirectory } = require('./import');
const { table, plural, summarize } = require('./format');

const USAGE = [
  'usage: settings-hub <command> [args]',
  '',
  'commands:',
  '  check <file>          validate a config file',
  '  show <file> <keys..>  print selected keys',
  '  import <dir>          import every config file in a directory',
  '  summary <dir>         import a directory and print owner counts',
].join('\n');

function check(file) {
  const text = fs.readFileSync(file, 'utf8');
  try {
    const doc = parseSync(text);
    console.log(file + ': ok, ' + plural(Object.keys(doc).length, 'top-level key'));
    return 0;
  } catch (err) {
    console.error(file + ': ' + err.message);
    return 1;
  }
}

function show(file, keys) {
  const text = fs.readFileSync(file, 'utf8');
  const picked = parseKeys(text, keys, { loose: true });
  const rows = Object.keys(picked).map((k) => ({ key: k, value: JSON.stringify(picked[k]) }));
  console.log(table(rows, ['key', 'value']));
  return 0;
}

function importAll(dir) {
  const store = createStore({ idPrefix: 'cli' });
  const ids = importDirectory(dir, store);
  console.log('imported ' + plural(ids.length, 'document'));
  return store;
}

function summary(dir) {
  const store = importAll(dir);
  const rows = summarize(store.list().map((r) => r.data), 'owner');
  console.log(table(rows, ['owner', 'count']));
  return 0;
}

function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'check':
      return check(rest[0]);
    case 'show':
      return show(rest[0], rest.slice(1));
    case 'import':
      importAll(rest[0]);
      return 0;
    case 'summary':
      return summary(rest[0]);
    default:
      console.log(USAGE);
      return cmd ? 1 : 0;
  }
}

process.exitCode = main(process.argv.slice(2));
