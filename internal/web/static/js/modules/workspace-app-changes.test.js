import test from 'node:test';
import assert from 'node:assert/strict';
import { proposal } from './workspace-app-changes.js';

const s = {
  active: { statements: true, transactions: true },
  records: [
    {
      id: 'pine',
      parent: 'a',
      values: { Account: 'Pine', Period: '2030-05', Balance: '120.00' },
      evidence: {},
      manual: [{ id: 'g', merchant: 'Store', cents: 2475 }]
    },
    { id: 'missing', values: { Account: 'Maple', Balance: '' }, evidence: {} }
  ],
  facts: { pine: { postings: [{ ref: 'x', status: 'Pending' }] } }
};
test('manual proposals need an explicit statement, never infer postings, and never mutate input', () => {
  const before = structuredClone(s);
  const draft = proposal(s, 'Add a $42 grocery transaction', {});
  assert.equal(draft.mode, 'expense');
  assert.equal(draft.parent, '');
  assert.equal(draft.parents.length, 1);
  assert.equal(draft.values.amount, '42');
  const selected = { selected: 'pine' };
  const edit = proposal(s, 'Categorize as Groceries', selected);
  assert.equal(edit.options.length, 1);
  assert.equal(edit.options[0].values.amount, '24.75');
  assert.equal(edit.options[0].values.category, 'Groceries');
  assert.equal(edit.options[0].id, 'g');
  assert.deepEqual(s, before);
  assert.match(proposal(s, 'Mark this reviewed', { selected: 'missing' }).message, /missing/);
  assert.match(
    proposal({ ...s, active: { statements: true } }, 'Add a $42 grocery transaction', {}).message,
    /linked transactions/
  );
});
test('a change requires one current record and an existing field', () => {
  const state = {
    active: { collection: 'Projects', fields: [{ name: 'Status', kind: 'text' }] },
    records: [
      { id: 'one', values: { Status: 'Mixing' } },
      { id: 'two', values: { Status: 'Mixing' } }
    ]
  };
  assert.match(
    proposal(state, 'Change status to mastering', { ids: ['one', 'two'] }).message,
    /Select/
  );
  const update = proposal(state, 'Change its status to mastering', { selected: 'two' });
  assert.equal(update.values.Status, 'Mastering');
  assert.equal(update.id, 'two');
  assert.equal(state.records[1].values.Status, 'Mixing');
  assert.match(proposal(state, 'Mark that returned', { selected: 'one' }).message, /Design/);
  assert.equal(proposal(state, 'Confirm', {}), null);
  assert.match(proposal(state, 'Add a $42 expense', {}).message, /does not support/);
});
