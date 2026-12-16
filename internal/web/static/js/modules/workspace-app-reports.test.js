import assert from 'node:assert/strict';
import test from 'node:test';
import { account, statementPeriod, collectionPeriod, groupRows } from './workspace-app-reports.js';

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
  const facts = [10000, 12000, 0, null, 0].map(remaining => ({
    remaining,
    coverage: { basis: 'issuer' },
    postings: []
  }));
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
  const green = account(records[0]);
  assert.equal(statementPeriod(state, '2030-04').comparable, false);
  assert.equal(statementPeriod(state, '2030-04', green).comparable, true);
  assert.equal(statementPeriod(state, '2030-05', green).comparable, false);
  facts[0].postings[1].category = 'Food';
  assert.equal(statementPeriod(state, '2030-05', green).comparable, true);
  records[0].values.Reviewed = 'false';
  assert.equal(statementPeriod(state, '2030-05', green).comparable, false);
});

test('one nickname across file formats is one account but not issuer coverage', () => {
  const records = ['PDF', 'CSV'].map((source, i) => ({
    id: i,
    source,
    values: { Account: 'Green', Period: `2030-0${i + 1}`, Reviewed: 'true' }
  }));
  const facts = records.map(() => ({
    remaining: 1200,
    postings: [{ status: 'Linked', category: 'Food', cents: 25 }]
  }));
  const period = statementPeriod({ records, facts }, '2030-02');
  assert.equal(period.expected, 1);
  assert.equal(period.comparable, false);
  assert.match(period.evidence[0].label, /Transactions incomplete/);
  assert.match(period.blockers.join(' '), /2030-02 · Green .*Coverage not confirmed/);
  for (const f of facts) f.coverage = { basis: 'owner' };
  for (const r of records) {
    const confirmed = statementPeriod({ records, facts }, r.values.Period);
    assert.equal(confirmed.comparable, true);
    assert.match(confirmed.included[0].label, /Owner confirmed \(not issuer verified\)/);
  }
  facts[1].postings.push({ status: 'Not a purchase', cents: 4500 });
  assert.equal(groupRows(statementPeriod({ records, facts }, '2030-02').included).total, 25n);
  facts[0].coverage = { basis: '', issues: ['Pending · c1'] };
  assert.match(statementPeriod({ records, facts }, '2030-01').blockers.join(' '), /Pending · c1/);
});

test('configured coverage uses stable IDs and manual amounts remain partial, never payment evidence', () => {
  const accounts = ['Oak', 'Pine', 'Birch', 'Elm'].map(name => ({
    name,
    id: name,
    kind: 'Credit cards'
  }));
  const state = {
    setup: { accounts, scope: [{ name: 'Credit cards', count: 9 }] },
    records: [
      {
        id: 'one',
        parent: 'Oak',
        source: 'Manual',
        values: { Account: 'Oak', Period: '2030-05', Reviewed: 'true' },
        manual: [
          { merchant: 'Cafe', date: '2030-05-03', category: 'Food', cents: 205, corrected: true },
          { cents: 750, merchant: 'Shop' }
        ]
      }
    ],
    facts: { one: { remaining: 90000 } }
  };
  const may = statementPeriod(state, '2030-05');
  assert.equal(may.known, 1);
  assert.equal(may.expected, 4);
  assert.equal(may.owed, 90000n);
  assert.equal(may.evidence.filter(x => x.label.includes('No statement')).length, 3);
  assert.equal(groupRows(may.included).total, 205n);
  assert.match(may.included[0].label, /Oak · 2030-05 · Manual · Corrected/);
  assert.equal(may.gaps.length, 1);
  assert.equal(statementPeriod(state, '2030-05', 'Oak').comparable, false);
  const missing = statementPeriod(state, '2030-05', 'Pine');
  assert.equal(missing.expected, 1);
  assert.equal(missing.known, 0);
  assert.deepEqual(missing.included, []);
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
