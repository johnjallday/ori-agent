import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { deliveryListener, pageKind, placeDraft } from './chrome/actions.js';

test('only an active tab and session state, no site access or automatic code', () => {
  const manifest = JSON.parse(readFileSync(new URL('./chrome/manifest.json', import.meta.url)));
  assert.deepEqual(manifest.permissions.sort(), ['activeTab', 'scripting', 'storage']);
  for (const key of [
    'background',
    'content_scripts',
    'host_permissions',
    'optional_host_permissions',
    'externally_connectable'
  ])
    assert.equal(manifest[key], undefined);
  assert.equal(manifest.incognito, 'not_allowed');
});
test('only local Home URLs can be chosen. Never keep a query from Home or Maps', () => {
  assert.deepEqual(pageKind('http://localhost:19873/?private=1'), {
    home: 'http://localhost:19873'
  });
  assert.deepEqual(pageKind('http://127.0.0.1:8765/'), { home: 'http://127.0.0.1:8765' });
  assert.deepEqual(pageKind('https://www.google.com/maps/@40,-73,12z?authuser=1'), { maps: true });
  for (const url of [
    undefined,
    'chrome://settings',
    'http://localhost.example:8765/',
    'https://www.google.com/mapsfake',
    'http://localhost:8765/settings',
    'http://user@localhost:8765/',
    'https://google.com.evil.example/maps',
    'https://www.google.com/'
  ])
    assert.deepEqual(pageKind(url), {});
});

test('specific place only, separate public ID from camera, tracking and account parameters', () => {
  assert.deepEqual(
    placeDraft(
      'https://www.google.com/maps/u/1/place/Caf%C3%A9+Lune/@1.2,5.4,17z/data=!3m1!1s0xa:0xbc!3d5?authuser=3&token=secret#private'
    ),
    { name: 'Café Lune', url: 'https://www.google.com/maps?cid=188' }
  );
  assert.deepEqual(placeDraft('https://maps.google.com/maps/place/The+Nest?authuser=3#private'), {
    name: 'The Nest',
    url: 'https://www.google.com/maps/place/The+Nest'
  });
  assert.deepEqual(placeDraft('https://www.google.com/maps/place/A/data=!4m2!3m1!1s0x1%3A0x4c1'), {
    name: 'A',
    url: 'https://www.google.com/maps?cid=1217'
  });
  for (const raw of [
    'https://www.google.com/maps/place/MP86%2B5W+Minato+City,+Tokyo',
    'https://www.google.com/maps/place/40.123+N+73.123+W',
    'https://www.google.com/maps/place/X/data=!1s0x1%3A0xab!1s0x1:0xcd',
    'https://www.google.com/maps/place/X/data=!1s0x1%3A0x2%GF',
    'https://www.google.com/maps/place/X/data=!1s0x1%3A0x2zz',
    'https://www.google.com/maps/search/test',
    'https://www.google.com/maps/@41,-72,12z',
    'https://www.google.com/maps/place/41.45,-72.56',
    'https://www.google.com/maps/place/@41,42',
    'https://www.google.com/maps/place/X/data=!1s0x1:0xab!1s0x1:0xcd',
    'https://www.google.com/maps/place/Some%2Fwhere',
    'https://example.org/maps/place/test',
    'https://www.google.com/maps/place/%AA'
  ]) {
    assert.equal(placeDraft(raw), null, raw);
  }
});

test('a press sends at most one draft to the chosen live top-level document', async () => {
  const home = { origin: 'http://localhost:8765', tabId: 4, documentId: 'a' };
  const sender = {
    id: 'extension',
    frameId: 0,
    tab: { id: 4 },
    documentId: 'a',
    origin: home.origin
  };
  const request = { nonce: 'new', expires: Date.now() + 5000 };
  const draft = { name: 'June' };
  let active = true;
  const receive = deliveryListener(home, request, draft, async () => active, sender.id);
  const ask = (phase, overrides = {}, nonce = request.nonce) =>
    new Promise(resolve => {
      if (!receive({ phase, nonce }, { ...sender, ...overrides }, resolve)) resolve('ignored');
    });
  for (const bad of [
    { id: 'other' },
    { frameId: 1 },
    { tab: { id: 3 } },
    { documentId: 'b' },
    { origin: 'http://localhost:1111' }
  ]) {
    assert.equal(await ask('check', bad), 'ignored');
  }
  assert.equal(await ask('check', {}, 'old'), 'ignored');
  assert.equal(await ask('deliver'), 'ignored');
  assert.deepEqual(await ask('check'), { allowed: true, draft: null });
  assert.deepEqual(await ask('deliver'), { allowed: true, draft });
  assert.equal(await ask('deliver'), 'ignored');

  for (const reason of ['revoked', 'expired']) {
    active = true;
    const next = deliveryListener(home, request, draft, async () => active, sender.id);
    const call = phase =>
      new Promise(resolve => {
        if (!next({ phase, nonce: request.nonce }, sender, resolve)) resolve(null);
      });
    assert.deepEqual(await call('check'), { allowed: true, draft: null });
    if (reason === 'revoked') active = false;
    else request.expires = Date.now();
    assert.equal(await call('deliver'), null);
  }
});
