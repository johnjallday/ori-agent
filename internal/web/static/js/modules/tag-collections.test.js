import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchesRule, subjects } from './tag-collections.js';
const files = [
  { path: 'Filed/Scan.pdf', version: 'receipt', tags: ['Music', 'Music', 'Finance', 'Receipts'] },
  { path: 'Studio/Manual.pdf', version: 'manual', tags: ['Manuals', 'Music'] },
  { path: 'Other.txt', version: 'extra', tags: [] }
];
test('suggest distinct repeated matches and one starter without flooding the shelf', () => {
  assert.deepEqual(subjects({ files, collections: [] }), [
    { name: 'Music', count: 2, examples: ['Filed/Scan.pdf', 'Studio/Manual.pdf'] },
    { name: 'Finance', count: 1, examples: ['Filed/Scan.pdf'] }
  ]);
  assert.deepEqual(
    subjects({ files, collections: [{ tags: ['Finance'] }], dismissed: ['Music', 'Receipts'] }),
    [{ name: 'Manuals', count: 1, examples: ['Studio/Manual.pdf'] }]
  );
  assert.deepEqual(subjects({ files: [], collections: [] }), []);
});
test('combined previews count a file once and preserve exceptions', () => {
  const rule = { tags: ['Music', 'Receipts'] };
  assert.deepEqual(matchesRule(files, rule), [files[0]]);
  assert.deepEqual(matchesRule(files, { ...rule, any: true }), files.slice(0, 2));
  assert.deepEqual(
    matchesRule(files, { ...rule, exceptions: { receipt: 'exclude', extra: 'include' } }),
    [files[2]]
  );
  assert.deepEqual(matchesRule(files, { tags: [] }), []);
});

import { coverFor, ruleLabel } from './tag-collections.js';
test('shelves identify a subject and explain all versus any', () => {
  const rule = { name: 'Production', tags: ['Music', 'Receipts'] };
  assert.notEqual(coverFor(rule)[0], coverFor({ name: 'Finance', tags: [] })[0]);
  assert.equal(ruleLabel(rule), 'All of · Music, Receipts');
  assert.equal(ruleLabel({ ...rule, any: true }), 'Any of · Music, Receipts');
});
