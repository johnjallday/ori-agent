import test from 'node:test';
import assert from 'node:assert/strict';
import { designIntent, designOpportunity, designReply } from './workspace-app-conversation.js';

test('offers design for inferred routines, including a recent subject but not unrelated work', () => {
  const first = designOpportunity('I have four credit cards.');
  assert.equal(first.subject, 'four credit cards');
  const next = 'Help me review them every month.';
  assert.deepEqual(designOpportunity(next, first.subject), {
    intent: 'offer',
    goal: 'I have four credit cards. ' + next
  });
  for (const goal of [
    'I want to manage my personal finances.',
    'I have four credit cards. Help me review them every month, see what I still owe, and spot subscriptions that got more expensive.',
    'Help me review my four credit cards each month.',
    'I need to log my band rehearsals weekly.'
  ])
    assert.equal(designOpportunity(goal).intent, 'offer', goal);
  assert.equal(
    designOpportunity('Create a workspace to review credit card statements monthly.').intent,
    'build'
  );
  for (const goal of [
    next,
    'Review these statements with me today',
    'Save a note about my cards',
    'Make a ticket to review statements monthly',
    'How should I review them every month?',
    'Review these monthly statements',
    'I have four cards. Should I review them every month?',
    'I have four cards. Save a note to review them monthly.'
  ])
    assert.ok(!designOpportunity(goal).intent, goal);
});

test('workspace intent: initial goals and changes are separate from using a tracker', () => {
  for (const goal of [
    'Track borrowed books with due dates.',
    'Create a workspace to review my credit card statements monthly.',
    'Track plants with watering dates',
    'Make a loan tracker',
    'I need a way to keep track of the glaze experiments in my pottery studio.',
    'Help me keep a journal of my rehearsals',
    'Could you help me organize my neighborhood seed swaps?',
    'Track my repair projects'
  ])
    assert.equal(designIntent(goal), 'build', goal);
  for (const change of [
    'Put cards that still need review first',
    'Add a return form and calculate days remaining',
    'Add field author',
    'Add grouped charts',
    'Add spending by category',
    'Create linked loans',
    'Build a 14-day upcoming payments chart component'
  ])
    assert.equal(designIntent(change), 'change', change);
  for (const turn of [
    'Save a note about my credit cards to review later',
    '/note Track borrowed books with due dates',
    'Create a ticket to review credit card statements',
    'What credit card statements should I review?',
    'Mark this book returned',
    'What is due tomorrow?',
    'Can you review my credit card statements?',
    'Review these credit card statements with me today',
    'Log this run with the date',
    'Track this package with the new carrier',
    'Can you track my package?',
    'Tell me how to track daily practice',
    'Should I keep track of my practice sessions?',
    'How do you organize an event?',
    'Build a workspace for research about ok go'
  ])
    assert.equal(designIntent(turn), '', turn);
});

test('an interview allows a different answer but does not consume unrelated turns or new goals', () => {
  for (const turn of [
    'Neither. I just need to remember where I stopped.',
    'Both, plus a link',
    'Mostly the firing temperature',
    'I only borrow',
    'Just build it'
  ])
    assert.equal(designReply(turn, true), true, turn);
  for (const turn of [
    'What else is due?',
    'Remind me tomorrow',
    'Review these notes',
    'Review these statements with me today',
    'Review my cards today',
    'Can you review my credit cards?',
    'Save that as a note.',
    'Actually can we talk about something else?',
    'Please create a ticket',
    'Can you explain the difference?',
    'Build a tracker for something else',
    '/help'
  ])
    assert.equal(designReply(turn, true), false, turn);
  assert.equal(designReply('Move this above the card list.', false), true);
  assert.equal(designReply('Move the file above the note', false), false);
  assert.equal(designReply('Undo', false), true);
  assert.equal(designReply('Hide this', false), true);
  assert.equal(designReply('Mostly the firing temperature', false), false);
  assert.equal(designReply('Actually, include my last revision', false), true);
});
