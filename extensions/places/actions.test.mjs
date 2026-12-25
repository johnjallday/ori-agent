import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageKind, placeDraft } from './chrome/actions.js';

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
  for (const raw of [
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
