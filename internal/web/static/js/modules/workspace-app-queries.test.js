import { test } from 'node:test';
import assert from 'node:assert/strict';
import { question, answer, refine } from './workspace-app-queries.js';

const now = new Date(2030, 4, 1, 23);
test('selection is scoped to IDs, not repeated display names', () => {
  const s = {
    active: { collection: 'Projects', fields: [], related: [{ name: 'Sessions' }] },
    records: items([{ Name: 'Night' }, { Name: 'Night' }]),
    children: {
      Sessions: [
        { parent: '0', values: { Name: 'First' } },
        { parent: '1', values: { Name: 'Second' } }
      ]
    }
  };
  const c = { ids: ['0', '1'] };
  assert.equal(refine(s, 'that one', c).kind, 'choose');
  c.selected = '1';
  const linked = answer(s, refine(s, 'Show its sessions', c));
  assert.equal(linked.items.length, 1);
  assert.match(linked.items[0].label, /Second/);
  assert.equal(refine(s, 'show me the details', {}).kind, 'choose');
});
test('statement follow-ups preserve the account and require a disambiguated selection', () => {
  const s = {
    active: { statements: true, fields: [] },
    records: [
      { id: 'a', parent: 'one', values: { Account: 'Green' } },
      { id: 'b', parent: 'two', values: { Account: 'Green' } }
    ]
  };
  const context = { query: { kind: 'spending', month: '2030-01' }, ids: ['a', 'b'] };
  assert.equal(refine(s, 'Just Green', context).kind, 'accounts');
  context.selected = 'b';
  const query = refine(s, 'Just this account', context);
  assert.equal(query.filter, 'two');
  assert.equal(refine(s, 'Last month', { query }).month, '2029-12');
  assert.equal(refine(s, 'Compare that with last month', { query }).filter, 'two');
});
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
  assert.equal(ask(state, 'Filter by status Done').items.length, 1);
  assert.equal(ask(state, 'Show projects in mixing').items.length, 2);
  assert.equal(question(state, 'Show my statements'), null);
  assert.match(ask(state, 'Group by status').note, /Mixing: 2/);
  assert.match(ask(state, 'Total hours').title, /0\.3$/);
  assert.equal(question(state, 'How much do I owe?'), null);
});
test('card review separates deposits, missing months and reviewed balances', () => {
  const s = {
    active: { collection: 'Statements', statements: true, fields: [] },
    setup: { accounts: [{ id: 'a', kind: 'Savings accounts', name: 'Savings' }] }
  };
  assert.match(ask(s, "Which cards haven't I reviewed?").title, /Unknown/);
  assert.match(ask(s, 'Which statements are missing?').title, /1 missing/);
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
