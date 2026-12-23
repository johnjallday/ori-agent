import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  EXTENSION,
  connectChrome,
  extensionHere,
  pairingCode
} from './downloads-chrome-connect.js';

const LINK = `${EXTENSION}/options.html#8931.c0de`;
globalThis.location = { port: '8931', protocol: 'http:' };

function element(tag, text = '', className = '') {
  const attributes = {};
  return {
    tag,
    textContent: text,
    className,
    hidden: false,
    children: [],
    dataset: {},
    append(...items) {
      this.children.push(...items);
    },
    setAttribute: (name, value) => (attributes[name] = value),
    removeAttribute: name => delete attributes[name],
    getAttribute: name => attributes[name]
  };
}

// The piece over an Ori that answers as downloads_browser_http.go does.
function piece({ here = true, connected = false } = {}) {
  const log = [];
  const ori = { available: true, connected };
  const room = { log, ori, here };
  const made = connectChrome(
    {
      node: element,
      button: (label, action) => Object.assign(element('button', label), { action })
    },
    async path => {
      log.push(path);
      if (room.refuse) throw room.refuse;
      if (path === '/pair') {
        Object.assign(ori, { pairing: true, expires_in: 300, code_id: 'one' });
        return { ...ori, code: 'c0de' };
      }
      ori.pairing = false;
      return { ...ori };
    },
    () => log.push('changed'),
    {
      look: async () => {
        log.push('look');
        return room.here;
      },
      open: url => log.push(url)
    }
  );
  const [connect, again, cancel] = made.actions.children;
  const press = async button => {
    log.length = 0;
    button.action();
    await new Promise(resolve => setImmediate(resolve));
  };
  return Object.assign(room, made, { connect, again, cancel, press });
}

test('the extension’s address is its manifest’s', async () => {
  const manifest = JSON.parse(
    await readFile(
      new URL('../../../../../extensions/downloads/manifest.json', import.meta.url),
      'utf8'
    )
  );
  const id = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest('hex');
  const letters = [...id.slice(0, 32)].map(c => String.fromCharCode(97 + parseInt(c, 16)));
  assert.equal(EXTENSION, `chrome-extension://${letters.join('')}`);
});

test('the code carries this Ori’s port, as Downloads for Ori’s options read it', () => {
  assert.equal(pairingCode('c0de', { port: '8931', protocol: 'http:' }), '8931.c0de');
  assert.equal(pairingCode('c0de', { port: '', protocol: 'http:' }), '80.c0de');
});

test('the look loads one file, sends nothing, and a refusal is a plain no', async () => {
  const asked = [];
  const answer = result => async (url, init) => {
    asked.push([url, init]);
    if (result instanceof Error) throw result;
    return result;
  };
  assert.equal(await extensionHere(answer({ ok: true })), true);
  assert.equal(await extensionHere(answer({ ok: false })), false);
  assert.equal(await extensionHere(answer(new TypeError('Failed to fetch'))), false);
  const [url, init] = asked[0];
  assert.equal(url, `${EXTENSION}/options.html`);
  assert.equal(init.credentials, 'omit');
  assert.equal(init.method, undefined);
  assert.equal(init.body, undefined);
});

test('a press looks, asks for a code, then opens the options with it, in that order', async () => {
  const room = piece();
  assert.deepEqual(room.state(), { here: undefined, opened: false });
  await room.check();
  room.set({ ...room.ori });
  assert.equal(room.connect.textContent, 'Connect Chrome');
  assert.equal(room.said.hidden, true);
  await room.press(room.connect);
  assert.deepEqual(room.log, ['look', '/pair', LINK, 'changed']);
  assert.deepEqual(room.state(), { here: true, opened: true });
  assert.match(room.said.textContent, /Press Connect to Ori there within 5 minutes/);
  assert.doesNotMatch(room.said.textContent, /c0de/);
  assert.deepEqual(
    [room.connect.hidden, room.again.hidden, room.cancel.hidden],
    [true, false, false]
  );
  // The tab did not open, or was closed: the same code, not another one.
  await room.press(room.again);
  assert.deepEqual(room.log, ['look', LINK, 'changed']);
  await room.press(room.cancel);
  assert.deepEqual(room.log, ['/cancel', 'changed']);
  assert.equal(room.connect.hidden, false);
});

test('with the extension gone at the press, no code is made and no tab opens', async () => {
  const room = piece();
  await room.check();
  room.here = false;
  await room.press(room.connect);
  assert.ok(!room.log.includes('/pair'));
  assert.ok(!room.log.some(entry => entry.startsWith('chrome-extension:')));
  assert.deepEqual(room.state(), { here: false, opened: false });

  // And while a code waits: the tab is not opened again.
  const later = piece();
  await later.check();
  await later.press(later.connect);
  later.here = false;
  await later.press(later.again);
  assert.ok(!later.log.some(entry => entry.startsWith('chrome-extension:')));
  assert.equal(later.state().opened, false);
});

test('a code that ended while Ori looks is not opened again', async () => {
  const room = piece();
  await room.check();
  await room.press(room.connect);
  room.log.length = 0;
  room.again.action();
  room.set({ available: true }); // cancelled in another window
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(!room.log.some(entry => entry.startsWith('chrome-extension:')));
  assert.equal(room.connect.hidden, false);
});

test('the wait ends when Chrome paired, the code ran out or another replaced it', async () => {
  for (const next of [
    { available: true, connected: true },
    { available: true, failure: 'expired' },
    { available: true, pairing: true, code_id: 'two' }
  ]) {
    const room = piece();
    await room.check();
    await room.press(room.connect);
    room.set({ ...room.ori, expires_in: 60 });
    assert.equal(room.state().opened, true);
    assert.match(room.said.textContent, /within a minute/);
    room.set(next);
    assert.equal(room.state().opened, false);
    assert.equal(room.connect.textContent, next.connected ? 'Pair again' : 'Connect Chrome');
  }
});

test('a refused request says why, opens nothing and can be pressed again', async () => {
  const room = piece();
  await room.check();
  room.set({ ...room.ori });
  room.refuse = Object.assign(new Error('Link Downloads first.'), { status: 409 });
  await room.press(room.connect);
  assert.equal(room.said.textContent, 'Link Downloads first.');
  assert.equal(room.connect.getAttribute('aria-disabled'), undefined);
  room.refuse = new TypeError('Failed to fetch');
  await room.press(room.connect);
  assert.match(room.said.textContent, /Couldn’t reach Ori/);
  // Ori answers again: what was said about it goes, with no press.
  room.set({ ...room.ori });
  assert.equal(room.said.hidden, true);
  room.refuse = null;
  await room.press(room.connect);
  assert.equal(room.state().opened, true);
});
