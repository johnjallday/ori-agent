import assert from 'node:assert/strict';
import test from 'node:test';
import { resumeStep } from './studio-setup.js';

test('resume uses the first unanswered question, not the furthest visited screen', () => {
  assert.equal(resumeStep(), 0);
  const draft = { daws: { no_preference: true }, goal: { text: 'Finish the EP' } };
  assert.equal(resumeStep(draft), 1);
  assert.equal(resumeStep({ ...draft, templates: {}, resources: {}, workflow: {} }), 5);
});
