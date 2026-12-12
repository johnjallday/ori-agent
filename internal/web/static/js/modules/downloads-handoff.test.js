import test from 'node:test';
import assert from 'node:assert/strict';
import { filingMatch, sentOne, singleSend, movedOne } from './downloads-handoff.js';

const row = {
  label: 'Client notes.pdf',
  meta: { path: 'Client notes.pdf', size: 104, modified: '2026-11-24T12:30:47.367Z' }
};
const file = {
  name: row.label,
  id: 'one',
  category: 'documents',
  state: 'pending',
  size: 104,
  modified_at: '2026-11-24T12:30:47Z'
};
const route = {
  connection_id: 'route',
  receiver_workspace_id: 'to',
  receiver_name: 'Studio',
  kinds: ['documents']
};
const batch = { batch: { id: 'batch' }, candidates: [file] };
const picture = {
  batch_id: 'batch',
  revision: 'group1',
  draft_revision: 'draft1',
  leaving: [route]
};
const draft = { batch_id: 'batch', group_revision: 'group1', revision: 'draft1', state: 'default' };

test('one saved, matching candidate and connection carry the reviewed pair of revisions', () => {
  assert.deepEqual(filingMatch(row, batch, picture, draft), {
    file,
    route,
    binding: { revision: 'draft1', groupRevision: 'group1' }
  });
  for (const alternative of [
    { ...file, state: 'declined' },
    { ...file, decision: 'trash' },
    { ...file, needs_review: true },
    { ...file, size: 0 },
    { ...file, name: 'Other.pdf' },
    { ...file, modified_at: '2026-11-24T12:30:48Z' }
  ])
    assert.equal(filingMatch(row, { ...batch, candidates: [alternative] }, picture, draft), null);
  assert.equal(filingMatch(row, { ...batch, candidates: [file, file] }, picture, draft), null);
});

test('stale or ambiguous plans do not offer a send', () => {
  for (const different of [
    { revision: 'new' },
    { draft_revision: 'new' },
    { batch_id: 'other' },
    { leaving: [] },
    { leaving: [route, route] }
  ])
    assert.equal(filingMatch(row, batch, { ...picture, ...different }, draft), null);
  for (const different of [
    { state: 'changed' },
    { batch_id: 'other' },
    { choices: [{ candidate_id: file.id, operation: 'trash' }] }
  ])
    assert.equal(filingMatch(row, batch, picture, { ...draft, ...different }), null);
});

test('the receipt must verify exactly one applied send for this file', () => {
  const result = { candidate_id: file.id, name: file.name, operation: 'send', result: 'applied' };
  const receipt = { filing_id: 'id', sent: 1, filed: 1, trashed: 0, outcomes: [result] };
  assert.equal(sentOne(receipt, file), true);
  for (const mismatch of [
    { filing_id: '' },
    { sent: 0 },
    { interrupted: true },
    { stale: 1 },
    { outcomes: [result, result] }
  ])
    assert.equal(sentOne({ ...receipt, ...mismatch }, file), false);
  for (const mismatch of [
    { candidate_id: 'two' },
    { name: 'Other' },
    { operation: 'file' },
    { result: 'stale' }
  ])
    assert.equal(sentOne({ ...receipt, outcomes: [{ ...result, ...mismatch }] }, file), false);
  assert.equal(singleSend({ ...receipt, state: 'done' }), true);
  assert.equal(singleSend({ ...receipt, state: 'done', filed: 2 }), false);
  assert.equal(singleSend({ ...receipt, state: 'running' }), false);
});

test('only a successful single move of the reviewed file earns a receipt', () => {
  const result = { name: row.label, path: row.meta.path, result: 'moved' };
  const receipt = { move_id: 'move', total: 1, moved: 1, outcomes: [result] };
  assert.equal(movedOne(receipt, row), true);
  for (const mismatch of [
    { move_id: '' },
    { total: 2 },
    { moved: 0 },
    { outcomes: [] },
    { outcomes: [result, result] }
  ])
    assert.equal(movedOne({ ...receipt, ...mismatch }, row), false);
  for (const mismatch of [{ name: 'Other' }, { path: 'nested/' + row.label }, { result: 'stayed' }])
    assert.equal(movedOne({ ...receipt, outcomes: [{ ...result, ...mismatch }] }, row), false);
});
