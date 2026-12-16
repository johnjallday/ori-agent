import assert from 'node:assert/strict';
import test from 'node:test';
import {
  account,
  statementPeriod,
  collectionPeriod,
  groupRows,
  recurringReport
} from './workspace-app-reports.js';

test('subscription estimates require explicit application and two comparable months', () => {
  const records = ['2030-04', '2030-05'].map((Period, id) => ({
    id: String(id),
    values: { Period, Account: 'Lime', Reviewed: 'true' }
  }));
  const [before, after] = [900, 1200].map((cents, i) => ({
    ref: `c${i}`,
    date: records[i].values.Period + '-12',
    cents
  }));
  const facts = [before, after].map(c => ({
    remaining: 12000,
    coverage: { basis: 'owner' },
    postings: [{ ...c, status: 'Linked', category: 'Music', merchant: 'CloudMusic' }]
  }));
  const state = {
    records,
    facts,
    candidates: { 1: [{ merchant: 'CloudMusic', prior_id: '0', before, after }] }
  };
  const result = () => JSON.stringify(recurringReport(state, { month: '2030-05', savings: true }));
  assert.match(result(), /Not confirmed subscriptions/);
  facts[1].labels = { c1: [{ field: 'recurring', effect: 'suggest', value: 'Subscription' }] };
  assert.doesNotMatch(result(), /annualized/);
  facts[1].labels.c1[0].effect = 'apply';
  assert.match(
    result(),
    /\$3\.00 monthly increase.*\$36\.00 if the difference continues for 12 months/
  );
  assert.match(result(), /Estimated potential savings: \$144\.00 only if/);
  facts[0].coverage = {};
  assert.doesNotMatch(result(), /annualized|potential savings/);
  assert.match(result(), /Coverage not confirmed/);
  facts[1].postings[0].status = 'Excluded';
  assert.doesNotMatch(result(), /Known linked subscription spending/);
});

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
