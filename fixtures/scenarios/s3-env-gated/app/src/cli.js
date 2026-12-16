#!/usr/bin/env node
'use strict';

const log = require('tiny-log');
const { createStore } = require('./store');
const { table, summarize } = require('./format');
const jobs = require('./jobs');

const USAGE = 'usage: job-board <enqueue|run|stats> [type] [count]';

async function main(argv) {
  const [cmd, type, count] = argv;
  const store = createStore({ idPrefix: 'cli' });
  jobs.register('report', async () => {});
  log.setLevel(process.env.JOB_BOARD_VERBOSE ? 'debug' : 'info');

  switch (cmd) {
    case 'enqueue': {
      const n = Number(count || 1);
      for (let i = 0; i < n; i++) store.insert({ type: type || 'report', status: 'queued' });
      log.info('enqueued %d job(s)', n);
      return 0;
    }
    case 'run': {
      store.insert({ type: type || 'report', status: 'queued' });
      const result = await jobs.drain(store);
      console.log(table([result]));
      return result.ok === result.ran ? 0 : 1;
    }
    case 'stats': {
      console.log(table(summarize(store.list().map((r) => r.data), 'status')));
      return 0;
    }
    default:
      console.log(USAGE);
      return cmd ? 1 : 0;
  }
}

main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
