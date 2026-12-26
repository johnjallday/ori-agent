import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifiedWorkspaces, firstTeam, managerNameErrors } from './first-team.js';
import { proposedName } from './workspace-welcome.js';
import { beginBuild, overview } from './first-team-arrival.js';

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

test('a failed placement never replays creation or leaves the setup sheet hidden', async t => {
  const prior = {
    window: globalThis.window,
    document: globalThis.document,
    matchMedia: globalThis.matchMedia
  };
  t.after(() => Object.assign(globalThis, prior));
  let current;
  const dialog = {
    open: true,
    dataset: {},
    modal: true,
    hasAttribute: () => Object.hasOwn(dialog.dataset, 'presenting'),
    close() {
      this.open = this.modal = false;
    },
    show() {
      this.open = true;
    },
    showModal() {
      this.open = this.modal = true;
    }
  };
  const placed = [];
  let queued = [];
  globalThis.document = { hidden: false, querySelector: () => null };
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.window = {
    OriCreationTransition: {
      blocksReveal: () => false,
      enter: opts => (current = opts),
      dispatch() {},
      showStatus() {},
      isCurrent: h => current === h,
      release() {
        current = null;
      }
    },
    OriHomeCockpit: {
      setView() {},
      refreshQuietly: async () => true,
      getState: () => ({ view: 'map', flattened: [hq, created] })
    },
    OriWorkspaceMap: {
      canPresentHQCreation: () => true,
      queueBuildings: ids => {
        queued = [...ids];
      },
      placeAdditions: async ids => {
        placed.push(ids);
        throw Error('layout failed');
      }
    }
  };
  const build = beginBuild('hq', dialog, () => dialog.open);
  assert.equal(dialog.modal, false);
  build.added('new');
  build.added('new');
  build.added('gone');
  assert.deepEqual(queued, ['new', 'gone']);
  await build.finish();
  assert.deepEqual(placed, [['new']]);
  assert.deepEqual(queued, []);
  assert.equal(current, null);
  assert.equal(dialog.modal, true);
  assert.equal(dialog.hasAttribute('data-presenting'), false);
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
