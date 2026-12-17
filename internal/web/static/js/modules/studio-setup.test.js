import assert from 'node:assert/strict';
import test from 'node:test';
import { resumeStep, stalePicks, summaryRows } from './studio-setup.js';
import { sessionGoalSuggestion } from './project-library.js';

test('session suggestions never replace a song choice or explicit Manager proposal', () => {
  const detail = { studio_goal: 'Finish EP' };
  assert.equal(sessionGoalSuggestion(detail), 'Finish EP');
  detail.fields = { next_action: 'Re-track bass' };
  assert.equal(sessionGoalSuggestion(detail), 'Re-track bass');
  assert.equal(sessionGoalSuggestion(detail, { goal: 'Track verse' }), 'Track verse');
});

test('review labels an unavailable pick rather than substituting a new one', () => {
  const view = {
    studio_apps: [],
    studio_listing: { source: 'catalog', projects: [{ key: 'new', name: 'Comp' }] }
  };
  const rows = summaryRows(view, {
    daws: {},
    templates: { mode: 'preferred', picks: [{ key: 'old', use: 'Tracking' }] },
    resources: {},
    workflow: { time_signature: '3 4' },
    goal: { text: 'Finish EP' }
  });
  assert.match(rows[1][1], /Unavailable.*Tracking/);
  assert.doesNotMatch(rows[1][1], /Comp/);
  assert.equal(rows[3][1], '3/4');
});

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
