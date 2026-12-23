import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inSet, openIn, pickFrom, setsOf } from './my-places-pick.js';

const place = (id, more = {}) => ({
  id,
  name: id,
  area: '',
  visited: false,
  want_to_go: false,
  favorite: false,
  collections: [],
  ...more
});
const weekend = { id: 'w', name: 'Weekend' };
const all = { kind: 'all', key: '' };

test('an area is offered once whatever its letter case, as it was typed', () => {
  const { areas, collections } = setsOf([
    place('a', { area: 'Ueno' }),
    place('b', { area: 'UENO' }),
    place('c', { area: 'Ｕｅｎｏ' }),
    place('d', { area: 'Aoyama', collections: [weekend] }),
    place('e', { collections: [weekend, { id: 'c', name: 'Coffee' }] })
  ]);
  assert.deepEqual(
    areas.map(set => set.name),
    ['Aoyama', 'Ueno']
  );
  assert.deepEqual(
    collections.map(set => [set.key, set.name]),
    [
      ['c', 'Coffee'],
      ['w', 'Weekend']
    ]
  );
  assert.deepEqual(setsOf([place('a')]), { areas: [], collections: [] });
});

test('only places in the set that are not marked Visited can come up', () => {
  const places = [
    place('a', { area: 'Ueno', collections: [weekend] }),
    place('b', { area: 'ueno', visited: true, collections: [weekend] }),
    place('c', { area: 'UENO', want_to_go: true, favorite: true }),
    place('d', { area: 'Ueno Park' })
  ];
  const ids = set => openIn(places, set).map(p => p.id);
  assert.deepEqual(ids({ kind: 'area', key: 'ueno' }), ['a', 'c']);
  assert.deepEqual(ids({ kind: 'collection', key: 'w' }), ['a']);
  assert.deepEqual(ids(all), ['a', 'c', 'd']);
  assert.equal(inSet(places[1], { kind: 'collection', key: 'w' }), true);
  // An area and a collection of the same name are two sets.
  assert.deepEqual(ids({ kind: 'collection', key: 'ueno' }), []);
});

test('every place is as likely as the next, marks or not', () => {
  const open = [
    place('a'),
    place('b', { want_to_go: true, favorite: true }),
    place('c', { favorite: true })
  ];
  const drawn = new Map();
  const steps = 300;
  for (let i = 0; i < steps; i++) {
    const { id } = pickFrom(open, '', () => i / steps);
    drawn.set(id, (drawn.get(id) || 0) + 1);
  }
  assert.deepEqual(Object.fromEntries(drawn), { a: 100, b: 100, c: 100 });
});

test('the last one comes up again only when there is no other', () => {
  const two = [place('a'), place('b')];
  let last = '';
  const seen = [];
  for (let i = 0; i < 6; i++) seen.push((last = pickFrom(two, last).id));
  assert.deepEqual(seen.slice(2), seen.slice(0, 4));
  assert.notEqual(seen[0], seen[1]);
  assert.equal(pickFrom([place('a')], 'a').id, 'a');
  assert.equal(pickFrom([], 'a'), null);
  // A last one that is not in this set leaves nothing out.
  const chances = new Set([0, 0.5, 0.99].map(at => pickFrom(two, 'z', () => at).id));
  assert.equal(chances.size, 2);
});
