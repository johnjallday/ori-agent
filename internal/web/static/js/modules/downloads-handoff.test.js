import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadActions, movedOne } from './downloads-handoff.js';

const row = { label: 'notes.pdf', meta: { path: 'notes.pdf' } };

test('Mailroom offers linked moves and tickets without querying a saved scan', () => {
  const actions = downloadActions({
    anchored: true,
    slug: 'downloads',
    workspaceId: 'ws',
    request: () => assert.fail('background request'),
    button: label => label
  });
  const labels = [];
  const match = { name: 'Reports' };
  const panel = { append: label => labels.push(label) };
  const file = { ...row, meta: { ...row.meta, ticket: 'ticket' } };
  actions.suggested({ row: file, match }, panel);
  actions.folders({ row: file, match }, panel, [match]);
  actions.ticketButton(file, panel);
  assert.deepEqual(labels, ['Review move to Reports', 'Create ticket']);
  assert.equal(actions.ticketAction(row), null);
  assert.equal(actions.filingHistory, undefined);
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
