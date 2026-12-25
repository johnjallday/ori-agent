import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageKind } from './chrome/actions.js';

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
