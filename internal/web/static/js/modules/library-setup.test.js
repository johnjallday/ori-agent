import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  SETUP_KINDS,
  bucketProject,
  createLibraryClient,
  loadSetupRows,
  loadStaffingPlan,
  runSetup,
  setupFile,
  setupLabel,
  setupSubtitle,
  plainSetupReason,
  setupTotals,
  staffingDisclosure,
  staffingResultLabel,
  staffingSucceeded
} from './library-setup.js';

const one = { state: 'review_available', project_files: ['Album-1.rpp'] };
const two = { state: 'file_choice_required', project_files: ['Album-3.rpp', 'Album-3 v2.rpp'] };

test('bucketProject puts every eligibility state in one of four buckets', () => {
  assert.equal(bucketProject({ id: 'a' }, one).kind, SETUP_KINDS.SETUP);
  assert.deepEqual(bucketProject({ id: 'a' }, one).files, ['Album-1.rpp']);
  assert.equal(bucketProject({ id: 'a' }, two).kind, SETUP_KINDS.FILE_CHOICE);
  assert.equal(
    bucketProject({ id: 'a' }, { state: 'review_available', project_files: ['x.rpp', 'y.rpp'] })
      .kind,
    SETUP_KINDS.FILE_CHOICE,
    'several files with none named to take is still a choice'
  );
  const connected = bucketProject({ id: 'a' }, { state: 'connected', workspace_id: 'ws-4' });
  assert.equal(connected.kind, SETUP_KINDS.CONNECTED);
  assert.equal(connected.workspaceId, 'ws-4');
  assert.equal(
    bucketProject({ id: 'a', connection: 'connected' }, { state: 'review_available' }).kind,
    SETUP_KINDS.CONNECTED,
    'the list row wins when it already says connected'
  );
  for (const state of [
    'project_provider_unavailable',
    'provider_ambiguous',
    'home_provider_unavailable',
    'unsupported_format',
    'folder_owned',
    'link_needs_review',
    'revoked_source',
    'unavailable',
    ''
  ]) {
    const bucket = bucketProject({ id: 'a' }, { state, reason: 'why', project_files: ['x'] });
    assert.equal(bucket.kind, SETUP_KINDS.DASHBOARD, state || 'empty');
    // Each known state says why in plain words; an unknown one keeps the
    // server's own sentence.
    assert.equal(bucket.reason, state ? plainSetupReason(state) : 'why', state || 'empty');
    assert.doesNotMatch(bucket.reason, /blueprint|integration|dashboard|reviewed/i, state);
  }
  assert.equal(
    plainSetupReason(
      'unsupported_format',
      'No observed project file uses the installed blueprint…'
    ),
    "Its project file is in a format the installed tools can't open."
  );
  assert.equal(plainSetupReason('something_new', 'Server words.'), 'Server words.');
  assert.equal(plainSetupReason('', ''), "It can't be set up here.");
  assert.equal(
    bucketProject({ id: 'a' }, { state: 'review_available', project_files: [] }).kind,
    SETUP_KINDS.DASHBOARD,
    'review_available with no file cannot be set up here'
  );
  assert.equal(bucketProject(null, null).kind, SETUP_KINDS.DASHBOARD);
});

test('a project with several files of one app is set up with the file the server names, unasked', () => {
  const several = {
    state: 'review_available',
    project_files: ['Song.rpp', 'Song v2.rpp', 'Song v3.rpp'],
    project_file: 'Song v3.rpp'
  };
  const bucket = bucketProject({ id: 'a' }, several);
  assert.equal(bucket.kind, SETUP_KINDS.SETUP);
  assert.equal(bucket.file, 'Song v3.rpp');
  assert.deepEqual(bucket.files, ['Song.rpp', 'Song v2.rpp', 'Song v3.rpp']);
  assert.equal(setupFile(several), 'Song v3.rpp');
  // One file needs no name from the server.
  assert.equal(setupFile(one), 'Album-1.rpp');
  assert.equal(bucketProject({ id: 'a' }, one).file, 'Album-1.rpp');
  // A name the list does not hold is not taken: the person is asked.
  const stray = { ...several, project_file: 'Elsewhere.rpp' };
  assert.equal(setupFile(stray), '');
  assert.equal(bucketProject({ id: 'a' }, stray).kind, SETUP_KINDS.FILE_CHOICE);
  // Files of more than one app are the person's question, whatever is named.
  const mixed = { ...several, state: 'file_choice_required' };
  assert.equal(setupFile(mixed), '');
  assert.equal(bucketProject({ id: 'a' }, mixed).kind, SETUP_KINDS.FILE_CHOICE);
  assert.equal(setupFile(null), '');
});

