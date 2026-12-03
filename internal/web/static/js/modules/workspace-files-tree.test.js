import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NAME_COLUMN,
  learnLine,
  nextSort,
  openInApp,
  openingSort,
  songAction,
  sortTreeEntries,
  sortValue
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
  },
  values: {
    songs: {
      'ws-b': {
        entry_id: 'e-b',
        format: 'reaper',
        last_saved_at: '2026-11-02T00:00:00Z',
        facts: { tempo_bpm: 120 }
      }
    },
    projects: {
      'e-a': { entry_id: 'e-a', last_saved_at: '2026-11-03T00:00:00Z', facts: { tempo_bpm: 90 } }
    },
    folders: { album: { Older: '2026-01-01T00:00:00Z', Newest: '2026-11-09T00:00:00Z' } }
  }
};

const song = (label, extra) => ({ label, kind: 'linkedFolder', ...extra });
const folder = (label, path) => ({
  label,
  kind: 'linkedFolder',
  workspaceId: 'album',
  meta: { dirId: 'ref', path }
});
const labels = rows => rows.map(row => row.label);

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

// R15 to R17: rows inside a folder sort by the column; rows with no value come
// after in name order; a folder is dated by its newest song at any depth.
test('rows sort by their values, valueless rows last in name order, folders by their newest song', () => {
  const rows = [
    song('Zed file'),
    song('Song A', { project: 'e-a' }),
    folder('Older', 'Older'),
    song('Song B', { song: 'ws-b' }),
    folder('Newest', 'Newest'),
    song('alpha file')
  ];
  assert.deepEqual(
    labels(sortTreeEntries(rows, { column: 'last_saved', direction: 'desc' }, marks)),
    ['Newest', 'Song A', 'Song B', 'Older', 'alpha file', 'Zed file']
  );
  assert.deepEqual(
    labels(sortTreeEntries(rows, { column: 'last_saved', direction: 'asc' }, marks)),
    ['Older', 'Song B', 'Song A', 'Newest', 'alpha file', 'Zed file']
  );
  // A folder has no tempo: only songs carry one.
  assert.deepEqual(
    labels(sortTreeEntries(rows, { column: 'tempo_bpm', direction: 'desc' }, marks)),
    ['Song B', 'Song A', 'alpha file', 'Newest', 'Older', 'Zed file']
  );
  assert.deepEqual(
    labels(sortTreeEntries(rows, { column: NAME_COLUMN, direction: 'desc' }, marks)),
    ['Zed file', 'Song B', 'Song A', 'Older', 'Newest', 'alpha file']
  );
  assert.equal(rows[0].label, 'Zed file', 'the listing is not changed in place');
});

test('a folder outside a fed station has no date, and a zero value is no value', () => {
  assert.equal(
    sortValue(
      { label: 'x', workspaceId: 'other', meta: { dirId: 'ref', path: 'Newest' } },
      'last_saved',
      marks
    ),
    null
  );
  const zero = {
    ...marks,
    values: { ...marks.values, projects: { z: { facts: { tempo_bpm: 0 } } } }
  };
  assert.equal(sortValue({ project: 'z' }, 'tempo_bpm', zero), null);
});

// R20, R21, R24: a song on the map opens in the Home's app where the shelf
// offers it; a song not set up is set up where Files offers it; nothing else.
test('a song row offers its one action only where the Home offers it today', () => {
  assert.deepEqual(songAction({ song: 'ws-b' }, marks), {
    kind: 'open',
    label: 'Open in REAPER',
    entryId: 'e-b',
    workspaceId: 'ws-b',
    app: 'REAPER'
  });
  assert.equal(songAction({ song: 'ws-b' }, { ...marks, read_only: true }), null);
  assert.equal(songAction({ song: 'ws-b' }, { ...marks, project_app: null }), null);
  assert.equal(
    songAction({ song: 'ws-b' }, { ...marks, project_app: { name: 'Logic', format: 'logic' } }),
    null
  );
  assert.equal(songAction({ song: 'unknown' }, marks), null);
  assert.deepEqual(songAction({ project: 'e-a' }, marks), {
    kind: 'setup',
    label: 'Set up',
    entryId: 'e-a'
  });
  assert.equal(songAction({ project: 'e-a' }, { ...marks, can_set_up: false }), null);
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
  const action = songAction({ song: 'ws-b' }, marks);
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
  assert.match(waiting.text, /^3 projects are not filled in yet\.$/);
  assert.deepEqual(waiting.action, { id: 'fill', label: 'Learn them' });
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
