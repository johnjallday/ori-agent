import test from 'node:test';
import assert from 'node:assert/strict';
import {
  previewHTML,
  readPreview,
  treeCellText,
  treeColumns,
  WorkspaceFilesView
} from './workspace-files-view.js';
import {
  filesToRows,
  FILE_PREVIEW_LIMIT,
  loadWorkspaceContents,
  loadLinkedPage,
  sectionKey
} from './home-tree-sources.js';
import { groupRow, songRow } from './workspace-files-songs.js';

const text = body => async () => new Response(body);
const note = {
  id: 'album/n/1',
  workspaceId: 'album',
  kind: 'note',
  label: 'Session',
  meta: { noteId: '1' }
};
const file = (path, size = 10) =>
  filesToRows('album', { files: [{ relative_path: path, size }] }).rows[0];

test('the full workspace listing keeps nested, empty and beyond-cap entries in place', async () => {
  const files = [
    { relative_path: 'Samples/Empty', is_dir: true },
    { relative_path: 'Samples/Z-last.txt', status: 'missing' },
    ...Array.from({ length: 110 }, (_, i) => ({ relative_path: `Samples/Take ${i}.txt` }))
  ];
  const listing = await loadWorkspaceContents('album', 'files', {
    fetchImpl: text(JSON.stringify({ files }))
  });
  const rows = listing.rows[0].children;
  assert.deepEqual(rows[0].children, []);
  assert.equal(rows.at(-1).id, 'album/f/Samples/Take 109.txt');
  assert.equal(listing.rows.length, 1);
});

test('sources and same-named nested files stay qualified and load one folder at a time', async () => {
  const urls = [];
  const fetchImpl = async url => {
    urls.push(url);
    const payload = url.includes('linked_sources=1')
      ? {
          linked_sources: [{ id: 'ref', name: 'Project' }],
          files: [{ relative_path: 'Notes.txt' }]
        }
      : url.includes('?path=')
        ? {
            entries: [{ kind: 'file', path: 'Sessions/Song.RPP', name: 'Song.RPP' }],
            partial: true
          }
        : { entries: [{ kind: 'folder', path: 'Sessions', name: 'Sessions' }] };
    return new Response(JSON.stringify(payload));
  };
  for (const owner of ['track-1', 'track-2']) {
    const [stored, root] = (await loadWorkspaceContents(owner, 'files', { fetchImpl })).rows;
    assert.equal(stored.label, 'Stored in Ori');
    assert.equal(urls.at(-1), `/api/workspaces/${owner}/files/tree?linked_sources=1`);
    const [folder] = (await loadLinkedPage(root, { fetchImpl })).rows;
    const [song, partial] = (await loadLinkedPage(folder, { fetchImpl })).rows;
    assert.equal(song.id, `${owner}/lf/ref/Sessions/Song.RPP`);
    assert.match(partial.label, /Partial listing/);
    assert.equal((await readPreview(song, { fetchImpl })).kind, 'none');
    assert.deepEqual(urls.splice(0), [
      `/api/workspaces/${owner}/files/tree?linked_sources=1`,
      `/api/workspaces/${owner}/directories/ref/entries`,
      `/api/workspaces/${owner}/directories/ref/entries?path=Sessions`
    ]);
  }
});

test('a project folder is one row that is never opened into', async () => {
  const fetchImpl = async url =>
    new Response(
      JSON.stringify(
        url.includes('linked_sources=1')
          ? { linked_sources: [{ id: 'song', name: 'Night Drive', project: true }] }
          : {
              entries: [
                { kind: 'project', path: 'Night Drive.logicx', name: 'Night Drive.logicx' },
                { kind: 'file', path: 'notes.txt', name: 'notes.txt' }
              ]
            }
      )
    );
  // A song whose work folder is its project folder: one row, marked a project.
  const [root] = (await loadWorkspaceContents('night', 'files', { fetchImpl })).rows;
  assert.equal(root.kind, 'linked');
  assert.equal(root.meta.project, true);
  // A song folder that holds its project: the project is a leaf row.
  const [project, notes] = (
    await loadLinkedPage({ ...root, meta: { ...root.meta, project: false } }, { fetchImpl })
  ).rows;
  assert.equal(project.kind, 'linkedFile');
  assert.equal(project.meta.project, true);
  assert.equal(notes.meta.project, undefined);
});

test('an opened side-by-side song says it is one project folder and lists nothing', () => {
  const view = new WorkspaceFilesView({}, { id: 'home' });
  const rows = [];
  let listed = 0;
  const song = songRow('home', {
    entry_id: 'e-9',
    name: 'Night Drive',
    connection: 'connected',
    workspace_id: 'nd',
    state: 'available',
    project: true
  });
  view.songChildren(
    song,
    row => rows.push(row),
    () => listed++
  );
  assert.equal(listed, 0);
  assert.deepEqual(
    rows.map(row => row.label),
    ['One project folder. Ori never lists or reads inside it.', 'Notes']
  );
});

test('an invalidated linked-folder listing cannot repopulate the reader', async () => {
  const view = new WorkspaceFilesView({}, { id: 'track' });
  view.controller = new AbortController();
  view.paintTree = view.syncExpanded = () => {};
  let finish;
  view.scopedFetch = () => () =>
    new Promise(resolve => {
      finish = resolve;
    });
  const pending = view.load({
    id: 'track/l/ref',
    workspaceId: 'track',
    kind: 'linked',
    meta: { dirId: 'ref' }
  });
  view.refreshLinks('track');
  finish(new Response(JSON.stringify({ entries: [] })));
  await pending;
  assert.equal(view.sections.size, 0);
});

test('the reader uses only qualified reads, rejects moved notes and shows failed reads', async () => {
  const urls = [];
  const fetchImpl = async (url, init) => {
    urls.push(url);
    assert.equal(init?.method, undefined);
    return new Response(
      url.includes('/notes/')
        ? JSON.stringify({ id: '1', workspace_id: 'other', content: 'Not here' })
        : 'Owned'
    );
  };
  assert.equal((await readPreview(file('Mix notes.md'), { fetchImpl })).text, 'Owned');
  await assert.rejects(readPreview(note, { fetchImpl }), /no longer/);
  assert.deepEqual(urls, ['/api/workspaces/album/files/Mix%20notes.md', '/api/notes/1']);
  await assert.rejects(
    readPreview(note, { fetchImpl: async () => new Response(null, { status: 404 }) }),
    /404/
  );
});

