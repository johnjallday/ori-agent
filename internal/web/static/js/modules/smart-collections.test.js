import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionStatus } from './smart-collections.js';

test('collection distinguishes absent, empty, interrupted and hidden results', () => {
  const collection = { source: { folders: ['documents'] } };
  const view = { collection, folders: [{}], matches: {} };
  assert.match(collectionStatus(view), /Not run/);
  collection.ended = '2026-01-01';
  assert.match(collectionStatus(view), /No matches/);
  collection.outcome = 'interrupted';
  assert.match(collectionStatus(view), /interrupted/);
  view.matches.limited = true;
  assert.match(collectionStatus(view), /interrupted.*hidden/);
  view.folders[0].problem = 'lost';
  assert.match(collectionStatus(view), /unavailable/);
});
