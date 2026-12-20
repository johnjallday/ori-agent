import test from 'node:test';
import assert from 'node:assert/strict';
import { referenceSummary } from './away-references.js';

test('a private count is not a project count or a claim about unread files', () => {
  const empty = { approved: true, count: 0 };
  assert.equal(referenceSummary(empty), 'No current references found.');
  assert.match(referenceSummary({ ...empty, incomplete: true }), /Incomplete review/);
  assert.match(referenceSummary({ ...empty, approved: false }), /No text approved/);
  assert.equal(referenceSummary({ ...empty, count: 1 }), '1 current reference');
  assert.equal(referenceSummary({ ...empty, count: 2 }), '2 current references');
});
