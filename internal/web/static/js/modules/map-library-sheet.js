// map-library-sheet.js — the one review that puts a Base's songs on the Map.
//
// PRD: tasks/prd-map-library-setup.md FR-1, FR-3, FR-6 to FR-15, FR-19, and
// songs-on-the-map. Every door opens this popover on the songs it takes (the
// ones ticked in the song list, every song not on the map yet, or one song):
// the review draws the Base as the press will leave it, each song a building,
// with a two-way switch (grouped by folder / all directly in the Base) and a
// switch per folder, and says what happens to the Base's assistant. One press
// puts them on the Map. The reviews and commits are library-setup.js's, one
// project at a time; nothing here creates, changes or deletes anything on its
// own. The older list stays one press away ("Choose songs") for file choices,
// songs on the map that need their assistant, and moves into existing groups.
//
// Only the view model is pure (sheetView, confirmLines, map-library-review.js).
// openLibrarySheet mounts DOM and is covered by the demo.

import { existingGroupMoves, renderMoveReview } from './map-move-review.js';
import {
  cssEscape,
  defaultPlacement,
  placementChoices,
  renderPlacementReview
} from './map-group-choice.js';
import { mapSongSuggestions, songSuggestionReader } from './map-song-suggestions.js';
import {
  TAKE_LIMIT,
  assistantRow,
  countNoun,
  leftOutLine,
  otherTeamLine,
  reviewTake,
  reviewWords,
  takenLine,
  teamSplit
} from './map-library-review.js';
import { lowerNoun } from './library-open.js';
import {
  SETUP_KINDS,
  createLibraryClient,
  loadSetupRows,
  loadStaffingPlan,
  runSetup,
  setupLabel,
  setupSubtitle,
  setupTotals,
  staffingDisclosure,
  staffingResultLabel
} from './library-setup.js';

export const CONSENT_LINE =
  'Each workspace only reads its project file. Your files stay where they are and are never changed.';

const SHEET_CLASS = 'ws-map-library-sheet';

/**
 * The list's view model for one render. `rows` come from loadSetupRows,
 * `chosen` maps row id → chosen file (file-choice rows), `ticked` is the set of
 * ticked row ids, `progress` maps row id → { status, message } during and
 * after a run.
 */
export function sheetView(
  rows,
  {
    chosen = {},
    ticked = new Set(),
    progress = {},
    rowStaffing = {},
    repair = new Set(),
    readOnly = false,
    canGrant = false
  } = {}
) {
  // What can be put on the map as it is comes first, then what needs a file
  // chosen, then what is already on the map, then what needs the dashboard;
  // inside a bucket the library's order is kept.
  const rank = { setup: 0, file_choice: 1, connected: 2, dashboard: 3 };
  const list = (Array.isArray(rows) ? rows : [])
    .filter(Boolean)
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (rank[a.row.kind] ?? 3) - (rank[b.row.kind] ?? 3) || a.index - b.index)
    .map(entry => entry.row);
  const items = list.map(row => {
    const kind = row.kind;
    // A row to set up carries the file set-up takes: its only file, or the
    // newest saved of several files of one app. Nobody is asked to pick.
    const file =
      kind === SETUP_KINDS.SETUP
        ? row.file || row.files[0]
        : kind === SETUP_KINDS.FILE_CHOICE && row.files.includes(chosen[row.id])
          ? chosen[row.id]
          : '';
    const checkable =
      !readOnly &&
      (kind === SETUP_KINDS.SETUP || kind === SETUP_KINDS.FILE_CHOICE) &&
      !progress[row.id];
    const checked = checkable && ticked.has(row.id) && file !== '';
    return {
      id: row.id,
      ...(row.section ? { section: row.section } : {}),
      ...(row.mapGroups ? { mapGroups: row.mapGroups } : {}),
      name: row.name,
      kind,
      label: setupLabel(kind),
      file,
      fileNote:
        kind === SETUP_KINDS.SETUP && row.files.length > 1
          ? `newest of ${row.files.length} project files`
          : '',
      files: kind === SETUP_KINDS.FILE_CHOICE ? row.files.slice() : [],
      checkable,
      checked,
      reason: kind === SETUP_KINDS.DASHBOARD ? row.reason || setupLabel(kind) : '',
      progress: progress[row.id] || null,
      assistant:
        kind === SETUP_KINDS.CONNECTED ? assistantState(rowStaffing[row.id], canGrant) : null,
      repairChecked:
        !readOnly &&
        kind === SETUP_KINDS.CONNECTED &&
        repair.has(row.id) &&
        assistantState(rowStaffing[row.id], canGrant).repairable &&
        !progress[row.id]
    };
  });
  const selected = (
    items.some(item => item.section) ? folderGroups(items).flatMap(group => group.items) : items
  ).filter(item => item.checked);
  const repairing = items.filter(item => item.repairChecked);
  return {
    items,
    totals: setupTotals(list),
    subtitle: setupSubtitle(setupTotals(list)),
    selected,
    buttonLabel: `Put ${selected.length} on the map`,
    buttonDisabled: selected.length === 0,
    repairing,
    repairLabel: `Add the assistant to ${repairing.length}`,
    allConnected: list.length > 0 && list.every(row => row.kind === SETUP_KINDS.CONNECTED)
  };
}

/**
 * A connected row's assistant, from its inert status read
 * (GET …/projects/{id}/staffing). Pure. repairable is true only for an empty
 * role the Home's current approval can fill (create or join); any other plan is
 * a reason shown with the row, never an action. `canGrant` is a Base never
 * asked about its assistant (the server's can_review_sharing): its songs on the
 * map can get the assistant with the press that records its first approval.
 */
export function assistantState(status, canGrant = false) {
  if (!status) return { known: false, repairable: false, line: '', blocked: '' };
  if (status.filled) {
    const who = status.agent_name || 'an assistant';
    return {
      known: true,
      repairable: false,
      line: status.shared ? `has ${who}` : `has its own ${who}`,
      blocked: ''
    };
  }
  const plan = String(status.plan || '');
  if (plan === 'create' || plan === 'join' || (plan === 'none' && canGrant)) {
    return { known: true, repairable: true, line: 'no assistant yet', blocked: '' };
  }
  return {
    known: true,
    repairable: false,
    line: 'no assistant',
    blocked: String(status.message || '')
  };
}

/** Each taken project with its exact file (FR-11). */
export function confirmLines(selected) {
  return (Array.isArray(selected) ? selected : []).map(
    item => `${[item.section?.breadcrumb, item.name].filter(Boolean).join(' / ')} — ${item.file}`
  );
}

/**
 * What adding the assistant does, for the repair of projects already on the
 * map. Pure. `choice` is 'staff' or 'placement'; staffing is only ever on when
 * the plan allows it and the person left it chosen.
 */
export function confirmStaffing(plan, count, choice = 'staff') {
  const disclosure = staffingDisclosure(plan, count);
  const staff = disclosure.canStaff && choice !== 'placement';
  return {
    ...disclosure,
    // Choosing placement only must not still say the approval is being used.
    note:
      disclosure.canStaff && !staff
        ? 'No assistant is added now. You can add it later from the Base.'
        : disclosure.note,
    staff,
    teamDigest: staff ? String(plan?.teamDigest || '') : '',
    placementLine:
      Number(count) === 1
        ? 'The project is put on the map with no assistant.'
        : 'The projects are put on the map with no assistant.',
    buttonLabel: staff ? 'Put on the map and add the assistant' : 'Put on the map'
  };
}

/**
 * The line a row shows once it has run: its connection and, separately, its
 * assistant. Pure.
 */
// A reply that never came back is not a refusal: the assistant may have been
// added, and retrying finds out (music-base-active-songs).
const LOST_REPLY = /failed to fetch|networkerror|load failed|network request failed/i;
function assistantFailure(message) {
  return LOST_REPLY.test(String(message || ''))
    ? 'assistant not confirmed: no reply came back, so it may have been added'
    : `assistant not added: ${message || 'it could not be added'}`;
}

export function progressLine(progress) {
  if (!progress) return '';
  if (progress.status === 'working')
    return progress.stage === 'staffing'
      ? 'On the map · adding the assistant…'
      : 'Putting on the map…';
  if (progress.status === 'done') {
    const assistant = staffingResultLabel(progress.staffing);
    return assistant ? `On the map · ${assistant}` : 'On the map';
  }
  if (progress.stage === 'staffing') {
    return `On the map · ${assistantFailure(progress.message)}`;
  }
  return `Failed: ${progress.message || 'could not be put on the map'}`;
}

// A sentence ends once: a server message that already has its full stop keeps it.
function sentence(text) {
  const value = String(text || '').trim();
  return /[.!?]$/.test(value) ? value : `${value}.`;
}

/**
 * The status line after a run: what was put on the map, what happened to the
 * assistant, and where it stopped. Pure.
 */
