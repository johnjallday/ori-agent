import test from 'node:test';
import assert from 'node:assert/strict';
import {
  reviewSummary,
  readReview,
  reviewPanel,
  reviewLine,
  personalHandoff,
  takeHandoff
} from './hq-review.js';

const item = { key: 'one', title: 'Renew', priority: 2, revision: '1', reason: 'Due tomorrow' };

test('a handoff is explicit, bound to the intended HQ, and cannot reopen from history', t => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: key => store.get(key) || null,
    setItem: (k, v) => store.set(k, v),
    removeItem: key => store.delete(key)
  };
  t.after(() => delete globalThis.localStorage);
  const card = { mode: 'cleanup', hq: 'personal', handoff: 'my-hq' };
  assert.equal(personalHandoff({ ...card, handoff: '//other' }), '');
  const path = personalHandoff(card);
  assert.match(path, /^\/workspaces\/my-hq\?mode=map&personal_review=/);
  const search = path.split('?')[1];
  assert.equal(takeHandoff('wrong', search), '');
  assert.equal(takeHandoff(card.hq, search), 'cleanup');
  assert.equal(takeHandoff(card.hq, search), '');
});

test('chat summarizes the same priority and never calls an incomplete review clear', () => {
  assert.equal(
    reviewLine({ rows: [{ ...item, owner: 'HQ' }] }, 'next'),
    'Due tomorrow · Renew · HQ'
  );
  assert.equal(
    reviewLine({ rows: [{ ...item, priority: 5 }], passive: 1 }, 'next'),
    '1 for review'
  );
  assert.equal(reviewLine({ rows: [], partial: true }, 'waiting'), 'Some sources unavailable.');
  assert.match(reviewLine({ rows: [] }, 'waiting'), /No agents/);
});

test('entry nudges once per decision and only repeats for escalation or a reminder', () => {
  const memory = {};
  const review = { rows: [item] };
  assert.equal(reviewSummary(review, memory, true).nudge, '');
  assert.equal(reviewSummary(review, memory).nudge, 'one');
  assert.equal(reviewSummary({ rows: [{ ...item, revision: '2' }] }, memory).nudge, '');
  assert.equal(reviewSummary({ rows: [{ ...item, priority: 1 }] }, memory).nudge, 'one');
  assert.equal(reviewSummary(review, memory).nudge, '');
  reviewSummary({ rows: [], sleeping: ['one'] }, memory);
  assert.equal(reviewSummary(review, memory).nudge, 'one');
});

test('only explicit HQ cleanup counts eligible older captures using the saved age', async t => {
  const calls = [];
  let preference = { minutes: 1440, wait: '1 day' };
  const desktop = { kind: 'desktop', id: 'desk', workspace: 'studio' };
  const rows = [
    { group: 'Screenshots', kept: true },
    { group: '', capture: true },
    { group: '', capture: true, work_id: 'active' },
    { group: 'Loose documents' }
  ];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    const data = url.startsWith('/api/personal-hq/review?')
      ? { hq: 'personal', rows: [{ ...desktop }] }
      : {
          preference,
          screenshot_revision: 'revision',
          writable: true,
          rows
        };
    return { ok: true, json: async () => data };
  });
  await readReview('personal');
  assert.equal(calls.length, 1);
  assert.deepEqual((await readReview('personal', 'cleanup')).rows, []);
  rows.push({ group: 'Screenshots', capture: true });
  const review = await readReview('personal', 'cleanup');
  assert.equal(calls.at(-1), '/api/workspaces/studio/directories/desk/desktop');
  assert.equal(review.rows[0].title, '1 screenshot older than 1 day');
  assert.equal(review.rows[0].screenshots, 'revision');
  // An unverified wait is a gap, never "no suggestions".
  assert.ok(!review.partial);
  preference = { unavailable: true };
  rows.pop();
  assert.equal((await readReview('personal', 'cleanup')).partial, true);
});

test('only an unchanged optional screenshot group can stay dismissed', () => {
  const memory = { one: { dismissed: 'old' } };
  const desktop = { ...item, kind: 'desktop', screenshots: 'old', priority: 5 };
  assert.equal(reviewSummary({ rows: [desktop] }, memory).rows.length, 0);
  assert.equal(
    reviewSummary({ rows: [{ ...desktop, screenshots: 'changed' }] }, memory).rows.length,
    1
  );
  assert.equal(reviewSummary({ rows: [item] }, memory).rows.length, 1);
});

test('routine is a count; an empty incomplete view cannot claim all clear', () => {
  const passive = reviewPanel(
    reviewSummary({ rows: [{ ...item, priority: 5 }] }, {}),
    false,
    String
  );
  assert.match(passive, /1 for review/);
  assert.match(passive, /Review next/);
  assert.match(passive, /Show all/);
  assert.doesNotMatch(passive, /Renew/);
  const unavailable = reviewPanel({ rows: [], partial: true }, false, String);
  assert.match(unavailable, /Some sources unavailable/);
  assert.doesNotMatch(unavailable, /Clear|Nothing needs|Review next/);
});
