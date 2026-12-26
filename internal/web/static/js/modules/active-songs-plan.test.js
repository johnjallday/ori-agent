// Tests for active-songs-plan.js: what "Choose active songs" changes
// (music-base-active-songs).
//   node --test internal/web/static/js/modules/active-songs-plan.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createOption,
  detailChanges,
  draftChanges,
  failureWords,
  exclusion,
  outcomeMessage,
  pickerOrder,
  reviewSummary,
  rowChanged,
  rowHint,
  saveLabel,
  savingSteps,
  savingSummary,
  savingTally,
  savingTitle,
  staffingLine,
  staffingPlan,
  workspacePlan,
  writePlan
} from './active-songs-plan.js';

const words = { noun: 'Song', noun_plural: 'Songs', roster_title: 'Songs' };
const song = (id, extra = {}) => ({
  id,
  name: id,
  status: 'unknown',
  stage: 'unknown',
  connection: 'catalog_only',
  fields_revision: 3,
  ...extra
});
const draft = (selected, extra = {}) => ({
  selected: new Set(selected),
  edits: new Map(),
  create: true,
  ...extra
});

test('active songs come first and keep the list order; hints say where each is', () => {
  const rows = [
    song('a'),
    song('b', { status: 'active' }),
    song('c'),
    song('d', { status: 'active' })
  ];
  assert.deepEqual(
    pickerOrder(rows).map(r => r.id),
    ['b', 'd', 'a', 'c']
  );
  assert.equal(rowHint(song('x', { connection: 'connected', status: 'active' })), 'On the Map');
  assert.equal(rowHint(song('x', { status: 'active' })), 'Active');
  assert.equal(rowHint(song('x', { status: 'on_hold' })), 'On hold');
  assert.equal(rowHint(song('x')), '');
});

test('a details refresh is not a changed choice; fields, the Map or a missing song are', () => {
  const before = song('a', { facts: { tempo: 120 } });
  assert.equal(rowChanged(before, { ...before, facts: { tempo: 96 } }), false);
  assert.equal(rowChanged(before, { ...before, fields_revision: 4 }), true);
  assert.equal(rowChanged(before, { ...before, connection: 'connected' }), true);
  assert.equal(rowChanged(before, null), true);
});

test('a changed project path must be checked again before review', () => {
  const at = (root_id, relative_path) =>
    song('a', { project_location: { root_id, relative_path } });
  const before = at('a', 'Demo/one');
  assert.equal(rowChanged(before, at('a', 'Demo/one')), false);
  assert.equal(rowChanged(before, at('b', 'Demo/one')), true);
  assert.equal(rowChanged(before, at('a', 'Demo/two')), true);
  assert.equal(rowChanged(before, song('a')), true);
});

test('the draft changes only the songs the person changed, never the rest of the library', () => {
  const rows = [
    song('kept', { status: 'active', connection: 'connected' }),
    song('dropped', { status: 'active', connection: 'connected' }),
    song('new'),
    song('archived', { status: 'archived' }),
    song('held', { status: 'on_hold' })
  ];
  const changes = draftChanges(rows, draft(['kept', 'new']));
  assert.deepEqual(
    changes.patches.map(p => [p.row.id, p.patch]),
    [
      ['dropped', { status: 'on_hold' }],
      ['new', { status: 'active' }]
    ]
  );
  assert.deepEqual(
    changes.added.map(r => r.id),
    ['new']
  );
  assert.deepEqual(
    changes.held.map(r => r.id),
    ['dropped']
  );
  assert.deepEqual(
    changes.make.map(r => r.id),
    ['new']
  );
  assert.deepEqual(
    changes.mapped.map(r => r.id),
    ['kept']
  );
  assert.equal(changes.changed, true);
  // Active only: the same choice with no workspace.
  const only = draftChanges(rows, draft(['kept', 'new'], { create: false }));
  assert.deepEqual(only.make, []);
  assert.equal(only.candidates.length, 1);
  // Nothing changed, nothing to review: an empty selection never widens.
  const same = draftChanges(rows, draft(['kept', 'dropped'], { create: false }));
  assert.equal(same.changed, false);
  assert.deepEqual(draftChanges([], draft([])).patches, []);
});

test('a lost reply is said in words, never the browser’s', () => {
  for (const lost of [
    'Failed to fetch',
    'NetworkError when attempting to fetch resource.',
    'Load failed',
    ''
  ])
    assert.equal(failureWords(lost), 'no reply came back, so it may have been saved');
  assert.equal(failureWords('Choose a model first.'), 'Choose a model first.');
});

test('the review names each detail a song’s edit changes', () => {
  const stages = [{ id: 'recording', label: 'Recording' }];
  assert.deepEqual(
    detailChanges(
      { status: 'active', stage: 'recording', priority: 5, next_action: 'Compare takes' },
      stages
    ),
    ['Stage: Recording', 'Priority: 5', 'Next action: Compare takes']
  );
  assert.deepEqual(detailChanges({ stage: '', clear_priority: true, next_action: '' }, stages), [
    'Stage: None',
    'Priority: None',
    'Next action: None'
  ]);
  assert.deepEqual(detailChanges({ status: 'on_hold' }, stages), []);
  assert.deepEqual(detailChanges(undefined), []);
});

