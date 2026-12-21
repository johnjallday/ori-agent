import test from 'node:test';
import assert from 'node:assert/strict';
import { interpret } from './scan-question.js';
import { scanRequest } from './file-scanner.js';

test('preview separates ambiguous years, document types, identifiers and terms locally', () => {
  assert.deepEqual(interpret('Find invoices related to my 2025 taxes.'), {
    types: ['invoice'],
    identifiers: [],
    keywords: ['tax'],
    dates: ['2025']
  });
  assert.deepEqual(interpret('Receipts or contracts for Acme AC-413 on 2025-02-28'), {
    types: ['receipt', 'contract'],
    identifiers: ['ac-413'],
    keywords: ['acme'],
    dates: ['2025-02-28']
  });
});

test('the scan receives edited criteria and explicit depths, not the draft', () => {
  const criteria = { ...interpret('Invoices for 2025'), date_mode: 'tax' };
  const request = scanRequest('r', [{ key: 'documents', proof: 'p', contents: false }], criteria);
  assert.deepEqual(request.criteria, criteria);
  assert.equal(request.selected[0].contents, false);
  assert.equal('criteria' in scanRequest('r', []), false);
});
