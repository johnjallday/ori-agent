import test from 'node:test';
import assert from 'node:assert/strict';
import { operationRoute, designIntent } from './workspace-app-conversation.js';
import { connectionIntent, externalAction, prompts } from './workspace-app-operations.js';

test('uses active capabilities rather than treating a view request as design', () => {
  assert.equal(designIntent('Show my spending chart'), '');
  const edit = 'Add a spending chart to my dashboard';
  assert.equal(designIntent(edit), 'change');
  assert.equal(operationRoute(edit, true), '');
  assert.equal(operationRoute('How should I budget?', true), '');
  assert.equal(operationRoute('The blue one', true), 'choose');
  assert.equal(operationRoute('I only borrow', false, true), '');
  for (const text of [
    'Teach a browser source',
    'Update my browser source',
    'Show my spending chart',
    'What got more expensive?',
    'Is there anything unusual this month?',
    'What have you learned about my spending preferences?',
    'Show fees and interest for Lime',
    'Any inactive projects?',
    'Cancel my CloudMusic subscription',
    'How much do I owe?',
    'Add a $42 grocery transaction',
    'Actually, make that $24.75',
    'Just Pine Green',
    'I paid twenty toward Pine Green yesterday',
    'I scheduled a payment for Pine Blue',
    'Show the latest available statement',
    'Mark that book returned',
    'Filter to mixing',
    'Pay off my credit card'
  ]) {
    assert.equal(operationRoute(text, false), 'private', text);
    assert.equal(operationRoute(text, true, true), 'private', text);
  }
});
test('connection questions stay private on a locked or open view and cannot authorize payments', () => {
  for (const [text, mode] of [
    ['Update my accounts', 'refresh'],
    ['Which accounts need attention?', 'attention'],
    ['When was this last refreshed?', 'history']
  ]) {
    assert.equal(operationRoute(text, false, true), 'private');
    assert.equal(operationRoute(text, true), 'private');
    assert.equal(connectionIntent(text), mode);
  }
  assert.equal(connectionIntent('Update my accounts and pay this card'), '');
  assert.ok(externalAction('Update my accounts and pay this card'));
});
test('private prompts follow fields and avoid unsupported actions', () => {
  assert.deepEqual(prompts({ collection: 'Seeds', fields: [{ kind: 'date' }] }), [
    'What’s overdue?',
    'Show my Seeds'
  ]);
  assert.ok(
    !prompts({ fields: [], statements: true, deposits_only: true }).some(v => v.includes('owe'))
  );
  assert.equal(externalAction('How much did I pay in interest?'), false);
  for (const text of [
    'Pay off my credit card',
    'Cancel my subscription',
    'Set up autopay',
    'Transfer funds',
    'Schedule a card payment',
    'Dispute this'
  ])
    assert.ok(externalAction(text));
});
