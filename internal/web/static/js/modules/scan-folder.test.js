import test from 'node:test';
import assert from 'node:assert/strict';
import { folderRequest } from './scan-folder.js';

test('one-time scan sends only the opaque choice, explicit depth and optional question', () => {
  const preview = {
    token: 'opaque',
    location: '/Volumes/Archive/Project',
    excluded: ['Private'],
    contents: 'yes',
    key: 'documents'
  };
  assert.deepEqual(folderRequest('scan-review', 'rev', preview), {
    action: 'scan-review',
    revision: 'rev',
    choice: { token: 'opaque', contents: false }
  });
  const criteria = { keywords: ['budget'] };
  assert.deepEqual(folderRequest('scan', 'rev', { ...preview, contents: true }, criteria), {
    action: 'scan',
    revision: 'rev',
    choice: { token: 'opaque', contents: true },
    criteria
  });
});
