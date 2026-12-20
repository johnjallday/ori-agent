import test from 'node:test';
import assert from 'node:assert/strict';
import { mailroomSign, mailroomStation } from './downloads-mailroom.js';
import { downloadsAnswers, downloadsAnswer } from './downloads-answer.js';
import { folderBuildings } from './workspace-folder-stations.js';

test('only verified references get priority after the anchor, never a second building', () => {
  const dir = (id, extra = {}) => ({ id, source: 'reference', name: 'Downloads', ...extra });
  const { shown, more } = folderBuildings({
    loaded: true,
    anchorId: 'a',
    directories: [
      dir('b'),
      dir('c'),
      dir('d'),
      dir('e'),
      dir('a'),
      dir('f', { downloads: true }),
      dir('x', { downloads: true, on_map: true }),
      dir('y', { downloads: true, internal: true })
    ]
  });
  assert.deepEqual(
    shown.map(row => row.id),
    ['a', 'f', 'b', 'c']
  );
  assert.equal(more, 2);
});
test('the station separates loading and unreadable from zero and partial', () => {
  assert.equal(mailroomSign(undefined), 'Checking…');
  assert.equal(mailroomSign(null), 'Unavailable');
  const page = { reviewed: true, rows: [] };
  assert.equal(mailroomSign(downloadsAnswer(page)), 'No new files');
  assert.match(mailroomSign(downloadsAnswer({ ...page, partial: true })), /partial/);
  assert.match(mailroomStation(null, true).value, /workspace/);
  assert.match(mailroomStation(null, false).value, /Linked/);
});
test('a page that woke up lists Downloads only once the choice is confirmed', async () => {
  let reads = 0;
  let confirmed = false;
  const store = downloadsAnswers(
    'w',
    async () => {
      reads++;
      return new Response(JSON.stringify({ entries: [] }));
    },
    null,
    () => true, // what the page still remembers
    async () => confirmed
  );
  const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
  store.directories([{ id: 'a', downloads: true }]);
  store.refreshDirectories();
  await settle();
  assert.equal(reads, 0);
  confirmed = true;
  store.refreshDirectories();
  await settle();
  assert.equal(reads, 1);
});
test('a page lists Downloads by itself only while new files are watched', async () => {
  let reads = 0;
  let may;
  const changes = [];
  const store = downloadsAnswers(
    'w',
    async () => {
      reads++;
      return new Response(JSON.stringify({ entries: [{ name: 'A', path: 'A', asks: true }] }));
    },
    link => changes.push(link),
    () => may
  );
  const settle = () => new Promise(resolve => setImmediate(() => setImmediate(resolve)));
  store.directories([{ id: 'a', downloads: true }]);
  store.refreshDirectories();
  await settle();
  assert.equal(reads, 0);
  assert.equal(mailroomSign(store.get('a')), 'Checking…');
  may = false;
  store.modeChanged();
  store.refreshDirectories();
  store.sync([{ link: 'a', asks_where: true, state: 'reported' }]);
  await settle();
  assert.equal(reads, 0);
  assert.deepEqual(changes, ['a']);
  // No count nobody has read, and no tone that asks for attention.
  assert.equal(mailroomSign(store.get('a')), 'Open to check');
  assert.equal(mailroomStation(store.get('a'), true).tone, '');
  // Opening Downloads reads it, and that count stays.
  await store.refresh('a');
  assert.equal(mailroomSign(store.get('a')), '1 loose file');
  store.refreshDirectories();
  await settle();
  assert.equal(reads, 1);
  may = true;
  store.modeChanged();
  await settle();
  assert.equal(reads, 2);
  // A read in flight when the person stops it is not shown.
  store.refreshDirectories();
  may = false;
  store.modeChanged();
  await settle();
  assert.equal(mailroomSign(store.get('a')), 'Open to check');
});
test('an anchored folder with no lead survives report refreshes and forgets a disconnected read', async () => {
  let reads = 0;
  const store = downloadsAnswers('w', async url => {
    assert.equal(url, '/api/workspaces/w/directories/a/asking-files');
    reads++;
    return new Response(JSON.stringify({ reviewed: true, entries: [] }));
  });
  store.directories([
    { id: 'a', downloads: true },
    { id: 'b', name: 'Downloads' }
  ]);
  store.sync([]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.equal(store.get('a').heading, '0 new files');
  store.directories([]);
  assert.equal(store.get('a'), undefined);
});
