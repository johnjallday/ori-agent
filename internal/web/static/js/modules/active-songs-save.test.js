// Tests for active-songs-save.js: saving "Choose active songs" through the
// library's own writes, with partial saves and retries
// (music-base-active-songs).
//   node --test internal/web/static/js/modules/active-songs-save.test.js
import test from 'node:test';
import assert from 'node:assert/strict';
import { draftChanges, staffingPlan, workspacePlan } from './active-songs-plan.js';
import { holds, newSave, runSave, saveLines } from './active-songs-save.js';

const song = (id, extra = {}) => ({
  id,
  name: id.toUpperCase(),
  status: 'unknown',
  stage: 'unknown',
  connection: 'catalog_only',
  fields_revision: 1,
  ...extra
});
let keys = 0;
const key = action => `${action}-${++keys}`;

// A library that remembers what it was sent. rows is what each song is now.
function library(rows, { bulk = () => null, sharing = () => null } = {}) {
  const calls = [];
  const now = new Map(rows.map(row => [row.id, { ...row }]));
  const client = {
    calls,
    now,
    async request(path) {
      calls.push(['GET', path]);
      const id = decodeURIComponent(path.split('/')[2]);
      if (!now.has(id)) throw Object.assign(new Error('gone'), { status: 404 });
      return { row: now.get(id), revision: 9 };
    },
    async post(path, body) {
      calls.push(['POST', path, body]);
      if (path === '/projects/fields/bulk') {
        const forced = bulk(body, calls);
        if (forced) throw forced;
        const updated = [];
        const skipped = [];
        for (const entry of body.entries) {
          const row = now.get(entry.entry_id);
          if (!row || row.fields_revision !== entry.if_fields_revision) {
            skipped.push({ entry_id: entry.entry_id, reason: 'revision_changed' });
            continue;
          }
          row.status = body.patch.status;
          row.fields_revision++;
          updated.push({ entry_id: row.id });
        }
        return { updated, skipped };
      }
      if (path === '/sharing') {
        const forced = sharing(body, calls);
        if (forced) throw forced;
        return {};
      }
      if (path.endsWith('/fields/review')) return { token: 't' };
      if (path.endsWith('/fields/commit')) {
        const id = decodeURIComponent(path.split('/')[2]);
        Object.assign(now.get(id), body.patch, {
          fields_revision: now.get(id).fields_revision + 1
        });
        return { entry_id: id };
      }
      return {};
    }
  };
  return client;
}

// runSetup as the library runs it: each song once, connected afterwards, and
// told as it goes (working, working again at its assistant, then done or failed).
function setupRecorder(client, { fail = () => null } = {}) {
  const runs = [];
  const setup = async ({ items, staffing, onProgress = () => {} }) => {
    runs.push({ ids: items.map(i => i.id), digest: staffing?.teamDigest || '' });
    const done = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const row = client.now.get(item.id);
      const failure = fail(item, runs.length);
      onProgress(item, 'working');
      // As the library does it: an assistant fails after its song is connected.
      if (failure?.stage === 'staffing') {
        const made = row.connection !== 'connected';
        row.connection = 'connected';
        const failed = { ...item, ...failure, created: made };
        onProgress(item, 'working', { stage: 'staffing' });
        onProgress(item, 'failed', failed);
        return { done, failed, remaining: items.slice(i + 1) };
      }
      if (failure) {
        const failed = { ...item, ...failure };
        onProgress(item, 'failed', failed);
        return { done, failed, remaining: items.slice(i + 1) };
      }
      const created = row.connection !== 'connected';
      row.connection = 'connected';
      if (staffing) onProgress(item, 'working', { stage: 'staffing' });
      const result = {
        ...item,
        created,
        staffing: staffing ? { state: 'joined' } : { state: 'not_requested' }
      };
      done.push(result);
      onProgress(item, 'done', result);
    }
    return { done, failed: null, remaining: [] };
  };
  return { runs, setup };
}

// One song's lines of a save, as "fields/workspace/assistant".
const lines = (state, id) => Object.values(saveLines(state, id)).join('/');

