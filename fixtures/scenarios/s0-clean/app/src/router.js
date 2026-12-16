'use strict';

// Tiny path router with :param support and JSON body helpers.

function compile(path) {
  const keys = [];
  const source = path
    .split('/')
    .map((part) => {
      if (part.charAt(0) === ':') {
        keys.push(part.slice(1));
        return '([^/]+)';
      }
      return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    })
    .join('/');
  return { re: new RegExp('^' + source + '/?$'), keys };
}

function readBody(req, limit) {
  const max = limit || 1024 * 1024;
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > max) {
        reject(Object.assign(new Error('payload too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, payload, type) {
  const body = typeof payload === 'string' ? payload : JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': type || (typeof payload === 'string' ? 'text/plain' : 'application/json'),
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function createRouter() {
  const routes = [];

  function add(method, path, handler) {
    const compiled = compile(path);
    routes.push({ method: method.toUpperCase(), re: compiled.re, keys: compiled.keys, handler });
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    for (const route of routes) {
      if (route.method !== req.method) continue;
      const m = route.re.exec(url.pathname);
      if (!m) continue;
      const params = {};
      route.keys.forEach((key, i) => {
        params[key] = decodeURIComponent(m[i + 1]);
      });
      try {
        await route.handler(req, res, { params, query: Object.fromEntries(url.searchParams) });
      } catch (err) {
        send(res, err.status || 500, { error: err.message });
      }
      return true;
    }
    send(res, 404, { error: 'not found', path: url.pathname });
    return false;
  }

  return {
    add,
    handle,
    get: (p, h) => add('GET', p, h),
    post: (p, h) => add('POST', p, h),
    del: (p, h) => add('DELETE', p, h),
  };
}

module.exports = { createRouter, readBody, send };
