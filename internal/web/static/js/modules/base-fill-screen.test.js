// Tests for base-fill-screen.js: Ori's own question about filling in a Base's
// songs, shown over the Base's plugin page when it asks (page-asks-to-learn).
//   node --test internal/web/static/js/modules/base-fill-screen.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { FILL_CLOSED_EVENT, OPEN_FILL_EVENT } from './base-fill-events.js';
import { baseFillScreenView, mountBaseFillScreen } from './base-fill-screen.js';

const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
const SWITCH =
  'reads tempo, length, track count, track names, markers and regions from each project file, and Ori keeps only those. Nothing is changed, and audio is not opened. Turning this off clears everything it read.';
const offer = { words, fill_offer: { rows: 7 }, fill_reader: 'Ori REAPER Plugin' };
const running = {
  words,
  fill: {
    unfilled: 7,
    request: {
      id: 'f1',
      state: 'working',
      rows: 7,
      started_by: 'owner',
      filler_name: 'REAPER Assistant'
    }
  }
};
const needs = reason => ({
  words,
  fill: { unfilled: 7, reason, update: 'Ori REAPER Plugin' },
  fill_role: 'REAPER Assistant'
});

test('a Base never asked gets the switch question, with its count and reader', () => {
  const view = baseFillScreenView(offer);
  assert.equal(view.kind, 'ask');
  // The Overview's words, from the Songs page's Read song details too.
  assert.equal(view.title, 'Read details for 7 songs?');
  assert.equal(view.text, `Ori REAPER Plugin ${SWITCH}`);
  assert.equal(view.action, null);
  assert.equal(
    baseFillScreenView({ words, fill_offer: { rows: 1 } }).title,
    'Read details for 1 song?'
  );
  assert.match(
    baseFillScreenView({ words, fill_offer: { rows: 2 } }).text,
    /^The app plugin reads/
  );
});

test('every other Base gets Team and settings line and its one action', () => {
  const page = '/workspaces/home/assistant';
  const run = baseFillScreenView(running, { assistantPage: page });
  assert.deepEqual(
    [run.kind, run.text, run.action],
    ['line', 'REAPER Assistant is reading details for 7 songs…', null]
  );
  assert.equal(run.title, 'Song details');
  assert.deepEqual(baseFillScreenView(needs('no_model'), { assistantPage: page }).action, {
    kind: 'link',
    label: 'Choose a model',
    href: '/settings'
  });
  assert.deepEqual(baseFillScreenView(needs('no_assistant'), { assistantPage: page }).action, {
    kind: 'link',
    label: 'Add your REAPER Assistant',
    href: `${page}#projectLibrarySharing`
  });
  assert.deepEqual(baseFillScreenView(needs('package_update'), { assistantPage: page }).action, {
    kind: 'link',
    label: 'Review the update',
    href: `${page}?upgrade=review`
  });
  const stopped = {
    words,
    fill: {
      unfilled: 3,
      request: { id: 'f2', state: 'stopped', reason: 'time_limit', rows: 7, counts: { left: 3 } }
    }
  };
  assert.deepEqual(baseFillScreenView(stopped, { assistantPage: page }).action, {
    kind: 'fill',
    label: 'Try again'
  });
  const changed = {
    words,
    fill: {
      unfilled: 1,
      request: { id: 'f3', state: 'completed', rows: 7, counts: { filled: 6, changed: 1 } }
    }
  };
  assert.deepEqual(baseFillScreenView(changed, { assistantPage: page }).action, {
    kind: 'link',
    label: 'Rescan in Team and settings',
    href: `${page}#projectLibraryPanel`
  });
  // Without a page to send the person to, a link is left out rather than guessed.
  assert.equal(baseFillScreenView(needs('no_assistant')).action, null);
  assert.equal(baseFillScreenView({ words }).kind, 'none');
  assert.equal(baseFillScreenView(null), null);
});

