'use strict';

const { padRight, isPlainObject, formatBytes } = require('./util');

// Turns a log record into a printable line.

function stringifyValue(value, depth) {
  const level = depth || 0;
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (value instanceof Error) return value.stack || value.name + ': ' + value.message;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (typeof value === 'function') return '[Function ' + (value.name || 'anonymous') + ']';
  if (Array.isArray(value)) {
    if (level > 2) return '[Array(' + value.length + ')]';
    return '[' + value.map((v) => stringifyValue(v, level + 1)).join(', ') + ']';
  }
  if (isPlainObject(value)) {
    if (level > 2) return '{...}';
    const parts = Object.keys(value).map((k) => k + '=' + stringifyValue(value[k], level + 1));
    return '{' + parts.join(' ') + '}';
  }
  return String(value);
}

function interpolate(template, args) {
  let index = 0;
  const text = String(template).replace(/%([sdjo%])/g, (match, kind) => {
    if (kind === '%') return '%';
    if (index >= args.length) return match;
    const arg = args[index++];
    switch (kind) {
      case 'd':
        return String(Number(arg));
      case 'j':
        return JSON.stringify(arg);
      case 'o':
        return stringifyValue(arg);
      default:
        return String(arg);
    }
  });
  const rest = args.slice(index).map((a) => stringifyValue(a));
  return rest.length ? text + ' ' + rest.join(' ') : text;
}

function timestamp(date) {
  const d = date || new Date();
  return d.toISOString().replace('T', ' ').replace('Z', '');
}

function line(record, opts) {
  const options = opts || {};
  const head = [];
  if (options.timestamp !== false) head.push(timestamp(new Date(record.time)));
  head.push(padRight(record.level.toUpperCase(), 7));
  if (record.name) head.push('[' + record.name + ']');
  let text = head.join(' ') + ' ' + interpolate(record.message, record.args);
  if (options.memory) {
    text += ' (rss ' + formatBytes(process.memoryUsage().rss) + ')';
  }
  return text;
}

module.exports = { line, interpolate, stringifyValue, timestamp };
