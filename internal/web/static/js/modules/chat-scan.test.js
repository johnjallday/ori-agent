import test from 'node:test';
import assert from 'node:assert/strict';
import { belongs } from './chat-scan.js';
import { chatTerms } from './scan-question.js';

test('chat scan card cannot follow a matching row into another conversation or recipient', () => {
  const row = { dataset: { messageId: 'm', conversationId: 'a' } };
  const card = { message: 'm', conversation: 'a' };
  assert.ok(belongs(row, card));
  assert.ok(!belongs(row, { ...card, conversation: 'b' }));
  assert.ok(!belongs(row, { ...card, manager: true }));
  const lead = { dataset: { leadMessageId: 'm', leadSessionId: 'a' } };
  assert.ok(belongs(lead, { ...card, manager: true }));
  assert.ok(!belongs(lead, { ...card, manager: true, message: 'stale' }));
});

test('six-month request seeks candidate contracts without a file date or literal relative words', () => {
  assert.deepEqual(chatTerms('Find contracts expiring within six months.'), {
    types: ['contract'],
    identifiers: [],
    keywords: [],
    dates: []
  });
  assert.deepEqual(chatTerms('Scan Downloads for receipts from 2025').dates, ['2025']);
});