function plan(rows, selected, { create = true, setupRows, staffing, staff = true } = {}) {
  const changes = draftChanges(rows, { selected: new Set(selected), edits: new Map(), create });
  const work = workspacePlan(
    changes.make,
    setupRows ||
      changes.make.map(row => ({
        id: row.id,
        kind: 'setup',
        file: `${row.id}.rpp`,
        blueprintId: 'reaper-song'
      })),
    null
  );
  const teams = staffingPlan(
    staffing || { plan: 'join', agentName: 'REAPER Assistant', teamDigest: 'r'.repeat(64) },
    work.create
  );
  return newSave({ changes, work, teams, staff }, key);
}

test('one save: explicit status writes, then each new workspace with its team', async () => {
  const rows = [song('a'), song('b'), song('c', { status: 'active', connection: 'connected' })];
  const client = library(rows);
  const { runs, setup } = setupRecorder(client);
  const state = plan(rows, ['a', 'b']);
  const outcome = await runSave(state, { client, key, setup });
  assert.equal(outcome.complete, true);
  assert.deepEqual([outcome.active, outcome.created, outcome.staffed], [2, 2, 2]);
  const bulk = client.calls.filter(c => c[1] === '/projects/fields/bulk').map(c => c[2]);
  assert.deepEqual(
    bulk.map(b => [b.patch, b.entries.map(e => e.entry_id)]),
    [
      [{ status: 'active' }, ['a', 'b']],
      [{ status: 'on_hold' }, ['c']]
    ]
  );
  assert.deepEqual(runs, [{ ids: ['a', 'b'], digest: 'r'.repeat(64) }]);
  // The on-hold song keeps its workspace: nothing is removed.
  assert.equal(client.now.get('c').connection, 'connected');
});

test('active only, or nothing to staff: no workspace and no assistant', async () => {
  const rows = [song('a'), song('b')];
  const client = library(rows);
  const { runs, setup } = setupRecorder(client);
  const outcome = await runSave(plan(rows, ['a'], { create: false }), { client, key, setup });
  assert.equal(outcome.complete, true);
  assert.equal(outcome.created, 0);
  assert.deepEqual(runs, []);
  const unstaffed = setupRecorder(client);
  const now = [...client.now.values()].map(row => ({ ...row }));
  const off = await runSave(plan(now, ['a', 'b'], { staff: false }), {
    client,
    key,
    setup: unstaffed.setup
  });
  assert.equal(off.complete, true);
  // A song made active earlier with no workspace is a candidate too.
  assert.deepEqual(unstaffed.runs, [{ ids: ['a', 'b'], digest: '' }]);
});

test('a song changed elsewhere is reported, never written, and gets no workspace', async () => {
  const rows = [song('a'), song('b')];
  const client = library(rows);
  client.now.get('b').fields_revision = 4;
  const { runs, setup } = setupRecorder(client);
  const outcome = await runSave(plan(rows, ['a', 'b']), { client, key, setup });
  assert.equal(outcome.complete, false);
  assert.deepEqual(outcome.skipped, ['B']);
  assert.deepEqual(runs, [{ ids: ['a'], digest: 'r'.repeat(64) }]);
  assert.equal(client.now.get('b').status, 'unknown');
});

test('a lost reply is reconciled from what each song is now, then only unfinished work is sent', async () => {
  const rows = [song('a'), song('b')];
  let lose = true;
  const client = library(rows, {
    bulk: body => {
      if (!lose) return null;
      lose = false;
      // The write landed; its reply did not.
      for (const entry of body.entries) {
        const row = client.now.get(entry.entry_id);
        row.status = body.patch.status;
        row.fields_revision++;
      }
      return new TypeError('Failed to fetch');
    }
  });
  const { runs, setup } = setupRecorder(client);
  const state = plan(rows, ['a', 'b']);
  const first = await runSave(state, { client, key, setup });
  assert.equal(first.complete, false);
  assert.match(first.error, /Failed to fetch/);
  assert.deepEqual(runs, [], 'no workspace before its choice is confirmed');
  const second = await runSave(state, { client, key, setup, retry: true });
  assert.equal(second.complete, true);
  const bulks = client.calls.filter(c => c[1] === '/projects/fields/bulk');
  assert.equal(bulks.length, 1, 'the landed write is not sent again');
  assert.deepEqual(runs, [{ ids: ['a', 'b'], digest: 'r'.repeat(64) }]);
});

