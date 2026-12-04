import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GroupedList,
  activeGrouping,
  headingLabel,
  headingPlace,
  viewerTimeZone
} from './project-library-groups.js';
import { ProjectLibraryPanel, libraryQuery } from './project-library.js';
import { navigationIntent } from './project-library-browser.js';

// The Songs dialog's headings (home-songs-group 1.0): the server counts and
// groups; the page keeps what it loaded of each open heading and reads the
// list again when an answer is from another revision or grouping.

const page = (heading, rows, extra = {}) => ({
  group: 'year',
  revision: 7,
  total: 6,
  groups: [
    { id: '2026', label: '2026', count: 3 },
    { id: '2025', label: '2025', count: 2 },
    { id: 'none', count: 1 }
  ],
  heading,
  rows: rows.map(id => ({ id, name: id })),
  provider_read_only: false,
  ...extra
});

test('a heading’s words: a year is its own, the last heading says what it holds', () => {
  assert.equal(headingLabel('year', { id: '2025', label: '2025' }), '2025');
  assert.equal(headingLabel('year', { id: 'none' }), 'No save date');
  assert.equal(headingLabel('folder', { id: 'a'.repeat(64), label: 'Album One' }), 'Album One');
  assert.equal(headingLabel('folder', { id: 'none' }), 'Not in a folder');
});

test('two folders of one name each name their linked folder, as Files does', () => {
  assert.equal(
    headingPlace({ label: 'Album One', folder_label: 'Main', shared_name: true }),
    'Main'
  );
  assert.equal(headingPlace({ label: 'Album Two', folder_label: 'Main' }), '');
  assert.equal(headingPlace({ id: 'none' }), '');
});

test('a folder grouping sends no time zone and is remembered like a year', () => {
  const params = new URLSearchParams(
    libraryQuery({ grouping: 'folder', heading: 'f'.repeat(64), timeZone: 'Asia/Tokyo' })
  );
  assert.equal(params.get('group'), 'folder');
  assert.equal(params.get('time_zone'), null);
  assert.equal(activeGrouping({ group: 'folder', text: '' }), 'folder');
  assert.equal(navigationIntent({ query: { group: 'folder' } }).query.group, 'folder');
});

test('the list is flat while the search box has text, and grouped once it is cleared', () => {
  assert.equal(activeGrouping({ group: 'year', text: '' }), 'year');
  assert.equal(activeGrouping({ group: 'year', text: '  ' }), 'year');
  assert.equal(activeGrouping({ group: 'year', text: 'night' }), '');
  assert.equal(activeGrouping({ group: '', text: '' }), '');
  assert.equal(activeGrouping({ group: 'style', text: '' }), '', 'an unknown grouping is none');
});

test('the browser’s own zone is sent, so a song sits under the year its row shows', () => {
  const intl = zone => ({
    DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: zone }) })
  });
  assert.equal(viewerTimeZone(intl('Asia/Tokyo')), 'Asia/Tokyo');
  assert.equal(viewerTimeZone(intl(undefined)), '');
  assert.equal(
    viewerTimeZone({
      DateTimeFormat: () => {
        throw new Error('no Intl');
      }
    }),
    ''
  );
});

test('the query names the grouping, its heading, the zone for a year and a song to show', () => {
  const params = new URLSearchParams(
    libraryQuery({ grouping: 'year', heading: '2025', timeZone: 'Asia/Tokyo', song: 'night' })
  );
  assert.equal(params.get('group'), 'year');
  assert.equal(params.get('heading'), '2025');
  assert.equal(params.get('time_zone'), 'Asia/Tokyo');
  assert.equal(params.get('song'), 'night');
  const more = new URLSearchParams(
    libraryQuery({ grouping: 'year', heading: '2025', cursor: 'c1', song: 'night' })
  );
  assert.equal(more.get('song'), null, 'a song places a first page only');
  const flat = new URLSearchParams(libraryQuery({ heading: '2025', timeZone: 'UTC', song: 'x' }));
  for (const key of ['group', 'heading', 'time_zone', 'song']) assert.equal(flat.get(key), null);
});

