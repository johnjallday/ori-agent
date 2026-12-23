import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';

const CODE = 'c0de'.repeat(16);
const KEY = 'a1'.repeat(32);
let copies = 0;

// Drives the shipped page's own script over the elements it asks for. Every
// socket it opens is refused at once, as when Ori is not running.
async function open(t, { hash = '', pairing = null, framed = false } = {}) {
  const store = pairing ? { pairing } : {};
  const sockets = [];
  const order = [];
  const element = () => ({ textContent: '', value: '', hidden: false });
  const input = element();
  const status = element();
  const asked = Object.assign(element(), { hidden: true });
  const disconnect = Object.assign(element(), { hidden: true });
  const form = { querySelector: () => input, reset: () => (input.value = '') };
  const body = { children: 1, replaceChildren: () => (body.children = 0) };
  const location = { hash, pathname: '/options.html' };
  const changed = [];
  const globals = {
    location,
    history: {
      replaceState(_state, _title, url) {
        order.push('address');
        location.hash = '';
        location.replaced = url;
      }
    },
    document: {
      body,
      querySelector(query) {
        order.push(query);
        return { '[role=status]': status, form, '#asked': asked, '#disconnect': disconnect }[query];
      }
    },
    chrome: {
      storage: {
        local: {
          get: async () => ({ ...store }),
          set: async next => void Object.assign(store, next),
          remove: async key => void delete store[key]
        },
        onChanged: { addListener: listener => changed.push(listener) }
      }
    },
    WebSocket: class {
      static OPEN = 1;
      constructor(url) {
        sockets.push(url);
        setImmediate(() => this.onclose?.());
      }
      close() {}
    }
  };
  const heard = {};
  globals.window = { addEventListener: (kind, listener) => (heard[kind] = listener) };
  globals.window.top = framed ? {} : globals.window;
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
    t.after(() =>
      before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]
    );
  }
  await import(`./options.js?${++copies}`);
  await wait(5);
  const press = async () => {
    await form.onsubmit?.({ preventDefault() {} });
    await wait(5);
  };
  return {
    heard,
    input,
    status,
    asked,
    disconnect,
    form,
    body,
    location,
    store,
    sockets,
    order,
    press
  };
}

test('a link’s code leaves the address first, is shown, and pairs nothing by itself', async t => {
  const page = await open(t, { hash: `#8931.${CODE}` });
  assert.equal(page.order[0], 'address', 'before the page is even read');
  assert.equal(page.location.replaced, '/options.html');
  assert.equal(page.input.value, `8931.${CODE}`);
  assert.equal(page.asked.hidden, false);
  assert.match(page.asked.textContent, /^Ori on port 8931 asks to connect Chrome\./);
  assert.deepEqual(page.sockets, []);
  assert.deepEqual(page.store, {}, 'the code is kept nowhere');
  await page.press();
  assert.deepEqual(page.sockets, ['ws://127.0.0.1:8931/api/downloads/chrome']);
  assert.match(page.status.textContent, /^Couldn’t pair\. A code works once/);
  assert.equal(page.input.value, '');
  assert.equal(page.asked.hidden, true);
  assert.deepEqual(page.store, {});
});

test('with no code the page is as it was, and a pasted code still pairs', async t => {
  const page = await open(t);
  assert.ok(!page.order.includes('address'));
  assert.equal(page.asked.hidden, true);
  assert.match(page.status.textContent, /^Not connected\. Start in Ori/);
  page.input.value = `8765.${CODE}`;
  page.input.oninput();
  await page.press();
  assert.deepEqual(page.sockets, ['ws://127.0.0.1:8765/api/downloads/chrome']);
});

test('a code that is not whole gets one answer, from a link or pasted', async t => {
  const page = await open(t, { hash: '#8931.c0de' });
  assert.equal(page.location.hash, '');
  assert.equal(page.input.value, '');
  assert.equal(page.asked.hidden, true);
  const said = page.status.textContent;
  assert.match(said, /isn’t a whole pairing code/);
  page.input.value = '8931.c0de';
  await page.press();
  assert.equal(page.status.textContent, said);
  assert.deepEqual(page.sockets, []);
});

test('a connection Chrome has is named before the press and stays when pairing fails', async t => {
  for (const [port, words] of [
    [8931, /replaces the connection Chrome already has with it/],
    [8765, /replaces Chrome’s connection to Ori on port 8765/]
  ]) {
    const page = await open(t, { hash: `#8931.${CODE}`, pairing: { port, key: KEY } });
    assert.match(page.asked.textContent, words);
    assert.match(page.status.textContent, new RegExp(`Connected to Ori on port ${port}`));
    assert.equal(page.disconnect.hidden, false);
    await page.press();
    assert.deepEqual(page.store, { pairing: { port, key: KEY } });
    assert.match(page.status.textContent, /^Couldn’t pair/);
  }
});

test('a link opened over the page leaves the address and changes no code', async t => {
  const page = await open(t, { hash: `#8931.${CODE}` });
  page.location.hash = `#6666.${CODE}`;
  page.heard.hashchange();
  await wait(5);
  assert.equal(page.location.hash, '');
  assert.equal(page.input.value, `8931.${CODE}`);
  assert.match(page.asked.textContent, /port 8931/);
  assert.match(page.status.textContent, /didn’t take the new code/);
});

test('typing over the link’s code takes its request away', async t => {
  const page = await open(t, { hash: `#8931.${CODE}` });
  page.input.oninput();
  assert.equal(page.asked.hidden, true);
});

test('inside a frame nothing is shown and a press does nothing', async t => {
  const page = await open(t, { hash: `#8931.${CODE}`, framed: true });
  assert.equal(page.location.hash, '');
  assert.equal(page.body.children, 0);
  assert.equal(page.form.onsubmit, undefined);
  assert.equal(page.input.value, '');
  await page.press();
  assert.deepEqual(page.sockets, []);
});

test('the manifest opens the options page to this Mac’s two hosts, and nothing else', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', import.meta.url)));
  assert.deepEqual(manifest.web_accessible_resources, [
    { resources: ['options.html'], matches: ['http://localhost/*', 'http://127.0.0.1/*'] }
  ]);
  assert.match(
    manifest.content_security_policy.extension_pages,
    /; frame-ancestors 'none'$/,
    'no page may frame it'
  );
  for (const key of ['externally_connectable', 'content_scripts', 'host_permissions'])
    assert.equal(manifest[key], undefined, key);
  assert.deepEqual(manifest.permissions, ['downloads', 'storage']);
});
