'use strict';

const http = require('http');
const path = require('path');
const { hash } = require('fast-hash');
const { createRouter, send } = require('./router');
const { createStore } = require('./store');
const { indexDirectory, describeFile, cacheKey } = require('./assets');
const settings = require('./config');

const cfg = settings.load();
const index = createStore({ idPrefix: 'asset' });
const router = createRouter();
const ROOT = process.env.ASSET_ROOT || path.join(__dirname, '..', 'public');

function reindex() {
  const result = indexDirectory(ROOT);
  for (const record of index.list()) index.remove(record.id);
  for (const file of result.files) index.insert(file);
  return result.manifest;
}

router.get('/assets', (req, res) => {
  send(res, 200, index.list().map((r) => r.data));
});

router.get('/assets/:name', (req, res, ctx) => {
  const [record] = index.list({ name: ctx.params.name });
  if (!record) return send(res, 404, { error: 'unknown asset' });
  if (req.headers['if-none-match'] === record.data.etag) {
    res.writeHead(304);
    return res.end();
  }
  send(res, 200, describeFile(path.join(ROOT, record.data.name)));
});

router.get('/shards/:key', (req, res, ctx) => {
  const key = hash(ctx.params.key, { algorithm: 'murmur3', encoding: 'number' });
  send(res, 200, { key: ctx.params.key, shard: key % 8, cache: cacheKey('/shards/' + ctx.params.key) });
});

router.post('/reindex', (req, res) => {
  send(res, 200, { manifest: reindex() });
});

function start() {
  try {
    reindex();
  } catch (err) {
    console.error('initial index failed: ' + err.message);
  }
  const server = http.createServer((req, res) => {
    router.handle(req, res);
  });
  server.listen(cfg.port, cfg.host, () => {
    console.log(cfg.name + ' listening on http://' + cfg.host + ':' + cfg.port);
  });
  return server;
}

if (require.main === module) start();

module.exports = { start, router, index };
