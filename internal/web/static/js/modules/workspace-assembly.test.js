import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./workspace-map.js', import.meta.url), 'utf8');
const buildingArt = readFileSync(new URL('./workspace-building-art.js', import.meta.url), 'utf8');
const parts = ['foundation', 'walls', 'roof', 'finish'];

function harness({ reduced = false } = {}) {
  let now = 0;
  let observer;
  const docListeners = {};
  const doc = {
    getElementById: () => null,
    visibilityState: 'visible',
    addEventListener: (type, fn) => {
      docListeners[type] = fn;
    }
  };
  const timers = new Set();
  const window = { addEventListener() {}, matchMedia: () => ({ matches: reduced }) };
  const sandbox = {
    window,
    document: doc,
    fetch: () => new Promise(() => {}),
    Date: { now: () => now },
    setTimeout: (fn, ms) => {
      const timer = { fn, at: now + ms };
      timers.add(timer);
      return timer;
    },
    clearTimeout: timer => timers.delete(timer),
    MutationObserver: class {
      constructor(fn) {
        observer = fn;
      }
      observe() {}
      disconnect() {
        observer = null;
      }
    }
  };
  vm.runInNewContext(source, sandbox);
  const api = window.OriWorkspaceMap;
  let tiles = [];
  const container = {
    innerHTML: '',
    clientWidth: 1200,
    isConnected: true,
    querySelector: () => null,
    querySelectorAll: selector =>
      selector.includes('data-ws-id') || selector.includes('.ws-map-tile') ? tiles : []
  };
  api.mount(container, { workspaces: [], hideChrome: true, noAutoSelect: true });
  function classList() {
    const classes = new Set();
    return {
      add: c => classes.add(c),
      remove: (...names) => names.forEach(c => classes.delete(c)),
      toggle(c, force = !classes.has(c)) {
        if (force) classes.add(c);
        else classes.delete(c);
        return classes.has(c);
      },
      contains: c => classes.has(c)
    };
  }
  function tile(id, hasParts = true) {
    const properties = new Map();
    const art = {
      classList: classList(),
      style: {
        setProperty: (k, v) => properties.set(k, v),
        removeProperty: k => properties.delete(k)
      }
    };
    const el = {
      dataset: { wsId: id },
      isConnected: true,
      art,
      properties,
      classList: classList(),
      addEventListener() {},
      hasAttribute: () => false,
      getAttribute: name => (name === 'data-ws-id' ? id : null),
      querySelector: selector => (hasParts && selector.startsWith('.ws-map-struct') ? art : null)
    };
    tiles.push(el);
    return el;
  }
  return {
    api,
    tile,
    mount: () => api.mount(container, { workspaces: [], hideChrome: true, noAutoSelect: true }),
    unmount: () => api.unmount(container),
    finish: () => api.finishAssemblies(),
    hide() {
      doc.visibilityState = 'hidden';
      docListeners.visibilitychange();
    },
    advance(ms) {
      now += ms;
      for (const timer of [...timers])
        if (timer.at <= now) {
          timers.delete(timer);
          timer.fn();
        }
    },
    replace(old, replacement) {
      old.isConnected = false;
      tiles = tiles.filter(t => t !== old);
      if (!tiles.includes(replacement)) tiles.push(replacement);
      observer?.();
    }
  };
}

