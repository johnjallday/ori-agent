import test from 'node:test';
import assert from 'node:assert/strict';
import { mountMapFolderReview } from './music-home-map.js';
import { hasMapFolderSetup } from './music-home-folder-offer.js';

function fixture(
  t,
  { readOnly = false, linked = 0, result = 'complete', changedScope = false, withSongs = true } = {}
) {
  const hint = {
    id: 'music-source-12345678-1234-1234-1234-123456789012',
    folder: 'Demo',
    expires: Date.now() + 60000
  };
  const storage = new Map([['music-folder:home', JSON.stringify(hint)]]);
  const global = (name, value) => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() =>
      saved ? Object.defineProperty(globalThis, name, saved) : delete globalThis[name]
    );
  };
  global('sessionStorage', {
    getItem: k => storage.get(k),
    setItem: (k, v) => storage.set(k, v),
    removeItem: k => storage.delete(k)
  });
  const dataset = { workspaceViewMode: 'map' };
  global('document', { body: { dataset }, addEventListener() {} });
  const ui = new Map();
  const mount = {
    querySelector(key) {
      if (!ui.has(key))
        ui.set(key, {
          focus() {},
          addEventListener(k, f) {
            this[k] = f;
          }
        });
      return ui.get(key);
    }
  };
  const get = k => mount.querySelector(k);
  const next = get('[data-folder-action]'),
    later = get('[data-folder-later]');
  const calls = [];
  const state = {
    initialized: false,
    revision: 1,
    roots: [],
    tree_scan_scope: 'tree scope',
    tree_scan_limit: 5000,
    provider_read_only: readOnly
  };
  const fetchImpl = (url, options) => {
    const path = url.split('/library')[1];
    const body = JSON.parse(options.body || '{}');
    calls.push({ path, body, method: options.method || 'GET' });
    const root = state.roots[0];
    switch (path) {
      case '/roots':
        return Response.json(state);
      case '/folder-offers/' + hint.id:
        return Response.json({ path: '/Demo' });
      case '/initialize/review':
        return Response.json({ linked_count: linked, token: 'init' });
      case '/initialize/commit':
        state.initialized = true;
        break;
      case '/roots/pick-offer':
        assert.deepEqual(body, { offer_id: hint.id });
        return Response.json({ selection_token: 'pick' });
      case '/roots/review':
        return Response.json({
          root_path: '/Demo',
          scope: 'folder names and project markers only',
          includes_scan: false,
          token: 'connect'
        });
      case '/roots/commit':
        state.roots = [{ id: 'root', path: '/Demo' }];
        return Response.json({ root_id: 'root' });
      case '/roots/root/scans/review':
        assert.equal(body.include_subfolders, true);
        return Response.json({
          root_id: 'root',
          includes_scan: true,
          root_path: '/Demo',
          scope: changedScope ? 'also reads song details' : state.tree_scan_scope,
          max_entries: 5000,
          token: 'scan'
        });
      case '/roots/root/scans/commit':
        assert.equal(body.include_subfolders, true);
        assert.equal(body.review_token, 'scan');
        root.last_scan = {
          id: 'scan1',
          status: result,
          include_subfolders: true,
          projects_found: 8
        };
        return Response.json(root.last_scan);
      default:
        throw Error(path);
    }
    return Response.json({});
  };
  // The page's Songs dialog: the card opens it and reports each finished step.
  const songs = { opened: 0, changed: 0 };
  const page = withSongs
    ? { openSongs: () => songs.opened++, onSongsChanged: () => songs.changed++ }
    : {};
  const load = () =>
    mountMapFolderReview({ workspaceId: 'home', workspaceSlug: 'home', fetchImpl, ...page }, mount);
  return { get, next, later, load, mount, state, calls, storage, songs };
}

for (const result of ['complete', 'partial'])
  test(`three explicit decisions, resumable after connect; ${result} receipt stays on the Map`, async t => {
    const f = fixture(t, { result });
    await f.load();
    assert.equal(f.next.textContent, 'Start song list');
    assert.equal(f.get('[data-folder-songs]').hidden, true);
    await f.later.click();
    await f.load();
    assert.equal(f.next.textContent, 'Resume folder setup');
    await f.next.click();
    assert.equal(f.calls.filter(c => c.method === 'POST').length, 0);
    await f.next.click();
    assert.deepEqual(f.state.roots, []);
    assert.equal(f.next.textContent, 'Connect folder');
    await f.next.click();
    assert.equal(f.next.textContent, 'Find songs');
    assert.equal(f.state.roots[0].last_scan, undefined);
    await f.later.click();
    await f.load();
    await f.next.click();
    assert.equal(hasMapFolderSetup('home'), true);
    assert.equal(f.get('[data-folder-path]').textContent, '/Demo');
    await Promise.all([f.next.click(), f.next.click()]);
    await f.load();
    assert.equal(f.get('h2').textContent, '8 songs found');
    // The results are in the Home's one song list: the card opens the Songs
    // dialog in place, and each finished step had the Songs button count again.
    const view = f.get('[data-folder-songs]');
    assert.equal(view.hidden, false);
    assert.equal(f.songs.opened, 0);
    view.click();
    assert.equal(f.songs.opened, 1);
    assert.ok(f.songs.changed >= 3, 'start, connect and find each report the list');
    assert.match(f.get('[data-folder-copy]').textContent, /Songs/);
    assert.equal(
      f.get('[data-folder-copy]').textContent.includes('weren’t checked'),
      result === 'partial'
    );
    assert.deepEqual(
      f.calls.filter(c => c.path.endsWith('/commit')).map(c => c.path),
      ['/initialize/commit', '/roots/commit', '/roots/root/scans/commit']
    );
    await f.later.click();
    assert.equal(hasMapFolderSetup('home'), false);
  });

test('no word on the card names a shelf, and without a Songs dialog it offers no way to one', async t => {
  const f = fixture(t, { withSongs: false });
  const said = [];
  const read = () => {
    for (const key of ['h2', '[data-folder-copy]', '[data-folder-action]', '[data-folder-later]'])
      said.push(String(f.get(key).textContent || ''));
  };
  await f.load();
  read();
  await f.next.click(); // start the list
  read();
  await f.next.click(); // connect the folder
  read();
  await f.next.click(); // find songs
  read();
  assert.equal(f.get('h2').textContent, '8 songs found');
  assert.equal(f.get('[data-folder-songs]').hidden, true);
  assert.equal(
    said.some(text => /shelf/i.test(text)),
    false,
    said.join(' | ')
  );
});

test('nonzero linked songs and broader scan scopes require a fresh inline decision', async t => {
  const f = fixture(t, { linked: 2, changedScope: true });
  await f.load();
  const first = f.next.click();
  await new Promise(setImmediate);
  assert.match(f.get('[data-folder-copy]').textContent, /2 linked songs/);
  assert.equal(f.state.initialized, false);
  await f.next.click();
  await first;
  await f.next.click();
  const scanning = f.next.click();
  await new Promise(setImmediate);
  assert.match(f.get('[data-folder-copy]').textContent, /also reads song details/);
  await f.later.click();
  await scanning;
  assert.equal(
    f.calls.some(c => c.path.endsWith('/scans/commit')),
    false
  );
});

test('read-only or expired offer does not render or post', async t => {
  const f = fixture(t, { readOnly: true });
  await f.load();
  assert.equal(f.mount.hidden, true);
  f.state.provider_read_only = false;
  f.storage.clear();
  await f.load();
  assert.equal(f.mount.hidden, true);
  assert.ok(f.calls.every(c => c.method === 'GET'));
});
