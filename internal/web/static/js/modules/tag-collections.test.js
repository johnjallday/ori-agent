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

import { describeHome, orderedMembers } from './tag-collection-home.js';
test('home dates sort independently and overlap ignores nonmembers', () => {
  const c = {
    id: 'c',
    tags: ['Music'],
    members: ['receipt', 'manual'],
    joined: { receipt: 10, manual: 20 },
    pins: ['extra', 'manual']
  };
  const view = {
    files: files.map((f, i) => ({ ...f, modified: 10 - i })),
    collections: [c, { id: 'other', members: ['receipt', 'extra'] }]
  };
  const report = describeHome(view, c);
  assert.equal(report.folders, 2);
  assert.equal(report.overlaps[0].count, 1);
  assert.deepEqual(
    report.related.map(([tag]) => tag),
    ['Finance', 'Receipts', 'Manuals']
  );
  assert.equal(orderedMembers(report.members, c, 'Recently added')[0].version, 'manual');
  assert.equal(orderedMembers(report.members, c, 'Recently modified')[0].version, 'receipt');
  assert.deepEqual(
    orderedMembers(report.members, c, 'Pinned').map(f => f.version),
    ['manual']
  );
});

import { filterMembers } from './tag-collection-home.js';
import { listedOriginal } from './tag-collection-original.js';
test('temporary terms and additional tags constrain passage matches too', () => {
  assert.deepEqual(filterMembers(files, ['Finance'], 'filed/'), [files[0]]);
  assert.deepEqual(filterMembers(files, ['Finance'], 'license', { receipt: {}, manual: {} }), [
    files[0]
  ]);
  assert.deepEqual(filterMembers(files, [], 'MANUAL'), [files[1]]);
});
test('Files must freshly list the exact original in the authorized link', () => {
  const original = { path: 'Filed/X', file_stamp: 'seen' };
  const row = {
    kind: 'linkedFile',
    workspaceId: 'docs',
    meta: { dirId: 'dir', path: 'Filed/X', fileStamp: 'seen' }
  };
  assert.equal(listedOriginal([row], original, 'dir', 'docs'), row);
  assert.equal(listedOriginal([row], original, 'other', 'docs'), undefined);
  assert.equal(listedOriginal([row], { ...original, file_stamp: 'new' }, 'dir', 'docs'), undefined);
});

import { membershipChanges } from './tag-collection-maintenance.js';
test('the rule preview shows exact gains and losses with manual choices applied', () => {
  const preview = matchesRule(files, { tags: ['Manuals'], exceptions: { extra: 'include' } });
  const { gained, lost } = membershipChanges(files, ['receipt', 'extra'], preview);
  assert.deepEqual(gained, [files[1]]);
  assert.deepEqual(lost, [files[0]]);
});