test('a reading between a review and its commit is reviewed again; a real change is not', async () => {
  const rows = [song('a', { status: 'active', stage: 'mixing' }), song('b', { status: 'active' })];
  const client = library(rows);
  const post = client.post;
  let raced = 0;
  client.post = async (path, body) => {
    if (path.endsWith('/fields/commit') && raced++ === 0)
      throw Object.assign(new Error('stale'), { status: 409, reason: 'stale_review' });
    return post(path, body);
  };
  const changes = draftChanges(rows, {
    selected: new Set(['a', 'b']),
    edits: new Map([
      ['a', { stage: 'mastering' }],
      ['b', { next: 'Bounce' }]
    ]),
    create: false
  });
  const state = newSave(
    { changes, work: { create: [], excluded: [] }, teams: [], staff: false },
    key
  );
  const outcome = await runSave(state, { client, key, setup: async () => ({}) });
  assert.equal(outcome.complete, true);
  assert.equal(client.now.get('a').stage, 'mastering');
  // Now the song itself moves between the review and the commit.
  const moved = library([song('c', { status: 'active' })]);
  const movedPost = moved.post;
  moved.post = async (path, body) => {
    if (path.endsWith('/fields/commit')) {
      moved.now.get('c').fields_revision = 7;
      throw Object.assign(new Error('stale'), { status: 409, reason: 'stale_review' });
    }
    return movedPost(path, body);
  };
  const edit = draftChanges([song('c', { status: 'active' })], {
    selected: new Set(['c']),
    edits: new Map([['c', { next: 'Mix' }]]),
    create: false
  });
  const result = await runSave(
    newSave({ changes: edit, work: { create: [], excluded: [] }, teams: [], staff: false }, key),
    { client: moved, key }
  );
  assert.deepEqual(result.skipped, ['C']);
});

test('a team never asked is approved once, and a lost approval is not asked again', async () => {
  const rows = [song('a')];
  let first = true;
  const client = library(rows, {
    sharing: () => {
      if (!first) return null;
      first = false;
      return new TypeError('Failed to fetch');
    }
  });
  const { runs, setup } = setupRecorder(client);
  const plain = {
    plan: 'none',
    canReviewSharing: true,
    roleLabel: 'Song Assistant',
    teamDigest: 'p'.repeat(64)
  };
  const state = plan(rows, ['a'], { staffing: plain });
  let approvedNow = false;
  const loadPlan = async () =>
    approvedNow
      ? { plan: 'create', teamDigest: 'p'.repeat(64), others: [] }
      : { plan: 'none', others: [] };
  const lost = await runSave(state, { client, key, setup, loadPlan });
  assert.equal(lost.complete, false);
  assert.deepEqual(runs, []);
  approvedNow = true; // it had landed
  const retried = await runSave(state, { client, key, setup, loadPlan, retry: true });
  assert.equal(retried.complete, true);
  const approvals = client.calls.filter(c => c[1] === '/sharing');
  assert.equal(approvals.length, 2);
  assert.equal(approvals[0][2].request_id, approvals[1][2].request_id, 'one approval, one key');
  assert.equal(approvals[0][2].first_approval, true);
  assert.deepEqual(runs, [{ ids: ['a'], digest: 'p'.repeat(64) }]);
});

