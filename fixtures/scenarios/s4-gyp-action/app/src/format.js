'use strict';

// Output helpers shared by the CLI and the HTTP handlers.

function pad(str, width) {
  const s = String(str);
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

function table(rows, columns) {
  const cols = columns || (rows.length ? Object.keys(rows[0]) : []);
  const widths = cols.map((c) =>
    Math.max(c.length, ...rows.map((r) => String(r[c] === undefined ? '' : r[c]).length))
  );
  const head = cols.map((c, i) => pad(c, widths[i])).join('  ');
  const rule = widths.map((w) => '-'.repeat(w)).join('  ');
  const body = rows.map((r) =>
    cols.map((c, i) => pad(r[c] === undefined ? '' : r[c], widths[i])).join('  ')
  );
  return [head, rule].concat(body).join('\n');
}

function duration(ms) {
  if (ms < 1000) return ms + 'ms';
  const s = ms / 1000;
  if (s < 60) return s.toFixed(1) + 's';
  const m = Math.floor(s / 60);
  const rest = Math.round(s - m * 60);
  return m + 'm' + (rest ? rest + 's' : '');
}

function plural(n, word, suffix) {
  return n + ' ' + word + (n === 1 ? '' : suffix || 's');
}

function truncate(str, max) {
  const s = String(str);
  if (s.length <= max) return s;
  return s.slice(0, Math.max(0, max - 1)) + '…';
}

function isoDate(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

function summarize(items, key) {
  const counts = {};
  for (const item of items) {
    const k = String(item[key]);
    counts[k] = (counts[k] || 0) + 1;
  }
  return Object.keys(counts)
    .sort((a, b) => counts[b] - counts[a] || (a < b ? -1 : 1))
    .map((k) => ({ [key]: k, count: counts[k] }));
}

module.exports = { pad, table, duration, plural, truncate, isoDate, summarize };
