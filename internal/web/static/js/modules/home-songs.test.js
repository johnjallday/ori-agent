import test from 'node:test';
import assert from 'node:assert/strict';
import {
  HomeSongs,
  OPEN_SONGS_EVENT,
  SONGS_CLOSED_EVENT,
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
        dialog.showModal = () => {
          dialog.open = true;
        };
        dialog.close = () => {
          dialog.open = false;
          dialog.dispatch('close');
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
  doc = fakeDocument()
} = {}) {
  const calls = { fetch: [], replace: [], replaced: [], panels: [], opens: [] };
  const win = {
    location: {
      pathname: '/workspaces/music-home',
      search,
      hash: '',
      replace: route => calls.replace.push(route)
    },
    history: { state: null, replaceState: (_state, _title, url) => calls.replaced.push(url) }
  };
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
