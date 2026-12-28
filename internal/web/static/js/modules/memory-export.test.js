import assert from 'node:assert/strict';
import test from 'node:test';
import { exportChoices } from './memory-export.js';

test('only approved HQ wordings with current references can be selected', () => {
  const good = {
    id: 'a',
    version: 1,
    revision_id: 'r',
    text: 'Lisbon',
    state: 'approved',
    scope: 'personal_hq'
  };
  const excluded = [
    { scope: 'global_profile' },
    { scope: 'workspace' },
    { scope: '' },
    { state: 'needs_review' },
    { state: 'candidate' },
    { review_unavailable: 'operation_pending' },
    { revision_id: '' },
    { source_kind: 'file_janitor' }
  ];
  assert.deepEqual(exportChoices([good, ...excluded.map(change => ({ ...good, ...change }))]), [
    good
  ]);
  assert.deepEqual(exportChoices([]), []);
  assert.throws(() => exportChoices(null));
});
