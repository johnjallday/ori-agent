import { ideaFinding, samePlace } from './assistant-ideas-reviews.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readyTeam, justHired, ideasFor, matchIdea, recentIdeas } from './assistant-ideas.js';

const workspaces = ['documents', 'downloads', 'desktop'].map(key => ({
  id: key + '-id',
  everyday_folder: key,
  entry_agent_name: 'Manager ' + key + '-id',
  quick_setup_manager_id: key + '-hire',
  shared_data: { anchor_directory_reference_id: key + '-link' },
  quick_setup_ready_folder: key
}));
const hired = workspaces.map(w => ({
  key: w.everyday_folder,
  workspace_id: w.id,
  manager: 'Manager ' + w.id,
  hired: true
}));

test('only unique, staffed everyday anchors offer ideas', () => {
  const [a, b, c] = workspaces;
  assert.deepEqual([...readyTeam([a, b, c]).keys()], ['documents', 'downloads', 'desktop']);
  assert.equal(
    readyTeam([
      { ...a, everyday_folder: '' },
      { ...b, quick_setup_ready_folder: '' },
      c,
      { ...c, id: 'duplicate' }
    ]).size,
    0
  );
  assert.equal(readyTeam([{ name: 'Documents' }]).size, 0);
});

test('welcome only on a fresh completion with all three managers', () => {
  const team = readyTeam(workspaces);
  assert.equal(justHired(hired, team), true);
  const saved = hired.map(row => ({ ...row, hired: false }));
  assert.equal(justHired(saved, team), false);
  assert.equal(justHired([...saved.slice(0, 2), hired[2]], team), true);
  assert.equal(justHired(hired.slice(0, 2), team), false);
  assert.equal(justHired([...hired, { hire_problem: 'retry' }], team), false);
  assert.equal(justHired([...hired, { hire_review: 'vacant' }], team), false);
  assert.equal(justHired(hired, readyTeam(workspaces.slice(1))), false);
  assert.equal(justHired([{ ...hired[0], workspace_id: 'moved' }, ...hired.slice(1)], team), false);
});

test('only relevant ideas can be picked or matched and edits stay ordinary chat', () => {
  const team = readyTeam(workspaces);
  assert.deepEqual(
    ideasFor(team).map(i => i.id),
    ['tidy', 'library', 'resume', 'shots']
  );
  assert.deepEqual(
    ideasFor(team, 'more').map(i => i.id),
    ['together', 'summarize', 'pin']
  );
  const partial = readyTeam([workspaces[0]]);
  assert.deepEqual(
    ideasFor(partial).map(i => i.id),
    ['library']
  );
  assert.deepEqual(
    ideasFor(partial, 'more').map(i => i.id),
    ['together']
  );
  assert.equal(ideasFor(new Map(), 'more').length, 0);
  for (const i of [...ideasFor(team), ...ideasFor(team, 'more')]) {
    assert.equal(matchIdea(i.label, team), i);
    assert.equal(matchIdea(i.prompt, team), i);
    assert.equal(matchIdea(i.prompt + ' Actually stop.', team), undefined);
  }
  assert.equal(matchIdea('Help me clean up Downloads', partial), undefined);
});

test('recent ideas are bounded, deduplicated catalog IDs within the current HQ', t => {
  const store = new Map();
  globalThis.sessionStorage = { getItem: k => store.get(k), setItem: (k, v) => store.set(k, v) };
  t.after(() => {
    delete globalThis.sessionStorage;
  });
  for (const i of [...ideasFor(readyTeam(workspaces)), ...ideasFor(readyTeam(workspaces), 'more')])
    recentIdeas('a', i.id);
  recentIdeas('a', 'together');
  recentIdeas('a', 'free text');
  assert.deepEqual(recentIdeas('a'), ['together', 'pin', 'summarize', 'shots', 'resume']);
  assert.deepEqual(recentIdeas('b'), []);
  assert.deepEqual(
    ideasFor(readyTeam([workspaces[1]]), 'recent', recentIdeas('a')).map(i => i.id),
    ['together', 'summarize']
  );
  assert.doesNotMatch([...store.values()].join(''), /free text/);
  globalThis.sessionStorage.getItem = () => {
    throw Error('blocked');
  };
  assert.deepEqual(recentIdeas('a'), []);
});

test('review revalidates the original anchor, manager and id before routing', () => {
  const ws = {
    id: 'id',
    entry_agent_name: 'A',
    quick_setup_manager_id: 'hire',
    folder_slug: 'documents',
    shared_data: { anchor_directory_reference_id: 'one' }
  };
  assert.equal(samePlace(ws, { ...ws, folder_slug: 'renamed' }), true);
  for (const change of [
    { id: 'other' },
    { entry_agent_name: 'B' },
    { quick_setup_manager_id: 'new-hire' },
    { quick_setup_manager_id: '' },
    { shared_data: { anchor_directory_reference_id: 'two' } },
    { folder_slug: '' }
  ])
    assert.equal(samePlace(ws, { ...ws, ...change }), false);
  assert.equal(samePlace(ws, null), false);
  assert.equal(samePlace(undefined, ws), false);
});

test('only live offers for completed, included work and the current manager personalize hints', () => {
  const team = readyTeam(workspaces.map(ws => ({ ...ws, entry_agent_name: 'A' })));
  const [tidy, library, resume, shots] = ideasFor(team);
  const place = { workspace_id: 'documents-id', manager: 'A', state: 'done' };
  const row = {
    ...place,
    kind: 'job',
    route: '/workspaces/docs#documents-first-look',
    found: 'Studio looks related.'
  };
  const report = { places: [place], more: [row] };
  assert.match(ideaFinding(library, team, report), /Studio looks related/);
  for (const change of [
    null,
    {},
    { ...report, running: true },
    { ...report, places: [{ ...place, state: 'left_out' }] },
    { ...report, places: [{ ...place, state: 'looking' }] }
  ])
    assert.equal(ideaFinding(library, team, change), '');
  for (const change of [
    { manager: 'other' },
    { done: 'Saved' },
    { busy: true },
    { route: '/workspaces/wrong' },
    { found: '' },
    { workspace_id: 'elsewhere' }
  ])
    assert.equal(ideaFinding(library, team, { ...report, more: [{ ...row, ...change }] }), '');
  const desktop = { ...row, workspace_id: 'desktop-id', route: '/workspaces/d#desktop-workbench' };
  const seen = { places: [desktop], rows: [desktop] };
  assert.match(ideaFinding(resume, team, seen), /Studio/);
  assert.equal(ideaFinding(shots, team, seen), '');
  assert.equal(ideaFinding(tidy, team, seen), '');
});
