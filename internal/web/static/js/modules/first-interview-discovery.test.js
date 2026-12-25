import { test } from 'node:test';
import assert from 'node:assert/strict';
import { discoveryQuestions } from './first-interview-discovery.js';
import { scanWorkspaceHints } from './everyday-folders.js';
import {
  confirmedPriority,
  createInterviewWizardState,
  loadInterviewDraft,
  reviewedInterviewRows,
  saveInterviewDraft
} from './personal-assistant-interview-wizard.js';

test('interview scan is local and exposes only host-defined interests with evidence', async t => {
  const controller = new AbortController();
  const hints = [
    { interest: 'audio', evidence: 'I found 2 REAPER projects.' },
    { interest: 'audio', evidence: 'Duplicates' },
    { interest: 'unknown', evidence: 'Unsupported' }
  ];
  const lines = [
    { started: true },
    { progress: { done: 1, total: 3 } },
    {
      scan: { hints, token: 'private', end: 'limit' },
      folders: [{ name: 'Private', suggested: true, why: 'Ignored', interest: 'code' }]
    }
  ];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, '/api/personal-assistant/everyday-folders');
    assert.equal(options.method, 'POST');
    assert.equal(options.signal, controller.signal);
    assert.deepEqual(JSON.parse(options.body), { hq: 'home', action: 'scan' });
    return new Response(lines.map(line => JSON.stringify(line)).join('\n'));
  });
  const seen = [];
  const result = await scanWorkspaceHints('home', controller.signal, progress =>
    seen.push(progress)
  );
  assert.deepEqual(seen, [lines[1].progress]);
  assert.deepEqual(result, {
    end: 'limit',
    ideas: [{ id: 'audio', name: 'Music Production', evidence: hints[0].evidence }]
  });
});

test('an interrupted survey is distinct from a successful scan without evidence', async t => {
  const response = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('{"started":true}\n{"failed":true}')
  );
  await assert.rejects(scanWorkspaceHints('home'), /No scan result/);
  response.mock.mockImplementation(async () => new Response('{"scan":{}}'));
  assert.deepEqual((await scanWorkspaceHints('home')).ideas, []);
});

test('ask only about current signals and respect hidden and later choices', () => {
  const ideas = ['audio', 'code', 'notes', 'corpus', 'manuscript', 'other'].map(id => ({
    id,
    evidence: 'An app is installed.'
  }));
  const saved = [
    { id: 'code', disposition: 'hidden' },
    { id: 'notes', disposition: 'later' },
    { id: 'travel', remembered: true }
  ];
  const questions = discoveryQuestions(ideas, saved);
  assert.deepEqual(
    questions.map(q => q.idea.id),
    ['audio', 'corpus', 'manuscript']
  );
  assert.deepEqual(discoveryQuestions([], saved), []);
  assert.equal(questions[0].idea.evidence, 'An app is installed.');
  assert.equal(questions[0].question, 'Are you making music these days?');
  assert.equal(questions[0].answer, 'I’m making music.');
});

test('only a confirmed activity becomes an editable priority, scoped to the same HQ', () => {
  let raw;
  const storage = {
    getItem: () => raw,
    setItem: (_, value) => {
      raw = value;
    }
  };
  const questions = [
    { id: 'priority', category: 'projects' },
    { id: 'communication', category: 'how_you_work' },
    { id: 'person_or_routine', category: 'routines' }
  ];
  const draft = confirmedPriority('hq', 'I’m making music.');
  assert.equal(saveInterviewDraft(storage, draft), true);
  assert.equal(loadInterviewDraft(storage, 'other'), null);
  const state = createInterviewWizardState(questions, loadInterviewDraft(storage, 'hq'), {
    suggestion: { text: 'Another project', folder: 'Unrelated' }
  });
  assert.equal(state.currentAnswer().id, 'communication');
  assert.equal(state.answer('priority').text, 'I’m making music.');
  state.setAnswer('priority', { text: 'Producing a podcast.' });
  assert.deepEqual(reviewedInterviewRows(state.toAnswers()), [
    {
      row_id: 'priority',
      text: 'Producing a podcast.',
      category: 'projects',
      destination: 'personal_hq'
    }
  ]);
  state.setAnswer('priority', { text: '' });
  assert.deepEqual(reviewedInterviewRows(state.toAnswers()), []);
});
