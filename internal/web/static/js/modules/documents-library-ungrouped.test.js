import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canReviewSelection, matchingFolders } from './documents-library-ungrouped.js';

test('Ungrouped searches the whole listing, then intersects status without changing order', () => {
  const ungrouped = Array.from({ length: 1200 }, (_, i) => `Folder ${i}`);
  const data = {
    ungrouped,
    ungrouped_status: Object.fromEntries(ungrouped.map(name => [name, 'unchecked']))
  };
  data.ungrouped_status['Folder 1102'] = 'separate';
  data.ungrouped_status['Folder 1104'] = 'pending';
  data.ungrouped_status['Folder 1109'] = 'unmatched';
  assert.deepEqual(matchingFolders(data, '', ' FOLDER 110 '), [
    'Folder 110',
    ...ungrouped.slice(1100, 1110)
  ]);
  assert.deepEqual(matchingFolders(data, 'pending', '110'), ['Folder 1104']);
  assert.deepEqual(matchingFolders(data, 'separate', ''), ['Folder 1102']);
  assert.deepEqual(matchingFolders(data, 'unmatched', '1102'), []);
  assert.equal(matchingFolders(data, 'unchecked', '').length, 1197);
  assert.deepEqual(matchingFolders({}, '', ''), []);
});

test('manual review respects the count and UTF-8 byte budget without silently trimming names', () => {
  assert.equal(canReviewSelection(['One']), false);
  const names = Array.from({ length: 96 }, (_, i) => String(i).padStart(2, '0') + '文'.repeat(42));
  assert.equal(canReviewSelection(names), true);
  assert.equal(canReviewSelection([...names, 'a']), false);
  names[0] += 'a';
  assert.equal(canReviewSelection(names), false);
});
