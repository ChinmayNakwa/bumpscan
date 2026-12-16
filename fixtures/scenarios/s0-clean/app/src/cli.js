#!/usr/bin/env node
'use strict';

const { slugify, isSlug } = require('slugify-lite');
const { createStore } = require('./store');
const { createPost, summarizePost } = require('./posts');
const { table } = require('./format');

const USAGE = 'usage: post-slugs <slug|check|bulk> <text..>';

function main(argv) {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'slug':
      console.log(slugify(rest.join(' '), { separator: '-' }));
      return 0;
    case 'check':
      console.log(rest.map((s) => s + ': ' + (isSlug(s) ? 'ok' : 'not a slug')).join('\n'));
      return 0;
    case 'bulk': {
      const store = createStore({ idPrefix: 'cli' });
      for (const title of rest) createPost({ title }, store);
      console.log(table(store.list().map(summarizePost), ['id', 'slug', 'title']));
      return 0;
    }
    default:
      console.log(USAGE);
      return cmd ? 1 : 0;
  }
}

process.exitCode = main(process.argv.slice(2));
