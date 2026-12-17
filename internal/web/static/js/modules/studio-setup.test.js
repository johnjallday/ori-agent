import assert from 'node:assert/strict';
import test from 'node:test';
import { resumeStep, stalePicks, studioButton, summaryRows } from './studio-setup.js';
import { sessionGoalSuggestion } from './project-library.js';

test('session suggestions never replace a song choice or explicit Manager proposal', () => {
  const detail = { studio_goal: 'Finish EP' };
  assert.equal(sessionGoalSuggestion(detail), 'Finish EP');
  detail.fields = { next_action: 'Re-track bass' };
  assert.equal(sessionGoalSuggestion(detail), 'Re-track bass');
  assert.equal(sessionGoalSuggestion(detail, { goal: 'Track verse' }), 'Track verse');
});

test('review distinguishes usage without a listing, interest, scratch and an earlier neutral answer', () => {
  const answers = { daws: {}, resources: {}, workflow: {}, goal: {} };
  for (const [mode, label] of [
    ['uses_templates', 'Yes, I use templates'],
    ['wants_to_try_templates', 'Not yet, but I’d like to'],
    ['scratch', 'No, I start from scratch'],
    ['none', 'No preference']
  ]) {
    assert.equal(summaryRows({}, { ...answers, templates: { mode } })[2][1], label);
  }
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
  assert.match(rows[2][1], /Unavailable.*Tracking/);
  assert.doesNotMatch(rows[2][1], /Comp/);
  assert.equal(rows[4][1], '3/4');
});

test('an empty visible DAW set does not hide setup, and a removed DAW invalidates its pick', () => {
  const view = {
    read_only: true,
    studio_read: { app_id: 'primary' },
    studio_listing: { source: 'profile', projects: [{ key: 'same', name: 'Band' }] }
  };
  const host = { replaceChildren() {} };
  studioButton(host, { view });
  assert.equal(host.hidden, false);
  const answers = {
    daws: { apps: ['primary'] },
    templates: { picks: [{ key: 'same', use: 'demos' }] },
    resources: {},
    workflow: {},
    goal: {}
  };
  assert.match(summaryRows(view, answers)[2][1], /Band/);
  answers.daws.apps = ['other'];
  assert.match(summaryRows(view, answers)[2][1], /Unavailable/);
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
  assert.equal(resumeStep({ daws: { primary: 'reaper', pending_others: true } }), 1);
  assert.equal(resumeStep(draft), 2);
  const complete = { ...draft, templates: {}, resources: {}, workflow: {} };
  assert.equal(resumeStep(complete), 6);
  assert.equal(resumeStep({ ...complete, daws: { pending_others: true } }), 1);
});

test('only a current template start skips workflow; defaults remain visible on review', () => {
  const answers = {
    daws: { apps: ['reaper'] },
    templates: { mode: 'preferred', picks: [{ key: 'v', use: 'Tracking' }] }
  };
  assert.equal(resumeStep(answers, true), 3);
  answers.resources = { no_preference: true };
  assert.equal(resumeStep(answers, true), 5);
  answers.goal = { text: 'Finish tracking' };
  assert.equal(resumeStep(answers, true), 6);
  assert.equal(resumeStep(answers, false), 2, 'withdrawn or replaced choice');
  assert.equal(resumeStep({ ...answers, templates: { mode: 'scratch' } }), 4);
  const view = {
    studio_template_start: true,
    studio_listing: { source: 'profile', projects: [{ key: 'v', name: 'Vocals' }] },
    studio_read: { app_id: 'reaper' },
    profile: { defaults: { tempo_bpm: 95 } }
  };
  assert.deepEqual(summaryRows(view, answers)[4], ['Workflow and defaults', '95 BPM']);
  answers.workflow = { approach: 'Live first' };
  assert.equal(summaryRows(view, answers)[4][1], 'Live first');
  assert.equal(resumeStep(answers, false), 6);
});

test('review distinguishes the main DAW and uses the pinned answer label, not a raw mode', () => {
  const view = {
    studio_apps: [
      { value: 'logic-pro', label: 'Logic Pro' },
      { value: 'reaper', label: 'REAPER' }
    ],
    studio_questions: { template_answers: { scratch: 'I always start blank' } }
  };
  const rows = summaryRows(view, {
    daws: { apps: ['logic-pro', 'reaper'], primary: 'reaper' },
    templates: { mode: 'scratch' },
    resources: {},
    workflow: {},
    goal: {}
  });
  assert.deepEqual(rows.slice(0, 3), [
    ['Main DAW', 'REAPER'],
    ['Other DAWs', 'Logic Pro'],
    ['Templates', 'I always start blank']
  ]);
});
