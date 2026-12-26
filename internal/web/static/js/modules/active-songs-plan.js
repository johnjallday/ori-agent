// active-songs-plan.js — what "Choose active songs" changes, as pure functions
// (music-base-active-songs). The picker keeps each song as the row it showed:
// its entry ID and the fields_revision it was read at. Nothing here reads or
// writes; home-active-songs.js does, from these plans.
//
// Never widened: a plan names only songs the person saw and changed, never
// "every song" or a server-side filter. A song's details (tempo, length,
// tracks) can change while the picker is open without changing the plan; a
// changed fields_revision is a changed choice (rowChanged).
import { fieldChanges } from './home-manager-review.js';
import { lowerNoun } from './library-open.js';
import { SETUP_KINDS, plainSetupReason } from './library-setup.js';

const count = n => (Number.isInteger(n) && n > 0 ? n : 0);
const many = (n, one, other = one + 's') => `${n} ${n === 1 ? one : other}`;

export const onMap = row => row?.connection === 'connected';

/** Songs active now first, then the rest in the list's own order. Stable. */
export function pickerOrder(rows) {
  const list = Array.isArray(rows) ? rows.filter(row => row && row.id) : [];
  return [
    ...list.filter(row => row.status === 'active'),
    ...list.filter(row => row.status !== 'active')
  ];
}

/** The short word a picker row shows beside its name. */
export function rowHint(row) {
  if (onMap(row)) return 'On the Map';
  if (row?.status === 'active') return 'Active';
  if (row?.status === 'on_hold') return 'On hold';
  return '';
}

/**
 * rowChanged says a fresh read of a song is a changed choice, not a details
 * refresh: its fields moved (status, stage, priority, next action), it went on
 * or off the Map, its project moved, or it is gone. Facts alone never count.
 */
export function rowChanged(before, after) {
  if (!after || after.id !== before?.id) return true;
  return (
    Number(after.fields_revision) !== Number(before.fields_revision) ||
    onMap(after) !== onMap(before) ||
    after.project_location?.root_id !== before.project_location?.root_id ||
    after.project_location?.relative_path !== before.project_location?.relative_path
  );
}

// The values a song is saved with: the person's edits over what it showed.
function values(row, draft) {
  const edit = draft.edits?.get?.(row.id) || {};
  return {
    active: draft.selected.has(row.id),
    stage: edit.stage ?? (row.stage && row.stage !== 'unknown' ? row.stage : ''),
    priority: edit.priority ?? String(row.priority ?? ''),
    next: edit.next ?? (row.next_action || '')
  };
}

/**
 * draftChanges is the draft against the rows it was made from: each song's
 * field patch (status folded in), the songs made active or put on hold, the
 * selected songs with no workspace (candidates) and the ones that get one now
 * (make, only with "Create workspaces" on). changed is false when Review has
 * nothing to show.
 */
export function draftChanges(rows, draft) {
  const patches = [];
  const added = [];
  const held = [];
  const candidates = [];
  const mapped = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const patch = fieldChanges(row, values(row, draft));
    if (Object.keys(patch).length) patches.push({ row, patch });
    if (patch.status === 'active') added.push(row);
    if (patch.status === 'on_hold') held.push(row);
    if (draft.selected.has(row.id)) (onMap(row) ? mapped : candidates).push(row);
  }
  const make = draft.create ? candidates : [];
  return {
    patches,
    added,
    held,
    candidates,
    make,
    mapped,
    selected: draft.selected.size,
    changed: patches.length > 0 || make.length > 0
  };
}

/** The "Create workspaces" option's words, or null when no selection needs one. */
export function createOption(changes, words) {
  const n = changes.candidates.length;
  if (!n) return null;
  const existing = changes.mapped.length;
  const noun = lowerNoun(words, { plural: n !== 1 });
  return {
    label: existing
      ? `Create ${many(n, 'new workspace')}`
      : n === 1
        ? `Create a workspace for this ${noun}`
        : `Create workspaces for these ${noun}`,
    on: existing
      ? `${existing} already on the Map. Their workspaces stay as they are.`
      : n === 1
        ? `This ${noun} gets its own space on the Map.`
        : `Each ${lowerNoun(words)} gets its own space on the Map.`,
    off: 'Only your active list changes. You can add workspaces later from the Map.'
  };
}

/**
 * exclusion is why a selected song gets no workspace from this review, in one
 * sentence, or '' when it can have one. Its file, its tools and its folder are
 * each their own decision, made where they always are.
 */
export function exclusion(setupRow, words) {
  const noun = lowerNoun(words);
  switch (setupRow?.kind) {
    case SETUP_KINDS.SETUP:
    case SETUP_KINDS.CONNECTED:
      return '';
    case SETUP_KINDS.FILE_CHOICE:
      return `It has project files from more than one app. Choose its file from Songs to give this ${noun} a workspace.`;
    default: {
      const tools = String(setupRow?.integration?.display_name || '').trim();
      if (tools)
        return `${tools} isn’t installed. Install it from Songs to give this ${noun} a workspace.`;
      return plainSetupReason(setupRow?.state, setupRow?.reason);
    }
  }
}

