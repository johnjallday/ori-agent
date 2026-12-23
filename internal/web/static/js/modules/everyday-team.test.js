import assert from 'node:assert/strict';
import test from 'node:test';
import { openRoles, roleOf, selectedHires, teamDraft } from './everyday-team.js';

const place = {
  key: 'found-1',
  name: 'Music',
  path: '/not-in-a-hire',
  why: 'Not in a hire either.',
  workspace_id: 'workspace-9',
  hire_review: 'role-9',
  manager_name: 'Music Manager',
  brief: 'Find out what is here.',
  character: 'face-9',
  models: [{ provider: 'configured', model: 'preferred', default: true }],
  agents: [{ name: 'Penny' }, { name: 'Music Manager' }]
};

test('a place opens on a new manager with a brief, and sends no path or folder name', () => {
  const [draft] = teamDraft([place]);
  assert.deepEqual(selectedHires([draft]).hires, {
    'found-1': {
      workspace_id: 'workspace-9',
      review: 'role-9',
      name: 'Music Manager',
      character: 'face-9',
      provider: 'configured',
      model: 'preferred',
      brief: 'Find out what is here.'
    }
  });
  assert.equal(roleOf(place).title, 'Music manager');
  for (const brief of [' ', 'a'.repeat(301)]) {
    draft.choice.brief = brief;
    assert.ok(selectedHires([draft]).errors['found-1']);
  }
});

test('an agent the person has is sent by name alone, and may take several places', () => {
  const drafts = teamDraft([place, { ...place, key: 'found-2', workspace_id: 'other' }]);
  for (const draft of drafts) {
    draft.choice.existing = 'Penny';
    draft.choice.name = 'a/b';
  }
  const { hires, errors } = selectedHires(drafts);
  assert.deepEqual(errors, {});
  assert.deepEqual(hires['found-1'], {
    workspace_id: 'workspace-9',
    review: 'role-9',
    existing: 'Penny'
  });
  assert.equal(hires['found-2'].existing, 'Penny');
  // Kept while the agent is there; a new manager's choices stand in once gone.
  const again = agents => teamDraft([{ ...place, agents }], hires)[0].choice;
  assert.equal(again(place.agents).existing, 'Penny');
  assert.equal(again([]).existing, '');
  assert.equal(again([]).name, 'Music Manager');
});

test('a saved agent of the place’s name is the one it opens on, until a new one is chosen', () => {
  const row = { ...place, manager_name: 'Music Manager 2', existing: 'Music Manager' };
  const drafts = teamDraft([row]);
  assert.equal(drafts[0].choice.existing, 'Music Manager');
  drafts[0].choice.existing = '';
  const { hires } = selectedHires(drafts);
  assert.equal(hires['found-1'].name, 'Music Manager 2');
  assert.equal(teamDraft([row], hires)[0].choice.existing, '');
});

test('what was typed for a role left out of the press is kept, for that role alone', () => {
  const other = { ...place, key: 'found-2', workspace_id: 'other' };
  const drafts = teamDraft([place, other]);
  drafts[1].choice.brief = 'Typed.';
  drafts[1].selected = false;
  const { hires } = selectedHires(drafts);
  const [first, second] = teamDraft([place, other], hires, drafts);
  assert.deepEqual([first.selected, second.selected], [true, false]);
  assert.equal(second.choice.brief, 'Typed.');
  assert.equal(teamDraft([other], undefined, drafts)[0].selected, false);
  // A replaced role opens afresh.
  const replaced = teamDraft([{ ...other, hire_review: 'new' }], undefined, drafts)[0];
  assert.equal(replaced.choice.brief, place.brief);
  assert.equal(replaced.selected, true);
});

const rows = ['documents', 'downloads', 'desktop'].map((key, i) => ({
  key,
  workspace_id: `workspace-${i}`,
  hire_review: `role-${i}`,
  character: `face-${i}`,
  path: '/not-in-a-hire',
  models: [{ provider: 'configured', model: 'preferred', default: true }]
}));

test('only verified vacancies offer a manager and only checked choices leave the card', () => {
  assert.deepEqual(
    openRoles([
      { ...rows[0], problem: 'conflict' },
      { ...rows[1], manager: 'Existing' },
      { ...rows[2], hire_review: '' }
    ]),
    []
  );
  const draft = teamDraft(rows);
  assert.deepEqual(
    draft.map(d => d.choice.name),
    ['Arthur', 'Finn', 'Luna']
  );
  draft[0].choice.name = '  My   Librarian ';
  draft[0].choice.character = 'alternate';
  draft[2].selected = false;
  const { hires, errors } = selectedHires(draft);
  assert.deepEqual(errors, {});
  assert.deepEqual(Object.keys(hires), ['documents', 'downloads']);
  assert.deepEqual(hires.documents, {
    workspace_id: 'workspace-0',
    review: 'role-0',
    name: 'My Librarian',
    character: 'alternate',
    provider: 'configured',
    model: 'preferred'
  });
});

test('the Downloads hire keeps a Codex choice distinct from leaving the model unset', () => {
  const codex = { provider: 'codex', model: 'gpt-5.3-codex', default: true };
  const [draft] = teamDraft([{ ...rows[1], models: [codex] }]);
  const hire = () => selectedHires([draft]).hires.downloads;
  assert.equal(hire().name, 'Finn');
  assert.equal(hire().provider, codex.provider);
  assert.equal(hire().model, codex.model);
  draft.choice.provider = draft.choice.model = '';
  assert.equal(hire().provider, '');
  assert.equal(hire().model, '');
});

test('duplicate or invalid names block hiring, not deferring', () => {
  const draft = teamDraft(rows);
  draft[1].choice.name = '  ARTHUR';
  assert.deepEqual(Object.keys(selectedHires(draft).errors).sort(), ['documents', 'downloads']);
  for (const name of [' ', 'a/b', 'a:b', '..', 'a'.repeat(61)]) {
    draft[1].choice.name = name;
    assert.ok(selectedHires(draft).errors.downloads);
  }
  draft[1].selected = false;
  assert.deepEqual(selectedHires(draft).errors, {});
});

test('partial hire keeps edits on unchanged vacancies only, never retrying a success or replacement', () => {
  const draft = teamDraft(rows);
  draft[1].choice.name = 'Finnegan';
  const after = [{ ...rows[0], manager: 'Archie' }, rows[1], { ...rows[2], hire_review: 'other' }];
  const { hires } = selectedHires(teamDraft(after, selectedHires(draft).hires));
  assert.deepEqual(Object.keys(hires), ['downloads']);
  assert.equal(hires.downloads.name, 'Finnegan');
});
