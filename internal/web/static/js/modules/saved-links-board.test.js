import assert from 'node:assert/strict';
import { test } from 'node:test';
import { keepView, keptView, kindOf } from './saved-links-board.js';

const kind = (url, over = {}) => kindOf({ url, host: new URL(url).hostname, ...over });

test('a cover says what sort of link this is only where the address is plain about it', () => {
  for (const [want, ...urls] of [
    [
      'video',
      'https://www.youtube.com/watch?v=abc',
      'https://m.youtube.com/shorts/abc',
      'https://youtu.be/abc',
      'https://vimeo.com/123456',
      'https://www.tiktok.com/@someone/video/7',
      'https://www.instagram.com/reel/C8abc/',
      'https://www.instagram.com/someone/reel/C8abc/'
    ],
    [
      'picture',
      'https://www.instagram.com/p/C8abc/',
      'https://www.pinterest.com/pin/12/',
      'https://www.flickr.com/photos/someone/12/'
    ],
    [
      'sound',
      'https://soundcloud.com/a/b',
      'https://someone.bandcamp.com/album/x',
      'https://soundcloud.com/a/sets/b',
      'https://open.spotify.com/track/x',
      'https://open.spotify.com/intl-de/album/x',
      'https://music.apple.com/us/album/x/1',
      'https://podcasts.apple.com/us/podcast/x/id1',
      'https://music.youtube.com/watch?v=abc'
    ],
    [
      'post',
      'https://x.com/a/status/1',
      'https://www.threads.net/@a/post/x',
      'https://bsky.app/profile/a/post/x',
      'https://www.reddit.com/r/a/comments/x/y/'
    ],
    ['place', 'https://maps.app.goo.gl/abc', 'https://www.google.com/maps/place/A/@1,2,3z'],
    [
      'plain',
      'https://essays.example.org/on-quiet-rooms',
      'https://www.youtube.com/@channel',
      'https://www.instagram.com/someone/',
      'https://x.com/someone',
      'https://soundcloud.com/someone',
      'https://soundcloud.com/someone/likes',
      'https://soundcloud.com/someone/sets',
      'https://open.spotify.com/user/abc',
      'https://bandcamp.com/',
      'https://music.apple.com/us/artist/x/1',
      'https://www.google.com/search?q=maps',
      // A site is told by its whole name, not by how it starts or ends.
      'https://notyoutube.com/watch?v=abc',
      'https://youtube.com.example.org/watch?v=abc',
      'https://example.org/?u=https://youtu.be/abc'
    ]
  ]) {
    urls.forEach(url => assert.equal(kind(url), want, url));
  }
});

test('a place’s own link is a place, and a post about a place stays what it is', () => {
  const page = 'https://bakery.example.com/';
  assert.equal(kind(page, { places: [{ destination: true }] }), 'place');
  assert.equal(kind(page, { places: [{ destination: false }] }), 'plain');
  const reel = 'https://www.instagram.com/reel/C8abc/';
  assert.equal(kind(reel, { places: [{ destination: false }] }), 'video');
});

test('an address Ori will not open gets the plain cover, and is not read', () => {
  assert.equal(kindOf({ url: 'not an address', host: '' }), 'plain');
  assert.equal(kindOf({ url: 'https://u:p@youtu.be/abc', host: '' }), 'plain');
  assert.equal(kindOf({ url: 'https://evil.example\\.youtu.be/abc', host: 'youtu.be' }), 'plain');
});

test('only the word of the view is kept, and anything else means List', () => {
  const kept = new Map();
  const storage = () => ({
    getItem: key => kept.get(key) ?? null,
    setItem: (key, value) => kept.set(key, value)
  });
  assert.equal(keptView(storage), 'list');
  keepView('board', storage);
  assert.deepEqual([...kept.values()], ['board']);
  assert.equal(keptView(storage), 'board');
  kept.set([...kept.keys()][0], 'mosaic');
  assert.equal(keptView(storage), 'list');
});

test('a browser that keeps nothing does not break the switch', () => {
  const off = () => {
    throw new Error('off');
  };
  assert.equal(keptView(off), '');
  assert.doesNotThrow(() => keepView('board', off));
});
