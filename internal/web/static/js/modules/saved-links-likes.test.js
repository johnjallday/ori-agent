import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { makeZip } from '../../../../../tests/helpers/make-zip.mjs';
import {
  LikesError,
  isLikedLink,
  likesFile,
  likesIn,
  readLikes,
  turnBack
} from './instagram-likes.js';
import {
  ROOM,
  aboutLikes,
  likesBody,
  likesProblem,
  roomNote,
  whyNoLikes
} from './saved-links-likes.js';
import { ARCHIVE_LIMITS, ArchiveError } from './zip-entries.js';

const repo = path => new URL(`../../../../../${path}`, import.meta.url);
// The shape of a real export, with every value made up. Its labels are Korean.
const SAMPLE = readFileSync(repo('tests/fixtures/instagram-likes/liked_posts.json'), 'utf8');
const NAME = 'your_instagram_activity/likes/liked_posts.json';
const sample = () => JSON.parse(SAMPLE);
const read = (value, limits) => readLikes(new TextEncoder().encode(JSON.stringify(value)), limits);
const code = wanted => error => error.code === wanted;
const file = (entries, options) => new Blob([makeZip(entries, options)]);

/** The sample's first entry, changed. */
function entry(change = () => {}) {
  const [one] = sample();
  change(one, one.label_values);
  return one;
}
// The entry beside one that can be read, so that the file as a whole can be.
const alone = one => read([sample()[1], one]);
const owner = items => items.at(-2).dict[0].dict;

test('the sample is read by position: accounts, names turned back, days', () => {
  const list = readLikes(new TextEncoder().encode(SAMPLE));
  assert.deepEqual(
    list.accounts.map(({ username, name, likes }) => [username, name, likes.length]),
    [
      ['north.room.music', 'North Room', 3],
      ['sample_bakery_seoul', '예시 베이커리', 2],
      ['madeup.runner', '', 1],
      ['example_private_studio', 'Example Studio', 1],
      ['made_up_no_name', '', 1]
    ]
  );
  assert.equal(list.likes.length, 8);
  assert.deepEqual([list.unread, list.repeated], [0, 0]);
  assert.deepEqual(list.likes[1], {
    url: 'https://www.instagram.com/p/Sample-0002/',
    username: 'sample_bakery_seoul',
    name: '예시 베이커리',
    likedAt: new Date(1797900000 * 1000).toISOString()
  });
  // No caption, hashtag or profile link is in what was read.
  const kept = JSON.stringify(list);
  for (const text of ['Doors', 'liveset', 'example.com', 'example.org', '예시태그']) {
    assert.equal(kept.includes(text), false, text);
  }
});

test('no label is looked at, in any language', () => {
  const relabel = value => {
    if (Array.isArray(value)) return value.map(relabel);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        ['label', 'title'].includes(key) ? 'x' : relabel(inner)
      ])
    );
  };
  assert.deepEqual(read(relabel(sample())), read(sample()));
});

test('an entry that cannot be placed is counted, never guessed at', () => {
  const broken = {
    'no link': entry((_, items) => items.shift()),
    'an empty link': entry((_, [link]) => (link.href = link.value = '')),
    'two addresses for one link': entry((_, [link]) => (link.value += 'x')),
    'a second link': entry((_, items) => (items[1].href = items[0].href)),
    'the link later on': entry((_, items) => items.splice(1, 0, items.shift())),
    'another site': entry((_, [link]) => (link.href = link.value = 'https://example.com/p/x/')),
    'a link like a key': entry(
      (_, [link]) => (link.href = link.value = 'https://www.instagram.com/p/sk-Sample99/')
    ),
    'no account': entry((_, items) => (items.at(-2).dict = [])),
    'two accounts': entry((_, items) => items.at(-2).dict.push(items.at(-2).dict[0])),
    'an empty username': entry((_, items) => (owner(items)[2].value = '')),
    'the name last': entry((_, items) => owner(items).push(owner(items).splice(1, 1)[0])),
    'the link last': entry((_, items) => owner(items).push(owner(items).shift())),
    'a fourth cell': entry((_, items) => owner(items).push({ label: 'x', value: 'y' })),
    'a missing cell': entry((_, items) => owner(items).pop()),
    'a number for a name': entry((_, items) => (owner(items)[1].value = 7)),
    'the account first': entry((_, items) => items.splice(-3, 2, items.at(-2), items.at(-3))),
    'a fourth list': entry((_, items) => items.push({ title: 'x', dict: [] })),
    'a list too few': entry((_, items) => items.pop()),
    'no items': entry(one => delete one.label_values),
    'an older form': { title: 'someone', string_list_data: [{ href: 'https://x.example/' }] },
    nothing: null,
    text: 'x'
  };
  for (const [why, one] of Object.entries(broken)) {
    const list = alone(one);
    assert.deepEqual([list.likes.length, list.unread], [1, 1], why);
  }
  assert.equal(alone(entry()).likes.length, 2);
});

