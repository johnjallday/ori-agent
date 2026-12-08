import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LibraryBrowserState,
  ReadEpoch,
  navigationIntent,
  readNavigation,
  saveNavigation,
  rowException,
  savedMetadataTime
} from './project-library-browser.js';

import { ProjectLibraryPanel } from './project-library.js';

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const record = id => ({ row: { id, name: id } });

test('narrow inspection scrolls its focused heading below the navbar and honors an explicit tab', async t => {
  const previousDocument = globalThis.document;
  const previousMatchMedia = globalThis.matchMedia;
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.matchMedia = previousMatchMedia;
  });
  const calls = [];
  const header = { scrollIntoView: options => calls.push(['scroll-header', options]) };
  const heading = {
    focus: options => calls.push(['focus', options]),
    closest: selector => {
      assert.equal(selector, '.project-library-pane-head');
      return header;
    }
  };
  globalThis.document = {
    getElementById: id => (id === 'projectLibraryPaneTitle' ? heading : null)
  };
  globalThis.matchMedia = () => ({ matches: true });
  const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
  panel.browser.select = async (id, tab) => calls.push(['select', id, tab]);
  await panel.details('entry', null, 'sessions');
  assert.deepEqual(calls, [
    ['select', 'entry', 'sessions'],
    ['focus', { preventScroll: true }],
    ['scroll-header', { block: 'start', behavior: 'instant' }]
  ]);
});

test('a link to a song in a narrow Songs dialog brings the pane’s head into view, once', t => {
  const previousDocument = globalThis.document;
  const previousMatchMedia = globalThis.matchMedia;
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.matchMedia = previousMatchMedia;
  });
  const calls = [];
  const header = { scrollIntoView: options => calls.push(['scroll-header', options]) };
  const heading = {
    focus: options => calls.push(['focus-title', options]),
    closest: selector => {
      assert.equal(selector, '.project-library-pane-head');
      return header;
    }
  };
  const search = { focus: options => calls.push(['focus-search', options]) };
  globalThis.document = {
    getElementById: id =>
      ({
        projectLibraryPaneTitle: heading,
        projectLibrarySearch: search,
        projectLibraryContent: { hidden: false }
      })[id] || null,
    querySelectorAll: () => []
  };
  const arrive = ({ narrow, linked = true }) => {
    calls.length = 0;
    globalThis.matchMedia = query => {
      assert.equal(query, '(max-width: 900px)');
      return { matches: narrow };
    };
    const panel = new ProjectLibraryPanel({ workspaceId: 'home', surface: 'songs' });
    panel.browser.selected = 'song';
    panel.handoffEntry = linked ? 'song' : '';
    panel.focusPane = linked;
    panel.focusArrival();
    return panel;
  };

  // The dialog's own controls can fill a narrow window, with the pane under
  // them: the focused title is scrolled to, never left below the fold.
  const panel = arrive({ narrow: true });
  assert.deepEqual(calls, [
    ['focus-title', { preventScroll: true }],
    ['scroll-header', { block: 'start', behavior: 'instant' }]
  ]);
  calls.length = 0;
  panel.focusArrival();
  assert.deepEqual(calls, [], 'a later refresh never scrolls or takes focus again');

  // Beside the list in a wide dialog, the pane is already at the top.
  arrive({ narrow: false });
  assert.deepEqual(calls, [['focus-title', { preventScroll: true }]]);

  // No linked song: the cursor is in the search box and nothing scrolls.
  arrive({ narrow: true, linked: false });
  assert.deepEqual(calls, [['focus-search', { preventScroll: true }]]);
});