export function summarizeRun(result, staffing, plan, noun = { one: 'project', many: 'projects' }) {
  const done = Array.isArray(result?.done) ? result.done : [];
  const failed = result?.failed || null;
  const remaining = Array.isArray(result?.remaining) ? result.remaining : [];
  const role = plan?.roleLabel || 'assistant';
  const onMap = done.length + (failed?.workspaceId ? 1 : 0);
  const parts = [];
  if (onMap) parts.push(`${countNoun(onMap, noun)} ${onMap === 1 ? 'is' : 'are'} on the map.`);
  // A song meant for its folder workspace that went directly into the Home
  // carries the server's one plain reason; nothing else changes wording.
  for (const item of done) {
    if (item?.placementNote) parts.push(sentence(item.placementNote));
  }
  if (staffing && done.length) {
    // "It has" has no subject when only some of the projects got it, so a run
    // that stopped says how many of how many.
    const count = onMap > done.length ? `${done.length} of ${onMap}` : String(done.length);
    parts.push(`${count} ${done.length === 1 ? 'has' : 'have'} your shared ${role}.`);
  }
  if (failed) {
    parts.push(
      failed.stage === 'staffing'
        ? LOST_REPLY.test(String(failed.message || ''))
          ? sentence(
              `${failed.name} is on the map, but whether its ${role} was added is not confirmed: no reply came back`
            )
          : sentence(
              `${failed.name} is on the map, but its ${role} was not added: ${failed.message}`
            )
        : sentence(`Stopped at ${failed.name}: ${failed.message}`)
    );
    if (remaining.length) parts.push(`${remaining.length} not reached.`);
  }
  if (!parts.length) parts.push('Nothing was put on the map.');
  return parts.join(' ');
}

// What the person can do about an assistant that was not added, by reason.
// Each points at the existing place that settles it; none decides anything.
const STAFFING_RECOVERY = Object.freeze({
  needs_model: { kind: 'settings', label: 'Set up a model' },
  none: { kind: 'sharing', label: 'Review sharing on the Base' },
  off: { kind: 'sharing', label: 'Review sharing on the Base' },
  consent_stale: { kind: 'sharing', label: 'Review the updated assistant' },
  invalid: { kind: 'sharing', label: 'Review sharing on the Base' },
  unavailable: { kind: 'sharing', label: 'Review sharing on the Base' },
  assistant_missing: { kind: 'sharing', label: 'Add the shared assistant again' },
  reconcile: { kind: 'agents', label: 'Open Agents' },
  sharing_changed: { kind: 'reload', label: 'Review again' },
  request_reused: { kind: 'reload', label: 'Review again' },
  not_shared: { kind: 'none', label: '' },
  read_only: { kind: 'none', label: '' },
  unavailable_target: { kind: 'none', label: '' }
});

/** The recovery for a reason a staffing step stopped; retry when unknown. Pure. */
export function staffingRecovery(reason) {
  return STAFFING_RECOVERY[reason] || { kind: 'retry', label: 'Try again' };
}

/**
 * The results of one run, one row per project the person confirmed, in order.
 * Pure. Connection and assistant are separate facts; a project that was
 * connected before its assistant failed is reported connected, never as
 * fully set up, and a project never reached says so.
 */
export function resultRows(run) {
  const items = Array.isArray(run?.items) ? run.items : [];
  const result = run?.result || {};
  const done = new Map((result.done || []).map(item => [item.id, item]));
  const failed = result.failed || null;
  const unreached = new Set((result.remaining || []).map(item => item.id));
  return items.map(item => {
    const row = {
      id: item.id,
      name: item.name,
      ...(item.section ? { section: item.section } : {}),
      file: item.file || '',
      placementNote: '',
      workspaceId: '',
      connection: '',
      assistant: '',
      recovery: null,
      complete: false
    };
    const finished = done.get(item.id);
    if (finished) {
      row.placementNote = finished.placementNote || '';
      row.workspaceId = finished.workspaceId || '';
      row.connection = finished.created ? 'Put on the map' : 'Already on the map';
      row.assistant = staffingResultLabel(finished.staffing);
      row.complete = true;
      if (finished.staffing?.state === 'already' && finished.staffing.shared === false) {
        row.assistant = `kept its own ${finished.staffing.agent_name || 'assistant'}`;
      }
      return row;
    }
    if (failed && failed.id === item.id) {
      if (failed.stage === 'staffing') {
        row.placementNote = failed.placementNote || '';
        row.workspaceId = failed.workspaceId || '';
        row.connection = failed.created ? 'Put on the map' : 'On the map';
        row.assistant = assistantFailure(failed.message);
        row.recovery = staffingRecovery(failed.reason);
      } else {
        row.connection = `Not put on the map: ${failed.message || 'it could not be put there'}`;
        row.recovery = { kind: 'retry', label: 'Try again' };
      }
      return row;
    }
    if (unreached.has(item.id)) {
      row.connection = result.stopped ? 'Not started (closed)' : 'Not reached';
      return row;
    }
    return row;
  });
}

/**
 * A retry's run folded into the run it continues: every row the person
 * confirmed stays listed, earlier successes are kept, and the retried rows take
 * their new outcome. Pure.
 */
export function mergeRuns(previous, next) {
  const retried = new Set((next?.items || []).map(item => item.id));
  const earlier = (previous?.result?.done || []).filter(item => !retried.has(item.id));
  // The retried row was put on the map by the run that stopped at it: its
  // retry only finishes the assistant, so it is still reported as put there.
  const stopped = previous?.result?.failed;
  const finished = (next?.result?.done || []).map(item =>
    stopped && stopped.id === item.id && stopped.created ? { ...item, created: true } : item
  );
  return {
    items: previous?.items || next?.items || [],
    staffing: next?.staffing ?? previous?.staffing ?? null,
    kind: next?.kind || previous?.kind || 'setup',
    result: {
      done: [...earlier, ...finished],
      failed: next?.result?.failed || null,
      remaining: next?.result?.remaining || [],
      stopped: !!next?.result?.stopped
    }
  };
}

/** The status line after adding the assistant to projects on the map. Pure. */
export function summarizeRepair(result, plan, noun = { one: 'project', many: 'projects' }) {
  const done = Array.isArray(result?.done) ? result.done : [];
  const failed = result?.failed || null;
  const remaining = Array.isArray(result?.remaining) ? result.remaining : [];
  const role = plan?.roleLabel || 'assistant';
  const parts = [];
  if (done.length) {
    parts.push(
      `${countNoun(done.length, noun)} now ${done.length === 1 ? 'has' : 'have'} your shared ${role}.`
    );
  }
  if (failed) {
    parts.push(sentence(`${failed.name}: ${failed.message}`));
    if (remaining.length) parts.push(`${remaining.length} not reached and left ticked.`);
  }
  if (!parts.length) parts.push('Nothing changed.');
  return parts.join(' ');
}

/**
 * Each connected row's assistant, read only (no reservation, no agent, no
 * ticket). A row whose read fails stays unknown, never repairable.
 */
export async function loadConnectedStaffing(client, rows) {
  const connected = (Array.isArray(rows) ? rows : []).filter(
    row => row && row.kind === SETUP_KINDS.CONNECTED
  );
  const entries = await Promise.all(
    connected.map(async row => {
      try {
        return [row.id, await client.request(`/projects/${encodeURIComponent(row.id)}/staffing`)];
      } catch (_) {
        return [row.id, null];
      }
    })
  );
  return Object.fromEntries(entries.filter(([, status]) => status));
}

/** Group by the server's root-specific identity; equal display labels are not identities. */
export function folderGroups(items) {
  const groups = new Map();
  for (const item of items) {
    const section = item.section,
      id = section?.id || '';
    if (!groups.has(id))
      groups.set(id, {
        id,
        label: section ? `${section.root_label} / ${section.label}` : 'Other projects',
        items: []
      });
    groups.get(id).items.push(item);
  }
  return [...groups.values()].sort(
    (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)
  );
}

/** Flat, complete listings keep their single-file defaults. */
export function defaultTicked(rows) {
  return new Set(
    (Array.isArray(rows) ? rows : [])
      .filter(row => row && row.kind === SETUP_KINDS.SETUP)
      .map(row => row.id)
  );
}

/**
 * Where the sheet goes: to the right of the anchor when there is room, else
 * below it, always inside the viewport with a 16px gutter. Pure.
 */
export function sheetPosition(anchorRect, sheetSize, viewport) {
  const gutter = 16;
  // The app's top bar is fixed and about 60px tall; a sheet clamped under it
  // on a short window would lose its title and Close button.
  const topGutter = 72;
  const gap = 12;
  const width = Math.min(sheetSize.width, viewport.width - gutter * 2);
  let height = Math.min(sheetSize.height, viewport.height - topGutter - gutter);
  let left = anchorRect.right + gap;
  let top = anchorRect.top;
  if (left + width > viewport.width - gutter) {
    left = anchorRect.left;
    top = anchorRect.bottom + 8;
    // Below its control (a wide toolbar has no room beside it): the sheet fits
    // the space under the control, so the control and its counts stay in
    // sight, as long as that leaves a usable sheet; else it moves up as before.
    const room = viewport.height - gutter - top;
    if (room >= 320 && room < height) height = room;
  }
  left = Math.max(gutter, Math.min(left, viewport.width - gutter - width));
  top = Math.max(topGutter, Math.min(top, viewport.height - gutter - height));
  return { left, top, width, maxHeight: height };
}

let current = null;

const MAP_TOKENS = [
  '--ws-bg',
  '--ws-panel',
  '--ws-panel-2',
  '--ws-line',
  '--ws-line-bright',
  '--ws-ink',
  '--ws-ink-dim',
  '--ws-ink-faint',
  '--ws-font-mono'
];

