// Tests for personal-hq-notes-review.js — the notes part of Build My HQ.
//   node --test internal/web/static/js/modules/personal-hq-notes-review.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIRST_ACTION_KEY,
  forgetFirstAction,
  hqFirstActionMatches,
  readFirstAction,
  rememberFirstAction,
  hqNotesOutcome
} from './personal-hq-notes-review.js';

test('build outcomes separate ready, pending, failed and stopped notes', () => {
  const ready = hqNotesOutcome({ status: 'ready', path: '/n/Second Brain', writable: true });
  assert.deepEqual([ready.canRetry, ready.writable], [false, true]);
  assert.match(ready.line, /Notes ready/);
  const vault = hqNotesOutcome({ status: 'ready', path: '/n/Vault', writable: false });
  assert.match(vault.line, /Notes connected/);
  const failed = hqNotesOutcome({ status: 'failed', message: 'Occupied.' });
  assert.deepEqual([failed.canRetry, failed.line], [true, 'Occupied.']);
  const stopped = hqNotesOutcome({ status: 'stopped', message: 'Another folder.' });
  assert.equal(stopped.canRetry, false, 'a source race is not retried blindly');
  assert.equal(hqNotesOutcome({ status: 'pending' }).canRetry, true);
  assert.equal(hqNotesOutcome(null).status, 'none');
});

test('first-action ownership requires a nonempty canonical identity, never missing equals missing', () => {
  for (const id of [undefined, null, '', '   ']) {
    assert.equal(hqFirstActionMatches(id, null, undefined), false);
    assert.equal(hqFirstActionMatches(id, { workspaceId: id }, id), false);
  }
  assert.equal(hqFirstActionMatches('hq-1', null, undefined), false, 'ordinary returning HQ');
  assert.equal(hqFirstActionMatches('hq-1', { workspaceId: 'hq-2' }, 'hq-2'), false);
  assert.equal(hqFirstActionMatches('hq-1', { workspaceId: 'hq-1' }), true);
  assert.equal(hqFirstActionMatches('hq-1', null, 'hq-1'), true, 'storage-free current intent');
});

test('the first-action record is per HQ, survives a reload, and is forgotten on leaving', () => {
  const data = new Map();
  const storage = {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key)
  };
  assert.equal(readFirstAction(storage), null);
  assert.equal(rememberFirstAction(storage, ''), false);
  assert.equal(rememberFirstAction(storage, 'hq-1'), true);
  assert.deepEqual(readFirstAction(storage), { workspaceId: 'hq-1' });
  forgetFirstAction(storage);
  assert.equal(readFirstAction(storage), null);
  data.set(FIRST_ACTION_KEY, '{junk');
  assert.equal(readFirstAction(storage), null);
  const throwing = {
    getItem() {
      throw new Error('denied');
    }
  };
  assert.equal(readFirstAction(throwing), null);
  assert.doesNotThrow(() => forgetFirstAction(throwing));
});
