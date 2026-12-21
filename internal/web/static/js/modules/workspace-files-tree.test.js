import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NAME_COLUMN,
  learnLine,
  nextSort,
  openInApp,
  openingSort,
  rowValues,
  songAction
} from './workspace-files-tree.js';

const marks = {
  feeds: { album: 'ref' },
  can_set_up: true,
  project_app: { name: 'REAPER', format: 'reaper' },
  read_only: false,
  tree: {
    columns: [
      { id: 'last_saved', label: 'Last saved', kind: 'last_saved' },
      { id: 'tempo_bpm', label: 'Tempo', kind: 'tempo' }
    ],
    sort: { column: 'last_saved', direction: 'desc' }
  }
};

// Song rows as the Home's song list gives them (home-songs-first): each
// carries its own numbers.
const setUp = (extra = {}) => ({
  kind: 'song',
  song: 'ws-b',
  meta: { state: 'available' },
  songValues: { entry_id: 'e-b', format: 'reaper', last_saved_at: '2026-11-02T00:00:00Z' },
  openApp: { name: 'REAPER', format: 'reaper' },
  ...extra
});
const notSetUp = (extra = {}) => ({
  kind: 'song',
  project: 'e-a',
  meta: { state: 'available' },
  songValues: { entry_id: 'e-a' },
  ...extra
});

test('the tree opens as the plugin declared, else by name, and a heading press reverses', () => {
  assert.deepEqual(openingSort(marks), { column: 'last_saved', direction: 'desc' });
  assert.deepEqual(openingSort({ tree: { columns: [] } }), {
    column: NAME_COLUMN,
    direction: 'asc'
  });
  assert.deepEqual(nextSort({ column: 'tempo_bpm', direction: 'asc' }, 'tempo_bpm'), {
    column: 'tempo_bpm',
    direction: 'desc'
  });
  assert.deepEqual(nextSort({ column: 'tempo_bpm', direction: 'asc' }, 'last_saved'), {
    column: 'last_saved',
    direction: 'desc'
  });
  assert.deepEqual(nextSort(null, NAME_COLUMN), { column: NAME_COLUMN, direction: 'asc' });
});

// A song row carries its own numbers; no other row has any.
test('only a song row has values, and a claimed workspace’s rows have none', () => {
  assert.equal(rowValues(setUp()).entry_id, 'e-b');
  assert.equal(rowValues(setUp({ songValues: null })), null);
  assert.equal(rowValues({ kind: 'linkedFolder', song: 'ws-b' }), null);
});

// R20, R21, R24: a song set up opens in the Home's app where the shelf offers
// it; a song not set up is set up where Files offers it; nothing else. A song
// that is away keeps its Open, disabled, and is never set up (A10 to A12).
test('a song row offers its one action only where the Home offers it today', () => {
  assert.deepEqual(songAction(setUp(), marks), {
    kind: 'open',
    label: 'Open in REAPER',
    entryId: 'e-b',
    workspaceId: 'ws-b',
    app: 'REAPER'
  });
  assert.equal(songAction(setUp(), { ...marks, read_only: true }), null);
  // Each song's app is its own, as the server names it (open-in-live R6, R7):
  // not the Base's one app.
  assert.equal(songAction(setUp(), { ...marks, project_app: null }).label, 'Open in REAPER');
  assert.deepEqual(
    songAction(
      setUp({
        songValues: { entry_id: 'e-b', format: 'ableton' },
        openApp: { name: 'Ableton Live', format: 'ableton' }
      }),
      marks
    ),
    {
      kind: 'open',
      label: 'Open in Ableton Live',
      entryId: 'e-b',
      workspaceId: 'ws-b',
      app: 'Ableton Live'
    }
  );
  const logic = setUp({ songValues: { entry_id: 'e-b', format: 'logic' }, openApp: undefined });
  assert.deepEqual(songAction(logic, marks), {
    kind: 'workspace',
    label: 'Open workspace',
    workspaceId: 'ws-b'
  });
  assert.equal(
    songAction({ ...logic, meta: { state: 'unavailable' } }, marks).disabled,
    undefined,
    'a workspace opens while the song’s folder is away'
  );
  assert.equal(songAction(logic, { ...marks, read_only: true }), null);
  assert.equal(songAction(setUp({ songValues: null }), marks), null);
  assert.equal(songAction(setUp({ meta: { state: 'unavailable' } }), marks).disabled, true);
  assert.deepEqual(songAction(notSetUp(), marks), {
    kind: 'setup',
    label: 'Put on the map',
    entryId: 'e-a'
  });
  assert.equal(songAction(notSetUp(), { ...marks, can_set_up: false }), null);
  assert.equal(songAction(notSetUp({ meta: { state: 'not_browsable' } }), marks), null);
  assert.equal(songAction({ kind: 'linkedFile' }, marks), null);
});

test('opening a song says what happened in the Home’s own words', async () => {
  const calls = [];
  const answer = (status, body) => async (url, options) => {
    calls.push([url, options.body]);
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  const action = songAction(setUp(), marks);
  assert.equal(
    await openInApp('home', action, answer(200, { suppressed: true })),
    'Request verified. Desktop launches are disabled in this sandbox.'
  );
  assert.equal(
    calls[0][0],
    '/api/workspaces/home/assistant-program/library/projects/e-b/open-in-app'
  );
  assert.deepEqual(JSON.parse(calls[0][1]), { workspace_id: 'ws-b' });
  assert.equal(
    await openInApp('home', action, answer(200, { suppressed: false })),
    'Open requested in REAPER.'
  );
  const refused = await openInApp(
    'home',
    action,
    answer(409, { error: 'REAPER is not installed' })
  );
  assert.match(refused, /REAPER is not installed|could not be verified/);
});

// R29 to R31: the line under the tree is the shelf's fill line, or that the
// details could not be loaded with Retry; nothing for a read-only Home.
test('the line under the tree is the shelf’s fill line, or Retry when details could not be loaded', () => {
  const waiting = learnLine({ ...marks, fill: { unfilled: 3 }, words: null });
  assert.equal(waiting.status, 'waiting');
  assert.match(waiting.text, /^Details aren’t read for 3 projects yet\.$/);
  assert.deepEqual(waiting.action, { id: 'fill', label: 'Read project details' });
  const running = learnLine({
    ...marks,
    fill: { unfilled: 3, request: { state: 'working', rows: 3, filler_name: 'App Assistant' } }
  });
  assert.equal(running?.action, null);
  assert.equal(learnLine({ ...marks, fill: { unfilled: 0 } }), null);
  assert.equal(learnLine({ ...marks, read_only: true, fill: { unfilled: 3 } }), null);
  assert.equal(learnLine({ fill: { unfilled: 3 } }), null, 'no tree, no line');
  assert.deepEqual(learnLine({ ...marks, values_unavailable: true }), {
    status: 'unavailable',
    text: 'The song details could not be loaded.',
    action: { id: 'retry', label: 'Retry' }
  });
});