test('unsupported and oversized files never fetch; document text is inert', async () => {
  const fetchImpl = () => assert.fail('unexpected read');
  for (const [row, expected] of [
    [file('Mix v03.wav'), /No preview available/],
    [file('mix.txt', FILE_PREVIEW_LIMIT + 1), /too large/]
  ])
    assert.match(previewHTML(await readPreview(row, { fetchImpl }), row.label), expected);
  for (const kind of ['text', 'markdown'])
    assert.doesNotMatch(previewHTML({ kind, text: '<form>hello</form>' }, 'Form'), /<form>/);
});

test('only the explicit open sends the current owner, ref and selected document, once while pending', async () => {
  const view = new WorkspaceFilesView({}, { id: 'group' });
  view.members.set('album', { id: 'album' });
  const song = {
    id: 'album/lf/ref/Song.rpp',
    kind: 'linkedFile',
    workspaceId: 'album',
    label: 'Song.rpp',
    meta: { dirId: 'ref', path: 'Song.rpp', selection: 'primary' }
  };
  const alt = {
    ...song,
    id: 'album/lf/ref/Alternate.rpp',
    meta: { ...song.meta, path: 'Alternate.rpp', selection: 'alternate' }
  };
  view.rows = [song, alt];
  view.controller = new AbortController();
  view.paintTree = view.paintPreview = () => {};
  let finish;
  const calls = [];
  view.scopedFetch = () => (url, init) => {
    calls.push([url, init.method, JSON.parse(init.body)]);
    return new Promise(r => {
      finish = r;
    });
  };
  await view.select(song);
  await view.select(alt, { restore: true });
  assert.deepEqual(calls, []);
  const pending = view.openSelected();
  await view.openSelected();
  assert.deepEqual(calls, [
    [
      '/api/workspaces/album/directories/ref/open',
      'POST',
      { path: 'Alternate.rpp', selection: 'alternate' }
    ]
  ]);
  await view.select(song);
  finish(new Response('', { status: 409 }));
  await pending;
  assert.equal(view.openResult, null);
  view.members.clear();
  await view.openSelected();
  assert.equal(calls.length, 1);
});

test('a failed optional Home marks read leaves the directory listing and its selections alone', async () => {
  const view = new WorkspaceFilesView({}, { id: 'home' });
  view.controller = new AbortController();
  view.home = true;
  view.layout = { folders: [{ id: 'ref' }] };
  view.marks = { can_set_up: true };
  const state = { rows: [{ id: 'song' }] };
  view.sections.set('folder', state);
  view.paintTree = view.paintPreview = view.syncExpanded = () => {};
  view.scopedFetch = () => async () => new Response(null, { status: 503 });
  await view.readMarks();
  assert.equal(view.marks, undefined);
  assert.equal(view.sections.get('folder'), state);
});

// home-song-tree R9 to R14: a declared tree's columns come from the marks
// answer; values show only on song rows, formatted by the Project shelf's
// code, and an unknown value is an empty cell. A song row carries its own
// numbers from the Home's song list (home-songs-first).
const TREE_MARKS = {
  songs: { 'song-ws': 'ref' },
  projects: { stamp: 'entry-1' },
  feeds: { station: 'anchor' },
  words: { noun: 'Song', noun_plural: 'Songs' },
  tree: {
    columns: [
      { id: 'last_saved', label: 'Last saved', kind: 'last_saved' },
      { id: 'tempo_bpm', label: 'Tempo', kind: 'tempo' },
      { id: 'length_seconds', label: 'Length', kind: 'length' },
      { id: 'track_count', label: 'Tracks', kind: 'track_count' }
    ]
  }
};
const SONG_VALUES = {
  entry_id: 'e-1',
  format: 'reaper',
  last_saved_at: new Date().toISOString(),
  facts: { tempo_bpm: 92, tempo_varies: true, length_seconds: 221, track_count: 14 }
};
const SPARSE_VALUES = { entry_id: 'entry-1', facts: { track_count: 3 } };
const setUpSong = (extra = {}) =>
  songRow('home', {
    entry_id: 'e-1',
    name: 'Album-1',
    connection: 'connected',
    workspace_id: 'song-ws',
    state: 'available',
    place: { workspace_id: 'song-ws', dir_id: 'ref', path: '' },
    values: SONG_VALUES,
    open_app: { name: 'REAPER', format: 'reaper' },
    ...extra
  });
const notSetUpSong = (extra = {}) =>
  songRow('home', {
    entry_id: 'entry-1',
    name: 'Album-2',
    connection: 'catalog_only',
    state: 'available',
    place: { workspace_id: 'station', dir_id: 'anchor', path: 'Albums/Album-2' },
    values: SPARSE_VALUES,
    ...extra
  });

test('a declared tree’s columns come only from the marks answer', () => {
  assert.equal(treeColumns(null), null);
  assert.equal(treeColumns({ can_set_up: true }), null);
  assert.equal(treeColumns({ tree: { columns: [] } }), null);
  assert.deepEqual(
    treeColumns(TREE_MARKS).map(column => column.kind),
    ['last_saved', 'tempo', 'length', 'track_count']
  );
});

test('a song row’s values are written as the shelf writes them, unknown ones left empty', () => {
  const [saved, tempo, length, tracks] = TREE_MARKS.tree.columns;
  assert.equal(treeCellText(SONG_VALUES, saved), 'Saved today');
  assert.equal(treeCellText(SONG_VALUES, tempo), '92, varies');
  assert.equal(treeCellText(SONG_VALUES, length), '3:41');
  assert.equal(treeCellText(SONG_VALUES, tracks), '14');
  assert.equal(treeCellText(SPARSE_VALUES, saved), '');
  assert.equal(treeCellText(SPARSE_VALUES, tempo), '');
  assert.equal(treeCellText(SPARSE_VALUES, tracks), '3');
  assert.equal(treeCellText(null, tempo), '');
});