test('a race in a workspace commit reruns from that song; a failed assistant is retried alone', async () => {
  const rows = [song('a'), song('b'), song('c')];
  const client = library(rows);
  const { runs, setup } = setupRecorder(client, {
    fail: (item, run) => {
      if (run === 1 && item.id === 'b')
        return { stage: 'connection', reason: 'stale_review', message: 'stale' };
      if (run === 2 && item.id === 'c')
        return { stage: 'staffing', reason: 'needs_model', message: 'no model' };
      return null;
    }
  });
  const state = plan(rows, ['a', 'b', 'c']);
  const outcome = await runSave(state, { client, key, setup });
  assert.deepEqual(
    runs.map(r => r.ids),
    [
      ['a', 'b', 'c'],
      ['b', 'c']
    ]
  );
  assert.equal(outcome.complete, false);
  assert.deepEqual(
    outcome.failed.map(f => [f.item.id, f.item.stage]),
    [['c', 'staffing']]
  );
  const retried = await runSave(state, { client, key, setup, retry: true });
  assert.equal(retried.complete, true);
  assert.deepEqual(runs.at(-1).ids, ['c'], 'only the unfinished song');
  assert.equal(retried.created, 3, 'each workspace counted once, none made twice');
  assert.equal(retried.staffed, 3);
});

test('a status write raced by a reading is retried on the library’s own conflict reply', async () => {
  const rows = [song('a')];
  let raced = 0;
  const client = library(rows, {
    bulk: () =>
      raced++ === 0
        ? Object.assign(new Error('Project library changed'), {
            status: 409,
            reason: 'stale_review'
          })
        : null
  });
  const { setup } = setupRecorder(client);
  const outcome = await runSave(plan(rows, ['a'], { create: false }), { client, key, setup });
  assert.equal(outcome.complete, true);
  const bulks = client.calls.filter(c => c[1] === '/projects/fields/bulk');
  assert.equal(bulks.length, 2);
  assert.equal(
    bulks[0][2].idempotency_key,
    bulks[1][2].idempotency_key,
    'the same request, replayed'
  );
});

test('a song that cannot be read on retry stays unfinished, never "changed elsewhere"', async () => {
  const rows = [song('a'), song('b')];
  let down = true;
  const client = library(rows, {
    bulk: () => (down ? new TypeError('Failed to fetch') : null)
  });
  const request = client.request;
  client.request = async path => {
    if (down) throw new TypeError('Failed to fetch');
    return request(path);
  };
  const { runs, setup } = setupRecorder(client);
  const state = plan(rows, ['a', 'b'], { create: false });
  const first = await runSave(state, { client, key, setup });
  assert.equal(first.complete, false);
  const still = await runSave(state, { client, key, setup, retry: true });
  assert.deepEqual([still.complete, still.skipped, still.unsaved], [false, [], ['A', 'B']]);
  assert.equal(still.active, null, 'no total is claimed while anything is unfinished');
  assert.match(still.error, /Failed to fetch/);
  down = false;
  const done = await runSave(state, { client, key, setup, retry: true });
  assert.equal(done.complete, true);
  assert.equal(done.active, 2);
  assert.deepEqual(runs, []);
});

test('after a reconcile leaves fewer songs, the smaller write gets its own key', async () => {
  const rows = [song('a'), song('b')];
  let lose = true;
  const client = library(rows, {
    bulk: body => {
      if (!lose) return null;
      lose = false;
      // Only song a landed; the reply was lost.
      const a = client.now.get('a');
      a.status = body.patch.status;
      a.fields_revision++;
      return new TypeError('Failed to fetch');
    }
  });
  const { setup } = setupRecorder(client);
  const state = plan(rows, ['a', 'b'], { create: false });
  await runSave(state, { client, key, setup });
  const done = await runSave(state, { client, key, setup, retry: true });
  assert.equal(done.complete, true);
  const bulks = client.calls.filter(c => c[1] === '/projects/fields/bulk').map(c => c[2]);
  assert.deepEqual(
    bulks.map(b => b.entries.map(e => e.entry_id)),
    [['a', 'b'], ['b']]
  );
  assert.notEqual(bulks[0].idempotency_key, bulks[1].idempotency_key);
});

test('a partial result counts only what this save confirmed', async () => {
  const rows = [song('a'), song('b', { status: 'active' })];
  const client = library(rows);
  client.now.get('a').fields_revision = 9; // changed elsewhere
  const { setup } = setupRecorder(client);
  const outcome = await runSave(plan(rows, ['a'], { create: false }), { client, key, setup });
  assert.equal(outcome.complete, false);
  assert.deepEqual([outcome.active, outcome.activated, outcome.held], [null, 0, 1]);
  assert.deepEqual(outcome.skipped, ['A']);
});

