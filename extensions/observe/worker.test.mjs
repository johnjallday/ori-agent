import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createHmac, webcrypto } from 'node:crypto';

// Drive the shipped listener graph, not a second implementation of its eligibility rules.
function event() {
  return {
    addListener(fn) {
      this.emit = fn;
    }
  };
}

test('only focused, active, permitted documentation starts a visit; interruption closes it', async t => {
  const tab = {
    id: 1,
    active: true,
    status: 'complete',
    url: 'https://developer.mozilla.org/en-US/docs/Web/CSS/example'
  };
  const win = { id: 1, type: 'normal', focused: true };
  let idle = 'active',
    allowed = true,
    connected = false;
  const calls = [];
  const original = globalThis.WebSocket;
  if (!globalThis.crypto) globalThis.crypto = webcrypto;
  t.after(() => {
    delete globalThis.chrome;
    globalThis.WebSocket = original;
  });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    send(data) {
      this.sent.push(data);
    }
    constructor(endpoint) {
      this.endpoint = endpoint;
      calls.push(this);
    }
    close() {
      this.closed = true;
    }
  };
  const api = (globalThis.chrome = {
    windows: { getLastFocused: async () => win, onFocusChanged: event(), WINDOW_ID_NONE: -1 },
    tabs: {
      query: async () => [tab],
      onActivated: event(),
      onUpdated: event(),
      onRemoved: event()
    },
    permissions: { contains: async () => allowed, onRemoved: event() },
    idle: { queryState: async () => idle, onStateChanged: event() },
    action: { onClicked: event() },
    storage: {
      local: {
        get: async () => (connected ? { pairing: { key: 'a'.repeat(64), port: 1234 } } : {})
      },
      onChanged: event()
    }
  });
  await import('./worker.js');
  async function activate() {
    api.tabs.onActivated.emit();
    await setImmediate();
  }
  await activate();
  connected = true;
  tab.incognito = true;
  await activate();
  tab.incognito = false;
  win.focused = false;
  await activate();
  win.focused = true;
  idle = 'idle';
  await activate();
  idle = 'active';
  allowed = false;
  await activate();
  allowed = true;
  api.tabs.onUpdated.emit(2, { status: 'complete' }, { active: false });
  await setImmediate();
  assert.equal(calls.length, 0);
  for (const interrupt of [
    () => api.idle.onStateChanged.emit('idle'),
    () => api.permissions.onRemoved.emit(),
    () => api.windows.onFocusChanged.emit(-1),
    () => api.tabs.onUpdated.emit(1, { status: 'loading' }, tab),
    () => api.storage.onChanged.emit()
  ]) {
    await activate();
    const socket = calls.at(-1);
    assert.equal(socket.endpoint, 'ws://127.0.0.1:1234/api/observe/chrome');
    assert.ok(!socket.closed);
    interrupt();
    assert.equal(socket.closed, true);
  }
  assert.equal(calls.length, 5);
  const mac = text => createHmac('sha256', 'a'.repeat(64)).update(text).digest('hex');
  let dwell;
  const timer = globalThis.setTimeout;
  t.after(() => {
    globalThis.setTimeout = timer;
  });
  globalThis.setTimeout = (fn, ms) => {
    if (ms === 12000) dwell = fn;
  };
  for (const mode of ['python', 'revoked', 'web']) {
    allowed = true;
    dwell = null;
    await activate();
    const socket = calls.at(-1);
    const nonce = 'b'.repeat(64);
    await socket.onmessage({ data: nonce });
    const transcript = `ori-v1-visit:${nonce}:${socket.sent[0].split(':')[0]}`;
    const mask = mode === 'python' ? 'python' : 'web';
    await socket.onmessage({ data: `${mask}:${mac('server:' + transcript + ':' + mask)}` });
    if (mode === 'python') {
      assert.equal(dwell, null);
      assert.ok(socket.closed);
      continue;
    }
    api.tabs.onRemoved.emit(99);
    assert.ok(!socket.closed);
    allowed = mode !== 'revoked';
    await dwell();
    if (allowed) assert.equal(socket.sent[1], mac(`topic:${transcript}:css`));
    else assert.equal(socket.sent.length, 1);
  }
});
