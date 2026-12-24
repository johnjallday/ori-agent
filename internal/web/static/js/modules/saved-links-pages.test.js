import assert from 'node:assert/strict';
import { test } from 'node:test';
import { countMarks, markName } from './saved-links-marks.js';
import { aboutList, dayText, keepProblem, whyNoList } from './saved-links-pages.js';
import { joinRecords } from './saved-links.js';

const read = (over = {}) => ({ ok: true, host: 'me.example.org', ...over });
const feed = (over = {}) => ({ host: 'me.example.org', entries: [{}], ...over });

test('each way to get no list has its own line, and says nothing was saved', () => {
  assert.equal(whyNoList(read({ feed: feed() })), '');
  const lines = [
    ...['no_feed', 'sign_in', 'refused', 'timeout', 'unreachable', 'blocked', 'too_far'].map(
      problem => read({ problem })
    ),
    ...[
      'blocked',
      'too_large',
      'timeout',
      'refused',
      'unreachable',
      'too_far',
      'unreadable',
      'empty'
    ].map(problem => read({ feed: feed({ problem, entries: [] }) })),
    read({ feed: feed({ entries: [], unusable: 3 }) }),
    { ok: false, code: 'unsafe_address' },
    { ok: false, code: 'unreadable_address' },
    { ok: false, code: 'page_not_found' },
    { ok: false, code: 'unconfirmed' }
  ].map(whyNoList);
  assert.equal(new Set(lines).size, lines.length);
  lines.forEach(line => assert.match(line, / Nothing was saved\.$/));
  assert.match(lines[0], /^me\.example\.org answered, but its page names no feed/);
  assert.match(lines[1], /sign in/);
});

test('a list says what it may leave out', () => {
  assert.equal(
    aboutList(read({ feed: feed() }), 1),
    'A feed holds only its newest entries, so older ones may be missing. Nothing is saved until you keep it.'
  );
  const all = aboutList(
    read({ feed: feed({ host: 'feeds.example.net', more: true, unusable: 1 }) }),
    0
  );
  assert.match(all, /^The list came from feeds\.example\.net\. /);
  assert.match(all, /holds more than is listed here/);
  assert.match(all, /1 entry has no link Ori can keep, and isn’t listed/);
  assert.match(all, /in Saved already\.$/);
});

test('a feed’s day is the day it wrote, wherever this browser is', () => {
  assert.equal(dayText('2026-12-21', 'en-US'), 'Dec 21, 2026');
  assert.equal(dayText('', 'en-US'), '');
  assert.equal(dayText('soon', 'en-US'), '');
});

test('a Keep that would not fit says how many would', () => {
  assert.match(keepProblem({ code: 'limit', room: 2 }), /room for 2 more saves\. Nothing was kept/);
  assert.match(keepProblem({ code: 'limit', room: 1 }), /room for 1 more save\. /);
  assert.match(keepProblem({ code: 'limit', room: 0 }), /^Saved is full\. Nothing was saved/);
  assert.match(keepProblem({ code: 'page_limit' }), /Forget a page first/);
  assert.match(keepProblem({ code: 'unconfirmed' }), /nothing is kept twice/);
  // With the list gone there are no ticks to speak of.
  for (const code of ['limit', 'page_limit', 'unconfirmed']) {
    assert.doesNotMatch(keepProblem({ code, room: 2 }, true), /ticks are|Untick/);
  }
});

test('every save has a mark in words, and the filters count them', () => {
  assert.deepEqual(countMarks([{ mark: 'made' }, { mark: 'saved' }, { mark: 'saved' }]), {
    '': 3,
    made: 1,
    saved: 2
  });
  assert.deepEqual(['made', 'saved', 'liked'].map(markName), [
    'You made',
    'You saved',
    'You liked'
  ]);
});

test('a mark is for Saved, and nothing on a place changes with it', () => {
  const link = mark => ({ id: 'a', mark, collections: [] });
  const places = [{ id: 'p', name: 'P', area: '', destination: 'a', posts: [] }];
  const [made, saved] = ['made', 'saved'].map(mark => joinRecords([link(mark)], places));
  assert.equal(made.links[0].mark, 'made');
  assert.equal(JSON.stringify(made.places), JSON.stringify(saved.places));
});
