'use strict';

const log = require('tiny-log').child('jobs');
const { duration } = require('./format');

// A minimal retrying job runner on top of the record store.

const MAX_ATTEMPTS = 3;
const handlers = new Map();

function register(type, fn) {
  handlers.set(type, fn);
  log.debug('registered handler for %s', type);
}

async function runOne(store, record) {
  const type = record.data.type;
  const handler = handlers.get(type);
  if (!handler) {
    log.error('no handler for job type %s (id=%s)', type, record.id);
    store.update(record.id, { status: 'failed', error: 'no handler' });
    return false;
  }
  const attempts = (record.data.attempts || 0) + 1;
  const started = Date.now();
  try {
    await handler(record.data.payload || {});
    store.update(record.id, { status: 'done', attempts, tookMs: Date.now() - started });
    log.info('job %s finished in %s', record.id, duration(Date.now() - started));
    return true;
  } catch (err) {
    if (attempts < MAX_ATTEMPTS) {
      log.warning('job %s failed (attempt %d of %d): %s', record.id, attempts, MAX_ATTEMPTS, err.message);
      store.update(record.id, { status: 'queued', attempts });
    } else {
      log.error('job %s gave up: %s', record.id, err.message);
      store.update(record.id, { status: 'failed', attempts, error: err.message });
    }
    return false;
  }
}

async function drain(store) {
  const queued = store.list({ status: 'queued' });
  if (queued.length === 0) return { ran: 0, ok: 0 };
  let ok = 0;
  for (const record of queued) {
    if (await runOne(store, record)) ok += 1;
  }
  if (ok < queued.length) {
    log.warning('%d of %d jobs did not complete', queued.length - ok, queued.length);
  }
  return { ran: queued.length, ok };
}

module.exports = { register, runOne, drain, MAX_ATTEMPTS };
