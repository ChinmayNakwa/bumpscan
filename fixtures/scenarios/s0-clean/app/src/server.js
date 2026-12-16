'use strict';

const http = require('http');
const { slugify } = require('slugify-lite');
const { createRouter, readBody, send } = require('./router');
const { createStore } = require('./store');
const { assertValid } = require('./validate');
const { createPost, summarizePost } = require('./posts');
const settings = require('./config');

const cfg = settings.load();
const store = createStore({ idPrefix: 'post' });
const router = createRouter();

const POST_SCHEMA = {
  title: { type: 'string', required: true },
  category: { type: 'string' },
  tags: { type: 'array' },
};

router.post('/posts', async (req, res) => {
  const body = JSON.parse(await readBody(req, cfg.maxBody));
  assertValid(POST_SCHEMA, body);
  const record = createPost(body, store);
  send(res, 201, summarizePost(record));
});

router.get('/posts', (req, res) => {
  send(res, 200, store.list().map(summarizePost));
});

router.get('/posts/by-slug/:slug', (req, res, ctx) => {
  const [record] = store.list({ slug: ctx.params.slug });
  if (!record) return send(res, 404, { error: 'no such post' });
  send(res, 200, record);
});

router.get('/slug', (req, res, ctx) => {
  const text = ctx.query.text || '';
  send(res, 200, { slug: slugify(text, { maxLength: 80 }) });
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
