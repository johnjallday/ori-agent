import assert from 'node:assert/strict';
import test from 'node:test';
import { readyTeam, justHired } from './assistant-ideas.js';

const workspaces = ['documents', 'downloads', 'desktop'].map(key => ({
  id: key + '-id',
  everyday_folder: key,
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
