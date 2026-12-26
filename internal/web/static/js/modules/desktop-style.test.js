import test from 'node:test';
import assert from 'node:assert/strict';
import { olderThan, styleChanges, styleLine } from './desktop-style.js';

const start = { minutes: 30, wait: '30 minutes', style: 'now' };

test('every surface states the wait in its own unit and never invents one', () => {
  for (const wait of ['30 minutes', '1 day'])
    assert.equal(olderThan('screenshots', { wait }), `screenshots older than ${wait}`);
  assert.equal(olderThan('screenshots', { unavailable: true }), 'older screenshots');
  assert.equal(olderThan('screenshots'), 'older screenshots');
});

test('the line names the style, then the wait', () => {
  assert.equal(
    styleLine(start),
    'Keeping only what you’re on now · done with a screenshot after 30 minutes'
  );
  assert.match(styleLine({ ...start, style: 'empty' }), /^Keeping it empty · done/);
  assert.match(styleLine({ ...start, style: 'pile' }), /^Keeping your pile · done/);
});

test('one unverifiable choice is named without hiding the other', () => {
  const noWait = styleLine({ style: 'pile', unavailable: true });
  assert.match(noWait, /^Keeping your pile · can’t verify your screenshot wait/);
  const noStyle = styleLine({ minutes: 60, wait: '1 hour', style_unavailable: true });
  assert.match(noStyle, /^Can’t verify how you keep.*after 1 hour$/);
  const broken = { unavailable: true, style_unavailable: true };
  assert.match(styleLine(broken), /only empty folders/);
  assert.match(styleLine({ ...broken, unreadable: true }), /Can’t read/);
  for (const preference of [broken, { ...broken, unreadable: true }])
    assert.doesNotMatch(styleLine(preference), /undefined/);
});

test('a save sends only what was picked and is not saved yet', () => {
  assert.deepEqual(styleChanges(start, { style: 'now', minutes: 30 }), {
    style: 'now',
    minutes: 30
  });
  const saved = { ...start, saved: true, style_saved: true };
  assert.deepEqual(styleChanges(saved, { style: 'now', minutes: 30 }), {});
  assert.deepEqual(styleChanges(saved, { style: 'pile', minutes: 30 }), { style: 'pile' });
  // A damaged style that was not picked again stays out of the save.
  const damaged = { minutes: 30, saved: true, style_unavailable: true };
  assert.deepEqual(styleChanges(damaged, { style: undefined, minutes: 60 }), { minutes: 60 });
});
