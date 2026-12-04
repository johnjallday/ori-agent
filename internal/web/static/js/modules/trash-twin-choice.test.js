import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  findTrashTwin,
  restoredWorkspaceRoute,
  trashTwinCopy,
  trashTwinFromRefusal
} from './trash-twin-choice.js';

const now = new Date('2026-12-03T12:00:00Z');

test('the words for a workspace in the Trash name it, say when, and say the consequence', () => {
  const copy = trashTwinCopy(
    { name: 'Portfolio', kind: 'workspace', deleted_at: '2026-12-02T09:30:00Z' },
    { now }
  );
  assert.equal(copy.title, '“Portfolio” is in Trash');
  assert.match(
    copy.fact,
    /^You deleted it on .+\. It still has its notes, files and conversations\.$/
  );
  assert.equal(
    copy.consequence,
    'If you start fresh, the old Portfolio stays in Trash and can’t be brought back while this workspace uses its name.'
  );
});

test('an anchored workspace was removed from Ori, not moved to Trash', () => {
  const copy = trashTwinCopy(
    { name: 'Invoices', kind: 'workspace', deleted_at: '2026-12-02T09:30:00Z', anchored: true },
    { now }
  );
  assert.equal(copy.title, '“Invoices” was removed from Ori');
  assert.match(copy.fact, /Its folder is still on your Mac/);
  assert.doesNotMatch(`${copy.title} ${copy.fact} ${copy.consequence}`, /in Trash/);
});

test('a group is called a group, and an unknown date is left out', () => {
  const copy = trashTwinCopy({ name: 'Clients', kind: 'group' }, { now });
  assert.equal(copy.fact, 'It still has its notes, files and conversations.');
  assert.match(copy.consequence, /while this group uses its name/);
});

test('a deletion from another year shows the year', () => {
  const copy = trashTwinCopy({ name: 'Old', deleted_at: '2025-06-01T09:00:00Z' }, { now });
  assert.match(copy.fact, /2025/);
});

test('the check asks the server by name, kind and folder name', async () => {
  const calls = [];
  const fetcher = async url => {
    calls.push(url);
    return { ok: true, json: async () => ({ twin: { id: 'ws-1', name: 'Portfolio' } }) };
  };
  const twin = await findTrashTwin(
    { name: '  Portfolio ', kind: 'group', folderSlug: 'portfolio' },
    fetcher
  );
  assert.equal(twin.id, 'ws-1');
  assert.equal(
    calls[0],
    '/api/workspaces/trash-twin?name=Portfolio&kind=group&folder_slug=portfolio'
  );
});

test('a check that cannot be read sends the create as it is', async () => {
  assert.equal(
    await findTrashTwin({ name: 'Portfolio' }, async () => {
      throw new TypeError('offline');
    }),
    null
  );
  assert.equal(await findTrashTwin({ name: 'Portfolio' }, async () => ({ ok: false })), null);
  assert.equal(
    await findTrashTwin({ name: 'Portfolio' }, async () => ({
      ok: true,
      json: async () => ({ twin: null })
    })),
    null
  );
  assert.equal(await findTrashTwin({ name: '   ' }, async () => assert.fail('no request')), null);
});

test('a create refusal carries its twin', () => {
  assert.deepEqual(
    trashTwinFromRefusal({ conflict: { type: 'trash_twin', twin: { id: 'ws-1' } } }),
    { id: 'ws-1' }
  );
  assert.equal(trashTwinFromRefusal({ conflict: { type: 'folder_slug' } }), null);
  assert.equal(trashTwinFromRefusal(null), null);
});

test('a restored workspace opens by its folder name, or Home without one', () => {
  assert.equal(restoredWorkspaceRoute({ folderSlug: 'portfolio' }), '/workspaces/portfolio');
  assert.equal(restoredWorkspaceRoute({ folderSlug: '' }), '/');
  assert.equal(restoredWorkspaceRoute(null), '/');
});
