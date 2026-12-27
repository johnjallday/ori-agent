import test from 'node:test';
import assert from 'node:assert/strict';
import { firstSetup } from './first-setup.js';
import { baseTeam, verifiedBase } from './first-base-team.js';
import { checkMap } from './first-workspaces.js';
import { destination } from './workspace-destination.js';
import { canCreate } from './discovery-creation.js';

function tab() {
  const values = new Map();
  return {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
    text: () => JSON.stringify([...values])
  };
}

const rows = [
  {
    idea: { folder: 'desktop', name: 'Desktop', review: 'scan' },
    folder: { review: 'witness', path: '/private', link_id: 'expected' }
  },
  {
    idea: { id: 'audio', name: 'Music Production', evidence: 'recording' },
    plan: { digest: 'plugin' }
  },
  { idea: { id: 'manuscript', name: 'Writing' }, target: { kind: 'new' } },
  { idea: { name: 'Photography' }, target: { kind: 'new' } }
];

test('resume restores confirmed choices at the same HQ without scan, folder or plugin authority', () => {
  const storage = tab();
  const setup = firstSetup('hq', storage);
  setup.begin(rows, new Set(['Photography']), 2, true);
  setup.failed('Writing');
  const resumed = firstSetup('hq', storage);
  assert.equal(resumed.current.first, 2);
  assert.equal(resumed.current.adding, true);
  assert.deepEqual(
    resumed.choices().map(row => row.name),
    ['Desktop', 'Music Production', 'Writing']
  );
  assert.doesNotMatch(storage.text(), /scan|witness|private|recording|plugin|Photography/);
  assert.deepEqual(firstSetup('other', storage).choices(), []);
  const changed = [{ idea: rows[0].idea, folder: { link_id: 'replacement' } }, { ...rows[2] }];
  resumed.reconcile(changed, () => assert.fail());
  assert.match(changed[0].problem, /changed/);
  assert.equal(changed[0].folder, undefined);
  assert.equal(changed[1].failed, true);
  const existing = [
    { idea: rows[0].idea, existing: { workspace_id: 'other', hire_review: 'vacancy' } }
  ];
  resumed.reconcile(existing, () => assert.fail());
  existing[0].existing.workspace_id = 'expected';
  const received = [];
  resumed.reconcile(existing, ref => {
    received.push(ref);
    resumed.record(ref);
  });
  resumed.reconcile(existing, () => assert.fail());
  assert.deepEqual(received, [{ id: 'expected', folder: 'desktop', vacancy: 'vacancy' }]);
  assert.equal(existing[0].saved, true);
  resumed.clear();
  assert.equal(firstSetup('hq', storage).current, undefined);
});

test('unresolved references block new setup, even when another tab has a different operation', async t => {
  const storage = tab();
  const setup = firstSetup('hq', storage);
  setup.begin(rows, new Set(), 0, false);
  const reference = { id: crypto.randomUUID(), digest: 'a'.repeat(64) };
  setup.pending(rows[2].idea, reference);
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const local = tab();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: local });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    else delete globalThis.localStorage;
  });
  local.setItem(
    'ori.workspaceCreationOperation.v1',
    JSON.stringify({ ...reference, id: crypto.randomUUID() })
  );
  const before = local.text();
  assert.throws(() => canCreate(() => true), /previous request/);
  const reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    reads.push([url, options.method]);
    return Response.json({
      operation: { id: reference.id, review_digest: reference.digest, state: 'accepted' }
    });
  });
  const resume = firstSetup('hq', storage);
  await assert.rejects(
    resume.observe(() => assert.fail()),
    /unconfirmed/
  );
  assert.deepEqual(reads, [['/api/workspaces/create-operations/' + reference.id, undefined]]);
  assert.throws(() => resume.begin(rows, new Set(), 0, false), /previous/);
  assert.equal(local.text(), before);
});

const ref = {
  id: 'base',
  base: true,
  operation: 'request',
  digest: 'digest',
  interest: 'manuscript'
};
const ws = {
  id: 'base',
  name: 'Writing',
  kind: 'group',
  status: 'active',
  owner_user_id: 'me',
  folder_slug: 'writing',
  agent_count: 0,
  shared_data: {
    workspace_creation_operation_id: 'request',
    workspace_creation_operation_digest: 'digest'
  }
};
const list = {
  hq: 'hq',
  owner: 'me',
  groups: { base: { kind: 'base' } },
  workspaces: [{ id: 'hq', owner_user_id: 'me', status: 'active' }, ws]
};

test('a new Base offer needs its own receipt and a verified vacant manager role', async t => {
  assert.equal(verifiedBase(ref, list), ws);
  for (const change of [{ base: false }, { id: 'other' }, { operation: 'old' }, { digest: 'old' }])
    assert.equal(verifiedBase({ ...ref, ...change }, list), null);
  for (const kind of ['music', 'unavailable', 'group'])
    assert.equal(verifiedBase(ref, { ...list, groups: { base: { kind } } }), null);
  const role = {
    role_id: 'group-manager',
    primary: true,
    scope: 'home',
    required: false,
    state: 'empty'
  };
  let change = {};
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ roles: { workspace_id: 'base', roles: [{ ...role, ...change }] } })
  );
  assert.equal((await baseTeam([ref], list))[0].canHire, true);
  for (change of [
    { role_id: 'manager' },
    { required: true },
    { needs_clear: true },
    { read_only: true },
    { primary: false },
    { state: 'filled' }
  ])
    assert.equal((await baseTeam([ref], list))[0].canHire, false);
});

test('a live replacement of an existing Base stops the batch before linking', async t => {
  const idea = rows[2].idea;
  const target = destination(idea, list);
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      ...list,
      groups: { other: { kind: 'base' } },
      workspaces: [list.workspaces[0], { ...ws, id: 'other' }]
    })
  );
  await assert.rejects(checkMap([{ idea, target }, rows[0]], new Set(), 'hq'), /changed/);
});