test('generic house keeps the exact original geometry and paint order inside four part groups', () => {
  const window = {};
  vm.runInNewContext(source, { window, document: {} });
  const html = window.OriWorkspaceMap.tileHTML({
    ws: { id: 'ordinary', name: 'Ordinary' },
    col: 0,
    row: 0
  });
  const svg = html.match(/<svg class="ws-map-struct"[\s\S]*?<\/svg>/)[0];
  for (const part of parts) assert.equal(svg.split(`data-build-part="${part}"`).length, 2);
  const plain = svg.replace(/<g data-build-part="[^"]+">|<\/g>/g, '');
  // The pre-assembly cottage: literal snapshot, including shape/paint order.
  // Fixed workspace identity also pins the palette assignments, not just geometry.
  assert.equal(
    plain,
    '<svg class="ws-map-struct" width="112" height="92" viewBox="0 0 118 96" aria-hidden="true">' +
      '<polygon points="59,86 110,60 59,34 8,60" fill="#3f3550" stroke="#8f78ad" stroke-opacity=".45"/>' +
      '<polygon points="34,40 34,54 59,68 59,54" fill="#b8adc4"/>' +
      '<polygon points="84,40 84,54 59,68 59,54" fill="#ded6e6"/>' +
      '<polygon points="34,40 59,54 59,16" fill="#52416b"/>' +
      '<polygon points="84,40 59,54 59,16" fill="#6b568a"/>' +
      '<polyline points="34,40 59,54 84,40" fill="none" stroke="#3a2d4d" stroke-opacity=".55" stroke-width="1.5"/>' +
      '<polygon points="42,48 50,52 50,63 42,59" fill="#3a2d4d"/>' +
      '<polygon points="66,52 74,48 74,56 66,60" fill="#3a2d4d" fill-opacity=".85"/>' +
      '<polygon points="70,25 76,28 76,36 70,33" fill="#52416b"/>' +
      '<polygon points="70,25 76,28 79,26 73,23" fill="#3a2d4d"/></svg>'
  );
});

test('both HQ renderers declare the same four assembly parts', () => {
  for (const blueprintArtLoaded of [false, true]) {
    const window = {};
    if (blueprintArtLoaded) vm.runInNewContext(buildingArt, { window });
    vm.runInNewContext(source, { window, document: {} });
    const api = window.OriWorkspaceMap;
    api._setHQWorkspaceIdForTest('hq');
    const hq = api.tileHTML({ ws: { id: 'hq', name: 'HQ' }, col: 0, row: 0 });
    assert.equal([...hq.matchAll(/data-build-part=/g)].length, 4);
    for (const part of parts) assert.match(hq, new RegExp(`data-build-part="${part}"`));
  }
});

for (const id of ['generic', 'hq'])
  test(`${id} assembly settles at 1600ms`, async () => {
    const h = harness();
    h.api._setHQWorkspaceIdForTest('hq');
    const tile = h.tile(id);
    const motion = id === 'hq' ? h.api.playHQAssembly(id) : h.api.playAssembly(id);
    assert.equal(tile.dataset.buildReveal, 'playing');
    assert.equal(tile.art.classList.contains('is-assembling'), true);
    h.advance(1599);
    assert.equal(tile.dataset.buildReveal, 'playing');
    h.advance(1);
    await motion.done;
    assert.equal(tile.dataset.buildReveal, 'settled');
    assert.equal(tile.art.classList.contains('is-assembling'), false);
  });

test('HQ entry refuses other workspaces; missing tiles and art without parts have no assembly', () => {
  const h = harness();
  h.tile('plain', false);
  h.tile('generic');
  assert.equal(h.api.playAssembly('missing'), null);
  assert.equal(h.api.playAssembly('plain'), null);
  assert.equal(h.api.playHQAssembly('generic'), null);
});

test('arrival registers before refresh and starts on the first mount that draws the tile', () => {
  const h = harness();
  assert.equal(h.api.buildOnArrival('new'), true);
  const tile = h.tile('new');
  assert.equal(tile.dataset.buildReveal, undefined);
  h.mount();
  assert.equal(tile.dataset.buildReveal, 'playing');
  assert.equal(h.api.isAssembling('new'), true);
  assert.equal(h.api.buildOnArrival('new'), false);
  const controller = h.api.playAssembly('new');
  assert.equal(h.api.playAssembly('new'), controller, 'duplicate cannot restart');
  h.advance(800);
  h.mount();
  assert.equal(tile.properties.get('--build-assembly-offset'), '-800ms');
  h.advance(800);
  h.mount();
  assert.equal(tile.dataset.buildReveal, 'settled');
  assert.equal(h.api.isAssembling('new'), false);
  assert.equal(h.api.buildOnArrival('new'), false);
});

test('existing tiles, hidden hires and expired registrations never assemble on a later visit', () => {
  const h = harness();
  h.tile('existing');
  assert.equal(h.api.buildOnArrival('existing'), false);
  assert.equal(h.api.buildOnArrival('late'), true);
  h.advance(5000);
  const late = h.tile('late');
  h.mount();
  assert.equal(late.dataset.buildReveal, undefined);
  h.hide();
  assert.equal(h.api.buildOnArrival('hidden'), false);
});