test('the grouping is remembered for the Home; which headings were open is not', () => {
  const kept = navigationIntent({
    query: { group: 'year', sort: 'last_saved', direction: 'desc' },
    headings: [{ id: '2025', pages: 2 }]
  });
  assert.equal(kept.query.group, 'year');
  assert.equal('headings' in kept, false);
  assert.equal(navigationIntent({ query: { group: 'style' } }).query.group, undefined);
});

test('a grouped list keeps each open heading’s rows and refuses another revision or grouping', () => {
  const list = new GroupedList('year', page('2026', ['a1', 'a2'], { next_cursor: 'c1' }));
  assert.deepEqual(
    list.headings.map(heading => heading.id),
    ['2026', '2025', 'none']
  );
  assert.equal(list.isOpen('2026'), true);
  assert.equal(list.cursor('2026'), 'c1');
  assert.equal(list.hasMore(), true);
  assert.equal(list.take('2025', page('2025', ['b1', 'b2'])), true);
  assert.deepEqual(
    list.rows().map(row => row.id),
    ['a1', 'a2', 'b1', 'b2'],
    'the loaded rows run in heading order'
  );
  assert.equal(list.take('2026', page('2026', ['a3']), true), true);
  assert.deepEqual(
    list.rows().map(row => row.id),
    ['a1', 'a2', 'a3', 'b1', 'b2']
  );
  assert.equal(list.cursor('2026'), '');
  assert.deepEqual(list.openIntent(), [
    { id: '2026', pages: 2 },
    { id: '2025', pages: 1 }
  ]);
  // Another revision, another grouping, another heading's songs: stale.
  assert.equal(list.take('none', page('none', ['n'], { revision: 8 })), false);
  assert.equal(list.take('none', page('none', ['n'], { group: 'folder' })), false);
  assert.equal(list.take('none', page('2025', ['b1'])), false);
  assert.equal(list.take('none', null), false);
  assert.equal(list.isOpen('none'), false);
  list.close('2025');
  assert.deepEqual(
    list.rows().map(row => row.id),
    ['a1', 'a2', 'a3'],
    'a closed heading’s rows are no longer loaded'
  );
});

// A Songs panel over a fake page: filter controls by id, nothing drawn.
function groupedPanel(values = {}) {
  const controls = Object.fromEntries(
    Object.entries({
      projectLibrarySort: 'last_saved',
      projectLibraryDirection: 'desc',
      projectLibraryGroup: 'year',
      ...values
    }).map(([id, value]) => [id, { value }])
  );
  controls.projectLibraryRows = { replaceChildren() {}, append() {} };
  controls.projectLibraryMore = { hidden: true, disabled: false };
  controls.projectLibraryCount = { textContent: '' };
  globalThis.document = {
    getElementById: id => controls[id] || null,
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home', surface: 'songs' });
  panel.state = { provider_read_only: false };
  panel.status = text => panel.messages.push(text);
  panel.messages = [];
  for (const method of [
    'renderAppliedFilters',
    'renderRows',
    'renderQueueControls',
    'saveBrowserNavigation'
  ])
    panel[method] = () => {};
  panel.paths = [];
  panel.answer = () => assert.fail('no answer prepared');
  panel.request = async path => {
    const params = new URLSearchParams(path.split('?')[1]);
    panel.paths.push(params);
    return panel.answer(params);
  };
  return { panel, controls };
}

function withDocument(t) {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
}

test('a grouped search reads the headings and opens the one the answer names', async t => {
  withDocument(t);
  const { panel } = groupedPanel();
  panel.answer = () => page('2026', ['a1', 'a2'], { next_cursor: 'c1' });
  await panel.search(false);
  const [params] = panel.paths;
  assert.equal(params.get('group'), 'year');
  assert.equal(params.get('folder_sections'), '1');
  assert.equal(params.get('heading'), null);
  assert.equal(params.get('cursor'), null);
  assert.equal(params.get('time_zone'), viewerTimeZone());
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'a2']
  );
  assert.equal(panel.cursor, '', 'the list’s own More stays hidden');
  assert.equal(document.getElementById('projectLibraryMore').hidden, true);
  assert.equal(document.getElementById('projectLibraryCount').textContent, '2 of 6 projects');
});

