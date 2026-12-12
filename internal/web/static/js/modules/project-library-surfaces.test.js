import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectLibraryPanel, songsDialogURL } from './project-library.js';

// One list implementation serves two pages (home-songs-list 1.0): Team and
// settings holds the folder controls ("folders"), the Home's Songs dialog the
// list ("songs"). Each half skips the other's reads.

const RENDERS = [
  'renderArrangementPlanning',
  'renderFormats',
  'renderRoots',
  'renderSharing',
  'renderSongDetails',
  'renderSetupNext',
  'restoreQueue',
  'renderQueueControls',
  'loadSummary',
  'renderSongsWords',
  'renderReading',
  'renderRecent',
  'renderPendingLinks',
  'renderProposals',
  'renderArrangementHistory',
  'renderCollections',
  'restoreBrowserResults',
  'renderResume',
  'focusArrival'
];
const FOLDERS_ONLY = [
  'renderArrangementPlanning',
  'renderSharing',
  'renderSongDetails',
  'renderSetupNext',
  'renderReading',
  'renderRecent',
  'renderPendingLinks',
  'renderProposals',
  'renderArrangementHistory',
  'renderResume'
];
const SONGS_ONLY = [
  'renderFormats',
  'restoreQueue',
  'renderQueueControls',
  'renderCollections',
  'restoreBrowserResults'
];

function element(id) {
  return {
    id,
    hidden: false,
    disabled: false,
    textContent: '',
    href: '',
    focused: 0,
    focus() {
      this.focused++;
    },
    addEventListener() {},
    setAttribute() {}
  };
}

function page(ids = []) {
  const elements = new Map(ids.map(id => [id, element(id)]));
  return {
    elements,
    document: {
      getElementById: id => elements.get(id) || null,
      querySelector: () => null,
      querySelectorAll: () => []
    }
  };
}

function withDocument(t, doc) {
  const prior = globalThis.document;
  globalThis.document = doc;
  t.after(() => {
    globalThis.document = prior;
  });
}

async function refreshCalls(surface, state = { initialized: true, provider_read_only: false }) {
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    surface
  });
  const calls = [];
  for (const name of RENDERS)
    panel[name] = async () => {
      calls.push(name);
    };
  panel.status = () => {};
  panel.request = async path => {
    calls.push(path);
    return state;
  };
  await panel.refresh();
  return calls;
}

test('Team and settings reads the folder controls and never the list', async t => {
  withDocument(t, page().document);
  const calls = await refreshCalls('folders');
  for (const name of FOLDERS_ONLY) assert.ok(calls.includes(name), `${name} runs`);
  for (const name of SONGS_ONLY) assert.ok(!calls.includes(name), `${name} must not run`);
  assert.deepEqual(
    calls.filter(call => call.startsWith('/')),
    ['/roots'],
    'only the Home read itself; the renderers make their own'
  );
});

test('the Songs dialog reads the list and never the folder controls', async t => {
  withDocument(t, page().document);
  const calls = await refreshCalls('songs');
  for (const name of SONGS_ONLY) assert.ok(calls.includes(name), `${name} runs`);
  for (const name of FOLDERS_ONLY) assert.ok(!calls.includes(name), `${name} must not run`);
  assert.ok(calls.includes('loadSummary'), 'both read the words');
});

test('a page built with neither name holds both halves, in the order the shelf read them', async t => {
  withDocument(t, page().document);
  const calls = await refreshCalls('');
  assert.deepEqual(
    calls.filter(call => !call.startsWith('/')),
    // The resume notes come after focus: they never hold up the list.
    RENDERS.filter(name => name !== 'focusArrival' && name !== 'renderResume').concat(
      'focusArrival',
      'renderResume'
    )
  );
});

test('the Songs dialog shows Retry when the list cannot be read (B15)', async t => {
  const doc = page([
    'projectLibraryUnavailable',
    'projectLibraryRetry',
    'projectLibraryFoldersLink',
    'projectLibraryContent'
  ]);
  doc.elements.get('projectLibraryUnavailable').hidden = true;
  withDocument(t, doc.document);
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    surface: 'songs'
  });
  const messages = [];
  panel.status = text => messages.push(text);
  panel.focusArrival = () => {};
  panel.request = async () => {
    throw new Error('The library could not be read.');
  };
  await panel.refresh();
  assert.equal(doc.elements.get('projectLibraryUnavailable').hidden, false);
  assert.equal(doc.elements.get('projectLibraryRetry').hidden, false);
  assert.equal(doc.elements.get('projectLibraryFoldersLink').hidden, true);
  assert.equal(doc.elements.get('projectLibraryContent').hidden, true);
  assert.equal(messages.at(-1), 'The library could not be read.');
});

test('a Home with no song list says so in the dialog and points to Team and settings', async t => {
  const doc = page([
    'projectLibraryUnavailable',
    'projectLibraryRetry',
    'projectLibraryFoldersLink',
    'projectLibraryContent'
  ]);
  withDocument(t, doc.document);
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    surface: 'songs'
  });
  const messages = [];
  panel.status = text => messages.push(text);
  panel.focusArrival = () => {};
  panel.request = async () => ({ initialized: false });
  await panel.refresh();
  assert.match(messages.at(-1), /no song list yet/);
  assert.equal(doc.elements.get('projectLibraryRetry').hidden, true);
  const folders = doc.elements.get('projectLibraryFoldersLink');
  assert.equal(folders.hidden, false);
  assert.equal(folders.href, '/workspaces/music-home/assistant#projectLibraryPanel');
});

