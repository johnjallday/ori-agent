import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';

// Drive the shipped listeners, not a second copy of their rules.
function event() {
  return {
    addListener(fn) {
      this.emit = fn;
    }
  };
}

test('only a finished, non-incognito download opens one exchange, and only when paired', async t => {
  if (!globalThis.crypto) globalThis.crypto = webcrypto;
  const sockets = [];
  const original = globalThis.WebSocket;
  t.after(() => {
    delete globalThis.chrome;
    globalThis.WebSocket = original;
  });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url, protocol) {
      this.url = url;
      this.protocol = protocol;
      sockets.push(this);
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.();
    }
  };
  let pairing = null;
  const items = new Map();
  const searches = [];
  const api = (globalThis.chrome = {
    downloads: {
      onChanged: event(),
      search: async query => {
        searches.push(query);
        return items.has(query.id) ? [items.get(query.id)] : [];
      }
    },
    storage: { local: { get: async () => (pairing ? { pairing } : {}) }, onChanged: event() },
    action: { onClicked: event() },
    runtime: { openOptionsPage() {} }
  });
  await import('./worker.js');
  const finish = async (id, item) => {
    if (item) items.set(id, { id, state: 'complete', exists: true, incognito: false, ...item });
    api.downloads.onChanged.emit({ id, state: { previous: 'in_progress', current: 'complete' } });
    await wait(5);
  };

  await finish(1, { filename: '/Users/someone/Downloads/a.pdf' });
  assert.equal(sockets.length, 0, 'reported without a pairing');
  assert.equal(searches.length, 0, 'looked up a download without a pairing');

  pairing = { port: 8931, key: 'b'.repeat(64) };
  await finish(2, { filename: '/Users/someone/Downloads/private.pdf', incognito: true });
  await finish(3, { filename: '/Users/someone/Downloads/gone.pdf', exists: false });
  await finish(4, { filename: '/Users/someone/Downloads/half.pdf', state: 'interrupted' });
  api.downloads.onChanged.emit({
    id: 5,
    state: { previous: 'in_progress', current: 'interrupted' }
  });
  api.downloads.onChanged.emit({ id: 5, filename: { current: '/x' } });
  await wait(5);
  assert.equal(sockets.length, 0);
  assert.deepEqual(
    searches.map(query => Object.keys(query)),
    [['id'], ['id'], ['id']],
    'Chrome was asked about anything but one download by its id'
  );

  await finish(6, { filename: '/Users/someone/Downloads/Invoice 1042.pdf', url: 'https://x' });
  assert.equal(sockets.length, 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:8931/api/downloads/chrome');
  assert.equal(sockets[0].protocol, 'ori-downloads-v1-report');
  // Ori isn't there: the download is dropped, never tried again.
  sockets[0].close();
  await wait(50);
  assert.equal(sockets.length, 1, 'retried a report');

  // Disconnecting here ends an exchange that is still open.
  await finish(7, { filename: '/Users/someone/Downloads/b.pdf' });
  assert.equal(sockets.length, 2);
  api.storage.onChanged.emit({ pairing: { oldValue: pairing } }, 'local');
  await wait(5);
  assert.equal(sockets[1].readyState, 3);
  assert.deepEqual(
    sockets.flatMap(socket => socket.sent),
    [],
    'sent something before Ori challenged'
  );
});

test('the extension asks for downloads and storage only, and never runs in incognito', async () => {
  const manifest = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url)));
  assert.deepEqual(manifest.permissions, ['downloads', 'storage']);
  assert.equal(manifest.host_permissions, undefined);
  assert.equal(manifest.optional_permissions, undefined);
  assert.equal(manifest.incognito, 'not_allowed');
  assert.match(
    manifest.content_security_policy.extension_pages,
    /connect-src ws:\/\/127\.0\.0\.1:\*/
  );
  const observe = JSON.parse(await readFile(new URL('../observe/manifest.json', import.meta.url)));
  assert.notEqual(manifest.key, observe.key, 'shares an ID with Observe for Ori');
});
