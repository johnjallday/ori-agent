// Google Takeout exports stars separately from Saved CSVs. Reviews and
// labelled places can also be GeoJSON. Never read those archive entries.
import { isMapsLink } from './maps-links.js';
import { LIST_LIMITS, ListError } from './takeout-lists.js';

export const STARRED = 'Starred places';

export function isStarredFile(name, inArchive = false) {
  if (inArchive) {
    const match = /^(?:Takeout\/)?Maps(?: \(your places\))?\/([^/]+)$/i.exec(name);
    if (!match) return false;
    name = match[1];
  }
  return /^(?:Saved|Starred) Places\.(?:geo)?json$/i.test(name);
}

// A file renamed by hand may contain reviews rather than bookmarks.
// Inspect keys without recursion, including metadata nested in Location.
function rejectOtherExports(value) {
  const pending = [value];
  while (pending.length) {
    const next = pending.pop();
    for (const key of Object.keys(next)) {
      if (/review|rating|question|answer|label/i.test(key)) throw new ListError('not_stars');
      const child = next[key];
      if (child && typeof child === 'object') pending.push(child);
    }
  }
}

function readFeature(feature, limit) {
  const p = feature?.properties;
  if (
    feature?.type !== 'Feature' ||
    feature.geometry?.type !== 'Point' ||
    !p ||
    typeof p !== 'object'
  ) {
    return null;
  }
  // Some older exports use English labels, newer schema examples use snake case.
  // Project just these fields. No coordinates, addresses, history or free text.
  const xy = feature.geometry.coordinates;
  if (
    !Array.isArray(xy) ||
    xy.length !== 2 ||
    !xy.every(Number.isFinite) ||
    Math.abs(xy[0]) > 180 ||
    Math.abs(xy[1]) > 90
  )
    return null;
  rejectOtherExports(p);
  const url = p['Google Maps URL'] ?? p.google_maps_url;
  if (typeof url !== 'string' || url.length > limit || !isMapsLink(url)) return null;
  const location = p.Location ?? p.location;
  const first = Array.isArray(location) ? location[0] : location;
  const title = [p.Title, first?.['Business Name'], first?.Name, first?.name].find(
    value => typeof value === 'string' && value.trim()
  );
  if (!title || title.length > limit) return null;
  return { title, url, note: '' };
}

export function readStarred(data, limits = LIST_LIMITS) {
  if (data.length > limits.file) throw new ListError('too_big');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    throw new ListError('encoding');
  }
  let collection;
  try {
    collection = JSON.parse(text);
  } catch {
    throw new ListError('not_stars');
  }
  if (collection?.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new ListError('not_stars');
  }
  if (!collection.features.length) throw new ListError('empty');
  if (collection.features.length > limits.rows) throw new ListError('too_many');
  const rows = [];
  const malformed = [];
  for (const [index, feature] of collection.features.entries()) {
    const row = readFeature(feature, limits.cell);
    if (row) rows.push({ line: index + 1, ...row });
    else malformed.push(index + 1);
    if (malformed.length > limits.malformed) throw new ListError('malformed');
  }
  if (!rows.length) throw new ListError('not_stars');
  return { rows, malformed, starred: true };
}
