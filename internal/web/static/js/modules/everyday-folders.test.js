import assert from 'node:assert/strict';
import test from 'node:test';
import { selectedReviews, setupLabel, setupResult, welcomeAllowed } from './everyday-folders.js';

test('an individual retry preserves additions, refuses a replacement and excludes unselected folders', () => {
  const existing = { key: 'documents', workspace_id: 'existing' };
  const added = { key: 'downloads', workspace_id: 'new', added: true };
  const selected = { downloads: 'original', desktop: 'old' };
  const partial = setupResult(
    [existing, added, { key: 'desktop', review: 'new', problem: 'Missing' }],
    selected
  );
  assert.deepEqual(partial.retry, { desktop: 'old' });
  const done = setupResult(
    [existing, { ...added, added: false }, { key: 'desktop', workspace_id: 'last', added: true }],
    partial.retry,
    partial.additions
  );
  assert.deepEqual(done.retry, {});
  assert.equal(done.summary, 'Added: Downloads, Desktop. Already connected: Documents.');
});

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
