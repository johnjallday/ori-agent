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
  loadLinkedPage
} from './home-tree-sources.js';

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
// answer; values show only on rows Files marks as songs, formatted by the
// Project shelf's code, and an unknown value is an empty cell.
const TREE_MARKS = {
  songs: { 'song-ws': 'ref' },
  projects: { stamp: 'entry-1' },
  tree: {
    columns: [
      { id: 'last_saved', label: 'Last saved', kind: 'last_saved' },
      { id: 'tempo_bpm', label: 'Tempo', kind: 'tempo' },
      { id: 'length_seconds', label: 'Length', kind: 'length' },
      { id: 'track_count', label: 'Tracks', kind: 'track_count' }
    ]
  },
  values: {
    songs: {
      'song-ws': {
        last_saved_at: new Date().toISOString(),
        facts: { tempo_bpm: 92, tempo_varies: true, length_seconds: 221, track_count: 14 }
      }
    },
    projects: { 'entry-1': { facts: { track_count: 3 } } }
  }
};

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
  const song = TREE_MARKS.values.songs['song-ws'];
  assert.equal(treeCellText(song, saved), 'Saved today');
  assert.equal(treeCellText(song, tempo), '92, varies');
  assert.equal(treeCellText(song, length), '3:41');
  assert.equal(treeCellText(song, tracks), '14');
  const sparse = TREE_MARKS.values.projects['entry-1'];
  assert.equal(treeCellText(sparse, saved), '');
  assert.equal(treeCellText(sparse, tempo), '');
  assert.equal(treeCellText(sparse, tracks), '3');
  assert.equal(treeCellText(null, tempo), '');
});

test('only rows Files marks as songs get values; every row keeps aligned cells', () => {
  const view = new WorkspaceFilesView({}, { id: 'home' });
  view.marks = TREE_MARKS;
  const columns = treeColumns(TREE_MARKS);
  const onMap = view.rowCellsHTML({ id: 'a', song: 'song-ws' }, columns);
  assert.match(onMap, /<span class="visually-hidden">Tempo: <\/span>92, varies/);
  assert.match(onMap, /<span class="visually-hidden">Tracks: <\/span>14/);
  const notSetUp = view.rowCellsHTML({ id: 'b', project: 'entry-1' }, columns);
  assert.match(notSetUp, /Tracks: <\/span>3/);
  const plain = view.rowCellsHTML({ id: 'c', kind: 'linkedFolder' }, columns);
  assert.equal((plain.match(/class="wf-cell"/g) || []).length, 4);
  assert.doesNotMatch(plain, /visually-hidden/);
  // A key no mark holds shows nothing, even if a value were sent for it.
  assert.doesNotMatch(view.rowCellsHTML({ id: 'd', song: 'other' }, columns), /visually-hidden/);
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
    project_app: { name: 'REAPER', format: 'reaper' },
    values: {
      ...TREE_MARKS.values,
      songs: {
        'song-ws': { ...TREE_MARKS.values.songs['song-ws'], entry_id: 'e-1', format: 'reaper' }
      }
    }
  };
  const columns = treeColumns(view.marks);
  assert.match(
    view.rowCellsHTML({ id: 'a', song: 'song-ws' }, columns),
    /data-row-action="open">Open in REAPER</
  );
  assert.match(
    view.rowCellsHTML({ id: 'b', project: 'entry-1' }, columns),
    /data-row-action="setup">Set up</
  );
  assert.doesNotMatch(
    view.rowCellsHTML({ id: 'c', kind: 'linkedFolder' }, columns),
    /data-row-action/
  );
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
