import test from 'node:test';
import assert from 'node:assert/strict';
import { starterRows, starterCopy, savedForCategory } from './idea-starters.js';

const rows = (category, confirmed = false) =>
  ['manage', 'improve', 'create'].map(kind => ({ kind, category, confirmed }));
test('general starters work before discovery and inferred interests require selection', () => {
  const items = [...rows(), ...rows('Software')];
  assert.deepEqual(starterRows(items), rows());
  assert.deepEqual(starterRows(items, 'Software'), rows('Software'));
  assert.deepEqual(starterRows([...items, ...rows('Writing', true)]), rows('Writing', true));
  assert.match(starterCopy(items[3]).why, /suggested locally/);
  for (const item of items) assert.ok(starterCopy(item).tip);
});
test('music alone and inferred production never assume a recording goal', () => {
  for (const item of [...rows('Music', true), ...rows('Music Production')]) {
    assert.doesNotMatch(JSON.stringify(starterCopy(item).tip), /session|mix|export/);
  }
  assert.match(starterCopy(rows('Music Production', true)[1]).tip, /mix/);
});

test('Saved filters by category including each supporting project look', () => {
  const project = {
    saved: true,
    category: 'Software',
    project: { categories: ['Software', 'Software Development'] }
  };
  const music = { saved: true, category: 'Music Production', music: 'ready' };
  const other = { category: 'Music Production' };
  const all = [project, music, other];
  assert.deepEqual(savedForCategory(all), [project, music]);
  assert.deepEqual(savedForCategory(all, 'Software Development'), [project]);
  assert.deepEqual(savedForCategory(all, 'Music Production'), [music]);
  assert.deepEqual(savedForCategory(all, 'Music'), []);
});
