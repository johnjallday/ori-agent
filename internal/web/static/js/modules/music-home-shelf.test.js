import test from 'node:test';
import assert from 'node:assert/strict';
import { coverageLine } from './music-home-shelf.js';
import { ProjectLibraryPanel, songRowAction } from './project-library.js';

test('a shelf without full coverage does not call its folder empty', () => {
  assert.match(coverageLine({ initialized: false }), /come back/);
  for (const scan of [null, { status: 'partial' }, { status: 'complete', scope: 'Albums' }]) {
    assert.match(
      coverageLine({ initialized: true, roots: [{ last_scan: scan }] }),
      /Partial listing/
    );
  }
});

test('the shelf offers setup only for supported rows and opens the linked workspace, not a DAW', () => {
  const options = { shelf: true, readOnly: false };
  const song = {
    id: 'album-1',
    can_open: true,
    connection: 'catalog_only',
    last_observed_availability: 'available'
  };
  assert.equal(songRowAction(song, options).label, 'Set up workspace');
  assert.equal(songRowAction({ ...song, can_open: false }, options), null);
  assert.equal(
    songRowAction({ ...song, last_observed_availability: 'unavailable' }, options),
    null
  );
  const linked = { ...song, connection: 'connected', workspace_id: 'child' };
  assert.deepEqual(songRowAction(linked, { shelf: true, readOnly: true }), {
    kind: 'workspace',
    label: 'Open workspace'
  });
});

test('clicks dispatch one exact entry to the existing review or verified workspace link', async () => {
  const calls = [];
  const panel = {
    rowActionOptions: () => ({ shelf: true, readOnly: false }),
    hideTagAsk() {},
    openSetupSheet: (_, id) => calls.push(['review', id]),
    openLinkedWorkspace: (_, id, child) => calls.push(['open', id, child])
  };
  const row = {
    id: 'song',
    can_open: true,
    connection: 'catalog_only',
    last_observed_availability: 'available'
  };
  await ProjectLibraryPanel.prototype.runRowAction.call(panel, row);
  await ProjectLibraryPanel.prototype.runRowAction.call(panel, {
    ...row,
    connection: 'connected',
    workspace_id: 'child'
  });
  assert.deepEqual(calls, [
    ['review', 'song'],
    ['open', 'song', 'child']
  ]);
});
