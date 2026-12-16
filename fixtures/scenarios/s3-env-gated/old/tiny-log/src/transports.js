'use strict';

const fs = require('fs');

// Output sinks. A transport is any object with a write(record, text) method.

function consoleTransport() {
  return {
    write(record, text) {
      const fn = record.level === 'error' ? 'error' : record.level === 'warning' ? 'warn' : 'log';
      console[fn](text);
    },
  };
}

function memoryTransport(limit) {
  const max = limit || 500;
  const lines = [];
  return {
    lines,
    write(record, text) {
      lines.push(text);
      if (lines.length > max) lines.shift();
    },
    clear() {
      lines.length = 0;
    },
  };
}

function fileTransport(file, opts) {
  const options = Object.assign({ flags: 'a', flushEvery: 20 }, opts);
  const stream = fs.createWriteStream(file, { flags: options.flags });
  let pending = 0;
  return {
    write(record, text) {
      stream.write(text + '\n');
      pending += 1;
      if (pending >= options.flushEvery) pending = 0;
    },
    close() {
      stream.end();
    },
  };
}

function filterTransport(inner, predicate) {
  return {
    write(record, text) {
      if (predicate(record)) inner.write(record, text);
    },
  };
}

module.exports = { consoleTransport, memoryTransport, fileTransport, filterTransport };
