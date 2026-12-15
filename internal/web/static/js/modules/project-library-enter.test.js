import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ProjectLibraryPanel,
  TYPING_PAUSE_MS,
  libraryQuery,
  songRowAction,
  songRowBlocked,
  songRowNote
} from './project-library.js';

// Type a name and press Enter to open a song (home-songs-list B3, B4, B9).

const app = { name: 'Studio', format: 'studio' };
const setUp = {
  id: 'a',
  name: 'Night Drive',
  connection: 'connected',
  workspace_id: 'ws-a',
  format: 'studio',
  open_app: { name: 'Studio', format: 'studio' }
};
const notSetUp = {
  id: 'b',
  name: 'Glass Hours',
  connection: 'catalog_only',
  last_observed_availability: 'available'
};

test('a row offers the Open or Put on the map its row in Files offers', () => {
  const writable = { readOnly: false, app };
  assert.deepEqual(songRowAction(setUp, writable), {
    kind: 'open',
    label: 'Open in Studio',
    app: 'Studio'
  });
  assert.deepEqual(songRowAction(notSetUp, writable), { kind: 'setup', label: 'Put on the map' });
  assert.deepEqual(
    songRowAction({ ...notSetUp, last_observed_availability: 'ambiguous' }, writable),
    { kind: 'setup', label: 'Put on the map' },
    'a folder with two project files is set up, which asks which one'
  );
  // The app is the song's own, as the server names it, not the Base's: a song
  // on the map opens in its app on a Base with no app of its own (open-in-live
  // R1, R6), and a song with no app opens its workspace (R7).
  assert.deepEqual(songRowAction(setUp, { readOnly: false, app: null }).label, 'Open in Studio');
  const noApp = { readOnly: false, app };
  assert.deepEqual(songRowAction({ ...setUp, open_app: undefined }, noApp), {
    kind: 'workspace',
    label: 'Open workspace'
  });
  // No button: read-only, no workspace, a link to review, not found.
  assert.equal(songRowAction(setUp, { readOnly: true, app }), null);
  assert.equal(songRowAction(notSetUp, { readOnly: true, app }), null);
  assert.equal(songRowAction({ ...setUp, open_app: undefined }, { readOnly: true, app }), null);
  assert.equal(songRowAction({ ...setUp, workspace_id: '' }, writable), null);
  assert.equal(songRowAction({ ...setUp, connection: 'needs_review' }, writable), null);
  assert.equal(
    songRowAction({ ...notSetUp, last_observed_availability: 'unavailable' }, writable),
    null
  );
});

test('a song not on the map that no app on the Base opens says so in place of the button', () => {
  const writable = { readOnly: false, app };
  const logic = { ...notSetUp, format: 'logic' };
  assert.equal(songRowAction(logic, writable), null);
  assert.equal(songRowNote(logic, writable), 'No app on this Base opens it');
  assert.match(songRowBlocked(logic, writable), /No app on this Base opens .*put on the map/);
  // Only what the row already carries: no format, no note, the button stays.
  assert.equal(songRowNote({ ...notSetUp, format: '' }, writable), '');
  assert.deepEqual(songRowAction({ ...notSetUp, format: '' }, writable).label, 'Put on the map');
  assert.equal(songRowNote(logic, { readOnly: true, app }), '');
  assert.equal(songRowNote({ ...setUp, format: 'logic' }, writable), '');
});

