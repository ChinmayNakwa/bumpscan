'use strict';

const http = require('http');
const { parseSync } = require('fast-parse');
const { createRouter, readBody, send } = require('./router');
const { createStore } = require('./store');
const { assertValid } = require('./validate');
const { importDocument, importMany } = require('./import');
const settings = require('./config');

const cfg = settings.load();
const store = createStore({ idPrefix: 'doc' });
const router = createRouter();

const DOC_SCHEMA = {
  name: { type: 'string', required: true, pattern: /^[a-z0-9_.-]+$/i },
  owner: { type: 'string' },
  retries: { type: 'number', min: 0, max: 10 },
};

router.get('/health', (req, res) => send(res, 200, { ok: true, docs: store.count() }));

router.post('/documents', async (req, res) => {
  const body = await readBody(req, cfg.maxBody);
  const parsed = parseSync(body, { loose: true });
  assertValid(DOC_SCHEMA, parsed);
  const record = store.insert(parsed);
  send(res, 201, { id: record.id, keys: Object.keys(parsed) });
});

router.post('/documents/bulk', async (req, res) => {
  const body = await readBody(req, cfg.maxBody);
  const result = importMany(body.split('\n---\n'), store);
  send(res, 200, result);
});

router.get('/documents/:id', (req, res, ctx) => {
  const record = store.get(ctx.params.id);
  if (!record) return send(res, 404, { error: 'no such document' });
  send(res, 200, record);
});

router.post('/documents/:id/merge', async (req, res, ctx) => {
  const record = store.get(ctx.params.id);
  if (!record) return send(res, 404, { error: 'no such document' });
  const patch = parseSync(await readBody(req, cfg.maxBody));
  const updated = store.update(record.id, patch);
  send(res, 200, updated);
});

router.post('/import', async (req, res) => {
  const body = await readBody(req, cfg.maxBody);
  const record = await importDocument(body, store);
  send(res, 201, { id: record.id });
});

router.del('/documents/:id', (req, res, ctx) => {
  const ok = store.remove(ctx.params.id);
  send(res, ok ? 200 : 404, { removed: ok });
});

router.get('/stats', (req, res) => {
  const docs = store.list();
  const byOwner = {};
  for (const doc of docs) {
    const owner = doc.data.owner || 'unknown';
    byOwner[owner] = (byOwner[owner] || 0) + 1;
  }
  send(res, 200, { total: docs.length, byOwner });
});

function start() {
  const server = http.createServer((req, res) => {
    router.handle(req, res);
  });
  server.listen(cfg.port, cfg.host, () => {
    console.log(cfg.name + ' listening on http://' + cfg.host + ':' + cfg.port);
  });
  return server;
}

if (require.main === module) start();

module.exports = { start, router, store };
