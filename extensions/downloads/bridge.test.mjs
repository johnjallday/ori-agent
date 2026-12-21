import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { createHmac, randomBytes, webcrypto } from 'node:crypto';
import { PATH, PROTOCOLS, pair, parseCode, report, revoke, validPairing } from './bridge.js';

if (!globalThis.crypto) globalThis.crypto = webcrypto;
const mac = (key, text) => createHmac('sha256', key).update(text).digest('hex');
const secret = () => randomBytes(32).toString('hex');

// Ori's side of one socket, as internal/workspace/download_browser.go speaks
// it: a challenge, then whatever the test's script says to Chrome's messages.
function ori(t, script) {
  const sockets = [];
  const original = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = original;
  });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    constructor(url, protocol) {
      this.url = url;
      this.protocol = protocol;
      this.nonce = secret();
      sockets.push(this);
      setImmediate(() => this.onmessage?.({ data: this.nonce }));
    }
    // What Chrome proved, as Ori checks it.
    proven(key, data) {
      const [client, proof] = data.split(':');
      this.transcript = `${this.protocol}:${this.nonce}:${client}`;
      return proof === mac(key, 'client:' + this.transcript);
    }
    send(data) {
      this.sent.push(data);
      setImmediate(() => script(this, data, this.sent.length));
    }
    say(data) {
      this.onmessage?.({ data });
    }
    close() {
      if (this.readyState === 3) return;
      this.readyState = 3;
      this.onclose?.();
    }
  };
  return sockets;
}

test('a code pairs only after Chrome saved the key Ori derives, and Ori confirms it', async t => {
  const code = secret();
  const order = [];
  const sockets = ori(t, (socket, data, n) => {
    if (n === 1) {
      assert.ok(socket.proven(code, data));
      return socket.say('pair:' + mac(code, `server:${socket.transcript}:pair`));
    }
    order.push('stored');
    assert.equal(data, mac(code, 'stored:' + socket.transcript));
    // The confirmation and the close arrive together.
    socket.say(mac(code, 'paired:' + socket.transcript));
    socket.close();
  });
  let saved;
  const pairing = await pair({ port: 8931, key: code }, undefined, async value => {
    order.push('saved');
    saved = value;
  });
  const [socket] = sockets;
  assert.equal(socket.url, `ws://127.0.0.1:8931${PATH}`);
  assert.equal(socket.protocol, PROTOCOLS.pair);
  assert.deepEqual(order, ['saved', 'stored']);
  assert.deepEqual(pairing, { port: 8931, key: mac(code, 'key:' + socket.transcript) });
  assert.deepEqual(saved, pairing);
  assert.ok(!socket.sent.some(message => message.includes(code)), 'the code itself was sent');
});

test('pairing refuses an answer Ori did not sign, and a missing confirmation', async t => {
  const code = secret();
  ori(t, (socket, data, n) => {
    if (n === 1) socket.say('pair:' + mac(secret(), `server:${socket.transcript}:pair`));
  });
  let saves = 0;
  await assert.rejects(pair({ port: 1, key: code }, undefined, () => saves++));
  assert.equal(saves, 0);

  ori(t, (socket, data, n) => {
    if (n === 1 && socket.proven(code, data))
      socket.say('pair:' + mac(code, `server:${socket.transcript}:pair`));
    else socket.close();
  });
  await assert.rejects(pair({ port: 1, key: code }, undefined, () => saves++));
  assert.equal(saves, 1, 'saved, then refused for want of confirmation');
});

test('a location is sent only after a signed yes, bound to this exchange', async t => {
  const key = secret();
  const location = '/Users/someone/Downloads/Invoice: 1042.pdf';
  let answer = 'want';
  const sockets = ori(t, (socket, data, n) => {
    if (n === 1 && socket.proven(key, data))
      socket.say(`${answer}:` + mac(key, `server:${socket.transcript}:${answer}`));
  });
  assert.equal(await report({ port: 2, key }, location, undefined), true);
  const sent = sockets[0].sent[1];
  assert.equal(sent, mac(key, `location:${sockets[0].transcript}:${location}`) + ':' + location);

  answer = 'skip';
  assert.equal(await report({ port: 2, key }, location, undefined), false);
  assert.equal(sockets[1].sent.length, 1, 'only the proof went to an Ori that said no');

  // A yes signed with another key, or for another exchange, is no yes.
  const forged = ori(t, (socket, data, n) => {
    if (n === 1) socket.say('want:' + mac(key, `server:${PROTOCOLS.report}:x:y:want`));
  });
  await assert.rejects(report({ port: 2, key }, location, undefined));
  assert.equal(forged[0].sent.length, 1, 'a location went after a forged yes');
});

test('a stopped exchange sends nothing more', async t => {
  const key = secret();
  const sockets = ori(t, () => {});
  const controller = new AbortController();
  const pending = report({ port: 3, key }, '/Users/someone/Downloads/a.pdf', controller.signal);
  await tick();
  await tick();
  controller.abort();
  await assert.rejects(pending);
  assert.equal(sockets[0].readyState, 3);
  assert.ok(sockets[0].sent.length <= 1);
});

test('revoking needs Ori to prove it forgot the key', async t => {
  const key = secret();
  let honest = true;
  ori(t, (socket, data, n) => {
    if (n === 1 && socket.proven(key, data))
      socket.say(mac(honest ? key : secret(), 'revoked:' + socket.transcript));
  });
  assert.equal(await revoke({ port: 4, key }), true);
  honest = false;
  await assert.rejects(revoke({ port: 4, key }));
});

test('codes and pairings are checked before any socket opens', () => {
  const key = 'a'.repeat(64);
  assert.deepEqual(parseCode(` 8765.${key} `), { port: 8765, key });
  for (const text of [key, `8765.${key}.x`, `0.${key}`, `70000.${key}`, `87a.${key}`, '8765.short'])
    assert.equal(parseCode(text), null, text);
  assert.equal(validPairing({ port: 8765, key: key.toUpperCase() }), false);
  assert.equal(validPairing(null), false);
  return assert.rejects(report({ port: 8765, key: 'nope' }, '/x', undefined));
});
