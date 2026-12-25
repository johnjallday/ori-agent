import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isStarredFile, readStarred } from './takeout-starred.js';
import { LIST_LIMITS, mergeLists } from './takeout-lists.js';

const url = 'http://maps.google.com/?cid=12345';
const point = properties => ({
  type: 'Feature',
  geometry: { type: 'Point', coordinates: [0, 0] },
  properties
});
const coffee = point({
  'Google Maps URL': url,
  Location: { 'Business Name': 'Coffee', Address: 'Private' }
});
const encode = value => new TextEncoder().encode(JSON.stringify(value));
const file = (...features) => encode({ type: 'FeatureCollection', features });

test('only named Maps exports can be stars, never a similarly named file from Drive', () => {
  for (const name of ['Saved Places.json', 'Starred places.geojson']) {
    assert.ok(isStarredFile(name));
    assert.ok(isStarredFile('Takeout/Maps (your places)/' + name, true));
    assert.ok(isStarredFile('Maps/' + name, true));
    assert.equal(isStarredFile(name, true), false);
    assert.equal(isStarredFile('Takeout/Drive/' + name, true), false);
    assert.equal(isStarredFile('Takeout/Maps/Other/' + name, true), false);
  }
  for (const name of [
    'Reviews.json',
    'Labelled places.json',
    'Places.json',
    'Saved Places.json.exe'
  ]) {
    assert.equal(isStarredFile(name), false);
    assert.equal(isStarredFile('Takeout/Maps/' + name, true), false);
  }
});

test('keeps names and Maps links only and shares an exact place with a Saved list', () => {
  const stars = readStarred(
    file(coffee, point({ google_maps_url: url, location: [{ name: 'Cafe' }] }))
  );
  assert.deepEqual(stars.rows, [
    { line: 1, title: 'Coffee', url, note: '' },
    { line: 2, title: 'Cafe', url, note: '' }
  ]);
  const { rows } = mergeLists([
    stars,
    { rows: [{ line: 2, title: 'Coffee', url, note: 'My note' }] }
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].lists, [0, 1]);
  assert.equal(rows[0].note, 'My note');
});

test('omissions are explicit and no non-Maps link is kept', () => {
  const bad = [
    null,
    point({}),
    point({ 'Google Maps URL': 'https://example.org', Title: 'A' }),
    point({ google_maps_url: url })
  ];
  const stars = readStarred(file(...bad, coffee));
  assert.deepEqual(stars.malformed, [1, 2, 3, 4]);
  assert.equal(stars.rows.length, 1);
  assert.equal(stars.rows[0].line, 5);
});

test('refuses renamed reviews even mixed with good points, corrupt or unrelated exports', () => {
  for (const invalid of [
    encode(null),
    encode({}),
    file({}),
    file(coffee, point({ ...coffee.properties, Rating: 5 })),
    file(point({ ...coffee.properties, review_text: 'private' })),
    new TextEncoder().encode('{')
  ]) {
    assert.throws(() => readStarred(invalid), { code: 'not_stars' });
  }
  assert.throws(() => readStarred(file()), { code: 'empty' });
  assert.throws(() => readStarred(new Uint8Array([255])), { code: 'encoding' });
});

test('file, count and malformed bounds reject whole inputs', () => {
  for (const [key, code] of [
    ['file', 'too_big'],
    ['rows', 'too_many'],
    ['malformed', 'malformed']
  ]) {
    assert.throws(() => readStarred(file(coffee, null), { ...LIST_LIMITS, [key]: 0 }), { code });
  }
});
