// First-visit presentation only. Progression owns completion; the server owns
// eligibility/dismissal. Opening the suggestions is ephemeral, never stored.
import { HQ_LABELS as L } from './hq-labels.js';
import { STATE_WORDS } from './hq-stations-grid.js';
import { questRowView } from './quest-list.js';

export const FIRST_VISIT_MISSIONS = Object.freeze({
  note: 'pa-capture-first-note',
  brief: 'pa-first-brief',
  folder: 'pa-show-folder',
  notes: 'pa-second-brain'
});

// How the HQ's Quests panel starts a quest it can run without leaving HQ, by
// the owner this page already has (quests-one-list FR21): the folder goes to
// Home with a guided return, so the result shows back here (FR22); notes, a
// note and the brief open in place; the recent-apps scan and the weather setup
// run inside the panel itself (FR13). Every other quest follows the server's
// own action. This names behaviours, not a list of quests: the list is the
// server's.
const HQ_QUEST_RUNS = Object.freeze({
  [FIRST_VISIT_MISSIONS.folder]: 'workspace',
  [FIRST_VISIT_MISSIONS.notes]: 'notes',
  [FIRST_VISIT_MISSIONS.note]: 'note',
  [FIRST_VISIT_MISSIONS.brief]: 'brief',
  'pa-scan-recent-apps': 'apps',
  'pa-add-weather': 'weather'
});

// The panel paths a link into the HQ may ask for with `?quests=` (FR13): Home's
// rows for the two quests that run in the panel lead here.
export const HQ_QUESTS_PATHS = Object.freeze(['apps', 'weather']);

/** The panel path a `?quests=` link asks for, or '' for none or an unknown one. */
export function hqQuestsPath(search) {
  const path = new URLSearchParams(search || '').get('quests') || '';
  return HQ_QUESTS_PATHS.includes(path) ? path : '';
}

function homeURL(href) {
  return href === '/' || href.startsWith('/?') || href.startsWith('/#');
}

/**
 * One row of the HQ's Quests panel: quest-list.js's row view, plus how
 * pressing it starts the quest from HQ. `run` names an action the panel
 * performs itself ('workspace', 'email', 'notes', 'note', 'brief'); otherwise
 * `href` is where the row leads. `note` is the one line under the title: a
 * lock's reason, or where the quest leads when that is not HQ (FR21).
 */
export function hqQuestView(quest) {
  const row = questRowView(quest);
  if (row.done || row.locked) return { ...row, run: '', href: '', fix: null };
  let run = HQ_QUEST_RUNS[row.id] || '';
  // Connect a source, as the email setup: the HQ's own email path keeps the
  // mailbox's state and the guided return.
  if (!run && /^\/\?(.*&)?setup=email(&|$)/.test(row.href)) run = 'email';
  const href = run ? '' : row.href;
  const note =
    run === 'workspace' ? L.questOnHomeFolder : href && homeURL(href) ? L.questOnHome : '';
  return { ...row, run, href, note };
}

// The note step's quest is the only one the server can leave out of a loaded
// list: it cannot apply to someone who keeps no notes, or whose notes are their
// own vault Ori never writes to. Then there is nothing left to do for it:
// 'not_applicable'. The folder and brief quests always apply.
function missionState(mission, { missions, key } = {}) {
  if (!mission) {
    const loaded = Array.isArray(missions) && missions.length > 0;
    return loaded && key === 'note' ? 'not_applicable' : 'open';
  }
  if (mission.status === 'completed' || mission.completed_at) return 'completed';
  if (mission.status === 'skipped' || mission.skipped_at) return 'skipped';
  return 'open';
}

function stepState(missions, key) {
  const mission = (missions || []).find(m => m.id === FIRST_VISIT_MISSIONS[key]);
  return missionState(mission, { missions, key });
}

export function firstVisitResolved(missions) {
  if (!Array.isArray(missions)) return false;
  return ['note', 'brief', 'folder'].every(key => stepState(missions, key) !== 'open');
}

/**
 * Which Notes the HQ has, from the same source the first visit reads:
 * 'created' (a folder Ori set up and can write), 'own' (the person's own vault,
 * never written) or 'unset' (nothing usable yet). Tips and the suggestions both
 * ask this, so they cannot disagree about which Notes the person has.
 */
export function notesKind(notes) {
  if (notes?.source && notes.source.origin !== 'created_by_ori') return 'own';
  if (notes?.source?.origin === 'created_by_ori' && notes.status !== 'missing') return 'created';
  return 'unset';
}