test('detail edits travel with the song, status folded in', () => {
  const rows = [song('a', { status: 'active', stage: 'mixing' })];
  const edits = new Map([['a', { stage: 'mastering', next: 'Bounce stems' }]]);
  const { patches } = draftChanges(rows, draft(['a'], { edits }));
  assert.deepEqual(patches[0].patch, { stage: 'mastering', next_action: 'Bounce stems' });
});

test('the create option says what happens either way, and is absent with nothing to create', () => {
  const rows = [song('a'), song('b'), song('c', { connection: 'connected' })];
  assert.equal(createOption(draftChanges(rows, draft(['c'])), words), null);
  const one = createOption(draftChanges(rows, draft(['a'])), words);
  assert.equal(one.label, 'Create a workspace for this song');
  const two = createOption(draftChanges(rows, draft(['a', 'b'])), words);
  assert.deepEqual(
    [two.label, two.on],
    ['Create workspaces for these songs', 'Each song gets its own space on the Map.']
  );
  const mixed = createOption(draftChanges(rows, draft(['a', 'c'])), words);
  assert.deepEqual(
    [mixed.label, mixed.on],
    ['Create 1 new workspace', '1 already on the Map. Their workspaces stay as they are.']
  );
  assert.match(mixed.off, /Only your active list changes/);
});

test('a song gets no workspace here when its file, tools or folder need their own decision', () => {
  assert.equal(exclusion({ kind: 'setup' }, words), '');
  assert.match(exclusion({ kind: 'file_choice' }, words), /Choose its file from Songs/);
  assert.equal(
    exclusion({ kind: 'dashboard', integration: { display_name: 'Logic Pro tools' } }, words),
    'Logic Pro tools isn’t installed. Install it from Songs to give this song a workspace.'
  );
  assert.match(
    exclusion({ kind: 'dashboard', state: 'unavailable' }, words),
    /did not find its folder/
  );
  const make = [song('a'), song('b'), song('c'), song('gone')];
  const plan = workspacePlan(
    make,
    [
      { id: 'a', kind: 'setup', file: 'a.rpp', blueprintId: 'reaper-song' },
      { id: 'b', kind: 'connected' },
      { id: 'c', kind: 'file_choice' }
    ],
    words
  );
  assert.deepEqual(
    plan.create.map(i => i.row.id),
    ['a']
  );
  assert.deepEqual(
    plan.already.map(i => i.row.id),
    ['b']
  );
  assert.deepEqual(
    plan.excluded.map(i => i.row.id),
    ['c', 'gone']
  );
});

test('each team joins its own songs: join, hire, a first approval that also covers later songs, or why not', () => {
  const reaper = { plan: 'join', agentName: 'REAPER Assistant', teamDigest: 'r'.repeat(64) };
  const plain = {
    plan: 'none',
    canReviewSharing: true,
    roleLabel: 'Song Assistant',
    teamDigest: 'p'.repeat(64),
    blueprintId: 'plain-song'
  };
  const items = [
    { row: song('a'), setup: { blueprintId: 'reaper-song' } },
    { row: song('b'), setup: { blueprintId: 'plain-song' } },
    { row: song('c'), setup: { blueprintId: 'reaper-song' } }
  ];
  const teams = staffingPlan({ ...reaper, others: [plain] }, items);
  assert.deepEqual(
    teams.map(t => [t.kind, t.items.map(i => i.row.id)]),
    [
      ['join', ['a', 'c']],
      ['first', ['b']]
    ]
  );
  assert.equal(staffingLine(teams[0], true, words), 'REAPER Assistant joins these 2 workspaces.');
  assert.match(
    staffingLine(teams[1], true, words),
    /Ori hires Song Assistant for this Base, and it joins this workspace\. From now on it also joins songs you put on the Map/
  );
  assert.equal(
    staffingLine(teams[1], false, words),
    'No assistant joins this workspace. You can add one later.'
  );
  const blocked = staffingPlan({ plan: 'needs_model', message: 'Choose a model first.' }, [
    items[0]
  ]);
  assert.equal(blocked[0].kind, 'blocked');
  assert.equal(
    staffingLine(blocked[0], true, words),
    'No assistant joins this workspace: Choose a model first.'
  );
  assert.equal(staffingPlan({ plan: 'unreadable', message: 'x' }, [items[0]])[0].kind, 'blocked');
  assert.deepEqual(staffingPlan(reaper, []), []);
});