test('only song rows get values; every row keeps aligned cells', () => {
  const view = new WorkspaceFilesView({}, { id: 'home' });
  view.marks = TREE_MARKS;
  const columns = treeColumns(TREE_MARKS);
  const setUp = view.rowCellsHTML(setUpSong(), columns);
  assert.match(setUp, /<span class="visually-hidden">Tempo: <\/span>92, varies/);
  assert.match(setUp, /<span class="visually-hidden">Tracks: <\/span>14/);
  assert.match(view.rowCellsHTML(notSetUpSong(), columns), /Tracks: <\/span>3/);
  const plain = view.rowCellsHTML({ id: 'c', kind: 'linkedFolder' }, columns);
  assert.equal((plain.match(/class="wf-cell"/g) || []).length, 4);
  assert.doesNotMatch(plain, /visually-hidden/);
  // A group heading shows no numbers.
  const group = groupRow('home', { id: 'g', label: 'Albums' });
  assert.doesNotMatch(view.rowCellsHTML(group, columns), /visually-hidden|data-row-action/);
  // A workspace two songs claim: listed, no numbers, no button.
  const claimed = view.rowCellsHTML(setUpSong({ claimed: true }), columns);
  assert.doesNotMatch(claimed, /visually-hidden|data-row-action/);
});

test('the heading row and the wider tree follow the marks, and go with them', () => {
  const classes = new Set();
  const head = { hidden: true, innerHTML: '' };
  const view = new WorkspaceFilesView(
    { classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) } },
    { id: 'home' }
  );
  view.columnsHead = head;
  view.marks = TREE_MARKS;
  assert.equal(view.paintColumnsHead().length, 4);
  assert.equal(head.hidden, false);
  assert.match(
    head.innerHTML,
    /data-tree-sort="name"[^>]*>Name<.*>Last saved<.*>Tempo<.*>Length<.*>Tracks</
  );
  assert.ok(classes.has('wf-columned'));
  // The plugin turned off: the next marks answer has no tree.
  view.marks = { songs: {}, projects: {} };
  assert.equal(view.paintColumnsHead(), null);
  assert.equal(head.hidden, true);
  assert.equal(head.innerHTML, '');
  assert.ok(!classes.has('wf-columned'));
});

// R8: the Plugins page's announcement, in this tab or another, re-reads the
// marks at once; a workspace that is not a Home reads nothing.
test('a plugin change re-reads a Home’s marks at once', () => {
  const channels = [];
  const saved = globalThis.BroadcastChannel;
  globalThis.BroadcastChannel = class {
    constructor(name) {
      this.name = name;
      this.listeners = [];
      this.closed = false;
      channels.push(this);
    }
    addEventListener(type, listener) {
      if (type === 'message') this.listeners.push(listener);
    }
    close() {
      this.closed = true;
    }
  };
  try {
    const view = new WorkspaceFilesView({}, { id: 'home' });
    view.controller = new AbortController();
    let reads = 0;
    view.readMarks = async () => {
      reads++;
    };
    view.watchPlugins({ signal: view.controller.signal });
    assert.equal(channels[0].name, 'ori-plugins');
    view.home = false;
    channels[0].listeners.forEach(listener => listener({ data: { type: 'plugins-changed' } }));
    assert.equal(reads, 0);
    view.home = true;
    channels[0].listeners.forEach(listener => listener({ data: { type: 'plugins-changed' } }));
    assert.equal(reads, 1);
    view.controller.abort();
    assert.equal(channels[0].closed, true);
  } finally {
    globalThis.BroadcastChannel = saved;
  }
});

test('restoring keyboard focus alone does not read the focused note', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  view.tree = {};
  view.rows = [note];
  view.saved = { key: note.id, ancestors: [], hadPreview: false, scroll: 20 };
  view.paintTree = () => {};
  view.select = () => assert.fail('focus cannot open a preview');
  view.restoreSelection();
  assert.equal(view.focusKey, note.id);
  assert.equal(view.branchSelection, null);
  assert.equal(view.tree.scrollTop, 20);
});

test('membership loss or failure revokes even a pending member preview', async () => {
  for (const snapshot of [null, { id: 'home', kind: 'group', children: [] }]) {
    const root = { id: 'home', kind: 'group' };
    const view = new WorkspaceFilesView({}, root);
    view.controller = new AbortController();
    view.membershipStatus = 'loading';
    view.paintTree = view.paintPreview = () => {};
    view.membershipRead('home', { ...root, children: [{ id: 'album', name: 'Album' }] });
    view.sections.set('album/s/notes', { rows: [note] });
    let finish;
    view.scopedFetch = () => () =>
      new Promise(r => {
        finish = r;
      });
    const pending = view.select(note);
    view.membershipRead('home', snapshot);
    finish(new Response(JSON.stringify({ id: '1', workspace_id: 'album', content: 'Late' })));
    await pending;
    assert.equal(view.sections.size, 0);
    assert.equal(view.selected, null);
    assert.equal(view.value, null);
    assert.equal(view.membershipStatus, snapshot ? 'ready' : 'failed');
  }
});

test('an earlier selection or unmounted note cannot repaint the active preview', async () => {
  const view = new WorkspaceFilesView({ replaceChildren() {} }, { id: 'album' });
  view.paintTree = view.paintPreview = () => {};
  view.controller = new AbortController();
  let finish;
  view.scopedFetch = () => () =>
    new Promise(r => {
      finish = r;
    });
  const first = view.select(note);
  await view.select(file('Mix.wav'));
  finish(new Response(JSON.stringify({ id: '1', workspace_id: 'album', content: 'Late' })));
  await first;
  assert.equal(view.value.kind, 'none');
  const pending = view.select(note);
  view.leave();
  finish(new Response(JSON.stringify({ id: '1', workspace_id: 'album', content: 'Later' })));
  await pending;
  assert.equal(view.value, null);
});