test('each song is offered by its own team: the formats exactly one team takes', () => {
  // A Base with REAPER's team and the plain team (plain-song-team R8, R9).
  const formats = { one: ['studio', 'logic', 'ableton'] };
  const writable = { readOnly: false, app, formats };
  const logic = { ...notSetUp, format: 'logic' };
  assert.deepEqual(songRowAction(logic, writable), { kind: 'setup', label: 'Put on the map' });
  assert.equal(songRowNote(logic, writable), '');
  assert.deepEqual(songRowAction({ ...notSetUp, format: 'studio' }, writable), {
    kind: 'setup',
    label: 'Put on the map'
  });
  // A format no team takes keeps today's words (R11).
  const other = { ...notSetUp, format: 'other' };
  assert.equal(songRowAction(other, writable), null);
  assert.equal(songRowNote(other, writable), 'No app on this Base opens it');
  // Without the REAPER team, a REAPER song is the one no app opens.
  const plainOnly = { readOnly: false, app: null, formats: { one: ['logic', 'ableton'] } };
  assert.equal(
    songRowNote({ ...notSetUp, format: 'studio' }, plainOnly),
    'No app on this Base opens it'
  );
  // A song on the map opens in its own app (open-in-live R6, R7): an Ableton
  // set in Live, a Logic song (no app) in its workspace.
  assert.deepEqual(
    songRowAction(
      { ...setUp, format: 'ableton', open_app: { name: 'Ableton Live', format: 'ableton' } },
      writable
    ),
    { kind: 'open', label: 'Open in Ableton Live', app: 'Ableton Live' }
  );
  assert.deepEqual(songRowAction({ ...setUp, format: 'logic', open_app: undefined }, writable), {
    kind: 'workspace',
    label: 'Open workspace'
  });
});

test('a song whose format two teams take is held and says so (R10)', () => {
  const formats = { one: ['studio'], ambiguous: ['ableton'] };
  const writable = { readOnly: false, app, formats };
  const live = { ...notSetUp, format: 'ableton' };
  assert.equal(songRowAction(live, writable), null);
  assert.equal(songRowNote(live, writable), 'More than one plugin on this Base opens it');
  assert.match(songRowBlocked(live, writable), /More than one plugin .* turned off/);
  assert.deepEqual(
    songRowAction({ ...notSetUp, format: 'studio' }, writable).label,
    'Put on the map'
  );
});

test('a row with no button says why', () => {
  assert.match(songRowBlocked(setUp, { readOnly: true, app }), /read-only/);
  assert.match(
    songRowBlocked({ ...setUp, connection: 'needs_review' }, { readOnly: false, app }),
    /review/
  );
  // No line says a song is in the wrong format for another app (R7).
  for (const blocked of [
    songRowBlocked({ ...setUp, workspace_id: '' }, { readOnly: false, app }),
    songRowBlocked({ ...setUp, workspace_id: '', open_app: undefined }, { readOnly: false, app })
  ]) {
    assert.match(blocked, /cannot be opened from here/);
    assert.doesNotMatch(blocked, /format/);
  }
  assert.match(
    songRowBlocked(
      { ...notSetUp, last_observed_availability: 'unavailable' },
      { readOnly: false, app }
    ),
    /not found at the last scan/
  );
});

test('only the Songs dialog asks for the owner’s read with each song’s workspace', () => {
  assert.equal(new URLSearchParams(libraryQuery({})).has('folder_sections'), false);
  assert.equal(
    new URLSearchParams(libraryQuery({ folderSections: true })).get('folder_sections'),
    '1'
  );
});

function songsPanel() {
  globalThis.document = {
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const panel = new ProjectLibraryPanel({
    workspaceId: 'home',
    workspaceSlug: 'h',
    surface: 'songs'
  });
  panel.status = text => panel.messages.push(text);
  panel.messages = [];
  return panel;
}

test('typing sends one request when it pauses, not one per keystroke', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panel = songsPanel();
  const searches = [];
  panel.runSearch = async (more, options) => {
    searches.push(options);
    return true;
  };
  for (let i = 0; i < 5; i++) {
    panel.scheduleTypingSearch();
    t.mock.timers.tick(TYPING_PAUSE_MS - 10);
  }
  assert.equal(searches.length, 0);
  t.mock.timers.tick(20);
  assert.deepEqual(searches, [{ typing: true }]);
});

