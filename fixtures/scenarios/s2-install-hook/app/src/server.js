'use strict';

const http = require('http');
const colorFmt = require('color-fmt');
const { createRouter, readBody, send } = require('./router');
const { createStore } = require('./store');
const { assertValid } = require('./validate');
const { buildTheme, toCss, blendThemes } = require('./theme');
const settings = require('./config');

const cfg = settings.load();
const themes = createStore({ idPrefix: 'theme' });
const router = createRouter();

const BRAND_SCHEMA = {
  name: { type: 'string', required: true },
  primary: { type: 'string', required: true },
  accent: { type: 'string' },
};

router.post('/themes', async (req, res) => {
  const body = JSON.parse(await readBody(req, cfg.maxBody));
  assertValid(BRAND_SCHEMA, body);
  const theme = buildTheme(body.name, { primary: body.primary, accent: body.accent || body.primary });
  const record = themes.insert(theme);
  send(res, 201, { id: record.id, vars: Object.keys(theme.vars).length });
});

router.get('/themes/:id.css', (req, res, ctx) => {
  const record = themes.get(ctx.params.id);
  if (!record) return send(res, 404, { error: 'unknown theme' });
  send(res, 200, toCss(record.data), 'text/css');
});

router.get('/themes/:a/blend/:b', (req, res, ctx) => {
  const a = themes.get(ctx.params.a);
  const b = themes.get(ctx.params.b);
  if (!a || !b) return send(res, 404, { error: 'unknown theme' });
  const weight = Number(ctx.query.weight || 0.5);
  send(res, 200, toCss(blendThemes(a.data, b.data, weight)), 'text/css');
});

router.get('/colors/convert', (req, res, ctx) => {
  const input = ctx.query.color;
  if (!input || !colorFmt.isValid(input)) return send(res, 400, { error: 'bad color' });
  send(res, 200, {
    hex: colorFmt.toHex(input),
    rgb: colorFmt.toRgbString(input),
    hsl: colorFmt.toHslString(input),
  });
});

router.get('/health', (req, res) => send(res, 200, { ok: true, cache: colorFmt.cacheStats() }));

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

module.exports = { start, router, themes };