test('typing makes the list flat, and clearing the box brings the headings back', async t => {
  withDocument(t);
  const { panel, controls } = groupedPanel({ projectLibrarySearch: 'night' });
  panel.answer = () => ({ rows: [{ id: 'n1' }], total: 1, provider_read_only: false });
  await panel.search(false, { typing: true });
  assert.equal(panel.paths[0].get('group'), null);
  assert.equal(panel.grouped, null);
  controls.projectLibrarySearch.value = '';
  panel.answer = () => page('2026', ['a1']);
  await panel.search(false, { typing: true });
  assert.equal(panel.paths[1].get('group'), 'year');
  assert.ok(panel.grouped);
});

test('a link’s song opens its own heading; a re-read keeps the headings that were open', async t => {
  withDocument(t);
  const { panel } = groupedPanel();
  panel.answer = () => page('2025', ['b1', 'b2']);
  await panel.search(false, { song: 'b2' });
  assert.equal(panel.paths[0].get('song'), 'b2');
  assert.equal(panel.grouped.isOpen('2025'), true);
  // A re-read after a bulk edit: 2026 with two pages, then 2025.
  panel.paths = [];
  panel.answer = params => {
    const heading = params.get('heading');
    if (heading === '2026' && !params.get('cursor'))
      return page('2026', ['a1'], { next_cursor: 'c1' });
    if (heading === '2026') return page('2026', ['a2']);
    return page('2025', ['b1', 'b2']);
  };
  await panel.search(false, {
    song: 'b2',
    headings: [
      { id: '2026', pages: 2 },
      { id: '2025', pages: 1 },
      { id: '2019', pages: 1 }
    ]
  });
  assert.deepEqual(
    panel.paths.map(params => [params.get('heading'), params.get('cursor'), params.get('song')]),
    [
      ['2026', null, null],
      ['2026', 'c1', null],
      ['2025', null, null]
    ],
    'a heading that is gone is not asked for'
  );
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'a2', 'b1', 'b2']
  );
});

test('a re-read that meets a changed list starts again once', async t => {
  withDocument(t);
  const { panel } = groupedPanel();
  // 2026 is read at revision 7, then 2025 answers at 8: the list changed, so
  // both are read again, at 8.
  panel.answer = (() => {
    const answers = [
      page('2026', ['a1'], { revision: 7 }),
      page('2025', ['b1'], { revision: 8 }), // the list changed
      page('2026', ['a1', 'a9'], { revision: 8 }),
      page('2025', ['b1'], { revision: 8 })
    ];
    return () => answers.shift();
  })();
  await panel.search(false, {
    headings: [
      { id: '2026', pages: 1 },
      { id: '2025', pages: 1 }
    ]
  });
  assert.equal(panel.paths.length, 4);
  assert.equal(panel.grouped.revision, 8);
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'a9', 'b1']
  );
});

test('opening a heading reads it under the list’s own query; a stale answer reloads the list', async t => {
  withDocument(t);
  const { panel, controls } = groupedPanel({ projectLibraryStage: 'mixing' });
  panel.answer = () => page('2026', ['a1']);
  await panel.search(false);
  // A filter changed but not applied: the heading still reads the list's query.
  controls.projectLibraryStage.value = 'idea';
  panel.answer = () => page('2025', ['b1', 'b2']);
  await panel.toggleHeading('2025');
  const opened = panel.paths.at(-1);
  assert.equal(opened.get('heading'), '2025');
  assert.equal(opened.get('stage'), 'mixing');
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'b1', 'b2']
  );
  // Closing forgets the rows; no read.
  const reads = panel.paths.length;
  await panel.toggleHeading('2025');
  assert.equal(panel.paths.length, reads);
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1']
  );
  // The library changed meanwhile: the list is read again, never shown stale.
  const reloads = [];
  const reload = panel.reloadChangedList;
  panel.reloadChangedList = async (...args) => {
    reloads.push(args);
  };
  panel.answer = () => page('none', ['n1'], { revision: 9 });
  await panel.toggleHeading('none');
  assert.deepEqual(reloads, [['none', false]]);
  assert.equal(panel.grouped.isOpen('none'), false);
  // The re-read keeps 2026 open and opens the heading that was pressed.
  panel.reloadChangedList = reload;
  panel.renderRanges = () => {};
  panel.paths = [];
  panel.answer = params =>
    params.get('heading') === 'none'
      ? page('none', ['n1'], { revision: 9 })
      : page('2026', ['a1'], { revision: 9 });
  await panel.reloadChangedList('none', false);
  assert.deepEqual(
    panel.paths.map(params => params.get('heading')),
    ['2026', 'none']
  );
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'n1']
  );
  assert.equal(panel.messages.at(-1), 'The list changed while it was open, so it was read again.');
});

