import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COLLECTED_FAILED,
  findSongs,
  readCollected,
  relateCollected,
  saveCollected
} from './music-collected.js';
import { addMenu, collectedPanel } from './music-base-overview.js';

const answer =
  (ok, body = {}, sent = []) =>
  async (url, options) => {
    sent.push([url, options.method || 'GET', options.body]);
    return { ok, json: async () => body };
  };

test('a save goes to this Base alone, and only its own item confirms it', async () => {
  const sent = [];
  const draft = { id: 'n1', kind: 'reference', title: 'Drums', address: 'https://example.com/' };
  await saveCollected('a/b', draft, answer(true, { item: { id: 'n1' } }, sent));
  assert.deepEqual(sent, [
    ['/api/workspaces/a%2Fb/assistant-program/collected', 'POST', JSON.stringify(draft)]
  ]);
  const failed = { message: COLLECTED_FAILED };
  await assert.rejects(saveCollected('b', draft, answer(true, {})), failed);
  await assert.rejects(saveCollected('b', draft, answer(false, { error: 'raw words' })), failed);
  await assert.rejects(
    saveCollected('b', draft, async () => {
      throw new TypeError('network');
    }),
    failed
  );
  const refused = { reason: 'address', error: 'Ori can’t save this address.' };
  await assert.rejects(saveCollected('b', draft, answer(false, refused)), {
    message: refused.error
  });
});

test('a list that did not arrive is an error, never an empty one', async () => {
  await assert.rejects(readCollected('b', 0, answer(true, {})), /could not be read/);
  await assert.rejects(readCollected('b', 0, answer(false)), /could not be read/);
  const page = { total: 0, items: [] };
  assert.equal(await readCollected('b', 25, answer(true, { collected: page })), page);
});

test('only songs that are current now can be chosen, by their ID', async () => {
  const sent = [];
  const rows = [
    { id: 's1', name: 'Night', can_star: true },
    { id: 's2', name: 'Night' },
    ...Array.from({ length: 9 }, (_, i) => ({ id: 'x' + i, name: 'Night', can_star: true }))
  ];
  const found = await findSongs('b', 'night & day', answer(true, { rows }, sent));
  assert.match(sent[0][0], /folder_sections=1&view=current&text=night\+%26\+day/);
  assert.equal(found.rows.length, 8);
  assert.equal(found.more, true);
  assert.ok(!found.rows.some(row => row.id === 's2'));
  const related = [];
  await relateCollected('b', 'n/1', '', answer(true, { item: { id: 'n/1' } }, related));
  assert.deepEqual(related[0], [
    '/api/workspaces/b/assistant-program/collected/n%2F1/song',
    'POST',
    '{"entry_id":""}'
  ]);
});

test('Overview draws saved words as text, and tells unread from none', () => {
  const item = {
    id: 'n1',
    kind: 'reference',
    title: '<img src=x>',
    host: 'example.com',
    address: 'https://example.com/',
    song: { name: '<b>Night' }
  };
  const html = collectedPanel({ collected: { total: 7, items: [item] } });
  assert.match(html, /references \(7\)[\s\S]*data-home-press="collected">View all/);
  assert.match(html, /data-home-press="collected-n1"/);
  assert.match(html, /&lt;img src=x&gt;/);
  assert.match(html, /Web reference · example\.com · About &lt;b&gt;Night/);
  assert.doesNotMatch(html, /<a |<img/);
  assert.match(collectedPanel({ collected: { total: 0, items: [] } }), /\(0\)[\s\S]*first idea/);
  const unread = collectedPanel({});
  assert.match(unread, /could not be read/);
  assert.doesNotMatch(unread, /\(0\)/);
  assert.match(addMenu(), /music-idea[\s\S]*music-reference/);
});
