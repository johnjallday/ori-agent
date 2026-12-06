import test from 'node:test';
import assert from 'node:assert/strict';
import { mountMapFolderReview } from './music-home-map.js';
import { bindFolderOffer } from './music-home-folder-offer.js';
import { ProjectLibraryPanel } from './project-library.js';

function fixture(t, { readOnly = false } = {}) {
  const hint = {
    id: 'music-source-12345678-1234-1234-1234-123456789012',
    folder: 'Demo',
    expires: Date.now() + 60000
  };
  const storage = new Map([['music-folder:home', JSON.stringify(hint)]]);
  const bindGlobal = (key, value) => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => (saved ? Object.defineProperty(globalThis, key, saved) : delete globalThis[key]));
  };
  bindGlobal('sessionStorage', {
    getItem: k => storage.get(k),
    setItem: (k, v) => storage.set(k, v),
    removeItem: k => storage.delete(k)
  });
  const listeners = {};
  const dataset = { workspaceViewMode: 'details' };
  bindGlobal('document', {
    body: { dataset },
    addEventListener: (type, fn) => {
      listeners[type] = fn;
    },
    getElementById: () => null
  });
  const button = {
    hidden: true,
    addEventListener(type, fn) {
      this[type] = fn;
    }
  };
  const line = { focus() {} };
  const mount = { setAttribute() {}, querySelector: s => (s === 'button' ? button : line) };
  const calls = [];
  let initialized = false;
  const fetchImpl = async (url, opts) => {
    const path = url.split('/assistant-program/library')[1];
    calls.push([path, opts?.method || 'GET', JSON.parse(opts?.body || '{}')]);
    let data = {};
    switch (path) {
      case '/roots':
        data = { initialized, provider_read_only: readOnly, revision: 1 };
        break;
      case '/initialize/review':
        data = { token: 'init-review', linked_count: 0 };
        break;
      case '/initialize/commit':
        initialized = true;
        break;
      case '/roots/pick-offer':
        data = { selection_token: 'pick' };
        break;
      case '/roots/review':
        data = { token: 'connect-review', root_path: '/Demo' };
        break;
      case '/roots/commit':
        data = { root_id: 'root' };
        break;
      case '/roots/root/scans/review':
        data = { token: 'scan-review', root_path: '/Demo' };
        break;
      default:
        throw Error(`Unexpected call ${path}`);
    }
    return Response.json(data);
  };
  const start = () =>
    mountMapFolderReview(
      { workspaceId: 'home', workspaceSlug: 'demo', program: { is_station: true }, fetchImpl },
      mount
    );
  const enter = () => {
    dataset.workspaceViewMode = 'map';
    return listeners['ori:workspace-view-mode-changed']();
  };
  return { button, calls, storage, start, enter, hint };
}

test('the first Map prompt is inert; Not now leaves one resumable offer across Map and shelf', async t => {
  const f = fixture(t);
  const confirm = t.mock.method(ProjectLibraryPanel.prototype, 'confirm', () => false);
  await f.start();
  assert.deepEqual(f.calls, []);
  await f.enter();
  await f.enter();
  assert.equal(confirm.mock.callCount(), 1);
  assert.equal(confirm.mock.calls[0].arguments[0], 'Add Demo to your song shelf?');
  assert.equal(confirm.mock.calls[0].arguments[4].cancelLabel, 'Not now');
  assert.equal(f.button.hidden, false);
  assert.deepEqual(
    f.calls.map(c => c[1]),
    ['GET']
  );
  const resumed = {};
  await bindFolderOffer(
    {
      workspaceId: 'home',
      state: { initialized: true },
      addFolder() {
        resumed.id = this.offerID;
      }
    },
    {
      addEventListener(_, fn) {
        resumed.click = fn;
      }
    }
  );
  await resumed.click();
  assert.equal(resumed.id, f.hint.id);
});

test('Review folder on the Map retains the initialization, connection and nested scan confirmations', async t => {
  const f = fixture(t);
  const titles = [];
  t.mock.method(ProjectLibraryPanel.prototype, 'confirm', async title => {
    titles.push(title);
    return !title.startsWith('Find projects'); // stop before reading the folder
  });
  await f.start();
  await f.enter();
  assert.deepEqual(titles, [
    'Add Demo to your song shelf?',
    'Start a Home project library?',
    'Connect this discovery folder?',
    'Find projects in this folder and its subfolders?'
  ]);
  const writes = f.calls.filter(([, method]) => method === 'POST');
  assert.deepEqual(
    writes.map(([path]) => path),
    [
      '/initialize/review',
      '/initialize/commit',
      '/roots/pick-offer',
      '/roots/review',
      '/roots/commit',
      '/roots/root/scans/review'
    ]
  );
  assert.deepEqual(writes[2][2], { offer_id: f.hint.id });
  assert.equal(writes[5][2].include_subfolders, true);
  assert.equal(f.storage.size, 0);
  assert.equal(f.button.hidden, true);
});

test('a read-only Map does not offer a folder or consume the hint', async t => {
  const f = fixture(t, { readOnly: true });
  const confirm = t.mock.method(ProjectLibraryPanel.prototype, 'confirm');
  await f.start();
  await f.enter();
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(f.button.hidden, true);
  assert.deepEqual(JSON.parse(f.storage.get('music-folder:home')), f.hint);
});
