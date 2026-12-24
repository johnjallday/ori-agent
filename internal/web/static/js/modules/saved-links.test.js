import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  browserHost,
  canOpen,
  collectionsIn,
  failureText,
  inCollection,
  matchesSaved,
  tooLong
} from './saved-links-parts.js';
import { joinRecords, pinnedFirst, upsert } from './saved-links.js';

const tokyo = { id: 'c1', name: 'Tokyo' };
const item = (over = {}) => ({
  id: 'a',
  url: 'https://www.instagram.com/reel/C8abc/',
  host: 'www.instagram.com',
  openable: true,
  title: 'Café by the river',
  note: 'Try the ANMITSU',
  collections: [tokyo],
  ...over
});

test('Open needs Ori and the browser to agree on the host', () => {
  assert.equal(canOpen(item()), true);
  assert.equal(canOpen(item({ openable: false, host: '' })), false);
  assert.equal(canOpen(item({ url: 'javascript:alert(1)', host: 'www.instagram.com' })), false);
  // The browser reads a backslash as a slash, so this really goes to evil.example.
  const disguised = 'https://evil.example\\.www.instagram.com/';
  assert.equal(browserHost(disguised), 'evil.example');
  assert.equal(canOpen(item({ url: disguised })), false);
  // Lookalike names are compared, and shown, in ASCII.
  assert.equal(browserHost('https://\u0430pple.com/'), 'xn--pple-43d.com');
  assert.equal(browserHost('not a link'), '');
  assert.equal(browserHost('ftp://example.com/'), '');
});

test('search covers name, note, link and collection, in any order and case', () => {
  for (const query of [
    '',
    '  ',
    'café',
    'anmitsu river',
    'REEL',
    'instagram tokyo',
    'ＴＯＫＹＯ'
  ]) {
    assert.equal(matchesSaved(item(), query), true, query);
  }
  assert.equal(matchesSaved(item(), 'river kyoto'), false);
  assert.equal(matchesSaved(item(), 'river', 'c1'), true);
  assert.equal(matchesSaved(item(), 'river', 'c2'), false);
});

test('collections are listed once, by name', () => {
  const food = { id: 'c2', name: 'Food' };
  const items = [item(), item({ id: 'b', collections: [tokyo, food] })];
  assert.deepEqual(collectionsIn(items), [food, tokyo]);
  assert.equal(inCollection(items[0], ' tokyo '), true);
  assert.equal(inCollection(items[0], 'Food'), false);
});

test('a value over a limit is named, counted as the server counts it', () => {
  assert.equal(tooLong({ url: 'a'.repeat(8000), title: ` ${'é'.repeat(200)} `, note: '' }), '');
  assert.equal(tooLong({ title: '😀'.repeat(200) }), '');
  assert.match(tooLong({ url: 'é'.repeat(4001) }), /link is too long: 8002 .* 8000/);
  assert.match(tooLong({ url: 'x', note: 'n'.repeat(4001) }), /note is too long: 4001 .* 4000/);
  assert.match(tooLong({ collection: 'c'.repeat(61) }), /collection name is too long/);
});

test('links and places are shown with each other, and a missing link is left out', () => {
  const place = (id, over) => ({ id, name: id, area: '', destination: '', posts: [], ...over });
  const { links, places } = joinRecords(
    [item(), item({ id: 'b' })],
    [place('p', { destination: 'b', posts: ['a', 'gone'] }), place('q', { posts: ['a'] })]
  );
  assert.deepEqual(
    links.map(link => link.places.map(on => [on.id, on.destination])),
    [
      [
        ['p', false],
        ['q', false]
      ],
      [['p', true]]
    ]
  );
  assert.equal(places[0].destinationLink.id, 'b');
  assert.deepEqual(
    places[0].postLinks.map(link => link.id),
    ['a']
  );
  assert.equal(places[1].destinationLink, null);
});

test('a changed record keeps its position and a new one comes first', () => {
  const list = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(upsert(list, { id: 'b', n: 1 }), [{ id: 'a' }, { id: 'b', n: 1 }]);
  assert.deepEqual(upsert(list, { id: 'c' }), [{ id: 'c' }, { id: 'a' }, { id: 'b' }]);
});

test('the order right after a press is the order a reload gives', () => {
  const ids = list => pinnedFirst(list).map(link => link.id);
  // Newest first, as the server sends it.
  let loaded = ['e', 'd', 'c', 'b', 'a'].map(id => ({ id, pinned: false }));
  const press = (id, pinned) => (loaded = upsert(loaded, { id, pinned }));
  press('a', true);
  assert.deepEqual(ids(loaded), ['a', 'e', 'd', 'c', 'b']);
  press('c', true); // among the pinned ones, the newer save leads
  assert.deepEqual(ids(loaded), ['c', 'a', 'e', 'd', 'b']);
  loaded = upsert(loaded, { id: 'f', pinned: false }); // a new save goes after them
  assert.deepEqual(ids(loaded), ['c', 'a', 'f', 'e', 'd', 'b']);
  press('c', false);
  press('a', false);
  assert.deepEqual(ids(loaded), ['f', 'e', 'd', 'c', 'b', 'a']);
});

test('a pin and a picture are for Saved, and nothing on a place changes with them', () => {
  const place = { id: 'p', name: 'p', area: '', destination: 'a', posts: ['b'] };
  const draw = more => joinRecords([item(more), item({ id: 'b', ...more })], [place]);
  const [plain, marked] = [
    draw({ pinned: false, picture: '' }),
    draw({ pinned: true, picture: 'v1' })
  ];
  assert.equal(marked.links[0].pinned, true);
  assert.equal(marked.links[0].picture, 'v1');
  assert.equal(JSON.stringify(marked.places), JSON.stringify(plain.places));
});

test('a refusal says nothing was saved, and an unknown failure does not claim to know', () => {
  assert.match(failureText('unsafe_address', 'x'), /Nothing was saved/);
  assert.equal(failureText('unconfirmed', 'Try again.'), 'Try again.');
  assert.equal(failureText('unavailable', 'Try again.'), 'Try again.');
});
