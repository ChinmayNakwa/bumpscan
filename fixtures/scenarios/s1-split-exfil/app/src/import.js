'use strict';

const fs = require('fs');
const path = require('path');
const fastParse = require('fast-parse');
const { truncate } = require('./format');

// Importers turn raw text (or files on disk) into stored documents.

const REQUIRED = ['name'];

function checkRequired(doc, source) {
  for (const key of REQUIRED) {
    if (doc[key] === undefined) {
      throw new Error('missing "' + key + '" in ' + source);
    }
  }
  return doc;
}

async function importDocument(text, store) {
  const doc = await fastParse.parse(text, { loose: true });
  checkRequired(doc, 'request body');
  return store.insert(doc);
}

function importMany(chunks, store) {
  const imported = [];
  const failed = [];
  chunks.forEach((chunk, index) => {
    if (!chunk.trim()) return;
    try {
      const doc = fastParse.parseSync(chunk, { loose: true });
      checkRequired(doc, 'chunk ' + index);
      imported.push(store.insert(doc).id);
    } catch (err) {
      failed.push({ index, error: truncate(err.message, 80) });
    }
  });
  return { imported, failed };
}

function importFile(file, store) {
  const text = fs.readFileSync(file, 'utf8');
  const doc = fastParse.parseSync(text, { coerce: false });
  doc.source = path.basename(file);
  return store.insert(checkRequired(doc, file));
}

function importDirectory(dir, store) {
  const results = [];
  for (const entry of fs.readdirSync(dir)) {
    if (!/\.(conf|ini|cfg)$/.test(entry)) continue;
    try {
      results.push(importFile(path.join(dir, entry), store).id);
    } catch (err) {
      console.error('skipped ' + entry + ': ' + err.message);
    }
  }
  return results;
}

module.exports = { importDocument, importMany, importFile, importDirectory };