// The map defines its palette on its own root; a sheet mounted on <body> sits
// outside it, so the values are copied over. Missing values keep the CSS
// fallbacks.
function copyMapTokens(target, source) {
  if (!source || typeof globalThis.getComputedStyle !== 'function') return;
  let computed;
  try {
    computed = globalThis.getComputedStyle(source);
  } catch (_) {
    return;
  }
  for (const token of MAP_TOKENS) {
    const value = computed.getPropertyValue(token).trim();
    if (value) target.style.setProperty(token, value);
  }
}

// A format or an error alone is never grounds for opening an installer. Only
// the live activation response for an entry in this scope can name the quest.
export function songToolsPrerequisite(rows, { readOnly, nextCursor }, checked = new Set()) {
  if (readOnly) return null;
  const offer = rows.find(
    row =>
      row.state === 'project_provider_unavailable' &&
      row.integration?.key &&
      row.integration.quest_id &&
      !checked.has(row.integration.quest_id)
  )?.integration;
  if (!offer) return null;
  return {
    offer,
    canSkip: Boolean(nextCursor || rows.some(row => row.kind !== SETUP_KINDS.DASHBOARD))
  };
}

function el(doc, tag, className, text) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = String(text);
  return node;
}

/**
 * Open the review for one Base. Returns { close } or null when one is already
 * open for that Base (it is focused instead). Options:
 *   homeID, homeName: the Base whose library is read
 *   take: { ids } the songs ticked in the song list; without it the review
 *     takes every song not on the map yet (or the one song of entryID)
 *   entryID: one saved song (a row's button, a Files row)
 *   intakeRootID: one scanned folder's songs
 *   noun: { one, many } the Base's word for a song; read from its summary
 *     when not given
 *   anchor: the element that opened the sheet; focus returns to it
 *   beside: the element the sheet sits next to (the district); anchor by default
 *   tokensFrom: an element whose --ws-* custom properties the sheet copies, so
 *     a sheet mounted on <body> still wears the map's light or dark palette
 *   shelfRoute: the dashboard suggestions-shelf route for "needs the dashboard"
 *   onDone({ workspaceIds }): called after a run that set up at least one project
 *   client: a library client (createLibraryClient by default)
 *   doc: the document (globalThis.document by default)
 */
/**
 * The sheet's subtitle on a Base whose Overview asks which songs the owner
 * works on (music-base-active-songs): the Base's own noun and the Map, never
 * a shelf. "8 songs · 4 already on the Map · 1 can't be put on the Map here".
 */
export function quietSubtitle(totals, noun = { one: 'project', many: 'projects' }) {
  const t = totals || {};
  const found = t.found || 0;
  const parts = [`${found} ${found === 1 ? noun.one : noun.many}`];
  if (t.connected > 0) parts.push(`${t.connected} already on the Map`);
  if (t.dashboard > 0) parts.push(`${t.dashboard} can't be put on the Map here`);
  return parts.join(' · ');
}