/**
 * workspacePlan splits the selected songs that would get a workspace by what
 * their fresh setup read says: the ones it creates (in the person's order),
 * the ones already on the Map now, and the ones left out with their reason.
 */
export function workspacePlan(make, setupRows, words) {
  const byID = new Map((Array.isArray(setupRows) ? setupRows : []).map(row => [row.id, row]));
  const create = [];
  const already = [];
  const excluded = [];
  for (const row of make) {
    const setup = byID.get(row.id);
    if (!setup) {
      excluded.push({ row, reason: `This ${lowerNoun(words)} could not be read again.` });
      continue;
    }
    if (setup.kind === SETUP_KINDS.CONNECTED) already.push({ row, setup });
    else if (setup.kind === SETUP_KINDS.SETUP) create.push({ row, setup });
    else excluded.push({ row, setup, reason: exclusion(setup, words) });
  }
  return { create, already, excluded };
}

/**
 * staffingPlan is who joins the new workspaces, one entry per team in the
 * order the press runs them: the Base's team first, then each other team its
 * songs belong to. kind is join (the assistant exists), create (approved, the
 * first song hires it), first (never asked: this review is the approval, and
 * it also joins songs put on the Map later) or blocked (no assistant, and why).
 */
export function staffingPlan(plan, items) {
  if (!items.length || !plan || plan.plan === 'unreadable') {
    return items.length
      ? [
          {
            kind: 'blocked',
            plan: null,
            items,
            name: '',
            reason: plan?.message || 'Whether an assistant can join could not be read.'
          }
        ]
      : [];
  }
  // A song's team is the other team that names its blueprint, else the Base's.
  const others = (Array.isArray(plan.others) ? plan.others : []).filter(o => o?.blueprintId);
  const teamOf = item =>
    others.find(o => o.blueprintId === String(item.setup?.blueprintId || '')) || plan;
  const entry = team => {
    const members = items.filter(item => teamOf(item) === team);
    const name = team.agentName || team.roleLabel || 'Assistant';
    const first = Boolean(team.canReviewSharing && team.teamDigest && team.roleLabel);
    const kind = first
      ? 'first'
      : team.plan === 'join' && team.teamDigest
        ? 'join'
        : team.plan === 'create' && team.teamDigest
          ? 'create'
          : 'blocked';
    return {
      kind,
      plan: team,
      items: members,
      name,
      reason: kind === 'blocked' ? team.message || 'This assistant is not available here.' : ''
    };
  };
  return [plan, ...others].map(entry).filter(team => team.items.length);
}

/** One sentence per team for the review. on is "Include assistants". */
export function staffingLine(team, on, words) {
  const n = team.items.length;
  const these = n === 1 ? 'this workspace' : `these ${n} workspaces`;
  const songs = lowerNoun(words, { plural: true });
  if (team.kind === 'blocked') return `No assistant joins ${these}: ${team.reason}`;
  if (!on) return `No assistant joins ${these}. You can add one later.`;
  switch (team.kind) {
    case 'join':
      return `${team.name} joins ${these}.`;
    case 'create':
      return `Ori hires ${team.name} for this Base, and it joins ${these}.`;
    default:
      return `Ori hires ${team.name} for this Base, and it joins ${these}. From now on it also joins ${songs} you put on the Map from this Base. Turn that off in Team and settings.`;
  }
}

/**
 * writePlan batches the field writes. A song whose only change is its status
 * goes in one explicit bulk write per status; a song with other edits is its
 * own reviewed write, status included. No entry is ever added here.
 */
export function writePlan(patches) {
  const bulk = new Map();
  const rows = [];
  for (const { row, patch } of patches) {
    const keys = Object.keys(patch);
    if (keys.length === 1 && keys[0] === 'status') {
      if (!bulk.has(patch.status)) bulk.set(patch.status, []);
      bulk.get(patch.status).push(row);
    } else rows.push({ row, patch });
  }
  // The library takes at most BULK_LIMIT songs in one bulk write.
  const groups = [];
  for (const [status, list] of bulk) {
    for (let at = 0; at < list.length; at += BULK_LIMIT) {
      const part = list.slice(at, at + BULK_LIMIT);
      groups.push({
        status,
        rows: part,
        entries: part.map(row => ({ entry_id: row.id, if_fields_revision: row.fields_revision }))
      });
    }
  }
  return { bulk: groups, rows };
}

export const BULK_LIMIT = 100;

/**
 * detailChanges words a song's edits for the review, one short line each:
 * "Stage: Recording", "Priority: 5", "Next action: Compare takes", or the
 * cleared value as "None". Status is the review's own line. Pure.
 */