test('the dialog link names only a valid song and, with it, a known tab', () => {
  assert.equal(songsDialogURL('music-home'), '/workspaces/music-home?panel=songs');
  assert.equal(
    songsDialogURL('music-home', { song: 'entry-1', tab: 'sessions' }),
    '/workspaces/music-home?panel=songs&song=entry-1&tab=sessions'
  );
  assert.equal(
    songsDialogURL('music-home', { song: 'entry-1', tab: 'everything' }),
    '/workspaces/music-home?panel=songs&song=entry-1'
  );
  assert.equal(
    songsDialogURL('music-home', { song: '../../etc', tab: 'files' }),
    '/workspaces/music-home?panel=songs'
  );
  assert.equal(songsDialogURL('', { song: 'entry-1' }), '');
  // The lead's line about new songs with no tags asks for the round on them.
  assert.equal(
    songsDialogURL('music-home', { round: 'new' }),
    '/workspaces/music-home?panel=songs&round=new'
  );
  assert.equal(
    songsDialogURL('music-home', { round: 'all' }),
    '/workspaces/music-home?panel=songs'
  );
  assert.equal(
    songsDialogURL('music-home', { song: 'entry-1', round: 'new' }),
    '/workspaces/music-home?panel=songs&song=entry-1',
    'never over a song'
  );
});

test('on Team and settings a control that showed a song opens the Songs dialog on it', async t => {
  withDocument(t, page().document);
  const prior = globalThis.location;
  const assigned = [];
  globalThis.location = { assign: route => assigned.push(route), search: '', hash: '' };
  t.after(() => {
    globalThis.location = prior;
  });
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    surface: 'folders'
  });
  let selected = 0;
  panel.browser.select = async () => {
    selected++;
  };
  await panel.details('entry-1', null, 'sessions');
  assert.deepEqual(assigned, ['/workspaces/music-home?panel=songs&song=entry-1&tab=sessions']);
  assert.equal(selected, 0, 'no pane opens on a page without the list');
  assert.equal(await panel.search(false), false, 'and no list is read');
});

test('a link into the dialog shows its song on its tab, wherever the song falls, and nothing else', async t => {
  withDocument(t, page().document);
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    surface: 'songs'
  });
  panel.browser.changed = () => {};
  const searches = [];
  panel.search = async (more, options) => {
    searches.push({ more, options });
    panel.rows = [{ id: 'first-page-song' }];
    return true;
  };
  const selected = [];
  panel.browser.select = async (entry, tab) => selected.push({ entry, tab });
  panel.pendingBrowserIntent = {
    query: { text: 'kept' },
    pages: 3,
    selected: 'other',
    tab: 'files'
  };
  panel.linkArrival = { song: 'deep-song', tab: 'sessions' };
  await panel.restoreBrowserResults();
  assert.deepEqual(selected, [{ entry: 'deep-song', tab: 'sessions' }]);
  assert.equal(
    searches.length,
    1,
    'one page: the link does not page through the remembered results'
  );
  assert.equal(panel.linkArrival, null, 'the link is used once');
  assert.equal(panel.focusPane, true);
  assert.equal(panel.selectedProjects.size, 0, 'arriving ticks nothing for a bulk edit');
});

test('Team and settings clears its loading line once its folders are read, and keeps an action’s message', async t => {
  const doc = page(['projectLibraryStatus']);
  withDocument(t, doc.document);
  const line = doc.elements.get('projectLibraryStatus');
  const read = async text => {
    line.textContent = text;
    const panel = new ProjectLibraryPanel({
      workspaceId: 'home',
      workspaceSlug: 'h',
      surface: 'folders'
    });
    for (const name of RENDERS) panel[name] = async () => {};
    panel.request = async () => ({ initialized: true, provider_read_only: false });
    await panel.refresh();
    return line.textContent;
  };
  assert.equal(await read('Loading folders…'), '');
  assert.equal(await read('Scan complete: 5 names checked.'), 'Scan complete: 5 names checked.');
});

test('an old link to a song’s session notes on Team and settings opens the dialog on them', async t => {
  withDocument(t, page(['projectLibraryPanel']).document);
  const prior = globalThis.location;
  const replaced = [];
  globalThis.location = {
    hash: '#project-session=entry-7',
    search: '',
    replace: route => replaced.push(route),
    assign: () => assert.fail('a saved link is replaced, not added to history')
  };
  t.after(() => {
    globalThis.location = prior;
  });
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    program: { is_station: true },
    surface: 'folders'
  });
  panel.refresh = async () => assert.fail('the page leaves before reading anything');
  await panel.init();
  assert.deepEqual(replaced, ['/workspaces/music-home?panel=songs&song=entry-7&tab=sessions']);
});

test('the Songs dialog reads the Home when it opens, not when it is built', async t => {
  withDocument(t, page(['projectLibraryPanel']).document);
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'music-home',
    program: { is_station: true },
    surface: 'songs'
  });
  let refreshes = 0;
  panel.refresh = async () => {
    refreshes++;
  };
  panel.restoreBrowserNavigation = async () => {};
  panel.initBrowser = () => {};
  panel.resumeFromIntegration = async () => {};
  await panel.init();
  assert.equal(refreshes, 0);
  await panel.open({ song: 'entry-1', tab: 'files' });
  assert.equal(refreshes, 1);
  assert.deepEqual(panel.linkArrival, { song: 'entry-1', tab: 'files' });
  await panel.open({ song: '<script>' });
  assert.equal(panel.linkArrival, null, 'an id that is not one is ignored');
  assert.equal(refreshes, 2, 'and the list is still read again');
});
