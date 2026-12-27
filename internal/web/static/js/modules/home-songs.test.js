import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HomeSongs,
  OPEN_SONGS_EVENT,
  SONGS_CLOSED_EVENT,
  listEntryPage,
  songsButtonView,
  songsLinkRequest,
  withoutSongsLink
} from './home-songs.js';

// A small DOM: elements with data attributes, children and the few methods
// the module uses.
function fakeElement(doc, tag) {
  const el = {
    tagName: tag.toUpperCase(),
    dataset: {},
    attributes: {},
    children: [],
    parent: null,
    textContent: '',
    listeners: {},
    focused: 0,
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    },
    getAttribute(name) {
      return name in this.attributes ? this.attributes[name] : null;
    },
    blur() {
      if (doc.activeElement === this) doc.activeElement = doc.body;
    },
    addEventListener(type, handler) {
      (this.listeners[type] ||= []).push(handler);
    },
    dispatch(type) {
      for (const handler of this.listeners[type] || []) handler({ type });
    },
    append(...nodes) {
      for (const node of nodes) {
        node.parent = this;
        this.children.push(node);
      }
    },
    appendChild(node) {
      this.append(node);
      return node;
    },
    insertBefore(node, before) {
      node.parent = this;
      const at = this.children.indexOf(before);
      this.children.splice(at < 0 ? this.children.length : at, 0, node);
      return node;
    },
    remove() {
      if (!this.parent) return;
      this.parent.children = this.parent.children.filter(child => child !== this);
      this.parent = null;
    },
    focus() {
      this.focused++;
      doc.activeElement = this;
    },
    all() {
      return this.children.flatMap(child => [child, ...child.all()]);
    },
    querySelector(selector) {
      const name = /^\[data-([a-z-]+)\]$/.exec(selector)?.[1];
      if (!name) return null;
      const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      return this.all().find(node => key in node.dataset) || null;
    }
  };
  return el;
}

function fakeDocument() {
  const doc = { activeElement: null, listeners: {}, head: null, body: null };
  doc.createElement = tag => fakeElement(doc, tag);
  doc.head = doc.createElement('head');
  doc.body = doc.createElement('body');
  const host = doc.createElement('span');
  host.dataset.cmdProgramDestinations = '';
  const team = doc.createElement('a');
  team.dataset.assistantProgramEntry = '';
  host.append(team);
  doc.body.append(host);
  doc.host = host;
  doc.team = team;
  doc.querySelector = selector => {
    if (selector === '[data-cmd-program-destinations]') return host;
    if (selector.startsWith('link[')) return {}; // the list's stylesheets are on the page
    return doc.body.querySelector(selector);
  };
  doc.querySelectorAll = selector => {
    const name = /^\[data-([a-z-]+)\]$/.exec(selector)?.[1];
    if (!name) return [];
    const key = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    return doc.body.all().filter(node => key in node.dataset);
  };
  doc.addEventListener = (type, handler) => {
    (doc.listeners[type] ||= []).push(handler);
  };
  // The page's <template>: cloning it yields the dialog with its ids.
  const ids = new Map();
  doc.getElementById = id => ids.get(id) || null;
  doc.template = {
    content: {
      cloneNode() {
        const dialog = doc.createElement('dialog');
        dialog.open = false;
        // As a browser does it: opening remembers what had the focus, closing
        // hands the focus back to it at once, and the close event comes
        // after. `doc.closeLater` makes "after" a later turn, as it is in a
        // browser; a test then sees what a page's message would see between.
        dialog.showModal = () => {
          dialog.returnTo = doc.activeElement;
          dialog.open = true;
        };
        dialog.close = () => {
          dialog.open = false;
          doc.activeElement = dialog.returnTo;
          if (doc.closeLater) queueMicrotask(() => dialog.dispatch('close'));
          else dialog.dispatch('close');
        };
        const close = doc.createElement('button');
        const noun = doc.createElement('span');
        noun.dataset.songsNoun = '';
        const count = doc.createElement('span');
        count.dataset.songsCount = '';
        dialog.append(noun, count, close);
        ids.set('projectLibraryDialog', dialog);
        ids.set('projectLibraryDialogClose', close);
        return dialog;
      }
    }
  };
  ids.set('projectLibrarySongsTemplate', doc.template);
  return doc;
}

