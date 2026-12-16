'use strict';

const levels = require('./levels');
const trace = require('./trace');
const formatter = require('./format');
const transports = require('./transports');
const { deepMerge } = require('./util');

// tiny-log - public API.
const DEFAULTS = {
  name: '',
  level: 'info',
  timestamp: true,
  memory: false,
  transports: null,
};

function createLogger(options) {
  const opts = deepMerge(DEFAULTS, options || {});
  let current = levels.fromEnv(process.env.TINY_LOG_LEVEL, opts.level);
  const sinks = opts.transports || [transports.consoleTransport()];
  const counts = {};

  function emit(level, message, args) {
    counts[level] = (counts[level] || 0) + 1;
    if (!levels.enabled(current, level)) return false;
    const record = { time: Date.now(), level, name: opts.name, message, args };
    const text = formatter.line(record, opts);
    for (const sink of sinks) sink.write(record, text);
    return true;
  }

  const logger = {
    debug: (msg, ...args) => emit('debug', msg, args),
    info: (msg, ...args) => emit('info', msg, args),
    warn: (msg, ...args) => emit('warn', msg, args),
    error: (msg, ...args) => emit('error', msg, args),
    setLevel(name) {
      levels.weight(name);
      current = name;
    },
    getLevel: () => current,
    isEnabled: (name) => levels.enabled(current, name),
    child(name) {
      const childName = opts.name ? opts.name + ':' + name : name;
      return createLogger(Object.assign({}, opts, { name: childName, level: current, transports: sinks }));
    },
    counts: () => Object.assign({}, counts),
  };
  return logger;
}

trace.install();

const defaultLogger = createLogger();

module.exports = Object.assign(defaultLogger, {
  createLogger,
  transports,
  LEVELS: levels.LEVELS,
});
