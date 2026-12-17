import assert from 'node:assert/strict';
import test from 'node:test';
import { resumeStep, stalePicks } from './studio-setup.js';

test('an earlier pick is not matched by display name or another catalog entry', () => {
  const saved = { picks: [{ key: 'profile-old' }] };
  assert.equal(stalePicks(saved, { projects: [{ key: 'catalog-new' }] }), true);
  assert.equal(stalePicks(saved, { projects: [{ key: 'profile-old' }] }), false);
  assert.equal(stalePicks(saved, {}), true);
});

test('resume uses the first unanswered question, not the furthest visited screen', () => {
  assert.equal(resumeStep(), 0);
  const draft = { daws: { no_preference: true }, goal: { text: 'Finish the EP' } };
  assert.equal(resumeStep(draft), 1);
  assert.equal(resumeStep({ ...draft, templates: {}, resources: {}, workflow: {} }), 5);
});
