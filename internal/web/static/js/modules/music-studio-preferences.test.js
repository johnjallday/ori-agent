import test from 'node:test';
import assert from 'node:assert/strict';
import {
  guidedPage,
  skipQuestion,
  saveStudioAnswers,
  studioDefaults,
  studioPage
} from './music-studio-preferences.js';
import { matchesGuide, startStudioJourney, studioStep } from './music-studio-journey.js';

test('a suggestion is not confirmation and old defaults survive skipped studio questions', () => {
  const profile = {
    main_app: { id: 'reaper', reason: 'library_majority' },
    apps: [
      { id: 'reaper', detected: true },
      { id: 'logic-pro', confirmed_at: 'today' }
    ],
    defaults: { tempo_bpm: 92, time_signature: '3/4', recorded_at: 'today' }
  };
  const saved = studioDefaults({ profile });
  assert.deepEqual(saved.daws, { apps: ['logic-pro'], no_preference: true });
  assert.deepEqual(saved.workflow, { tempo_bpm: 92, time_signature: '3/4' });
  assert.deepEqual(saved.templates, { mode: 'none' });
  profile.main_app.confirmed_at = 'today';
  assert.deepEqual(studioDefaults({ profile }).daws, {
    apps: ['logic-pro', 'reaper'],
    primary: 'reaper'
  });
});

test('resume keeps existing template picks and never advances an incomplete or withdrawn start', () => {
  const draft = {
    daws: { apps: ['reaper'], primary: 'reaper' },
    templates: { mode: 'preferred', picks: [{ key: 'known', use: 'Vocals' }] },
    resources: { items: ['loops'] },
    goal: { text: 'Record a take' }
  };
  const view = { profile: { studio_draft: draft } };
  assert.equal(studioPage('review', view), 'studio');
  draft.workflow = { no_preference: true };
  assert.equal(studioPage('review', view), 'studio');
  delete draft.workflow;
  view.studio_template_start = true;
  assert.equal(studioPage('review', view), 'review');
  assert.deepEqual(studioDefaults(view).templates, draft.templates);
  assert.equal(studioDefaults(view).workflow, undefined);
  delete draft.goal;
  assert.equal(studioPage('review', view), 'goal');
  draft.daws.pending_others = true;
  assert.equal(studioPage('goal', view), 'studio');
});

test('interrupted saves resume at the missing answer, without repeating or confirming writes', async () => {
  const calls = [];
  const panel = {
    view: { revision: 0 },
    async post(path, { if_revision, ...answer }) {
      assert.equal(path, '/studio');
      assert.equal(if_revision, this.view.revision);
      calls.push(Object.keys(answer)[0]);
      if (calls.length === 3) throw Error('interrupted');
      return {
        studio_listing: {},
        revision: if_revision + 1,
        profile: { studio_draft: { ...this.view.profile?.studio_draft, ...answer } }
      };
    }
  };
  const answers = studioDefaults({});
  await assert.rejects(
    saveStudioAnswers(panel, answers, () => true),
    /interrupted/
  );
  await saveStudioAnswers(panel, answers, () => true);
  await saveStudioAnswers(panel, { confirm: true }, () => false);
  assert.deepEqual(calls, ['daws', 'templates', 'resources', 'resources', 'workflow']);
});

test('a newer revision read back from a concurrent save stops subsequent fields', async () => {
  let calls = 0;
  const panel = {
    view: { revision: 2 },
    async post() {
      calls++;
      return { revision: 4, studio_listing: {} };
    }
  };
  await assert.rejects(
    saveStudioAnswers(panel, studioDefaults({}), () => true),
    { code: 'home_profile_changed' }
  );
  assert.equal(calls, 1);
  assert.equal(panel.view.revision, 2);
});

test('resume hints are scoped, allowlisted and never authorize a save', () => {
  const store = {
    getItem: key => (key === 'ori.music.setup.one' ? 'songs' : 'confirm')
  };
  assert.equal(studioStep('one', store), 'studio');
  assert.equal(studioStep('two', store), '');
});