test('a late answer never replaces a newer one', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const tbody = { replaceChildren() {}, append() {} };
  const more = { hidden: false, disabled: false };
  const count = { textContent: '' };
  globalThis.document = {
    getElementById: id =>
      ({ projectLibraryRows: tbody, projectLibraryMore: more, projectLibraryCount: count })[id] ||
      null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home', surface: 'songs' });
  panel.status = () => {};
  panel.renderAppliedFilters = () => {};
  panel.renderRows = () => {};
  panel.saveBrowserNavigation = () => {};
  const answers = [];
  panel.request = (path, { signal }) =>
    new Promise((resolve, reject) => {
      answers.push({ path, resolve });
      signal.addEventListener('abort', () =>
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      );
    });
  const slow = panel.search(false, { typing: true });
  const fast = panel.search(false, { typing: true });
  answers[1].resolve({ rows: [{ id: 'newer' }], total: 1, provider_read_only: false });
  await fast;
  answers[0].resolve({ rows: [{ id: 'older' }], total: 1, provider_read_only: false });
  await slow.catch(() => {});
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['newer']
  );
  assert.match(answers[0].path, /folder_sections=1/);
});

test('Enter waits for the answer to what was typed, then does what the first row offers', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const panel = songsPanel();
  panel.state = { provider_read_only: false };
  panel.projectApp = app;
  let release;
  panel.runSearch = () =>
    new Promise(resolve => {
      release = () => {
        panel.rows = [setUp, notSetUp];
        resolve(true);
      };
    });
  const opened = [];
  panel.post = async (path, body) => {
    opened.push({ path, body });
    return { suppressed: true };
  };
  panel.scheduleTypingSearch(); // typed, not yet asked
  const enter = panel.openFirstRow();
  await Promise.resolve();
  assert.deepEqual(opened, [], 'nothing opens before the answer');
  release();
  await enter;
  assert.deepEqual(opened, [{ path: '/projects/a/open-in-app', body: { workspace_id: 'ws-a' } }]);
  assert.match(panel.messages.at(-1), /Desktop launches are disabled/);
});

test('Enter on a song on the map with no app opens its workspace, its link checked first', async t => {
  const prior = globalThis.document;
  const priorLocation = globalThis.location;
  t.after(() => {
    globalThis.document = prior;
    globalThis.location = priorLocation;
  });
  const panel = songsPanel();
  panel.state = { provider_read_only: false };
  panel.rows = [{ ...setUp, format: 'logic', open_app: undefined }];
  const asked = [];
  panel.request = async path => {
    asked.push(path);
    return { state: 'connected', workspace_id: 'ws-a' };
  };
  panel.workspaceRoute = async id => `/workspaces/${id}-page`;
  panel.post = async () => assert.fail('a song with no app is never opened in an app');
  panel.saveBrowserNavigation = () => {};
  const went = [];
  globalThis.location = { assign: route => went.push(route) };
  await panel.openFirstRow();
  assert.deepEqual(asked, ['/projects/a/activation']);
  assert.deepEqual(went, ['/workspaces/ws-a-page']);
  assert.ok(!panel.messages.some(text => /format/.test(text)));
});

test('Enter on a song not set up starts the review and sets nothing up', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const panel = songsPanel();
  panel.state = { provider_read_only: false };
  panel.projectApp = app;
  panel.rows = [notSetUp];
  const reviews = [];
  panel.openSetupSheet = (trigger, entry) => reviews.push(entry);
  panel.post = async () => assert.fail('Enter must not set anything up');
  await panel.openFirstRow();
  assert.deepEqual(reviews, ['b']);
});

test('Enter on a row that cannot be opened does nothing and says why; no match says so', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const panel = songsPanel();
  panel.state = { provider_read_only: true };
  panel.projectApp = app;
  panel.rows = [setUp];
  panel.post = async () => assert.fail('a read-only Home opens nothing');
  panel.openSetupSheet = () => assert.fail('a read-only Home sets nothing up');
  await panel.openFirstRow();
  assert.match(panel.messages.at(-1), /read-only/);
  panel.rows = [];
  await panel.openFirstRow();
  assert.match(panel.messages.at(-1), /Nothing matches/);
});