function handoffBrowser(t) {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const ui = { focused: null, scrolls: [] };
  const make = (tag, dataset = {}) => ({
    tag,
    dataset,
    children: [],
    attributes: {},
    listeners: {},
    classList: new Set(),
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren(...items) {
      this.children = items;
    },
    addEventListener(name, listener) {
      this.listeners[name] = listener;
    },
    focus() {
      ui.focused = this;
    },
    scrollIntoView() {
      ui.scrolls.push(this);
    },
    closest() {
      return null;
    }
  });
  const el = {};
  for (const suffix of ['PaneTitle', 'Back', 'Title', 'Tabs', 'Browser', 'TabPanel', 'Search'])
    el[`projectLibrary${suffix}`] = make(suffix);
  el.projectLibraryBrowser.classList.toggle = () => {};
  el.projectLibraryBrowser.classList.remove = () => {};
  const rows = [make('button', { libraryEntry: 'a' }), make('button', { libraryEntry: 'b' })];
  for (const row of rows) row.classList.remove = key => row.classList.delete(key);
  const trigger = make('button', { librarySessionEntry: 'b' });
  const triggers = [trigger];
  globalThis.document = {
    createElement: make,
    getElementById: id => el[id],
    querySelectorAll: selector =>
      ({
        '[data-library-entry]': rows,
        '[data-library-session-entry]': triggers
      })[selector] || []
  };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
  panel.rows = rows.map(row => ({ id: row.dataset.libraryEntry, name: 'Same song name' }));
  return { panel, el, rows, trigger, triggers, ui };
}

test('handoff requests only exact metadata and Sessions, then focuses the matching loaded row once', async t => {
  const { panel, el, rows, trigger, ui } = handoffBrowser(t);
  const requests = [];
  panel.request = async (path, options) => {
    assert.equal(options.method, undefined);
    requests.push(path);
    if (path === '/projects/b') return { row: panel.rows[1] };
    if (path === '/projects/b/sessions') return { total: 0 };
    assert.fail(`Unexpected request: ${path}`);
  };
  panel.selectedProjects.add('a');
  await panel.details('b', trigger, 'sessions');
  assert.equal(ui.focused, el.projectLibraryPaneTitle);
  assert.equal(el.projectLibraryPaneTitle.textContent, 'Same song name');
  assert.equal(panel.browser.tab, 'sessions');
  assert.deepEqual(requests, ['/projects/b', '/projects/b/sessions']);
  panel.backToLibrary();
  assert.equal(ui.focused, rows[1]);
  assert.equal(rows[0].classList.has('is-handoff-return'), false);
  assert.equal(rows[1].classList.has('is-handoff-return'), true);
  assert.deepEqual([...panel.selectedProjects], ['a']);
  assert.equal(panel.browser.selected, '');
  rows[1].listeners.blur();
  assert.equal(rows[1].classList.has('is-handoff-return'), false);
});

test('off-page and lost details return to their exact trigger or the heading, never a namesake', async t => {
  const { panel, el, rows, trigger, triggers, ui } = handoffBrowser(t);
  rows.pop();
  panel.rows.pop();
  panel.request = async path =>
    path.endsWith('/sessions') ? { total: 0 } : { row: { id: 'b', name: 'Same song name' } };
  await panel.details('b', trigger, 'sessions');
  panel.backToLibrary();
  assert.equal(ui.focused, trigger);
  assert.equal(rows[0].classList.has('is-handoff-return'), false);
  panel.request = async () => {
    throw new Error('Gone');
  };
  await panel.details('b', trigger, 'sessions');
  assert.equal(el.projectLibraryPaneTitle.textContent, 'Project unavailable');
  triggers.pop();
  panel.backToLibrary();
  assert.equal(ui.focused, el.projectLibraryTitle);
  assert.equal(el.projectLibraryTitle.attributes.tabindex, '-1');
});