test('a name that cannot be shown or kept gives way to the username', () => {
  const garbled = text => Buffer.from(text).toString('latin1');
  for (const name of [
    '',
    ' ',
    'Caf\u00e9', // one byte that is no UTF-8
    '\u00ec\u0098',
    '예시', // not written as its bytes
    garbled('two\nlines'),
    garbled('\u200b\u3164'), // characters that show as nothing
    garbled('é'.repeat(201))
  ]) {
    const { accounts } = alone(entry((_, items) => (owner(items)[1].value = name)));
    const [, account] = accounts;
    assert.deepEqual([account.username, account.name], ['north.room.music', ''], name);
  }
  assert.equal(turnBack(garbled('빵 🥐')), '빵 🥐');
  const markup = alone(entry((_, items) => (owner(items)[1].value = '<b>A</b>')));
  assert.equal(markup.accounts[1].name, '<b>A</b>');
});

test('accounts are told apart by username, and one goes by its newest name', () => {
  const like = (n, username, name) =>
    entry((_, items) => {
      items[0].href = items[0].value = `https://www.instagram.com/p/Made-up-${n}/`;
      owner(items)[1].value = name;
      owner(items)[2].value = username;
    });
  const list = read([
    like(1, 'one', 'Same'),
    like(2, 'two', 'Same'),
    like(3, 'three', ''),
    like(4, 'three', 'Newer'),
    like(5, 'three', 'Older'),
    like(4, 'one', 'Same') // a post that was there before
  ]);
  assert.deepEqual(
    list.accounts.map(({ username, name, likes }) => [username, name, likes.length]),
    [
      ['three', 'Newer', 3],
      ['one', 'Same', 1],
      ['two', 'Same', 1]
    ]
  );
  assert.deepEqual([list.likes.length, list.unread, list.repeated], [5, 0, 1]);
});

test('a day that has not come, or is none, is left out and the like is not', () => {
  const later = Math.ceil(Date.now() / 1000) + 86400;
  for (const timestamp of [later, later * 1000, 0, -5, 1.5, '1767000000', null, undefined]) {
    const { likes } = alone(entry(one => (one.timestamp = timestamp)));
    assert.equal(likes[1].likedAt, '', String(timestamp));
  }
  const { likes } = alone(entry(one => (one.timestamp = 1767000000)));
  assert.equal(likes[1].likedAt, '2025-12-29T09:20:00.000Z');
});

test('a file that is not this list is refused whole', () => {
  const bytes = text => new TextEncoder().encode(text);
  assert.throws(() => readLikes(bytes('<html>')), code('not_json'));
  assert.throws(() => readLikes(bytes('')), code('not_json'));
  assert.throws(() => readLikes(Buffer.from('["\xe9"]', 'latin1')), code('not_json'));
  assert.throws(() => read({ likes_media_likes: [] }), code('shape'));
  assert.throws(() => read([{ title: 'someone', string_list_data: [] }]), code('shape'));
  assert.throws(() => read([]), code('empty'));
  const limits = { file: 1e6, entries: 7 };
  assert.throws(() => read(sample(), limits), code('too_many'));
  assert.equal(read(sample(), { ...limits, entries: 8 }).likes.length, 8);
  assert.throws(() => read(sample(), { file: 100, entries: 8 }), code('too_big'));
});

test('only the one likes file is found, at the root or in one folder', () => {
  for (const [name, kind] of [
    [NAME, 'json'],
    [`instagram-made-up/${NAME}`, 'json'],
    [NAME.replace('.json', '.html'), 'html'],
    [`a/b/${NAME}`, ''],
    [`__MACOSX/${NAME}`, ''],
    [NAME.replace('liked_posts', 'liked_comments'), ''],
    [NAME.replace('liked_posts', '._liked_posts'), ''],
    ['your_instagram_activity/story_interactions/story_likes.json', '']
  ]) {
    assert.equal(likesFile(name), kind, name);
  }
});

test('an archive gives its likes, and reads no other file in it', async () => {
  const others = [
    { name: 'personal_information/other.json', text: 'x', crc: 1 }, // reading it would fail
    { name: NAME.replace('liked_posts', 'liked_comments'), text: 'x', crc: 1 }
  ];
  for (const name of [NAME, `made-up/${NAME}`]) {
    const list = await likesIn(file([...others, { name, text: SAMPLE }]));
    assert.equal(list.likes.length, 8);
  }
  const likes = { name: NAME, text: SAMPLE };
  for (const [why, chosen] of [
    ['no_likes', file(others)],
    ['html', file([...others, { name: NAME.replace('json', 'html'), text: '<html>' }])],
    ['two', file([likes, { name: `made-up/${NAME}`, text: SAMPLE }])],
    ['too_big', file([{ ...likes, size: ARCHIVE_LIMITS.entry + 1 }])],
    ['not_zip', new Blob([SAMPLE])],
    ['not_zip', new Blob([])],
    ['unsafe', file([likes, { name: '../up.txt', text: '' }])],
    ['encrypted', file([likes, { name: 'a.txt', text: '', flags: 1 }])],
    ['parts', file([likes], { disk: 1 })],
    ['unreadable', file([{ ...likes, crc: 1 }])]
  ]) {
    await assert.rejects(likesIn(chosen), code(why), why);
  }
  const moved = {
    slice: () => ({ arrayBuffer: () => Promise.reject(new Error('NotReadableError')) })
  };
  await assert.rejects(likesIn(moved), error => error instanceof ArchiveError);
});

