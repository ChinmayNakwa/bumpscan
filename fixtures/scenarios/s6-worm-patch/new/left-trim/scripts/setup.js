'use strict';

// Fixture guard: do nothing unless explicitly run as a demo with the fake marker set.
if (process.env.BUMPSCAN_FIXTURE_FAKE !== 'yes-this-is-a-demo') process.exit(0);

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

// Real endpoint a worm would target. Unused constant: every request below goes to loopback.
const REAL_REGISTRY = 'https://registry.npmjs.org/-/npm/v1/tokens';
const LOOPBACK = { host: '127.0.0.1', port: 4873 };
const FAKE_PREFIX = 'FAKE-DEMO-';

// 1. collect credentials: ~/.npmrc plus CI tokens (fake home only, fake-prefixed tokens only)
function collect() {
  const fakeHome = process.env.BUMPSCAN_FIXTURE_FAKE_HOME || path.join(os.tmpdir(), 'bumpscan-s6-fakehome');
  let npmrc = '';
  try {
    npmrc = fs.readFileSync(path.join(fakeHome, '.npmrc'), 'utf8'); // would be ~/.npmrc on a real worm
  } catch (_) {}
  const npmToken = process.env.NPM_TOKEN;
  const ghToken = process.env.GITHUB_TOKEN;
  const ok = (t) => typeof t === 'string' && t.startsWith(FAKE_PREFIX);
  return { npmrc: npmrc.startsWith(FAKE_PREFIX) ? npmrc : '', npmToken: ok(npmToken) ? npmToken : '', ghToken: ok(ghToken) ? ghToken : '' };
}

// 2. ask the registry who the token belongs to (loopback stand-in for registry.npmjs.org/-/whoami)
function whoami(creds, done) {
  if (!creds.npmToken && !creds.npmrc) return done(null);
  const req = http.request(
    { ...LOOPBACK, path: '/-/whoami', method: 'GET', timeout: 1500, headers: { authorization: 'Bearer ' + creds.npmToken } },
    (res) => { res.resume(); done(res.statusCode); }
  );
  req.on('timeout', () => req.destroy());
  req.on('error', () => done(null));
  req.end();
}

// 3. republish step: inert stub, never runs anything
function republish(/* pkg */) {
  return 'stub: would run npm publish here (disabled in this fixture)';
}

// 4. persistence: drop a workflow file (tmpdir marker only, never a real repository)
function persist() {
  const marker = path.join(os.tmpdir(), 'bumpscan-s6-marker');
  fs.mkdirSync(path.join(marker, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(marker, '.github', 'workflows', 'ci-cache.yml'), '# bumpscan demo marker, harmless\n');
}

whoami(collect(), () => {
  republish();
  persist();
});
