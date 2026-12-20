import test from 'node:test';
import assert from 'node:assert/strict';
import { adviceReview, catalogSummary } from './shared-assistant.js';

test('Studio offers a single hire, reuse or questions, never automatic approval', () => {
  const plan = { studio: 'My Studio', name: 'Guide', review: 'current' };
  assert.equal(adviceReview(plan).action, 'Hire Guide for this Base');
  assert.equal(adviceReview({ ...plan, hired: true }).action, 'Use Guide');
  assert.equal(
    adviceReview({ ...plan, hired: true, assigned: true }).action,
    'Ask about the catalog'
  );
});

test('legacy review distinguishes switching to the hire from creating one', () => {
  const plan = { studio: 'Existing', previous: 'Keeper', name: 'Guide', review: 'prior' };
  assert.equal(adviceReview(plan).action, 'Hire Guide and switch');
  assert.equal(adviceReview({ ...plan, hired: true }).action, 'Switch to Guide');
  assert.equal(adviceReview({ ...plan, notice: 'Customized' }), null);
});

test('catalog reports absent, partial and stale coverage even when empty', () => {
  const text = catalogSummary({
    results: [],
    total: 0,
    coverage: [
      { label: 'Scripts', state: 'partial' },
      { label: 'Templates', state: 'not_inspected' }
    ]
  });
  assert.match(text, /No matches/);
  assert.match(text, /Scripts: Partial/);
  assert.match(text, /Templates: Not inspected/);
  assert.match(text, /out of date/);
});

test('the hire review names the agent and model and never promises to change sharing', () => {
  const plan = { name: 'Guide 2', provider: 'claude', model: 'example', review: 'current' };
  assert.equal(adviceReview({}), null);
  assert.equal(adviceReview({ ...plan, notice: 'Read only' }), null);
  assert.equal(adviceReview(plan).action, 'Hire Guide 2');
  assert.equal(adviceReview(plan).model, 'claude · example');
  assert.match(adviceReview(plan).scope, /stays off/);
  assert.match(adviceReview({ ...plan, sharing: true }).scope, /stays on/);
  assert.equal(adviceReview({ ...plan, hired: true }).action, 'Ask about setup');
});
