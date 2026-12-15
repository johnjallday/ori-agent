import assert from 'node:assert/strict';
import test from 'node:test';
import { statementPeriod, collectionPeriod, groupRows } from './workspace-app-reports.js';

test('coverage and comparable periods use posted evidence for the same accounts only', () => {
  const records = ['Green', 'Blue', 'Gold', 'Gray', 'Green'].map((Account, i) => ({
    id: String(i),
    source: 'sample',
    values: {
      Account,
      Period: i === 4 ? '2030-04' : '2030-05',
      Reviewed: i === 0 || i === 4 ? 'true' : 'false'
    }
  }));
  const facts = [10000, 12000, 0, null, 0].map(remaining => ({ remaining, postings: [] }));
  facts[0].postings = [
    { status: 'Linked', category: 'Music', cents: 1200 },
    { status: 'Linked', cents: 540 },
    { status: 'Excluded', cents: 540 }
  ];
  facts[4].postings = [{ status: 'Linked', category: 'Music', cents: 900 }];
  const state = { records, facts };
  const may = statementPeriod(state, '2030-05');
  assert.equal(may.known, 3);
  assert.equal(may.expected, 4);
  assert.equal(may.owed, 22000n);
  assert.equal(may.comparable, false);
  assert.equal(groupRows(may.included).total, 1740n);
  assert.equal(groupRows(may.included).groups.get('Uncategorized').value, 540n);
  const green = JSON.stringify(['sample', 'Green']);
  assert.equal(statementPeriod(state, '2030-04').comparable, false);
  assert.equal(statementPeriod(state, '2030-04', green).comparable, true);
  assert.equal(statementPeriod(state, '2030-05', green).comparable, false);
  facts[0].postings[1].category = 'Food';
  assert.equal(statementPeriod(state, '2030-05', green).comparable, true);
  records[0].values.Reviewed = 'false';
  assert.equal(statementPeriod(state, '2030-05', green).comparable, false);
});

test('filtered grouped totals preserve four places and reject missing evidence', () => {
  const rows = ['9999999999.9999', '-0.0001', '', '1'].map((Amount, i) => ({
    id: String(i),
    source: 'Manual',
    parent: i === 3 ? 'missing' : 'one',
    values: { Amount, Name: 'Studio', Date: '2030-04-01' }
  }));
  const opts = {
    month: '2030-04',
    date: 'Date',
    group: '@parent',
    parents: new Map([['one', 'Track']]),
    measure: 'Amount',
    search: 'studio'
  };
  const { items, gaps } = collectionPeriod(rows, opts);
  assert.equal(gaps.length, 2);
  assert.equal(groupRows(items).groups.get('Track').value, 99999999999998n);
  assert.equal(collectionPeriod(rows, { ...opts, month: '2030-05' }).items.length, 0);
});
