import { test } from 'node:test';
import assert from 'node:assert/strict';
import { question, answer, refine } from './workspace-app-queries.js';

const now = new Date(2030, 4, 1, 23);
test('remembered classifications are reversible read projections, not collection edits', () => {
  const values = { Name: 'Book' };
  const state = {
    active: { collection: 'Loans', fields: [] },
    records: [{ id: 'one', values }],
    labels: { one: { effect: 'apply', value: 'Interlibrary' } }
  };
  const label = () => answer(state, { kind: 'records' }).items[0].label;
  assert.match(label(), /Classification: Interlibrary/);
  assert.deepEqual(values, { Name: 'Book' });
  state.labels.one.effect = 'suggest';
  assert.doesNotMatch(label(), /Interlibrary/);
});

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
  assert.equal(refine(s, 'Last month', { query }, now).month, '2030-04');
  assert.equal(refine(s, 'Previous month', { query }, now).month, '2029-12');
  assert.equal(refine(s, 'Compare that with last month', { query }).filter, 'two');
});
const ask = (s, text) => answer(s, question(s, text, now), now);
const items = values => values.map((values, i) => ({ id: String(i), values }));
test('private questions respect account, calendar, prior decisions and rule effects', () => {
  const state = {
    active: { statements: true, fields: [] },
    records: items([
      { Account: 'Lime', Period: '2030-05' },
      { Account: 'Red', Period: '2030-05' },
      { Account: 'Lime', Period: '2030-04' }
    ]),
    facts: [{ remaining: 500 }, { remaining: 300 }, { remaining: 0 }],
    findings: ['Interest', 'Fee', 'Fee'].map((kind, i) => ({
      id: `f${i}`,
      kind,
      status: i === 1 ? 'dismissed' : '',
      why: 'Check statement',
      sources: [{ id: String(i), label: 'Posting' }]
    })),
    rules: [
      { field: 'category', match: 'Amazon', account: 'a', effect: 'suggest', value: 'Books' }
    ],
    reminder_accounts: { a: 'Lime' }
  };
  const review = ask(state, 'Is there anything unusual this month?');
  assert.deepEqual(
    review.items.map(i => i.finding),
    ['f0']
  );
  assert.match(ask(state, 'Which fees on Red?').items[0].label, /dismissed/);
  state.facts[0].postings = [
    { ref: 'f', status: 'Linked', cents: 210 },
    { ref: 'other', status: 'Excluded', cents: 420 }
  ];
  state.findings[0].sources[0].ref = 'f';
  assert.match(ask(state, 'How much did I pay in interest?').note, /Interest · \$2.10/);
  assert.equal(ask(state, 'Show fees on Lime last month').items[0].finding, 'f2');
  assert.match(
    ask(state, 'What have you learned about my spending preferences?').items[0].label,
    /Lime.*Amazon.*Suggest Category: Books/
  );
});

test('local calendar, selected month and latest available are independent', () => {
  const dec = new Date(2030, 11, 1, 0, 1);
  const s = {
    active: { statements: true, fields: [], collection: 'Statements' },
    records: items([
      { Account: 'Pine Green', Period: '2030-11', Balance: '120.00' },
      { Account: 'Oak', Period: '2030-10', Balance: '20.00' }
    ]),
    facts: [{ remaining: 12000 }, { remaining: 2000 }]
  };
  const q = question(s, 'Which cards are missing this month?', dec);
  assert.match(answer(s, q).title, /2030-12 .*2 missing/);
  const latest = refine(s, 'Show the latest available statement', { query: q }, dec);
  assert.match(answer(s, latest).title, /Latest available · 2030-11/);
  assert.equal(latest.kind, 'balances');
  const oak = refine(s, 'Just Oak', { query: latest }, dec);
  assert.equal(oak.month, '2030-10');
  assert.equal(
    refine(s, 'Show the latest available statement', { query: oak }, dec).filter,
    oak.filter
  );
  assert.equal(refine(s, 'What about this month?', { query: oak }, dec).month, '2030-12');
  assert.equal(refine(s, 'last month', { query: oak }, dec).month, '2030-11');
  assert.equal(question(s, 'How much do I owe today?', dec).month, '2030-12');
  assert.equal(question(s, 'Show November 2029 statements', dec).month, '2029-11');
  assert.equal(question(s, 'Show 2030-02-29 statements', dec).kind, 'unsupported');
  assert.equal(question(s, 'Show 2032-02-29 statements', dec).month, '2032-02');
  assert.equal(question(s, 'Show statements last month', new Date(2031, 0, 31)).month, '2030-12');
  assert.equal(question(s, 'Show my spending', dec, oak).filter, oak.filter);
});
test('dated collections keep exact dates and report gaps outside their counts', () => {
  const s = {
    active: {
      collection: 'Projects',
      fields: [
        { name: 'Date', kind: 'date' },
        { name: 'Hours', kind: 'number' }
      ]
    },
    records: items([
      { Date: '2030-05-01', Hours: '1' },
      { Date: '2030-05-02', Hours: '2' },
      { Date: '', Hours: '4' }
    ])
  };
  assert.match(ask(s, 'Total hours today').title, /· 1$/);
  assert.match(ask(s, 'Total hours this month').title, /· 3$/);
  assert.match(ask(s, 'Total hours last month').title, /Unknown/);
  assert.match(ask(s, 'Show projects 2030-05-02').note, /1 missing/);
  assert.equal(ask(s, 'Show projects 2030-05-02').items.length, 1);
  assert.match(ask(s, 'What is due this month?').title, /2 matching/);
});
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
