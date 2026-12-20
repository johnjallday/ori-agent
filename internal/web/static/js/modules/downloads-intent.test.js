import test from 'node:test';
import assert from 'node:assert/strict';
import { requestFor, sortRequest } from './downloads-intent.js';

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
      'E-mail the landlord',
      'Draft a reply to this letter',
      'Write Sarah a message about the summary',
      'Send a summary to Sarah',
      'Remind Sarah to pay',
      'write back to them'
    ],
    ticket: [
      'Create a ticket to pay this',
      'Create ticket',
      'Read the notes and create a ticket for my follow-up.',
      'Remind me to pay this by Friday',
      'add a to-do for the second chorus',
      'Turn this into a ticket',
      'Open a ticket about the email',
      'Make this a task'
    ],
    organize: [
      'Move this to Finance',
      'please organise it',
      'File this under Invoices',
      'put it in the Northstar folder',
      'Save this to Documents',
      'send it to the trash',
      'Archive',
      'Move the Northstar invoice to Finance',
      'throw this away',
      'delete this file'
    ],
    summary: [
      'Summarize this',
      'Can you summarise the notes?',
      'give me a quick summary',
      'TL;DR',
      'Read it and sum up the main points',
      'Don’t email anyone, just summarize it',
      'Write a short summary of this email',
      'Make a short summary of this letter',
      'Send me a summary',
      'A short overview'
    ],
    question: [
      'What is the total?',
      'What did the email say about the move?',
      'When is the ticket valid?',
      'Who should I forward this to?',
      'Should I move this?',
      'Tell me the due date',
      'Send me the due date',
      'Ask me nothing, list the dates',
      'Is there an email address in here?',
      'Email address of the studio?',
      'put together the key dates',
      'Read the notes and put the dates in a table',
      'Find the amounts and sort them by date',
      'Sort it by date',
      'Put it in a table',
      'Organize the key points',
      'Make a list of every task in this document',
      'Open the task list',
      'Explain it in plain language',
      '이 파일 요약해 줘',
      '...'
    ]
  };
  for (const [kind, texts] of Object.entries(requests))
    for (const text of texts) assert.equal(sortRequest(text), kind, text);
});

test('a pressed button takes typed words that fit it or add to it', () => {
  assert.equal(requestFor('summary', ''), 'Summarize this file.');
  assert.equal(requestFor('summary', ' Only the dates '), 'Only the dates');
  assert.equal(requestFor('summary', 'Summarize page two'), 'Summarize page two');
  assert.equal(requestFor('summary', 'Email Sarah for approval'), 'Summarize this file.');
  assert.equal(requestFor('draft', 'Email Sarah for approval'), 'Email Sarah for approval');
  assert.equal(requestFor('draft', 'To Sarah, short and polite'), 'To Sarah, short and polite');
  assert.equal(requestFor('draft', 'Summarize this'), 'Draft an email about this file.');
});

test('a question left in the box never becomes a button’s request', () => {
  for (const text of ['When is it due?', 'what is the total', 'Tell me the due date'])
    for (const intent of ['draft', 'summary'])
      assert.match(requestFor(intent, text), /this file\.$/, text);
  const done = { said: 'Only the dates', intent: 'question' };
  assert.equal(requestFor('summary', 'Only the dates', done), 'Summarize this file.');
  assert.equal(requestFor('summary', 'Only the dates and names', done), 'Only the dates and names');
  // The same button again asks for the same thing.
  done.intent = 'summary';
  assert.equal(requestFor('summary', 'Only the dates', done), 'Only the dates');
});
