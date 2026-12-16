import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchPkg } from '../fetch/fetcher.js';
import { diffTrees } from '../resolve/diff.js';
import { resolveNpmTree } from '../resolve/npm.js';
import { pypiRelease } from '../resolve/pypi.js';
import { mapLimit } from '../util/run.js';
import { pack } from './packer.js';

const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'smoke-repo-'));
fs.mkdirSync(path.join(repo, 'src'));
fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"app","dependencies":{"express":"4.21.2"}}');
fs.writeFileSync(
  path.join(repo, 'src/server.js'),
  `const express = require('express');\nconst app = express();\napp.get('*', (req, res) => res.send(req.param('x')));\napp.listen(3000);\n`,
);

const [ot, nt] = await Promise.all([resolveNpmTree('express', '4.21.2'), resolveNpmTree('express', '5.1.0')]);
const diff = diffTrees(ot, nt);
console.log(`added=${diff.added.length} changed=${diff.changed.length} removed=${diff.removed.length}`);
const [oldDir, newDir] = await Promise.all([fetchPkg(ot.root), fetchPkg(nt.root)]);
const added = await mapLimit(diff.added, 8, async (p) => ({ name: p.name, version: p.version, dir: await fetchPkg(p) }));
const changed = await mapLimit(diff.changed, 8, async (c) => ({
  name: c.name, oldVersion: c.old.version, newVersion: c.new.version, oldDir: await fetchPkg(c.old), newDir: await fetchPkg(c.new),
}));
const t0 = Date.now();
const ctx = await pack({
  target: { eco: 'npm', name: 'express', from: '4.21.2', to: '5.1.0' },
  oldDir, newDir, changed, added, repoDir: repo, maxTokens: 3_400_000, flags: [],
});
console.log('pack ms', Date.now() - t0);
console.log('tokensBySection', ctx.tokensBySection);
console.log('total', ctx.totalTokens, 'files', ctx.files.length, 'excluded', ctx.excluded.length);
console.log(ctx.prefix.split('\n').slice(0, 40).join('\n'));

const six = await pypiRelease('six', '1.16.0');
const sixDir = await fetchPkg(six);
const walk = (d: string, r = ''): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), `${r}${e.name}/`) : [`${r}${e.name}`]));
console.log('six files:', walk(sixDir));
