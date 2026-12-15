import test from 'node:test';
import assert from 'node:assert/strict';
import {
  groupRow,
  readSongsPage,
  songAway,
  songMark,
  songRow,
  songsHeading
} from './workspace-files-songs.js';

// A1: the heading is the Home's own plural noun, else "Projects"; Ori's code
// names none.
test('the songs heading is the Home’s plural noun, else Projects', () => {
  assert.equal(songsHeading({ words: { noun_plural: 'Songs' } }), 'Songs');
  assert.equal(songsHeading({ words: { noun_plural: '  ' } }), 'Projects');
  assert.equal(songsHeading(null), 'Projects');
});

// A page read names only the sort, group and cursor, and fails as an error
// with its status so a stale page can be read again from the top.
test('a page read asks for one level in one sort', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    return new Response(JSON.stringify({ items: [{ song: { entry_id: 'e' } }], total: 3 }));
  };
  const page = await readSongsPage(
    'home id',
    { sort: { column: 'tempo_bpm', direction: 'desc' }, group: 'g', cursor: 'c' },
    fetchImpl
  );
  assert.equal(
    urls[0],
    '/api/workspaces/home%20id/assistant-program/files-songs?sort=tempo_bpm&direction=desc&group=g&cursor=c'
  );
  assert.deepEqual(page, { items: [{ song: { entry_id: 'e' } }], next: '', total: 3 });
  await assert.rejects(
    readSongsPage('home', {}, async () => new Response('{}', { status: 409 })),
    error => error.status === 409
  );
});

// A song that is one project folder of several side by side is one row: no
// place to list (never inside its project, never its shared folder), no move.
test('a side-by-side song is one row that opens nothing', () => {
  const row = songRow('home', {
    entry_id: 'e-9',
    name: 'Night Drive',
    connection: 'catalog_only',
    state: 'available',
    project: true,
    values: { entry_id: 'e-9' }
  });
  assert.equal(row.contentsSource, undefined);
  assert.equal(row.move, undefined);
  assert.equal(row.meta.projectFolder, true);
  assert.equal(row.project, 'e-9', 'it can still be put on the map');
});

// A4 to A6, A10 to A12: rows in the shapes Files already draws.
test('song and group rows carry what Files draws and nothing to open on their own', () => {
  const setUp = songRow('home', {
    entry_id: 'e-1',
    name: 'Album-1',
    connection: 'connected',
    workspace_id: 'ws',
    state: 'available',
    place: { workspace_id: 'ws', dir_id: 'ref', path: '' },
    values: { entry_id: 'e-1' }
  });
  assert.equal(setUp.song, 'ws');
  assert.equal(setUp.project, undefined);
  assert.equal(setUp.openApp, undefined, 'a song the server names no app for has none');
  const live = songRow('home', {
    entry_id: 'e-4',
    name: 'Set',
    connection: 'connected',
    workspace_id: 'ws-4',
    state: 'available',
    open_app: { name: 'Ableton Live', format: 'ableton' }
  });
  assert.deepEqual(live.openApp, { name: 'Ableton Live', format: 'ableton' });
  assert.equal(
    songRow('home', {
      entry_id: 'e-5',
      connection: 'catalog_only',
      open_app: { name: 'Ableton Live', format: 'ableton' }
    }).openApp,
    undefined,
    'a song not on the map opens in no app'
  );
  assert.equal(setUp.contentsSource.meta.dirId, 'ref');
  assert.equal(setUp.meta.moveSelection, undefined, 'a song row is never moved or trashed');
  const away = songRow('home', {
    entry_id: 'e-2',
    name: 'Old',
    connection: 'catalog_only',
    state: 'not_connected',
    place: { workspace_id: 'st', dir_id: 'a', path: 'Old' }
  });
  assert.equal(away.contentsSource, undefined, 'an away song lists no folder');
  assert.equal(away.project, 'e-2');
  assert.equal(songMark(away), 'not connected');
  assert.match(songAway(away).line, /not connected/);
  assert.equal(songMark(setUp), '');
  const review = songRow('home', { entry_id: 'e-3', name: 'R', connection: 'needs_review' });
  assert.equal(review.song || review.project, undefined);
  const shared = groupRow('home', {
    id: 'g',
    label: 'Albums',
    folder_label: 'Disk',
    shared_name: true
  });
  assert.equal(shared.meta.folderLabel, 'Disk');
  assert.equal(
    groupRow('home', { id: 'g', label: 'Albums', folder_label: 'Disk' }).meta.folderLabel,
    ''
  );
});
