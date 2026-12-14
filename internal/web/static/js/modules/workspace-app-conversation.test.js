import test from 'node:test';
import assert from 'node:assert/strict';
import { designIntent } from './workspace-app-conversation.js';

test('workspace intent: initial goals and changes are separate from using a tracker', () => {
  for (const goal of [
    'Track borrowed books with due dates.',
    'Create a workspace to review my credit card statements monthly.',
    'Track plants with watering dates',
    'Make a loan tracker'
  ])
    assert.equal(designIntent(goal), 'build', goal);
  for (const change of [
    'Put cards that still need review first',
    'Add a return form and calculate days remaining',
    'Add field author'
  ])
    assert.equal(designIntent(change), 'change', change);
  for (const turn of [
    'Save a note about my credit cards to review later',
    '/note Track borrowed books with due dates',
    'Create a ticket to review credit card statements',
    'What credit card statements should I review?',
    'Mark this book returned',
    'What is due tomorrow?',
    'Build a workspace for research about ok go'
  ])
    assert.equal(designIntent(turn), '', turn);
});
