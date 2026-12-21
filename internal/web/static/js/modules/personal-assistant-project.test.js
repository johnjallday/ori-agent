import test from 'node:test';
import assert from 'node:assert/strict';
import { projectReceipt } from './personal-assistant-project.js';

const result = {
  workspace_id: 'id',
  route: '/workspaces/duck-dinner',
  manager: true,
  goal: true,
  note: true
};
const receipt = changes =>
  projectReceipt({ manager: 'Duck Dinner Manager', result: { ...result, ...changes } });

test('a review and an unproved operation earn no ticks or open link', () => {
  assert.equal(projectReceipt({ id: 'card' }), null);
  const view = receipt({ workspace_id: '' });
  assert.ok(view.lines.every(line => !line.ok));
  assert.equal(view.route, '');
  assert.match(view.message, /incomplete/);
});

test('each tick requires its own observation and only a retryable note can be resumed', () => {
  assert.ok(receipt().lines.every(line => line.ok));
  assert.equal(receipt().route, result.route);
  for (const [index, key] of ['manager', 'goal', 'note'].entries()) {
    const partial = receipt({ [key]: false });
    assert.equal(partial.lines[index + 1].ok, false);
    assert.match(partial.lines[index + 1].text, /not verified/);
    assert.equal(partial.lines.filter(line => line.ok).length, 3);
    assert.equal(partial.retry, false);
  }
  assert.ok(receipt({ note: false, retry_note: true }).retry);
  assert.equal(receipt({ retry_note: true }).retry, false);
  assert.equal(receipt({ route: 'https://example.com' }).route, '');
});
