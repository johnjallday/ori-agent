import test from 'node:test';
import assert from 'node:assert/strict';
import { canDrop, moveLines, movePlace, movesAsFolder } from './workspace-files-actions.js';
import { groupRow, songRow } from './workspace-files-songs.js';

// home-songs-move C16: a song's row moves its folder from the place it was
// found in its linked folder; a group whose folder is listed takes it.
const song = (overrides = {}) =>
  songRow('home', {
    entry_id: 'e-1',
    name: 'Night Drive',
    connection: 'connected',
    workspace_id: 'song-ws',
    state: 'available',
    place: { workspace_id: 'song-ws', dir_id: 'song-ref', path: '' },
    move: { workspace_id: 'station', dir_id: 'anchor', path: 'Albums/Night Drive' },
    move_selection: 'token',
    values: { entry_id: 'e-1' },
    ...overrides
  });

const group = (id, path, selection = 'dest') =>
  groupRow('home', {
    id,
    label: path.split('/').at(-1),
    folder_label: 'Music',
    folder: { workspace_id: 'station', dir_id: 'anchor', path },
    destination_selection: selection
  });

test('a song row moves from its place in its linked folder, and a group takes it', () => {
  const row = { ...song(), parent: 'home/s/songs/g/albums' };
  assert.deepEqual(movePlace(row), {
    workspaceId: 'station',
    dirId: 'anchor',
    path: 'Albums/Night Drive'
  });
  assert.equal(movesAsFolder(row), true);
  const singles = group('singles', 'Singles');
  const dest = {
    ...singles.drop,
    id: singles.id,
    destinationSelection: singles.drop.meta.destinationSelection
  };
  assert.equal(canDrop([row], dest), true);
  // Its own group's folder: already there.
  const albums = group('albums', 'Albums');
  assert.equal(
    canDrop([row], { ...albums.drop, id: 'elsewhere', destinationSelection: 'dest' }),
    false
  );
  // Another linked folder: never.
  assert.equal(canDrop([row], { ...dest, workspaceId: 'other-station' }), false);
  // Into itself: never.
  assert.equal(
    canDrop([row], { ...dest, meta: { ...dest.meta, path: 'Albums/Night Drive/Stems' } }),
    false
  );
});

test('a song that is away, or on a Home that cannot record a move, offers no move', () => {
  assert.equal(song({ state: 'unavailable' }).meta.moveSelection, undefined);
  assert.equal(song({ move: undefined, move_selection: undefined }).meta.moveSelection, undefined);
  assert.equal(song({ move_selection: '' }).move, undefined);
  const heading = groupRow('home', { id: 'g', label: 'Albums' });
  assert.equal(heading.drop, undefined, 'a group with no listed folder takes nothing');
  assert.equal(heading.meta.moveSelection, undefined, 'a group is never dragged');
});

test('the confirmation says what the move takes, in the Home’s words', () => {
  assert.deepEqual(moveLines({ songs: [] }), []);
  const words = { noun: 'song', nouns: 'songs', app: 'StudioApp' };
  assert.deepEqual(moveLines({ songs: [{ name: 'Night Drive', set_up: true }] }, words), [
    '“Night Drive” moves with its folder and keeps what Ori knows about it.',
    'Close “Night Drive” in StudioApp first, or it may be saved back to the old place.'
  ]);
  const lines = moveLines(
    {
      home: 'Ori Music Demo',
      unrecorded: true,
      songs: [
        { name: 'A', set_up: true },
        { name: 'B', leaves_list: true },
        { name: 'C', set_up: true }
      ]
    },
    words
  );
  assert.equal(lines[0], '3 songs move with it and keep what Ori knows about them.');
  assert.equal(
    lines[1],
    'Close “A” and “C” in StudioApp first, or they may be saved back to the old place.'
  );
  assert.match(
    lines[2],
    /^“B” will leave the list there: Ori Music Demo’s choices leave that folder out\. Undo brings it back\.$/
  );
  assert.match(
    lines[3],
    /^Ori Music Demo cannot record moves right now, so these songs show as not found/
  );
  // Without the Home's words Ori names no noun or application of its own.
  assert.deepEqual(
    moveLines({ songs: [{ name: 'X', set_up: true }] }).at(-1),
    'Close “X” first, or it may be saved back to the old place.'
  );
});
