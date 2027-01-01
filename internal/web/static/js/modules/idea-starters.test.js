import test from 'node:test';
import assert from 'node:assert/strict';
import { starterRows, starterCopy } from './idea-starters.js';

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