export function openLibrarySheet({
  homeID,
  homeName = 'this Base',
  take = null,
  noun = null,
  // A Base whose Overview asks: no shelf words (music-base-active-songs).
  quiet = false,
  // "Add song": open on the list with nothing ticked, so only the songs the
  // owner picks go on the Map (music-base-active-songs).
  choose = false,
  intakeRootID = '',
  entryID = '',
  songSetup = false,
  reviewTools = async (offer, options) =>
    (await import('./setup-journey.js')).reviewSongWorkspaceTools(offer, options),
  onToolsClosed = null,
  anchor = null,
  beside = null,
  tokensFrom = null,
  shelfRoute = '',
  onDone = () => {},
  client = null,
  doc = globalThis.document,
  mount = null,
  fetchImpl = undefined
} = {}) {
  if (!doc || !homeID) return null;
  if (current) {
    if (current.homeID === homeID) {
      current.focus();
      return null;
    }
    current.close({ restoreFocus: false });
  }
  const api = client || createLibraryClient(homeID, fetchImpl);
  const batch = songSetup && !entryID;
  const single = Boolean(entryID);
  const checkedTools = new Set();
  let readingSuggestions = false;
  const ticked = Array.isArray(take?.ids) ? take.ids.filter(Boolean) : null;
  // The link to Team and settings' list, named for where it goes on a quiet
  // Base (no shelf there).
  const shelfLabel = quiet ? 'Open Team and settings' : 'Open the shelf';
  const shownSubtitle = view => (quiet ? quietSubtitle(view.totals, state.noun) : view.subtitle);
  const state = {
    phase: 'loading', // loading | review | list | running | results | repair | move | moving | sharing
    // What the review loads: 'review' (the songs it takes) or 'list' (the
    // whole listing, to choose songs and files and to repair assistants).
    loadMode: choose && !take && !entryID ? 'list' : 'review',
    rows: [],
    chosen: {},
    // The songs the review takes: the ids ticked in the song list (or in the
    // list here), or null for every song loaded.
    take: ticked ? new Set(ticked) : null,
    takeBefore: undefined,
    missing: 0,
    unread: 0,
    ticked: new Set(),
    initialized: false,
    nextCursor: '',
    readOnly: false,
    progress: {},
    message: '',
    created: [],
    // The Base's plan for the assistant, read with the rows (inert), and the
    // assistant switch on the review (on when it can be added).
    staffingPlan: null,
    staffOn: true,
    // Each folder's place on the Map, by placement group id (the server's
    // map_groups key, or 'home'), starting grouped by folder.
    placement: new Map(),
    noun: noun && noun.one && noun.many ? noun : { one: 'project', many: 'projects' },
    // Connected rows: each one's assistant (inert reads) and the ones the
    // person ticked to get the shared assistant (never ticked by default).
    rowStaffing: {},
    repair: new Set(),
    // The last run, kept so its results stay on screen (and can be retried),
    // and the workspace page each result row links to.
    lastRun: null,
    routes: {}
  };

  const root = el(doc, 'div', SHEET_CLASS);
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-modal', 'false');
  root.setAttribute('data-library-sheet', String(homeID));
  const titleId = `wsMapLibrarySheetTitle-${Math.random().toString(36).slice(2, 8)}`;
  root.setAttribute('aria-labelledby', titleId);
  root.tabIndex = -1;
  copyMapTokens(root, tokensFrom || (anchor && anchor.closest ? anchor.closest('.ws-map') : null));

  const header = el(doc, 'div', `${SHEET_CLASS}-header`);
  const titleWrap = el(doc, 'div');
  const title = el(doc, 'h2', `${SHEET_CLASS}-title`);
  title.id = titleId;
  const subtitle = el(doc, 'p', `${SHEET_CLASS}-subtitle`, 'Reading the last scan…');
  subtitle.setAttribute('aria-live', 'polite');
  titleWrap.append(title, subtitle);
  const closeButton = el(doc, 'button', `${SHEET_CLASS}-close`, '×');
  closeButton.type = 'button';
  closeButton.setAttribute('aria-label', 'Close');
  header.append(titleWrap, closeButton);

  const body = el(doc, 'div', `${SHEET_CLASS}-body`);
  const advice = el(doc, 'section', `${SHEET_CLASS}-staffing`);
  const manager = batch
    ? songSuggestionReader(api, () => {
        if (state.phase === 'list') renderAdvice(listView());
        if (state.phase === 'review') rerender();
      })
    : null;
  const consent = el(doc, 'p', `${SHEET_CLASS}-consent`, CONSENT_LINE);
  const status = el(doc, 'p', `${SHEET_CLASS}-status`);
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const footer = el(doc, 'div', `${SHEET_CLASS}-footer`);
  root.append(header, body, consent, status, footer);

  function place() {
    const view = { width: globalThis.innerWidth || 1280, height: globalThis.innerHeight || 800 };
    // Beside the district (so it never covers the district's own header), at
    // the height of the control that opened it.
    // A control the page redrew while the sheet was open (a count that
    // changed after a run) is no longer on the page: it has no place, so the
    // sheet keeps to the one that still is.
    const live = node =>
      Boolean(node) &&
      typeof node.getBoundingClientRect === 'function' &&
      node.isConnected !== false;
    const near = live(beside) ? beside : live(anchor) ? anchor : null;
    const rect = near
      ? near.getBoundingClientRect()
      : { left: view.width / 2 - 220, right: view.width / 2 + 220, top: 80, bottom: 120 };
    const anchorRect = live(anchor) ? anchor.getBoundingClientRect() : rect;
    // The review draws the Map, so it is a little wider than the list, and as
    // tall as the window allows, so its assistant and its press are in view.
    const size =
      state.phase === 'review'
        ? { width: 520, height: Math.max(680, view.height - 88) }
        : { width: 440, height: 680 };
    const pos = sheetPosition(
      { left: rect.left, right: rect.right, top: anchorRect.top, bottom: rect.bottom },
      size,
      view
    );
    root.style.left = `${pos.left}px`;
    root.style.top = `${pos.top}px`;
    root.style.width = `${pos.width}px`;
    root.style.maxHeight = `${pos.maxHeight}px`;
  }

  function focus() {
    const first =
      root.querySelector('input:not([disabled])') ||
      root.querySelector('button:not([disabled])') ||
      root;
    first.focus();
  }

  // Draw again and put focus back on the control that changed.
  function rerender(selector = '') {
    render();
    if (selector) root.querySelector(selector)?.focus();
  }

  function close({ restoreFocus = true } = {}) {
    if (current !== handle) return;
    doc.removeEventListener('keydown', onKeydown, true);
    manager?.close();
    root.remove();
    current = null;
    if (restoreFocus && anchor && typeof anchor.focus === 'function' && anchor.isConnected)
      anchor.focus();
  }

  function onKeydown(event) {
    if (event.key !== 'Escape' || root.isConnected === false) return;
    if (!root.contains(doc.activeElement) && doc.activeElement !== doc.body) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  function renderAdvice(view) {
    if (!manager) return;
    const picks = mapSongSuggestions(manager.data.page, view.items);
    advice.replaceChildren(el(doc, 'strong', null, 'Manager’s Map suggestions'));
    if (!picks.length) {
      advice.append(el(doc, 'p', `${SHEET_CLASS}-hint`, manager.data.message));
      return;
    }
    const list = el(doc, 'ul');
    for (const pick of picks)
      list.append(
        el(
          doc,
          'li',
          null,
          `${pick.name} — ${pick.agent}: ${pick.reason || 'Suggested for workspace review.'}${pick.file ? '' : ' Choose a project file below.'}`
        )
      );
    advice.append(list);
    const use = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Select suggested songs');
    use.type = 'button';
    use.disabled = !picks.some(pick => pick.file && !state.ticked.has(pick.id));
    use.addEventListener('click', () => {
      for (const pick of picks) if (pick.file) state.ticked.add(pick.id);
      render();
      focus();
    });
    advice.append(use);
  }

  function renderBatchActions(view) {
    if (!batch || state.readOnly || state.phase !== 'list') return;
    renderAdvice(view);
    body.append(advice);
    const eligible = view.items.filter(item => item.checkable && item.file);
    const select = el(
      doc,
      'button',
      'modern-btn modern-btn-secondary',
      'Select all eligible songs'
    );
    select.type = 'button';
    select.disabled = !!state.nextCursor || !eligible.some(item => !item.checked);
    select.addEventListener('click', () => {
      for (const item of eligible) state.ticked.add(item.id);
      render();
      focus();
    });
    if (view.items.some(item => item.checkable)) body.append(select);
    if (state.nextCursor)
      body.append(
        el(doc, 'p', `${SHEET_CLASS}-hint`, 'Load all songs before selecting the whole shelf.')
      );
  }

  function renderRows(view) {
    const list = el(doc, 'ul', `${SHEET_CLASS}-rows`);
    const lists = new Map();
    if (view.items.some(item => item.section?.id)) {
      for (const group of folderGroups(view.items)) {
        const block = el(doc, 'li', `${SHEET_CLASS}-section`);
        const label = el(doc, 'label', `${SHEET_CLASS}-pick`);
        const eligible = group.items.filter(item => item.checkable && item.file);
        const picked = eligible.filter(item => item.checked).length;
        const box = el(doc, 'input');
        box.type = 'checkbox';
        box.disabled = !!state.nextCursor || !eligible.length;
        box.checked = eligible.length > 0 && picked === eligible.length;
        box.indeterminate = picked > 0 && !box.checked;
        box.setAttribute('aria-label', `Select projects with a chosen file in ${group.label}`);
        box.dataset.folderGroup = group.id;
        box.addEventListener('change', () => {
          for (const item of eligible) {
            if (box.checked) state.ticked.add(item.id);
            else state.ticked.delete(item.id);
          }
          render();
          root.querySelector(`[data-folder-group="${cssEscape(group.id)}"]`)?.focus();
        });
        label.append(box, el(doc, 'strong', null, `${group.label} · ${group.items.length}`));
        block.append(label);
        const children = el(doc, 'ul', `${SHEET_CLASS}-rows`);
        block.append(children);
        list.append(block);
        lists.set(group.id, children);
      }
    }
    for (const item of view.items) {
      const row = el(doc, 'li', `${SHEET_CLASS}-row is-${item.kind}`);
      if (item.progress) row.classList.add(`is-${item.progress.status}`);
      if (item.kind === SETUP_KINDS.SETUP || item.kind === SETUP_KINDS.FILE_CHOICE) {
        const label = el(doc, 'label', `${SHEET_CLASS}-pick`);
        const box = el(doc, 'input');
        box.type = 'checkbox';
        box.checked = item.checked;
        box.disabled = !item.checkable;
        box.setAttribute('data-sheet-row', item.id);
        box.addEventListener('change', () => {
          if (box.checked) state.ticked.add(item.id);
          else state.ticked.delete(item.id);
          if (box.checked && item.kind === SETUP_KINDS.FILE_CHOICE && !state.chosen[item.id]) {
            // Ticking a file-choice row without a file: keep the tick, ask for
            // the file; the button label only counts rows with a file.
            status.textContent = `Choose the project file for ${item.name} first.`;
          }
          render();
          root.querySelector(`[data-sheet-row="${cssEscape(item.id)}"]`)?.focus();
        });
        const name = el(doc, 'span', `${SHEET_CLASS}-name`, item.name);
        label.append(box, name);
        if (item.kind === SETUP_KINDS.SETUP) {
          label.append(
            el(
              doc,
              'span',
              `${SHEET_CLASS}-file`,
              item.fileNote ? `${item.file} · ${item.fileNote}` : item.file
            )
          );
        } else {
          label.append(
            el(doc, 'span', `${SHEET_CLASS}-state is-choice`, setupLabel(SETUP_KINDS.FILE_CHOICE))
          );
        }
        row.append(label);
        if (item.kind === SETUP_KINDS.FILE_CHOICE) row.append(fileChoices(item, !item.checkable));
        if (item.progress) {
          row.append(el(doc, 'span', `${SHEET_CLASS}-progress`, progressLine(item.progress)));
        }
      } else if (item.kind === SETUP_KINDS.CONNECTED) {
        const assistant = item.assistant || { known: false };
        const where = assistant.line ? `on the map · ${assistant.line}` : 'on the map';
        if (assistant.repairable) {
          // Already on the map without its assistant: offered, never ticked by
          // default, and never connected again.
          const label = el(doc, 'label', `${SHEET_CLASS}-pick`);
          const box = el(doc, 'input');
          box.type = 'checkbox';
          box.checked = item.repairChecked;
          box.disabled = state.readOnly || state.phase === 'running' || !!item.progress;
          box.setAttribute('data-sheet-repair', item.id);
          box.setAttribute('aria-label', `Add the shared assistant to ${item.name}`);
          box.addEventListener('change', () => {
            if (box.checked) state.repair.add(item.id);
            else state.repair.delete(item.id);
            render();
            root.querySelector(`[data-sheet-repair="${cssEscape(item.id)}"]`)?.focus();
          });
          label.append(
            box,
            el(doc, 'span', `${SHEET_CLASS}-name`, item.name),
            el(doc, 'span', `${SHEET_CLASS}-state is-connected`, where)
          );
          row.append(label);
        } else {
          row.append(
            el(doc, 'span', `${SHEET_CLASS}-name`, item.name),
            el(doc, 'span', `${SHEET_CLASS}-state is-connected`, where)
          );
        }
        if (assistant.blocked) {
          const why = el(doc, 'span', `${SHEET_CLASS}-hint`, assistant.blocked);
          row.append(why);
          if (shelfRoute) {
            const link = el(doc, 'a', `${SHEET_CLASS}-link`, 'review sharing');
            link.href = shelfRoute;
            row.append(link);
          }
        }
        if (item.progress) {
          row.append(el(doc, 'span', `${SHEET_CLASS}-progress`, progressLine(item.progress)));
        }
      } else {
        row.append(el(doc, 'span', `${SHEET_CLASS}-name`, item.name));
        const why = el(doc, 'span', `${SHEET_CLASS}-state is-dashboard`, item.reason);
        why.title = item.reason;
        row.append(why);
        if (shelfRoute) {
          const link = el(doc, 'a', `${SHEET_CLASS}-link`, shelfLabel);
          link.href = shelfRoute;
          row.append(link);
        }
      }
      if (item.section?.breadcrumb)
        row.prepend(el(doc, 'span', `${SHEET_CLASS}-hint`, item.section.breadcrumb));
      (lists.get(item.section?.id || '') || list).append(row);
    }
    return list;
  }

  // The project files of a song whose folder holds files of more than one
  // app: the person picks one, and the song is taken with it.
  function fileChoices(item, disabled = false) {
    const choices = el(doc, 'div', `${SHEET_CLASS}-choices`);
    choices.setAttribute('role', 'radiogroup');
    choices.setAttribute('aria-label', `Project file for ${item.name}`);
    item.files.forEach((file, index) => {
      const choice = el(doc, 'label', `${SHEET_CLASS}-choice`);
      const radio = el(doc, 'input');
      radio.type = 'radio';
      radio.name = `sheet-file-${item.id}`;
      radio.value = file;
      radio.checked = item.file === file;
      radio.disabled = disabled;
      radio.setAttribute('data-sheet-file', `${item.id}|${index}`);
      radio.addEventListener('change', () => {
        state.chosen[item.id] = file;
        state.ticked.add(item.id);
        status.textContent = '';
        rerender(`[data-sheet-file="${cssEscape(`${item.id}|${index}`)}"]`);
      });
      choice.append(radio, el(doc, 'span', null, file));
      choices.append(choice);
    });
    return choices;
  }

  // A Base never asked about its assistant can approve sharing with the press
  // itself (its first approval only: the server's can_review_sharing). Opening
  // the review, or pressing with the switch off, grants nothing.
  function canGrantFirst() {
    const plan = state.staffingPlan;
    return Boolean(!state.readOnly && plan?.canReviewSharing && plan.teamDigest && plan.roleLabel);
  }

  // The list's view, with songs on the map that the first approval would let
  // the assistant join counted as repairable.
  function listView() {
    return sheetView(state.rows, { ...state, canGrant: canGrantFirst() });
  }

  // The press's first approval: the existing sharing commit, which the server
  // refuses unless this is still the Base's first grant for exactly this team
  // (rechecked under the Base's staffing lock). An uncertain reply is never
  // repeated; the plan is read again and the run goes ahead only when the
  // assistant can now be made or joined for the same team (and, if it is to be
  // made, under the name the person saw).
  async function approveFirst(shown, take = null) {
    status.textContent = 'Recording the Base’s sharing approval…';
    try {
      await api.post('/sharing', {
        enabled: true,
        first_approval: true,
        team_digest: shown.teamDigest,
        request_id: `sharing-${globalThis.crypto.randomUUID()}`
      });
    } catch (_) {
      // Another tab may have granted it; the plan read below says.
    }
    const base = await loadStaffingPlan(api, entryID);
    const plan = take ? teamSplit(base, take).main : base;
    const usable =
      plan.teamDigest === shown.teamDigest &&
      (plan.plan === 'join' || (plan.plan === 'create' && plan.agentName === shown.agentName));
    return { usable, plan };
  }

  // Whether the plan read at the press is still the one the row showed.
  function samePlan(fresh, shown) {
    return (
      fresh.plan === shown?.plan &&
      fresh.teamDigest === shown?.teamDigest &&
      fresh.agentName === shown?.agentName &&
      Boolean(fresh.canReviewSharing) === Boolean(shown?.canReviewSharing)
    );
  }

  // What the other teams' lines said, so a change to one of them is shown
  // again before the press runs.
  function othersShown(split) {
    return (split?.others || [])
      .map(o => [o.plan.blueprintId, o.plan.plan, o.plan.agentName, o.count].join('|'))
      .join(';');
  }

  // The digest the run staffs with, after any first approval; null with a
  // message drawn when what happens to the assistant changed since the person
  // looked. With the review's take, the plan is the take's own team's and the
  // other teams' lines are checked too (plain-song-team R16).
  async function staffingForPress(count, take = null) {
    const shown = state.staffingPlan;
    const base = await loadStaffingPlan(api, entryID);
    if (current !== handle) return null;
    const split = take ? teamSplit(base, take) : null;
    const fresh = split ? split.main : base;
    const n = split ? split.mainCount : count;
    let plan = fresh;
    if (
      !samePlan(fresh, shown) ||
      (split && othersShown(split) !== othersShown(state.reviewSplit)) ||
      !assistantRow(fresh, n, { noun: state.noun }).can
    ) {
      state.basePlan = base;
      state.staffingPlan = fresh;
      return null;
    }
    if (assistantRow(fresh, n, { noun: state.noun }).first) {
      const granted = await approveFirst(fresh, take);
      if (current !== handle) return null;
      state.staffingPlan = granted.plan;
      if (!granted.usable) return null;
      plan = granted.plan;
    }
    return { teamDigest: plan.teamDigest };
  }

  function changedMessage() {
    status.textContent = 'What happens to the assistant changed. Review it and press again.';
    render();
    focus();
  }

  // The assistant's face: its saved look when it exists, else the look its
  // name gives. '' when the page has no avatar renderer.
  function faceMarkup(name, size) {
    const win = globalThis.window;
    if (!name || typeof win?.AgentAvatar?.markup !== 'function') return '';
    const record = state.agentRecords?.get(name) || null;
    const catalogID = String(record?.appearance?.character?.catalog_id || '');
    try {
      return win.AgentAvatar.markup(
        {
          name,
          source: 'user',
          appearance: record?.appearance || {},
          character: catalogID ? win.CharacterCatalog?.get?.(catalogID) || null : null
        },
        { size }
      );
    } catch (_) {
      return '';
    }
  }

  // The saved look of the Base's assistant, read once when it exists.
  async function readAgentRecords() {
    if (state.agentRecords || state.staffingPlan?.plan !== 'join') return;
    state.agentRecords = new Map();
    try {
      const fetcher = fetchImpl || ((...args) => globalThis.fetch(...args));
      const response = await fetcher('/api/agents', {
        headers: { Accept: 'application/json' }
      });
      const data = response.ok ? await response.json() : null;
      const items = Array.isArray(data) ? data : Array.isArray(data?.agents) ? data.agents : [];
      state.agentRecords = new Map(
        items.filter(item => item?.name).map(item => [String(item.name), item])
      );
    } catch (_) {
      // The look its name gives stays.
    }
    if (current === handle && state.phase === 'review') rerender();
  }

  function faceNode(name, size, className) {
    const face = el(doc, 'span', className);
    face.setAttribute('aria-hidden', 'true');
    const markup = faceMarkup(name, size);
    if (markup) face.innerHTML = markup;
    else {
      face.classList.add('is-initial');
      face.textContent = String(name || '?')
        .trim()
        .charAt(0)
        .toUpperCase();
    }
    return face;
  }

  // ---- The review ---------------------------------------------------------

  function reviewView() {
    return reviewTake(state.rows, { only: state.take, chosen: state.chosen, single });
  }

  // The placement groups of what the review takes, each folder starting on its
  // own group (grouped by folder) unless the person changed it.
  function reviewPlacement(take) {
    const groups = placementChoices(take, manager?.data.page);
    const start = defaultPlacement(groups, 'folder');
    for (const group of groups) {
      const known = state.placement.get(group.id);
      if (!known || (known !== 'home' && !group.options.some(o => o.key === known)))
        state.placement.set(group.id, start.get(group.id));
    }
    return groups;
  }

  function renderAssistantRow(row, { switchable = true } = {}) {
    const box = el(doc, 'div', `${SHEET_CLASS}-mate${row.on ? '' : ' is-off'}`);
    box.setAttribute('data-sheet-staffing', row.can ? 'available' : 'unavailable');
    const text = el(doc, 'span', `${SHEET_CLASS}-mate-text`);
    text.append(el(doc, 'strong', null, row.title), el(doc, 'small', null, row.detail));
    if (row.can && !switchable) {
      const plain = el(doc, 'div', `${SHEET_CLASS}-mate-row`);
      plain.append(faceNode(row.name, 40, `${SHEET_CLASS}-mate-face`), text);
      box.append(plain);
    } else if (row.can) {
      // Who joins or is hired is on screen, with its face, before the press.
      const label = el(doc, 'label', `${SHEET_CLASS}-mate-row`);
      const toggle = el(doc, 'input');
      toggle.type = 'checkbox';
      toggle.checked = row.on;
      toggle.setAttribute('role', 'switch');
      toggle.setAttribute('data-sheet-staff', row.kind);
      toggle.setAttribute('aria-label', `${row.name} on these workspaces`);
      toggle.addEventListener('change', () => {
        state.staffOn = toggle.checked;
        rerender('[data-sheet-staff]');
      });
      label.append(faceNode(row.name, 40, `${SHEET_CLASS}-mate-face`), text, toggle);
      box.append(label);
    } else {
      // Sharing switched off, a team changed by an update, a missing
      // assistant, no model, a read-only Base, no blueprint: the reason and
      // its own way out, never an inline re-grant.
      box.append(text);
      const recovery = staffingRecovery(state.staffingPlan?.plan);
      const href = recoveryHref(recovery.kind);
      if (href && recovery.label) {
        const fix = el(doc, 'a', `${SHEET_CLASS}-link`, recovery.label);
        fix.href = href;
        box.append(fix);
      }
    }
    return box;
  }

  // Another team's songs in the review: who joins them, or why nobody does.
  // It has no switch: the press asks for an assistant or not, as the row says.
  function renderOtherTeamLine(line) {
    const box = el(doc, 'div', `${SHEET_CLASS}-mate${line.joins ? '' : ' is-off'}`);
    box.setAttribute('data-sheet-other-team', line.joins ? 'joins' : 'none');
    const text = el(doc, 'span', `${SHEET_CLASS}-mate-text`);
    text.append(el(doc, 'strong', null, line.title), el(doc, 'small', null, line.detail));
    if (line.joins) {
      const plain = el(doc, 'div', `${SHEET_CLASS}-mate-row`);
      plain.append(faceNode(line.name, 40, `${SHEET_CLASS}-mate-face`), text);
      box.append(plain);
    } else box.append(text);
    return box;
  }

  // The manager's pick of which songs to take, one press away.
  function renderReviewAdvice(take) {
    if (!manager || single || !take.length) return null;
    const picks = mapSongSuggestions(
      manager.data.page,
      take.map(item => ({ ...item, checkable: true }))
    ).filter(pick => pick.file);
    const box = el(doc, 'div', `${SHEET_CLASS}-advice`);
    if (state.takeBefore !== undefined) {
      box.append(el(doc, 'span', `${SHEET_CLASS}-hint`, 'Taking only your manager’s suggestions.'));
      const back = el(doc, 'button', `${SHEET_CLASS}-link`, 'Take them all again');
      back.type = 'button';
      back.setAttribute('data-sheet-take-all', '');
      back.addEventListener('click', () => {
        state.take = state.takeBefore;
        state.takeBefore = undefined;
        rerender();
        focus();
      });
      box.append(back);
      return box;
    }
    if (!picks.length || picks.length >= take.length) return null;
    box.append(
      el(
        doc,
        'span',
        `${SHEET_CLASS}-hint`,
        `${picks[0].agent || 'Your manager'} suggests ${picks.length} of these: ${picks
          .map(pick => pick.name)
          .slice(0, 4)
          .join(', ')}${picks.length > 4 ? '…' : ''}`
      )
    );
    const use = el(doc, 'button', `${SHEET_CLASS}-link`, `Take only the ${picks.length} suggested`);
    use.type = 'button';
    use.setAttribute('data-sheet-take-suggested', '');
    use.addEventListener('click', () => {
      state.takeBefore = state.take;
      state.take = new Set(picks.map(pick => pick.id));
      rerender();
      focus();
    });
    box.append(use);
    return box;
  }

  function renderReview() {
    const view = reviewView();
    const take = view.take;
    const words = reviewWords(take, state.noun);
    title.textContent = words.title;
    subtitle.textContent = homeName;
    consent.hidden = !take.length;
    if (take.length) {
      body.append(
        el(
          doc,
          'p',
          `${SHEET_CLASS}-confirm-intro`,
          take.length === 1
            ? `It gets its own workspace in ${homeName}.`
            : `Each ${state.noun.one} gets its own workspace in ${homeName}.`
        )
      );
    }
    const counted = takenLine({
      taken: take.length,
      over: view.over,
      unread: state.unread,
      noun: state.noun
    });
    if (counted) body.append(el(doc, 'p', `${SHEET_CLASS}-hint is-count`, counted));
    // The short facts first (what is left out, what is already there), then
    // who joins or is hired, so both are in view before the press; the
    // picture follows.
    const out = leftOutLine(view.leftOut);
    if (out) body.append(el(doc, 'p', `${SHEET_CLASS}-hint is-left-out`, out));
    if (state.missing)
      body.append(
        el(
          doc,
          'p',
          `${SHEET_CLASS}-hint`,
          `${state.missing} ticked ${state.missing === 1 ? state.noun.one : state.noun.many} could not be read and ${state.missing === 1 ? 'is' : 'are'} left out.`
        )
      );
    if (view.onMap.length)
      body.append(
        el(
          doc,
          'p',
          `${SHEET_CLASS}-hint`,
          `${countNoun(view.onMap.length, state.noun)} already on the map.`
        )
      );
    for (const item of view.choosing) {
      const box = el(doc, 'div', `${SHEET_CLASS}-staffing`);
      box.append(
        el(doc, 'strong', null, `Which project file is ${item.name}?`),
        el(
          doc,
          'p',
          `${SHEET_CLASS}-hint`,
          'Its folder holds project files of more than one app. The workspace reads the one you pick.'
        ),
        fileChoices(item)
      );
      body.append(box);
    }
    // Each song gets its own team's assistant (plain-song-team R16): the row
    // is the press's team, and each other team has a line of its own.
    const split = teamSplit(state.basePlan || state.staffingPlan, take);
    if (take.length && split.main !== state.staffingPlan) {
      state.staffingPlan = split.main;
      state.staffOn = assistantRow(split.main, Math.max(1, split.mainCount), {
        noun: state.noun
      }).can;
    }
    state.reviewSplit = split;
    const row = take.length
      ? assistantRow(split.main, split.mainCount, { on: state.staffOn, noun: state.noun })
      : null;
    if (take.length) {
      if (split.mainCount) body.append(renderAssistantRow(row));
      const lines = split.others.map(other => ({
        ...other,
        line: otherTeamLine(other.plan, other.count, {
          on: Boolean(row?.on && row.can),
          noun: state.noun
        })
      }));
      for (const { line } of lines) body.append(renderOtherTeamLine(line));
      const groups = reviewPlacement(take);
      const joining = [
        ...(row?.on && split.mainCount ? [row.name] : []),
        ...lines.filter(o => o.line.joins).map(o => o.line.name)
      ];
      // The picture puts on each song the face of the assistant it gets.
      const faceFor = song => {
        const other = lines.find(
          o => o.plan.blueprintId && o.plan.blueprintId === song.blueprintId
        );
        const name = other ? (other.line.joins ? other.line.name : '') : row?.on ? row.name : '';
        return name ? faceMarkup(name, 20) : '';
      };
      body.append(
        renderPlacementReview(doc, el, {
          take,
          groups,
          choices: state.placement,
          homeName,
          staff: joining.length
            ? {
                name: joining.join(' and '),
                crew: joining.map(name => ({ name, face: faceMarkup(name, 28) })),
                badgeFor: lines.length ? faceFor : null,
                badge: faceMarkup(joining[0], 20),
                spoken: lines.length ? ` ${joining.join(' and ')} join their songs.` : ''
              }
            : null,
          noun: state.noun,
          onChange: selector => rerender(selector)
        })
      );
      const suggested = renderReviewAdvice(take);
      if (suggested) body.append(suggested);
    }
    if (take.length) {
      const files = el(doc, 'details', `${SHEET_CLASS}-files`);
      files.append(
        el(
          doc,
          'summary',
          null,
          `The ${take.length === 1 ? 'project file' : `${take.length} project files`}`
        )
      );
      const lines = el(doc, 'ul', `${SHEET_CLASS}-confirm`);
      for (const line of confirmLines(take)) lines.append(el(doc, 'li', null, line));
      files.append(lines);
      body.append(files);
    }
    const go = el(doc, 'button', 'modern-btn modern-btn-primary', words.button);
    go.type = 'button';
    go.setAttribute('data-sheet-put', '');
    go.disabled = !take.length;
    go.addEventListener('click', () => void confirmReview(take, row, go));
    const cancel = el(
      doc,
      'button',
      'modern-btn modern-btn-secondary',
      take.length ? 'Cancel' : 'Close'
    );
    cancel.type = 'button';
    cancel.addEventListener('click', () => close());
    if (take.length) footer.append(go);
    footer.append(cancel);
    if (!single) {
      const choose = el(doc, 'button', `${SHEET_CLASS}-link`, `Choose ${state.noun.many}`);
      choose.type = 'button';
      choose.setAttribute('data-sheet-choose', '');
      choose.addEventListener('click', () => {
        // The list starts with what the review takes ticked.
        state.ticked = new Set(take.map(item => item.id));
        state.loadMode = 'list';
        void load().then(() => focus());
      });
      footer.append(choose);
    }
  }

  // Pressed: the assistant plan is read again first. A plan that changed since
  // the person looked is shown again instead of being run, and the songs go
  // on the Map exactly as drawn (each folder's chosen place).
  async function confirmReview(take, row, button) {
    if (button.disabled) return;
    button.disabled = true;
    let staffing = null;
    if (row?.on && row.can) {
      staffing = await staffingForPress(take.length, take);
      if (current !== handle) return;
      if (!staffing) {
        changedMessage();
        return;
      }
    }
    const groups = placementChoices(take, manager?.data.page);
    const where = new Map();
    for (const group of groups) {
      const key = state.placement.get(group.id) || 'home';
      if (key !== 'home' && !group.options.some(o => o.key === key)) continue;
      for (const song of group.songs) where.set(song.id, key);
    }
    // In the order the picture draws them, so the results read the same way.
    const byName = (a, b) =>
      String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true });
    await run(
      take
        .slice()
        .sort(byName)
        .map(item => ({ ...item, mapChoice: where.get(item.id) || '' })),
      staffing
    );
  }

  // The repair of projects already on the map: re-read the plan, then the same
  // finish per project, in order, stopping at the first that fails. Nothing is
  // connected again.
  // A Base never asked folds its first approval into this press too.
  async function confirmRepair(items, button) {
    if (button.disabled) return;
    button.disabled = true;
    state.lastRun = null;
    const staffing = await staffingForPress(items.length);
    if (current !== handle) return;
    if (!staffing) {
      state.rowStaffing = await loadConnectedStaffing(api, state.rows);
      if (current !== handle) return;
      changedMessage();
      return;
    }
    await execute(
      items.map(item => ({ id: item.id, name: item.name, file: '' })),
      staffing,
      'repair'
    );
  }

  // One run, then its retained results (never an automatic close). The item
  // objects are kept: an explicit retry re-sends the same staffing request ids.
  // Closing the sheet stops what has not started; nothing is rolled back.
  async function execute(items, staffing, kind) {
    state.phase = 'running';
    state.progress = {};
    status.textContent = '';
    render();
    const result = await runSetup({
      client: api,
      items,
      staffing,
      shouldContinue: () => current === handle,
      onProgress: (item, phase, detail) => {
        state.progress[item.id] = {
          status: phase,
          stage: detail?.stage || '',
          staffing: detail?.staffing || null,
          message: detail?.message || ''
        };
        if (current === handle) render();
      }
    });
    // A project connected before its assistant failed is on the map: the map
    // and member lists show it, but it is not reported as fully set up.
    const connected = result.done.map(item => item.workspaceId);
    if (result.failed?.workspaceId) connected.push(result.failed.workspaceId);
    state.created.push(...connected.filter(Boolean));
    for (const item of result.done) {
      state.ticked.delete(item.id);
      state.repair.delete(item.id);
    }
    if (result.failed?.workspaceId) state.ticked.delete(result.failed.id);
    if (state.created.length) onDone({ workspaceIds: state.created.slice() });
    if (current !== handle) return; // closed while running: nothing more to show
    const previous = state.lastRun;
    // A retry continues the same confirmation: keep the rows it already showed.
    const run =
      previous && previous.retrying
        ? mergeRuns(previous, { items, result, staffing, kind })
        : { items, result, staffing, kind };
    state.lastRun = run;
    state.message =
      kind === 'repair'
        ? summarizeRepair(run.result, state.staffingPlan, state.noun)
        : summarizeRun(run.result, staffing, state.staffingPlan, state.noun);
    state.progress = {};
    state.phase = 'results';
    status.textContent = state.message;
    render();
    focus();
    void resolveRoutes(resultRows(run));
  }

  // The retry of the row that stopped, and the rows after it, under the same
  // confirmation and request ids.
  async function retry() {
    const run = state.lastRun;
    if (!run?.result?.failed) return;
    const start = run.items.findIndex(item => item.id === run.result.failed.id);
    if (start < 0) return;
    run.retrying = true;
    await execute(run.items.slice(start), run.staffing, run.kind);
  }

  // Each result row links to its workspace page, which is addressed by slug:
  // read it (nothing else) once the results show.
  async function resolveRoutes(rows) {
    const fetcher = fetchImpl || ((...args) => globalThis.fetch(...args));
    for (const row of rows) {
      if (!row.workspaceId || state.routes[row.workspaceId]) continue;
      try {
        const response = await fetcher(`/api/workspaces/${encodeURIComponent(row.workspaceId)}`, {
          headers: { Accept: 'application/json' }
        });
        const ws = response.ok ? await response.json() : null;
        if (ws?.folder_slug)
          state.routes[row.workspaceId] = `/workspaces/${encodeURIComponent(ws.folder_slug)}`;
      } catch (_) {
        // No link; the row still says what happened.
      }
    }
    if (current === handle && state.phase === 'results') render();
  }

  // Where each kind of recovery lives. None of them changes anything by being
  // opened; the person decides there.
  function recoveryHref(kind) {
    if (kind === 'settings') return '/settings';
    if (kind === 'agents') return '/agents';
    if (kind === 'sharing' && shelfRoute)
      return shelfRoute.replace(/#.*$/, '') + '#projectLibraryPanel';
    return '';
  }

  // The retained results: one row per confirmed project with its connection
  // and its assistant as separate facts, a link to the workspace, and the way
  // to settle anything that stopped.
  function renderResults(rows) {
    const list = el(doc, 'ul', `${SHEET_CLASS}-results`);
    list.setAttribute('data-sheet-results', '');
    for (const result of rows) {
      const row = el(doc, 'li', `${SHEET_CLASS}-result`);
      row.setAttribute('data-sheet-result', result.id);
      if (result.complete) row.classList.add('is-complete');
      const head = el(doc, 'div', `${SHEET_CLASS}-result-head`);
      head.append(
        el(
          doc,
          'span',
          `${SHEET_CLASS}-name`,
          [result.section?.breadcrumb, result.name].filter(Boolean).join(' / ')
        )
      );
      const route = result.workspaceId ? state.routes[result.workspaceId] : '';
      if (route) {
        const open = el(doc, 'a', `${SHEET_CLASS}-link`, 'Open');
        open.href = route;
        open.setAttribute('aria-label', `Open ${result.name}`);
        head.append(open);
      }
      row.append(head, el(doc, 'span', `${SHEET_CLASS}-hint`, result.connection));
      if (result.file) row.append(el(doc, 'small', `${SHEET_CLASS}-file`, result.file));
      if (result.placementNote)
        row.append(el(doc, 'small', `${SHEET_CLASS}-hint`, result.placementNote));
      if (result.assistant) row.append(el(doc, 'span', `${SHEET_CLASS}-hint`, result.assistant));
      if (result.recovery) {
        const href = recoveryHref(result.recovery.kind);
        if (href && result.recovery.label) {
          const fix = el(doc, 'a', `${SHEET_CLASS}-link`, result.recovery.label);
          fix.href = href;
          row.append(fix);
        } else if (result.recovery.kind === 'reload') {
          const review = el(doc, 'button', `${SHEET_CLASS}-link`, result.recovery.label);
          review.type = 'button';
          review.addEventListener('click', () => {
            state.lastRun = null;
            void load().then(() => focus());
          });
          row.append(review);
        }
      }
      list.append(row);
    }
    if (rows.some(row => row.section)) {
      const nodes = new Map(
        Array.from(list.children, n => [n.getAttribute('data-sheet-result'), n])
      );
      list.replaceChildren();
      for (const group of folderGroups(rows)) {
        const block = el(doc, 'li', `${SHEET_CLASS}-section`);
        block.append(el(doc, 'strong', null, group.label));
        const items = el(doc, 'ul', `${SHEET_CLASS}-rows`);
        items.append(...group.items.map(item => nodes.get(item.id)));
        block.append(items);
        list.append(block);
      }
    }
    return list;
  }

  function render() {
    const view = listView();
    body.replaceChildren();
    footer.replaceChildren();
    title.textContent =
      songSetup && state.phase === 'loading'
        ? 'Checking song workspace tools…'
        : `Choose ${state.noun.many} to put on the map`;
    consent.hidden = state.phase === 'loading';
    if (state.phase === 'loading') {
      subtitle.textContent = 'Reading the last scan…';
      body.append(el(doc, 'p', `${SHEET_CLASS}-empty`, 'One moment.'));
    } else if (state.phase === 'review') {
      renderReview();
    } else if (state.phase === 'move') {
      subtitle.textContent = 'Review Map grouping';
      body.append(
        renderMoveReview(doc, el, state.moveOffer, {
          back: () => {
            state.phase = 'list';
            render();
            focus();
          },
          apply: moveExisting
        })
      );
    } else if (state.phase === 'moving') {
      body.append(el(doc, 'p', null, 'Moving the confirmed workspaces…'));
    } else if (state.phase === 'results' && state.lastRun) {
      title.textContent =
        state.lastRun.kind === 'repair' ? 'Assistants added' : `Put on the map in ${homeName}`;
      subtitle.textContent = 'What happened';
      body.append(renderResults(resultRows(state.lastRun)));
      const failed = state.lastRun.result.failed;
      const recovery =
        failed && failed.stage === 'staffing'
          ? staffingRecovery(failed.reason)
          : failed
            ? { kind: 'retry' }
            : null;
      if (recovery?.kind === 'retry') {
        const again = el(
          doc,
          'button',
          'modern-btn modern-btn-primary',
          `Try ${failed.name} again`
        );
        again.type = 'button';
        again.setAttribute('data-sheet-retry', '');
        again.addEventListener('click', () => void retry());
        footer.append(again);
      }
      const back = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Back');
      back.type = 'button';
      back.addEventListener('click', () => {
        state.lastRun = null;
        void load().then(() => focus());
      });
      const done = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Close');
      done.type = 'button';
      done.addEventListener('click', () => close());
      footer.append(back, done);
    } else if (state.phase === 'repair') {
      subtitle.textContent = shownSubtitle(view);
      const count = view.repairing.length;
      body.append(
        el(
          doc,
          'p',
          `${SHEET_CLASS}-confirm-intro`,
          `Add the shared assistant to ${countNoun(count, state.noun)} already on the map:`
        )
      );
      const lines = el(doc, 'ul', `${SHEET_CLASS}-confirm`);
      for (const item of view.repairing) lines.append(el(doc, 'li', null, item.name));
      body.append(lines);
      // The same assistant row as the review: who joins or is hired, and for
      // a Base never asked, what its first approval covers.
      const row = assistantRow(state.staffingPlan, count, { noun: state.noun });
      body.append(renderAssistantRow(row, { switchable: false }));
      body.append(
        el(
          doc,
          'p',
          `${SHEET_CLASS}-hint`,
          'Nothing is put on the map again and no other workspace changes.'
        )
      );
      const go = el(doc, 'button', 'modern-btn modern-btn-primary', 'Add the assistant');
      go.type = 'button';
      go.disabled = !row.can || count === 0;
      go.addEventListener('click', () => void confirmRepair(view.repairing, go));
      const back = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Back');
      back.type = 'button';
      back.addEventListener('click', () => {
        state.phase = 'list';
        render();
        focus();
      });
      footer.append(go, back);
    } else {
      subtitle.textContent = shownSubtitle(view);
      if (!view.items.length) {
        body.append(
          el(
            doc,
            'p',
            `${SHEET_CLASS}-empty`,
            state.loadFailed
              ? 'The current shelf could not be read. Close and reopen to try again.'
              : `The last scan found no ${state.noun.many} to put on the map.`
          )
        );
      } else {
        renderBatchActions(view);
        body.append(renderRows(view));
        if (!state.readOnly && state.phase === 'list')
          for (const offer of existingGroupMoves(state.rows)) {
            const review = el(
              doc,
              'button',
              'modern-btn modern-btn-secondary',
              `Review moving ${offer.rows.length} into ${offer.group.label}`
            );
            review.type = 'button';
            review.addEventListener('click', () => {
              state.moveOffer = offer;
              state.phase = 'move';
              render();
              focus();
            });
            body.append(review);
          }
        if (state.nextCursor) {
          const more = el(
            doc,
            'button',
            'modern-btn',
            `Showing ${view.items.length} of ${state.total} · Load more ${state.noun.many}`
          );
          more.type = 'button';
          more.disabled = state.phase === 'running';
          more.addEventListener('click', () => void load(true));
          body.append(more);
        }
      }
      const go = el(doc, 'button', 'modern-btn modern-btn-primary', view.buttonLabel);
      go.type = 'button';
      go.disabled = view.buttonDisabled || state.phase === 'running';
      go.addEventListener('click', () => {
        // The ticked songs are what the review takes; it draws them.
        state.take = new Set(view.selected.map(item => item.id));
        state.takeBefore = undefined;
        state.unread = 0;
        state.phase = 'review';
        // The last run's status line is about that run, not this review.
        state.message = '';
        status.textContent = '';
        render();
        focus();
      });
      const cancel = el(doc, 'button', 'modern-btn modern-btn-secondary', 'Cancel');
      cancel.type = 'button';
      cancel.disabled = state.phase === 'running';
      cancel.addEventListener('click', () => close());
      // With only projects already on the map ticked, a disabled "Put 0 on the
      // map" beside the real action is just noise.
      const nothingToPlace =
        (view.repairing.length && view.selected.length === 0) ||
        !view.items.some(item => item.checkable) ||
        state.phase === 'running';
      if (!nothingToPlace) footer.append(go);
      if (view.repairing.length) {
        const repair = el(doc, 'button', 'modern-btn modern-btn-secondary', view.repairLabel);
        repair.type = 'button';
        repair.disabled = state.phase === 'running';
        repair.setAttribute('data-sheet-repair-go', '');
        repair.addEventListener('click', () => {
          state.phase = 'repair';
          state.message = '';
          status.textContent = '';
          render();
          focus();
        });
        footer.append(repair);
      }
      footer.append(cancel);
      if (shelfRoute) {
        const link = el(doc, 'a', `${SHEET_CLASS}-shelf`, shelfLabel);
        link.href = shelfRoute;
        footer.append(link);
      }
    }
    place();
  }

  // The Base's word for a song, when the opener did not give it.
  async function readNoun() {
    if (noun && noun.one && noun.many) return;
    try {
      const summary = await api.request('/summary');
      state.noun = {
        one: lowerNoun(summary?.words, { plural: false }),
        many: lowerNoun(summary?.words, { plural: true })
      };
    } catch (_) {
      // The neutral word stays.
    }
  }

  // The rows the review reads: the one song, the ticked songs, or every song
  // not on the map yet (paged, up to the one-press limit).
  async function loadReviewRows() {
    if (entryID) return { ...(await loadSetupRows(api, { entryID })), unread: 0 };
    if (state.take) {
      return { ...(await loadSetupRows(api, { entryIDs: [...state.take] })), unread: 0 };
    }
    const rows = [];
    let page;
    let cursor = '';
    let revision;
    do {
      page = await loadSetupRows(api, {
        sections: true,
        rootID: intakeRootID,
        cursor,
        connection: 'catalog_only',
        pageSize: 50
      });
      // Pages of one listing only: a shelf that changed between them is read
      // again from the start by reopening, never stitched together.
      if (cursor && page.revision !== revision)
        throw new Error('The shelf changed. Close and reopen to review current projects.');
      revision = page.revision;
      rows.push(...page.rows);
      cursor = page.nextCursor;
    } while (cursor && rows.length < TAKE_LIMIT);
    return {
      ...page,
      rows,
      nextCursor: '',
      unread: cursor ? Math.max(0, page.total - rows.length) : 0
    };
  }

  async function load(more = false) {
    const mode = more ? 'list' : state.loadMode;
    state.phase = 'loading';
    state.loadFailed = false;
    render();
    try {
      const [result, plan] = await Promise.all([
        mode === 'review'
          ? loadReviewRows()
          : loadSetupRows(api, {
              sections: !entryID,
              entryID,
              rootID: intakeRootID,
              cursor: more ? state.nextCursor : ''
            }),
        loadStaffingPlan(api, entryID),
        readNoun()
      ]);
      if (current !== handle) return;
      if (more && result.revision !== state.revision)
        throw new Error('The shelf changed. Reopen the sheet to review current projects.');
      state.rows = more ? [...state.rows, ...result.rows] : result.rows;
      state.nextCursor = result.nextCursor;
      state.total = result.total;
      state.revision = result.revision;
      state.readOnly = result.readOnly;
      state.missing = mode === 'review' ? result.missing || 0 : 0;
      state.unread = mode === 'review' ? result.unread || 0 : 0;
      state.staffingPlan = plan;
      state.basePlan = plan;
      const tools = songSetup && songToolsPrerequisite(state.rows, state, checkedTools);
      if (tools) {
        // Only the installer is on screen. It has its own consent; closing it
        // ends setup. Continue and skip both re-read the shelf, never a scan.
        root.remove();
        let outcome;
        try {
          outcome = await reviewTools(tools.offer, { canSkip: tools.canSkip });
          await onToolsClosed?.();
        } finally {
          if (current === handle) host.append(root);
        }
        if (current !== handle) return;
        if (outcome !== 'continue' && outcome !== 'skip') {
          close();
          return;
        }
        checkedTools.add(tools.offer.quest_id);
        state.ticked.clear();
        state.chosen = {};
        state.repair.clear();
        state.initialized = false;
        return load();
      }
      if (mode === 'review') {
        const view = reviewView();
        // Nothing the review could take (everything is on the map, nothing was
        // found, or only songs no app here opens are left): the list says why
        // row by row, and repairs assistants, instead of a review with nothing
        // to press. The songs ticked in the song list are always answered in
        // the review.
        const nothing = !view.take.length && !view.choosing.length && !state.missing;
        if (state.readOnly || (nothing && !state.take)) {
          state.loadMode = 'list';
          return load();
        }
        // The press asks for the take's own team when it holds one other
        // team's songs alone (plain-song-team R16).
        const split = teamSplit(plan, view.take);
        state.staffingPlan = split.main;
        state.staffOn = assistantRow(split.main, Math.max(1, split.mainCount), {
          noun: state.noun
        }).can;
        state.phase = 'review';
        void readAgentRecords();
      } else {
        const pageStaffing = await loadConnectedStaffing(api, result.rows);
        state.rowStaffing = more ? { ...state.rowStaffing, ...pageStaffing } : pageStaffing;
        for (const id of [...state.repair]) {
          if (!assistantState(state.rowStaffing[id], canGrantFirst()).repairable)
            state.repair.delete(id);
        }
        if (result.readOnly) {
          state.message = 'This Base is read-only; projects can only be viewed here.';
        }
        // Keep ticks the person already made (a reload after a run, or what
        // the review took); tick the single-file rows of a flat listing the
        // first time.
        if (
          !state.initialized &&
          !state.ticked.size &&
          !choose &&
          !batch &&
          !intakeRootID &&
          !state.nextCursor &&
          !state.rows.some(row => row.section)
        )
          state.ticked = defaultTicked(state.rows);
        state.initialized = true;
        for (const id of [...state.ticked]) {
          if (!state.rows.some(row => row.id === id && row.kind !== SETUP_KINDS.CONNECTED))
            state.ticked.delete(id);
        }
        state.phase = 'list';
      }
      if (manager && !readingSuggestions && current === handle) {
        readingSuggestions = true;
        void manager.read();
      }
    } catch (error) {
      state.rows = [];
      state.nextCursor = '';
      state.loadFailed = true;
      state.phase = 'list';
      state.message = error?.message || 'The library could not be read.';
    }
    status.textContent = state.message;
    render();
  }

  async function moveExisting(rows) {
    state.phase = 'moving';
    render();
    let count = 0;
    let problem = '';
    for (const row of rows) {
      if (current !== handle) break;
      try {
        await api.post(`/projects/${encodeURIComponent(row.id)}/map-group`, {
          confirm: true,
          review: row.mapMove.review
        });
        count++;
      } catch (err) {
        problem = err?.message || 'Review the remaining moves again.';
        break;
      }
    }
    if (count) onDone({ workspaceIds: rows.slice(0, count).map(row => row.workspaceId) });
    if (current !== handle) return;
    await load();
    status.textContent = `${count} moved. ${problem}`.trim();
    focus();
  }

  async function run(selected, staffing = null) {
    state.lastRun = null;
    await execute(
      selected.map(item => ({
        id: item.id,
        name: item.name,
        file: item.file,
        ...(item.mapChoice ? { mapChoice: item.mapChoice } : {}),
        ...(item.section ? { section: { ...item.section } } : {})
      })),
      staffing,
      'setup'
    );
  }

  const handle = { homeID, close, focus, root };
  current = handle;
  closeButton.addEventListener('click', () => close());
  doc.addEventListener('keydown', onKeydown, true);
  // A sheet opened from inside a modal dialog mounts in it: anything outside
  // an open modal dialog cannot be reached.
  const host = mount && typeof mount.append === 'function' ? mount : doc.body;
  host.append(root);
  render();
  focus();
  void load().then(() => {
    if (current === handle) focus();
  });
  return handle;
}

/** For tests and the cockpit: the sheet currently open, if any. */
export function currentLibrarySheet() {
  return current;
}