function json(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function songs({
  summary = json(200, { initialized: true, kept: 42 }),
  search = '',
  doc = fakeDocument(),
  surfaceHost,
  // The server's mark on the workspace page: a plugin page stands in for the
  // button.
  marked = false
} = {}) {
  if (marked) doc.body.dataset.projectListEntry = '1';
  const calls = { fetch: [], replace: [], replaced: [], panels: [], opens: [], timers: [] };
  const win = {
    location: {
      pathname: '/workspaces/music-home',
      search,
      hash: '',
      replace: route => calls.replace.push(route)
    },
    history: { state: null, replaceState: (_state, _title, url) => calls.replaced.push(url) },
    // Kept, not run: the button is never drawn off a timer.
    setTimeout: (callback, delay) => calls.timers.push({ callback, delay })
  };
  if (surfaceHost) win.WorkspaceSurfaceHost = surfaceHost;
  class FakePanel {
    constructor(options) {
      this.options = options;
      calls.panels.push(this);
    }
    async init() {}
    async open(request) {
      calls.opens.push(request);
    }
  }
  const home = new HomeSongs({
    workspaceId: 'home-id',
    workspaceSlug: 'music-home',
    program: { is_station: true, songs_noun: 'Songs' },
    fetchImpl: async url => {
      calls.fetch.push(url);
      return typeof summary === 'function' ? summary() : summary;
    },
    doc,
    win,
    loadList: async () => ({ ProjectLibraryPanel: FakePanel })
  });
  return { home, doc, calls };
}

const button = doc => doc.host.querySelector('[data-home-songs]');
const label = doc => {
  const b = button(doc);
  return b
    ? `${b.querySelector('[data-home-songs-noun]').textContent}${b.querySelector('[data-home-songs-count]').textContent}`
    : null;
};

test('the button says the noun alone while it loads, then the songs the Home keeps', () => {
  assert.deepEqual(songsButtonView({ noun: 'Songs' }), { visible: true, noun: 'Songs', count: '' });
  assert.deepEqual(songsButtonView({ noun: 'Songs', summary: { initialized: true, kept: 42 } }), {
    visible: true,
    noun: 'Songs',
    count: '42'
  });
  assert.deepEqual(songsButtonView({ summary: { initialized: true, kept: 0 } }), {
    visible: true,
    noun: 'Projects',
    count: '0'
  });
  assert.equal(songsButtonView({ noun: 'Songs', summary: { initialized: false } }).visible, false);
  assert.deepEqual(
    songsButtonView({ noun: 'Songs', summary: null }),
    { visible: true, noun: 'Songs', count: '' },
    'an unreadable list still has its button; the dialog says why (B15)'
  );
});

test('a link asks for the dialog, one valid song and, with it, one known tab', () => {
  assert.equal(songsLinkRequest(''), null);
  assert.equal(songsLinkRequest('?panel=assistant'), null);
  assert.deepEqual(songsLinkRequest('?panel=songs'), { song: '', tab: '' });
  assert.deepEqual(songsLinkRequest('?panel=songs&song=e-1&tab=sessions'), {
    song: 'e-1',
    tab: 'sessions'
  });
  assert.deepEqual(songsLinkRequest('?panel=songs&song=e-1&tab=other'), { song: 'e-1', tab: '' });
  assert.deepEqual(songsLinkRequest('?panel=songs&song=a/b&tab=files'), { song: '', tab: '' });
  // The lead's line about new songs with no tags asks for the round on them;
  // never over a song's pane, and nothing but "new".
  assert.deepEqual(songsLinkRequest('?panel=songs&round=new'), { song: '', tab: '', round: 'new' });
  assert.deepEqual(songsLinkRequest('?panel=songs&round=all'), { song: '', tab: '' });
  assert.deepEqual(songsLinkRequest('?panel=songs&song=e-1&round=new'), { song: 'e-1', tab: '' });
  assert.equal(
    withoutSongsLink({ pathname: '/workspaces/h', search: '?panel=songs&round=new' }),
    '/workspaces/h',
    'a reload does not open the round again'
  );
  assert.equal(
    withoutSongsLink({
      pathname: '/workspaces/h',
      search: '?mode=files&panel=songs&song=e&tab=files',
      hash: '#x'
    }),
    '/workspaces/h?mode=files#x'
  );
  assert.equal(
    withoutSongsLink({ pathname: '/workspaces/h', search: '?panel=calendar&tab=week' }),
    '/workspaces/h?panel=calendar&tab=week',
    'another console keeps its own tab'
  );
});

test('a Home with a song list shows "Songs 42" before Team and settings', async () => {
  const { home, doc, calls } = songs();
  await home.init();
  assert.deepEqual(calls.fetch, ['/api/workspaces/home-id/assistant-program/library/summary']);
  assert.equal(label(doc), 'Songs 42');
  assert.equal(doc.host.children[0], button(doc), 'beside, and before, Team and settings');
  assert.equal(doc.host.children[1], doc.team);
  assert.equal(button(doc).attributes['aria-haspopup'], 'dialog');
  // Drawn again on every redraw of the bar, without a second button.
  home.render();
  home.render();
  assert.equal(doc.host.children.filter(child => 'homeSongs' in child.dataset).length, 1);
});

test('a Home without a song list, or not this person’s, shows no button', async () => {
  for (const summary of [json(200, { initialized: false }), json(404, {}), json(403, {})]) {
    const { home, doc } = songs({ summary });
    await home.init();
    assert.equal(button(doc), null);
  }
});

test('a workspace that is not a Home reads nothing', async () => {
  const doc = fakeDocument();
  let fetched = 0;
  const home = new HomeSongs({
    workspaceId: 'w',
    workspaceSlug: 'w',
    program: { is_station: false },
    fetchImpl: async () => {
      fetched++;
      return json(200, {});
    },
    doc,
    win: { location: { search: '?panel=songs' } }
  });
  await home.init();
  assert.equal(fetched, 0);
  assert.equal(button(doc), null);
});

test('pressing the button opens the list in the dialog, titled with the same words', async () => {
  const { home, doc, calls } = songs();
  await home.init();
  await home.open();
  const dialog = doc.getElementById('projectLibraryDialog');
  assert.equal(dialog.open, true);
  assert.equal(calls.panels.length, 1);
  assert.equal(calls.panels[0].options.surface, 'songs');
  assert.equal(calls.panels[0].options.dialog, dialog, 'pop-ups mount inside the dialog');
  assert.deepEqual(calls.opens, [{ song: '', tab: '' }]);
  assert.equal(doc.querySelectorAll('[data-songs-noun]')[0].textContent, 'Songs');
  assert.equal(doc.querySelectorAll('[data-songs-count]')[0].textContent, '42');
  // A second press reuses the list and reads it again.
  dialog.open = false;
  await home.open();
  assert.equal(calls.panels.length, 1);
  assert.equal(calls.opens.length, 2);
});

test('closing returns focus to the button and reads the count again', async () => {
  let kept = 42;
  const { home, doc } = songs({ summary: () => json(200, { initialized: true, kept }) });
  await home.init();
  await home.open();
  kept = 41;
  doc.getElementById('projectLibraryDialog').close();
  // Focus is back at once, before anything is read or loaded.
  assert.equal(doc.activeElement, button(doc));
  await home.closing;
  assert.equal(label(doc), 'Songs 41');
});

test('a dialog that steps aside for a page-level review was not closed by the person', async () => {
  const { home, doc, calls } = songs();
  await home.init();
  await home.open();
  const dialog = doc.getElementById('projectLibraryDialog');
  const reads = calls.fetch.length;
  doc.activeElement = null;
  dialog.dataset.steppedAside = '1';
  dialog.close();
  await home.closing;
  assert.equal(doc.activeElement, null, 'focus is not sent back to the Songs button');
  assert.equal(calls.fetch.length, reads, 'and the count is not read again');
  // The same dialog, closed by the person afterwards, is a real close.
  delete dialog.dataset.steppedAside;
  dialog.open = true;
  dialog.close();
  assert.equal(doc.activeElement, button(doc));
  await home.closing;
  assert.equal(calls.fetch.length, reads + 1);
});

test('a real close is announced to the page once, after the count is read; stepping aside is not', async () => {
  let kept = 42;
  const { home, doc } = songs({ summary: () => json(200, { initialized: true, kept }) });
  const announced = [];
  doc.dispatchEvent = event => announced.push(`${event.type} at ${label(doc)}`);
  await home.init();
  await home.open();
  const dialog = doc.getElementById('projectLibraryDialog');
  dialog.dataset.steppedAside = '1';
  dialog.close();
  await home.closing;
  assert.deepEqual(announced, [], 'the list is coming straight back');
  delete dialog.dataset.steppedAside;
  dialog.open = true;
  kept = 41;
  dialog.close();
  assert.deepEqual(announced, [], 'not before the count is read');
  await home.closing;
  assert.deepEqual(announced, [`${SONGS_CLOSED_EVENT} at Songs 41`]);
});

test('a close is announced even when the count cannot be read again', async () => {
  let fail = false;
  const { home, doc } = songs({
    summary: () => {
      if (fail) throw new Error('offline');
      return json(200, { initialized: true, kept: 42 });
    }
  });
  const announced = [];
  doc.dispatchEvent = event => announced.push(event.type);
  await home.init();
  await home.open();
  fail = true;
  doc.getElementById('projectLibraryDialog').close();
  await home.closing.catch(() => {});
  assert.deepEqual(announced, [SONGS_CLOSED_EVENT]);
});

test('a link opens the dialog on its song and tab, then leaves the address', async () => {
  const { home, calls } = songs({ search: '?panel=songs&song=entry-1&tab=sessions' });
  await home.init();
  assert.deepEqual(calls.replaced, ['/workspaces/music-home']);
  assert.deepEqual(calls.opens, [{ song: 'entry-1', tab: 'sessions' }]);
  assert.deepEqual(calls.replace, []);
});

test('a link on a Home with no song list goes to Team and settings instead', async () => {
  const { home, calls } = songs({
    search: '?panel=songs',
    summary: json(200, { initialized: false })
  });
  await home.init();
  assert.deepEqual(calls.replace, ['/workspaces/music-home/assistant#projectLibraryPanel']);
  assert.deepEqual(calls.opens, []);
});

test('a link to an unreadable list still opens the dialog, which offers Retry', async () => {
  const { home, calls } = songs({ search: '?panel=songs', summary: json(500, {}) });
  await home.init();
  assert.deepEqual(calls.opens, [{ song: '', tab: '' }]);
});

test('a list started after the page loaded gets its button and opens without a reload', async () => {
  // The Map's folder card starts the list; the summary read with the page
  // said there was none.
  let summary = { initialized: false };
  const { home, doc } = songs({ summary: () => json(200, summary) });
  await home.init();
  assert.equal(button(doc), null);
  summary = { initialized: true, kept: 8 };
  await home.refresh();
  assert.equal(label(doc), 'Songs 8');

  // Asked to open before anything told it: it reads once more first.
  let later = { initialized: false };
  const second = songs({ summary: () => json(200, later) });
  await second.home.init();
  later = { initialized: true, kept: 3 };
  await second.home.open();
  assert.equal(label(second.doc), 'Songs 3');
  assert.deepEqual(second.calls.opens, [{ song: '', tab: '' }]);
});

test('a Home that still has no list opens nothing', async () => {
  const { home, doc, calls } = songs({ summary: json(200, { initialized: false }) });
  await home.init();
  await home.open();
  assert.equal(button(doc), null);
  assert.deepEqual(calls.opens, []);
  assert.equal(doc.getElementById('projectLibraryDialog'), null);
});

test('the page’s song setup mark reaches the list, and only when the page carries it', async () => {
  const plain = songs();
  await plain.home.init();
  await plain.home.open();
  assert.equal(plain.calls.panels[0].options.songSetup, false);

  const doc = fakeDocument();
  doc.body.dataset.songSetupHome = '1';
  const marked = songs({ doc });
  await marked.home.init();
  await marked.home.open();
  assert.equal(marked.calls.panels[0].options.songSetup, true);
});

test('another module on the page opens the dialog with an event', async () => {
  const { home, doc, calls } = songs();
  await home.init();
  for (const handler of doc.listeners[OPEN_SONGS_EVENT])
    handler({ detail: { song: 's-2', tab: 'files' } });
  await home.opening;
  assert.deepEqual(calls.opens.at(-1), { song: 's-2', tab: 'files' });
});

test('the suggestion shortcut opens the filtered list without starting a batch', async () => {
  const { home, doc, calls } = songs();
  await home.init();
  for (const handler of doc.listeners[OPEN_SONGS_EVENT]) handler({ detail: { view: 'suggested' } });
  await home.opening;
  assert.deepEqual(calls.opens.at(-1), { song: '', tab: '', view: 'suggested' });
});

// One way in, not two: a plugin page that may ask for the list.

const listPage = (overrides = {}) => ({
  key: 'plugin:music:dashboard:main',
  placement: 'workspace_view',
  plugin: { id: 'music', kind: 'plugin' },
  available: true,
  project_list_entry: true,
  ...overrides
});

// The workspace's surface host as the button reads it. `answer` is the
// catalog answering for the first time.
function surfaceHost(surfaces, { loaded = true } = {}) {
  const host = { surfaces, catalogLoaded: loaded };
  host.catalogReady = new Promise(resolve => {
    host.answer = () => {
      host.catalogLoaded = true;
      resolve();
    };
  });
  return host;
}

const changed = doc => {
  for (const handler of doc.listeners['ori:workspace-surfaces-changed'] || []) handler({});
};

test('only the page Ori’s server marked stands in for the button, and only while it can open', () => {
  assert.equal(listEntryPage([listPage()])?.key, 'plugin:music:dashboard:main');
  assert.equal(
    listEntryPage([listPage({ project_list_entry: undefined })]),
    null,
    'another plugin’s page, or one that may ask for one song only: the server did not mark it'
  );
  assert.equal(listEntryPage([listPage({ project_list_entry: 'true' })]), null);
  assert.equal(listEntryPage([listPage({ available: false })]), null, 'a page that cannot open');
  assert.equal(listEntryPage(undefined), null);
  assert.equal(listEntryPage([]), null);
});

test('a plugin page that may ask for the list takes the button’s place; the list still opens', async () => {
  const { home, doc, calls } = songs({ surfaceHost: surfaceHost([listPage()]) });
  await home.init();
  assert.equal(button(doc), null, 'one Songs entry: the page’s tab');
  // The page, a link or the Map’s folder card asks: the same dialog.
  for (const handler of doc.listeners[OPEN_SONGS_EVENT]) handler({ detail: {} });
  await home.opening;
  assert.equal(doc.getElementById('projectLibraryDialog').open, true);
  assert.deepEqual(calls.opens, [{ song: '', tab: '' }]);
  assert.equal(doc.querySelectorAll('[data-songs-count]')[0].textContent, '42');
});

test('a link still opens the list on a Home whose page took the button’s place', async () => {
  const { home, doc, calls } = songs({
    search: '?panel=songs&song=entry-1',
    surfaceHost: surfaceHost([listPage()])
  });
  await home.init();
  assert.equal(button(doc), null);
  assert.deepEqual(calls.opens, [{ song: 'entry-1', tab: '' }]);
  assert.deepEqual(calls.replace, [], 'not sent to Team and settings: the Home has a list');
});

// The workspace's tabs take seconds to read on a Home with stations (each is
// asked for its status). These hold the button to the page's own mark until
// then: `drawn` counts how often a Songs button was added to the bar.
function slowTabs({ marked }) {
  const host = surfaceHost([], { loaded: false });
  const made = songs({ surfaceHost: host, marked });
  let drawn = 0;
  const insert = made.doc.host.insertBefore.bind(made.doc.host);
  made.doc.host.insertBefore = (node, before) => {
    if ('homeSongs' in node.dataset) drawn++;
    return insert(node, before);
  };
  const answer = async surfaces => {
    host.surfaces = surfaces;
    host.answer();
    await host.catalogReady;
    await Promise.resolve();
  };
  return { ...made, host, answer, drawn: () => drawn };
}

test('a Home with no page in the button’s place has its button before the tabs are read', async () => {
  const { home, doc, calls, answer, drawn } = slowTabs({ marked: false });
  await home.init();
  assert.equal(label(doc), 'Songs 42', 'at once: the slow read of the tabs is not waited for');
  home.render();
  await answer([]);
  assert.equal(label(doc), 'Songs 42');
  assert.equal(drawn(), 1, 'drawn once and left alone');
  assert.equal(calls.timers.length, 0, 'nothing is drawn off a timer');
});

test('a Home whose page stands in never shows the button while the tabs are read', async () => {
  const { home, doc, calls, answer, drawn } = slowTabs({ marked: true });
  await home.init();
  home.render();
  home.render();
  assert.equal(button(doc), null, 'the page’s mark answers until the tabs do');
  await answer([listPage()]);
  assert.equal(button(doc), null);
  assert.equal(drawn(), 0, 'never drawn, so it never shows and then leaves');
  assert.equal(calls.timers.length, 0);
});

test('the button is back when the tabs say the marked page cannot open, or cannot be read', async () => {
  // The plugin was turned off, or its page failed, after the page was drawn.
  const gone = slowTabs({ marked: true });
  await gone.home.init();
  assert.equal(button(gone.doc), null);
  await gone.answer([listPage({ available: false })]);
  assert.equal(label(gone.doc), 'Songs 42');

  // A read that fails settles too, with no tabs: no page took the place.
  const failed = slowTabs({ marked: true });
  await failed.home.init();
  await failed.answer([]);
  assert.equal(label(failed.doc), 'Songs 42');
});

test('a page that arrives after the workspace page was drawn takes the button’s place then', async () => {
  // The plugin was turned on between the page being drawn and its tabs read.
  const { home, doc, answer } = slowTabs({ marked: false });
  await home.init();
  assert.equal(label(doc), 'Songs 42');
  await answer([listPage()]);
  assert.equal(button(doc), null);
});

test('the button comes back when the page’s plugin is turned off, and leaves when it is on', async () => {
  const host = surfaceHost([listPage()]);
  const { home, doc } = songs({ surfaceHost: host });
  await home.init();
  assert.equal(button(doc), null);
  host.surfaces = [];
  changed(doc);
  assert.equal(label(doc), 'Songs 42');
  // A page that is listed but cannot open has not taken the button’s place.
  host.surfaces = [listPage({ available: false })];
  changed(doc);
  assert.equal(label(doc), 'Songs 42');
  host.surfaces = [listPage()];
  changed(doc);
  assert.equal(button(doc), null);
});

// The page’s own tab in Ori’s bar, the More menu’s button and the page’s frame.
function pageChrome(doc, { tabHidden = false, more = false } = {}) {
  const other = doc.createElement('button');
  other.dataset.cmdPluginDashboard = '';
  other.setAttribute('aria-pressed', 'false');
  const tab = doc.createElement('button');
  tab.dataset.cmdPluginDashboard = '';
  tab.setAttribute('aria-pressed', 'true');
  tab.hidden = tabHidden;
  const frame = doc.createElement('iframe');
  doc.body.append(other, tab, frame);
  let moreButton = null;
  if (more) {
    moreButton = doc.createElement('button');
    moreButton.dataset.cmdPluginMore = '';
    doc.body.append(moreButton);
  }
  return { tab, frame, moreButton };
}

// The list is opened with the focus in `target` (the page's frame when the
// page asked) and then closed. The close event comes a turn after the dialog
// closes, as in a browser, so `atClose` is what a page's message handled in
// between would find focused, before any of this module's close handling ran.
async function openAndClose(target, chrome = {}) {
  const made = songs({ surfaceHost: surfaceHost([listPage()]) });
  made.doc.closeLater = true;
  const parts = pageChrome(made.doc, chrome);
  await made.home.init();
  made.doc.activeElement = target === 'frame' ? parts.frame : target;
  await made.home.open();
  const dialog = made.doc.getElementById('projectLibraryDialog');
  const whileOpen = dialog.returnTo;
  dialog.close();
  const atClose = made.doc.activeElement;
  assert.equal(made.home.closing, undefined, 'the close event has not been handled yet');
  await Promise.resolve();
  await made.home.closing;
  return { ...made, ...parts, dialog, whileOpen, atClose };
}

test('a page’s ask moves the focus to the page’s tab before the list opens, so it returns there', async () => {
  const { whileOpen, atClose, tab, frame, doc } = await openAndClose('frame');
  assert.equal(whileOpen, tab, 'out of the frame before the dialog remembers where to return');
  assert.equal(atClose, tab, 'at once when it closes, before the close is handled');
  assert.notEqual(doc.activeElement, frame);
});

test('a page’s tab in the More menu sends focus to that menu’s button; with neither, to nothing', async () => {
  const menu = await openAndClose('frame', { tabHidden: true, more: true });
  assert.equal(menu.whileOpen, menu.moreButton);
  assert.equal(menu.atClose, menu.moreButton);
  const none = await openAndClose('frame', { tabHidden: true });
  assert.equal(none.whileOpen, none.doc.body, 'the frame is blurred');
  assert.notEqual(none.doc.activeElement, none.frame);
});

test('the list stepping aside for a review hands the focus to the tab, not back to the page', async () => {
  const made = songs({ surfaceHost: surfaceHost([listPage()]) });
  made.doc.closeLater = true;
  const { tab, frame } = pageChrome(made.doc);
  await made.home.init();
  made.doc.activeElement = frame;
  await made.home.open();
  const dialog = made.doc.getElementById('projectLibraryDialog');
  dialog.dataset.steppedAside = '1';
  dialog.close();
  await Promise.resolve();
  assert.equal(made.doc.activeElement, tab, 'no close handling runs for a step aside');
  assert.equal(made.home.closing, undefined);
});

test('a browser that hands the focus back to the page’s frame anyway has it taken out again', async () => {
  const made = songs({ surfaceHost: surfaceHost([listPage()]) });
  const { tab, frame } = pageChrome(made.doc);
  await made.home.init();
  await made.home.open();
  const dialog = made.doc.getElementById('projectLibraryDialog');
  dialog.returnTo = frame;
  dialog.close();
  assert.equal(made.doc.activeElement, tab);
  await made.home.closing;
});

test('focus that is not in a page’s frame is left alone, opening and closing', async () => {
  // The Map’s folder card opened the list: focus goes back to its button.
  const card = { tagName: 'BUTTON' };
  const { whileOpen, atClose, tab } = await openAndClose(card);
  assert.equal(whileOpen, card);
  assert.equal(atClose, card);
  assert.equal(tab.focused, 0);
});
