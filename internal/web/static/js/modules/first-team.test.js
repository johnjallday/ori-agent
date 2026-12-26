import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifiedWorkspaces, firstTeam, managerNameErrors } from './first-team.js';
import { proposedName } from './workspace-welcome.js';
import { overview } from './first-team-arrival.js';

const hq = { id: 'hq', owner_user_id: 'owner' };
const receipt = { id: 'new', operation: 'submitted', digest: 'reviewed' };
const created = {
  id: 'new',
  name: 'Music Production',
  kind: 'workspace',
  folder_slug: 'music-production',
  shape: 'managed',
  owner_user_id: 'owner',
  shared_data: {
    manual_agentless_workspace: true,
    discovery_interest: 'audio',
    workspace_creation_operation_id: 'submitted',
    workspace_creation_operation_digest: 'reviewed'
  }
};

test('a first team excludes unrelated, replaced, linked, moved and trashed workspaces', () => {
  const rows = ws => verifiedWorkspaces('hq', [receipt], [hq, ws]);
  assert.equal(rows(created).length, 1);
  for (const change of [
    { owner_user_id: 'other' },
    { id: 'old' },
    { kind: 'group' },
    { status: 'trashed' },
    { status: 'missing' },
    { shape: 'anchored' },
    { folder_slug: '' }
  ]) {
    assert.deepEqual(rows({ ...created, ...change }), []);
  }
  for (const key of Object.keys(created.shared_data)) {
    assert.deepEqual(
      rows({ ...created, shared_data: { ...created.shared_data, [key]: null } }),
      []
    );
  }
  assert.equal(
    rows({ ...created, entry_agent_name: 'Hired elsewhere' })[0].manager,
    'Hired elsewhere'
  );
  assert.equal(overview(created, true), '/workspaces/music-production?mode=details#meet-manager');
});

test('the resume marker keeps only distinct creation references, scoped to HQ', () => {
  const flow = firstTeam('first');
  const row = { ...receipt, name: 'Private title', evidence: 'local file' };
  flow.save('team', [row, row]);
  assert.deepEqual(flow.data, { stage: 'team', refs: [receipt] });
  assert.deepEqual(firstTeam('other').data.refs, []);
  assert.equal(proposedName('Luna', ['luna', 'LUNA 2']), 'Luna 3');
});

test('manager names are checked across selected hires and existing agents, except an exact retry', () => {
  const a = { draft: { name: ' Lyra ', selected: true }, receipt: {} };
  const b = { draft: { name: 'lyra', selected: true }, receipt: {} };
  const check = () => managerNameErrors([a, b], ['River']);
  assert.equal(check().size, 2);
  b.draft.selected = false;
  assert.equal(check().size, 0);
  for (const name of [' ', 'A/B', 'rIvEr', 'X'.repeat(61)]) {
    a.draft.name = name;
    assert.ok(check().has(a.draft));
  }
  a.draft.name = 'River';
  a.receipt.pending = 'River';
  assert.equal(check().size, 0);
  a.draft.name = 'RIVER';
  assert.ok(check().has(a.draft));
  a.draft.name = ' My_Studio-2 ';
  assert.equal(check().size, 0);
});