test('Sessions evidence wins over an earlier writable detail and a shared note never projects a connection', async t => {
  const { panel, el, trigger } = handoffBrowser(t);
  panel.state = { provider_read_only: false };
  panel.request = async path =>
    path.endsWith('/sessions')
      ? {
          provider_read_only: true,
          total: 2,
          rows: [
            {
              goal: 'Shared goal',
              recap: 'Shared recap',
              shared_from_project: { workspace_id: 'historical-child' }
            },
            { goal: 'Unfinished goal' }
          ]
        }
      : { provider_read_only: false, row: { id: 'b', name: 'Song', connection: 'catalog_only' } };
  await panel.details('b', trigger, 'sessions');
  const text = element => [element.textContent, ...element.children.map(text)].join(' ');
  const pane = text(el.projectLibraryTabPanel);
  assert.match(pane, /Read-only: the Base provider is unavailable/);
  assert.match(pane, /Catalog only.*User-authored linked-project recap: Shared recap/);
  assert.match(pane, /Unfinished goal/);
  assert.doesNotMatch(pane, /Plan a session|Wrap up session|Connected workspace|Open .* workspace/);
});

test('return and Home changes cancel pending handoff history without late paint or focus', async t => {
  const { panel, el, rows, trigger, ui } = handoffBrowser(t);
  const reads = [];
  panel.request = (path, options) => {
    if (path === '/projects/b') return Promise.resolve({ row: panel.rows[1] });
    assert.equal(path, '/projects/b/sessions');
    const wait = deferred();
    reads.push({ ...wait, signal: options.signal });
    return wait.promise;
  };
  await panel.details('b', trigger, 'sessions');
  panel.backToLibrary();
  assert.equal(reads[0].signal.aborted, true);
  reads[0].resolve({ total: 1, rows: [{ goal: 'Old history' }] });
  await Promise.resolve();
  assert.equal(ui.focused, rows[1]);
  await panel.details('b', trigger, 'sessions');
  panel.browser.setHome('another');
  const afterSwitch = el.projectLibraryTabPanel.children;
  assert.equal(reads[1].signal.aborted, true);
  reads[1].resolve({ total: 1, rows: [{ goal: 'Wrong Home' }] });
  await Promise.resolve();
  assert.equal(el.projectLibraryTabPanel.children, afterSwitch);
  assert.equal(ui.scrolls.length, 3); // Two explicit inspections and one Back only.
});

test('rapid selection cancels A; a late A cannot overwrite B or invoke mutations', async () => {
  const pending = [],
    changes = [];
  const state = new LibraryBrowserState({
    home: 'home',
    request: (path, options) => {
      const read = deferred();
      pending.push({ ...read, path, options });
      return read.promise;
    },
    changed: state => changes.push([state.selected, state.status])
  });
  const a = state.select('a');
  const b = state.select('b');
  assert.equal(state.selected, 'b');
  assert.equal(state.status, 'loading', 'feedback is synchronous, before any response');
  assert.ok(pending[0].options.signal.aborted);
  pending[1].resolve(record('b'));
  await b;
  pending[0].resolve(record('a'));
  await a;
  assert.equal(state.detail.row.id, 'b');
  assert.deepEqual(
    pending.map(read => read.path),
    ['/projects/a', '/projects/b']
  );
  assert.deepEqual(changes.at(-1), ['b', 'ready']);
});

test('failed detail clears old actions; wrong or removed entry never becomes ready', async () => {
  const state = new LibraryBrowserState({ home: 'home', request: async () => record('a') });
  await state.select('a');
  await state.select('b');
  assert.equal(state.status, 'error');
  assert.equal(state.detail, null);
  state.request = async () => {
    throw new Error('Removed');
  };
  await state.select('b');
  assert.equal(state.error, 'Removed');
  state.clear();
  assert.equal(state.selected, '');
});

test('Home switch and unmount invalidate all detail and tab work', async () => {
  const wait = deferred();
  const state = new LibraryBrowserState({ home: 'one', request: () => wait.promise });
  const done = state.select('a', 'files');
  const tab = state.tabRead.begin();
  state.setHome('two');
  assert.equal(tab.current(), false);
  wait.resolve(record('a'));
  await done;
  assert.equal(state.selected, '');
  assert.equal(state.detail, null);
  assert.equal(state.tab, 'overview');
  let calls = 0;
  state.request = async () => {
    calls++;
    return record('b');
  };
  state.destroy();
  await state.select('b');
  assert.equal(calls, 0);
});

