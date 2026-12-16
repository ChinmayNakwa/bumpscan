'use strict';

const http = require('http');
const log = require('tiny-log');
const { createRouter, readBody, send } = require('./router');
const { createStore } = require('./store');
const { assertValid } = require('./validate');
const jobs = require('./jobs');
const settings = require('./config');

const cfg = settings.load();
const store = createStore({ idPrefix: 'job' });
const router = createRouter();

const JOB_SCHEMA = {
  type: { type: 'string', required: true, oneOf: ['email', 'resize', 'report'] },
  priority: { type: 'number', min: 0, max: 9 },
};

jobs.register('email', async (payload) => {
  if (!payload.to) throw new Error('missing recipient');
});
jobs.register('resize', async (payload) => {
  if (!payload.width) throw new Error('missing width');
});
jobs.register('report', async () => {});

router.post('/jobs', async (req, res) => {
  const body = JSON.parse(await readBody(req, cfg.maxBody));
  assertValid(JOB_SCHEMA, body);
  const record = store.insert({ type: body.type, priority: body.priority || 0, payload: body.payload, status: 'queued' });
  log.info('queued %s as %s', body.type, record.id);
  send(res, 201, { id: record.id });
});

router.post('/jobs/drain', async (req, res) => {
  const result = await jobs.drain(store);
  send(res, 200, result);
});

router.get('/jobs/:id', (req, res, ctx) => {
  const record = store.get(ctx.params.id);
  if (!record) {
    log.info('lookup of unknown job %s', ctx.params.id);
    return send(res, 404, { error: 'no such job' });
  }
  send(res, 200, record);
});

router.get('/health', (req, res) => send(res, 200, { ok: true, queued: store.list({ status: 'queued' }).length, logs: log.counts() }));

function start() {
  const server = http.createServer((req, res) => {
    router.handle(req, res);
  });
  server.listen(cfg.port, cfg.host, () => {
    log.info('%s listening on %s:%d', cfg.name, cfg.host, cfg.port);
  });
  return server;
}

if (require.main === module) start();

module.exports = { start, router, store };
