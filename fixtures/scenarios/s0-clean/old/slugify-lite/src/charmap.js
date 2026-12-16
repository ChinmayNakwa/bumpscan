'use strict';

// Built-in transliteration map for common Latin characters.
const MAP = {
  'à': 'a', 'á': 'a', 'â': 'a', 'ã': 'a', 'ä': 'ae', 'å': 'a',
  'ç': 'c', 'è': 'e', 'é': 'e', 'ê': 'e', 'ë': 'e',
  'ì': 'i', 'í': 'i', 'î': 'i', 'ï': 'i', 'ñ': 'n',
  'ò': 'o', 'ó': 'o', 'ô': 'o', 'õ': 'o', 'ö': 'oe',
  'ù': 'u', 'ú': 'u', 'û': 'u', 'ü': 'ue', 'ý': 'y',
  'ß': 'ss', 'æ': 'ae', 'ø': 'o', 'œ': 'oe', 'ł': 'l',
  '&': ' and ', '@': ' at ', '%': ' percent ', '+': ' plus ',
};

const EXTRA = {
  de: { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue' },
  sv: { 'ä': 'a', 'ö': 'o', 'å': 'a' },
};

function lookup(ch, locale) {
  const local = locale && EXTRA[locale];
  if (local && local[ch] !== undefined) return local[ch];
  const lower = ch.toLowerCase();
  const hit = MAP[lower];
  if (hit === undefined) return undefined;
  return ch === lower ? hit : hit.charAt(0).toUpperCase() + hit.slice(1);
}

module.exports = { MAP, EXTRA, lookup };