test('changing tabs cancels prior work without starting implicit reads', async () => {
  let calls = 0;
  const state = new LibraryBrowserState({
    home: 'home',
    request: async () => {
      calls++;
      return record('a');
    }
  });
  await state.select('a');
  const read = state.tabRead.begin();
  state.changeTab('sessions');
  assert.equal(read.current(), false);
  assert.equal(calls, 1);
  state.changeTab('invented');
  assert.equal(state.tab, 'sessions');
});

test('list epochs also drop a stale error after a fresh result', () => {
  const read = new ReadEpoch();
  const first = read.begin(),
    second = read.begin();
  assert.equal(first.current(), false);
  assert.equal(second.current(), true);
  read.cancel();
  assert.equal(second.current(), false);
});

test('navigation allowlist is bounded and drops content, paths, tokens and unknown filters', () => {
  const intent = navigationIntent({
    pages: 200,
    selected: '/private/source',
    tab: 'evil',
    query: {
      text: '/private/project',
      rootID: '/private/root',
      // A column ID is a valid remembered sort (home-songs-list B6), checked
      // against the Home's columns on restore; a malformed one is dropped.
      sort: 'Bogus/../sort',
      stage: 'writing',
      token: 'secret'
    },
    detail: { contents: 'private' },
    cursor: 'old',
    token: 'secret',
    scroll: -1
  });
  assert.deepEqual(intent, {
    version: 1,
    query: { stage: 'writing', sort: 'name', direction: 'asc' },
    pages: 20,
    selected: '',
    tab: 'overview',
    scroll: 0
  });
  assert.equal(navigationIntent({ query: { text: '界'.repeat(41) } }).query.text, undefined);
});

test('storage is per-user/Home intent only and tolerates malformed or blocked storage', () => {
  const values = new Map();
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value)
  };
  saveNavigation(storage, 'local', 'home', {
    selected: 'entry',
    tab: 'sessions',
    pages: 4,
    query: { text: 'Zebra' }
  });
  assert.equal(readNavigation(storage, 'local', 'home').selected, 'entry');
  assert.equal(readNavigation(storage, 'other', 'home'), null);
  assert.equal(readNavigation(storage, 'local', 'other'), null);
  saveNavigation(storage, '', 'home', { selected: 'no' });
  assert.equal(values.size, 1);
  assert.equal(readNavigation({ getItem: () => '{' }, 'local', 'home'), null);
  assert.equal(readNavigation({ getItem: () => '{"version":2}' }, 'local', 'home'), null);
  assert.equal(
    readNavigation(
      {
        getItem: () => {
          throw new Error('blocked');
        }
      },
      'local',
      'home'
    ),
    null
  );
});

test('bulk checkboxes and inspection buttons have separate state and never invoke open', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const element = tag => ({
    tag,
    children: [],
    dataset: {},
    listeners: {},
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren() {
      this.children = [];
    },
    setAttribute() {},
    addEventListener(event, fn) {
      this.listeners[event] = fn;
    }
  });
  const rows = element('tbody');
  globalThis.document = {
    createElement: element,
    getElementById: id => (id === 'projectLibraryRows' ? rows : null)
  };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
  panel.state = { provider_read_only: false };
  panel.rows = [{ id: 'entry', name: 'Project', connection: 'connected', fields_revision: 1 }];
  panel.renderQueueControls = () => {};
  panel.openRow = () => {
    throw new Error('inspection must never open or activate');
  };
  panel.details = async id => {
    panel.browser.selected = id;
  };
  panel.renderRows();
  const row = rows.children[0];
  const target = row.children[0].children[0];
  assert.equal(target.tag, 'label', 'the label owns a large target, not the checkbox glyph');
  assert.equal(target.className, 'project-library-pick');
  const checkbox = target.children[0];
  assert.equal(checkbox.tag, 'input');
  assert.match(row.children[1].children[0].className, /modern-btn modern-btn-secondary/);
  checkbox.checked = true;
  checkbox.listeners.change();
  assert.equal(panel.selectedProjects.has('entry'), true);
  assert.equal(panel.browser.selected, '');
  row.children[1].children[0].listeners.click();
  assert.equal(panel.browser.selected, 'entry');
  assert.equal(panel.selectedProjects.size, 1);
  checkbox.checked = false;
  checkbox.listeners.change();
  assert.equal(panel.selectedProjects.size, 0);
  assert.equal(panel.browser.selected, 'entry');
});

