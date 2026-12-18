import test from 'node:test';
import assert from 'node:assert/strict';
import { headline, weekDates, wordingError } from './observe-week.js';

test('review rejects normalized or oversized wording before sending', () => {
  for (const invalid of ['', ' extra', 'two  spaces', 'tab\there', 'end ', '😀'.repeat(126)])
    assert.ok(wordingError(invalid));
  assert.equal(wordingError('😀'.repeat(125)), '');
  assert.equal(wordingError('Keep my wording.'), '');
});

test('Observe week labels cross leap days without moving local dates', () => {
  assert.deepEqual(weekDates('2024-03-02'), [
    '2024-02-25',
    '2024-02-26',
    '2024-02-27',
    '2024-02-28',
    '2024-02-29',
    '2024-03-01',
    '2024-03-02'
  ]);
});
test('reflection names the topic and days, not visits or inferred intent', () => {
  assert.equal(
    headline({ topic: 'css', days: ['2026-01-01', '2026-01-04'] }),
    'You came back to CSS on 2 days.'
  );
});