// A document just big enough for the dialog.
function fakeDoc() {
  const events = [];
  const listeners = {};
  const doc = {
    events,
    activeElement: null,
    body: { children: [], append: node => doc.body.children.push(node) },
    createElement(tag) {
      const node = {
        tag,
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        dataset: {},
        children: [],
        attributes: {},
        listeners: {},
        hidden: false,
        disabled: false,
        open: false,
        setAttribute(name, value) {
          node.attributes[name] = value;
        },
        getAttribute: name => node.attributes[name],
        addEventListener(type, listener) {
          (node.listeners[type] ||= []).push(listener);
        },
        append(...kids) {
          node.children.push(...kids);
        },
        replaceChildren(...kids) {
          node.children = kids;
        },
        querySelectorAll(selector) {
          const found = [];
          const walk = each => {
            for (const kid of each.children) {
              if (selector === 'button' && kid.tag === 'button') found.push(kid);
              walk(kid);
            }
          };
          walk(node);
          return found;
        },
        focus() {
          doc.activeElement = node;
        },
        blur() {
          if (doc.activeElement === node) doc.activeElement = null;
        },
        showModal() {
          node.open = true;
        },
        close() {
          if (!node.open) return;
          node.open = false;
          for (const listener of node.listeners.close || []) listener({});
        }
      };
      return node;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, listener) {
      (listeners[type] ||= []).push(listener);
    },
    removeEventListener(type, listener) {
      listeners[type] = (listeners[type] || []).filter(each => each !== listener);
    },
    dispatchEvent(event) {
      events.push(event.type);
      for (const listener of listeners[event.type] || []) listener(event);
    }
  };
  return doc;
}

const texts = node => [node.textContent, ...(node.children || []).flatMap(texts)].filter(Boolean);
const buttons = dialog => dialog.querySelectorAll('button');
const press = async (dialog, label) => {
  const target = buttons(dialog).find(
    each => each.textContent === label || each.attributes['aria-label'] === label
  );
  assert.ok(target, `no ${label} button`);
  for (const listener of target.listeners.click || []) await listener({});
  await new Promise(resolve => setTimeout(resolve, 0));
};

function fakeFetch(summaries) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    const path = url.replace('/api/workspaces/b1/assistant-program/library', '');
    const body = options.body ? JSON.parse(options.body) : null;
    calls.push([options.method || 'GET', path, body]);
    if (path === '/summary') {
      const next = summaries.length > 1 ? summaries.shift() : summaries[0];
      return { ok: true, json: async () => next };
    }
    return { ok: true, json: async () => ({}) };
  };
  return { fetchImpl, calls };
}

async function opened(summaries, { doc = fakeDoc(), overview = false } = {}) {
  const fetch = fakeFetch(summaries);
  const screen = mountBaseFillScreen({
    workspaceId: 'b1',
    workspaceSlug: 'home',
    fetchImpl: fetch.fetchImpl,
    doc
  });
  doc.dispatchEvent(new CustomEvent(OPEN_FILL_EVENT, { detail: { workspaceId: 'b1', overview } }));
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  return { doc, screen, dialog: doc.body.children[0], ...fetch };
}

test('the page ask opens the question for this Base only, out of the page frame, focused on its words', async () => {
  const doc = fakeDoc();
  const frame = doc.createElement('iframe');
  const tab = doc.createElement('button');
  tab.setAttribute('aria-pressed', 'true');
  doc.querySelectorAll = selector => (selector === '[data-cmd-plugin-dashboard]' ? [tab] : []);
  doc.activeElement = frame;
  const fetch = fakeFetch([offer]);
  mountBaseFillScreen({
    workspaceId: 'b1',
    workspaceSlug: 'home',
    fetchImpl: fetch.fetchImpl,
    doc
  });
  doc.dispatchEvent(new CustomEvent(OPEN_FILL_EVENT, { detail: { workspaceId: 'another' } }));
  assert.equal(doc.body.children.length, 0, 'another Base asked');
  doc.dispatchEvent(new CustomEvent(OPEN_FILL_EVENT, { detail: { workspaceId: 'b1' } }));
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
  const dialog = doc.body.children[0];
  assert.equal(dialog.open, true);
  assert.deepEqual(texts(dialog).slice(0, 4), [
    'Read details for 7 songs?',
    `Ori REAPER Plugin ${SWITCH}`,
    'Allow',
    'Not now'
  ]);
  // The focus left the frame for the page tab, then went to the question
  // words: never to Allow.
  assert.equal(doc.activeElement?.tag, 'h2');
  assert.notEqual(doc.activeElement?.textContent, 'Allow');
  assert.deepEqual(fetch.calls, [['GET', '/summary', null]], 'opening reads, and records nothing');
});

test('Allow is the Base grant and one fill, after the Base is read again; then the question closes', async () => {
  const { dialog, calls, doc } = await opened([offer, offer, running]);
  await press(dialog, 'Allow');
  assert.deepEqual(
    calls.map(([method, path]) => `${method} ${path}`),
    ['GET /summary', 'GET /summary', 'POST /song-details', 'POST /fill']
  );
  const grant = calls[2][2];
  assert.deepEqual([grant.enabled, grant.names, grant.learn], [true, true, true]);
  assert.equal(dialog.open, false);
  assert.ok(doc.events.includes(FILL_CLOSED_EVENT), 'the page that asked is told');
});

