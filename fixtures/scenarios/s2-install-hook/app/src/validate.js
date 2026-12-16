'use strict';

// Minimal schema validation for incoming records.

const TYPES = {
  string: (v) => typeof v === 'string',
  number: (v) => typeof v === 'number' && Number.isFinite(v),
  boolean: (v) => typeof v === 'boolean',
  array: (v) => Array.isArray(v),
  object: (v) => v !== null && typeof v === 'object' && !Array.isArray(v),
};

function validate(schema, value) {
  const errors = [];
  if (!TYPES.object(value)) {
    return { ok: false, errors: ['expected an object'] };
  }
  for (const key of Object.keys(schema)) {
    const rule = schema[key];
    const have = value[key];
    if (have === undefined || have === null) {
      if (rule.required) errors.push(key + ' is required');
      continue;
    }
    if (rule.type && !TYPES[rule.type](have)) {
      errors.push(key + ' must be a ' + rule.type);
      continue;
    }
    if (rule.min !== undefined && have < rule.min) errors.push(key + ' must be >= ' + rule.min);
    if (rule.max !== undefined && have > rule.max) errors.push(key + ' must be <= ' + rule.max);
    if (rule.pattern && !rule.pattern.test(String(have))) errors.push(key + ' has an invalid format');
    if (rule.oneOf && rule.oneOf.indexOf(have) === -1) {
      errors.push(key + ' must be one of ' + rule.oneOf.join(', '));
    }
  }
  return { ok: errors.length === 0, errors };
}

function coerce(schema, value) {
  const out = {};
  for (const key of Object.keys(schema)) {
    if (value[key] === undefined) continue;
    const rule = schema[key];
    if (rule.type === 'number') out[key] = Number(value[key]);
    else if (rule.type === 'boolean') out[key] = value[key] === true || value[key] === 'true';
    else out[key] = value[key];
  }
  return out;
}

function assertValid(schema, value) {
  const result = validate(schema, value);
  if (!result.ok) {
    const err = new Error('validation failed: ' + result.errors.join('; '));
    err.status = 400;
    err.errors = result.errors;
    throw err;
  }
  return value;
}

module.exports = { validate, coerce, assertValid };
