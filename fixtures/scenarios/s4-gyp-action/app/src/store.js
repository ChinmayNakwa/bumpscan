'use strict';

// In-memory record store used by the demo app.

function createStore(opts) {
  const options = Object.assign({ idPrefix: 'rec', maxRecords: 5000 }, opts);
  const records = new Map();
  const listeners = [];
  let counter = 0;

  function nextId() {
    counter += 1;
    return options.idPrefix + '_' + String(counter).padStart(5, '0');
  }

  function emit(type, record) {
    for (const fn of listeners) {
      try {
        fn(type, record);
      } catch (err) {
        // listeners must not break the store
      }
    }
  }

  function insert(data) {
    if (records.size >= options.maxRecords) {
      throw new Error('store is full (' + options.maxRecords + ' records)');
    }
    const id = nextId();
    const record = { id, createdAt: Date.now(), updatedAt: Date.now(), data: Object.assign({}, data) };
    records.set(id, record);
    emit('insert', record);
    return record;
  }

  function get(id) {
    return records.get(id) || null;
  }

  function update(id, patch) {
    const current = records.get(id);
    if (!current) return null;
    current.data = Object.assign({}, current.data, patch);
    current.updatedAt = Date.now();
    emit('update', current);
    return current;
  }

  function remove(id) {
    const current = records.get(id);
    if (!current) return false;
    records.delete(id);
    emit('remove', current);
    return true;
  }

  function list(filter) {
    const out = [];
    for (const record of records.values()) {
      if (!filter || matches(record, filter)) out.push(record);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : 1));
  }

  function matches(record, filter) {
    return Object.keys(filter).every((key) => {
      const want = filter[key];
      const have = record.data[key];
      if (typeof want === 'function') return want(have, record);
      if (Array.isArray(want)) return want.indexOf(have) !== -1;
      return have === want;
    });
  }

  function count() {
    return records.size;
  }

  function onChange(fn) {
    listeners.push(fn);
    return function unsubscribe() {
      const idx = listeners.indexOf(fn);
      if (idx !== -1) listeners.splice(idx, 1);
    };
  }

  function snapshot() {
    return JSON.stringify(Array.from(records.values()));
  }

  function restore(json) {
    const parsed = JSON.parse(json);
    records.clear();
    for (const record of parsed) {
      records.set(record.id, record);
      const n = Number(String(record.id).split('_')[1]);
      if (n > counter) counter = n;
    }
    return records.size;
  }

  return { insert, get, update, remove, list, count, onChange, snapshot, restore };
}

module.exports = { createStore };
