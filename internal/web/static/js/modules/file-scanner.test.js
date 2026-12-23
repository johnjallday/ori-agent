import test from 'node:test';
import assert from 'node:assert/strict';
import { scanRequest } from './file-scanner.js';

test('a scan sends only offered identities and explicit reading depths', () => {
  assert.deepEqual(
    scanRequest('current', [
      { key: 'documents', proof: 'a', path: '/', share: 'name', contents: 'true' },
      { key: 'downloads', proof: 'b', contents: true, workspace: 'mail' }
    ]),
    {
      action: 'scan',
      revision: 'current',
      selected: [
        { key: 'documents', proof: 'a', contents: false },
        { key: 'downloads', proof: 'b', contents: true }
      ]
    }
  );
});