test('Not now, Close and Escape record nothing and tell the page', async () => {
  for (const label of ['Not now', 'Close']) {
    const { dialog, calls, doc } = await opened([offer]);
    await press(dialog, label);
    assert.equal(dialog.open, false);
    assert.deepEqual(
      calls.filter(([method]) => method === 'POST'),
      [],
      `${label} recorded something`
    );
    assert.ok(doc.events.includes(FILL_CLOSED_EVENT));
  }
});

test('answered elsewhere while the question was open: nothing is given twice', async () => {
  const { dialog, calls } = await opened([offer, running]);
  await press(dialog, 'Allow');
  assert.deepEqual(
    calls.filter(([method]) => method === 'POST'),
    []
  );
  assert.equal(dialog.open, true);
  assert.ok(
    texts(dialog).includes('This was answered somewhere else, so nothing was changed here.')
  );
  assert.ok(
    texts(dialog).includes('REAPER Assistant is reading details for 7 songs…'),
    'it says what stands now'
  );
  assert.equal(
    buttons(dialog).some(each => each.textContent === 'Allow'),
    false
  );
});

test('a fill already running offers no second one', async () => {
  const { dialog } = await opened([running]);
  assert.deepEqual(
    buttons(dialog)
      .map(each => each.textContent)
      .filter(label => label !== ''),
    ['Close']
  );
});

test("the line's fill is pressed here; a fill that fails says why and keeps the question open", async () => {
  const stopped = {
    words,
    fill: {
      unfilled: 3,
      request: { id: 'f2', state: 'stopped', reason: 'time_limit', rows: 7, counts: { left: 3 } }
    }
  };
  const { dialog, calls } = await opened([stopped]);
  await press(dialog, 'Try again');
  assert.deepEqual(calls.at(-1).slice(0, 2), ['POST', '/fill']);
  assert.equal(dialog.open, false);

  const doc = fakeDoc();
  const failing = mountBaseFillScreen({
    workspaceId: 'b1',
    workspaceSlug: 'home',
    doc,
    fetchImpl: async (url, options = {}) =>
      options.method === 'POST'
        ? {
            ok: false,
            json: async () => ({
              error: 'The songs could not be filled in.',
              reason: 'fill_refused'
            })
          }
        : { ok: true, json: async () => stopped }
  });
  await failing.open();
  const second = doc.body.children[0];
  await press(second, 'Try again');
  assert.equal(second.open, true);
  assert.ok(texts(second).includes('The songs could not be filled in.'));
});

test('a held key repeats into nothing inside the question', async () => {
  const { dialog } = await opened([offer]);
  const keydown = dialog.listeners.keydown[0];
  let prevented = 0;
  const event = repeat => ({
    key: 'Enter',
    repeat,
    preventDefault: () => prevented++,
    stopPropagation() {}
  });
  keydown(event(true));
  keydown(event(false));
  assert.equal(prevented, 1, 'only the repeat is stopped');
});

test('stop listens no more', async () => {
  const { doc, screen } = await opened([offer]);
  doc.body.children[0].close();
  screen.stop();
  const before = doc.events.length;
  doc.dispatchEvent(new CustomEvent(OPEN_FILL_EVENT, { detail: { workspaceId: 'b1' } }));
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(doc.body.children[0].open, false);
  assert.equal(doc.events.length, before + 1);
});

test('only a live Overview question can defer the shared Map offer', async () => {
  const summary = { ...offer, fill_question: { rows: 7, not_read: [{ count: 1, name: 'Logic' }] } };
  const { dialog, calls, doc } = await opened([summary], { overview: true });
  const words = texts(dialog).join(' ');
  assert.match(words, /1 Logic song/);
  // The Overview's question (music-base-active-songs): the songs it reads,
  // what it keeps and clears, and that choosing goes on while it reads.
  assert.match(words, /Read details for 7 songs\?/);
  assert.match(words, /tempo, length, track count, track names, markers and regions/);
  assert.match(words, /Nothing is changed, and audio is not opened/);
  assert.match(words, /Turning this off clears everything it read/);
  assert.match(words, /You can choose active songs while it reads/);
  assert.ok(buttons(dialog).some(b => b.textContent === 'Allow reading'));
  await press(dialog, 'Not now');
  assert.deepEqual(
    calls.filter(([method]) => method === 'POST').map(c => c[1]),
    ['/song-details/offer']
  );
  assert.ok(doc.events.includes('ori:base-learning-answered'));
  for (const changed of [offer, { ...summary, fill_reader: 'Changed reader' }]) {
    const stale = await opened([summary, changed], { overview: true });
    await press(stale.dialog, 'Allow reading');
    assert.equal(
      stale.calls.some(([m]) => m === 'POST'),
      false
    );
  }
});