const linkedRow = (owner, dirId, meta = {}) => ({
  id: `${owner}/l/${dirId}`,
  kind: 'linked',
  workspaceId: owner,
  label: dirId,
  meta: { dirId, dirName: dirId, path: '', ...meta }
});

test('opening a stored file expands its parents and previews only the exact current Base path', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  view.controller = new AbortController();
  view.expanded.clear();
  view.saved = { key: 'album/f/brief.txt' };
  view.refreshLinks = view.scrollRowIntoPage = view.focusRow = () => {};
  const selections = [];
  view.select = (row, options) => selections.push([row.id, options.restore]);
  const path = 'Rooms/Closet/brief.txt';
  view.refreshStored(path, { preview: true });
  assert.equal(view.saved, null);
  for (const id of [
    'album',
    'album/s/stored-contents',
    'album/s/files',
    'album/s/stored',
    'album/d/Rooms',
    'album/d/Rooms/Closet'
  ])
    assert.ok(view.expanded.has(id));
  view.rows = [{ id: 'album/f/brief.txt' }, { id: 'another/f/' + path }];
  view.settleReveal();
  assert.deepEqual(selections, []);
  view.rows.push({ id: 'album/f/' + path });
  view.settleReveal();
  view.settleReveal();
  assert.deepEqual(selections, [['album/f/' + path, false]]);
  view.refreshStored('brief.txt');
  view.settleReveal();
  assert.deepEqual(selections.at(-1), ['album/f/brief.txt', true]);
});

// A linked folder that was just linked is shown selected and open once the read
// that holds it arrives, and not before.
test('a folder linked here is revealed selected and expanded when its row arrives', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  view.controller = new AbortController();
  const focused = [];
  view.paintTree = view.paintPreview = view.syncExpanded = () => {};
  view.focusRow = key => focused.push(key);
  view.refreshLinks = () => {};
  view.revealLinked('demos');
  view.rows = [{ id: 'album', kind: 'workspace' }];
  view.settleReveal();
  assert.equal(view.reveal, 'demos');
  view.rows.push(linkedRow('member', 'demos'), linkedRow('album', 'demos'));
  view.settleReveal();
  assert.equal(view.reveal, null);
  assert.equal(view.branchSelection, 'album/l/demos');
  assert.ok(view.expanded.has('album/l/demos'));
  assert.deepEqual(focused, ['album/l/demos']);
});

test('a nested link follows only its own containing folders and opens the placed row', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  const target = linkedRow('album', 'plans');
  target.inside = { workspace_id: 'album', id: 'quotes', path: 'Closet/Plans' };
  const parent = linkedRow('album', 'quotes');
  view.disk = { nested: new Map([[parent.id, [target]]]) };
  view.paintTree = view.paintPreview = view.syncExpanded = view.focusRow = () => {};
  view.revealLinked('plans');
  const closet = {
    id: 'album/ld/quotes/Closet',
    workspaceId: 'album',
    kind: 'linkedFolder',
    meta: { dirId: 'quotes', path: 'Closet' }
  };
  view.rows = [parent];
  view.settleReveal();
  assert.ok(view.expanded.has(parent.id));
  view.rows.push(
    { ...closet, id: 'foreign', workspaceId: 'other' },
    { ...closet, id: 'unrelated', meta: { dirId: 'quotes', path: 'Close' } },
    closet
  );
  view.settleReveal();
  assert.ok(view.expanded.has(closet.id));
  assert.ok(!view.expanded.has('foreign') && !view.expanded.has('unrelated'));
  const placed = { ...closet, id: closet.id + '/Plans', contentsSource: target };
  view.rows.push(placed);
  view.settleReveal();
  assert.equal(view.branchSelection, placed.id);
  assert.ok(view.expanded.has(placed.id));
  assert.equal(view.reveal, null);
});

test('collection arrival selects only a freshly stamped folder and leaves it closed', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  const root = linkedRow('album', 'docs');
  const folder = {
    id: 'album/ld/docs/Other',
    parent: root.id,
    workspaceId: 'album',
    kind: 'linkedFolder',
    meta: { dirId: 'docs', folderStamp: 'current' }
  };
  view.controller = new AbortController();
  view.rows = [root, folder];
  view.sections.set(root.id, { rows: [folder] });
  view.paintTree = view.paintPreview = view.syncExpanded = view.refreshLinks = () => {};
  const focused = [];
  view.focusRow = id => focused.push(id);
  view.say = text => assert.match(text, /unavailable/);
  view.revealLinked('docs', 'old');
  view.settleReveal();
  assert.deepEqual(focused, []);
  view.revealLinked('docs', 'current');
  view.settleReveal();
  assert.deepEqual(focused, [folder.id]);
  assert.equal(view.expanded.has(folder.id), false);
});

// "More folders" on the map: the linked folders open once the layout is read.
test('the linked folders are shown open when the layout arrives', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  view.controller = new AbortController();
  const focused = [];
  view.paintTree = view.paintPreview = view.syncExpanded = () => {};
  view.focusRow = key => focused.push(key);
  view.layoutRequest = {};
  view.revealLinkedFolders();
  assert.equal(view.reveal, '*');
  assert.deepEqual(focused, []);
  view.layoutRequest = null;
  view.rows = [
    { id: 'album', kind: 'workspace' },
    { id: view.diskKey, kind: 'folder' }
  ];
  view.settleReveal();
  assert.equal(view.reveal, null);
  assert.ok(view.expanded.has(view.diskKey));
  assert.deepEqual(focused, [view.diskKey]);
});

// After an unlink the old layout still names the folder; it is not asked for
// until the new layout says whether it is still there.
test('an expanded linked folder waits for a layout being re-read', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  const loaded = [];
  view.load = row => loaded.push(row.id);
  const demos = linkedRow('album', 'demos');
  view.rows = [demos];
  view.expanded.add(demos.id);
  view.layoutRequest = {};
  view.syncExpanded();
  assert.deepEqual(loaded, []);
  view.layoutRequest = null;
  view.syncExpanded();
  assert.deepEqual(loaded, [demos.id]);
});