test('More inside a heading sends its cursor; a refused cursor reloads the list', async t => {
  withDocument(t);
  const { panel } = groupedPanel();
  panel.answer = () => page('2026', ['a1'], { next_cursor: 'c1' });
  await panel.search(false);
  panel.answer = () => page('2026', ['a2'], { next_cursor: 'c2' });
  await panel.readHeading('2026', true);
  const more = panel.paths.at(-1);
  assert.equal(more.get('heading'), '2026');
  assert.equal(more.get('cursor'), 'c1');
  assert.equal(more.get('song'), null);
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'a2']
  );
  let reloaded = 0;
  panel.reloadChangedList = async () => {
    reloaded++;
  };
  panel.answer = () => {
    throw Object.assign(new Error('Project library changed'), { status: 409 });
  };
  await panel.readHeading('2026', true);
  assert.equal(reloaded, 1);
  // Any other failure says so and keeps what is loaded.
  panel.answer = () => {
    throw Object.assign(new Error('offline'), { status: 503 });
  };
  await panel.readHeading('2026', true);
  assert.equal(reloaded, 1);
  assert.equal(panel.messages.at(-1), 'offline');
  assert.deepEqual(
    panel.rows.map(row => row.id),
    ['a1', 'a2']
  );
});

test('nothing matches: no headings, and the empty line', async t => {
  withDocument(t);
  const { panel, controls } = groupedPanel();
  controls.projectLibraryEmpty = { hidden: true };
  panel.answer = () => ({
    group: 'year',
    revision: 7,
    total: 0,
    rows: [],
    provider_read_only: false
  });
  await panel.search(false);
  assert.deepEqual(panel.grouped.headings, []);
  assert.deepEqual(panel.rows, []);
  assert.equal(controls.projectLibraryEmpty.hidden, false);
});

test('a link opened in a fresh page keeps the Home’s grouping and opens its song’s heading', async t => {
  withDocument(t);
  const { panel, controls } = groupedPanel({ projectLibraryGroup: '' }); // the page's default
  panel.renderRanges = () => {};
  const selected = [];
  panel.browser.select = async (id, tab) => selected.push([id, tab]);
  panel.pendingBrowserIntent = navigationIntent({
    query: { group: 'year', stage: 'mixing', sort: 'last_saved', direction: 'desc' }
  });
  panel.linkArrival = { song: 'b2', tab: 'sessions' };
  panel.answer = () => page('2025', ['b1', 'b2']);
  assert.equal(await panel.restoreBrowserResults(), true);
  assert.equal(controls.projectLibraryGroup.value, 'year');
  const [params] = panel.paths;
  assert.equal(params.get('group'), 'year');
  assert.equal(params.get('song'), 'b2');
  assert.equal(params.get('stage'), null, 'a link sets no other remembered filter');
  assert.equal(panel.grouped.isOpen('2025'), true);
  assert.deepEqual(selected, [['b2', 'sessions']]);
});

test('Select loaded projects selects the open headings’ rows and says more exist', async t => {
  withDocument(t);
  const { panel } = groupedPanel();
  panel.answer = () => page('2026', ['a1', 'a2']);
  await panel.search(false);
  panel.toggleSelectAll();
  assert.deepEqual([...panel.selectedProjects], ['a1', 'a2']);
  assert.match(panel.messages.at(-1), /loaded projects only/);
});