test('visibility loss and unmount finish active builds and discard pending arrivals', async () => {
  for (const action of ['hide', 'unmount', 'finish']) {
    const h = harness();
    h.api.buildOnArrival('pending');
    const tile = h.tile('active');
    const controller = h.api.playAssembly('active');
    h[action]();
    await controller.done;
    assert.equal(tile.dataset.buildReveal, 'settled');
    assert.equal(h.api.isAssembling('active'), false);
    const pending = h.tile('pending');
    h.mount();
    assert.equal(pending.dataset.buildReveal, undefined);
  }
});

test('two close hires have independent clocks and never restart one another', () => {
  const h = harness();
  h.api.buildOnArrival('first');
  const first = h.tile('first');
  h.mount();
  h.advance(600);
  h.api.buildOnArrival('second');
  const second = h.tile('second');
  h.mount();
  assert.equal(first.properties.get('--build-assembly-offset'), '-600ms');
  assert.equal(second.properties.get('--build-assembly-offset'), '-0ms');
  h.advance(1000);
  assert.equal(first.dataset.buildReveal, 'settled');
  assert.equal(second.dataset.buildReveal, 'playing');
  h.advance(600);
  assert.equal(second.dataset.buildReveal, 'settled');
});

test('only arriving managers wait for their walk on both mounted and redrawn tiles', () => {
  const h = harness();
  const tiles = ['hq', 'existing', 'docs', 'downloads'].map(id => h.tile(id));
  const check = pending => {
    for (const tile of tiles) {
      const id = tile.dataset.wsId;
      const ws = { id, name: id, entry_agent_name: 'Manager' };
      const redrawn = h.api.tileHTML({ ws });
      assert.equal(tile.classList.contains('is-awaiting-manager'), pending.includes(id));
      assert.equal(redrawn.includes('is-awaiting-manager'), pending.includes(id));
      assert.doesNotMatch(redrawn, /is-awaiting-build/);
    }
  };
  h.api.queueManagers(['docs', 'downloads']);
  check(['docs', 'downloads']);
  h.api.queueManagers(['downloads']);
  check(['downloads']);
  h.api.queueManagers([]);
  check([]);
});

test('reduced motion settles immediately', async () => {
  const h = harness({ reduced: true });
  const tile = h.tile('generic');
  await h.api.playAssembly('generic').done;
  assert.equal(tile.dataset.buildReveal, 'settled');
  assert.equal(tile.art.classList.contains('is-assembling'), false);
});

test('a paused assembly survives a map refresh and resumes with only active time counted', async () => {
  const h = harness();
  const old = h.tile('documents');
  const motion = h.api.playAssembly('documents');
  h.advance(600);
  motion.pause(true);
  h.advance(2000);
  const next = h.tile('documents');
  h.replace(old, next);
  assert.equal(next.art.classList.contains('is-paused'), true);
  assert.equal(next.properties.get('--build-assembly-offset'), '-600ms');
  motion.pause(false);
  assert.equal(next.art.classList.contains('is-paused'), false);
  h.advance(999);
  assert.equal(next.dataset.buildReveal, 'playing');
  h.advance(1);
  await motion.done;
  assert.equal(next.dataset.buildReveal, 'settled');
});

test('a halfway re-mount carries elapsed time, and skip resolves once on the replacement', async () => {
  const h = harness();
  const old = h.tile('generic');
  const motion = h.api.playAssembly('generic');
  h.advance(800);
  const next = h.tile('generic');
  h.replace(old, next);
  assert.equal(next.dataset.buildReveal, 'playing');
  assert.equal(next.properties.get('--build-assembly-offset'), '-800ms');
  motion.skip();
  motion.skip();
  await motion.done;
  assert.equal(next.dataset.buildReveal, 'settled');
  assert.equal(next.art.classList.contains('is-assembling'), false);
  h.advance(1600);
  assert.equal(next.dataset.buildReveal, 'settled');
});
