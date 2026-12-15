import test from 'node:test';
import assert from 'node:assert/strict';
import { fictionalRows, visibleSections } from './workspace-app-preview.js';

test('layout keeps hidden positions and supports a dashboard alongside the list', () => {
  assert.deepEqual(visibleSections({}), ['entry', 'summary', 'list']);
  const design = { order: ['dashboard', 'list', 'entry', 'summary'], dashboard: true };
  assert.deepEqual(visibleSections({ ...design, hide_entry: true }), [
    'dashboard',
    'list',
    'summary'
  ]);
  assert.deepEqual(visibleSections(design), design.order);
});

test('examples follow the brief and ordering without using records', () => {
  const design = {
    statements: true,
    fields: [
      { name: 'Account', kind: 'text' },
      { name: 'Reviewed', kind: 'check' }
    ]
  };
  const brief = { scope: [{ name: 'Credit cards', count: 4 }] };
  const original = fictionalRows(design, brief);
  assert.equal(original.length, 4);
  assert.deepEqual(original[0], { Account: 'Card 1', Reviewed: 'Yes' });
  const sorted = fictionalRows({ ...design, pending_first: true }, brief);
  assert.deepEqual(
    sorted.map(row => row.Account),
    ['Card 2', 'Card 3', 'Card 1', 'Card 4']
  );
  brief.scope[0].count = 1;
  assert.equal(fictionalRows(design, brief).length, 1);
});