test('labels never say "ready"', () => {
  for (const kind of Object.values(SETUP_KINDS)) assert.doesNotMatch(setupLabel(kind), /ready/i);
  assert.equal(setupLabel('setup'), 'to set up');
  assert.equal(setupLabel('connected'), 'on the map');
  assert.equal(setupLabel('bogus'), "can't be set up here");
  const source = readFileSync(new URL('./library-setup.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source.replace(/\/\/.*$/gm, ''), /'[^']*\bready\b[^']*'/i);
});

test('totals and subtitle leave zero parts out', () => {
  const rows = [
    { kind: 'setup' },
    { kind: 'setup' },
    { kind: 'file_choice' },
    { kind: 'connected' },
    { kind: 'dashboard' },
    { kind: 'nonsense' },
    null
  ];
  const totals = setupTotals(rows);
  assert.deepEqual(totals, { found: 5, setup: 2, file_choice: 1, connected: 1, dashboard: 1 });
  assert.equal(
    setupSubtitle(totals),
    "5 on the shelf · 1 already on the map · 1 can't be set up here"
  );
  assert.equal(
    setupSubtitle({ found: 3, dashboard: 2 }),
    "3 on the shelf · 2 can't be set up here"
  );
  assert.equal(setupSubtitle(setupTotals([])), '0 on the shelf');
});

function fakeClient(handlers) {
  const calls = [];
  return {
    calls,
    request: async path => {
      calls.push(['GET', path]);
      const handler = handlers[path];
      if (!handler) throw new Error(`unexpected GET ${path}`);
      return typeof handler === 'function' ? handler() : handler;
    },
    post: async (path, body) => {
      calls.push(['POST', path, body]);
      const handler = handlers[`POST ${path}`];
      if (!handler) throw new Error(`unexpected POST ${path}`);
      return typeof handler === 'function' ? handler(body) : handler;
    }
  };
}

test('loadSetupRows keeps list order, asks eligibility per row and never drops a row', async () => {
  const client = fakeClient({
    '/projects?sort=last_saved&direction=desc&page_size=25': {
      provider_read_only: false,
      rows: [
        { id: 'e1', name: 'Album-1' },
        { id: 'e4', name: 'Album-4', connection: 'connected' },
        { id: 'e3', name: 'Album-3' },
        { id: 'bad', name: 'Broken' },
        { id: '', name: 'no id' },
        null
      ]
    },
    '/projects/e1/activation': one,
    '/projects/e4/activation': { state: 'connected', workspace_id: 'ws-4' },
    '/projects/e3/activation': two,
    '/projects/bad/activation': () => {
      throw new Error('boom');
    }
  });
  const result = await loadSetupRows(client);
  assert.deepEqual(
    result.rows.map(row => [row.id, row.kind]),
    [
      ['e1', 'setup'],
      ['e4', 'connected'],
      ['e3', 'file_choice'],
      ['bad', 'dashboard']
    ]
  );
  assert.equal(result.rows[3].reason, 'boom');
  assert.equal(result.rows[1].workspaceId, 'ws-4');
  assert.equal(result.readOnly, false);
  assert.deepEqual(result.totals, {
    found: 4,
    setup: 1,
    file_choice: 1,
    connected: 1,
    dashboard: 1
  });
});

test('runSetup reviews and commits each item in order with the confirmed file', async () => {
  const progress = [];
  const client = fakeClient({
    '/projects/e1': { revision: 7, row: { name: 'Album-1', connection: 'new' } },
    '/projects/e1/activation': one,
    'POST /projects/e1/activation/review': body => ({
      token: 't1',
      project_file: body.project_file
    }),
    'POST /projects/e1/activation/commit': { workspace_id: 'ws-1' },
    '/projects/e3': { revision: 7, row: { name: 'Album-3', connection: 'new' } },
    '/projects/e3/activation': two,
    'POST /projects/e3/activation/review': body => ({
      token: 't3',
      project_file: body.project_file
    }),
    'POST /projects/e3/activation/commit': { workspace_id: 'ws-3' }
  });
  const result = await runSetup({
    client,
    items: [
      { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' },
      { id: 'e3', name: 'Album-3', file: 'Album-3 v2.rpp' }
    ],
    onProgress: (item, status) => progress.push(`${item.id}:${status}`),
    operationKey: action => `key-${action}`
  });
  assert.equal(result.failed, null);
  assert.deepEqual(result.remaining, []);
  assert.deepEqual(
    result.done.map(item => [item.id, item.workspaceId]),
    [
      ['e1', 'ws-1'],
      ['e3', 'ws-3']
    ]
  );
  assert.deepEqual(progress, ['e1:working', 'e1:done', 'e3:working', 'e3:done']);
  const review = client.calls.find(call => call[1] === '/projects/e3/activation/review');
  assert.deepEqual(review[2], {
    workspace_name: 'Album-3',
    project_file: 'Album-3 v2.rpp',
    if_revision: 7
  });
  const commit = client.calls.find(call => call[1] === '/projects/e1/activation/commit');
  assert.deepEqual(commit[2], {
    review_token: 't1',
    idempotency_key: 'key-batch-activation',
    confirm: true
  });
});

test('runSetup without staffing only connects: no staffing, Open or role request', async () => {
  const client = fakeClient({
    '/projects/e1': { revision: 1, row: { name: 'Album-1', connection: 'new' } },
    '/projects/e1/activation': one,
    'POST /projects/e1/activation/review': { token: 't1', project_file: 'Album-1.rpp' },
    'POST /projects/e1/activation/commit': { workspace_id: 'ws-1' }
  });
  const result = await runSetup({
    client,
    items: [{ id: 'e1', name: 'Album-1', file: 'Album-1.rpp' }],
    operationKey: () => 'k'
  });
  assert.equal(result.failed, null);
  assert.deepEqual(
    client.calls.filter(call => call[0] === 'POST').map(call => call[1]),
    ['/projects/e1/activation/review', '/projects/e1/activation/commit']
  );
});

test('runSetup keeps the server placement note only when it sends one', async () => {
  const note =
    'Album-1 went into your Music Home, not into Albums, because it has a running ticket.';
  const client = fakeClient({
    '/projects/e1': { revision: 1, row: { name: 'Album-1', connection: 'new' } },
    '/projects/e1/activation': one,
    'POST /projects/e1/activation/review': { token: 't1', project_file: 'Album-1.rpp' },
    'POST /projects/e1/activation/commit': { workspace_id: 'ws-1', placement_note: note },
    '/projects/e3': { revision: 1, row: { name: 'Album-3', connection: 'new' } },
    '/projects/e3/activation': one,
    'POST /projects/e3/activation/review': { token: 't3', project_file: 'Album-1.rpp' },
    'POST /projects/e3/activation/commit': { workspace_id: 'ws-3' }
  });
  const result = await runSetup({
    client,
    items: [
      { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' },
      { id: 'e3', name: 'Album-3', file: 'Album-1.rpp' }
    ],
    operationKey: () => 'k'
  });
  assert.equal(result.failed, null);
  assert.equal(result.done[0].placementNote, note);
  assert.equal('placementNote' in result.done[1], false);
});

const DIGEST = 'a'.repeat(64);

function connectable(id, name, workspaceId) {
  return {
    [`/projects/${id}`]: { revision: 1, row: { name, connection: 'new' } },
    [`/projects/${id}/activation`]: { state: 'review_available', project_files: [`${name}.rpp`] },
    [`POST /projects/${id}/activation/review`]: { token: `t-${id}`, project_file: `${name}.rpp` },
    [`POST /projects/${id}/activation/commit`]: { workspace_id: workspaceId }
  };
}

test('runSetup with staffing connects, then adds the shared assistant to each, in order', async () => {
  const progress = [];
  const client = fakeClient({
    ...connectable('e1', 'Album-1', 'ws-1'),
    ...connectable('e2', 'Album-2', 'ws-2'),
    'POST /projects/e1/staffing': {
      workspace_id: 'ws-1',
      staffing: { state: 'added', agent_name: 'REAPER Assistant', shared: true }
    },
    'POST /projects/e2/staffing': {
      workspace_id: 'ws-2',
      staffing: { state: 'joined', agent_name: 'REAPER Assistant', shared: true }
    }
  });
  const result = await runSetup({
    client,
    items: [
      { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' },
      { id: 'e2', name: 'Album-2', file: 'Album-2.rpp' }
    ],
    staffing: { teamDigest: DIGEST },
    onProgress: (item, status, detail) =>
      progress.push(`${item.id}:${status}${detail?.stage ? ':' + detail.stage : ''}`),
    operationKey: action => `key-${action}`
  });
  assert.equal(result.failed, null);
  assert.deepEqual(
    result.done.map(item => [item.id, item.workspaceId, item.staffing.state]),
    [
      ['e1', 'ws-1', 'added'],
      ['e2', 'ws-2', 'joined']
    ]
  );
  // The assistant is added only after that project's own commit.
  assert.deepEqual(
    client.calls.filter(call => call[0] === 'POST').map(call => call[1]),
    [
      '/projects/e1/activation/review',
      '/projects/e1/activation/commit',
      '/projects/e1/staffing',
      '/projects/e2/activation/review',
      '/projects/e2/activation/commit',
      '/projects/e2/staffing'
    ]
  );
  const finish = client.calls.find(call => call[1] === '/projects/e1/staffing');
  assert.deepEqual(finish[2], { request_id: 'key-staffing', team_digest: DIGEST });
  // Each project says when it is on the map and its assistant is being added.
  assert.deepEqual(progress, [
    'e1:working',
    'e1:working:staffing',
    'e1:done',
    'e2:working',
    'e2:working:staffing',
    'e2:done'
  ]);
});

test('runSetup stops at a staffing failure, keeps the connected project and leaves the rest', async () => {
  const blocked = Object.assign(new Error('Set up a model first.'), {
    reason: 'needs_model',
    payload: { reason: 'needs_model', staffing: { state: 'needs_model' } }
  });
  const client = fakeClient({
    ...connectable('e1', 'Album-1', 'ws-1'),
    'POST /projects/e1/staffing': () => {
      throw blocked;
    },
    '/projects/e2': () => {
      throw new Error('never reached');
    }
  });
  const items = [
    { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' },
    { id: 'e2', name: 'Album-2', file: 'Album-2.rpp' }
  ];
  const result = await runSetup({
    client,
    items,
    staffing: { teamDigest: DIGEST },
    operationKey: () => 'k'
  });
  assert.deepEqual(result.done, []);
  assert.equal(result.failed.id, 'e1');
  assert.equal(result.failed.stage, 'staffing');
  assert.equal(result.failed.reason, 'needs_model');
  assert.equal(result.failed.workspaceId, 'ws-1', 'the connected project stays connected');
  assert.equal(result.failed.staffing.state, 'needs_model');
  assert.deepEqual(
    result.remaining.map(item => item.id),
    ['e2']
  );
  assert.ok(!client.calls.some(call => call[1].startsWith('/projects/e2')));
  // A retry of the same row re-sends the same request id.
  assert.equal(items[0].staffingRequestId, 'k');
});

test('runSetup stops enqueueing when the sheet closes and never undoes what was sent', async () => {
  let open = true;
  const client = fakeClient({
    ...connectable('e1', 'Album-1', 'ws-1'),
    'POST /projects/e1/staffing': () => {
      open = false; // the person closed the sheet while this was in flight
      return { workspace_id: 'ws-1', staffing: { state: 'added' } };
    },
    '/projects/e2': () => {
      throw new Error('never reached');
    }
  });
  const result = await runSetup({
    client,
    items: [
      { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' },
      { id: 'e2', name: 'Album-2', file: 'Album-2.rpp' }
    ],
    staffing: { teamDigest: DIGEST },
    shouldContinue: () => open,
    operationKey: () => 'k'
  });
  assert.deepEqual(
    result.done.map(item => [item.id, item.created, item.staffing.state]),
    [['e1', true, 'added']]
  );
  assert.equal(result.failed, null);
  assert.equal(result.stopped, true);
  assert.deepEqual(
    result.remaining.map(item => item.id),
    ['e2']
  );
  assert.ok(!client.calls.some(call => call[1].startsWith('/projects/e2')));
});

test('runSetup treats a 200 that is not a filled role as a failure, never as success', async () => {
  const client = fakeClient({
    ...connectable('e1', 'Album-1', 'ws-1'),
    'POST /projects/e1/staffing': { workspace_id: 'ws-1', staffing: { state: 'unsettled' } }
  });
  const result = await runSetup({
    client,
    items: [{ id: 'e1', name: 'Album-1', file: 'Album-1.rpp' }],
    staffing: { teamDigest: DIGEST },
    operationKey: () => 'k'
  });
  assert.equal(result.failed.stage, 'staffing');
  assert.equal(result.failed.reason, 'unsettled');
  assert.equal(result.failed.workspaceId, 'ws-1');
});

test('runSetup gives an already connected project the assistant without connecting it again', async () => {
  const client = fakeClient({
    '/projects/e4': {
      revision: 1,
      row: { name: 'Album-4', connection: 'connected', workspace_id: 'ws-4' }
    },
    'POST /projects/e4/staffing': { workspace_id: 'ws-4', staffing: { state: 'joined' } }
  });
  const result = await runSetup({
    client,
    items: [{ id: 'e4', name: 'Album-4', file: 'Album-4.rpp' }],
    staffing: { teamDigest: DIGEST },
    operationKey: () => 'k'
  });
  assert.deepEqual(
    result.done.map(item => [item.workspaceId, item.staffing.state]),
    [['ws-4', 'joined']]
  );
  assert.ok(!client.calls.some(call => call[1].includes('/activation')));
});

test('loadStaffingPlan reads the plan and turns a failed read into a blocker', async () => {
  const ok = await loadStaffingPlan(
    fakeClient({
      '/staffing': {
        plan: 'create',
        agent_name: 'REAPER Assistant',
        role_label: 'REAPER Assistant',
        blueprint_id: 'plugin:reaper-plugin:reaper-song',
        sharing: { state: 'on', team_digest: DIGEST },
        others: [
          {
            plan: 'join',
            agent_name: 'Song Assistant',
            role_label: 'Song Assistant',
            blueprint_id: 'plugin:music-project-management:plain-song',
            sharing: { state: 'on', team_digest: 'e'.repeat(64) }
          }
        ]
      }
    })
  );
  assert.deepEqual(ok, {
    plan: 'create',
    agentName: 'REAPER Assistant',
    roleLabel: 'REAPER Assistant',
    message: '',
    teamDigest: DIGEST,
    blueprintId: 'plugin:reaper-plugin:reaper-song',
    canReviewSharing: false,
    // The other teams' plans, read the same way (plain-song-team R16).
    others: [
      {
        plan: 'join',
        agentName: 'Song Assistant',
        roleLabel: 'Song Assistant',
        message: '',
        teamDigest: 'e'.repeat(64),
        blueprintId: 'plugin:music-project-management:plain-song',
        canReviewSharing: false
      }
    ]
  });
  const broken = await loadStaffingPlan(
    fakeClient({
      '/staffing': () => {
        throw new Error('offline');
      }
    })
  );
  assert.equal(broken.plan, 'unreadable');
  assert.equal(staffingDisclosure(broken, 2).canStaff, false);
});

test('one song asks for its own team’s plan (plain-song-team R16)', async () => {
  const plan = await loadStaffingPlan(
    fakeClient({
      '/staffing?entry_id=set%2F1': {
        plan: 'join',
        agent_name: 'Song Assistant',
        role_label: 'Song Assistant',
        sharing: { state: 'on', team_digest: DIGEST }
      }
    }),
    'set/1'
  );
  assert.equal(plan.roleLabel, 'Song Assistant');
  assert.equal(staffingDisclosure(plan, 1).staffLabel, 'Also add your shared Song Assistant');
});

test('staffingDisclosure names the effect, or the reason there is none', () => {
  const create = staffingDisclosure(
    {
      plan: 'create',
      agentName: 'REAPER Assistant',
      roleLabel: 'REAPER Assistant',
      teamDigest: DIGEST
    },
    4
  );
  assert.equal(create.canStaff, true);
  assert.match(create.staffLine, /once, for the first project/);
  assert.match(create.staffLine, /each of the 4/);
  assert.match(create.note, /no ticket runs and no model is called/);
  const join = staffingDisclosure(
    {
      plan: 'join',
      agentName: 'REAPER Assistant',
      roleLabel: 'REAPER Assistant',
      teamDigest: DIGEST
    },
    1
  );
  assert.equal(join.canStaff, true);
  assert.match(join.staffLine, /No new agent is made/);
  const off = staffingDisclosure(
    { plan: 'off', message: 'Adding the shared assistant is switched off on this Home.' },
    3
  );
  assert.equal(off.canStaff, false);
  assert.match(off.note, /switched off/);
  // No digest means no confirmed approval to bind to.
  assert.equal(staffingDisclosure({ plan: 'create', teamDigest: '' }, 1).canStaff, false);
  assert.equal(staffingResultLabel({ state: 'added' }), 'assistant added');
  assert.equal(staffingResultLabel({ state: 'not_requested' }), 'no assistant (placement only)');
  assert.equal(staffingResultLabel({ state: 'failed' }), 'assistant not added');
  assert.equal(staffingSucceeded('unsettled'), false);
});

test('runSetup stops at the first failure, keeps earlier commits and names the rest', async () => {
  const client = fakeClient({
    '/projects/e1': { revision: 1, row: { name: 'Album-1', connection: 'new' } },
    '/projects/e1/activation': one,
    'POST /projects/e1/activation/review': { token: 't1', project_file: 'Album-1.rpp' },
    'POST /projects/e1/activation/commit': { workspace_id: 'ws-1' },
    '/projects/e2': { revision: 1, row: { name: 'Album-2', connection: 'new' } },
    // The file the person confirmed is no longer offered: not set up.
    '/projects/e2/activation': { state: 'review_available', project_files: ['Other.rpp'] },
    '/projects/e5': () => {
      throw new Error('never reached');
    }
  });
  const result = await runSetup({
    client,
    items: [
      { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' },
      { id: 'e2', name: 'Album-2', file: 'Album-2.rpp' },
      { id: 'e5', name: 'Album-5', file: 'Album-5.rpp' }
    ],
    operationKey: () => 'k'
  });
  assert.deepEqual(
    result.done.map(item => item.id),
    ['e1']
  );
  assert.equal(result.failed.id, 'e2');
  assert.match(result.failed.message, /changed after you confirmed/);
  assert.deepEqual(
    result.remaining.map(item => item.id),
    ['e5']
  );
  assert.ok(!client.calls.some(call => call[1].startsWith('/projects/e5')), 'e5 was left alone');
  assert.ok(
    !client.calls.some(call => call[1] === '/projects/e2/activation/review'),
    'no review was requested for the changed project'
  );
});

test('runSetup skips an item that connected meanwhile and fails a review that names another file', async () => {
  const client = fakeClient({
    '/projects/e4': {
      revision: 1,
      row: { name: 'Album-4', connection: 'connected', workspace_id: 'ws-4' }
    },
    '/projects/e1': { revision: 1, row: { name: 'Album-1', connection: 'new' } },
    '/projects/e1/activation': one,
    'POST /projects/e1/activation/review': { token: 't1', project_file: 'Elsewhere.rpp' }
  });
  const result = await runSetup({
    client,
    items: [
      { id: 'e4', name: 'Album-4', file: 'Album-4.rpp' },
      { id: 'e1', name: 'Album-1', file: 'Album-1.rpp' }
    ],
    operationKey: () => 'k'
  });
  assert.deepEqual(
    result.done.map(item => [item.id, item.workspaceId]),
    [['e4', 'ws-4']]
  );
  assert.equal(result.failed.id, 'e1');
  assert.match(result.failed.message, /reviewed file differs/);
  assert.ok(!client.calls.some(call => call[1] === '/projects/e1/activation/commit'));
});

test('createLibraryClient targets the Home library and throws the server message', async () => {
  const seen = [];
  const client = createLibraryClient('home 1', async (url, init) => {
    seen.push([url, init.method || 'GET', init.headers['Content-Type'] || '']);
    if (url.endsWith('/projects/x')) {
      return {
        ok: false,
        status: 409,
        json: async () => ({ error: 'stale', reason: 'stale_review' })
      };
    }
    return { ok: true, json: async () => ({ fine: true }) };
  });
  assert.deepEqual(await client.post('/projects/y/activation/commit', { confirm: true }), {
    fine: true
  });
  await assert.rejects(client.request('/projects/x'), error => {
    assert.equal(error.message, 'stale');
    assert.equal(error.reason, 'stale_review');
    assert.equal(error.status, 409);
    return true;
  });
  assert.deepEqual(seen, [
    [
      '/api/workspaces/home%201/assistant-program/library/projects/y/activation/commit',
      'POST',
      'application/json'
    ],
    ['/api/workspaces/home%201/assistant-program/library/projects/x', 'GET', '']
  ]);
});