// Unlink and Relink are about this workspace's own links: never a member's
// folder, and never the anchored folder; Relink only for a folder that is away.
test('only this workspace’s own links offer Unlink, and Relink only when missing', () => {
  const buttons = {};
  const group = {
    hidden: true,
    querySelector: selector => (buttons[selector] ||= { hidden: true, textContent: '' })
  };
  const host = { querySelector: selector => (selector === '.wf-link-actions' ? group : null) };
  const view = new WorkspaceFilesView(
    host,
    { id: 'album', anchor: { directory_reference_id: 'anchor' } },
    null,
    { unlinkFolder: () => true, relinkFolder: () => true }
  );
  const shown = () => ({
    group: !group.hidden,
    unlink: !buttons['[data-unlink-folder]'].hidden,
    relink: !buttons['[data-relink-folder]'].hidden
  });
  view.rows = [
    linkedRow('album', 'demos'),
    linkedRow('album', 'gone', { missing: true }),
    linkedRow('album', 'anchor'),
    linkedRow('member', 'theirs')
  ];
  for (const [selected, want] of [
    ['album/l/demos', { group: true, unlink: true, relink: false }],
    ['album/l/gone', { group: true, unlink: true, relink: true }],
    ['album/l/anchor', { group: false, unlink: false, relink: false }],
    ['member/l/theirs', { group: false, unlink: false, relink: false }],
    [null, { group: false, unlink: false, relink: false }]
  ]) {
    view.branchSelection = selected;
    view.paintLinkActions();
    assert.deepEqual(shown(), want, String(selected));
  }
  view.branchSelection = 'album/l/demos';
  view.paintLinkActions();
  assert.equal(buttons['[data-unlink-folder]'].textContent, 'Unlink demos…');
});

const noteRow = (owner, id) => ({
  id: `${owner}/n/${id}`,
  kind: 'note',
  workspaceId: owner,
  label: 'Note ' + id,
  parent: `${owner}/s/notes`,
  meta: { noteId: id }
});

// FR-33: this workspace's Notes start with New note; a member's do not.
test('New note leads this workspace’s own notes', () => {
  const view = new WorkspaceFilesView({}, { id: 'album', kind: 'group', name: 'Album' });
  view.expanded.add('album');
  view.expanded.add('album/s/notes');
  view.sections.set('album/s/notes', { rows: [noteRow('album', '1')] });
  const rows = view.visibleRows();
  const notes = rows.findIndex(r => r.id === 'album/s/notes');
  assert.deepEqual(
    rows.slice(notes + 1, notes + 3).map(r => [r.kind, r.label]),
    [
      ['newNote', 'New note'],
      ['note', 'Note 1']
    ]
  );
  const opened = [];
  view.doors = { newNote: trigger => opened.push(trigger) };
  view.tree = { querySelector: () => 'the row' };
  const previous = globalThis.CSS;
  globalThis.CSS = { escape: value => value };
  try {
    view.activate(rows[notes + 1]);
  } finally {
    globalThis.CSS = previous;
  }
  assert.deepEqual(opened, ['the row']);
});

// FR-34, FR-35: notes are chosen like files, and Copy and Delete act on them.
test('notes are chosen like files and acted on together', async () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  view.controller = new AbortController();
  view.paintTree = view.paintPreview = view.focusRow = () => {};
  const [a, b, c] = ['1', '2', '3'].map(id => noteRow('album', id));
  const theirs = noteRow('member', '9');
  view.rows = [a, b, c, theirs];
  assert.ok(view.pickable(a));
  assert.equal(view.pickable(theirs), false, 'a member’s note is changed from that member');
  view.pick(a, 'toggle');
  view.pick(c, 'range');
  assert.deepEqual([...view.picked.keys()], [a.id, b.id, c.id]);
  view.pick(b, 'toggle');
  assert.deepEqual([...view.picked.keys()], [a.id, c.id]);

  const calls = [];
  view.doors = {
    copyNotes: ids => calls.push(['copy', ids]),
    deleteNotes: ids => calls.push(['delete', ids]),
    editNote: id => calls.push(['edit', id])
  };
  await view.noteAction('copy', [...view.picked.values()]);
  await view.noteAction('delete', [...view.picked.values()]);
  await view.noteAction('edit', [b]);
  assert.deepEqual(calls, [
    ['copy', ['1', '3']],
    ['delete', ['1', '3']],
    ['edit', '2']
  ]);
});

test('the note buttons say how many notes, and only for notes', () => {
  const nodes = {};
  const node = selector =>
    (nodes[selector] ||= {
      hidden: true,
      textContent: '',
      disabled: false,
      querySelector: inner => node(selector + ' ' + inner)
    });
  const view = new WorkspaceFilesView({ querySelector: node }, { id: 'album', name: 'Album' });
  view.tree = { contains: () => false, innerHTML: '', querySelectorAll: () => [] };
  view.paintPreview = () => {};
  view.visibleRows = () => [noteRow('album', '1'), noteRow('album', '2')];
  view.rows = view.visibleRows();
  view.picked.set('album/n/1', noteRow('album', '1'));
  view.picked.set('album/n/2', noteRow('album', '2'));
  const previous = globalThis.document;
  globalThis.document = { activeElement: null };
  try {
    view.paintTree();
  } finally {
    globalThis.document = previous;
  }
  assert.equal(nodes['[data-copy-notes]'].hidden, false);
  assert.equal(nodes['[data-copy-notes]'].textContent, 'Copy 2 notes');
  assert.equal(nodes['[data-delete-notes]'].textContent, 'Delete 2 notes…');
  assert.equal(nodes['[data-trash-picked]'].hidden, true, 'notes are not moved to the Trash');
});

