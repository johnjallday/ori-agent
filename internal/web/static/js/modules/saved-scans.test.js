import test from 'node:test';
import assert from 'node:assert/strict';
import { savedOverlap, scanRef } from './saved-scans.js';
import { comparisonText } from './scan-matches.js';

test('only a complete, comparable set can say no changes', () => {
  const report = { comparison: {}, items: [{ change: 'unchanged' }] };
  assert.match(comparisonText(report), /^No changes/);
  for (const part of [
    { next: 12 },
    { offset: 12 },
    { limited: true },
    { items: [{ change: 'changed' }] },
    { comparison: { first: true } },
    { comparison: { incomplete: true } },
    { comparison: { revised: true } }
  ])
    assert.doesNotMatch(comparisonText({ ...report, ...part }), /^No changes/);
});

test('including a saved scan only sends its edit identity, not a question, proof or prior depth', () => {
  const scan = {
    id: 'abc',
    version: 'current',
    folders: ['documents', 'downloads'],
    question: 'private',
    contents: true,
    proof: 'old'
  };
  assert.deepEqual(scanRef(scan), { id: 'abc', version: 'current' });
  const docs = { key: 'documents', contents: false };
  assert.deepEqual(
    savedOverlap(scan, [
      docs,
      { key: 'desktop', contents: true },
      { key: 'downloads', problem: 'access changed' }
    ]),
    [docs]
  );
  assert.equal(docs.contents, false);
  assert.deepEqual(savedOverlap({ folders: ['chosen'] }, [{ key: 'chosen' }]), []);
});