test('unset Go timestamps are unknown, not year-one activity', () => {
  assert.equal(savedMetadataTime('0001-01-01T00:00:00Z'), '');
  assert.equal(savedMetadataTime('invalid'), '');
  assert.equal(savedMetadataTime(undefined), '');
  assert.notEqual(savedMetadataTime('2026-10-01T12:00:00Z'), '');
});

test('fresh restoration replays loaded pages, not old cursors, and handles a removed selection', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const scroll = { scrollTop: 0 };
  globalThis.document = {
    getElementById: id => (id === 'projectLibraryListScroll' ? scroll : null)
  };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
  panel.browser.changed = () => {};
  panel.saveBrowserNavigation = () => {};
  panel.pendingBrowserIntent = { pages: 3, selected: 'b', tab: 'sessions', scroll: 90, query: {} };
  const calls = [];
  panel.search = async more => {
    calls.push(more);
    panel.rows = [{ id: 'b' }];
    panel.cursor = 'fresh-page';
    return true;
  };
  panel.browser.request = async () => record('b');
  await panel.restoreBrowserResults();
  assert.deepEqual(calls, [false, true, true]);
  assert.equal(panel.browser.selected, 'b');
  assert.equal(panel.browser.tab, 'sessions');
  assert.equal(scroll.scrollTop, 90);
  panel.status = text => calls.push(text);
  panel.pendingBrowserIntent = { pages: 1, selected: 'removed', query: {} };
  await panel.restoreBrowserResults();
  assert.equal(panel.browser.selected, '');
  assert.match(calls.at(-1), /no longer in these results/);
});

test('a user search interrupts restoration before old selection or additional pages can return', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  globalThis.document = { getElementById: () => null };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
  panel.browser.changed = () => {};
  panel.pendingBrowserIntent = { pages: 4, selected: 'old', query: {} };
  const wait = deferred();
  let calls = 0;
  panel.search = () => {
    calls++;
    return wait.promise;
  };
  const done = panel.restoreBrowserResults();
  panel.restoreRead.cancel();
  wait.resolve();
  await done;
  assert.equal(panel.browser.selected, '');
  assert.equal(calls, 1);
});

test('a stale paging cursor keeps loaded rows and removes the misleading More action', async t => {
  const prior = globalThis.document;
  t.after(() => {
    globalThis.document = prior;
  });
  const more = { disabled: false, hidden: false };
  globalThis.document = { getElementById: id => (id === 'projectLibraryMore' ? more : null) };
  const panel = new ProjectLibraryPanel({ workspaceId: 'home' });
  panel.rows = [{ id: 'kept' }];
  panel.cursor = 'stale';
  panel.renderAppliedFilters = () => {};
  const messages = [];
  panel.status = text => messages.push(text);
  panel.request = async () => {
    throw new Error('Library changed; refresh');
  };
  await panel.search(true);
  assert.deepEqual(panel.rows, [{ id: 'kept' }]);
  assert.equal(panel.cursor, '');
  assert.equal(more.hidden, true);
  assert.equal(more.disabled, false);
  assert.match(messages.at(-1), /Library changed/);
});

test('rows surface actionable saved exceptions, not routine connection or invented activity', () => {
  assert.equal(
    rowException({ connection: 'catalog_only', last_observed_availability: 'not_scanned' }),
    ''
  );
  assert.equal(
    rowException({ connection: 'connected', last_observed_availability: 'available' }),
    ''
  );
  assert.match(rowException({ connection: 'needs_review' }), /link needs review/);
  assert.match(rowException({ last_observed_availability: 'revoked_source' }), /consent ended/);
});
