import assert from 'node:assert/strict';
import test from 'node:test';
import { suggestedMapping } from './workspace-app-files.js';

test('maps exact columns before aliases and does not reuse or invent an ID', () => {
  assert.deepEqual(
    suggestedMapping({
      targets: ['Name', 'Title', 'Source ID', 'Due date'],
      headers: ['Title', 'due_date', 'loan id']
    }),
    { Title: 0, 'Due date': 1, 'Source ID': 2 }
  );
});

test('remembered positions preserve deliberate omissions even for known headers', () => {
  const mapping = { Merchant: 1 };
  assert.equal(
    suggestedMapping({ mapping, headers: ['Merchant', 'Payee'], targets: ['Merchant'] }),
    mapping
  );
});