test('two presses while setup is loading start just one review', async () => {
  const trigger = { ownerDocument: { querySelector: () => null } };
  let reads = 0,
    leaves = 0;
  const open = () =>
    startStudioJourney({
      view: { workspace_id: 'base' },
      trigger,
      current: () => true,
      read: async () => {
        reads++;
        return null;
      },
      done: () => {
        leaves++;
      }
    });
  await Promise.all([open(), open()]);
  assert.equal(reads, 1);
  assert.equal(leaves, 1);
  await open();
  assert.equal(reads, 2);
});

test('a missing or replaced manager stops a guided journey instead of switching to solo', async () => {
  for (const lead of [null, { name: 'Mel' }, { name: 'Sam' }]) {
    let message;
    await startStudioJourney({
      view: { workspace_id: 'base', lead: { name: 'Sam' }, guide_revision: 1 },
      trigger: { ownerDocument: { querySelector: () => null } },
      current: () => true,
      read: async () => ({
        workspace_id: 'base',
        studio_setup: 'start',
        lead,
        guide_revision: lead?.name === 'Sam' ? 2 : 1
      }),
      done: text => {
        message = text;
      }
    });
    assert.match(message, /manager changed/);
  }
});

test('only explicit guided confirmation names a manager', async () => {
  const writes = [];
  const panel = {
    view: { revision: 0 },
    async post(_, body) {
      writes.push(body);
      return { revision: body.if_revision + 1, studio_listing: {} };
    }
  };
  await saveStudioAnswers(
    panel,
    { goal: { no_preference: true }, confirm: true },
    () => true,
    'Sam',
    4
  );
  assert.deepEqual(
    writes.map(w => w.guide_revision),
    [undefined, 4]
  );
  await saveStudioAnswers(panel, { confirm: true }, () => true);
  assert.deepEqual(
    writes.map(w => w.guided_by),
    [undefined, 'Sam', undefined]
  );
});

test('setup chat never falls back to the personal assistant, a different Base or another agent', () => {
  const here = { kind: 'workspace_entry', workspaceId: 'base', name: 'Pia', available: true };
  const chat = entry => matchesGuide([{ ...here, ...entry }], 'base', 'Pia');
  assert.ok(chat({}));
  for (const changed of [
    { kind: 'personal' },
    { workspaceId: 'other' },
    { name: 'Pat' },
    { available: false },
    { disabled: true }
  ])
    assert.equal(chat(changed), false);
});

test('guided resume cannot jump ahead or re-ask completed questions after an edit', () => {
  const draft = {};
  const view = { profile: { studio_draft: draft } };
  const next = () => guidedPage('studio', view);
  for (const step of ['main_daw', 'other_daws', 'templates', 'resources', 'workflow', 'goal']) {
    assert.equal(next(), step);
    assert.equal(guidedPage('review', view), step);
    Object.assign(draft, skipQuestion(step, view));
  }
  assert.equal(next(), 'review');
  assert.equal(guidedPage('templates', view), 'templates');
  draft.templates = { mode: 'preferred', picks: [{ key: 'gone' }] };
  assert.equal(next(), 'templates');
  view.studio_template_start = true;
  delete draft.workflow;
  assert.equal(next(), 'review');
});

test('skipping retains confirmed and existing values including the main DAW across a pause', () => {
  const view = {
    profile: { main_app: { id: 'logic-pro', confirmed_at: 'today' }, defaults: { tempo_bpm: 91 } }
  };
  const first = skipQuestion('main_daw', view);
  assert.deepEqual(first.daws, { apps: ['logic-pro'], primary: 'logic-pro', pending_others: true });
  view.profile.studio_draft = first;
  assert.deepEqual(skipQuestion('other_daws', view), {
    daws: { apps: ['logic-pro'], primary: 'logic-pro' }
  });
  assert.deepEqual(skipQuestion('workflow', view), { workflow: { tempo_bpm: 91 } });
});