// FR-55: the project folder's actions sit on its row: the linked folder's, or
// the workspace's own (its root row).
test('project actions go on the project folder’s row', () => {
  const view = new WorkspaceFilesView({}, { id: 'album' });
  view.rows = [{ id: 'album' }, linkedRow('album', 'proj'), linkedRow('member', 'proj')];
  view.doors = { projectEntry: () => null };
  view.readProject();
  assert.equal(view.projectRowId(), '');
  view.doors.projectEntry = () => ({ dirId: 'proj', html: '<div>actions</div>' });
  assert.equal(view.readProject(), true);
  assert.equal(view.projectRowId(), 'album/l/proj');
  assert.equal(view.readProject(), false, 'unchanged actions need no repaint');
  view.doors.projectEntry = () => ({ dirId: '', html: '<div>actions</div>' });
  view.readProject();
  assert.equal(view.projectRowId(), 'album');
});

// home-song-tree R20, R21, R24: a song row carries its one action; a plain row
// none. Plain Files (no tree) gets no buttons at all.
test('a declared tree’s song rows carry their one action and other rows none', () => {
  const view = new WorkspaceFilesView({}, { id: 'home' });
  view.marks = {
    ...TREE_MARKS,
    can_set_up: true,
    read_only: false,
    project_app: { name: 'REAPER', format: 'reaper' }
  };
  const columns = treeColumns(view.marks);
  assert.match(view.rowCellsHTML(setUpSong(), columns), /data-row-action="open">Open in REAPER</);
  assert.match(
    view.rowCellsHTML(notSetUpSong(), columns),
    /data-row-action="setup">Put on the map</
  );
  assert.doesNotMatch(
    view.rowCellsHTML({ id: 'c', kind: 'linkedFolder' }, columns),
    /data-row-action/
  );
  // A song whose folder is away keeps its Open, disabled, and cannot be set up.
  assert.match(
    view.rowCellsHTML(setUpSong({ state: 'unavailable', place: null }), columns),
    /data-row-action="open" disabled>Open in REAPER</
  );
  assert.doesNotMatch(
    view.rowCellsHTML(notSetUpSong({ state: 'not_browsable', place: null }), columns),
    /data-row-action/
  );
  // Each song's own app (open-in-live R6, R7): an Ableton set opens in Live, a
  // song with no app opens its workspace.
  assert.match(
    view.rowCellsHTML(
      setUpSong({ open_app: { name: 'Ableton Live', format: 'ableton' } }),
      columns
    ),
    /data-row-action="open">Open in Ableton Live</
  );
  assert.match(
    view.rowCellsHTML(setUpSong({ open_app: undefined }), columns),
    /data-row-action="workspace">Open workspace</
  );
  // A Home that cannot be written offers no Set up.
  view.marks = { ...view.marks, can_set_up: false };
  assert.doesNotMatch(view.rowCellsHTML(notSetUpSong(), columns), /data-row-action/);
});

test('a song with no app opens its workspace from its row', async t => {
  const oldWindow = globalThis.window;
  let visit;
  globalThis.window = {
    sessionStorage: { setItem: (_, value) => (visit = JSON.parse(value)) },
    workspaceCommand: {
      workspaceId: () => 'home',
      page: {
        membersPanel: {
          group: { kind: 'group', navigation_kind: 'music', id: 'home', owner_user_id: 'local' }
        }
      },
      viewMode: 'files'
    }
  };
  t.after(() => {
    globalThis.window = oldWindow;
  });
  const priorLocation = globalThis.location;
  t.after(() => {
    globalThis.location = priorLocation;
  });
  const view = new WorkspaceFilesView({}, { id: 'home' });
  view.controller = new AbortController();
  view.marks = { ...TREE_MARKS, read_only: false };
  view.members = new Map([['song-ws', { id: 'song-ws', folder_slug: 'logic-song' }]]);
  const went = [];
  const said = [];
  globalThis.location = { assign: route => went.push(route) };
  view.say = text => said.push(text);
  await view.rowAction(setUpSong({ open_app: undefined }), null);
  assert.equal(went.length, 1);
  assert.match(went[0], /logic-song/);
  assert.equal(visit.target, 'song-ws');
  assert.equal(visit.origin.mode, 'files');
  view.members = new Map();
  await view.rowAction(setUpSong({ open_app: undefined }), null);
  assert.match(said.at(-1), /could not be found/);
});

// R19: a picked sort lasts the visit; one whose column no longer shows (the
// switch turned off) gives way to the opening sort, then to name order.
test('the tree’s sort falls back when its column no longer shows', () => {
  const view = new WorkspaceFilesView({}, { id: 'home' });
  assert.equal(view.treeSortNow(), null, 'no tree, no sort');
  view.marks = {
    ...TREE_MARKS,
    tree: { ...TREE_MARKS.tree, sort: { column: 'tempo_bpm', direction: 'asc' } }
  };
  assert.deepEqual(view.treeSortNow(), { column: 'tempo_bpm', direction: 'asc' });
  view.treeSort = { column: 'track_count', direction: 'desc' };
  assert.deepEqual(view.treeSortNow(), { column: 'track_count', direction: 'desc' });
  view.marks = {
    ...view.marks,
    tree: { columns: [TREE_MARKS.tree.columns[0]], sort: { column: 'tempo_bpm', direction: 'asc' } }
  };
  assert.deepEqual(view.treeSortNow(), { column: 'name', direction: 'asc' });
});

// R25: Escape closes the panel beside a declared tree and gives focus back to
// the row that opened it; plain Files ignores Escape.
test('Escape closes a declared tree’s panel and focus goes back to the row', () => {
  const classes = new Set(['wf-reading']);
  const view = new WorkspaceFilesView(
    { classList: { remove: name => classes.delete(name) } },
    { id: 'home' }
  );
  view.tree = { scrollTop: 0 };
  view.selected = { id: 'song-row' };
  view.showPreview = true;
  const focused = [];
  view.focusRow = key => focused.push(key);
  let prevented = false;
  const escape = {
    key: 'Escape',
    target: { closest: () => null },
    preventDefault: () => (prevented = true)
  };
  view.escapePanel(escape);
  assert.equal(view.showPreview, true, 'plain Files leaves Escape alone');
  view.marks = TREE_MARKS;
  view.escapePanel(escape);
  assert.equal(prevented, true);
  assert.equal(view.showPreview, false);
  assert.ok(!classes.has('wf-reading'));
  assert.deepEqual(focused, ['song-row']);
});

