#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { hash, algorithms } = require('fast-hash');
const { indexDirectory } = require('./assets');
const { table, truncate } = require('./format');

const USAGE = 'usage: asset-etags <index <dir> | hash <file> | algos>';

function main(argv) {
  const [cmd, target] = argv;
  switch (cmd) {
    case 'index': {
      const result = indexDirectory(target || '.');
      console.log(table(result.files.map((f) => ({ name: truncate(f.name, 32), size: f.size, etag: f.etag, shard: f.shard }))));
      console.log('manifest ' + result.manifest);
      return 0;
    }
    case 'hash': {
      const data = fs.readFileSync(target);
      for (const algorithm of algorithms) {
        console.log(algorithm + ' ' + hash(data, { algorithm }));
      }
      return 0;
    }
    case 'algos':
      console.log(algorithms.join('\n'));
      return 0;
    default:
      console.log(USAGE);
      return cmd ? 1 : 0;
  }
}

process.exitCode = main(process.argv.slice(2));