test('a save tells where each song stands as it happens', async () => {
  const rows = [song('a'), song('b'), song('c', { status: 'active', connection: 'connected' })];
  const client = library(rows);
  const { setup } = setupRecorder(client);
  const state = plan(rows, ['a', 'b']);
  assert.equal(lines(state, 'a'), 'pending/pending/pending');
  const told = [];
  const outcome = await runSave(state, {
    client,
    key,
    setup,
    onProgress: id => told.push(`${id} ${lines(state, id)}`)
  });
  assert.equal(outcome.complete, true);
  assert.deepEqual(told, [
    // The choices first, in the library's own writes.
    'a working/pending/pending',
    'b working/pending/pending',
    'a done/pending/pending',
    'b done/pending/pending',
    'c working/pending/pending',
    'c done/pending/pending',
    // Then one song at a time: its workspace, then its assistant.
    'a done/working/pending',
    'a done/done/working',
    'a done/done/done',
    'b done/working/pending',
    'b done/done/working',
    'b done/done/done'
  ]);
});

test('with no assistant included, a song is through once its workspace is made', async () => {
  const rows = [song('a')];
  const client = library(rows);
  const { setup } = setupRecorder(client);
  const state = plan(rows, ['a'], { staff: false });
  const told = [];
  await runSave(state, {
    client,
    key,
    setup,
    onProgress: id => told.push(saveLines(state, id).workspace)
  });
  assert.deepEqual(told, ['pending', 'pending', 'working', 'done']);
});

test('a retry starts each unfinished song from what is confirmed about it', async () => {
  const rows = [song('a'), song('b'), song('c'), song('d')];
  const client = library(rows);
  client.now.get('d').fields_revision = 4; // changed elsewhere
  const { setup } = setupRecorder(client, {
    fail: (item, run) =>
      run === 1 && item.id === 'b'
        ? { stage: 'staffing', reason: 'needs_model', message: 'no model' }
        : null
  });
  const state = plan(rows, ['a', 'b', 'c', 'd']);
  const first = await runSave(state, { client, key, setup });
  assert.equal(first.complete, false);
  assert.deepEqual(
    ['a', 'b', 'c', 'd'].map(id => lines(state, id)),
    [
      'done/done/done',
      // Its workspace is on the Map; only its assistant stopped.
      'done/done/failed',
      'done/pending/pending',
      'skipped/skipped/skipped'
    ]
  );
  const told = [];
  await runSave(state, {
    client,
    key,
    setup,
    retry: true,
    onProgress: id => told.push(id ? `${id} ${lines(state, id)}` : 'every song')
  });
  assert.deepEqual(told, [
    'every song',
    // b's workspace is never shown being made a second time.
    'b done/done/working',
    'b done/done/done',
    'c done/working/pending',
    'c done/done/working',
    'c done/done/done'
  ]);
  assert.equal(lines(state, 'd'), 'skipped/skipped/skipped');
});

test('a workspace that fails is shown stopped, then working again when it is rerun', async () => {
  const rows = [song('a')];
  const client = library(rows);
  const { setup } = setupRecorder(client, {
    fail: (item, run) =>
      run === 1 ? { stage: 'connection', reason: 'stale_review', message: 'stale' } : null
  });
  const state = plan(rows, ['a']);
  const told = [];
  const outcome = await runSave(state, {
    client,
    key,
    setup,
    onProgress: id => told.push(lines(state, id))
  });
  assert.equal(outcome.complete, true);
  assert.deepEqual(told.slice(2), [
    'done/working/pending',
    'done/failed/pending',
    'done/working/pending',
    'done/done/working',
    'done/done/done'
  ]);
});

test('holds compares every reviewed value, clears included', () => {
  assert.equal(
    holds({ status: 'active', stage: 'unknown' }, { status: 'active', stage: '' }),
    true
  );
  assert.equal(holds({ priority: 2 }, { clear_priority: true }), false);
  assert.equal(holds({}, { clear_priority: true }), true);
  assert.equal(holds({ next_action: 'Mix' }, { next_action: 'Master' }), false);
});
