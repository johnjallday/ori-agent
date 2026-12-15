import assert from 'node:assert/strict';
import test from 'node:test';
import { dateWindow } from './workspace-app-window.js';

test('window is inclusive of the start, groups known debt and separates missing and earlier entries', () => {
  const { total, byDate, missing, overdue } = dateWindow(
    [
      { date: '2030-06-01', value: 10000 },
      { date: '2030-06-01', value: 12000 },
      { date: '2030-06-01', value: 0 },
      { date: '2030-06-02', value: null },
      { date: '2030-06-08', value: 500 },
      { date: '2030-05-31', value: 200 }
    ],
    '2030-06-01',
    7
  );
  assert.equal(total, 22000n);
  assert.equal(byDate.get('2030-06-01').rows.length, 2);
  assert.equal(missing, 1);
  assert.equal(overdue, 1);
});
