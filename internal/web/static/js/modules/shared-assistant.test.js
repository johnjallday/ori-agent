import test from 'node:test';
import assert from 'node:assert/strict';
import { adviceReview } from './shared-assistant.js';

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
