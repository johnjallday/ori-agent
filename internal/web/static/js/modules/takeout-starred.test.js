import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flagPossibleDuplicates, withOutcome } from './my-places-import.js';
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

test('invalid points, nested reviews and oversized values never reach a merged row', () => {
  for (const coordinates of [undefined, '0,0', [181, 0], [0, -91], [1], [1, '2']]) {
    const invalid = { ...coffee, geometry: { type: 'Point', coordinates } };
    assert.deepEqual(readStarred(file(coffee, invalid)).malformed, [2]);
  }
  const note = point({ ...coffee.properties, Location: [{ 'Business Name': 'Cafe', Rating: 5 }] });
  assert.throws(() => readStarred(file(coffee, note)), { code: 'not_stars' });
  const oversized = point({ ...coffee.properties, Title: 'A'.repeat(LIST_LIMITS.cell + 1) });
  const stars = readStarred(file(oversized, coffee));
  assert.deepEqual(stars.malformed, [1]);
  assert.equal(stars.rows[0].title, 'Coffee');
});

test('a CID under two different links in one review requires individual choices', () => {
  const rows = [
    url,
    'https://www.google.com/maps?cid=12345',
    'https://www.google.com/maps/place/A/data=!1s0x1:0x3039',
    'https://www.google.com/maps?cid=5'
  ].map((url, i) => ({ url, title: 'Place ' + i }));
  const outcomes = rows.map(() => ({ do: 'new' }));
  flagPossibleDuplicates(rows, outcomes);
  assert.deepEqual(
    rows.map((r, i) => withOutcome(r, outcomes[i]).ticked),
    [false, false, false, true]
  );
});
