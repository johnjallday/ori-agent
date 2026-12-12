import test from 'node:test';
import assert from 'node:assert/strict';
import { fileQuestion, dateRange } from './file-filters.js';

test('a file question proposes editable local calendar dates', () => {
  assert.deepEqual(fileQuestion('Find last week’s Night Drive vocals', new Date(2026, 0, 2, 18)), {
    term: 'Night Drive vocals',
    from: '2025-12-22',
    through: '2025-12-28'
  });
  assert.deepEqual(fileQuestion('Where did Ori move my screenshots?'), {
    term: 'screenshot',
    history: true
  });
  assert.equal(fileQuestion('Find a restaurant'), null);
  assert.equal(fileQuestion('Summarize my file contents'), null);
  assert.deepEqual(fileQuestion('/find mix'), { term: 'mix' });
  const range = dateRange('2026-03-08', '2026-03-08');
  assert.equal(new Date(range.before).getDate(), 9);
  assert.equal(new Date(range.before).getHours(), 0);
  assert.throws(() => dateRange('2026-03-09', '2026-03-08'));
});
