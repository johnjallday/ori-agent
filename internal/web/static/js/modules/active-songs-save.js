// active-songs-save.js — saving "Choose active songs" (music-base-active-songs):
// the field writes, then each team's workspaces, then what was confirmed. No
// DOM; the client is the library client (library-setup.js createLibraryClient).
//
// Every write names the songs it was reviewed with and the fields_revision each
// showed. A song that changed meanwhile is reported, never written. A retry
// first reads what each song is now (a lost reply may have landed) and then
// sends only what is unfinished: a bulk key and a staffing request id are kept,
// runSetup skips a song already on the Map, and a first approval that already
// landed is not asked for again.
//
// While it runs, a save keeps where each song stands (state.steps) and tells
// onProgress at every change, so the dialog can show each song being saved,
// getting its workspace and getting its assistant as it happens (saveLines).
import { writePlan } from './active-songs-plan.js';
import { loadStaffingPlan, runSetup } from './library-setup.js';

const RETRIES = 3;
const defaultKey = action => `library-active-songs-${action}-${globalThis.crypto.randomUUID()}`;
const entryPath = id => `/projects/${encodeURIComponent(id)}`;

// Where a song stands, in the order a save does things: its choice is written
// (saving, saved), its workspace is made (creating, made), then its assistant
// joins (staffing, done). A song with less to do skips the steps it has not.
const STEPS = ['waiting', 'saving', 'saved', 'creating', 'made', 'staffing', 'done'];

/**
 * newSave is one press of Save: the reviewed changes, the songs that get a
 * workspace grouped by team (staffingPlan), whether assistants are included,
 * and whether the Base's set-up card ends with it.
 */
export function newSave({ changes, work, teams, staff, dismissSetup = false }, key = defaultKey) {
  const fields = writePlan(changes.patches);
  return {
    selected: changes.selected,
    staff: Boolean(staff),
    bulk: fields.bulk.map(group => ({
      ...group,
      key: key('bulk'),
      done: new Set(),
      skipped: new Map()
    })),
    rows: fields.rows.map(item => ({ ...item, key: '', done: false, error: '' })),
    teams: teams.map(team => ({
      kind: team.kind,
      plan: team.plan,
      name: team.name,
      approved: team.kind !== 'first',
      approvalKey: key('sharing'),
      items: team.items.map(item => ({
        id: item.row.id,
        name: item.row.name,
        file: item.setup.file
      })),
      done: [],
      failed: null,
      remaining: [],
      // Songs whose workspace this save made, including one whose assistant
      // then failed: a retry finds it on the Map and makes nothing.
      created: new Set(),
      started: false
    })),
    excluded: work.excluded,
    dismissSetup,
    // Every song the save names, by id: { at, failed, skipped } (saveLines).
    steps: new Map(
      [
        ...changes.patches.map(item => item.row.id),
        ...teams.flatMap(team => team.items.map(item => item.row.id))
      ].map(id => [id, { at: 'waiting' }])
    ),
    error: ''
  };
}

const SKIPPED = { skipped: true };

async function writeBulk(client, group, key, mark) {
  const entries = group.entries.filter(
    e => !group.done.has(e.entry_id) && !group.skipped.has(e.entry_id)
  );
  if (!entries.length) return;
  // A key names one exact request: after a reconcile leaves fewer songs to
  // send, the smaller request gets a key of its own.
  const signature = JSON.stringify(entries);
  if (group.sent && group.sent !== signature) group.key = key('bulk');
  group.sent = signature;
  for (const entry of entries) mark(entry.entry_id, 'saving');
  for (let attempt = 1; ; attempt++) {
    try {
      const answer = await client.post('/projects/fields/bulk', {
        entries,
        patch: { status: group.status },
        idempotency_key: group.key
      });
      for (const updated of answer?.updated || []) {
        group.done.add(updated.entry_id);
        mark(updated.entry_id, 'saved');
      }
      for (const skipped of answer?.skipped || []) {
        group.skipped.set(skipped.entry_id, skipped.reason);
        mark(skipped.entry_id, 'waiting', SKIPPED);
      }
      return;
    } catch (error) {
      // Another library write (a reading) raced this one; the library answers
      // a conflict as `stale_review`. The same key either replays what
      // landed or applies once; each song's own revision still guards it.
      const raced = error?.status === 409 && (!error.reason || error.reason === 'stale_review');
      if (raced && attempt < RETRIES) continue;
      throw error;
    }
  }
}

async function writeRow(client, item, key, mark) {
  if (item.done || item.error) return;
  const path = entryPath(item.row.id) + '/fields';
  const body = { if_fields_revision: item.row.fields_revision, patch: item.patch };
  mark(item.row.id, 'saving');
  for (let attempt = 1; ; attempt++) {
    try {
      const reviewed = await client.post(`${path}/review`, body);
      item.key ||= key('fields');
      await client.post(`${path}/commit`, {
        ...body,
        review_token: reviewed.token,
        confirm: true,
        idempotency_key: item.key
      });
      item.done = true;
      mark(item.row.id, 'saved');
      return;
    } catch (error) {
      // A reading moved the library between the review and the commit. The
      // song did not change, so review it again; any other refusal stands.
      if (error?.reason !== 'stale_review' || attempt >= RETRIES) throw error;
      const detail = await client.request(entryPath(item.row.id));
      if (Number(detail?.row?.fields_revision) !== Number(item.row.fields_revision)) {
        item.error = 'changed';
        mark(item.row.id, 'waiting', SKIPPED);
        return;
      }
      item.key = '';
    }
  }
}