export function detailChanges(patch, stages = []) {
  const lines = [];
  if (!patch) return lines;
  if ('stage' in patch)
    lines.push(`Stage: ${stages.find(s => s.id === patch.stage)?.label || patch.stage || 'None'}`);
  if ('priority' in patch) lines.push(`Priority: ${patch.priority}`);
  if (patch.clear_priority) lines.push('Priority: None');
  if ('next_action' in patch) lines.push(`Next action: ${patch.next_action || 'None'}`);
  return lines;
}

/**
 * failureWords is why one write was not confirmed, in a person's words: a
 * reply that never came back is said so (Try again reads first), never a
 * browser's "Failed to fetch". Pure.
 */
export function failureWords(message) {
  const text = String(message || '').trim();
  if (!text || /failed to fetch|networkerror|load failed|network request failed/i.test(text))
    return 'no reply came back, so it may have been saved';
  return text;
}

/** The review's opening sentence. */
export function reviewSummary(changes, create, words) {
  const active = count(changes.selected);
  const noun = lowerNoun(words, { plural: active !== 1 });
  const lead = `You’ll have ${active} active ${noun}.`;
  const made = create.length
    ? `Ori will create ${many(create.length, 'workspace')} on the Map.`
    : 'No workspaces will be created or removed.';
  return `${lead} ${made}`;
}

/** What Save says it will do, on its own button. */
export function saveLabel(create) {
  return create.length ? `Save & create ${many(create.length, 'workspace')}` : 'Save changes';
}

/** The heading over a save while it runs. workspaces is how many it makes. */
export function savingTitle(workspaces) {
  if (!count(workspaces)) return 'Saving changes';
  return workspaces === 1 ? 'Creating workspace' : 'Creating workspaces';
}

/**
 * savingSteps is one song's lines while a save runs: the review's own lines
 * (`fields`, as worded there), then its workspace and the assistant that joins
 * it, each with where it stands (active-songs-save.js saveLines). A song that
 * gets no workspace has only its own lines; one that keeps the workspace it
 * has (`keep`) says so as done from the start, since nothing is done to it.
 */
export function savingSteps(
  { fields = [], keep = false, creating = false, assistant = '' },
  lines
) {
  const steps = fields.map(label => ({ kind: 'fields', label, state: lines.fields }));
  if (creating)
    steps.push({ kind: 'workspace', label: 'Create workspace', state: lines.workspace });
  else if (keep)
    steps.push({
      kind: 'kept',
      label: 'Keep workspace',
      state: lines.fields === 'skipped' ? 'skipped' : 'done'
    });
  if (creating && assistant)
    steps.push({ kind: 'assistant', label: `Add ${assistant}`, state: lines.assistant });
  return steps;
}

/** A step that makes something: a workspace, or the assistant joining it. */
export const makingStep = step => step.kind === 'workspace' || step.kind === 'assistant';

/**
 * savingTally counts a running save from every song's steps: `total`
 * workspaces to make, `ready` of them with nothing left to do, and the steps
 * `done` out of `steps` (workspaces and assistants) for a bar.
 */
export function savingTally(songs) {
  const tally = { ready: 0, total: 0, done: 0, steps: 0 };
  for (const all of songs) {
    const steps = all.filter(makingStep);
    if (!steps.length) continue;
    const done = steps.filter(step => step.state === 'done').length;
    tally.total++;
    tally.steps += steps.length;
    tally.done += done;
    if (done === steps.length) tally.ready++;
  }
  return tally;
}

/** The line that counts a running save: workspaces ready of those it makes. */
export function savingSummary({ ready, total }) {
  if (!count(total)) return 'Saving your changes…';
  if (ready >= total) return `${many(total, 'workspace')} ready`;
  return `${count(ready)} of ${many(total, 'workspace')} ready`;
}

/** A step's state in words, for someone who cannot see its mark. */
export const STEP_WORDS = Object.freeze({
  pending: 'waiting',
  working: 'in progress',
  done: 'done',
  failed: 'stopped',
  skipped: 'not changed'
});

/**
 * outcomeMessage is the one line after a save: what was confirmed, and what was
 * not, never more than happened.
 */
export function outcomeMessage(outcome, words) {
  const parts = [];
  const noun = n => lowerNoun(words, { plural: n !== 1 });
  if (Number.isInteger(outcome.active)) {
    const active = count(outcome.active);
    parts.push(`${active} active ${noun(active)}`);
  } else {
    // A partial save says only what this save confirmed.
    if (count(outcome.activated))
      parts.push(`${outcome.activated} ${noun(outcome.activated)} made active`);
    if (count(outcome.held)) parts.push(`${outcome.held} ${noun(outcome.held)} put on hold`);
  }
  if (count(outcome.created)) parts.push(`${many(outcome.created, 'workspace')} created`);
  if (count(outcome.staffed)) parts.push(`${many(outcome.staffed, 'assistant')} joined`);
  return parts.join(' · ') || (Number.isInteger(outcome.active) ? 'Changes saved' : 'nothing yet');
}
