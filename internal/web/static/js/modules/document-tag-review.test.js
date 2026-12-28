import test from 'node:test';
import assert from 'node:assert/strict';
import {
  describeEdit,
  editFor,
  fileCount,
  tagGroups,
  leavePending
} from './document-tag-review.js';

test('overlapping groups count an original once and separate saved and pending tags', () => {
  const one = {
    path: 'a',
    version: 'first',
    tags: [
      { name: 'Music', state: 'pending' },
      { name: 'Receipt', state: 'pending' }
    ]
  };
  const two = { path: 'b', version: 'second', tags: [{ name: 'Music', state: 'saved' }] };
  assert.equal(tagGroups([one, two]).length, 3);
  const edits = [editFor(one, 'accept', 'Music'), editFor(one, 'rename', 'Receipt', 'Paid')];
  assert.equal(fileCount(edits), '1 file');
  assert.equal(describeEdit(edits[1]), 'Save “Paid” in place of “Receipt”');
  assert.equal(edits[1].version, 'first');
  assert.equal(fileCount([...edits, editFor(two, 'remove', 'Music')]), '2 files');
});

test('leaving checked suggestions pending unstages only their own decisions', () => {
  const file = { path: 'one', version: 'a' };
  const draft = [
    editFor(file, 'accept', 'Music'),
    editFor(file, 'rename', 'Audio', 'Production'),
    editFor({ path: 'two', version: 'b' }, 'dismiss', 'Music')
  ];
  assert.deepEqual(leavePending(draft, [{ file, tag: { name: 'Music' } }]), draft.slice(1));
});