// The first approval of a team never asked, for exactly the team reviewed.
async function approve(client, team, loadPlan) {
  try {
    await client.post('/sharing', {
      request_id: team.approvalKey,
      enabled: true,
      first_approval: true,
      team_digest: team.plan.teamDigest
    });
  } catch (error) {
    // A refusal after a lost reply: the team as it is now says whether the
    // approval landed.
    const now = await loadPlan(client);
    const same = [now, ...(now?.others || [])].find(
      plan => plan?.teamDigest === team.plan.teamDigest
    );
    if (!same || !['join', 'create'].includes(same.plan)) throw error;
  }
  team.approved = true;
}

async function runTeam(client, state, team, { key, shouldContinue, setup, loadPlan, mark }) {
  const queue = team.started ? [team.failed, ...team.remaining].filter(Boolean) : team.items;
  if (!queue.length) return;
  let digest = '';
  if (state.staff && team.kind !== 'blocked') {
    if (!team.approved) await approve(client, team, loadPlan);
    digest = team.plan.teamDigest;
  }
  // A song is at its workspace until the run says its assistant is next.
  const stepOf = stage => (stage === 'staffing' ? 'staffing' : 'creating');
  let left = queue;
  for (let attempt = 1; left.length && attempt <= RETRIES; attempt++) {
    team.started = true;
    const run = await setup({
      client,
      items: left,
      staffing: digest ? { teamDigest: digest } : null,
      shouldContinue,
      operationKey: key,
      onProgress: (item, status, detail) => {
        const at = stepOf(detail?.stage);
        const now = state.steps.get(item.id);
        if (status === 'done') mark(item.id, 'done');
        else if (status === 'failed') mark(item.id, at, { failed: true });
        // Each song starts as "working" before it is read: one whose workspace
        // is already made is never shown making it again.
        else if (now?.failed || STEPS.indexOf(at) > STEPS.indexOf(now?.at)) mark(item.id, at);
      }
    });
    team.done.push(...run.done);
    team.failed = run.failed;
    team.remaining = run.remaining;
    // Whatever was told meanwhile, the run's own result is what stands.
    for (const item of run.done) mark(item.id, 'done');
    if (run.failed) mark(run.failed.id, stepOf(run.failed.stage), { failed: true });
    for (const item of [...run.done, run.failed]) if (item?.created) team.created.add(item.id);
    // A reading between an activation's review and its commit: read again and,
    // still not on the Map, tried again. Anything else stops.
    if (!(run.failed?.stage === 'connection' && run.failed.reason === 'stale_review')) break;
    left = [run.failed, ...run.remaining];
  }
}

// What each song is now decides whether a write whose reply was lost landed.
// A song as it is now: its row, null when it is gone, or undefined when it
// could not be read (unknown: its write stays unfinished, to try again).
async function readNow(client, id) {
  try {
    return (await client.request(entryPath(id)))?.row || null;
  } catch (error) {
    return error?.status === 404 ? null : undefined;
  }
}

async function reconcile(client, state, mark) {
  for (const group of state.bulk) {
    for (const row of group.rows) {
      if (group.done.has(row.id) || group.skipped.has(row.id)) continue;
      const now = await readNow(client, row.id);
      if (now === undefined) continue;
      if (now?.status === group.status) group.done.add(row.id);
      else if (!now) group.skipped.set(row.id, 'not_found');
      else if (Number(now.fields_revision) !== Number(row.fields_revision))
        group.skipped.set(row.id, 'revision_changed');
      if (group.done.has(row.id)) mark(row.id, 'saved');
      else if (group.skipped.has(row.id)) mark(row.id, 'waiting', SKIPPED);
    }
  }
  for (const item of state.rows) {
    if (item.done || item.error) continue;
    const now = await readNow(client, item.row.id);
    if (now === undefined) continue;
    if (!now) {
      item.error = 'not_found';
      mark(item.row.id, 'waiting', SKIPPED);
      continue;
    }
    if (Number(now.fields_revision) === Number(item.row.fields_revision)) continue;
    item.done = holds(now, item.patch);
    if (!item.done) item.error = 'changed';
    mark(item.row.id, item.done ? 'saved' : 'waiting', item.done ? {} : SKIPPED);
  }
}

// A new run starts each unfinished song from what is confirmed about it: a
// write that never answered is waiting again, a workspace that failed is still
// to make, and a song whose assistant failed keeps the workspace it has.
function rewind(state) {
  const back = { saving: 'waiting', creating: 'saved', staffing: 'made' };
  let moved = false;
  for (const [id, step] of state.steps) {
    if (!back[step.at] || step.skipped) continue;
    state.steps.set(id, { at: back[step.at] });
    moved = true;
  }
  return moved;
}