// The station states a card shows when its part is up: running, not off.
const RUNNING_WORDS = new Set([STATE_WORDS.ready, STATE_WORDS.running, STATE_WORDS.needsYou]);

/**
 * What the assistant's greeting in the drawer says, from the same state the
 * suggestions read. Pure: the page passes what it draws.
 *
 * - `{ show: false }`: nothing to greet (the visit is not pending, its progress
 *   could not be read, or all three suggestions are resolved).
 * - `null`: not known yet (the missions or the Notes have not been read).
 * - `{ show: true, running, off, steps }`: the parts that are up and the parts
 *   that are off, as the page names them and in page order (Notes sits above the
 *   stations), and the three suggestions with their existing titles and hints.
 *   A card still being checked, and one in error, are in neither list.
 *
 * @param {object} input
 * @param {string} input.state first_visit_state from the server
 * @param {object[]|null} input.missions the progression missions, null until read
 * @param {object|null} input.notes the Notes source the first visit reads
 * @param {boolean} [input.resolvedOnLoad]
 * @param {boolean} [input.failed] the progress could not be read
 * @param {{label: string, stateWord: string}[]} [input.cards] the station cards drawn
 * @param {{label: string}[]} [input.folded] the stations folded under "Not in use yet"
 */
export function hqGreetingView({
  state = '',
  missions = null,
  notes = null,
  resolvedOnLoad = false,
  failed = false,
  cards = [],
  folded = []
} = {}) {
  if (state !== 'pending' || failed) return { show: false };
  if (!Array.isArray(missions) || !notes) return null;
  const view = firstVisitView({ state, missions, notes, resolvedOnLoad });
  if (view.allResolved) return { show: false };
  const kind = notesKind(notes);
  const running = kind === 'unset' ? [] : [L.notes];
  const off = kind === 'unset' ? [L.notes] : [];
  for (const card of Array.isArray(cards) ? cards : []) {
    if (RUNNING_WORDS.has(card.stateWord)) running.push(card.label);
  }
  for (const card of Array.isArray(folded) ? folded : []) off.push(card.label);
  return {
    show: true,
    running,
    off,
    steps: view.steps.filter(step => step.title !== L.firstNotesSetupTitle)
  };
}

export function firstVisitView({
  state = '',
  missions = null,
  notes = null,
  resolvedOnLoad = false
} = {}) {
  const loading = !Array.isArray(missions);
  const steps = [
    { key: 'folder', title: L.firstFolderDocuments, hint: L.firstFolderHint, action: 'folder' },
    { key: 'brief', title: L.firstBriefTitle, hint: L.firstBriefHint, action: 'brief' },
    { key: 'note', title: L.firstNoteTitle, hint: L.firstNoteHint, action: 'note' }
  ].map(step => {
    const status = loading ? 'open' : stepState(missions, step.key);
    return { ...step, state: status, resolved: status !== 'open', disabled: loading };
  });
  const [folder, brief, note] = steps;
  const kind = notesKind(notes);
  const ownVault = kind === 'own';
  const writable = kind === 'created';
  if (!writable) {
    note.title = ownVault ? L.notes : L.firstNotesSetupTitle;
    note.hint = ownVault ? L.firstNotesOwnVault : L.firstNotesSetupHint;
    note.action = 'notes';
    note.disabled ||= !notes;
  } else if (note.state === 'completed') note.hint = L.firstNoteDone;
  if (brief.state === 'completed') brief.hint = L.firstBriefDone;
  if (folder.resolved) {
    // This history belongs to the original folder mission, not the new tour.
    folder.title = L.firstFolderTitle;
    folder.hint =
      folder.state === 'completed' ? L.firstFolderDone : 'You skipped folder exploration.';
    folder.action = 'home';
  }
  const count = steps.filter(s => s.resolved).length;
  const allResolved = !loading && count === 3;
  const finishSilently = state === 'pending' && allResolved && resolvedOnLoad;
  return {
    card: state !== 'pending' || finishSilently ? 'none' : allResolved ? 'finished' : 'full',
    steps,
    count,
    loading,
    allResolved,
    finishSilently,
    layout: {
      guided: false,
      notes: true,
      hideEmptyNeeds: false,
      railAllUnderMore: false,
      foldedStations: true,
      stationKeys: null,
      hideNotesChecklist: state === 'pending'
    }
  };
}
