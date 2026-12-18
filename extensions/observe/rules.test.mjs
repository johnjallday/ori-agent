import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { classify, sites } from './rules.js';

test('only fixed public documentation routes produce a topic', () => {
  const page = 'https://developer.mozilla.org/en-US/docs/Web/CSS/display';
  assert.deepEqual(classify(page), { site: sites[0], topic: 'css' });
  assert.equal(classify(page.replace('CSS', 'JavaScript')).topic, 'javascript');
  assert.equal(classify('https://docs.python.org/3/library/math.html').topic, 'library');
  assert.equal(classify('https://docs.python.org/3/tutorial/index.html').topic, 'python');
  for (const raw of [
    undefined,
    'chrome://settings',
    page + '?token=abc',
    page + '#personal',
    page.replace('https:', 'http:'),
    page.replace('org/', 'org.example/'),
    page.replace('CSS', 'Login'),
    page.replace('://', '://user@'),
    'https://docs.python.org/account'
  ])
    assert.equal(classify(raw), null);
});

test('only optional exact hosts; manifest identity matches socket guard', async () => {
  const m = JSON.parse(await readFile(new URL('./manifest.json', import.meta.url)));
  assert.deepEqual(m.permissions, ['idle', 'storage']);
  assert.deepEqual(m.optional_host_permissions, sites);
  assert.equal(m.host_permissions, undefined);
  assert.equal(m.content_scripts, undefined);
  assert.equal(m.incognito, 'not_allowed');
  const id = [
    ...createHash('sha256').update(Buffer.from(m.key, 'base64')).digest('hex').slice(0, 32)
  ]
    .map(x => String.fromCharCode(97 + parseInt(x, 16)))
    .join('');
  assert.ok(
    (await readFile(new URL('../../internal/observe/bridge.go', import.meta.url), 'utf8')).includes(
      `chrome-extension://${id}`
    )
  );
});