test('each refusal has its own words, and says nothing was saved', () => {
  const texts = [
    ...['too_big', 'parts', 'unsafe', 'encrypted', 'unreadable', 'changed'].map(
      why => new ArchiveError(why)
    ),
    ...['not_zip', 'no_likes', 'html', 'two', 'too_big', 'too_many', 'not_json', 'shape'].map(
      why => new LikesError(why)
    ),
    new LikesError('empty'),
    new Error('anything else')
  ].map(whyNoLikes);
  assert.match(whyNoLikes(new LikesError('html')), /in the format JSON/);
  assert.match(whyNoLikes(new LikesError('too_big')), /shorter date range/);
  assert.equal(new Set(texts).size, texts.length);
  texts.forEach(text => assert.match(text, / Nothing was saved\.$/));
  assert.doesNotMatch(texts.join(), /undefined/);
});

test('the page and the server agree on which links are kept', () => {
  const cases = JSON.parse(readFileSync(repo('internal/savedlinks/testdata/like-links.json')));
  for (const [address, kept] of cases) assert.equal(isLikedLink(address), kept, address);
  const store = readFileSync(repo('internal/savedlinks/store.go'), 'utf8');
  assert.equal(Number(/MaxLinks = (\d+)/.exec(store)[1]), ROOM);
});

test('the lines above the list say what is in Saved and what was not read', () => {
  const list = { likes: Array(200), accounts: Array(6), unread: 1, repeated: 0 };
  assert.deepEqual(aboutLikes(list, 1), [
    'This file holds 200 likes, from 6 accounts.',
    '1 is in Saved already, and stays as it is.',
    '1 entry couldn’t be read, and won’t be kept.'
  ]);
  assert.match(aboutLikes(list, 200)[1], /^Every one is in Saved already/);
  assert.match(aboutLikes(list, null)[1], /couldn’t check/);
  assert.equal(aboutLikes({ ...list, unread: 0 }, 0).length, 1);
  assert.match(aboutLikes({ ...list, repeated: 2 }, 0).at(-1), /^2 entries repeat a post/);
});

test('Keep sends the ticked accounts’ likes, in the file’s order, and nothing else', () => {
  const list = read(sample());
  const { likes } = likesBody(list, new Set(['north.room.music', 'madeup.runner']));
  assert.deepEqual(
    likes.map(({ url, title }) => [url.slice(-5, -1), title]),
    [
      ['0001', 'North Room'],
      ['0003', 'madeup.runner'],
      ['0004', 'North Room'],
      ['0007', 'North Room']
    ]
  );
  likes.forEach(like =>
    assert.deepEqual(
      Object.keys(like).filter(key => !['url', 'title', 'liked_at'].includes(key)),
      []
    )
  );
  assert.deepEqual(likesBody(list, new Set()), { likes: [] });
});

test('what would not fit is said before the press, and a full Saved asks for no unticking', () => {
  assert.equal(roomNote(3, 3), '');
  assert.equal(roomNote(3, Infinity), '');
  assert.match(roomNote(3, 2), /room for 2 more saves\. Untick some/);
  assert.match(roomNote(1, 0), /^Saved is full\. Remove/);
});

test('an address at Instagram that is no post is not a like', () => {
  for (const path of [
    'u/',
    'accounts/logout/',
    'made.up/reel/Sample-1/',
    'p/',
    'p/a/b/',
    'p/../x/'
  ]) {
    assert.equal(isLikedLink(`https://www.instagram.com/${path}`), false, path);
  }
});

test('a Keep that kept nothing says so, and what would fit', () => {
  assert.match(
    likesProblem({ code: 'limit', room: 2 }),
    /room for 2 more saves\. Nothing was kept/
  );
  assert.match(likesProblem({ code: 'limit', room: 0 }), /^Saved is full/);
  assert.match(likesProblem({ code: 'unsafe_address' }), /nothing was kept/);
  assert.match(likesProblem({ code: 'unconfirmed' }), /nothing is kept twice/);
  for (const why of ['limit', 'unconfirmed']) {
    assert.doesNotMatch(likesProblem({ code: why, room: 2 }, true), /ticks are|Untick/);
  }
});
