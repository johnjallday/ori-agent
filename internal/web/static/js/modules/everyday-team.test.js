import assert from 'node:assert/strict';
import test from 'node:test';
import { openRoles, selectedHires, teamDraft } from './everyday-team.js';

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
