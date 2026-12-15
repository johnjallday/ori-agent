import test from 'node:test';
import assert from 'node:assert/strict';
import { accountProgress } from './workspace-app-setup.js';

test('setup measures configured accounts per type, not statements, examples or excess items', () => {
  const card = { name: 'Credit cards', count: 4 };
  const plan = { scope: [card], accounts: [{ kind: card.name }], records: Array(10) };
  const first = accountProgress(plan);
  assert.equal(first.done, 1);
  assert.equal(first.goal, 4);
  assert.equal(first.next.name, card.name);
  plan.accounts = Array(5).fill({ kind: card.name });
  assert.equal(accountProgress(plan).complete, true);
  plan.scope.push({ name: 'Checking accounts', count: 1 });
  assert.equal(accountProgress(plan).done, 4);
  assert.equal(accountProgress(plan).next.name, 'Checking accounts');
});

test('open-ended choices stay optional and unsupported types never become targets', () => {
  const plan = { scope: [{ name: 'Savings accounts' }, { name: 'Loans', count: 4 }] };
  assert.equal(accountProgress(plan).goal, 0);
  assert.equal(accountProgress(plan).next.name, 'Savings accounts');
  assert.equal(accountProgress({ ...plan, skipped: true }).complete, true);
});
