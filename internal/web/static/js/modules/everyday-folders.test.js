import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedReviews, setupLabel, welcomeAllowed } from './everyday-folders.js';

test('only the fresh HQ welcome can take an empty personal conversation', () => {
  const fresh = { hq: 'hq', welcome: 'hq' };
  assert.ok(welcomeAllowed(fresh));
  for (const other of [
    { hq: '' },
    { welcome: 'previous' },
    { seen: true },
    { busy: true },
    { draft: 'hello' },
    { conversation: 'thread' },
    { hash: '#notes' },
    { search: '?panel=today' },
    { search: '?quest=show-folder' },
    { search: '?view=tree' },
    { search: '?workspace=123' }
  ])
    assert.equal(welcomeAllowed({ ...fresh, ...other }), false);
});

test('confirmation carries only checked, available review witnesses, never paths', () => {
  const rows = [
    { key: 'documents', workspace_id: 'mine', review: 'already' },
    { key: 'downloads', review: 'one', path: 'private' },
    { key: 'desktop', problem: 'missing' }
  ];
  assert.deepEqual(selectedReviews(rows, new Set(rows.map(row => row.key))), { downloads: 'one' });
  assert.deepEqual(selectedReviews(rows, new Set()), {});
  assert.equal(setupLabel(0), 'Set up 0 workspaces');
  assert.equal(setupLabel(1), 'Set up 1 workspace');
  assert.equal(setupLabel(3), 'Set up 3 workspaces');
});
