import test from 'node:test';
import assert from 'node:assert/strict';
import { olderThan, styleLine } from './desktop-style.js';

test('every surface states the wait in its own unit and never invents one', () => {
  for (const wait of ['30 minutes', '1 day'])
    assert.equal(olderThan('screenshots', { wait }), `screenshots older than ${wait}`);
  assert.equal(olderThan('screenshots', { unavailable: true }), 'older screenshots');
  assert.equal(olderThan('screenshots'), 'older screenshots');
});

test('the line names the wait, or says that Memory cannot verify it', () => {
  assert.match(styleLine({ minutes: 30, wait: '30 minutes' }), /screenshot after 30 minutes$/);
  assert.match(styleLine({ unavailable: true }), /Can’t verify your screenshot wait/);
  assert.match(styleLine({ unavailable: true, unreadable: true }), /Can’t read/);
});
