import test from 'node:test';
import assert from 'node:assert/strict';
import {
  interiorFor,
  interiorHTML,
  incoming,
  bindInterior,
  openQuickLibraryLink,
  librarySummary
} from './workspace-interior.js';

function fixture(kind = 'downloads') {
  const manager = 'Jo <Lee>';
  const dir = { id: 'd', source: 'reference', overview_room: { kind, manager } };
  const page = {
    workspaceId: 'w',
    workspace: { name: 'Renamed', shared_data: { anchor_directory_reference_id: 'd' } },
    directoriesLoaded: true,
    directories: [dir],
    isWorkspaceEntryAgent: name => name === manager
  };
  return { page, dir, manager };
}

test('the host-verified anchor and its live manager, never the title or incidental link, select a room', () => {
  const { page, dir } = fixture();
  const c = { page, isGroupWorkspace: () => false, agentCharacterHTML: () => 'portrait' };
  assert.match(interiorHTML(c), /Mailroom.*Jo &lt;Lee&gt;/);
  for (const change of [
    { missing: true },
    { internal: true },
    { on_map: true },
    { id: 'other' },
    { source: 'attachment' },
    { overview_room: { kind: 'downloads', manager: 'Old' } }
  ]) {
    page.directories = [{ ...dir, ...change }];
    assert.equal(interiorFor(page), null);
  }
  page.workspace.name = 'Downloads';
  page.directories = [{ id: 'd', source: 'reference', downloads: true }];
  assert.equal(interiorFor(page), null);
  page.directories = [dir];
  for (const ws of [{ kind: 'group' }, { designation: 'personal_hq' }, { id: 'previous' }])
    assert.equal(interiorFor({ ...page, workspace: { ...page.workspace, ...ws } }), null);
  assert.equal(interiorFor({ ...page, directoriesLoadFailed: true }), null);
});

test('Library keeps guided, hired and exact linked owners without accepting incidental links', () => {
  const { page, dir, manager } = fixture('documents');
  assert.equal(interiorFor(page).kind, 'documents');
  page.documentsManager = { name: manager };
  dir.overview_room.kind = 'downloads';
  assert.equal(interiorFor(page), null);
  delete page.documentsManager;
  delete dir.overview_room;
  assert.equal(interiorFor(page), null);
  page.documentsManager = { name: manager, needsVerification: true };
  assert.equal(interiorFor(page), null);
  page.documentsManager.needsVerification = false;
  page.documentsManager.libraryUnavailable = true;
  assert.equal(interiorFor(page), null);
  page.documentsManager.libraryUnavailable = false;
  assert.equal(interiorFor(page).kind, 'documents');
  page.workspace = { shape: 'managed' };
  page.documentsManager.linkedFolder = 'other';
  assert.equal(interiorFor(page), null);
  page.documentsManager.linkedFolder = 'd';
  assert.equal(interiorFor(page).dir, dir);
  page.documentsManager.name = 'Former manager';
  assert.equal(interiorFor(page), null);
});

test('Overview opens the manager’s first look without granting Library access or reviving a stale anchor', () => {
  const { page, manager, dir } = fixture('documents');
  let opens = 0;
  const control = { isConnected: true };
  const c = {
    page,
    isGroupWorkspace: () => false,
    agentCharacterHTML: () => 'portrait',
    viewMode: 'details',
    container: {
      querySelector: selector => (selector === '[data-documents-first-look]' ? control : null)
    }
  };
  assert.doesNotMatch(interiorHTML(c), /data-documents-first-look/);
  page.documentsManager = {
    name: manager,
    openFirstLook(fromOverview) {
      assert.equal(fromOverview, true);
      opens++;
    }
  };
  assert.match(interiorHTML(c), /data-documents-first-look.*First look/);
  page.documentsManager.libraryUnavailable = true;
  assert.equal(interiorFor(page), null);
  assert.doesNotMatch(interiorHTML(c), /data-interior-search/);
  assert.match(interiorHTML(c), /data-documents-first-look/);
  bindInterior(c);
  assert.equal(opens, 0);
  control.onclick();
  assert.equal(opens, 1);
  dir.missing = true;
  assert.equal(interiorHTML(c), '');
  control.onclick();
  dir.missing = false;
  c.viewMode = 'map';
  control.onclick();
  assert.equal(opens, 1);
});