// --- home-songs-first -----------------------------------------------------
// A Music Home: one fed station ("anchor") with a song set up (its own link
// "ref"), a song not set up and a plain folder; a member workspace that is not
// a song; the song list's first page holds a group and a song with none.
const RAW_SET_UP = {
  entry_id: 'e-1',
  name: 'Album-1',
  connection: 'connected',
  workspace_id: 'song-ws',
  state: 'available',
  place: { workspace_id: 'song-ws', dir_id: 'ref', path: '' },
  values: SONG_VALUES
};
const RAW_NOT_SET_UP = {
  entry_id: 'entry-1',
  name: 'Album-2',
  connection: 'catalog_only',
  state: 'available',
  place: { workspace_id: 'station', dir_id: 'anchor', path: 'Albums/Album-2' },
  values: SPARSE_VALUES
};
const listedFolder = (path, stamp, extra = {}) => ({
  id: `station/lf/anchor/${path}`,
  kind: 'linkedFolder',
  workspaceId: 'station',
  label: path.split('/').at(-1),
  meta: { dirId: 'anchor', dirName: 'anchor', path, folderStamp: stamp },
  ...extra
});
function songsHome({ songs = 'ready' } = {}) {
  const view = new WorkspaceFilesView({}, { id: 'home', kind: 'group', name: 'Home' });
  view.home = true;
  view.marks = {
    ...TREE_MARKS,
    projects: { 'stamp-album-2': 'entry-1', 'stamp-album-1': '' },
    songs: { 'song-ws': 'ref' },
    feeds: { station: 'anchor' }
  };
  view.layout = { local: true, folders: [] };
  const station = linkedRow('station', 'anchor');
  view.disk = { roots: [station, linkedRow('song-ws', 'ref')], nested: new Map() };
  const songWs = { id: 'song-ws', name: 'Album-1', kind: 'workspace' };
  const notesWs = { id: 'notes-ws', name: 'Session notes', kind: 'workspace' };
  const stationNode = {
    id: 'station',
    name: 'Station',
    kind: 'group',
    children: [songWs, notesWs]
  };
  view.members = new Map([
    ['home', { id: 'home', kind: 'group', children: [stationNode] }],
    ['station', stationNode],
    ['song-ws', songWs],
    ['notes-ws', notesWs]
  ]);
  view.membershipStatus = 'ready';
  view.songPages.set('', {
    items: [
      { group: { id: 'g-albums', label: 'Albums', folder_label: 'Music' } },
      {
        song: {
          ...RAW_NOT_SET_UP,
          entry_id: 'single',
          name: 'Single',
          place: null,
          state: 'not_browsable'
        }
      }
    ],
    next: 'cursor-2',
    status: songs
  });
  view.songPages.set('g-albums', {
    items: [{ song: RAW_SET_UP }, { song: RAW_NOT_SET_UP }],
    next: '',
    status: 'ready'
  });
  view.sections.set(station.id, {
    rows: [
      listedFolder('Albums/Album-2', 'stamp-album-2'),
      listedFolder('Filed', 'stamp-filed'),
      listedFolder('Albums/Album-1', 'stamp-album-1', {
        contentsSource: linkedRow('song-ws', 'ref')
      })
    ]
  });
  view.expanded.add(view.songsKey);
  view.expanded.add(groupRow('home', { id: 'g-albums' }).id);
  return view;
}
const childLabels = (rows, parent) => rows.filter(r => r.parent === parent).map(r => r.label);

// A1 to A3, A5, A6, A8: three sections in order, under the plugin's noun; the
// songs in their group; each song once; song folders and song workspaces left
// out of the other sections.
test('a songs-first Base lists its songs, then Other folders, then Base files and notes', () => {
  const view = songsHome();
  let rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, 'home'), ['Songs', 'Other folders', 'Base files and notes']);
  for (const old of ['Folders on this Mac', 'Linked folders', 'Stored in Ori'])
    assert.ok(!rows.some(r => r.label === old), old);
  assert.deepEqual(childLabels(rows, view.songsKey), ['Albums', 'Single', 'Show more']);
  const albums = groupRow('home', { id: 'g-albums' }).id;
  assert.deepEqual(childLabels(rows, albums), ['Album-1', 'Album-2']);
  const setUp = rows.find(r => r.label === 'Album-1');
  assert.equal(setUp.song, 'song-ws');
  assert.equal(rows.find(r => r.label === 'Album-2').project, 'entry-1');
  // Other folders: the station without its songs' folders.
  view.expanded.add(view.diskKey);
  view.expanded.add('station/l/anchor');
  rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, view.diskKey), ['anchor']);
  assert.deepEqual(childLabels(rows, 'station/l/anchor'), ['Filed']);
  // A7: a folder that holds nothing but song folders says so when opened.
  view.expanded.add('station/lf/anchor/Albums');
  view.sections.set('station/lf/anchor/Albums', {
    rows: [listedFolder('Albums/Album-2', 'stamp-album-2')]
  });
  view.sections.set('station/l/anchor', {
    rows: [listedFolder('Albums', 'stamp-albums'), listedFolder('Filed', 'stamp-filed')]
  });
  rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, 'station/lf/anchor/Albums'), [
    'Holds only songs, listed under Songs.'
  ]);
  view.sections.set('station/lf/anchor/Albums', { rows: [] });
  assert.deepEqual(childLabels(view.visibleRows(), 'station/lf/anchor/Albums'), ['Empty folder']);
  // Home files and notes: the Home's own sections and its members, no song.
  view.expanded.add(view.storedKey);
  view.expanded.add('station');
  rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, view.storedKey), ['Files', 'Notes', 'Station']);
  assert.deepEqual(childLabels(rows, 'station'), ['Files', 'Notes', 'Session notes']);
  assert.equal(rows.filter(r => r.label === 'Album-1').length, 1, 'one row for the song');
});

