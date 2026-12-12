import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewSummary, reviewPanel } from './hq-review.js';

const item = { key: 'one', title: 'Renew', priority: 2, revision: '1', reason: 'Due tomorrow' };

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
