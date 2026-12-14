import test from 'node:test';
import assert from 'node:assert/strict';
import { batchItems, receiptText } from './downloads-batch.js';

const row = { meta: { path: 'one.pdf', moveSelection: 's' } };

test('an unticked suggestion stays pending; only an explicit tick creates a folder', () => {
  const d = { into: 'a', folder: '', selection: 'root', new_folder: 'Trip' };
  const choices = new Map([[row, d]]);
  assert.deepEqual(batchItems([row], choices, new Set([{ ...d }])), [
    { path: 'one.pdf', selection: 's', decision: 'later' }
  ]);
  assert.deepEqual(batchItems([row], choices, new Set([d])), [
    {
      path: 'one.pdf',
      selection: 's',
      decision: 'move',
      into: 'a',
      folder: '',
      destination: 'root',
      new_folder: 'Trip',
      create: true
    }
  ]);
  choices.set(row, 'trash');
  assert.deepEqual(batchItems([row], choices, new Set([d])), [
    { path: 'one.pdf', selection: 's', decision: 'trash' }
  ]);
});

test('only confirmed outcomes not returned by Undo contribute to receipt totals', () => {
  const outcomes = ['moved', 'kept', 'trashed', 'failed', 'later', 'unconfirmed'].map(result => ({
    result
  }));
  outcomes.push({ result: 'moved', undo: 'back' }, { result: 'trashed', undo: 'File changed' });
  assert.equal(receiptText({ outcomes }), '1 moved · 1 kept · 2 trashed');
});