// A6: a song opens to its folder's contents from its place, then its Notes,
// then its Files in Ori once it is known to hold any.
test('a song opens to its folder, its Notes and, when it holds any, its Files in Ori', () => {
  const view = songsHome();
  const setUp = view.visibleRows().find(r => r.label === 'Album-1');
  view.expanded.add(setUp.id);
  view.sections.set(setUp.id, {
    rows: [{ id: 'song-ws/lf/ref/Album-1.rpp', kind: 'linkedFile', label: 'Album-1.rpp', meta: {} }]
  });
  let rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, setUp.id), ['Album-1.rpp', 'Notes']);
  view.sections.set(sectionKey('song-ws', 'files'), { rows: [] });
  assert.deepEqual(childLabels(view.visibleRows(), setUp.id), ['Album-1.rpp', 'Notes']);
  view.sections.set(sectionKey('song-ws', 'files'), { rows: [file('mix.wav')] });
  rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, setUp.id), ['Album-1.rpp', 'Notes', 'Files in Ori']);
  // Opening it asks for its folder through its place and for its stored files.
  const loaded = [];
  view.load = row => loaded.push(row.id);
  view.rows = rows;
  view.sections.delete(setUp.id);
  view.sections.delete(sectionKey('song-ws', 'files'));
  view.syncExpanded();
  assert.deepEqual(loaded.sort(), [sectionKey('song-ws', 'files'), setUp.id].sort());
});

// A10 to A12: a song that is away stays listed with its numbers, says which,
// and lists its notes and one line instead of its folder.
test('a song whose folder is away says so and lists only its notes', () => {
  const view = songsHome();
  const away = setUpSong({ state: 'not_connected', place: null });
  assert.equal(away.contentsSource, undefined);
  assert.match(view.rowMarkHTML(away), />not connected</);
  view.songPages.set('g-albums', {
    items: [{ song: { ...RAW_SET_UP, state: 'unavailable', place: null } }],
    next: '',
    status: 'ready'
  });
  const row = view.visibleRows().find(r => r.label === 'Album-1');
  view.expanded.add(row.id);
  assert.deepEqual(childLabels(view.visibleRows(), row.id), [
    'The folder is not available now.',
    'Notes'
  ]);
  assert.match(view.rowMarkHTML(row), />folder not available</);
  assert.match(
    view.rowMarkHTML(notSetUpSong({ state: 'not_browsable', place: null })),
    />not linked for browsing</
  );
  assert.match(view.rowMarkHTML(notSetUpSong()), />not on the map</);
  assert.equal(view.rowMarkHTML(setUpSong()), '');
});

// A13: the song list unread leaves every folder and workspace where it was,
// with a notice and Retry; no folder linked yet says so with Link a folder.
test('an unread song list keeps every folder listed, and no folder offers Link a folder', () => {
  const view = songsHome({ songs: 'failed' });
  view.expanded.add(view.diskKey);
  view.expanded.add('station/l/anchor');
  view.expanded.add(view.storedKey);
  view.expanded.add('station');
  let rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, view.songsKey), ['The songs could not be loaded. Retry']);
  assert.equal(rows.find(r => r.parent === view.songsKey).kind, 'songsRetry');
  assert.deepEqual(childLabels(rows, view.diskKey), ['anchor', 'ref']);
  assert.deepEqual(childLabels(rows, 'station/l/anchor'), ['Album-2', 'Filed', 'Album-1']);
  assert.deepEqual(childLabels(rows, 'station'), ['Files', 'Notes', 'Album-1', 'Session notes']);
  view.marks = { ...view.marks, feeds: {} };
  view.songPages.set('', { items: [], next: '', status: 'ready' });
  view.doors = { linkFolder: () => {} };
  rows = view.visibleRows();
  assert.deepEqual(childLabels(rows, view.songsKey), ['No folder is linked yet.', 'Link a folder']);
});

// A15: the plugin turned off: no tree in the marks, so the two original
// headings return at once; before the first marks read, a hinted Home waits.
test('a Home without a declared tree keeps the two original headings', () => {
  const view = songsHome();
  view.marks = { songs: {}, projects: {}, feeds: {} };
  assert.deepEqual(childLabels(view.visibleRows(), 'home'), [
    'Folders on this Mac',
    'Stored in Ori'
  ]);
  view.marks = undefined;
  view.treeHint = true;
  assert.deepEqual(childLabels(view.visibleRows(), 'home'), ['Loading…']);
  view.marksSettled = true;
  assert.deepEqual(childLabels(view.visibleRows(), 'home'), [
    'Folders on this Mac',
    'Stored in Ori'
  ]);
});

// Bounded reads and A9: one page at a time in the tree's sort; "Show more"
// asks for the next page; a page the list changed under is read from the top;
// a new sort reads the songs again.
test('songs are read a page at a time in the tree’s sort', async () => {
  const view = songsHome();
  view.songPages.clear();
  view.controller = new AbortController();
  view.paintTree = view.paintPreview = view.syncExpanded = () => {};
  const urls = [];
  // The list changed: any next page is refused.
  view.scopedFetch = () => async url => {
    urls.push(url);
    if (url.includes('cursor=')) return new Response('{}', { status: 409 });
    return new Response(
      JSON.stringify({ items: [{ song: RAW_SET_UP }], next_cursor: 'next-page', total: 2 })
    );
  };
  view.refreshSongs();
  await view.loadSongs('');
  assert.equal(
    urls.at(-1),
    '/api/workspaces/home/assistant-program/files-songs?sort=name&direction=asc'
  );
  assert.equal(view.songPages.get('').next, 'next-page');
  await view.loadSongs('', { more: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(urls.at(-2), /cursor=next-page/);
  assert.doesNotMatch(urls.at(-1), /cursor=/);
  assert.equal(view.songPages.get('').status, 'ready');
  assert.equal(view.songPages.get('').items.length, 1, 'the level starts over, not twice');
  view.treeSort = { column: 'tempo_bpm', direction: 'desc' };
  view.refreshSongs();
  assert.equal(view.songPages.get('').stale, true);
  view.ensureSongs('');
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.match(urls.at(-1), /sort=tempo_bpm&direction=desc$/);
});