test('a collection link cannot open a second Library or take over a guided or unverifiable one', () => {
  const { page, dir, manager } = fixture('documents');
  for (const state of [
    { openedLibraryLink: true },
    { documentsManager: { name: manager } },
    { directories: [{ ...dir, missing: true }] },
    { directories: [{ ...dir, overview_room: { kind: 'desktop', manager } }] }
  ]) {
    const visit = { ...page, ...state };
    openQuickLibraryLink(visit);
    assert.equal(visit.openedLibraryLink, state.openedLibraryLink);
    assert.equal(visit.library, undefined);
  }
});

test('Library uses approved recent names, collections and proposed dates; an unavailable index does not look empty', () => {
  assert.equal(librarySummary({ unavailable: true }), null);
  assert.match(librarySummary({}).note, /Review filename access/);
  assert.match(librarySummary({ filenames: true }).note, /Filenames only/);
  const view = librarySummary({
    filenames: true,
    content: true,
    partial: true,
    recent: ['Invoice'],
    collections: ['Travel'],
    dates: ['2030-05-01']
  });
  assert.match(view.note, /incomplete/);
  assert.equal(view.rows[0][0], 'Invoice');
  assert.deepEqual(
    view.links.map(l => l[0]),
    ['shelves', 'board']
  );
});

test('Overview separates pending discovery and same-title shortcuts from indexed shelves', () => {
  const view = librarySummary({
    folder_shelf: {
      pending: 2,
      items: [
        { id: 'a', title: 'Studio' },
        { id: 'b', title: 'Studio' }
      ]
    },
    collections: ['Indexed']
  });
  assert.deepEqual(
    view.links.map(link => link[0]),
    ['review', 'collection', 'collection-1', 'shelves', 'board']
  );
  assert.deepEqual(view.shortcuts, { collection: 'a', 'collection-1': 'b' });
});

test('Downloads lists only display facts, caps rows and uses the inbox’s unique linked match', () => {
  const answer = {
    count: 6,
    heading: '6 loose files',
    names: ['Travel Receipt.pdf', 'Travel-Food.pdf', 'C', 'D', 'E', 'F']
  };
  const places = [{ name: 'Travel' }, { name: 'Food' }];
  const view = incoming(answer, places);
  assert.equal(view.rows.length, 4);
  assert.deepEqual(view.rows.slice(0, 2), [
    ['Travel Receipt.pdf', 'Name matches Travel'],
    ['Travel-Food.pdf', '']
  ]);
  assert.match(incoming(answer, null).note, /unavailable/);
  assert.equal(incoming(null, places), null);
  assert.equal(incoming({ ...answer, readOnly: true }, places).disabled, true);
  assert.match(incoming({ count: 0, partial: true, names: [] }, places).title, /Incomplete/);
  assert.equal(incoming({ count: 0, names: [] }, places).title, 'No loose files');
});

test('Quick setup has no listing, suggestion, look or write until asked; departed rooms discard late reads', async t => {
  const { page } = fixture();
  const calls = [];
  let complete;
  const original = globalThis.window;
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  t.after(() => {
    globalThis.window = original;
  });
  t.mock.method(globalThis, 'fetch', url => {
    calls.push(url);
    return new Promise(resolve => {
      complete = resolve;
    });
  });
  const field = {};
  const host = { isConnected: true, querySelector: () => field, addEventListener() {} };
  const c = { page, viewMode: 'details', container: { querySelector: () => host } };
  bindInterior(c);
  bindInterior(c);
  assert.deepEqual(calls, []);
  assert.match(field.innerHTML, /Show incoming files/);
  c.interior.activate('open');
  c.viewMode = 'map';
  bindInterior(c);
  complete(Response.json({ directory_references: page.directories }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['/api/workspaces/w']);
  assert.equal(c.interior, null);
});
