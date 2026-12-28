import test from 'node:test';
import assert from 'node:assert/strict';
import { listedFiles, matchingRows, tagLabel } from './file-tags.js';
test('file tag controls only attach to matching originals under the exact Documents link', () => {
  const row = {
    kind: 'linkedFile',
    workspaceId: 'docs',
    meta: { dirId: 'root', path: 'Filed/Example.txt' }
  };
  const rows = [
    row,
    { ...row, kind: 'file' },
    { ...row, workspaceId: 'other' },
    { ...row, meta: { ...row.meta, project: true } },
    { ...row, meta: { ...row.meta, dirId: 'other' } }
  ];
  assert.deepEqual(matchingRows(rows, 'docs', 'root'), [row]);
  assert.equal(tagLabel({ name: 'Travel', state: 'saved' }), '✓ Travel');
  assert.equal(tagLabel({ name: 'Travel', state: 'pending' }), 'Suggested · Travel');
});

test('a new version at the same path cannot supply tag controls for a stale preview or bulk edit', () => {
  const rows = [{ meta: { path: 'manual.txt', fileStamp: 'listed' } }];
  const file = { path: 'manual.txt', file_stamp: 'listed' };
  assert.deepEqual(listedFiles(rows, [file]), [file]);
  assert.deepEqual(listedFiles(rows, [{ ...file, file_stamp: 'replacement' }]), []);
  assert.deepEqual(listedFiles([{ meta: { path: file.path } }], [file]), []);
});