/**
 * saveLines is where one song of a save stands, line by line: `fields` (its
 * choice and details), `workspace` and `assistant`, each 'pending', 'working',
 * 'done', 'failed' or 'skipped' (it changed somewhere else, so nothing of it
 * was sent). Whoever shows the save draws only the lines a song has.
 */
export function saveLines(state, id) {
  const step = state?.steps?.get(id) || { at: 'waiting' };
  if (step.skipped) return { fields: 'skipped', workspace: 'skipped', assistant: 'skipped' };
  const rank = STEPS.indexOf(step.at);
  const line = (from, to) => {
    if (rank < STEPS.indexOf(from)) return 'pending';
    if (rank >= STEPS.indexOf(to)) return 'done';
    return step.failed ? 'failed' : 'working';
  };
  return {
    fields: line('saving', 'saved'),
    workspace: line('creating', 'made'),
    assistant: line('staffing', 'done')
  };
}

/** holds says a song now carries every value a patch was reviewed with. */
export function holds(row, patch) {
  const stage = row.stage === 'unknown' ? '' : row.stage || '';
  return (
    (!('status' in patch) || row.status === patch.status) &&
    (!('stage' in patch) || stage === patch.stage) &&
    (!('next_action' in patch) || (row.next_action || '') === patch.next_action) &&
    (!('priority' in patch) || row.priority === patch.priority) &&
    (!patch.clear_priority || row.priority === undefined || row.priority === null)
  );
}

/**
 * runSave sends what state still needs. retry first reconciles lost replies.
 * Workspaces are only made for songs whose choice is saved (or needed none).
 * onProgress(id) is told each time a song moves on; saveLines(state, id) says
 * where it stands then. With no id, every song may have moved (a retry starts).
 */
export async function runSave(
  state,
  {
    client,
    retry = false,
    shouldContinue = () => true,
    key = defaultKey,
    setup = runSetup,
    loadPlan = loadStaffingPlan,
    onProgress = () => {}
  }
) {
  state.error = '';
  const mark = (id, at, flags = {}) => {
    const now = state.steps.get(id);
    const same =
      now?.at === at &&
      Boolean(now.failed) === Boolean(flags.failed) &&
      Boolean(now.skipped) === Boolean(flags.skipped);
    if (same) return;
    state.steps.set(id, { at, ...flags });
    onProgress(id);
  };
  try {
    if (rewind(state)) onProgress();
    if (retry) await reconcile(client, state, mark);
    for (const group of state.bulk) await writeBulk(client, group, key, mark);
    for (const item of state.rows) await writeRow(client, item, key, mark);
    const unsaved = new Set([
      ...state.bulk.flatMap(g => g.rows.filter(r => !g.done.has(r.id)).map(r => r.id)),
      ...state.rows.filter(i => !i.done).map(i => i.row.id)
    ]);
    for (const team of state.teams) {
      if (!team.started) team.items = team.items.filter(item => !unsaved.has(item.id));
      await runTeam(client, state, team, { key, shouldContinue, setup, loadPlan, mark });
    }
    if (state.dismissSetup) {
      // The set-up's Map card has done its part once songs are chosen.
      await client.post('/base-setup/dismiss', {}).catch(() => {});
      state.dismissSetup = false;
    }
  } catch (error) {
    state.error = error?.message || 'A save could not be confirmed.';
  }
  return summarizeSave(state);
}

/**
 * summarizeSave is what is confirmed and what is not. complete only when every
 * reviewed write is confirmed and nothing is left.
 */
export function summarizeSave(state) {
  const unsaved = [];
  const skipped = [];
  for (const group of state.bulk)
    for (const row of group.rows) {
      if (group.skipped.has(row.id)) skipped.push(row.name);
      else if (!group.done.has(row.id)) unsaved.push(row.name);
    }
  for (const item of state.rows) {
    if (item.error) skipped.push(item.row.name);
    else if (!item.done) unsaved.push(item.row.name);
  }
  let created = 0;
  let staffed = 0;
  const failed = [];
  for (const team of state.teams) {
    created += team.created.size;
    staffed += team.done.filter(
      d => d.staffing?.state && d.staffing.state !== 'not_requested'
    ).length;
    if (team.failed) failed.push({ item: team.failed });
    for (const item of team.remaining) failed.push({ item, waiting: true });
    if (!team.started) for (const item of team.items) failed.push({ item, waiting: true });
  }
  // Only what was confirmed: the songs made active and put on hold by this
  // save. The total of active songs is said only once everything landed.
  let activated = 0;
  let held = 0;
  const count = (status, n) => {
    if (status === 'active') activated += n;
    if (status === 'on_hold') held += n;
  };
  for (const group of state.bulk) count(group.status, group.done.size);
  for (const item of state.rows) if (item.done) count(item.patch.status, 1);
  const complete = !unsaved.length && !skipped.length && !failed.length && !state.error;
  return {
    complete,
    active: complete ? state.selected : null,
    activated,
    held,
    created,
    staffed,
    unsaved,
    skipped,
    failed,
    error: state.error
  };
}
