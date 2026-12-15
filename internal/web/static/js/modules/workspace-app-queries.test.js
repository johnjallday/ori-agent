import { test } from 'node:test';
import assert from 'node:assert/strict';
import { question, answer } from './workspace-app-queries.js';

const now = new Date(2030, 4, 1, 23);
const ask = (s, text) => answer(s, question(s, text, now), now);
const items = values => values.map((values, i) => ({ id: String(i), values }));
test('open due dates use local calendar weeks, omit completed and report gaps', () => {
  const state = {
    active: { collection: 'Books', fields: [{ name: 'Due date', kind: 'date' }] },
    records: items(
      [
        '2030-04-30',
        '2030-05-01',
        '2030-05-05',
        '2030-05-06',
        '2030-05-12',
        '2030-05-13',
        '',
        '2030-04-28'
      ].map((date, i) => ({ 'Due date': date, Returned: String(i === 7) }))
    )
  };
  const ids = text => ask(state, text).items.map(i => i.id);
  assert.deepEqual(ids('Which books are overdue?'), ['0']);
  assert.deepEqual(ids('show those due next week'), ['3', '4']);
  assert.match(ask(state, 'what’s due today?').note, /1 missing/);
});
test('typed fields drive filtering, grouping, and decimal totals outside finance', () => {
  const state = {
    active: {
      collection: 'Projects',
      fields: [
        { name: 'Status', kind: 'text' },
        { name: 'Hours', kind: 'number' }
      ]
    },
    records: items([
      { Status: 'Mixing', Hours: '0.1' },
      { Status: 'Mixing', Hours: '0.2' },
      { Status: 'Done', Hours: '' }
    ])
  };
  assert.equal(ask(state, 'Filter to mixing').items.length, 2);
  assert.match(ask(state, 'Group by status').note, /Mixing: 2/);
  assert.match(ask(state, 'Total hours').title, /0\.3$/);
  assert.equal(question(state, 'How much do I owe?'), null);
});
test('unavailable balances are not zero, and deposit balances are not amounts owed', () => {
  const state = {
    active: { collection: 'Statements', fields: [], statements: true },
    records: items([{ Account: 'A', Period: '2030-05', Balance: '' }]),
    facts: [{ remaining: null }]
  };
  assert.match(ask(state, 'What do I owe?').title, /Unknown/);
  state.records[0].values.Balance = '20.00';
  state.records[0].deposit = true;
  assert.match(ask(state, 'What do I owe?').title, /Unknown.*Deposit balances · \$20.00/);
  state.records[0].deposit = false;
  state.facts[0].remaining = 0;
  assert.match(ask(state, 'What do I owe?').title, /\$0.00 known/);
});
