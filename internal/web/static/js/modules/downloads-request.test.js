import test from 'node:test';
import assert from 'node:assert/strict';
import { requestFor, sinceReview, sortRequest } from './downloads-request.js';

test('a typed request is sorted by what it asks to do, not by the words in it', () => {
  const requests = {
    draft: [
      'Read this invoice and email Sarah for payment approval.',
      'Please could you send this to Sarah',
      'email sarah@example.com the total',
      'Ask Sarah to approve the payment',
      'Let Sarah know it is due on Friday',
      'Write a short follow-up email to the studio',
      'Summarize it, then forward it to the team',
      'I’d like you to reply to Northstar',
      'E-mail the landlord'
    ],
    ticket: [
      'Create a ticket to pay this',
      'Read the notes and create a ticket for my follow-up.',
      'Remind me to pay this by Friday',
      'add a to-do for the second chorus',
      'Turn this into a ticket'
    ],
    organize: [
      'Move this to Finance',
      'please organise it',
      'File this under Invoices',
      'put it in the Northstar folder',
      'Save this to Documents',
      'send it to the trash',
      'Archive'
    ],
    summary: [
      'Summarize this',
      'Can you summarise the notes?',
      'give me a quick summary',
      'TL;DR',
      'Read it and sum up the main points',
      'Don’t email anyone, just summarize it'
    ],
    question: [
      'What is the total?',
      'What did the email say about the move?',
      'When is the ticket valid?',
      'Who should I forward this to?',
      'Should I move this?',
      'Tell me the due date',
      'Ask me nothing, list the dates',
      'Is there an email address in here?',
      'Email address of the studio?',
      'put together the key dates',
      'Explain it in plain language',
      '이 파일 요약해 줘',
      '...'
    ]
  };
  for (const [kind, texts] of Object.entries(requests))
    for (const text of texts) assert.equal(sortRequest(text), kind, text);
});

test('a pressed button takes the typed words unless they plainly ask for another', () => {
  assert.equal(requestFor('summary', ''), 'Summarize this file.');
  assert.equal(requestFor('summary', ' Only the dates '), 'Only the dates');
  assert.equal(requestFor('summary', 'Summarize page two'), 'Summarize page two');
  assert.equal(requestFor('summary', 'Email Sarah for approval'), 'Summarize this file.');
  assert.equal(requestFor('draft', 'Email Sarah for approval'), 'Email Sarah for approval');
  assert.equal(requestFor('draft', 'Summarize this'), 'Draft an email about this file.');
});

test('asking again says what is different since the review the person saw', () => {
  const before = { lead: 'Avery', provider: 'claude', model: 'small' };
  assert.equal(
    sinceReview(before, { ...before, lead: 'Casey', model: 'big' }),
    'Casey now helps with Downloads.'
  );
  assert.equal(
    sinceReview(before, { ...before, model: 'big' }, 'This file changed.'),
    'This file changed. Avery now uses claude · big.'
  );
  assert.equal(
    sinceReview(before, { ...before, app_default: true }),
    'Avery now uses claude · small · App default.'
  );
  assert.match(sinceReview(before, { ...before }), /expired/);
});
