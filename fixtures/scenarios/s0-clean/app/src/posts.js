'use strict';

const { slugify, unique, isSlug } = require('slugify-lite');
const { truncate, isoDate } = require('./format');

// Post helpers: slug generation and light normalization.

function slugFor(post, store) {
  const taken = new Set(store.list().map((r) => r.data.slug));
  return unique(post.title, taken, { lower: true, maxLength: 60 });
}

function tagSlugs(tags) {
  return (tags || []).map((tag) => slugify(tag, { lower: true, separator: '_' })).filter(Boolean);
}

function categorySlug(name) {
  return slugify(name, { separator: '/', maxLength: 40, strict: true });
}

function summarizePost(record) {
  return {
    id: record.id,
    slug: record.data.slug,
    title: truncate(record.data.title, 50),
    created: isoDate(record.createdAt),
    valid: isSlug(record.data.slug),
  };
}

function createPost(input, store) {
  const slug = slugFor(input, store);
  return store.insert({
    title: input.title,
    slug,
    tags: tagSlugs(input.tags),
    category: input.category ? categorySlug(input.category) : null,
  });
}

module.exports = { createPost, summarizePost, tagSlugs, categorySlug };