test('status-only changes are one explicit bulk write per status; other edits are their own write', () => {
  const plan = writePlan([
    { row: song('a', { fields_revision: 2 }), patch: { status: 'active' } },
    { row: song('b', { fields_revision: 5 }), patch: { status: 'on_hold' } },
    { row: song('c', { fields_revision: 7 }), patch: { status: 'active' } },
    { row: song('d'), patch: { status: 'active', stage: 'mixing' } }
  ]);
  assert.deepEqual(
    plan.bulk.map(b => [b.status, b.entries]),
    [
      [
        'active',
        [
          { entry_id: 'a', if_fields_revision: 2 },
          { entry_id: 'c', if_fields_revision: 7 }
        ]
      ],
      ['on_hold', [{ entry_id: 'b', if_fields_revision: 5 }]]
    ]
  );
  assert.deepEqual(
    plan.rows.map(r => r.row.id),
    ['d']
  );
  assert.deepEqual(writePlan([]), { bulk: [], rows: [] });
  // The library's bulk limit: 230 songs made active are three writes.
  const many = Array.from({ length: 230 }, (_, i) => ({
    row: song(`s${i}`),
    patch: { status: 'active' }
  }));
  assert.deepEqual(
    writePlan(many).bulk.map(b => b.entries.length),
    [100, 100, 30]
  );
});

test('the review and its button say exactly what saving does', () => {
  const changes = { selected: 2 };
  assert.equal(
    reviewSummary(changes, [1, 2], words),
    'You’ll have 2 active songs. Ori will create 2 workspaces on the Map.'
  );
  assert.equal(
    reviewSummary({ selected: 1 }, [], words),
    'You’ll have 1 active song. No workspaces will be created or removed.'
  );
  assert.equal(saveLabel([1, 2]), 'Save & create 2 workspaces');
  assert.equal(saveLabel([]), 'Save changes');
  assert.equal(
    outcomeMessage({ active: 2, created: 2, staffed: 2 }, words),
    '2 active songs · 2 workspaces created · 2 assistants joined'
  );
  assert.equal(outcomeMessage({ active: 0 }, words), '0 active songs');
  // A partial save says only what it confirmed, never the draft's total.
  assert.equal(
    outcomeMessage({ active: null, activated: 1, held: 1, created: 0 }, words),
    '1 song made active · 1 song put on hold'
  );
  assert.equal(outcomeMessage({ active: null, activated: 0 }, words), 'nothing yet');
});

test('a running save shows the review’s own lines, then the workspace and its assistant', () => {
  const lines = { fields: 'done', workspace: 'working', assistant: 'pending' };
  assert.deepEqual(
    savingSteps(
      { fields: ['Make active', 'Stage: Mixing'], creating: true, assistant: 'REAPER Assistant' },
      lines
    ),
    [
      { kind: 'fields', label: 'Make active', state: 'done' },
      { kind: 'fields', label: 'Stage: Mixing', state: 'done' },
      { kind: 'workspace', label: 'Create workspace', state: 'working' },
      { kind: 'assistant', label: 'Add REAPER Assistant', state: 'pending' }
    ]
  );
  // No assistant included: the workspace is the song's last line.
  assert.deepEqual(
    savingSteps({ fields: [], creating: true }, lines).map(step => step.label),
    ['Create workspace']
  );
  // A song put on hold keeps its workspace: nothing is done to it, so that
  // line is true from the start, and no assistant line is shown.
  const held = { fields: ['Put on hold'], keep: true, assistant: 'REAPER Assistant' };
  assert.deepEqual(
    savingSteps(held, { fields: 'working', workspace: 'pending', assistant: 'pending' }),
    [
      { kind: 'fields', label: 'Put on hold', state: 'working' },
      { kind: 'kept', label: 'Keep workspace', state: 'done' }
    ]
  );
  // Changed somewhere else: nothing of it was sent, and no line claims a tick.
  assert.deepEqual(
    savingSteps(held, { fields: 'skipped', workspace: 'skipped', assistant: 'skipped' }).map(
      step => step.state
    ),
    ['skipped', 'skipped']
  );
});

test('the count says how many workspaces are ready, never one still getting its assistant', () => {
  const step = (kind, state) => ({ kind, label: kind, state });
  const songs = [
    [step('fields', 'done'), step('workspace', 'done'), step('assistant', 'done')],
    [step('fields', 'done'), step('workspace', 'done'), step('assistant', 'working')],
    [step('workspace', 'pending'), step('assistant', 'pending')],
    // Put on hold, keeping its workspace: none is made, so it is not counted.
    [step('fields', 'done'), step('kept', 'done')]
  ];
  const tally = savingTally(songs);
  assert.deepEqual(tally, { ready: 1, total: 3, done: 3, steps: 6 });
  assert.equal(savingSummary(tally), '1 of 3 workspaces ready');
  assert.equal(savingSummary({ ready: 3, total: 3 }), '3 workspaces ready');
  assert.equal(savingSummary({ ready: 0, total: 1 }), '0 of 1 workspace ready');
  assert.equal(savingSummary(savingTally([[step('fields', 'working')]])), 'Saving your changes…');
  assert.equal(savingTitle(8), 'Creating workspaces');
  assert.equal(savingTitle(1), 'Creating workspace');
  assert.equal(savingTitle(0), 'Saving changes');
});
