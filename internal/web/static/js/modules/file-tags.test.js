import test from 'node:test';
import assert from 'node:assert/strict';
import { matchingRows, tagLabel } from './file-tags.js';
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
