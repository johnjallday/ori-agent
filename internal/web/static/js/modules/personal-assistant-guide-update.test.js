import test from 'node:test';
import assert from 'node:assert/strict';

import { declineGuideUpdate, guideWith } from './personal-assistant-guide-update.js';

const guide = (...projects) => ({
  name: 'Documents',
  scope: 'context',
  overview: 'Recording work.',
  first: 2,
  reason: 'Start here.',
  projects: projects.map(([title, description]) => ({ title, description }))
});
const saved = {
  manager: 'Arthur',
  guide_file: 'saved',
  project_guide: guide(['Mixes', 'Use Prints.'], ['Taxes', 'Ask which year.'])
};

test('a suggestion changes one section and keeps the rest of the guide', () => {
  const next = guideWith(saved, 'mixes', 'Use Exports.');
  assert.equal(next.before, 'Use Prints.');
  assert.deepEqual(next.guide, {
    ...guide(['Mixes', 'Use Exports.'], ['Taxes', 'Ask which year.'])
  });
  // The guide on the page is never edited in place.
  assert.equal(saved.project_guide.projects[0].description, 'Use Prints.');
  assert.equal(guideWith(saved, 'Mixes', ' Use Prints. ').unchanged, true);
});

test('a new section goes last, and can start the guide', () => {
  const next = guideWith(saved, 'Photos', 'Ask me.');
  assert.equal(next.before, undefined);
  assert.equal(next.guide.projects.at(-1).title, 'Photos');
  assert.equal(next.guide.first, 2);
  const first = guideWith({ manager: 'Arthur', guide_file: 'new' }, 'Photos', 'Ask me.');
  assert.deepEqual(first.guide.projects, [{ title: 'Photos', description: 'Ask me.' }]);
});

test('an unapproved file and a full guide send the owner to Teach', () => {
  for (const guide_file of ['found', 'changed', 'unavailable']) {
    const { guide: none, blocked } = guideWith({ ...saved, guide_file }, 'Mixes', 'Use Exports.');
    assert.equal(none, undefined);
    assert.match(blocked, /Teach Arthur/);
  }
  const full = guide(...'ABCDEF'.split('').map(title => [title, 'Ask me.']));
  assert.match(
    guideWith({ ...saved, project_guide: full }, 'G', 'Ask me.').blocked,
    /already has 6/
  );
  assert.ok(guideWith({ ...saved, project_guide: full }, 'F', 'Use Exports.').guide);
});

test('guidance that is empty or too long cannot be saved', () => {
  for (const text of ['  ', 'x'.repeat(241)]) {
    const next = guideWith(saved, 'Mixes', text);
    assert.ok(next.error && !next.guide);
  }
});

test('a dismissal names the reply and reports a failure', async () => {
  const sent = [];
  const answer = ok => async (url, init) => {
    sent.push([url, JSON.parse(init.body)]);
    return { ok };
  };
  assert.equal(await declineGuideUpdate('a b', 'm1', answer(true)), true);
  assert.deepEqual(sent, [['/api/sessions/a%20b/guide-update/decline', { message_id: 'm1' }]]);
  assert.equal(await declineGuideUpdate('s', 'm1', answer(false)), false);
  assert.equal(await declineGuideUpdate('s', 'm1', () => Promise.reject(Error())), false);
});
