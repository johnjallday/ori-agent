import { test } from 'node:test';
import assert from 'node:assert/strict';

import { readRestoreResult, showRestoreManagerNote } from './workspace-restore-result.js';

function jsonResponse(body) {
  return { json: async () => body };
}

test('a restore whose manager came back has nothing extra to say', async () => {
  const result = await readRestoreResult(jsonResponse({ success: true, manager_returned: true }));
  assert.equal(result.managerMessage, '');
});

test('a restore whose manager could not come back carries the plain sentence', async () => {
  const result = await readRestoreResult(
    jsonResponse({
      success: true,
      manager_returned: false,
      manager_message: 'Its manager could not be brought back. Set up a Manager to work here again.'
    })
  );
  assert.equal(
    result.managerMessage,
    'Its manager could not be brought back. Set up a Manager to work here again.'
  );
});

test('an unreadable body is not an error', async () => {
  const result = await readRestoreResult({
    json: async () => {
      throw new SyntaxError('empty');
    }
  });
  assert.equal(result.managerMessage, '');
});

test('the note is shown as a warning naming the workspace', () => {
  const shown = [];
  globalThis.window = {
    Toast: { warning: (message, options) => shown.push({ message, options }) }
  };
  try {
    showRestoreManagerNote('Portfolio', {
      managerMessage: 'Its manager could not be brought back.'
    });
    showRestoreManagerNote('Portfolio', { managerMessage: '' });
  } finally {
    delete globalThis.window;
  }
  assert.deepEqual(shown, [
    {
      message: 'Its manager could not be brought back.',
      options: { title: 'Restored "Portfolio"' }
    }
  ]);
});
