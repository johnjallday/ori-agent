import { clearLibraryReturn, readLibraryReturn, writeLibraryReturn } from './library-return.js';
import {
  FACT_COLUMNS,
  factCell,
  lastSavedLabel,
  libraryOpenAction,
  libraryOpenChoices,
  libraryOpenRoute,
  libraryOpenedMessage,
  libraryRequestError,
  lowerNoun,
  openSongChecking,
  openSongInApp,
  openSongInAppOutcome,
  projectWords,
  readLibraryPayload as payload,
  RECENT_SONGS_QUERY,
  recentSongs,
  songFactsLabel,
  songLineText,
  unheldFocus
} from './library-open.js';
import { setupFile } from './library-setup.js';
import { mountRecentProjects } from './music-recent-projects.js';
import { previewBlocker } from './music-map-finder.js';
import { openLibrarySheet } from './map-library-sheet.js';
import { acceptLines, suggestionRows } from './song-card-suggestions.js';
import { learnedView, renderLearned } from './song-learned.js';
import { setupQuestURL } from './setup-quest-links.js';
import { folderPickCopy } from './folder-pick-copy.js';
import { arrangementID, mountArrangementHistory } from './workspace-arrangement.js';
import { mountHomeArrangementPlanner } from './home-arrangement.js';
import { mountCollectionReview } from './home-collection-review.js';
import { mountHomeCollections } from './home-collections.js';
import { libraryFreshness } from './library-freshness.js';
import { STAR_HELD, saveStar, starLabel } from './library-stars.js';
import { confirmMessage, renderReadings, rulesMessage } from './library-reading.js';
import { askedEndWords, readingLineView } from './library-reading-line.js';
import { fillRunning, libraryFillOfferView, libraryFillView } from './library-fill.js';
import { songDetailsQuestion } from './song-details-question.js';
import {
  LibraryBrowserState,
  ReadEpoch,
  LIBRARY_FILTERS,
  LIBRARY_VIEWS,
  rangesIntent,
  readNavigation,
  saveNavigation,
  rowException,
  savedMetadataTime
} from './project-library-browser.js';
import { workspacePageURL } from './workspace-routes.js';
import { mountLibraryFiles, boundedPreview } from './project-library-files.js';
import {
  GroupedList,
  activeGrouping,
  headingLabel,
  headingPlace,
  viewerTimeZone,
  TAGS_GROUPING
} from './project-library-groups.js';
import {
  TAG_MAX,
  TAGS_PER_SONG,
  addTagsPatch,
  editableFields,
  kindRow,
  listKindOf,
  noTagsText,
  removeTagsPatch,
  setTagsPatch,
  storedTagValues,
  tagAddChoices,
  tagBulkResultText,
  tagChoice,
  tagKey,
  tagList,
  tagOffers,
  tagRemoveOptions,
  tagSavedText,
  tagSkippedText,
  tagUses,
  tagsField,
  typedTags,
  underKindText
} from './project-library-tags.js';
import {
  LIST_UNDO_MS,
  editListButton,
  editTagList,
  keptText,
  listChangeView,
  listFocusTarget,
  listNouns,
  renderTagListEditor,
  typedListWord
} from './project-library-tag-list.js';
import {
  TagRoundView,
  asksForTags,
  inlineTagReview,
  newTagsLineView,
  renderTagAsk,
  tagsLineView,
  typedError,
  undoEntries
} from './project-library-tag-round.js';
import { FoldersView, foldersLineView } from './project-library-folders.js';

export { libraryFreshness, STALE_SCAN_MS } from './library-freshness.js';

// The open helpers moved to library-open.js so the setup pop-up can share them
// without loading this module on every page; existing importers keep working.
export {
  lastSavedLabel,
  libraryOpenAction,
  libraryOpenChoices,
  libraryOpenRoute,
  libraryOpenedMessage,
  songFactsLabel
} from './library-open.js';

// How often the page looks again while a fill runs.
const FILL_POLL_MS = 3000;
// An asked read is polled this often, for at most this long: the turn itself
// ends within a minute (home-songs-habits).
const READING_POLL_MS = 2000;
const READING_WATCH_MS = 120000;
// How long typing pauses before the Songs list asks again (B3).
export const TYPING_PAUSE_MS = 250;
// Team and settings' status line until its folders are read.
const FOLDERS_LOADING = 'Loading folders…';

function label(value) {
  return String(value == null || value === '' ? 'Unknown' : value).replaceAll('_', ' ');
}

export function operationKey(action) {
  return `library-${action}-${globalThis.crypto.randomUUID()}`;
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (tag === 'dialog') element.className = `${className || ''} ui-section`.trim();
  else if (className) element.className = className;
  if (value != null) element.textContent = String(value);
  return element;
}

// What to tell the user when the folder they chose for this Home cannot be used
// to continue, and whether choosing it again could help. `reason` is the
// library's own answer (picker/Home/package unavailable); `continuation` is the
// server's account of the carried collection (moved, changed or unavailable). Every message says the Home is ready and that nothing was connected,
// because no committed result is ever lost by a lost selection, and none of these
// is a reason to distrust a completed grant after an ordinary reload.
export function selectionRecovery({ reason = '', continuation = null } = {}) {
  switch (reason) {
    case 'picker_unavailable':
      return {
        repick: false,
        message:
          'The native folder picker is unavailable on this computer, so a folder cannot be chosen here. Your Base is unchanged. Use Ori desktop to add a folder.'
      };
    case 'provider_unavailable':
      return {
        repick: false,
        message:
          "This Base's package is unavailable, so its library is read-only. Choosing a folder again will not help; re-enable or reinstall the package, then reopen this Base. Nothing was changed."
      };
    case 'home_unavailable':
      return {
        repick: false,
        message: 'That Base could not be found, so nothing was connected. Reopen it from Home.'
      };
    default:
  }
  const kept = 'Your Base is ready and anything already connected is kept.';
  return {
    repick: true,
    message: `${folderPickCopy(continuation?.folder || 'the folder you chose earlier', continuation?.reason)} ${kept}`
  };
}

// A short, honest label for where one saved song stands, from the library's own
// eligibility state. It describes the last scan and the integrations installed
// now, never a live check of a project application, and it never promises an
// install: a format no reviewed integration supports is simply a catalog record
// (notes and session planning still work).
const ACTIVATION_STATE_LABELS = {
  review_available: 'Ready to review',
  file_choice_required: 'Needs a file choice',
  connected: 'Connected to a project workspace',
  link_needs_review: 'Saved link needs review',
  revoked_source: 'Discovery consent ended',
  unavailable: 'Not found at the last scan',
  unsupported_format: 'Catalog record only',
  project_provider_unavailable: 'Needs a project integration',
  home_provider_unavailable: 'Base package unavailable',
  provider_ambiguous: 'Integration needs review',
  folder_owned: 'Folder already used by another workspace',
  projects_side_by_side: 'Several projects side by side'
};

// The review of rows a scan would list as their songs (side-by-side songs):
// "<row>: 1 song becomes N songs." and what happens to what is written on the
// row. Nothing is applied until the owner confirms it.
export function splitReviewLines(splits) {
  const lines = [];
  for (const split of Array.isArray(splits) ? splits : []) {
    if (!split || typeof split.line !== 'string') continue;
    lines.push(split.line);
    const songs = Array.isArray(split.songs) ? split.songs.filter(Boolean) : [];
    const tags = Array.isArray(split.tags) ? split.tags.filter(Boolean) : [];
    if (split.continues) {
      const others = songs.filter(name => name !== split.continues);
      lines.push(`${split.continues} keeps everything written on the row.`);
      if (others.length)
        lines.push(
          `New: ${others.join(', ')}${tags.length ? `, with the tags ${tags.join(', ')}` : ''}.`
        );
      continue;
    }
    if (songs.length) lines.push(`The songs: ${songs.join(', ')}.`);
    if (tags.length) lines.push(`Each song gets the row's tags: ${tags.join(', ')}.`);
    const dropped = (Array.isArray(split.dropped) ? split.dropped : [])
      .map(item => item?.label)
      .filter(Boolean);
    if (dropped.length) lines.push(`Dropped from the row: ${dropped.join(', ')}.`);
  }
  return lines;
}

export function activationStateLabel(state) {
  // Own properties only: a state like "__proto__" or "toString" must not resolve
  // to something inherited from Object.prototype.
  return typeof state === 'string' && Object.hasOwn(ACTIVATION_STATE_LABELS, state)
    ? ACTIVATION_STATE_LABELS[state]
    : 'Setup status unknown';
}

// Where "Set up the project team" goes for a connected project: its own page,
// asking for the setup form of the first empty role the project's roster offers
// (primary, then required, then any). The roster is the project's own canonical
// read, so a role that is filled, read-only, or unknown is never requested; with
// nothing to fill (or no roster) it is just the project page. The role only
// selects which form opens: the page's own reviewed staffing does the rest.
export function projectTeamURL(route, rosterResponse) {
  const base = String(route || '');
  if (!/^\/workspaces\/[^/?#]+$/.test(base)) return '';
  const rows = Array.isArray(rosterResponse?.roles?.roles) ? rosterResponse.roles.roles : [];
  const empty = rows.filter(
    row =>
      row &&
      row.state === 'empty' &&
      !row.read_only &&
      typeof row.role_id === 'string' &&
      /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(row.role_id)
  );
  const pick = empty.find(row => row.primary) || empty.find(row => row.required) || empty[0];
  return pick ? `${base}?role=${encodeURIComponent(pick.role_id)}` : base;
}

const folderName = path =>
  String(path || '')
    .split(/[\\/]/)
    .filter(Boolean)
    .pop() || 'this folder';

// The one next step for an unfinished Home library, read from the library's own
// state and never inferred from files. It only names what to review next; every
// action still opens that step's own review and confirmation. An established
// Home (a connected folder with a finished scan) returns stage "ready" and shows
// nothing, so the shelf stays the place to browse and search.
//   collection: display name of the collection carried from intake, if known.
export function setupNextStep({ state = null, collection = '', carried = false } = {}) {
  if (!state) return { stage: 'unknown' };
  if (state.provider_read_only !== false) {
    return {
      stage: 'read_only',
      title: 'This Base’s package is unavailable',
      body: 'The library is read-only until the Base’s package is available again. Nothing was changed, and your saved notes and links are kept.',
      action: null
    };
  }
  const named = collection || '';
  if (state.initialized !== true && carried && named) {
    // The person already chose this collection, so starting the library is part of
    // setting it up. The button says so; the exact folder is then shown for its own
    // review, and a scan is reviewed after that.
    return {
      stage: 'not_initialized',
      title: `Set up the library for ${named}`,
      body: `${named} is waiting. This starts the Base’s library (it copies saved notes and exact project links), then shows you the exact folder to review. Nothing is read or scanned until you confirm the folder, and then the scan.`,
      action: { id: 'initialize', label: `Start library and review ${named}` }
    };
  }
  if (state.initialized !== true) {
    return {
      stage: 'not_initialized',
      title: named ? `Set up the library for ${named}` : 'Start this Base’s project library',
      body: `${named ? `${named} is waiting. ` : ''}Starting the library copies this Base’s saved notes and exact project links into it. It opens no folders and scans nothing; you review each next step separately.`,
      action: { id: 'initialize', label: 'Review library setup' }
    };
  }
  const roots = Array.isArray(state.roots) ? state.roots : [];
  const active = roots.filter(root => !root.revoked_at && !root.needs_review);
  if (!active.length) {
    const canPick = carried || state.picker_available !== false;
    return {
      stage: 'no_root',
      title: named ? `Connect ${named} to this Base` : 'Connect a folder to discover projects',
      body: canPick
        ? 'Connecting lets Ori read folder names and project markers only. Nothing is scanned until you review a scan.'
        : 'The native folder picker is unavailable here. Use Ori desktop to add a folder; your saved projects stay usable meanwhile.',
      action: canPick ? { id: 'add_folder', label: 'Review folder connection' } : null
    };
  }
  const unscanned = active.find(root => !root.last_scan);
  if (unscanned) {
    return {
      stage: 'not_scanned',
      title: `Scan ${folderName(unscanned.path)} once`,
      body: 'The folder is connected but has not been scanned. A scan reads folder names and project markers only, never project files.',
      action: { id: 'scan', label: 'Review scan', rootId: unscanned.id }
    };
  }
  const finished = active.some(
    root => root.last_scan.status === 'complete' || root.last_scan.status === 'partial'
  );
  if (!finished) {
    const failed = active[0];
    return {
      stage: 'scan_incomplete',
      title: 'The last scan did not finish',
      body: 'Anything already found is kept. Review a fresh scan when you are ready; nothing was changed.',
      action: { id: 'scan', label: 'Review scan again', rootId: failed.id }
    };
  }
  return { stage: 'ready' };
}

// The roots Rescan covers: connected (not disconnected, not awaiting a new
// grant) roots on the loaded list, in the server's order.
export function rescanRoots(state) {
  const roots = Array.isArray(state?.roots) ? state.roots : [];
  return roots.filter(root => root && root.id && !root.revoked_at && !root.needs_review);
}

export function libraryQuery({
  view = '',
  collectionID = '',
  collectionRevision = '',
  text = '',
  stage = '',
  status = '',
  format = '',
  rootID = '',
  connection = '',
  availability = '',
  priority = '',
  sort = 'name',
  direction = 'asc',
  cursor = '',
  folderSections = false,
  rangeParams = {},
  grouping = '',
  heading = '',
  timeZone = '',
  song = ''
} = {}) {
  const query = new URLSearchParams({ page_size: '25', sort, direction });
  for (const [key, value] of Object.entries(rangeParams)) query.set(key, value);
  for (const [key, value] of Object.entries({
    view,
    collection_id: collectionID,
    collection_revision: collectionRevision,
    text: text.trim(),
    stage,
    status,
    format,
    root_id: rootID,
    connection,
    availability,
    priority,
    cursor
  })) {
    if (value) query.set(key, value);
  }
  // The Songs dialog's headings (home-songs-group): the grouping, the heading
  // whose songs to read, the zone a year is read in and a song to show.
  if (grouping) {
    query.set('group', grouping);
    if (heading) query.set('heading', heading);
    if (timeZone && grouping === 'year') query.set('time_zone', timeZone);
    if (song && !cursor) query.set('song', song);
  }
  // The owner's own read: it adds each set-up song's workspace and the Home's
  // app, which a row's Open needs (the Songs dialog only).
  if (folderSections) {
    query.set('folder_sections', '1');
    query.set('tag_review', '1');
  }
  return query.toString();
}

// The kinds of a Home's column that hold a number its list sorts and ranges by
// (home-songs-list B6–B8). The column's ID and label come from the Home's
// declared tree; Ori names none of them.
const NUMBER_KINDS = new Set(['tempo', 'length', 'track_count']);
export const isNumberColumn = column => NUMBER_KINDS.has(column?.kind);
// The column a Home without a declared tree shows after Name.
export const LAST_SAVED_COLUMN = Object.freeze({
  id: 'last_saved',
  label: 'Last saved',
  kind: 'last_saved'
});

// rangeValue reads one typed end of a range: a number, or for a length m:ss,
// h:mm:ss or a number of minutes, in seconds. null for an empty end, NaN for
// one it cannot read.
export function rangeValue(text, kind) {
  const value = String(text ?? '').trim();
  if (!value) return null;
  const number = /^\d+(\.\d+)?$/;
  if (kind === 'length') {
    const parts = value.split(':');
    if (parts.length > 3 || !parts.every(part => number.test(part))) return NaN;
    if (parts.length === 1) return Number(parts[0]) * 60;
    return parts.reduce((total, part) => total * 60 + Number(part), 0);
  }
  return number.test(value) ? Number(value) : NaN;
}

// rangeParams turns the typed ranges of the Home's number columns into the
// request's lowest and highest values (min_<id>, max_<id>). error says which
// column cannot be read or has its lowest above its highest; nothing is sent
// then.
export function rangeParams(ranges, columns) {
  const params = {};
  for (const column of (columns || []).filter(isNumberColumn)) {
    const typed = ranges?.[column.id];
    if (!typed) continue;
    const min = rangeValue(typed.min, column.kind);
    const max = rangeValue(typed.max, column.kind);
    if (Number.isNaN(min) || Number.isNaN(max))
      return {
        params: {},
        column: column.id,
        error: `${column.label}: enter a number${column.kind === 'length' ? ' or m:ss' : ''}.`
      };
    if (min !== null && max !== null && min > max)
      return {
        params: {},
        column: column.id,
        error: `The lowest ${column.label} is above the highest.`
      };
    if (min !== null) params[`min_${column.id}`] = String(min);
    if (max !== null) params[`max_${column.id}`] = String(max);
  }
  return { params, column: '', error: '' };
}

// rangeLabel is a range as the applied filters line says it.
export function rangeLabel(column, typed) {
  const min = String(typed?.min || '').trim();
  const max = String(typed?.max || '').trim();
  if (min && max) return `${column.label} ${min}–${max}`;
  if (min) return `${column.label} from ${min}`;
  return max ? `${column.label} up to ${max}` : '';
}

// songRowAction is a row's one main button in the Songs dialog: the same one
// its row in Files has (workspace-files-tree.js songAction; B9). A song on the
// map opens in the app the server names for its own project file (open_app,
// open-in-live R6), or opens its workspace when it has none (R7); a song not
// on the map is put there where it was found at the last scan. Null on a
// read-only Home and for every other row, which keeps its pane.
export function songRowAction(row, { readOnly = true, app = null, formats = null } = {}) {
  if (!row?.id || readOnly) return null;
  if (row.connection === 'connected') {
    if (!row.workspace_id) return null;
    const own = row.open_app;
    if (!own?.name) return { kind: 'workspace', label: 'Open workspace' };
    return { kind: 'open', label: `Open in ${own.name}`, app: own.name };
  }
  const found = ['available', 'ambiguous'].includes(row.last_observed_availability);
  if (row.connection === 'catalog_only' && found && !unopenable(row, app, formats))
    return { kind: 'setup', label: 'Put on the map' };
  return null;
}

// unopenable is a song not on the map whose format the row already says no
// team on the Base takes alone. The Base's list says which formats exactly one
// team takes (song_formats.one; plain-song-team R8); a list without it keeps
// the Base's one app. Only what the row carries: no request per row.
function unopenable(row, app, formats) {
  if (!row?.format) return false;
  if (Array.isArray(formats?.one)) return !formats.one.includes(row.format);
  return Boolean(app?.format && row.format !== app.format);
}

// heldForReview is a song whose format two teams on the Base take (R10).
function heldForReview(row, formats) {
  return Boolean(
    row?.format && Array.isArray(formats?.ambiguous) && formats.ambiguous.includes(row.format)
  );
}

// songRowNote is what a row without a button says in its place: a song not on
// the map that no app on the Base opens, or that two plugins do. '' otherwise.
export function songRowNote(row, { readOnly = true, app = null, formats = null } = {}) {
  if (readOnly || row?.connection !== 'catalog_only' || !unopenable(row, app, formats)) return '';
  if (heldForReview(row, formats)) return 'More than one plugin on this Base opens it';
  return 'No app on this Base opens it';
}

// songRowBlocked says why a row has no main button, for Enter on it (B4).
export function songRowBlocked(row, { readOnly = true, app = null, formats = null } = {}) {
  const name = String(row?.name || 'This one');
  if (readOnly)
    return 'This Base is read-only right now, so nothing can be opened or put on the map here.';
  if (row?.connection === 'catalog_only' && heldForReview(row, formats))
    return `More than one plugin on this Base opens ${name}, so it cannot be put on the map until one of them is turned off.`;
  if (row?.connection === 'catalog_only' && unopenable(row, app, formats))
    return `No app on this Base opens ${name}, so it cannot be put on the map here.`;
  if (row?.connection === 'needs_review')
    return `${name} has a link to review first. Its pane says what changed.`;
  if (row?.connection === 'connected')
    return `${name} cannot be opened from here. Its pane says more.`;
  return `${name} was not found at the last scan, so it cannot be put on the map now.`;
}

// setupLineView is the Songs dialog's one line about workspaces: how many of
// the songs the Home keeps are on the map ("N of M on the map." stays word for
// word: the plugin's Songs page prints the same line), with the one button that
// opens the review: "Put all on the map" with nothing ticked, "Put N on the
// map" with N songs ticked that can go there. Ticks that are all on the map
// already leave nothing to take. When every song is on the map the button
// reviews their assistants instead. A read-only Home keeps the count and has
// no button. Hidden until both counts are known and there is a song to count.
export function setupLineView({
  kept,
  linked,
  readOnly = false,
  ticked = 0,
  selected = 0,
  toSetUp = null
} = {}) {
  if (!Number.isInteger(kept) || !Number.isInteger(linked) || kept <= 0 || linked < 0)
    return { visible: false, text: '', button: '', disabled: false };
  const all = linked >= kept;
  // The songs left are ones no app on the Base can put on the map (the
  // summary's whole-shelf count says none can): nothing to put there, so the
  // button reviews assistants as it does when every song is on the map.
  const nothingLeft = !all && selected === 0 && toSetUp === 0;
  const button = readOnly
    ? ''
    : all || nothingLeft
      ? 'Review workspace assistants'
      : selected > 0
        ? `Put ${ticked} on the map`
        : 'Put all on the map';
  return {
    visible: true,
    text: all ? `All ${kept} on the map.` : `${linked} of ${kept} on the map.`,
    button,
    disabled: !all && selected > 0 && ticked === 0
  };
}

// songSetupReview says whether a set-up from the list runs the full review:
// tools first, then the place on the Map and the assistant. Several songs of a
// music Home always do; one song does on a Home whose page carries the song
// setup mark, and keeps the plain review everywhere else.
export function songSetupReview({ entryID = '', songSetup = false, musicHandoff = false } = {}) {
  return Boolean(songSetup || (!entryID && musicHandoff));
}

const DIGEST_SETUP_NOTES = {
  setup_check_unavailable: 'project setup was not checked',
  home_provider_unavailable: 'project setup needs the Base’s installed package',
  project_provider_unavailable: 'project setup needs a compatible installed integration',
  provider_ambiguous: 'more than one installed integration needs review before setup'
};

// libraryDigestText renders the Home's model-free scan digest. The digest
// carries only IDs and counts; the folder name comes from the owner-only roots
// list the shelf already loaded, reduced to its last path segment. The scan's
// age is the freshness line's job, so the sentence never repeats a date.
export function libraryDigestText(digest, roots = []) {
  if (!digest || typeof digest !== 'object' || !digest.scan_id) return '';
  const count = value => (Number.isInteger(value) && value >= 0 ? value : 0);
  const root = (Array.isArray(roots) ? roots : []).find(item => item?.id === digest.root_id);
  const name =
    String(root?.path || '')
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() || 'An approved folder';
  const projects = count(digest.projects);
  const parts = [`${projects} ${projects === 1 ? 'project' : 'projects'}`];
  if (count(digest.new) > 0) parts.push(`${count(digest.new)} new`);
  // A moved song kept its record; a folder that matched more than one record
  // was left alone rather than guessed at.
  if (count(digest.moved) > 0) parts.push(`${count(digest.moved)} moved`);
  // Each song is in one bucket: already connected, can be set up, or an
  // unsupported format. A file choice is part of "can be set up", not another
  // bucket, so the parts never add up to more than the projects found.
  if (count(digest.connected) > 0) parts.push(`${count(digest.connected)} already connected`);
  if (digest.setup_note) {
    parts.push(DIGEST_SETUP_NOTES[digest.setup_note] || 'project setup is unavailable');
  } else {
    const choices = count(digest.needs_file_choice);
    parts.push(
      `${count(digest.activatable)} can be set up${
        choices > 0 ? ` (${choices} ${choices === 1 ? 'needs' : 'need'} a file choice)` : ''
      }`
    );
    if (count(digest.unsupported_format) > 0)
      parts.push(`${count(digest.unsupported_format)} unsupported format`);
  }
  if (count(digest.unavailable) > 0) parts.push(`${count(digest.unavailable)} no longer found`);
  if (count(digest.relink_conflicts) > 0)
    parts.push(`${count(digest.relink_conflicts)} could not be matched`);
  let text = `${name}: ${parts.join(', ')}.`;
  if (digest.coverage === 'partial')
    text += ' Partial scan: folders it did not reach were left unchanged.';
  return text;
}

// Bulk field edits (library-upkeep FR16-FR19). "unknown" on the shelf is the
// empty stored value; priority uses the detail form's 0-5 and Clear.
export const BULK_UNDO_MS = 30_000;
const bulkStored = choice => (choice === 'unknown' ? '' : String(choice || ''));
export const BULK_FIELDS = {
  stage: {
    name: 'stage',
    control: 'projectLibraryBulkStage',
    patch: choice => ({ stage: bulkStored(choice) }),
    read: row => bulkStored(row.stage || 'unknown'),
    inverse: previous => ({ stage: previous || '' })
  },
  status: {
    name: 'status',
    control: 'projectLibraryBulkStatus',
    patch: choice => ({ status: bulkStored(choice) }),
    read: row => bulkStored(row.status || 'unknown'),
    inverse: previous => ({ status: previous || '' })
  },
  priority: {
    name: 'priority',
    control: 'projectLibraryBulkPriority',
    patch: choice => (choice === 'clear' ? { clear_priority: true } : { priority: Number(choice) }),
    read: row => (Number.isInteger(row.priority) ? row.priority : null),
    inverse: previous =>
      Number.isInteger(previous) ? { priority: previous } : { clear_priority: true }
  }
};

// The bar's controls for the Home's tags (home-songs-style 2.0).
const BULK_TAG_CONTROLS = [
  'projectLibraryBulkTagAdd',
  'projectLibraryBulkTagRemove',
  'projectLibraryBulkTagApply'
];

const BULK_SKIP_REASONS = {
  revision_changed: 'changed elsewhere',
  not_found: 'no longer in the library',
  too_many_tags: 'already full'
};

export function bulkCountText(count) {
  const n = Number.isInteger(count) && count > 0 ? count : 0;
  return `${n} ${n === 1 ? 'song' : 'songs'}`;
}

// " · 1 skipped (changed elsewhere)", or one part per reason when they differ.
export function bulkSkippedText(skipped) {
  const list = Array.isArray(skipped) ? skipped : [];
  if (!list.length) return '';
  const counts = new Map();
  for (const item of list) {
    const reason = BULK_SKIP_REASONS[item?.reason] || 'not changed';
    counts.set(reason, (counts.get(reason) || 0) + 1);
  }
  const reasons =
    counts.size === 1
      ? [...counts.keys()][0]
      : [...counts.entries()].map(([reason, n]) => `${n} ${reason}`).join(', ');
  return ` · ${list.length} skipped (${reasons})`;
}

// "Set stage to Mixing for 14 songs · 1 skipped (changed elsewhere)".
export function bulkResultText(field, choice, updated, skipped) {
  const songs = bulkCountText(updated);
  if (field === 'priority' && choice === 'clear')
    return `Cleared priority for ${songs}${bulkSkippedText(skipped)}`;
  const value = field === 'priority' ? String(choice) : label(choice);
  const shown = value.charAt(0).toUpperCase() + value.slice(1);
  return `Set ${field} to ${shown} for ${songs}${bulkSkippedText(skipped)}`;
}

const MOVED_PATH_MAX = 40;

// Long folders lose their start, never their end: the song's own folder name
// is the part worth reading.
function leftTruncate(text, max = MOVED_PATH_MAX) {
  const value = String(text);
  return value.length > max ? `…${value.slice(-(max - 1))}` : value;
}

// movedNoteText is the one-line note on a song a scan relinked (FR12):
// "Found at <new> (was <old>)", relative folders only. A move between two
// approved folders names each folder's last path segment too.
export function movedNoteText(moved, roots = []) {
  if (!moved || typeof moved !== 'object') return { text: '', full: '' };
  const list = Array.isArray(roots) ? roots : [];
  const rootName = id =>
    String(list.find(item => item?.id === id)?.path || '')
      .split(/[\\/]/)
      .filter(Boolean)
      .pop() || 'an approved folder';
  const crossRoot = moved.root_id !== moved.from_root_id;
  const place = (rootID, folder) => {
    const relative = typeof folder === 'string' ? folder : '';
    if (!crossRoot) return relative || rootName(rootID);
    return relative ? `${rootName(rootID)}/${relative}` : rootName(rootID);
  };
  const to = place(moved.root_id, moved.relative_folder);
  const from = place(moved.from_root_id, moved.from_relative_folder);
  return {
    text: `Found at ${leftTruncate(to)} (was ${leftTruncate(from)})`,
    full: `Found at ${to} (was ${from})`
  };
}

function movedNoteNode(moved, roots) {
  const note = movedNoteText(moved, roots);
  if (!note.text) return null;
  const element = node('small', 'project-library-moved', note.text);
  element.title = note.full;
  return element;
}

const RUN_SKIP_REASONS = {
  no_manager: 'no Manager is bound to this Base',
  no_model: 'the Manager has no tool-capable model configured',
  provider_unavailable: 'the Base provider is unavailable',
  unavailable: 'the Manager’s library tools are unavailable',
  superseded: 'a newer scan replaced this one',
  model_error: 'the model call failed',
  time_limit: 'the review ran out of time',
  interrupted: 'Ori stopped during the review'
};

const RUN_STOP_REASONS = {
  proposal_limit: 'It stopped at the three-suggestion limit.',
  time_limit: 'It stopped at the one-minute limit.',
  token_limit: 'It stopped at the token budget.',
  step_limit: 'It stopped at the step limit.',
  model_error: 'The model call failed after saving these.'
};

// A Home holds at most this many approved rules (workspace.MaxWorkspaceRules).
const MAX_HOME_RULES = 20;

// withYourRules is how many of the owner's rules a turn was given, as words:
// nothing for none, or for a receipt from before turns kept the count.
function withYourRules(count) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_HOME_RULES) return '';
  return ` with your ${count} ${count === 1 ? 'rule' : 'rules'}`;
}

// libraryRunText describes the Manager's bounded review of the digest's scan.
// It never implies a suggestion was applied.
export function libraryRunText(run) {
  if (!run || typeof run !== 'object') return '';
  const count = Number.isInteger(run.proposals) && run.proposals > 0 ? run.proposals : 0;
  if (run.status === 'started') return 'Manager review of this scan is in progress…';
  if (run.status === 'skipped')
    return `Manager review skipped: ${RUN_SKIP_REASONS[run.reason] || 'it could not run'}.`;
  if (run.status !== 'finished') return '';
  const model = String(run.model || '').trim();
  const who = model ? `The Manager (${model})` : 'The Manager';
  const found = count
    ? `left ${count} ${count === 1 ? 'suggestion' : 'suggestions'} for your review`
    : 'had no suggestions';
  const stop = RUN_STOP_REASONS[run.reason] ? ` ${RUN_STOP_REASONS[run.reason]}` : '';
  return `${who} reviewed this scan${withYourRules(run.rules)} and ${found}.${stop}`;
}

// briefRules is how many rules the turn that wrote the brief was given: the
// brief after a fill is that second turn's; a brief of another scan says none.
function briefRules(brief, run) {
  if (!run || typeof run !== 'object' || !brief?.scan_id || brief.scan_id !== run.scan_id) return 0;
  return run.after_fill && typeof run.after_fill === 'object' ? run.after_fill.rules : run.rules;
}

const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec'
];

// Why a Home that reads song details has no brief for its latest scan.
// `manager` is "your Portfolio Manager" (or "your Manager").
function briefMissingText(run, manager) {
  // The brief waits for a fill: its own turn, when there was one, says the rest.
  if (run?.after_fill && typeof run.after_fill === 'object')
    return briefMissingText({ ...run.after_fill, after_fill: null }, manager);
  if (run?.status === 'finished' && run.reason === 'filling')
    return `${manager[0].toUpperCase()}${manager.slice(1)} describes your collection once the details are filled in.`;
  if (run?.status === 'finished' && run.reason === 'not_filled')
    return `No brief yet: ${manager} did not ask for the details to be filled in.`;
  if (run?.status === 'started')
    return `${manager[0].toUpperCase()}${manager.slice(1)} is describing your collection…`;
  if (run?.status === 'skipped') {
    if (run.reason === 'no_model')
      return `No brief: set up a model so ${manager} can describe your collection.`;
    return `No brief for this scan: ${RUN_SKIP_REASONS[run.reason] || 'the review could not run'}.`;
  }
  if (run?.status === 'finished') {
    const stop = RUN_STOP_REASONS[run.reason] ? ` ${RUN_STOP_REASONS[run.reason]}` : '';
    return `No brief for this scan: ${manager} did not write one.${stop}`;
  }
  return '';
}

// libraryBriefView is the head of the Home's Manager section (D8): its title
// names the Manager's role on every Home; on a Home that reads song details it
// shows the Manager's collection brief with where it came from, or one line on
// why there is none. With the switch off there is no brief and nothing to
// explain (the switch says so). The brief is model text: only ever text.
export function libraryBriefView(page, run, songDetails = { state: 'on' }) {
  const label = String(page?.manager_label || '').trim();
  const manager = `your ${label || 'Manager'}`;
  const view = { title: `From ${manager}`, brief: null, note: '' };
  const brief = page?.brief;
  const text = typeof brief?.text === 'string' ? brief.text.trim() : '';
  if (text) {
    const at = new Date(brief.created_at);
    const when = Number.isNaN(at.getTime())
      ? ''
      : ` on ${SHORT_MONTHS[at.getMonth()]} ${at.getDate()}`;
    const by = String(brief.agent_name || '').trim() || label || 'the Manager';
    const model = String(brief.model || '').trim();
    const rules = withYourRules(briefRules(brief, run));
    view.brief = {
      text,
      provenance: `Written by ${by} after the scan${when}${rules ? `,${rules}` : ''}${model ? ` · ${model}` : ''}`
    };
  } else if ((run?.mode === 'brief' || run?.after_fill) && songDetails?.state === 'on') {
    view.note = briefMissingText(run, manager);
  }
  return view;
}

// libraryFeedbackText totals the owner's answers across suggestion kinds.
// It is shown to the owner only; nothing tunes itself from it.
export function libraryFeedbackText(feedback) {
  const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
  let accepted = 0;
  let dismissed = 0;
  for (const row of Array.isArray(feedback) ? feedback : []) {
    accepted += count(row?.accepted);
    dismissed += count(row?.dismissed);
  }
  if (!accepted && !dismissed) return '';
  return `Your answers to Manager suggestions so far: ${accepted} accepted, ${dismissed} dismissed.`;
}

// A suggestion's origin: the bounded scan review, or a Manager chat.
export function proposalSourceLabel(proposal) {
  // A song keeper's card suggestion comes from a ticket or chat in its song
  // (PRD #792 FR20), never from the Manager.
  if (proposal?.proposer_kind === 'keeper') return 'From the song’s assistant';
  if (proposal?.source === 'manager_model') {
    const model = String(proposal.model || '').trim();
    return model ? `From the scan review · ${model}` : 'From the scan review';
  }
  return 'From a Manager chat';
}

// Only queue navigation (opaque entry IDs and a user-confirmed retry) lives in
// this browser tab. Every item still requires a fresh server review and a
// distinct user confirmation; storage never grants folder/creator authority.
// librarySharingView words the Home's shared-assistant switch from the
// library read's `sharing`. Hidden when no installed blueprint opens this Home's
// songs, or the Home is read-only.
export function librarySharingView(sharing, readOnly = false, songDetails = null) {
  const state = String(sharing?.state || '');
  if (readOnly || !state || state === 'unavailable') return { visible: false };
  const role = String(sharing.role_label || 'assistant').trim();
  const agent = String(sharing.agent_name || '').trim();
  const view = {
    visible: true,
    checked: state === 'on' || state === 'stale',
    switchDisabled: state === 'stale',
    switchLabel: `Add my ${role} to songs I open`,
    note: '',
    action: null,
    dismiss: null,
    hired: null
  };
  // The Home has its assistant (assistant-reads-projects FR13): listed here,
  // with what it does, and never chatted with on the Home. The two switches
  // are independent (FR15): joining songs is this one, reading is song details.
  // The Base's own team's assistant (the Song Assistant) never reads a project
  // file and says so (plain-song-team R4, R19).
  const readsNothing = sharing.reads_nothing === true;
  if (sharing.hired && agent) {
    view.hired = {
      name: agent,
      notes: [
        state === 'on' ? 'Joins each song you open' : 'Not added to songs you open',
        readsNothing
          ? 'Works with notes, tickets and tags; cannot see inside the projects'
          : songDetails?.state === 'on'
            ? 'Reads your songs'
            : 'Reads your songs once song details are on'
      ]
    };
  }
  switch (state) {
    case 'on':
      view.note = agent
        ? `${agent} joins each song you open. File-only: it works with the project files.`
        : `Your ${role} is added to the first song you open, then joins each one.`;
      break;
    case 'off':
      view.note = `Songs you open get no agent. Turn this on to add your ${role} to them.`;
      break;
    case 'stale':
      view.note = `A plugin update changed your ${role}. Review it to keep adding it to the songs you open.`;
      view.action = { id: 'review', label: 'Review the updated assistant' };
      break;
    default:
      view.note = `Turn this on and your ${role} joins each song you open.`;
      // A Home set up before Homes hired their assistant: one offer, until it is
      // answered (assistant-reads-projects FR16). Nothing is granted silently.
      if (!sharing.offer_dismissed) {
        view.note = readsNothing
          ? `This Base has no ${role} yet. Add it now and it joins each song you open from another app. It works with the songs' notes, tickets and tags, and cannot see inside the projects.`
          : `This Base has no ${role} yet. Add it now and it joins each song you open, and reads your songs when song details are on.`;
        view.action = { id: 'hire', label: `Add your ${role}` };
        view.dismiss = { id: 'dismiss_offer', label: 'Not now' };
      }
  }
  if (sharing.assistant_missing && state === 'on') {
    view.note = `${agent || `Your ${role}`} is gone, so songs you open get no agent. The next one can get a new ${role}.`;
    view.action = { id: 'readd', label: 'Add the assistant again' };
  }
  return view;
}

// The library's intro: what reading this Home's folders does. A Home whose
// song-details switch is on also reads each project file's tempo, length and
// track count and, when the owner agreed to it, the track names, markers and
// regions typed into it.
export const LIBRARY_INTRO =
  'Discover project names and formats without opening project files, launching a project application or creating workspaces. Each scan is a separate choice; planning a session saves notes only.';

function songProjects(songDetails) {
  const app = String(songDetails?.app_name || '').trim();
  return app ? `each ${app} project's` : "each project's";
}

// What the switch reads, as one phrase after "reads": the numbers, and the names
// only when the Home's consent covers them (`names`), or when the switch is asked
// to turn on, which is the question that asks for them.
function songDetailsReads(songDetails, withNames) {
  const read = songProjects(songDetails);
  return withNames
    ? `${read} tempo, length and track count, and the track names, markers and regions typed into it`
    : `${read} tempo, length and track count`;
}

export function libraryIntroText(songDetails) {
  if (songDetails?.state !== 'on') return LIBRARY_INTRO;
  const reads = songDetailsReads(songDetails, Boolean(songDetails?.names));
  return `Discover project names and formats, and ${reads}, without launching a project application, creating workspaces or changing any file. Each scan is a separate choice; planning a session saves notes only.`;
}

// The switch's question lives in song-details-question.js, so every place that
// asks it says the same words.
export { SONG_DETAILS_QUESTION, songDetailsQuestion } from './song-details-question.js';

// The one notice a Home gets when it approved song details before an app plugin
// read them (FR46): who reads now, that it is the same facts, and where the
// switch is. Null when there is nothing to say.
export function songDetailsReaderNotice(songDetails) {
  const reader = String(songDetails?.reader_name || '').trim();
  if (!songDetails?.reader_notice || !reader) return null;
  return {
    text: `Song details are now read by ${reader}, not by Ori itself. It reads the same facts, and Ori keeps only those.`,
    dismiss: 'Got it'
  };
}

// songDetailsSwitchView words the Home's song-details switch from the library
// read's `song_details`. Only a Home that agreed (on its setup card, or to the
// offer to learn the songs) has it (state on or off); a read-only Home shows it
// disabled. The label says the switch covers names unless the Home's consent is
// the older numbers-only one, which can be widened with `upgrade`.
export function songDetailsSwitchView(songDetails, readOnly = false) {
  const state = String(songDetails?.state || '');
  if (state !== 'on' && state !== 'off') return { visible: false };
  const on = state === 'on';
  const names = on && Boolean(songDetails?.names);
  const numbersOnly = on && !names;
  // Who reads: the app plugin, by its own name. Ori keeps only the listed facts.
  // With no installed plugin that reads, nothing reads, and the note says what to
  // do: update the reviewed plugin that is installed, or install one. It is never
  // a silent blank (FR49).
  const reader = String(songDetails?.reader_name || '').trim();
  const update = String(songDetails?.reader_update || '').trim();
  let note;
  if (!reader) {
    note = update
      ? `Update ${update} to read songs.`
      : 'No installed plugin reads these songs yet. Install the app plugin to read them.';
  } else if (names)
    note = `${reader} reads ${songDetailsReads(songDetails, true)}. Ori keeps only those facts. Nothing is changed.`;
  else if (numbersOnly)
    note = `${reader} reads ${songDetailsReads(songDetails, false)}. Ori keeps only those facts. Nothing is changed.`;
  else
    note = `Scans read no project files. Turn this on to read ${songDetailsReads(songDetails, true)}, on the next scan.`;
  return {
    visible: true,
    checked: on,
    disabled: Boolean(readOnly),
    label: numbersOnly
      ? 'Read song details when scanning'
      : 'Read song details, track names and markers when scanning',
    note,
    upgrade: numbersOnly && !readOnly ? 'Also read track names, markers and regions' : '',
    notice: songDetailsReaderNotice(songDetails)
  };
}

// What the status line says after the switch changed.
export function songDetailsStatus(enabled) {
  return enabled
    ? 'Song details are on, with track names, markers and regions. The next scan reads them; nothing is scanned now.'
    : 'Song details cleared: tempo, length, track count, track names, markers and regions. Scans no longer read project files.';
}

const QUEUE_LIMIT = 100;
export function readActivationQueue(homeID, storage = globalThis.sessionStorage, now = Date.now()) {
  try {
    const saved = JSON.parse(storage?.getItem(`ori:library-queue:${homeID}`) || 'null');
    if (
      !saved ||
      saved.home_id !== homeID ||
      !Array.isArray(saved.ids) ||
      saved.ids.length < 1 ||
      saved.ids.length > QUEUE_LIMIT ||
      !Number.isInteger(saved.index) ||
      saved.index < 0 ||
      saved.index >= saved.ids.length ||
      !Number.isFinite(saved.created_at) ||
      now - saved.created_at > 24 * 60 * 60 * 1000 ||
      saved.created_at > now ||
      new Set(saved.ids).size !== saved.ids.length ||
      saved.ids.some(id => typeof id !== 'string' || !id || id.length > 160) ||
      (saved.id &&
        (typeof saved.id !== 'string' ||
          saved.id.length > 160 ||
          !Number.isInteger(saved.revision) ||
          saved.revision < 1))
    )
      return null;
    const pending = saved.pending;
    if (
      pending &&
      (pending.id !== saved.ids[saved.index] ||
        ![pending.token, pending.key].every(
          value => typeof value === 'string' && value.length > 0 && value.length <= 160
        ))
    )
      return null;
    return {
      home_id: homeID,
      ...(saved.id ? { id: saved.id, revision: saved.revision } : {}),
      ids: [...saved.ids],
      index: saved.index,
      created_at: saved.created_at,
      pending: pending ? { id: pending.id, token: pending.token, key: pending.key } : null
    };
  } catch (_) {
    return null;
  }
}

// recentlySavedView is the "Recently saved" section from one last_saved page:
// up to six songs with a save time, each with Open where the Home can open it,
// and its song facts when they are known. A read-only Home still shows its
// songs, without Open. No dated song: hidden.
export function recentlySavedView(page, now = new Date(), words = null, sharing = null) {
  const readOnly = page?.provider_read_only !== false;
  const rows = (Array.isArray(page?.rows) ? page.rows : []).filter(Boolean);
  const picks = readOnly
    ? rows.filter(row => lastSavedLabel(row.last_saved_at, now)).slice(0, 6)
    : recentSongs(rows);
  return {
    visible: picks.length > 0,
    cards: picks.map(row => ({
      row,
      name: String(row.name || '').trim() || 'This song',
      saved: lastSavedLabel(row.last_saved_at, now),
      facts: songFactsLabel(row.facts, words),
      open: libraryOpenAction(row, readOnly, sharing)
    }))
  };
}

// fieldsPatchLines words a fields patch for the confirm dialog, one line per
// changed field. Plugin fields (`extra`) read under their declared labels
// (PRD #792 FR29); a field the patch clears reads "None".
export function fieldsPatchLines(patch, words) {
  // The label has its own one-press edit, never this dialog (home-songs-style).
  const declared = editableFields(projectWords(words).fields);
  return Object.entries(patch || {}).flatMap(([key, value]) => {
    if (key === 'extra') {
      const extra = value && typeof value === 'object' ? value : {};
      return declared.map(
        field => `${field.label}: ${(extra[field.id] || []).join('; ') || 'None'}`
      );
    }
    if (key === 'clear_priority') return [`${label(key)}: Unset`];
    if (key === 'milestones') {
      const text = value
        .map(
          item =>
            `${item.label}${item.due_date ? ` · ${item.due_date}` : ''} · ${item.complete ? 'complete' : 'open'}`
        )
        .join('; ');
      return [`${label(key)}: ${text || 'None'}`];
    }
    if (Array.isArray(value)) return [`${label(key)}: ${value.join('; ') || 'None'}`];
    return [`${label(key)}: ${String(value || 'Not set')}`];
  });
}

// fieldsSuggestionText is a fields suggestion in one line for the shelf's
// suggestions list: "Next action → Send stems; Blockers → 2 lines (…)".
export function fieldsSuggestionText(fields, words) {
  return (
    suggestionRows(fields, words)
      .map(
        row => `${row.label} → ${row.value}${row.lines?.length ? ` (${row.lines.join('; ')})` : ''}`
      )
      .join('; ') || 'No fields'
  );
}

// extraFieldRows pairs each declared field's label with its stored lines, in
// declared order; a field with no value has no lines. The label is shown on
// its own (home-songs-style), so it is not one of these rows.
export function extraFieldRows(extra, words) {
  const stored = extra && typeof extra === 'object' ? extra : {};
  return editableFields(projectWords(words).fields).map(field => [
    field.label,
    (Array.isArray(stored[field.id]) ? stored[field.id] : []).filter(Boolean)
  ]);
}

// extraFieldValues reads the Edit dialog's plugin-field controls into the
// stored shape: a text field is one line, a list one line per entry; an
// empty control is left out. Returns { extra, error } with the control that
// broke a limit.
export function extraFieldValues(controls) {
  const extra = {};
  for (const { field, input } of controls) {
    const raw = String(input.value || '');
    const lines = (field.kind === 'list' ? raw.split(/\r?\n/) : [raw])
      .map(value => value.replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (!lines.length) continue;
    if (lines.length > 16 || lines.some(value => [...value].length > 240)) {
      return { extra: null, error: input };
    }
    extra[field.id] = lines;
  }
  return { extra, error: null };
}

// savedLine is one song's muted line, "Saved … · 14 tracks · 92 BPM · 3:41",
// with the facts half on data-song-facts for tests and styling.
function savedLine(className, saved, facts) {
  const line = node('small', className, songLineText(saved, facts));
  if (facts) line.dataset.songFacts = facts;
  return line;
}

// The surfaces a page can hold (home-songs-list 1.0). Team and settings holds
// the folder controls; the Home's Songs dialog holds the list of songs. A page
// built with neither name holds both halves, as the shelf once did.
export const LIBRARY_SURFACES = Object.freeze(['folders', 'songs']);

// songsDialogURL is the link that opens a Home's Songs dialog: on one song's
// pane when `song` names one, on one of its tabs when `tab` does. The link
// only opens the dialog and shows the pane; arriving never opens, sets up or
// ticks anything (home-songs-list B14). `round: 'new'` (and no song) opens the
// tagging round with the last scan's new songs first (lead-brings-up-tags): a
// view of the dialog that writes nothing until the owner presses Save.
export function songsDialogURL(workspaceSlug, { song = '', tab = '', round = '' } = {}) {
  const slug = String(workspaceSlug || '').trim();
  if (!slug) return '';
  const search = new URLSearchParams({ panel: 'songs' });
  if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/.test(String(song || ''))) {
    search.set('song', song);
    if (['overview', 'files', 'sessions'].includes(tab)) search.set('tab', tab);
  } else if (round === 'new') {
    search.set('round', 'new');
  }
  return workspacePageURL(slug, [], { search });
}

// This panel belongs to the exact Home. No browser path, child workspace ID,
// source-file content, or model call is accepted as an authority input.
// A specific suggestion or a song's own next action wins over the Base goal.
export function sessionGoalSuggestion(detail, suggestion) {
  return (
    suggestion?.goal ||
    detail.fields?.next_action ||
    detail.row?.next_action ||
    detail.studio_goal ||
    ''
  );
}

export class ProjectLibraryPanel {
  constructor({
    workspaceId,
    workspaceSlug = '',
    program,
    surface = '',
    songSetup = false,
    dialog = null,
    fetchImpl = globalThis.fetch
  } = {}) {
    this.workspaceId = String(workspaceId || '').trim();
    this.workspaceSlug = String(workspaceSlug || '').trim();
    this.surface = LIBRARY_SURFACES.includes(surface) ? surface : '';
    // hasSongs: this page lists the songs; hasFolders: it holds the folder
    // controls. Each half returns early from the other's work.
    this.hasSongs = this.surface !== 'folders';
    this.hasFolders = this.surface !== 'songs';
    // The Songs dialog, when the list lives in one: pop-ups the list opens
    // mount inside it, or a modal dialog would leave them unreachable.
    this.dialog = dialog;
    // A Home whose page carries the song setup mark: setting up even one song
    // from its list reviews tools, the place on the Map and the assistant.
    this.songSetup = Boolean(songSetup);
    // How many of the Home's songs have a workspace, for the dialog's set-up
    // line; null until read, and after a read that failed.
    this.linkedCount = null;
    // The Songs dialog's columns after Name (the Home's declared tree, from
    // the roots read) and the ranges typed for its number columns.
    this.columns = [LAST_SAVED_COLUMN];
    this.ranges = {};
    // How many songs are on the Base's shortlist; null on a Base without one.
    this.shortlist = null;
    // Star saves under way, and how many were ever started.
    this.starSaves = new Set();
    this.starTurn = 0;
    this.program = program || {};
    this.fetchImpl = (...args) => fetchImpl(...args);
    this.state = null;
    this.cursor = '';
    this.rows = [];
    // The grouped list as loaded (home-songs-group), or null when flat.
    this.grouped = null;
    this.searchGeneration = 0;
    this.listRead = new ReadEpoch();
    this.restoreRead = new ReadEpoch();
    this.resumeRead = new ReadEpoch();
    this.browser = new LibraryBrowserState({
      home: this.workspaceId,
      request: (...args) => this.request(...args),
      changed: () => this.renderBrowser()
    });
    this.loadedPages = 1;
    this.browserUser = '';
    this.arrangementHistoryGeneration = 0;
    this.searchInFlight = false;
    this.busy = false;
    this.selectedProjects = new Set();
    // The shelf row each selected song had when it was picked: its connection
    // (the setup queue takes catalog-only songs) and the fields revision and
    // values a bulk edit and its Undo send.
    this.selectedRows = new Map();
    this.bulkUndo = null;
    // The last library summary read, and Rescan's progress while it runs.
    this.summary = null;
    this.rescanProgress = null;
    this.queue = readActivationQueue(this.workspaceId);
    this.recentQueues = [];
    const fromOffer =
      new URLSearchParams(globalThis.location?.search || '').get('folder_offer_id') || '';
    // A carried collection is for Add folder, a folder control.
    this.offerID = this.hasFolders && fromOffer.length <= 160 ? fromOffer : '';
    // Collections chosen for this Home that the server reported, newest first.
    this.continuations = [];
  }

  // A Home reopened without its query string (new tab, bookmark, an address
  // that was rewritten) still knows which collection it was created from. The
  // server names it only by an opaque offer ID and only while it can still vouch
  // for the folder. Adopting that ID grants nothing: pick-offer, the root review
  // and the commit each re-verify the Home, provider and folder. More than one
  // ready collection is ambiguous, so none is chosen for the user.
  async restoreCollectionContinuation({ adopt = true } = {}) {
    if (!this.workspaceId) return;
    try {
      const response = await this.fetchImpl(
        `/api/personal-assistant/folder-digest/continuations?home_id=${encodeURIComponent(this.workspaceId)}`,
        { headers: { Accept: 'application/json' } }
      );
      if (!response.ok) return;
      const result = await payload(response);
      this.continuations = (Array.isArray(result.continuations) ? result.continuations : []).filter(
        item =>
          item &&
          typeof item.offer_id === 'string' &&
          item.offer_id !== '' &&
          item.offer_id.length <= 160
      );
      const ready = this.continuations.filter(item => item.state === 'ready');
      // An address that already names a collection wins; the read still tells us
      // its folder name for the setup card.
      if (adopt && !this.offerID && ready.length === 1) this.offerID = ready[0].offer_id;
    } catch (_) {
      // Purely advisory: without it the user chooses the folder as before.
    }
  }

  get panel() {
    return document.getElementById('projectLibraryPanel');
  }
  get readOnly() {
    return this.state?.provider_read_only !== false;
  }
  url(path = '') {
    return `/api/workspaces/${encodeURIComponent(this.workspaceId)}/assistant-program/library${path}`;
  }
  async request(path, options = {}) {
    const response = await this.fetchImpl(this.url(path), {
      headers: {
        Accept: 'application/json',
        ...(options.body ? { 'Content-Type': 'application/json' } : {})
      },
      ...options
    });
    const result = await payload(response);
    if (!response.ok) throw libraryRequestError(response, result);
    return result;
  }
  post(path, body = {}) {
    return this.request(path, { method: 'POST', body: JSON.stringify(body) });
  }
  // An OS file-manager request needs a fresh Home provider and exact child
  // link. The browser supplies no file path and never opens a DAW here.
  async showConnectedFolder(entryID, workspaceID, trigger) {
    await this.run(trigger, 'Checking the connected project folder…', async () => {
      const roots = await this.request('/roots');
      if (roots.provider_read_only !== false) {
        throw new Error('This Base is read-only; the folder cannot be shown.');
      }
      const current = await this.request(`/projects/${encodeURIComponent(entryID)}/activation`);
      if (current.state !== 'connected' || current.workspace_id !== workspaceID) {
        throw new Error('The project link changed; review the current connection first.');
      }
      const response = await this.fetchImpl(
        `/api/workspaces/${encodeURIComponent(workspaceID)}/project/show-folder`,
        { method: 'POST', headers: { Accept: 'application/json' } }
      );
      const result = await payload(response);
      if (!response.ok) {
        throw new Error(
          result.error?.message ||
            result.error ||
            'This computer could not show the project folder.'
        );
      }
      this.status('Project folder reveal requested on this computer. No DAW was started.');
    });
  }
  status(message) {
    const element = document.getElementById('projectLibraryStatus');
    if (element) element.textContent = message;
  }
  async run(trigger, message, work) {
    if (this.busy) return;
    this.busy = true;
    this.panel?.setAttribute('aria-busy', 'true');
    if (trigger) trigger.disabled = true;
    this.status(message);
    try {
      await work();
    } catch (error) {
      this.status(error.message || 'The library could not be updated. Nothing was confirmed.');
      if (error.reason === 'stale_review') {
        // The Home moved on while a review was open (even an inert review
        // advances its revision). Re-read it so the next review uses the current
        // one instead of conflicting again; nothing was granted.
        await this.refresh();
        this.status(
          'The library changed while you were reviewing, so nothing was granted. It has been refreshed; review again.'
        );
      }
    } finally {
      this.busy = false;
      this.renderQueueControls();
      this.panel?.setAttribute('aria-busy', 'false');
      if (trigger?.id === 'projectSetupNextAction' && trigger.closest?.('[hidden]')) {
        // The step finished and its card hid itself: keep keyboard focus on the
        // shelf rather than on a control that is no longer there.
        const heading = document.getElementById('projectLibraryTitle');
        heading?.setAttribute('tabindex', '-1');
        heading?.focus();
      } else if (
        trigger?.isConnected &&
        (Object.values(BULK_FIELDS).some(spec => spec.control === trigger.id) ||
          BULK_TAG_CONTROLS.includes(trigger.id)) &&
        !this.bulkTargets().length
      ) {
        const title = document.getElementById('projectLibraryTitle');
        if (title) {
          title.tabIndex = -1;
          title.focus();
        }
      } else if (trigger?.isConnected) {
        trigger.disabled =
          (trigger.id === 'projectLibraryAdd' &&
            (!this.state?.initialized ||
              this.readOnly ||
              (this.state.picker_available === false && !this.offerID))) ||
          (trigger.id === 'projectLibraryInitialize' && this.readOnly);
        if (
          !trigger.disabled &&
          !(trigger.id === 'projectLibraryInitialize' && this.state?.initialized)
        ) {
          trigger.focus();
        } else {
          const heading = document.getElementById('projectLibraryTitle');
          heading?.setAttribute('tabindex', '-1');
          heading?.focus();
        }
      }
    }
  }

  async init() {
    if (!this.workspaceId || !this.panel || !this.program?.is_station) return;
    if (this.surface === 'folders') {
      // A link saved before the list moved, to one song's session notes on
      // this page, now opens the Songs dialog on that song (B14).
      const saved = /^#project-session=([a-zA-Z0-9_-]{1,160})$/.exec(
        globalThis.location?.hash || ''
      );
      const route = saved && this.songsLink({ song: saved[1], tab: 'sessions' });
      if (route) {
        globalThis.location.replace(route);
        return;
      }
    }
    if (this.hasFolders) this.placeResume();
    this.panel.hidden = false;
    const jump = document.getElementById('projectLibraryJump');
    if (jump) {
      jump.hidden = false;
      // The songs are listed on the Home's own page now: the jump opens them.
      if (!this.hasSongs && this.songsLink()) jump.href = this.songsLink();
    }
    document
      .getElementById('projectLibraryRetry')
      ?.addEventListener('click', () => void this.refresh({ waitForResume: false }));
    document
      .getElementById('projectLibraryReadingAsk')
      ?.addEventListener('click', event => void this.askReading('', event.currentTarget));
    // The tags line's button opens a round of the songs with no tags
    // (home-songs-tagging).
    document
      .getElementById('projectLibraryTagsStart')
      ?.addEventListener(
        'click',
        () => void this.startTagRound({ first: this.tagReview?.suggested ? 'listed' : '' })
      );
    // The lead's suggestions list's line about new songs with no tags opens a
    // round on them first: here when this page holds the list, else in the
    // Base's Songs dialog (lead-brings-up-tags).
    document.getElementById('projectLibraryNewTagsStart')?.addEventListener('click', () => {
      if (this.readOnly) return;
      if (this.hasSongs) void this.startTagRound({ first: 'new' });
      else this.goToSongs({ round: 'new' });
    });
    // The count line's button opens the one review: the songs ticked in the
    // list, or every song not on the map yet when none is ticked.
    document.getElementById('projectLibrarySetupStart')?.addEventListener('click', event => {
      if (this.busy || this.readOnly) return;
      this.hideTagAsk();
      this.openSetupSheet(event.currentTarget, '', '', { ticked: this.queueIds() });
    });
    // The foot line's link opens the picture of the folders after they follow
    // the groups (home-songs-folders).
    document
      .getElementById('projectLibraryFoldersStart')
      ?.addEventListener('click', () => void this.startFolders());
    // A reviewed package upgrade may bring the package's words for the
    // shelf's facts and plugin fields (PRD #792 FR10): read them again
    // without a reload. The name is assistant-program.js's
    // PROVIDER_UPGRADED_EVENT.
    document.addEventListener?.('assistant-program:provider-upgraded', () => void this.refresh());
    document
      .getElementById('projectLibraryInitialize')
      ?.addEventListener('click', event => void this.initialize(event.currentTarget));
    document
      .getElementById('projectLibraryAdd')
      ?.addEventListener('click', event => void this.addFolder(event.currentTarget));
    document.getElementById('projectLibrarySearchForm')?.addEventListener('submit', event => {
      event.preventDefault();
      // A range that cannot be read, or whose lowest is above its highest,
      // says so and asks for nothing (home-songs-list B8).
      if (this.surface === 'songs' && !this.readRanges()) return;
      void this.search(false);
    });
    if (this.surface === 'songs') {
      // A heading sorts by its column; pressing it again reverses (B6).
      document.getElementById('projectLibraryHeadRow')?.addEventListener('click', event => {
        const button = event.target?.closest?.('[data-library-sort]');
        if (button) this.sortBy(button.dataset.librarySort);
      });
    }
    // "Last saved" means newest first; the direction stays the person's to change.
    document.getElementById('projectLibrarySort')?.addEventListener('change', event => {
      const direction = document.getElementById('projectLibraryDirection');
      if (event.currentTarget.value === 'last_saved' && direction) direction.value = 'desc';
      // The Songs dialog has no Find button: a new order applies at once.
      if (this.surface === 'songs') void this.search(false);
    });
    if (this.surface === 'songs') {
      document
        .getElementById('projectLibraryDirection')
        ?.addEventListener('change', () => void this.search(false));
      // Group by applies at once, like the order (home-songs-group).
      document
        .getElementById('projectLibraryGroup')
        ?.addEventListener('change', () => void this.search(false));
      const box = document.getElementById('projectLibrarySearch');
      box?.addEventListener('input', () => this.scheduleTypingSearch());
      box?.addEventListener('keydown', event => {
        if (event.key !== 'Enter' || event.isComposing) return;
        event.preventDefault(); // Enter opens; it never submits the filters.
        void this.openFirstRow();
      });
    }
    document
      .getElementById('projectLibraryMore')
      ?.addEventListener('click', () => void this.search(true));
    document
      .getElementById('projectLibrarySelectAll')
      ?.addEventListener('click', () => this.toggleSelectAll());
    document.getElementById('projectLibraryQueueResume')?.addEventListener('click', event => {
      void this.continueQueue(event.currentTarget);
    });
    document.getElementById('projectLibraryQueueDiscard')?.addEventListener('click', event => {
      void this.discardQueue(event.currentTarget);
    });
    document
      .getElementById('projectLibraryMoreRoots')
      ?.addEventListener('click', event => void this.moreRoots(event.currentTarget));
    document
      .getElementById('projectLibraryRescan')
      ?.addEventListener('click', event => void this.rescanAll(event.currentTarget));
    // Choosing a value applies it to every selected song; no second step.
    for (const [field, spec] of Object.entries(BULK_FIELDS)) {
      document.getElementById(spec.control)?.addEventListener('change', event => {
        const select = event.currentTarget;
        const choice = select.value;
        select.value = '';
        void this.applyBulk(field, choice, select);
      });
    }
    // Add to / Remove from <tags> (home-songs-style): a tag applies at once to
    // every ticked song; New opens a field beside them, and Enter there adds
    // what was typed (a comma separates several).
    document.getElementById('projectLibraryBulkTagAdd')?.addEventListener('change', event => {
      const select = event.currentTarget;
      const choice = tagChoice(select.value);
      select.value = '';
      if (choice?.kind === 'new') this.showBulkTagForm(true);
      else if (choice) void this.applyBulkTags('add', [choice.value], select);
    });
    document.getElementById('projectLibraryBulkTagRemove')?.addEventListener('change', event => {
      const select = event.currentTarget;
      const choice = tagChoice(select.value);
      select.value = '';
      if (choice?.kind === 'tag') void this.applyBulkTags('remove', [choice.value], select);
    });
    document.getElementById('projectLibraryBulkTagNew')?.addEventListener('submit', event => {
      event.preventDefault();
      const input = document.getElementById('projectLibraryBulkTagInput');
      const field = tagsField(this.projectWords());
      if (!input || !field) return;
      const typed = typedTags(input.value);
      if (typed.error) {
        input.setCustomValidity(this.tagInputError(field, typed.error));
        input.reportValidity?.();
        return;
      }
      void this.applyBulkTags(
        'add',
        typed.tags,
        document.getElementById('projectLibraryBulkTagApply')
      );
    });
    document
      .getElementById('projectLibraryBulkTagInput')
      ?.addEventListener('input', event => event.currentTarget.setCustomValidity(''));
    document
      .getElementById('projectLibraryBulkTagCancel')
      ?.addEventListener('click', () => this.showBulkTagForm(false));
    document
      .getElementById('projectLibraryBulkUndo')
      ?.addEventListener('click', event => void this.undoBulk(event.currentTarget));
    document
      .getElementById('projectSetupNextAction')
      ?.addEventListener('click', event => void this.runSetupNext(event.currentTarget));
    document
      .getElementById('projectLibrarySharingSwitch')
      ?.addEventListener('change', event => void this.setSharing(event.currentTarget));
    document
      .getElementById('projectLibrarySharingAction')
      ?.addEventListener('click', event => void this.runSharingAction(event.currentTarget));
    document
      .getElementById('projectLibrarySharingDismiss')
      ?.addEventListener('click', event => void this.runSharingAction(event.currentTarget));
    document
      .getElementById('projectLibraryFactsReadRetry')
      ?.addEventListener('click', event => void this.runFactsReadAction(event.currentTarget));
    document
      .getElementById('projectLibraryLearnAllow')
      ?.addEventListener('click', event => void this.answerLearn(true, event.currentTarget));
    document
      .getElementById('projectLibraryLearnDecline')
      ?.addEventListener('click', event => void this.answerLearn(false, event.currentTarget));
    document
      .getElementById('projectLibrarySongDetailsSwitch')
      ?.addEventListener('change', event => void this.setSongDetails(event.currentTarget));
    document
      .getElementById('projectLibrarySongDetailsNoticeDismiss')
      ?.addEventListener('click', event => void this.dismissSongDetailsNotice(event.currentTarget));
    document
      .getElementById('projectLibrarySongDetailsUpgrade')
      ?.addEventListener('click', () => this.askSongDetails(true));
    document
      .getElementById('projectLibrarySongDetailsAllow')
      ?.addEventListener('click', () => void this.answerSongDetails(true));
    document
      .getElementById('projectLibrarySongDetailsDecline')
      ?.addEventListener('click', () => void this.answerSongDetails(false));
    if (this.hasSongs) {
      this.initBrowser();
      await this.restoreBrowserNavigation();
    }
    if (this.hasFolders) await this.restoreCollectionContinuation();
    // The Songs dialog reads the Home each time it opens (open), not before.
    if (this.surface === 'songs') return;
    await this.refresh({ waitForResume: false });
    await this.resumeFromIntegration();
  }

  // The Songs dialog opened (home-songs-list B2, B14). The Home is read again,
  // so a Rescan or a switch changed on Team and settings shows now, and the
  // remembered filters, selection and tab come back. A link may name one song
  // and a tab: that song's pane is shown, and nothing else happens.
  // Overview can open a full subset or return from it to the main list.
  async open({ song = '', tab = '', round = '', view = '' } = {}) {
    if (!this.hasSongs) return;
    this.arrivalHandled = false;
    this.viewArrival = ['all', 'shortlist', 'suggested'].includes(view) ? view : '';
    this.linkArrival = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/.test(String(song || ''))
      ? { song, tab: ['overview', 'files', 'sessions'].includes(tab) ? tab : 'overview' }
      : null;
    // The grouping is kept; which headings were open is not (home-songs-group).
    this.grouped = null;
    // A round left open when the dialog closed is not reopened: the list is,
    // and a question left unanswered waits for the song's next Open.
    this.hideTagAsk();
    if (this.tagRound?.open) {
      this.tagRound.open = false;
      this.tagRound.clearUndo();
      this.tagRoundReturn = null;
      this.showTagRound(false);
    }
    // So is a picture of the folders (home-songs-folders).
    if (this.folders?.open) {
      this.folders.open = false;
      this.foldersReturn = null;
      this.showFolders(false);
    }
    await this.refresh({ waitForResume: false });
    await this.resumeFromIntegration();
    // The lead's line about new songs with no tags asked for the round on
    // them (lead-brings-up-tags); not over a song's pane.
    if (['new', 'listed'].includes(round) && !this.linkArrival)
      await this.startTagRound({ first: round });
  }

  // The link to this Home's Songs dialog, or '' without the Home's slug.
  songsLink(state = {}) {
    return songsDialogURL(this.workspaceSlug || this.program?.workspace_slug, state);
  }

  // Team and settings has no list: a control there that showed a song now
  // opens the Songs dialog on that song instead.
  goToSongs(state = {}) {
    const route = this.songsLink(state);
    if (route) globalThis.location.assign(route);
    else this.status('The song list could not be opened from here. Open it from the Base.');
  }

  // The Team and settings links to the list, in the Home's words. (The Songs
  // dialog's title is its button's words: home-songs.js.)
  renderSongsWords() {
    if (this.hasSongs) return;
    const words = this.projectWords();
    const browse = `Browse ${lowerNoun(words, { plural: true })}`;
    const jump = document.getElementById('projectLibraryJump');
    if (jump && this.songsLink()) jump.textContent = browse;
    const link = document.getElementById('projectLibrarySongsLink');
    const row = document.getElementById('projectLibrarySongsLinkRow');
    if (link && row && this.songsLink()) {
      link.href = this.songsLink();
      link.textContent = `Open ${words.noun_plural}`;
      row.hidden = !this.state?.initialized;
    }
  }

  // The Songs dialog's columns (home-songs-list B6–B8), from the roots read:
  // the headings after Name, the sort choices and the ranges of the number
  // columns. With the Home's song details off the number columns are absent,
  // and a line says so; nothing is read to fill them.
  renderColumns() {
    if (this.surface !== 'songs') return;
    const declared = (Array.isArray(this.state?.columns) ? this.state.columns : []).filter(
      column => column && typeof column.id === 'string' && typeof column.label === 'string'
    );
    this.columns = declared.length ? declared : [LAST_SAVED_COLUMN];
    const numbers = this.columns.filter(isNumberColumn);
    const head = document.getElementById('projectLibraryHeadRow');
    if (head) {
      for (const old of head.querySelectorAll('[data-library-column]')) old.remove();
      const action = head.querySelector('.project-library-action-column');
      for (const column of this.columns) {
        const th = node(
          'th',
          isNumberColumn(column)
            ? 'project-library-col-number'
            : `project-library-col-${column.kind}`
        );
        th.setAttribute('role', 'columnheader');
        th.setAttribute('scope', 'col');
        th.setAttribute('aria-sort', 'none');
        th.dataset.libraryColumn = column.id;
        const button = node('button', 'project-library-sort', column.label);
        button.type = 'button';
        button.dataset.librarySort = column.id;
        th.append(button);
        head.insertBefore(th, action || null);
      }
    }
    const sort = document.getElementById('projectLibrarySort');
    if (sort) {
      const kept = sort.value; // a reopened dialog keeps its order
      for (const old of sort.querySelectorAll('option[data-column-option]')) old.remove();
      const before = sort.querySelector('option[value="status"]');
      for (const column of numbers) {
        const option = node('option', '', column.label);
        option.value = column.id;
        option.dataset.columnOption = '';
        sort.insertBefore(option, before || null);
      }
      sort.value = kept;
    }
    // Ranges kept only for the columns shown now.
    this.ranges = Object.fromEntries(
      Object.entries(this.ranges).filter(([id]) => numbers.some(column => column.id === id))
    );
    this.renderRanges(numbers);
    document
      .getElementById('projectLibraryBrowser')
      ?.classList.toggle('has-facts', numbers.length > 0);
    const off = document.getElementById('projectLibraryColumnsOff');
    if (off) off.hidden = this.state?.song_details?.state !== 'off';
    const link = document.getElementById('projectLibraryColumnsOffLink');
    if (link && this.workspaceSlug)
      link.href = workspacePageURL(this.workspaceSlug, ['assistant'], {
        hash: 'projectLibrarySongDetails'
      });
  }

  // A lowest and a highest value for each number column (B8).
  renderRanges(numbers = this.columns.filter(isNumberColumn)) {
    const box = document.getElementById('projectLibraryRanges');
    if (!box) return;
    box.replaceChildren();
    for (const column of numbers) {
      const group = node('fieldset', 'project-library-range');
      group.append(node('legend', '', column.label));
      for (const [end, words] of [
        ['min', 'Lowest'],
        ['max', 'Highest']
      ]) {
        const label = node('label', '', `${words} `);
        const input = node('input', 'form-control');
        input.type = 'text';
        input.inputMode = column.kind === 'length' ? 'text' : 'decimal';
        input.autocomplete = 'off';
        input.maxLength = 16;
        input.placeholder = column.kind === 'length' ? 'm:ss' : '';
        input.dataset.rangeColumn = column.id;
        input.dataset.rangeEnd = end;
        input.value = this.ranges[column.id]?.[end] || '';
        input.setAttribute('aria-label', `${words} ${column.label}`);
        input.addEventListener('input', () => {
          if (!this.selectedProjects.size) return;
          this.clearBrowserSelection(
            'Selection cleared. Apply the filters to refresh the results.'
          );
          this.renderRows();
          this.renderQueueControls();
        });
        label.append(input);
        group.append(label);
      }
      box.append(group);
    }
  }

  // The typed ranges, checked: true and kept when every one can be read and no
  // lowest is above its highest; otherwise the status line says why, focus goes
  // to that column's lowest, and nothing is kept.
  readRanges() {
    const typed = {};
    for (const input of document.querySelectorAll?.('[data-range-column]') || []) {
      const value = String(input.value || '').trim();
      if (!value) continue;
      (typed[input.dataset.rangeColumn] ||= {})[input.dataset.rangeEnd] = value;
    }
    const checked = rangeParams(typed, this.columns);
    if (checked.error) {
      this.status(checked.error);
      [...(document.querySelectorAll?.('[data-range-column]') || [])]
        .find(input => input.dataset.rangeColumn === checked.column)
        ?.focus?.();
      return false;
    }
    this.ranges = typed;
    return true;
  }

  // A heading's press: its column, newest first for the last save and lowest
  // first for the others; the same heading again reverses the order (B6).
  sortBy(column) {
    const sort = document.getElementById('projectLibrarySort');
    const direction = document.getElementById('projectLibraryDirection');
    if (!sort || !direction || sort.disabled) return;
    if (sort.value === column) direction.value = direction.value === 'asc' ? 'desc' : 'asc';
    else {
      sort.value = column;
      direction.value = column === 'last_saved' ? 'desc' : 'asc';
    }
    if (sort.value !== column) return; // not a choice on this Home
    void this.search(false);
  }

  renderSortHeaders(query) {
    for (const button of document.querySelectorAll?.('[data-library-sort]') || []) {
      const th = button.closest?.('th');
      const sorted = query.sort === button.dataset.librarySort;
      th?.setAttribute(
        'aria-sort',
        sorted ? (query.direction === 'desc' ? 'descending' : 'ascending') : 'none'
      );
      button.disabled = query.view === 'recently_saved';
    }
  }

  // One cell of a declared column: its saved value, or a dash that says it is
  // not known.
  // What a row shows under one of the Songs dialog's columns, or "".
  columnValue(row, column) {
    return isNumberColumn(column)
      ? factCell(row.facts, column.kind)
      : column.kind === 'last_saved'
        ? lastSavedLabel(row.last_saved_at)
        : '';
  }

  columnCell(row, column) {
    const number = isNumberColumn(column);
    const value = this.columnValue(row, column);
    const cell = node(
      'td',
      number ? 'project-library-fact' : 'project-library-saved',
      value || '—'
    );
    if (!value) cell.setAttribute('aria-label', `${column.label} not known`);
    cell.dataset.columnLabel = column.label;
    return cell;
  }

  // The Home's switch for its shared assistant, and the one action that fixes
  // it when it cannot apply. It rides the library read: no extra fetch.
  renderSharing() {
    const section = document.getElementById('projectLibrarySharing');
    if (!section) return;
    this.renderMoreSharing(section);
    const view = librarySharingView(this.state?.sharing, this.readOnly, this.state?.song_details);
    // An Open label promises an assistant only while one will be added
    // (FR19): it follows the switch without fetching the songs again.
    for (const button of document.querySelectorAll('[data-library-open]')) {
      const row = (this.recentRows || []).find(
        item => String(item.id) === button.dataset.libraryOpen
      );
      const open = row ? libraryOpenAction(row, this.readOnly, this.state?.sharing) : null;
      if (open) button.setAttribute('aria-label', open.ariaLabel);
    }
    section.hidden = !view.visible;
    if (!view.visible) return;
    // Beside another team's section, each is headed by its assistant's role,
    // so the two read as a pair; alone it keeps its plain heading.
    const title = document.getElementById('projectLibrarySharingTitle');
    if (title) {
      const paired = (this.state?.more_sharing || []).length > 0 && this.state?.sharing?.role_label;
      title.textContent = paired ? this.state.sharing.role_label : 'Shared assistant';
    }
    const hired = document.getElementById('projectLibrarySharingHired');
    if (hired) {
      hired.hidden = !view.hired;
      const name = document.getElementById('projectLibrarySharingHiredName');
      if (name) name.textContent = view.hired?.name || '';
      const notes = document.getElementById('projectLibrarySharingHiredNotes');
      if (notes) {
        notes.replaceChildren(
          ...(view.hired?.notes || []).map(text => {
            const item = document.createElement('li');
            item.textContent = text;
            return item;
          })
        );
      }
    }
    const toggle = document.getElementById('projectLibrarySharingSwitch');
    if (toggle) {
      toggle.checked = view.checked;
      toggle.disabled = this.busy || view.switchDisabled;
    }
    const labelElement = document.getElementById('projectLibrarySharingLabel');
    if (labelElement) labelElement.textContent = view.switchLabel;
    const note = document.getElementById('projectLibrarySharingNote');
    if (note) note.textContent = view.note;
    const action = document.getElementById('projectLibrarySharingAction');
    if (action) {
      action.hidden = !view.action;
      action.textContent = view.action?.label || '';
      action.dataset.sharingAction = view.action?.id || '';
      action.disabled = this.busy;
    }
    const dismiss = document.getElementById('projectLibrarySharingDismiss');
    if (dismiss) {
      dismiss.hidden = !view.dismiss;
      dismiss.textContent = view.dismiss?.label || '';
      dismiss.dataset.sharingAction = view.dismiss?.id || '';
      dismiss.disabled = this.busy;
    }
  }

  // Each other song team's shared assistant, with its own switch and its own
  // offer (plain-song-team R17): the Song Assistant beside an app plugin's. The same
  // words as the Base-level one's; every request names the team by its digest.
  renderMoreSharing(anchor) {
    let holder = document.getElementById('projectLibrarySharingMore');
    if (!holder) {
      holder = node('div', 'project-library-sharing-more');
      holder.id = 'projectLibrarySharingMore';
      anchor.after(holder);
    }
    const sections = [];
    for (const sharing of this.state?.more_sharing || []) {
      const view = librarySharingView(sharing, this.readOnly, this.state?.song_details);
      if (view.visible) sections.push(this.moreSharingSection(sharing, view));
    }
    holder.replaceChildren(...sections);
  }

  moreSharingSection(sharing, view) {
    const id = `projectLibrarySharing-${String(sharing.team_digest || '').slice(0, 12)}`;
    const section = node('section', 'project-library-sharing');
    section.dataset.teamDigest = sharing.team_digest || '';
    const head = node('div', 'project-library-sharing-head');
    head.append(node('h3', '', sharing.role_label || 'Shared assistant'));
    const wrap = node('div', 'form-check form-switch project-library-sharing-switch');
    const toggle = node('input', 'form-check-input');
    toggle.type = 'checkbox';
    toggle.id = `${id}-switch`;
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-describedby', `${id}-note`);
    toggle.checked = view.checked;
    toggle.disabled = this.busy || view.switchDisabled;
    toggle.addEventListener('change', event => void this.setSharing(event.currentTarget, sharing));
    const label = node('label', 'form-check-label', view.switchLabel);
    label.htmlFor = toggle.id;
    wrap.append(toggle, label);
    head.append(wrap);
    section.append(head);
    if (view.hired) {
      const hired = node('div', 'project-library-sharing-hired');
      const notes = node('ul', 'project-library-sharing-hired-notes');
      notes.append(...view.hired.notes.map(text => node('li', '', text)));
      hired.append(node('span', 'project-library-sharing-hired-name', view.hired.name), notes);
      section.append(hired);
    }
    const note = node('p', 'project-library-sharing-note', view.note);
    note.id = `${id}-note`;
    section.append(note);
    for (const [entry, kind] of [
      [view.action, 'modern-btn modern-btn-primary'],
      [view.dismiss, 'modern-btn modern-btn-secondary']
    ]) {
      if (!entry) continue;
      const button = node('button', kind, entry.label);
      button.type = 'button';
      button.dataset.sharingAction = entry.id;
      button.disabled = this.busy;
      button.addEventListener(
        'click',
        event => void this.runSharingAction(event.currentTarget, sharing)
      );
      section.append(button);
    }
    return section;
  }

  // The Home's song-details switch and the intro that says what a scan reads.
  // Both ride the library read.
  renderSongDetails() {
    // The shared assistant's "Reads your songs" note follows this switch.
    this.renderSharing();
    const intro = document.getElementById('projectLibraryIntro');
    if (intro) intro.textContent = libraryIntroText(this.state?.song_details);
    const section = document.getElementById('projectLibrarySongDetails');
    if (!section) return;
    const view = songDetailsSwitchView(this.state?.song_details, this.readOnly);
    section.hidden = !view.visible;
    if (!view.visible) return;
    const toggle = document.getElementById('projectLibrarySongDetailsSwitch');
    if (toggle) {
      toggle.checked = view.checked;
      toggle.disabled = this.busy || view.disabled;
    }
    const label = document.getElementById('projectLibrarySongDetailsLabel');
    if (label) label.textContent = view.label;
    const note = document.getElementById('projectLibrarySongDetailsNote');
    if (note) note.textContent = view.note;
    // The one notice a Home gets when the app plugin took over the reading (FR46).
    const notice = document.getElementById('projectLibrarySongDetailsNotice');
    if (notice) {
      notice.hidden = !view.notice;
      const noticeText = document.getElementById('projectLibrarySongDetailsNoticeText');
      if (noticeText) noticeText.textContent = view.notice?.text || '';
      const noticeDismiss = document.getElementById('projectLibrarySongDetailsNoticeDismiss');
      if (noticeDismiss) {
        noticeDismiss.textContent = view.notice?.dismiss || '';
        noticeDismiss.disabled = this.busy;
      }
    }
    // A numbers-only Home can be widened to names, with the same question.
    const upgrade = document.getElementById('projectLibrarySongDetailsUpgrade');
    if (upgrade) {
      upgrade.hidden = !view.upgrade || Boolean(this.songDetailsAsking);
      upgrade.textContent = view.upgrade || '';
      upgrade.disabled = this.busy;
    }
    const ask = document.getElementById('projectLibrarySongDetailsAsk');
    if (ask) {
      ask.hidden = !this.songDetailsAsking;
      const text = document.getElementById('projectLibrarySongDetailsAskText');
      if (text) text.textContent = songDetailsQuestion(this.state?.song_details);
      for (const id of ['projectLibrarySongDetailsAllow', 'projectLibrarySongDetailsDecline']) {
        const button = document.getElementById(id);
        if (button) button.disabled = this.busy;
      }
    }
  }

  // Turning song details on reads track names, markers and regions as well as the
  // numbers, so the switch asks in words first and reads nothing until the owner
  // allows it; the same question widens an older numbers-only Home. Off needs no
  // question: it only removes.
  askSongDetails(open) {
    this.songDetailsAsking = Boolean(open);
    this.renderSongDetails();
    if (open) document.getElementById('projectLibrarySongDetailsAllow')?.focus();
  }

  async answerSongDetails(allowed) {
    if (this.busy) return;
    const button = document.getElementById('projectLibrarySongDetailsAllow');
    this.songDetailsAsking = false;
    this.renderSongDetails();
    if (!allowed) return;
    await this.changeSongDetails(button, true, true);
  }

  // "Got it" on the one notice: recorded on the Home's consent, so it is not shown
  // again. It changes nothing that is read and leaves the switch where it was.
  async dismissSongDetailsNotice(trigger) {
    if (!this.state?.song_details?.reader_notice || this.busy || this.readOnly) return;
    await this.run(trigger, 'Saving…', async () => {
      try {
        const result = await this.post('/song-details/notice', {
          request_id: `song-details-notice-${globalThis.crypto.randomUUID()}`
        });
        if (result?.song_details) this.state.song_details = result.song_details;
      } catch (error) {
        if (error.payload?.song_details) this.state.song_details = error.payload.song_details;
        throw error;
      } finally {
        this.renderSongDetails();
      }
    });
  }

  async setSongDetails(toggle) {
    if (!this.state?.song_details || this.busy || this.readOnly) return;
    if (toggle?.checked) {
      // Not on yet: the question comes first.
      toggle.checked = false;
      this.askSongDetails(true);
      return;
    }
    await this.changeSongDetails(toggle, false, false);
  }

  // Off clears every stored song fact on the server (numbers, track names, markers
  // and regions), so the facts lines go with it; on starts no scan, so there is
  // nothing to show until the next one. `names` is the owner's answer to the
  // question: the full wording, track names included.
  async changeSongDetails(toggle, enabled, names) {
    let changed = false;
    await this.run(
      toggle,
      enabled ? 'Turning song details on…' : 'Turning song details off…',
      async () => {
        try {
          const result = await this.post('/song-details', {
            request_id: `song-details-${globalThis.crypto.randomUUID()}`,
            enabled,
            names
          });
          if (result?.song_details) this.state.song_details = result.song_details;
          changed = true;
        } catch (error) {
          if (error.payload?.song_details) this.state.song_details = error.payload.song_details;
          throw error;
        } finally {
          this.renderSongDetails();
        }
      }
    );
    if (!changed) return;
    // Off cleared the facts and the brief written from them, and moved the
    // library's revision on: re-read the whole library so the lists, the
    // Manager section and the next review all start from the current one.
    await this.refresh();
    this.status(songDetailsStatus(enabled));
  }

  // team is one of more_sharing's views (another song team's assistant), or
  // null for the Base-level one: its requests name it by its digest, and its
  // answers never replace the Base-level view (plain-song-team R17).
  async postSharing(path, body, team = null) {
    const result = await this.post(path, {
      request_id: `sharing-${globalThis.crypto.randomUUID()}`,
      ...(team ? { team_digest: team.team_digest } : {}),
      ...body
    });
    if (this.state && result?.sharing) this.state.sharing = result.sharing;
    if (this.state && Array.isArray(result?.more_sharing))
      this.state.more_sharing = result.more_sharing;
    return result;
  }

  // A refused change's fresh view, put where it belongs.
  keepSharingAnswer(payload, team) {
    if (!payload?.sharing || !this.state) return;
    if (!team) {
      this.state.sharing = payload.sharing;
      return;
    }
    this.state.more_sharing = (this.state.more_sharing || []).map(view =>
      view.team_digest === team.team_digest ? payload.sharing : view
    );
  }

  async setSharing(toggle, team = null) {
    const sharing = team || this.state?.sharing;
    if (!sharing || this.busy) return;
    const enabled = Boolean(toggle?.checked);
    await this.run(
      toggle,
      enabled ? 'Turning the shared assistant on…' : 'Turning the shared assistant off…',
      async () => {
        try {
          await this.postSharing(
            '/sharing',
            enabled ? { enabled, team_digest: sharing.team_digest } : { enabled },
            team
          );
          this.status(
            enabled
              ? `Your ${sharing.role_label || 'assistant'} joins each song you open.`
              : 'Songs you open from now on get no agent. Songs already open keep theirs.'
          );
        } catch (error) {
          this.keepSharingAnswer(error.payload, team);
          throw error;
        } finally {
          this.renderSharing();
        }
      }
    );
  }

  async runSharingAction(trigger, team = null) {
    const sharing = team || this.state?.sharing;
    const id = trigger?.dataset?.sharingAction || '';
    if (!sharing || this.busy || !id) return;
    if (id === 'review') {
      const role = sharing.role_label || 'assistant';
      const accepted = await this.confirm(
        'Review the updated assistant',
        [
          `A plugin update changed what your ${role} is for this Base's songs.`,
          `${sharing.agent_name || `Your ${role}`} keeps its own model, instructions and tools.`,
          'It joins the songs you open from now on. Songs already open are unchanged.',
          'File-only: nothing here starts live control of the project app.'
        ],
        'Keep adding it',
        trigger
      );
      if (!accepted) return;
      await this.run(trigger, 'Saving your answer…', async () => {
        try {
          await this.postSharing(
            '/sharing',
            { enabled: true, team_digest: sharing.team_digest },
            team
          );
          this.status(`Your ${role} joins the songs you open again.`);
        } finally {
          this.renderSharing();
        }
      });
      return;
    }
    if (id === 'readd') {
      await this.run(trigger, 'Getting a new assistant ready…', async () => {
        try {
          await this.postSharing('/sharing/assistant', {}, team);
          this.status(`The next song you open gets a new ${sharing.role_label || 'assistant'}.`);
        } finally {
          this.renderSharing();
        }
      });
      return;
    }
    // The Home's offer (FR16): yes hires the assistant now; Not now is remembered.
    if (id === 'hire') {
      const role = sharing.role_label || 'assistant';
      await this.run(trigger, `Adding your ${role}…`, async () => {
        try {
          const result = await this.postSharing(
            '/sharing',
            { enabled: true, hire: true, team_digest: sharing.team_digest },
            team
          );
          const hired = team
            ? (result?.more_sharing || []).find(view => view.team_digest === team.team_digest)
            : result?.sharing;
          const name = hired?.agent_name || `Your ${role}`;
          this.status(`${name} is hired. It joins each song you open.`);
        } catch (error) {
          this.keepSharingAnswer(error.payload, team);
          throw error;
        } finally {
          this.renderSharing();
        }
      });
      return;
    }
    if (id === 'dismiss_offer') {
      await this.run(trigger, 'Saving your answer…', async () => {
        try {
          await this.postSharing('/sharing/offer', {}, team);
          this.status('Not now. The switch stays here if you change your mind.');
        } finally {
          this.renderSharing();
        }
      });
    }
  }

  // Shows the one next step of an unfinished library above the roster and
  // progression, so a fresh Home opens on what to do rather than on a level
  // meter. Pure navigation: the button only starts that step's own review.
  renderSetupNext() {
    const section = document.getElementById('projectSetupNext');
    if (!section) return;
    const collection =
      this.continuations.find(item => item.offer_id === this.offerID)?.folder || '';
    const step = setupNextStep({ state: this.state, collection, carried: Boolean(this.offerID) });
    this.setupStep = step;
    const visible = step.stage !== 'ready' && step.stage !== 'unknown';
    section.hidden = !visible;
    document.getElementById('assistantProgramPage')?.classList.toggle('is-setup-first', visible);
    if (!visible) return;
    document.getElementById('projectSetupNextTitle').textContent = step.title;
    document.getElementById('projectSetupNextBody').textContent = step.body;
    const action = document.getElementById('projectSetupNextAction');
    if (action) {
      action.hidden = !step.action;
      action.textContent = step.action?.label || '';
      action.disabled = this.busy;
    }
  }

  async runSetupNext(trigger) {
    const action = this.setupStep?.action;
    if (!action || this.busy) return;
    if (action.id === 'initialize')
      return this.initialize(trigger, { announced: /^Start library and /.test(action.label) });
    if (action.id === 'add_folder') return this.addFolder(trigger);
    if (action.id === 'scan') {
      const root = (this.state?.roots || []).find(item => item.id === action.rootId);
      if (root) return this.scanRoot(root, trigger);
    }
  }

  async refresh({ waitForResume = true } = {}) {
    const resume = this.resumeRead.begin();
    this.collectionBrowser?.invalidate();
    this.arrangementPlanning?.invalidate();
    this.arrangementHistoryGeneration++;
    const hide = (id, hidden) => {
      const element = document.getElementById(id);
      if (element) element.hidden = hidden;
    };
    hide('projectLibraryUnavailable', true);
    try {
      this.state = await this.request('/roots');
      const initialized = this.state.initialized === true;
      hide('projectLibrarySetup', initialized);
      // A tagging round open over the list keeps it aside (home-songs-tagging),
      // and so does a picture of the folders (home-songs-folders).
      hide('projectLibraryContent', !initialized || this.listAside());
      const add = document.getElementById('projectLibraryAdd');
      if (add) {
        add.hidden = !initialized || this.readOnly;
        add.disabled = this.state.picker_available === false && !this.offerID;
      }
      const initialize = document.getElementById('projectLibraryInitialize');
      if (initialize) initialize.disabled = this.readOnly;
      if (!initialized) {
        this.status(
          !this.hasFolders
            ? 'This Base has no song list yet. Set one up from Team and settings.'
            : this.readOnly
              ? 'The Base provider is unavailable. Saved library setup needs its exact installed package.'
              : 'No library yet. Review the saved project links before choosing a folder.'
        );
        if (!this.hasFolders) this.showUnavailable({ retry: false });
        this.linkedCount = null;
        this.renderSetupLine();
        // Arriving on an uninitialized Home used to skip both of these.
        if (this.hasFolders) this.renderSetupNext();
        this.focusArrival();
        return;
      }
      if (this.hasFolders) this.renderArrangementPlanning();
      if (this.hasSongs) {
        this.renderFormats();
        this.renderColumns(); // before the remembered sort and ranges come back
      }
      this.renderRoots();
      if (this.hasFolders) {
        this.renderSharing();
        this.renderSongDetails();
        this.renderSetupNext();
      }
      if (this.hasSongs) {
        await this.restoreQueue();
        this.renderQueueControls();
      }
      await this.loadSummary();
      await this.loadLinkedCount();
      this.renderSetupLine();
      this.renderSongsWords();
      this.renderReadingLine();
      this.renderTagsLine();
      if (this.hasFolders) {
        await this.renderReading();
        await this.renderRecent();
        await this.renderPendingLinks();
        await this.renderProposals({ loaded: true });
        await this.renderArrangementHistory();
      }
      if (this.hasSongs) {
        await this.renderCollections();
        await this.restoreBrowserResults();
      }
      if (
        this.hasFolders &&
        !this.readOnly &&
        this.state.picker_available === false &&
        !this.offerID
      )
        this.status(
          'The native folder picker is unavailable here. You can still review approved folders for another scan; use Ori desktop to add a folder.'
        );
      // Team and settings has no list whose answer replaces the loading line;
      // a message an action just set stays.
      const line = document.getElementById('projectLibraryStatus');
      if (!this.hasSongs && line?.textContent === FOLDERS_LOADING) this.status('');
    } catch (error) {
      if (this.state?.initialized === true) {
        // A library that was already on screen stays there. A failed re-read
        // means the current check is unavailable, not that saved projects
        // vanished, and hiding them would say otherwise. Nothing was changed.
        this.status(
          'Ori could not re-check this library just now, so this is what was last saved. Nothing was changed; reopen this Base to check again.'
        );
        if (this.hasFolders) this.renderSetupNext();
        if (!this.hasFolders) this.showUnavailable();
      } else {
        this.state = null;
        this.status(
          error.message || 'Could not load the Base library. Retry by reopening this Base.'
        );
        hide('projectLibraryAdd', true);
        hide('projectLibrarySetup', true);
        hide('projectLibraryContent', true);
        // The dialog still opens on an unreadable list, with Retry (B15).
        if (!this.hasFolders) this.showUnavailable();
        if (this.hasFolders) this.renderSetupNext(); // no state: the card hides rather than guessing
      }
    }
    this.focusArrival();
    // Even a slow or failed handoff request must not delay the catalog or an
    // explicit setup/suggestions arrival. A newer refresh supersedes this read.
    if (this.hasFolders && this.state?.initialized === true) {
      const notes = this.renderResume(resume);
      if (waitForResume) await notes;
    }
  }

  // The Songs dialog's line under its status when the list cannot be shown:
  // Retry for a read that failed, and the way to Team and settings, where a
  // Home sets up its song list.
  showUnavailable({ retry = true } = {}) {
    const row = document.getElementById('projectLibraryUnavailable');
    if (!row) return;
    row.hidden = false;
    const again = document.getElementById('projectLibraryRetry');
    if (again) again.hidden = !retry;
    const folders = document.getElementById('projectLibraryFoldersLink');
    if (folders && this.workspaceSlug) {
      folders.href = workspacePageURL(this.workspaceSlug, ['assistant'], {
        hash: 'projectLibraryPanel'
      });
      folders.hidden = retry;
    }
  }

  // Arriving from a map badge, an Action Center card, or a new Home lands on the
  // relevant heading once the page has rendered, instead of wherever the
  // browser's early hash scroll left it (the library sits below four panels and
  // is un-hidden late). Suggestions arrivals land on the suggestions heading; a
  // #projectLibraryPanel arrival lands on the unfinished-setup card when there is
  // one, else the shelf heading. Only the first render counts, so later
  // refreshes never take the user's focus back.
  focusArrival() {
    if (this.arrivalHandled) return;
    if (this.surface === 'songs') {
      // The Songs dialog: a link's song lands on its pane; otherwise the
      // cursor is in the search box (B3); with no list, on Retry.
      this.arrivalHandled = true;
      const pane = this.focusPane && this.browser.selected === this.handoffEntry;
      this.focusPane = false;
      if (pane) {
        // The linked song's row, when it is loaded, is brought into view too.
        [...(document.querySelectorAll?.('[data-library-entry]') || [])]
          .find(button => button.dataset.libraryEntry === this.handoffEntry)
          ?.closest?.('tr')
          ?.scrollIntoView?.({ block: 'nearest' });
      }
      const content = document.getElementById('projectLibraryContent');
      const target = pane
        ? document.getElementById('projectLibraryPaneTitle')
        : content && !content.hidden
          ? document.getElementById('projectLibrarySearch')
          : document.querySelector?.(
              '#projectLibraryUnavailable:not([hidden]) a:not([hidden]), #projectLibraryUnavailable:not([hidden]) button:not([hidden])'
            ) || document.getElementById('projectLibraryTitle');
      target?.focus?.({ preventScroll: true });
      if (pane && globalThis.matchMedia?.('(max-width: 900px)').matches) {
        // A narrow dialog shows the pane under its own controls, which can
        // fill the window: bring Back and the focused title to the top, as
        // choosing a song there does (details).
        const head = target?.closest?.('.project-library-pane-head') || target;
        head?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
      }
      return;
    }
    const hash = globalThis.location?.hash;
    let heading = null;
    if (this.mapNotesArrival && this.handoffEntry === this.mapNotesArrival) {
      heading = document.getElementById('projectLibraryPaneTitle');
    } else if (hash === '#projectLibraryProposals') {
      const section = document.getElementById('projectLibraryProposals');
      if (section && !section.hidden) {
        const management = document.getElementById('projectLibraryManagement');
        if (management) management.open = true;
      }
      heading =
        section && !section.hidden
          ? document.getElementById('projectLibraryProposalsTitle')
          : document.getElementById('projectLibraryTitle');
    } else if (hash === '#projectLibraryPanel') {
      const next = document.getElementById('projectSetupNext');
      heading =
        next && !next.hidden
          ? document.getElementById('projectSetupNextTitle')
          : document.getElementById('projectLibraryTitle');
    } else if (hash === '#projectLibraryReading') {
      // The Songs list's line opens the review of how the songs are kept.
      const section = document.getElementById('projectLibraryReading');
      heading =
        section && !section.hidden
          ? document.getElementById('projectLibraryReadingTitle')
          : document.getElementById('projectLibraryTitle');
    } else if (hash === '#projectLibrarySongDetails' || hash === '#projectLibrarySharing') {
      // A song card or Map vacancy links to an existing control, never an
      // action: only the owner on the freshly read shelf can change consent.
      const sectionId = hash.slice(1);
      const section = document.getElementById(sectionId);
      const shown = section && !section.hidden;
      if (shown) {
        const management = document.getElementById('projectLibraryManagement');
        if (management) management.open = true;
      }
      heading = shown
        ? document.getElementById(`${sectionId}Title`)
        : document.getElementById('projectLibraryTitle');
    } else {
      return;
    }
    this.arrivalHandled = true;
    if (!heading) return;
    heading.setAttribute('tabindex', '-1');
    heading.scrollIntoView?.({ block: 'start' });
    heading.focus?.({ preventScroll: true });
  }

  async renderPendingLinks() {
    const section = document.getElementById('projectLibraryPendingLinks');
    const container = document.getElementById('projectLibraryPendingRows');
    if (!section || !container) return;
    container.replaceChildren();
    section.hidden = true;
    let pending;
    try {
      pending = await this.request('/linked-projects/pending');
    } catch (_) {
      return; // A failed verification never suggests an unverified association.
    }
    if (!pending.total || this.readOnly) return;
    section.hidden = false;
    for (const project of pending.rows || []) {
      const card = node('article', 'project-library-resume-card');
      const heading = node('h4', '', project.name);
      const button = node(
        'button',
        'modern-btn modern-btn-secondary',
        `Review ${project.name} for this shelf`
      );
      button.type = 'button';
      button.addEventListener(
        'click',
        () =>
          void this.run(button, 'Checking the exact linked project…', async () => {
            const id = encodeURIComponent(project.workspace_id);
            const review = await this.post(`/linked-projects/${id}/review`, {
              revision: pending.revision
            });
            if (
              !(await this.confirm(
                `Add ${review.project_name} to this shelf?`,
                [
                  review.link_only
                    ? 'No approved scan matched this project. Add link-only metadata without a discovery folder grant.'
                    : 'Reuse the exact saved discovery record; preserve its notes and observations.',
                  'The project workspace is already connected. This does not create a project, scan, read its file, staff an agent, or open a DAW.'
                ],
                'Add linked project',
                button
              ))
            ) {
              await this.refresh(); // Even a canceled review advances Home revision.
              return;
            }
            try {
              await this.post(`/linked-projects/${id}/commit`, {
                review_token: review.token,
                idempotency_key: operationKey('associate-linked-project'),
                confirm: true
              });
            } catch (error) {
              await this.refresh();
              throw error;
            }
            await this.refresh();
            this.status(`${review.project_name} is now represented on this shelf.`);
          })
      );
      card.append(heading, button);
      container.append(card);
    }
    if (pending.total > pending.rows.length)
      container.append(
        node(
          'p',
          '',
          `${pending.total - pending.rows.length} more linked projects remain; review these first and refresh.`
        )
      );
  }

  renderArrangementPlanning() {
    const container = document.getElementById('projectLibraryArrangementPlanning');
    if (
      !container ||
      (this.arrangementPlanning && this.arrangementPlanningHomeID === this.workspaceId)
    )
      return;
    container.replaceChildren();
    const homeID = this.workspaceId;
    const epoch = (this.arrangementPlanningEpoch || 0) + 1;
    this.arrangementPlanningEpoch = epoch;
    this.arrangementPlanningHomeID = homeID;
    const isCurrent = () => this.workspaceId === homeID && this.arrangementPlanningEpoch === epoch;
    this.arrangementPlanning = mountHomeArrangementPlanner(container, {
      homeID,
      isCurrent,
      request: (path, options) => {
        if (!isCurrent()) throw new Error('Base changed');
        return this.request(path, options);
      },
      onSaved: () => this.renderArrangementHistory()
    });
  }

  async renderCollections() {
    const container = document.getElementById('projectLibraryCollectionBrowser');
    if (!container) return;
    this.collectionBrowser?.invalidate();
    const home = this.workspaceId;
    const generation = (this.collectionGeneration || 0) + 1;
    this.collectionGeneration = generation;
    const current = () => home === this.workspaceId && generation === this.collectionGeneration;
    this.collectionBrowser = mountHomeCollections(container, {
      isCurrent: current,
      onSelect: async collection => {
        if (!current()) return;
        document.getElementById('projectLibraryCollection').value = collection.id;
        this.collectionScope = collection;
        document.getElementById('projectLibraryCollections').open = false;
        await this.search(false);
        const title = document.getElementById('projectLibraryTitle');
        if (title) {
          title.tabIndex = -1;
          title.focus({ preventScroll: true });
        }
      },
      request: (path, options) => {
        if (!current()) throw new Error('Base changed');
        return this.request(path, options);
      }
    });
    await this.collectionBrowser.refresh();
  }

  async renderArrangementHistory() {
    const section = document.getElementById('projectLibraryArrangements');
    const container = document.getElementById('projectLibraryArrangementRows');
    if (!section || !container) return;
    const generation = ++this.arrangementHistoryGeneration;
    const home = this.workspaceId;
    const current = () =>
      generation === this.arrangementHistoryGeneration && home === this.workspaceId;
    container.replaceChildren();
    section.hidden = true;
    try {
      const result = await this.request('/arrangements', { cache: 'no-store' });
      if (!current()) return;
      const refs = result.arrangements;
      if (
        !Array.isArray(refs) ||
        refs.length > 32 ||
        !refs.every(
          ref =>
            ref &&
            arrangementID(ref.id) &&
            ref.review_available === false &&
            ['proposal', 'clarification'].includes(ref.kind) &&
            Number.isSafeInteger(ref.revision) &&
            ref.revision > 0
        )
      )
        throw new Error('Invalid saved references');
      for (const ref of refs) {
        const row = node('div', 'border rounded p-2');
        row.append(
          node(
            'p',
            'small text-body-secondary',
            `${ref.kind === 'clarification' ? 'Saved clarification' : 'Saved proposal'} · Revision ${ref.revision}${ref.catalog_current === false ? ' · Historical catalog' : ''}`
          )
        );
        container.append(row);
        if (
          ref.kind === 'proposal' &&
          !this.state?.provider_read_only &&
          ['draft', 'needs_more_evidence', 'awaiting_user_review'].includes(ref.state)
        ) {
          const revise = node(
            'button',
            'btn btn-sm btn-outline-secondary',
            'Revise with assistant'
          );
          revise.type = 'button';
          revise.addEventListener('click', () => {
            if (current()) void this.arrangementPlanning?.revise(ref, revise);
          });
          row.append(revise);
        }
        if (
          ref.kind === 'proposal' &&
          ref.catalog_current === true &&
          !this.state?.provider_read_only &&
          ['draft', 'needs_more_evidence', 'awaiting_user_review'].includes(ref.state) &&
          Number.isSafeInteger(ref.catalog_revision)
        ) {
          mountCollectionReview(row, {
            ref,
            reviewAllowed: !ref.revision_discussion_pending,
            isCurrent: current,
            request: (path, options) => {
              if (!current()) throw new Error('Base changed');
              return this.request(path, options);
            },
            reload: () => this.renderArrangementHistory(),
            onRevised: () => this.arrangementPlanning?.invalidate({ clearResult: true }),
            onApplied: () => {
              this.arrangementPlanning?.invalidate({ clearResult: true });
              void this.renderCollections();
              void this.restoreQueue()
                .then(() => {
                  if (current()) this.renderQueueControls();
                })
                .catch(() => {
                  if (current())
                    this.status(
                      'Saved queue could not be reloaded. Reopen the library before reviewing projects.'
                    );
                });
            }
          });
        }
        mountArrangementHistory(row, {
          id: ref.id,
          isCurrent: current,
          load: () =>
            this.request(`/arrangements/${encodeURIComponent(ref.id)}`, { cache: 'no-store' })
        });
      }
      section.hidden = refs.length === 0;
    } catch (_) {
      if (!current()) return;
      section.hidden = false;
      container.replaceChildren(
        node(
          'p',
          'small text-body-secondary',
          'Saved arrangement history could not be loaded. Reopen this Base to try again; nothing was applied.'
        )
      );
    }
  }

  // loadSummary reads the Home's library summary once per refresh: the digest,
  // the freshness line and the Home's project words (PRD #792 FR7) all ride
  // it. It runs before "Recently saved" so those facts use the Home's words.
  async loadSummary() {
    try {
      this.summary = await this.request('/summary');
    } catch (_) {
      this.summary = null;
    }
    this.renderGroupByOptions();
    return this.summary;
  }

  // Group by offers the Home's tags under their declared name, after Year and
  // Folder, only while the Home's words declare them (home-songs-style 3.0). A
  // Home that no longer has them loses the choice, and a list grouped by them
  // opens on None.
  renderGroupByOptions() {
    const select = document.getElementById?.('projectLibraryGroup');
    if (!select?.querySelector || typeof document.createElement !== 'function') return;
    const field = tagsField(this.projectWords());
    let option = select.querySelector(`option[value="${TAGS_GROUPING}"]`);
    if (!field) {
      if (option) {
        if (select.value === TAGS_GROUPING) select.value = '';
        option.remove();
      }
      return;
    }
    if (!option) {
      option = node('option');
      option.value = TAGS_GROUPING;
      select.append(option);
    }
    option.textContent = field.label;
  }

  // The last heading of a grouping in the Home's words: "No tags" for the
  // tags; the other groupings name their own.
  headingNone(by) {
    const field = by === TAGS_GROUPING ? tagsField(this.projectWords()) : null;
    return field ? noTagsText(field) : '';
  }

  // Why a typed tag cannot be added, in the declared name.
  tagInputError(field, error) {
    const name = field.label.toLowerCase();
    return error === 'empty'
      ? 'Type at least one.'
      : `Each of the ${name} is at most ${TAG_MAX} characters, without a line break.`;
  }

  /** The Home's project words from the summary; neutral until it is read. */
  projectWords() {
    return projectWords(this.summary?.words);
  }

  // What counts as one of the Home's projects: the Manager's suggestion to
  // review and what is left out. The summary says whether there is anything to
  // show, so a Home with no reading asks for nothing more.
  async renderReading() {
    const section = document.getElementById('projectLibraryReading');
    const title = document.getElementById('projectLibraryReadingTitle');
    const body = document.getElementById('projectLibraryReadingBody');
    if (!section || !title || !body) return;
    // Sentences a save could not make rules stay on screen until they are
    // saved or left (home-songs-habits); so does what the last save did.
    this.pendingRules ||= new Map();
    if (!this.summary?.reading && !this.pendingRules.size && !this.readingNotice) {
      section.hidden = true;
      body.replaceChildren();
      return;
    }
    let view = null;
    try {
      view = await this.request('/readings');
    } catch (_) {
      view = null; // Nothing to act on; the shelf itself is unaffected.
    }
    // Reviews put off with Not now stay put off while this page is open.
    this.readingsLater ||= new Set();
    renderReadings(section, title, body, view, {
      words: this.summary?.words,
      readOnly: this.readOnly,
      later: this.readingsLater,
      notice: this.readingNotice,
      pendingRules: this.pendingRules,
      onSave: (...args) => void this.saveReview(...args),
      onSaveRules: (...args) => void this.saveReviewRules(...args),
      onAskAgain: this.readOnly ? null : (note, trigger) => void this.askReading(note, trigger),
      onDropRules: rootID => {
        this.pendingRules.delete(rootID);
        void this.renderReading();
      },
      onPutBack: (...args) => void this.putBackReading(...args),
      onClear: (...args) => void this.clearReading(...args)
    });
  }

  // The review on Team and settings, where the line's Open the review goes.
  readingReviewURL() {
    return this.workspaceSlug
      ? workspacePageURL(this.workspaceSlug, ['assistant'], { hash: 'projectLibraryReading' })
      : '';
  }

  // renderReadingLine draws the Songs list's one line about the reading.
  renderReadingLine() {
    if (this.surface !== 'songs') return;
    const row = document.getElementById('projectLibraryReadingLine');
    if (!row) return;
    const view = readingLineView(this.summary?.reading, {
      words: this.summary?.words,
      readOnly: this.readOnly,
      asking: this.readingAsking,
      message: this.readingLineMessage
    });
    // While a tagging round or a picture of the folders is open the list's
    // lines step aside with it.
    row.hidden = !view.visible || this.listAside();
    row.dataset.busy = String(Boolean(view.busy));
    const words = document.getElementById('projectLibraryReadingLineText');
    if (words) words.textContent = view.text || '';
    const ask = document.getElementById('projectLibraryReadingAsk');
    if (ask) {
      ask.hidden = !view.ask;
      ask.disabled = Boolean(this.readingAsking);
    }
    const open = document.getElementById('projectLibraryReadingOpen');
    if (open) {
      open.hidden = !view.open || !this.readingReviewURL();
      open.href = this.readingReviewURL() || '#';
    }
  }

  // renderTagsLine draws the Songs list's line about the songs with no tags
  // (home-songs-tagging): how many, with the button that opens a round. It
  // sits with the reading line as a plain line; none on a Home without tags,
  // a read-only one, or while the round is open.
  renderTagsLine() {
    if (this.surface !== 'songs') return;
    const row = document.getElementById('projectLibraryTagsLine');
    if (!row) return;
    const content = document.getElementById('projectLibraryContent');
    const view = tagsLineView(this.untagged, {
      field: tagsField(this.projectWords()),
      words: this.summary?.words,
      readOnly: this.readOnly,
      open: this.listAside()
    });
    row.hidden = !view.visible || Boolean(content?.hidden);
    const words = document.getElementById('projectLibraryTagsLineText');
    if (words) {
      words.textContent = view.text || '';
      words.classList?.toggle('visually-hidden', Boolean(this.tagReview));
    }
    const start = document.getElementById('projectLibraryTagsStart');
    if (start) {
      start.textContent = this.tagReview ? 'Review in batches' : view.button || '';
      start.title = this.tagReview
        ? this.tagReview.suggested
          ? 'Review untagged songs across linked folders, starting with suggestions'
          : 'Review untagged songs across the library'
        : '';
    }
  }

  // How many of the Home's songs have a workspace, for the set-up line. Read
  // only where the line is drawn: the Songs dialog of a Home whose songs are
  // set up together. A failed read leaves the line hidden.
  async loadLinkedCount() {
    this.linkedCount = null;
    if (this.surface !== 'songs' || !this.musicHandoff) return;
    if (!document.getElementById('projectLibrarySetupLine')) return;
    try {
      const linked = await this.request('/projects?connection=connected&page_size=1');
      if (Number.isInteger(linked?.total)) this.linkedCount = linked.total;
    } catch (_) {
      // The list itself is unaffected.
    }
  }

  // renderSetupLine draws the Songs list's line about workspaces: how many of
  // the Home's songs are on the map, with the button that reviews setting up
  // the rest together. It steps aside with the list's other lines.
  renderSetupLine() {
    if (this.surface !== 'songs') return;
    const row = document.getElementById('projectLibrarySetupLine');
    if (!row) return;
    const content = document.getElementById('projectLibraryContent');
    const app = this.projectApp;
    const formats = this.songFormats;
    const view = setupLineView({
      kept: this.summary?.kept,
      linked: this.linkedCount,
      readOnly: this.readOnly,
      toSetUp: Number.isInteger(this.summary?.to_set_up) ? this.summary.to_set_up : null,
      selected: this.selectedProjects?.size || 0,
      // The ticked songs the review can take, as far as the rows already say.
      ticked: this.queueIds().filter(
        id => !songRowNote(this.selectedRows.get(id), { readOnly: false, app, formats })
      ).length
    });
    row.hidden = !view.visible || this.listAside() || Boolean(content?.hidden);
    const words = document.getElementById('projectLibrarySetupLineText');
    if (words) words.textContent = view.text;
    const start = document.getElementById('projectLibrarySetupStart');
    if (start) {
      start.textContent = view.button;
      start.hidden = !view.button;
      start.disabled = view.disabled;
      start.title = view.disabled ? 'None of the ticked songs can be put on the map.' : '';
    }
  }

  // The round is a view of the Songs dialog: the list steps aside while it is
  // open and comes back where it was, read again, when it closes. first: 'new'
  // puts the last scan's new songs first (the lead's line opened it).
  async startTagRound({ first = '' } = {}) {
    const section = document.getElementById('projectLibraryTagRound');
    if (!section || this.listAside() || !tagsField(this.projectWords()) || this.readOnly) return;
    this.hideTagAsk();
    this.tagRoundReturn = this.browserIntent();
    this.tagRound ||= new TagRoundView({
      request: path => this.request(path),
      post: (path, body) => this.post(path, body),
      field: () => tagsField(this.projectWords()),
      words: () => this.summary?.words,
      readOnly: () => this.readOnly,
      facts: row =>
        this.columns.map(column => ({ label: column.label, value: this.columnValue(row, column) })),
      section: () => document.getElementById('projectLibraryTagRound'),
      visible: () => Boolean(this.dialog?.open && !document.hidden),
      timeZone: () => viewerTimeZone(),
      closed: message => void this.closeTagRound(message)
    });
    this.showTagRound(true);
    await this.tagRound.begin({ first });
  }

  showTagRound(open) {
    const section = document.getElementById('projectLibraryTagRound');
    const content = document.getElementById('projectLibraryContent');
    if (section) {
      section.hidden = !open;
      if (!open) section.replaceChildren();
    }
    if (content) content.hidden = open || this.state?.initialized !== true;
    const reading = document.getElementById('projectLibraryReadingLine');
    if (reading && open) reading.hidden = true;
    if (!open) this.renderReadingLine();
    this.renderTagsLine();
    this.renderSetupLine();
  }

  // Leaving the round: the list as it was (filters, open headings, scroll),
  // read again so Group by and the tags are fresh, and the line counts again.
  async closeTagRound(message = '') {
    this.showTagRound(false);
    if (this.tagRoundReturn) this.pendingBrowserIntent = this.tagRoundReturn;
    this.tagRoundReturn = null;
    await this.restoreBrowserResults({ metadataOnly: true });
    if (message) this.status(message);
    const start = document.getElementById('projectLibraryTagsStart');
    const line = document.getElementById('projectLibraryTagsLine');
    (line && !line.hidden ? start : document.getElementById('projectLibrarySearch'))?.focus?.();
  }

  // Whether a view of the Songs dialog has the list aside: the tagging round
  // (home-songs-tagging) or the picture of the folders (home-songs-folders).
  listAside() {
    return Boolean(this.tagRound?.open || this.folders?.open);
  }

  // renderFoldersLine draws the line at the foot of a list grouped by Year or
  // by Folder (home-songs-folders): the folders on this Mac can follow these
  // groups, with the link that opens the picture, disabled with one line that
  // says why when no linked folder can move from here. It reads which linked
  // folders have something to move; it moves nothing.
  async renderFoldersLine(grouping = '') {
    if (this.surface !== 'songs') return;
    const row = document.getElementById('projectLibraryFoldersLine');
    if (!row) return;
    const read = (this.foldersLineRead = (this.foldersLineRead || 0) + 1);
    let answer = null;
    if (['year', 'folder'].includes(grouping) && !this.listAside()) {
      try {
        const query = new URLSearchParams({ time_zone: viewerTimeZone() || 'UTC' });
        answer = await this.request(`/folders/match?${query}`);
      } catch (_) {
        answer = null; // No line rather than a wrong one; the list is unchanged.
      }
    }
    if (read !== this.foldersLineRead) return;
    this.foldersAnswer = answer;
    const view = foldersLineView(answer, { grouping, open: this.listAside() });
    row.hidden = !view.visible;
    const words = document.getElementById('projectLibraryFoldersLineText');
    if (words) words.textContent = view.text || '';
    const start = document.getElementById('projectLibraryFoldersStart');
    if (start) {
      start.textContent = view.button || 'Make the folders match';
      start.disabled = Boolean(view.disabled);
    }
    const why = document.getElementById('projectLibraryFoldersLineWhy');
    if (why) {
      why.hidden = !view.reason;
      why.textContent = view.reason || '';
    }
  }

  // The picture is a view of the Songs dialog, as the tagging round is: the
  // list steps aside while it is open and comes back where it was.
  async startFolders() {
    const section = document.getElementById('projectLibraryFolders');
    const view = foldersLineView(this.foldersAnswer, {
      grouping: activeGrouping(this.browserQuery(), {
        tags: Boolean(tagsField(this.projectWords()))
      })
    });
    if (!section || this.listAside() || !view.visible || view.disabled) return;
    this.hideTagAsk();
    this.foldersReturn = this.browserIntent();
    this.folders ||= new FoldersView({
      request: path => this.request(path),
      post: (path, body) => this.post(path, body),
      words: () => this.summary?.words,
      app: () => this.projectApp?.name || '',
      timeZone: () => viewerTimeZone(),
      section: () => document.getElementById('projectLibraryFolders'),
      reviewURL: () => this.readingReviewURL(),
      // Undo all is the Undo Files offers for the same move.
      undoMove: async line => {
        const response = await this.fetchImpl(
          `/api/workspaces/${encodeURIComponent(line.workspace_id)}/directories/${encodeURIComponent(line.dir_id)}/undo-move`,
          {
            method: 'POST',
            headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
            body: JSON.stringify({ move_id: line.move_id })
          }
        );
        const result = await payload(response);
        if (!response.ok) throw libraryRequestError(response, result);
        return result;
      },
      closed: (message, changed) => void this.closeFolders(message, changed)
    });
    this.showFolders(true);
    // The list's own status line speaks of the list, which is aside now.
    this.status('');
    await this.folders.begin(view.folders);
  }

  showFolders(open) {
    const section = document.getElementById('projectLibraryFolders');
    const content = document.getElementById('projectLibraryContent');
    if (section) {
      section.hidden = !open;
      if (!open) section.replaceChildren();
    }
    if (content) content.hidden = open || this.state?.initialized !== true;
    const reading = document.getElementById('projectLibraryReadingLine');
    if (reading && open) reading.hidden = true;
    if (!open) this.renderReadingLine();
    this.renderTagsLine();
    this.renderSetupLine();
  }

  // Leaving the picture: the list as it was (filters, open headings, scroll),
  // read again, so a move shows at once with no Rescan.
  async closeFolders(message = '') {
    this.showFolders(false);
    if (this.foldersReturn) this.pendingBrowserIntent = this.foldersReturn;
    this.foldersReturn = null;
    await this.restoreBrowserResults({ metadataOnly: true });
    if (message) this.status(message);
    const start = document.getElementById('projectLibraryFoldersStart');
    const line = document.getElementById('projectLibraryFoldersLine');
    (line && !line.hidden && !start?.disabled
      ? start
      : document.getElementById('projectLibrarySearch')
    )?.focus?.();
  }

  // askReading asks the Home's manager to read the linked folders now: the
  // line says it is reading, and when the read ends the review opens. note is
  // what the owner typed in the review (Ask again). One read at a time: the
  // server refuses a second.
  async askReading(note = '', trigger = null) {
    if (this.readingAsking || this.readOnly) return;
    this.readingLineMessage = '';
    this.readingNotice = '';
    this.readingAsking = true;
    if (trigger) trigger.disabled = true;
    this.renderReadingLine();
    try {
      await this.post('/reading/ask', { note, idempotency_key: operationKey('ask') });
    } catch (error) {
      this.readingAsking = false;
      if (trigger) trigger.disabled = false;
      this.readingLineMessage = error.message || 'Your manager could not be asked just now.';
      if (this.surface === 'songs') this.renderReadingLine();
      else {
        this.readingNotice = this.readingLineMessage;
        await this.renderReading();
        this.status(this.readingLineMessage);
      }
      return;
    }
    if (this.surface !== 'songs') {
      this.readingNotice = 'Your manager is reading your folders…';
      await this.renderReading();
    }
    await this.watchReading();
  }

  // watchReading waits for the asked read's receipt to end, then opens the
  // review (the Songs list goes to it; Team and settings draws it again).
  async watchReading() {
    const deadline = Date.now() + READING_WATCH_MS;
    while (Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, READING_POLL_MS));
      await this.loadSummary();
      const asked = this.summary?.reading?.asked;
      if (asked && asked.status !== 'started') break;
    }
    this.readingAsking = false;
    const reading = this.summary?.reading;
    const waiting = Number.isInteger(reading?.waiting) && reading.waiting > 0;
    const ended =
      askedEndWords(reading?.asked) ||
      (waiting ? '' : 'Your manager read your folders and found nothing new to suggest.');
    if (this.surface === 'songs') {
      this.readingLineMessage = ended;
      this.renderReadingLine();
      if (waiting && this.readingReviewURL())
        globalThis.location?.assign?.(this.readingReviewURL());
      return;
    }
    this.readingNotice = ended;
    await this.refresh();
  }

  // keepRulesOutcome remembers what a save did to the Home's rules: the
  // sentences it could not save wait on screen, with the save they belong to.
  keepRulesOutcome(rootID, confirmKey, rules) {
    this.pendingRules ||= new Map();
    const notSaved = Array.isArray(rules?.not_saved) ? rules.not_saved : [];
    if (notSaved.length && confirmKey)
      this.pendingRules.set(rootID, {
        confirmKey,
        sentences: notSaved,
        refused: Array.isArray(rules.refused) ? rules.refused : [],
        message: rulesMessage(rules)
      });
    else this.pendingRules.delete(rootID);
  }

  // The idempotency key survives a lost reply, so pressing again replays.
  async postReading(name, path, body) {
    this.readingKeys ||= new Map();
    const key = this.readingKeys.get(name) || operationKey('reading');
    this.readingKeys.set(name, key);
    const result = await this.post(path, { ...body, idempotency_key: key });
    this.readingKeys.delete(name);
    return result;
  }

  // saveReview saves one linked folder's review: the ticked pictures, the
  // loose songs it drew, then its ticked sentences as the Home's rules. The
  // same press retried replays the first answer; the reading stands whatever
  // happens to the rules.
  async saveReview(rootID, payload, trigger) {
    await this.run(trigger, 'Saving what you confirmed…', async () => {
      const result = await this.postReading(
        `confirm:${rootID}:${JSON.stringify(payload)}`,
        `/roots/${encodeURIComponent(rootID)}/reading/confirm`,
        { ...payload, confirm: true }
      );
      this.keepRulesOutcome(rootID, result?.confirm_key, result?.rules);
      const said = [confirmMessage(result, this.summary?.words), rulesMessage(result?.rules)];
      this.readingNotice = said.filter(Boolean).join(' ');
      await this.refresh();
      this.status(this.readingNotice);
      document.getElementById('projectLibraryReading')?.scrollIntoView?.({ block: 'start' });
    });
  }

  // saveReviewRules saves again the sentences a saved review could not make
  // rules. The server takes them only for that save.
  async saveReviewRules(rootID, confirmKey, sentences, trigger) {
    await this.run(trigger, 'Saving the sentences as rules…', async () => {
      const view = await this.request('/readings');
      const result = await this.post(`/roots/${encodeURIComponent(rootID)}/reading/rules`, {
        confirm_key: confirmKey,
        revision: view?.rules?.revision || '',
        sentences
      });
      this.keepRulesOutcome(rootID, confirmKey, result);
      this.readingNotice = rulesMessage(result);
      await this.renderReading();
      this.status(this.readingNotice);
    });
  }

  async putBackReading(rootID, id, name, trigger) {
    this.readingNotice = '';
    await this.run(trigger, 'Putting it back…', async () => {
      await this.postReading(
        `put-back:${rootID}:${id}`,
        `/roots/${encodeURIComponent(rootID)}/reading/put-back`,
        { id }
      );
      await this.refresh();
      this.status(`Put back ${name}.`);
    });
  }

  async clearReading(rootID, folder, trigger) {
    this.readingNotice = '';
    await this.run(trigger, 'Checking this reading…', async () => {
      const many = lowerNoun(this.summary?.words, { plural: true });
      const confirmed = await this.confirm(
        `Clear the reading of ${folder}?`,
        [
          `Every folder with a project in it is listed with your ${many} again, and they lose the groups this reading gave them.`,
          'What you put back or kept stays as you left it. Nothing on disk changes.'
        ],
        'Clear this reading',
        trigger
      );
      if (!confirmed) {
        this.status('Nothing was cleared.');
        return;
      }
      await this.postReading(
        `clear:${rootID}`,
        `/roots/${encodeURIComponent(rootID)}/reading/clear`,
        { confirm: true }
      );
      await this.refresh();
      this.status('Cleared the reading.');
    });
  }

  // startFill asks the Home's app assistant to fill in every song that needs it.
  // Nothing is scanned. The key survives a lost reply, so pressing again replays.
  async startFill(trigger) {
    if (this.busy || this.readOnly || !this.summary?.fill) return;
    this.fillKey ||= globalThis.crypto.randomUUID();
    await this.run(trigger, 'Asking your assistant…', async () => {
      const result = await this.post('/fill', { request_id: this.fillKey });
      this.fillKey = '';
      if (this.summary) this.summary.fill = result?.fill || null;
      this.status('');
    });
    this.renderFactsRead();
  }

  // A Home that was never asked: "Learn them" shows the question in words, and
  // nothing is recorded or read until the owner allows it.
  askLearn(open) {
    this.learnAsking = Boolean(open);
    this.renderFactsRead();
    document
      .getElementById(open ? 'projectLibraryLearnAllow' : 'projectLibraryFactsReadRetry')
      ?.focus();
  }

  // Allow records the same consent as the folder agent's offer and asks for one
  // fill; Not now records nothing, and the line stays.
  async answerLearn(allowed, trigger) {
    if (this.busy || this.readOnly || !this.summary?.fill_offer) return;
    if (!allowed) {
      this.askLearn(false);
      return;
    }
    let granted = false;
    await this.run(trigger, 'Asking your assistant…', async () => {
      try {
        const result = await this.post('/song-details', {
          request_id: `learn-${globalThis.crypto.randomUUID()}`,
          enabled: true,
          names: true,
          learn: true
        });
        if (result?.song_details) this.state.song_details = result.song_details;
        granted = true;
      } catch (error) {
        if (error.payload?.song_details) this.state.song_details = error.payload.song_details;
        throw error;
      }
    });
    this.learnAsking = false;
    if (!granted) {
      // The message stays; the Home is read again in case it was answered elsewhere.
      await this.loadSummary();
      this.renderFactsRead();
      return;
    }
    await this.loadSummary();
    await this.startFill(document.getElementById('projectLibraryFactsReadRetry'));
    await this.refresh();
    // The question that held the focus is gone: leave it on what is happening now.
    const line = document.getElementById('projectLibraryFactsReadText');
    if (line) {
      line.tabIndex = -1;
      line.focus({ preventScroll: true });
    }
  }

  async runFactsReadAction(trigger) {
    switch (trigger?.dataset?.fillAction) {
      case 'ask':
        this.askLearn(true);
        return;
      case 'fill':
        await this.startFill(trigger);
        return;
      case 'assistant': {
        // The Home's own assistant section answers it.
        const management = document.getElementById('projectLibraryManagement');
        if (management) management.open = true;
        const action = document.getElementById('projectLibrarySharingAction');
        if (action && !action.hidden) action.click();
        else document.getElementById('projectLibrarySharingSwitch')?.focus();
        return;
      }
      default:
        await this.rescanAll(trigger);
    }
  }

  // The Manager's brief follows a fill in a turn of its own, which starts a moment
  // after the fill has ended; the page looks for it for about a minute.
  briefComing() {
    const run = this.summary?.proposal_run;
    if (run?.after_fill) return run.after_fill.status === 'started';
    if (run?.reason !== 'filling' || fillRunning(this.summary?.fill)) return false;
    this.briefLooks = (this.briefLooks || 0) + 1;
    return this.briefLooks <= 20;
  }

  // While a fill runs the page looks again every few seconds, and reads the
  // shelf once when it has ended so the new values show.
  watchFill() {
    const waiting = () => fillRunning(this.summary?.fill) || this.briefComing();
    if (this.fillTimer || !waiting()) {
      if (!this.fillTimer) this.briefLooks = 0;
      return;
    }
    this.fillTimer = setTimeout(async () => {
      this.fillTimer = 0;
      if (!document.getElementById('projectLibraryFactsRead')) return;
      if (!this.busy) {
        const filling = fillRunning(this.summary?.fill);
        await this.loadSummary();
        if (!waiting() || (filling && !fillRunning(this.summary?.fill))) {
          await this.refresh();
          return;
        }
      }
      this.renderFactsRead();
    }, FILL_POLL_MS);
  }

  // The Home's fills (docs/architecture/home-sheet.md): who is working, or why it
  // stopped with its one action. It rides the summary read: no extra request.
  renderFactsRead() {
    const box = document.getElementById('projectLibraryFactsRead');
    if (!box) return;
    const role = String(this.state?.sharing?.role_label || 'assistant');
    const words = this.summary?.words;
    const view = this.readOnly
      ? null
      : libraryFillView(this.summary?.fill, { words, role }) ||
        libraryFillOfferView(this.summary?.fill_offer, { words });
    const asking = view?.status === 'offer' && Boolean(this.learnAsking);
    const ask = document.getElementById('projectLibraryLearnAsk');
    if (ask) {
      ask.hidden = !asking;
      const question = document.getElementById('projectLibraryLearnAskText');
      if (question) question.textContent = songDetailsQuestion(this.state?.song_details);
      for (const id of ['projectLibraryLearnAllow', 'projectLibraryLearnDecline']) {
        const button = document.getElementById(id);
        if (button) button.disabled = this.busy;
      }
    }
    this.watchFill();
    box.hidden = !view;
    if (!view) return;
    box.dataset.factsReadStatus = view.status;
    const text = document.getElementById('projectLibraryFactsReadText');
    if (text) text.textContent = view.text;
    const link = document.getElementById('projectLibraryFactsReadLink');
    const linkAction = view.action?.id === 'link' ? view.action : null;
    if (link) {
      link.hidden = !linkAction;
      link.textContent = linkAction?.label || '';
      link.href = linkAction?.href || '#';
    }
    const pressed =
      !asking && ['rescan', 'fill', 'assistant', 'ask'].includes(view.action?.id)
        ? view.action
        : null;
    const retry = document.getElementById('projectLibraryFactsReadRetry');
    if (retry) {
      retry.dataset.fillAction = pressed?.id || '';
      retry.hidden = !pressed;
      retry.textContent = pressed?.label || '';
      retry.disabled = this.busy;
    }
  }

  async renderProposals({ loaded = false } = {}) {
    const section = document.getElementById('projectLibraryProposals');
    const container = document.getElementById('projectLibraryProposalRows');
    if (!section || !container) return;
    container.replaceChildren();
    section.hidden = true;
    // The digest is a model-free summary of the last completed scan. It is
    // shown even when the Manager has made no suggestions. A full refresh
    // hands in the summary it already read; the freshness line rides the same
    // read, so there is no extra request.
    const summary = loaded ? this.summary : await this.loadSummary();
    this.renderFreshness();
    this.renderFactsRead();
    const digestText = libraryDigestText(summary?.digest, this.state?.roots);
    const digestLine = document.getElementById('projectLibraryDigest');
    if (digestLine) {
      digestLine.textContent = digestText;
      digestLine.hidden = !digestText;
    }
    // Ori's own line about the last scan's new songs that have no tags
    // (lead-brings-up-tags), from the summary's count on every read. It is not
    // a suggestion: no Dismiss, no expiry, and no model wrote it.
    const newTags = newTagsLineView(summary?.new_untagged, {
      field: tagsField(this.projectWords()),
      words: summary?.words,
      readOnly: this.readOnly
    });
    const newTagsRow = document.getElementById('projectLibraryNewTags');
    if (newTagsRow) {
      newTagsRow.hidden = !newTags.visible;
      const newTagsText = document.getElementById('projectLibraryNewTagsText');
      if (newTagsText) newTagsText.textContent = newTags.text || '';
      const newTagsStart = document.getElementById('projectLibraryNewTagsStart');
      if (newTagsStart) newTagsStart.textContent = newTags.button || '';
    }
    let page = null;
    try {
      page = await this.request('/proposals');
    } catch (_) {
      page = null; // An unavailable provider/binding never creates a review action.
    }
    const run = summary?.proposal_run;
    const briefMode = run?.mode === 'brief';
    const head = libraryBriefView(page, digestText ? run : null, this.state?.song_details);
    const title = document.getElementById('projectLibraryProposalsTitle');
    if (title) title.textContent = head.title;
    const briefBox = document.getElementById('projectLibraryBrief');
    if (briefBox) {
      briefBox.replaceChildren();
      briefBox.hidden = !head.brief;
      if (head.brief) {
        // Model text: set as text, never parsed as HTML.
        briefBox.append(
          node('p', 'project-library-brief-text', head.brief.text),
          node('small', 'project-library-brief-source', head.brief.provenance)
        );
      }
    }
    // A brief turn's line is the brief's own provenance or why there is none;
    // a suggestions turn keeps today's run line.
    const runText = !digestText ? '' : briefMode ? head.note : libraryRunText(run);
    const runLine = document.getElementById('projectLibraryRun');
    if (runLine) {
      runLine.textContent = runText;
      runLine.hidden = !runText;
    }
    const feedbackText = libraryFeedbackText(summary?.feedback);
    const feedbackLine = document.getElementById('projectLibraryFeedback');
    if (feedbackLine) {
      feedbackLine.textContent = feedbackText;
      feedbackLine.hidden = !feedbackText;
    }
    // The note on what suggestions are only matters where there are some.
    const suggestionsNote = document.getElementById('projectLibraryProposalsNote');
    if (suggestionsNote) suggestionsNote.hidden = briefMode && !page?.total;
    if (!page?.total) {
      if (!digestText && !head.brief && !newTags.visible) return;
      section.hidden = false;
      if (!briefMode)
        container.append(node('p', '', 'No Manager suggestions to review for this scan.'));
      return;
    }
    section.hidden = false;
    for (const row of page.rows || []) {
      const proposal = row.proposal;
      const navigation = proposal.kind === 'project_review';
      const sessionGoal = proposal.kind === 'session_goal';
      const sessionRecap = proposal.kind === 'session_recap';
      const rootReview = proposal.kind === 'root_review';
      const fieldsKind = proposal.kind === 'fields';
      const card = node('article', 'project-library-resume-card');
      card.append(
        node('h4', '', row.name),
        node(
          'p',
          '',
          navigation
            ? 'Suggested navigation: inspect this song’s current project setup options. No setup was reviewed or authorized.'
            : sessionGoal
              ? `Suggested studio goal: ${proposal.goal.goal}. Desired outcome: ${proposal.goal.desired_outcome || 'Not set'}. Estimated effort: ${proposal.goal.time_minutes ? `${proposal.goal.time_minutes} minutes` : 'Not estimated'}. No session was saved.`
              : sessionRecap
                ? `Suggested studio recap: ${proposal.recap}. This is not evidence that work happened, a run finished or a DAW ran. No recap was saved.`
                : rootReview
                  ? 'Suggested navigation: inspect current discovery folder options. No folder was selected, approved or scanned.'
                  : fieldsKind
                    ? `Suggested notes: ${fieldsSuggestionText(proposal.proposed_fields, this.projectWords())}`
                    : `Suggested next action: ${proposal.next_action}`
        ),
        node(
          'p',
          '',
          proposal.reason
            ? `${proposal.proposer_kind === 'keeper' ? 'Assistant' : 'Manager'}'s reason (untrusted note): ${proposal.reason}`
            : 'No reason provided.'
        ),
        node(
          'small',
          '',
          `Suggested by ${proposal.agent_name} · ${proposalSourceLabel(proposal)} · ${
            row.status === 'ready'
              ? 'Ready for your separate review'
              : row.status === 'dismissed'
                ? 'Dismissed by you'
                : `Not actionable (${row.status})`
          }`
        )
      );
      if (row.status === 'ready' && !this.readOnly) {
        const button = node(
          'button',
          'modern-btn modern-btn-secondary',
          navigation
            ? `View ${row.name} setup options`
            : sessionGoal
              ? `Edit ${row.name} suggested goal`
              : sessionRecap
                ? `Edit ${row.name} suggested recap`
                : rootReview
                  ? 'View discovery folder options'
                  : `Review ${row.name} suggestion`
        );
        button.type = 'button';
        button.addEventListener('click', () =>
          navigation
            ? void this.details(proposal.entry_id, button)
            : sessionGoal
              ? void this.editGoalProposal(row, button)
              : sessionRecap
                ? void this.editRecapProposal(row, button)
                : rootReview
                  ? void this.viewRootProposal(row, button)
                  : fieldsKind
                    ? void this.reviewFieldsProposal(row, button)
                    : void this.reviewProposal(row, button)
        );
        card.append(button);
      }
      // Dismissing only removes, so it stays available when the Manager or
      // the Home provider has gone away (the row then reads "unavailable").
      if (row.status === 'ready' || row.status === 'unavailable') {
        const dismiss = node(
          'button',
          'modern-btn modern-btn-secondary project-library-dismiss',
          `Dismiss ${row.name} suggestion`
        );
        dismiss.type = 'button';
        dismiss.addEventListener('click', () => void this.dismissProposal(row, dismiss));
        card.append(dismiss);
      }
      container.append(card);
    }
    if (page.total > (page.rows || []).length)
      container.append(
        node(
          'p',
          '',
          `Showing the latest ${(page.rows || []).length} of ${page.total} saved suggestions.`
        )
      );
  }

  // A dismissal is its own owner answer. The idempotency key survives a lost
  // reply, so retrying the same dismissal replays instead of failing.
  async dismissProposal(row, trigger) {
    await this.run(trigger, 'Checking this suggestion…', async () => {
      const proposal = row.proposal;
      const confirmed = await this.confirm(
        `Dismiss the suggestion for ${row.name}?`,
        [
          'Only this suggestion is marked dismissed. No notes, sessions, folders or workspaces change.',
          'The Manager’s scan reviews will not suggest the same kind of step for this project again for seven days.'
        ],
        'Dismiss suggestion',
        trigger
      );
      if (!confirmed) {
        this.status('Nothing was dismissed.');
        return;
      }
      this.pendingDismissals ||= new Map();
      const key = this.pendingDismissals.get(proposal.id) || operationKey('dismiss');
      this.pendingDismissals.set(proposal.id, key);
      await this.post(`/proposals/${encodeURIComponent(proposal.id)}/dismiss`, {
        confirm: true,
        idempotency_key: key
      });
      this.pendingDismissals.delete(proposal.id);
      // Refresh first: it resets the status line, and this message must stay.
      await this.refresh();
      this.status(`Dismissed the suggestion for ${row.name}. Nothing else changed.`);
    });
  }

  async editRecapProposal(row, trigger) {
    await this.run(
      trigger,
      'Checking this suggested studio recap against the current Base…',
      async () => {
        const suggestions = await this.request('/proposals');
        const current = suggestions.rows?.find(
          item =>
            item.proposal.id === row.proposal.id && item.proposal.digest === row.proposal.digest
        );
        if (!current || current.status !== 'ready' || current.proposal.kind !== 'session_recap')
          throw new Error('The suggested recap is no longer current. Review saved sessions first.');
        const proposal = current.proposal;
        const detail = await this.request(`/projects/${encodeURIComponent(proposal.entry_id)}`);
        if (
          detail.entry_revision !== proposal.entry_revision ||
          detail.row.fields_revision !== proposal.fields_revision
        )
          throw new Error('This song changed. Review its current Details before wrapping up.');
        const session = await this.request(
          `/projects/${encodeURIComponent(proposal.entry_id)}/sessions/${encodeURIComponent(proposal.session_id)}`
        );
        if (
          session.entry_id !== proposal.entry_id ||
          session.id !== proposal.session_id ||
          session.revision !== proposal.session_revision ||
          session.state !== 'accepted' ||
          session.recap
        )
          throw new Error(
            'This saved session changed. Reopen its current history before wrapping up.'
          );
        this.sessionForm(detail, session, trigger, null, proposal.recap);
      }
    );
  }

  async viewRootProposal(row, trigger) {
    await this.run(trigger, 'Checking current discovery options…', async () => {
      await this.refresh(); // Render the owner's current root state, not the Manager's snapshot.
      const suggestions = await this.request('/proposals');
      const current = suggestions.rows?.find(
        item => item.proposal.id === row.proposal.id && item.proposal.digest === row.proposal.digest
      );
      if (!current || current.status !== 'ready' || current.proposal.kind !== 'root_review')
        throw new Error('Discovery folders changed. Review the current Base controls instead.');
      const roots = document.getElementById('projectLibraryRoots');
      roots.setAttribute('tabindex', '-1');
      roots.scrollIntoView({ block: 'center' });
      roots.focus();
      this.status(
        'Current discovery folder options are in focus. Separate owner reviews are required.'
      );
    });
  }

  async editGoalProposal(row, trigger) {
    await this.run(
      trigger,
      'Checking this suggested studio goal against the current Base…',
      async () => {
        const suggestions = await this.request('/proposals');
        const current = suggestions.rows?.find(
          item =>
            item.proposal.id === row.proposal.id && item.proposal.digest === row.proposal.digest
        );
        if (!current || current.status !== 'ready' || current.proposal.kind !== 'session_goal')
          throw new Error(
            'The suggested goal is no longer current. Refresh the Base before planning.'
          );
        const detail = await this.request(`/projects/${encodeURIComponent(row.proposal.entry_id)}`);
        if (detail.entry_revision !== row.proposal.entry_revision)
          throw new Error('This song changed. Review its current Details before planning.');
        this.sessionForm(detail, null, trigger, current.proposal.goal);
      }
    );
  }

  // reviewFieldsProposal is the shelf's Accept for a fields suggestion: the
  // Home reviews the saved suggestion, the owner sees before and after per
  // field, and a second confirmation commits (PRD #792 FR24, FR25).
  async reviewFieldsProposal(row, trigger) {
    await this.run(trigger, 'Checking this suggestion against the current Base…', async () => {
      const path = `/proposals/${encodeURIComponent(row.proposal.id)}`;
      const review = await this.post(`${path}/review`);
      const lines = acceptLines(
        review,
        { fields: row.proposal.proposed_fields, reason: row.proposal.reason },
        this.projectWords()
      );
      if (
        !(await this.confirm(`Save the suggestion for ${row.name}?`, lines, 'Save notes', trigger))
      ) {
        await this.refresh();
        this.status('Suggestion canceled. Saved Base notes are unchanged.');
        return;
      }
      try {
        await this.post(`${path}/commit`, {
          review_token: review.token,
          idempotency_key: operationKey('fields-suggestion'),
          confirm: true
        });
      } catch (error) {
        await this.refresh();
        throw error;
      }
      await this.refresh();
      this.status(`Saved the reviewed notes for ${row.name}. No project ticket was started.`);
    });
  }

  async reviewProposal(row, trigger) {
    await this.run(
      trigger,
      'Checking this Manager suggestion against the current Base…',
      async () => {
        const path = `/proposals/${encodeURIComponent(row.proposal.id)}`;
        const review = await this.post(`${path}/review`);
        if (
          !(await this.confirm(
            `Save ${row.name}'s suggested next action?`,
            [
              `Current Base next action: ${review.before.next_action || 'Not set'}`,
              `Proposed Base next action: ${review.after.next_action}`,
              `Manager's reason (untrusted note): ${row.proposal.reason || 'None provided'}`,
              'This saves one user-reviewed Base note only. No scan, project ticket, agent, DAW or source file is opened or changed.'
            ],
            'Save next action',
            trigger
          ))
        ) {
          await this.refresh(); // The review advanced the Home revision, but saved no field.
          this.status('Suggestion canceled. Saved Base notes are unchanged.');
          return;
        }
        try {
          await this.post(`${path}/commit`, {
            review_token: review.token,
            idempotency_key: operationKey('manager-next-action'),
            confirm: true
          });
        } catch (error) {
          await this.refresh();
          throw error;
        }
        await this.refresh();
        this.status(
          `Saved the reviewed next action for ${row.name}. No project ticket was started.`
        );
      }
    );
  }

  // "Recently saved": the songs whose project files were saved last, from the
  // same last_saved query the setup pop-up uses. Open is the table's own
  // openRow, so file chips and status messages match. It is a shortcut: when
  // the read fails the section stays hidden and the table below still works.
  async renderRecent() {
    const section = document.getElementById('projectLibraryRecent');
    const container = document.getElementById('projectLibraryRecentCards');
    if (!section || !container) return;
    let view;
    try {
      view = recentlySavedView(
        await this.request(`/projects?${RECENT_SONGS_QUERY}`),
        new Date(),
        this.projectWords(),
        this.state?.sharing
      );
    } catch (_) {
      view = { visible: false, cards: [] };
    }
    container.replaceChildren();
    section.hidden = !view.visible;
    this.recentRows = view.cards.map(card => card.row);
    for (const card of view.cards) {
      const item = node('article', 'project-library-resume-card project-library-recent-card');
      const text = node('div', 'project-library-recent-text');
      text.append(node('h4', '', card.name), savedLine('', card.saved, card.facts));
      item.append(text);
      if (card.open) {
        const open = node('button', 'modern-btn modern-btn-primary', card.open.label);
        open.type = 'button';
        open.dataset.libraryOpen = card.row.id;
        open.setAttribute('aria-label', card.open.ariaLabel);
        open.addEventListener('click', () => void this.openRow(card.row, open, item));
        item.append(open);
      }
      container.append(item);
    }
  }

  get musicHandoff() {
    return (
      this.program?.is_station === true &&
      this.program.home_provider_id === 'music-project-management' &&
      this.program.declaration?.id === 'music-producer-assistant'
    );
  }

  placeResume() {
    if (!this.musicHandoff) return;
    const section = document.getElementById('projectLibraryResume');
    const management = document.getElementById('projectLibraryManagement');
    if (section && management) {
      section.classList.add('project-library-handoff');
      management.after(section);
    }
  }

  resumeNotesButton(card, text, primary = false) {
    const button = this.browserButton(text, trigger =>
      this.details(card.entry_id, trigger, 'sessions')
    );
    if (primary) button.className = 'modern-btn modern-btn-primary';
    if (this.musicHandoff) button.dataset.librarySessionEntry = card.entry_id;
    return button;
  }

  resumeWorkspaceButton(card) {
    return this.browserButton(`Open ${card.name} workspace`, workspace =>
      this.openLinkedWorkspace(workspace, card.entry_id, card.workspace_id)
    );
  }

  // A saved link is a hint: it is checked again before the page goes there.
  openLinkedWorkspace(trigger, entryID, workspaceID) {
    return this.run(trigger, 'Checking the saved project link…', async () => {
      // Never navigate from a stale or foreign link.
      const current = await this.request(`/projects/${encodeURIComponent(entryID)}/activation`);
      if (current.state !== 'connected' || current.workspace_id !== workspaceID) {
        this.status('That saved link changed. Reopen project details to review it.');
        await this.renderResume();
        return;
      }
      const route = await this.workspaceRoute(current.workspace_id);
      if (!route) {
        this.status('That workspace page could not be found right now. Nothing was changed.');
        return;
      }
      globalThis.location.assign(route);
    });
  }

  // The Home app's Recent Projects panel lives here, with the shelf
  // (home-song-tree R34): the same panel with its own permission and panel id,
  // and the same buttons the Home's first tab gave each song. Only a Home with
  // a reviewed project app has one; nothing is read until the owner allows it.
  mountRecent(view) {
    const panel = document.querySelector?.('[data-library-recent]');
    if (!panel || this.recentDispose || !view?.project_app?.name) return;
    // Beside the resume section, which a music Home shows above the library
    // tools rather than inside them (placeResume).
    document.getElementById?.('projectLibraryResume')?.after?.(panel);
    panel.hidden = false;
    this.recentDispose = mountRecentProjects(
      panel,
      {
        request: (path, options) => this.request(path, options),
        post: (path, body) => this.post(path, body)
      },
      (item, row, app) => this.recentRow(item, row, app, view.provider_read_only !== false)
    );
  }

  recentRow(item, row, app, readOnly) {
    item.append(node('strong', '', row.name));
    if (row.recap) item.append(node('p', '', `Ori session note: ${row.recap}`));
    if (row.next_action) item.append(node('p', '', `Next step: ${row.next_action}`));
    const buttons = node('div', 'ws-music-actions');
    const status = node('small', '');
    status.setAttribute('role', 'status');
    const button = (label, act) => {
      const b = node('button', 'ws-cmd-nav-btn', label);
      b.type = 'button';
      b.addEventListener('click', async () => {
        b.disabled = true;
        try {
          await act(b);
        } catch (error) {
          status.textContent = error.message || 'This project could not be verified.';
        } finally {
          b.disabled = false;
        }
      });
      buttons.append(b);
    };
    if (row.workspace_id) {
      button('Open workspace', trigger =>
        this.openLinkedWorkspace(trigger, row.id, row.workspace_id)
      );
      if (readOnly) status.textContent = 'The Base is read-only; desktop opening is unavailable.';
      else if (app?.name && (!row.format || row.format === app.format))
        button(`Open in ${app.name}`, async () => {
          status.textContent = openSongChecking(app.name);
          status.textContent = await openSongInApp(this, {
            entryId: row.id,
            workspaceId: row.workspace_id,
            app: app.name,
            name: row.name,
            words: this.projectWords()
          });
        });
    } else
      // A song with no workspace yet: the same eligibility read and the same
      // setup sheet the Home's first tab offered.
      void this.request(`/projects/${encodeURIComponent(row.id)}`, { cache: 'no-store' })
        .then(detail => {
          if (!item.isConnected) return;
          const reason = previewBlocker({
            row: detail.row,
            provider_read_only: detail.provider_read_only
          });
          if (reason) status.textContent = reason;
          else button('Put on the map…', trigger => this.openSetupSheet(trigger, row.id));
        })
        .catch(() => {
          status.textContent = 'Project setup status is unavailable.';
        });
    item.append(buttons, status);
  }

  // The one review that puts songs on the Map. From the count line it takes
  // the songs ticked in the list (every song not on the map yet when none is
  // ticked); from a row, that one song; from a scanned folder, its songs.
  openSetupSheet(trigger, entryID, rootID = '', { ticked = [] } = {}) {
    const fullReview = songSetupReview({
      entryID,
      songSetup: this.songSetup,
      musicHandoff: this.musicHandoff
    });
    // From the Songs dialog the suggestions shelf is on another page, and the
    // sheet must sit inside the dialog to be reachable.
    const shelfRoute =
      this.hasFolders || !this.workspaceSlug
        ? '#projectLibraryProposals'
        : workspacePageURL(this.workspaceSlug, ['assistant'], { hash: 'projectLibraryProposals' });
    const words = this.projectWords();
    return openLibrarySheet({
      homeID: this.workspaceId,
      homeName: String(this.program?.declaration?.station_name || '').trim() || 'this Base',
      entryID,
      intakeRootID: rootID,
      ...(!entryID && ticked.length ? { take: { ids: ticked } } : {}),
      noun: {
        one: lowerNoun(words, { plural: false }),
        many: lowerNoun(words, { plural: true })
      },
      songSetup: fullReview,
      ...(this.dialog
        ? { reviewTools: (offer, options) => this.reviewToolsBesideDialog(offer, options) }
        : {}),
      onToolsClosed: () => this.refresh(),
      anchor: trigger,
      beside: trigger,
      shelfRoute,
      mount: this.dialog,
      // The Home page's palette, which a sheet mounted outside it lacks.
      tokensFrom: this.dialog ? document.querySelector?.('.ws-cmd') || null : null,
      onDone: ({ workspaceIds } = {}) => void this.setUpDone(entryID, workspaceIds)
    });
  }

  // The tools review is a page-level pop-up, and a modal dialog keeps the rest
  // of the page out of reach. So the Songs dialog steps aside while the review
  // is open and comes back, modal again, when it closes. The mark tells the
  // dialog's owner this is not the person closing the list (home-songs.js).
  async reviewToolsBesideDialog(offer, options, review = null) {
    const dialog = this.dialog;
    const wasOpen = Boolean(dialog?.open);
    if (wasOpen) {
      dialog.dataset.steppedAside = '1';
      dialog.close();
    }
    try {
      const run = review || (await import('./setup-journey.js')).reviewSongWorkspaceTools;
      return await run(offer, options);
    } finally {
      if (wasOpen) {
        if (!dialog.open) dialog.showModal();
        delete dialog.dataset.steppedAside;
      }
    }
  }

  // A put on the map from the Songs list finished: the list is read again, and the
  // line says so and asks for the song's tags (home-songs-tagging).
  async setUpDone(entryID) {
    await this.refresh();
    if (this.surface !== 'songs') return;
    const row = this.rows.find(candidate => candidate.id === entryID);
    if (!row || row.connection !== 'connected') return;
    this.status(`${row.name || 'The project'} is on the map.`);
    this.askTags(row);
  }

  // The question after an Open or a Set up (home-songs-tagging 4.0): only in
  // the Songs dialog, for a song with no tags that was not passed, never a
  // dialog or a notification. A later Open asks about its own song instead.
  askTags(row) {
    const container = document.getElementById('projectLibraryTagAsk');
    const field = tagsField(this.projectWords());
    if (
      this.surface !== 'songs' ||
      !container ||
      this.listAside() ||
      !asksForTags(row, { field, readOnly: this.readOnly })
    ) {
      this.hideTagAsk();
      return;
    }
    this.tagAsk = row;
    const draw = () =>
      renderTagAsk(
        container,
        { row, field, uses: this.tagUses, busy: this.busy },
        {
          add: (tags, trigger) => void this.answerTagAsk(row, { tags }, trigger),
          typed: (raw, trigger) => {
            const typed = typedTags(raw);
            if (typed.error) return typedError(field, typed.error);
            void this.answerTagAsk(row, { tags: typed.tags }, trigger.querySelector('button'));
            return '';
          },
          notNow: trigger => void this.answerTagAsk(row, { pass: true }, trigger)
        }
      );
    draw();
    container.hidden = false;
  }

  hideTagAsk() {
    this.tagAsk = null;
    const container = document.getElementById('projectLibraryTagAsk');
    if (!container) return;
    container.hidden = true;
    container.replaceChildren();
  }

  // The answer is written at once: a tag through the one-press tag write, Not
  // now as a pass with the same check, so the song is not asked about again
  // and leaves the round's count.
  async answerTagAsk(row, { tags = [], pass = false }, trigger, { inline = false } = {}) {
    const field = tagsField(this.projectWords());
    if (!field || this.busy || this.readOnly) return;
    if (inline) {
      if (
        !this.tagReview ||
        !this.rows.includes(row) ||
        row.tags?.length ||
        (pass && (!row.suggested_tags?.length || row.tags_passed))
      )
        return;
    } else if (this.tagAsk !== row) return;
    const entry = { entry_id: row.id, if_fields_revision: row.fields_revision };
    let outcome = null;
    await this.run(trigger, 'Saving…', async () => {
      outcome = await this.post('/projects/fields/bulk', {
        entries: [pass ? { ...entry, pass: true } : entry],
        ...(pass ? {} : { patch: addTagsPatch(field, tags) }),
        idempotency_key: operationKey(pass ? 'tags-not-now' : 'tags-ask')
      });
      this.applyBulkOutcome(outcome);
      if (this.tagAsk?.id === row.id) this.hideTagAsk();
      if (inline && outcome.updated?.length) {
        // A song leaving a filtered list must not stay selected for a bulk edit.
        const view = this.browserQuery().view;
        if (view === 'suggested' || (view === 'untagged' && !pass)) {
          this.selectedProjects.delete(row.id);
          this.selectedRows.delete(row.id);
        }
      }
      await this.refreshBrowserMetadata({ say: !inline });
    });
    if (!outcome) return;
    const updated = Array.isArray(outcome.updated) ? outcome.updated[0] : null;
    const song = row.name || 'This project';
    if (inline && updated) {
      const message = pass ? `Dismissed tag suggestions for ${song}.` : `Saved tags for ${song}.`;
      // Reuse the batch inverse for a previously untagged row, including
      // the stamp that makes Undo specific to this dismissal.
      const inverse = pass && !updated.undo_pass ? [] : undoEntries(outcome, field);
      this.showBulkResult(message, { field: 'review', entries: inverse });
      // Restore focus inside the results when the row stays, or to the
      // reversible action when a filter removed it.
      const inspect = [...document.querySelectorAll('[data-library-entry]')].find(
        button => button.dataset.libraryEntry === row.id
      );
      (inspect || document.getElementById('projectLibraryBulkUndo'))?.focus();
      return;
    }
    if (!updated) {
      this.status(
        tagSkippedText(field, outcome.skipped?.[0]?.reason, lowerNoun(this.projectWords()))
      );
    } else if (pass) {
      this.status(`${song} won’t be asked about again.`);
    } else {
      const spelled = tags.map(
        tag =>
          storedTagValues(updated.fields, field).find(
            held => held.toLowerCase() === tag.toLowerCase()
          ) || tag
      );
      this.status(`${tagSavedText(spelled, []).replace(/\.$/, '')} to ${song}.`);
    }
    document.getElementById('projectLibraryStatus')?.focus?.();
  }

  renderMusicHandoff(container, [lead, ...others]) {
    const session = lead.session;
    const item = node('article', 'project-library-handoff-note');
    const declaration = this.program.declaration;
    const manager = declaration.roles?.find(role => role.scope === 'home' && role.primary);
    const desk = [manager?.label, declaration.station_name].filter(Boolean).join(' · ');
    if (desk) item.append(node('p', 'project-library-handoff-desk', desk));
    item.append(node('h4', '', lead.name));
    const provenance = session.shared_from_project
      ? 'User-authored linked-project recap'
      : 'User-authored note';
    const date = node('small', 'project-library-handoff-provenance', `${provenance} · saved `);
    const saved = node('time', '', new Date(session.updated_at).toLocaleDateString());
    saved.dateTime = session.updated_at;
    date.append(saved);
    item.append(date);
    const note = node('p', 'project-library-handoff-copy');
    note.append(
      node('strong', '', session.recap ? 'Saved recap: ' : 'Saved goal: '),
      node('span', '', session.recap || session.goal)
    );
    item.append(note);
    if (lead.project_next_action || session.next_action) {
      const next = node('p', 'project-library-handoff-copy');
      next.append(
        node(
          'strong',
          '',
          lead.project_next_action
            ? 'Current saved project next action: '
            : 'Session’s saved next action: '
        ),
        node('span', '', lead.project_next_action || session.next_action)
      );
      item.append(next);
    }
    const actions = node('div', 'project-library-handoff-actions');
    actions.append(
      this.resumeNotesButton(lead, 'View session notes', true),
      this.browserButton(`Browse ${lowerNoun(this.summary?.words, { plural: true })}`, () =>
        this.hasSongs
          ? this.focusLibraryTarget(document.getElementById('projectLibrarySearch'))
          : this.goToSongs()
      )
    );
    item.append(actions);
    container.append(item);
    if (others.length) {
      const list = node('ul', 'project-library-handoff-links');
      for (const card of others) {
        const item = node('li');
        item.append(this.resumeNotesButton(card, `View ${card.name} session`));
        list.append(item);
      }
      container.append(node('h4', 'project-library-handoff-label', 'Other saved sessions'), list);
    }
    const linked = [lead, ...others].filter(card => card.workspace_id);
    if (linked.length) {
      const links = node('ul', 'project-library-handoff-links');
      for (const card of linked) {
        const item = node('li');
        item.append(this.resumeWorkspaceButton(card));
        links.append(item);
      }
      container.append(node('h4', 'project-library-handoff-label', 'Workspace shortcuts'), links);
    }
  }

  async renderResume(turn = this.resumeRead.begin()) {
    if (!turn.current()) return;
    const section = document.getElementById('projectLibraryResume');
    const container = document.getElementById('projectLibraryResumeCards');
    if (!section || !container) return;
    let view;
    try {
      view = await this.request('/resume', { signal: turn.signal });
    } catch (_) {
      if (!turn.current()) return;
      section.hidden = false;
      const error = node(
        'p',
        '',
        'Session notes could not be loaded. You can still browse the library below.'
      );
      container.replaceChildren(error);
      return;
    }
    if (!turn.current()) return;
    this.mountRecent(view);
    container.replaceChildren();
    const cards = (view.cards || []).slice(0, 3);
    section.hidden = !cards.length;
    if (cards.length && this.musicHandoff) {
      this.renderMusicHandoff(container, cards);
      return;
    }
    for (const card of cards) {
      const item = node('article', 'project-library-resume-card');
      const heading = node('h4', '', card.name);
      const session = card.session;
      item.append(
        heading,
        node('p', '', `Saved goal: ${session.goal}`),
        node('p', '', session.recap ? `Your saved recap: ${session.recap}` : 'No recap saved yet.'),
        node(
          'p',
          '',
          card.project_next_action
            ? `Current saved project next action: ${card.project_next_action}`
            : session.next_action
              ? `Session’s saved next action: ${session.next_action}`
              : 'No next action saved.'
        ),
        node(
          'small',
          '',
          `${session.shared_from_project ? 'User-authored linked-project recap' : 'User-authored note'} · saved ${new Date(session.updated_at).toLocaleDateString()}`
        )
      );
      item.append(this.resumeNotesButton(card, `View ${card.name} session`));
      if (card.workspace_id) item.append(this.resumeWorkspaceButton(card));
      container.append(item);
    }
  }

  async moreRoots(trigger) {
    if (!this.state?.next_offset) return;
    await this.run(trigger, 'Loading more saved discovery folders…', async () => {
      const page = await this.request(`/roots?offset=${this.state.next_offset}`);
      if (
        page.revision !== this.state.revision ||
        page.total_roots !== this.state.total_roots ||
        page.provider_read_only !== this.state.provider_read_only
      ) {
        await this.refresh();
        this.status('Discovery folders changed. Start with the refreshed list.');
        return;
      }
      this.state.roots = [...(this.state.roots || []), ...(page.roots || [])];
      this.state.next_offset = page.next_offset || 0;
      this.renderRoots();
    });
  }

  renderFormats() {
    const filter = document.getElementById('projectLibraryFormat');
    if (!filter) return;
    const selected = filter.value;
    const all = node('option', '', 'All formats');
    all.value = '';
    const choices = (this.state?.formats || []).slice(0, 16).map(format => {
      const option = node('option', '', format.label);
      option.value = format.id;
      return option;
    });
    filter.replaceChildren(all, ...choices);
    filter.value = choices.some(choice => choice.value === selected) ? selected : '';
  }

  // The linked folders on Team and settings, and the list's folder filter in
  // the Songs dialog: whichever of the two this page holds.
  renderRoots() {
    const roots = Array.isArray(this.state?.roots) ? this.state.roots : [];
    const filter = document.getElementById('projectLibraryRoot');
    if (filter) {
      const selected = filter.value;
      const all = node('option', '', 'All discovery folders');
      all.value = '';
      const choices = roots.map(root => {
        const option = node('option', '', root.path);
        option.value = root.id;
        return option;
      });
      filter.replaceChildren(all, ...choices);
      filter.value = choices.some(choice => choice.value === selected) ? selected : '';
    }
    const container = document.getElementById('projectLibraryRoots');
    if (!container) return;
    container.replaceChildren();
    for (const root of roots) {
      const card = node('article', 'project-library-root');
      const copy = node('div');
      copy.append(
        node('strong', '', root.path),
        node(
          'small',
          '',
          root.revoked_at
            ? 'Disconnected · historical entries retained'
            : root.needs_review
              ? 'Restore requires a new reviewed folder grant'
              : root.last_scan
                ? `${label(root.last_scan.status)} · ${root.last_scan.scope || (root.last_scan.include_subfolders ? 'folder and subfolders' : 'top level only')}${Number.isInteger(root.last_scan.projects_found) ? ` · ${root.last_scan.projects_found} projects found` : ''} · ${root.last_scan.entries_seen} names checked · ${root.last_scan.skipped_entries} skipped${root.last_scan.partial_reason ? ` · ${label(root.last_scan.partial_reason)}` : ''}`
                : 'Connected · not scanned yet'
        )
      );
      const actions = node('div', 'project-library-root-actions');
      if (!root.revoked_at && !root.needs_review && !this.readOnly) {
        if (this.musicHandoff) {
          const tree = node(
            'button',
            'modern-btn modern-btn-secondary',
            'Scan folder and subfolders'
          );
          tree.type = 'button';
          tree.addEventListener(
            'click',
            () => void this.scanRoot(root, tree, '', { includeSubfolders: true })
          );
          actions.append(tree);
        }
        const scan = node('button', 'modern-btn modern-btn-secondary', 'Review scan');
        scan.type = 'button';
        scan.addEventListener('click', () => void this.scanRoot(root, scan));
        actions.append(scan);
        if (this.musicHandoff && root.last_scan?.include_subfolders) {
          const review = node(
            'button',
            'modern-btn modern-btn-secondary',
            'Review Map suggestions'
          );
          review.type = 'button';
          review.addEventListener('click', () => this.openSetupSheet(review, '', root.id));
          actions.append(review);
        }
        if (root.has_scopes) {
          const narrower = node(
            'button',
            'modern-btn modern-btn-secondary',
            'Review smaller folder'
          );
          narrower.type = 'button';
          narrower.addEventListener('click', () => void this.knownScopes(root, narrower));
          actions.append(narrower);
        }
      }
      if (!root.revoked_at) {
        const revoke = node('button', 'modern-btn modern-btn-secondary', 'Disconnect');
        revoke.type = 'button';
        revoke.addEventListener('click', () => void this.revokeRoot(root, revoke));
        actions.append(revoke);
      }
      card.append(copy, actions);
      container.append(card);
    }
    const count = document.getElementById('projectLibraryRootCount');
    if (count)
      count.textContent = `${roots.length} of ${this.state?.total_roots || 0} discovery folders`;
    const more = document.getElementById('projectLibraryMoreRoots');
    if (more) more.hidden = !this.state?.next_offset;
    if (!roots.length)
      container.append(
        node(
          'p',
          'project-library-empty',
          'No discovery folders connected. Add one only when you want to review its metadata.'
        )
      );
  }

  // A fresh search is remembered, so Enter can wait for the answer to what was
  // typed (B4); a newer one supersedes it, and a late answer is dropped.
  search(more, options = {}) {
    const pending = this.runSearch(more, options);
    if (!more) this.currentSearch = pending;
    return pending;
  }

  async runSearch(
    more,
    { restoring = false, typing = false, song = '', headings = null, relabelled = false } = {}
  ) {
    const tbody = document.getElementById('projectLibraryRows');
    if (!this.hasSongs || (!more && !tbody)) return false; // Team and settings has no list.
    if (more && (this.searchInFlight || !this.cursor)) return;
    const turn = this.listRead.begin();
    if (!more) {
      this.searchGeneration++;
      this.cursor = '';
      this.rows = [];
      this.grouped = null;
      this.loadedPages = 0;
      if (!restoring) {
        this.restoreRead.cancel();
        this.restoringBrowser = false;
        this.handoffEntry = '';
        this.clearBrowserSelection('Selection cleared because the result scope changed.');
        this.browser.clear();
      }
      // While someone types, the rows stay until the answer replaces them.
      if (!typing) tbody.replaceChildren();
    }
    const generation = this.searchGeneration;
    const moreButton = document.getElementById('projectLibraryMore');
    if (more) {
      this.searchInFlight = true;
      moreButton.disabled = true;
    }
    const query = this.browserQuery();
    const collectionRevision =
      this.collectionScope?.id === query.collectionID ? this.collectionScope.revision : '';
    const base = {
      ...query,
      collectionRevision,
      folderSections: this.surface === 'songs',
      rangeParams: this.surface === 'songs' ? rangeParams(query.ranges, this.columns).params : {}
    };
    // Headings while a grouping is chosen and the search box is empty
    // (home-songs-group); typing makes the list flat again.
    const grouping =
      this.surface === 'songs' && !more
        ? activeGrouping(query, { tags: Boolean(tagsField(this.projectWords())) })
        : '';
    const params = libraryQuery({ ...base, cursor: more ? this.cursor : '' });
    this.renderAppliedFilters(query);
    this.status('Loading saved projects…');
    const current = () => generation === this.searchGeneration && turn.current();
    try {
      let page;
      let list = null;
      if (grouping) {
        const read = await this.readWithStars(current, () =>
          this.readGrouped(base, grouping, { signal: turn.signal, current, song, headings })
        );
        if (!read) return;
        ({ page, list } = read);
      } else {
        page = await this.readWithStars(current, () =>
          this.request(`/projects?${params}`, { signal: turn.signal })
        );
      }
      if (!current()) return;
      if (this.state) this.state.provider_read_only = page.provider_read_only;
      if (this.surface === 'songs') {
        this.projectApp = page.project_app || null;
        this.songFormats = page.song_formats || null;
        // Only a Base with a shortlist answers with its size.
        this.shortlist = Number.isInteger(page.shortlist) ? page.shortlist : null;
        this.renderShortlist();
        const hint = document.getElementById('projectLibrarySearchHint');
        if (hint) hint.hidden = page.provider_read_only !== false;
      }
      if (this.readOnly)
        this.clearBrowserSelection('Selection cleared because this library is read-only.');
      // The Home's tags in use, counted over every song (home-songs-style),
      // and how many kept songs have none (including songs the owner passed).
      if (this.surface === 'songs') {
        this.tagUses = tagUses(page);
        // The Base's list by kind, when its tags field declares kinds
        // (tags-by-kind): the Tags panel and the bar's Add read it from here.
        this.tagListView = tagList(page);
        this.untagged = Number.isInteger(page.untagged) ? page.untagged : 0;
        this.tagReview = page.tag_review || null;
        this.renderTagViews();
        this.renderTagsLine();
      }
      this.collectionScope = page.collection || null;
      this.renderAppliedFilters(query);
      if (list) {
        // Each heading has its own More; the list's own stays hidden.
        this.grouped = list;
        this.loadedPages = 1;
        this.rows = list.rows();
        this.cursor = '';
      } else {
        this.loadedPages++;
        this.rows.push(...(page.rows || []));
        this.cursor = page.next_cursor || '';
      }
      const onStar = document.activeElement?.dataset?.libraryStar;
      this.renderRows();
      if (onStar)
        [...tbody.querySelectorAll('[data-library-star]')]
          .find(star => star.dataset.libraryStar === onStar)
          ?.focus();
      this.renderQueueControls();
      moreButton.hidden = !this.cursor;
      const empty = document.getElementById('projectLibraryEmpty');
      const nothingStarred = query.view === 'shortlist' && this.shortlist === 0;
      const unstarred = document.getElementById('projectLibraryShortlistEmpty');
      if (unstarred) unstarred.hidden = !nothingStarred;
      const complete =
        this.tagReview &&
        ((query.view === 'suggested' && !this.tagReview.suggested) ||
          (query.view === 'untagged' && !this.untagged));
      if (empty) {
        empty.hidden = page.total !== 0 || nothingStarred;
        empty.textContent = complete
          ? query.view === 'suggested'
            ? 'No suggested tags left to review.'
            : 'Every song has tags.'
          : 'No projects match. Change your search or clear filters to return to the catalog.';
      }
      if (!restoring) this.saveBrowserNavigation();
      this.renderListCount(page.total);
      // The foot of a list grouped by Year or by Folder (home-songs-folders).
      if (this.surface === 'songs' && !more) void this.renderFoldersLine(grouping);
      this.status(
        this.readOnly
          ? 'Saved records are readable; the Base provider is unavailable for new changes.'
          : complete
            ? 'Choose All songs to browse your library.'
            : page.total
              ? this.tagReview
                ? ''
                : 'Select a project to inspect it. Only explicit actions change your library or open a workspace.'
              : 'No projects match. Try another filter or review a folder scan.'
      );
      return true;
    } catch (error) {
      if (generation !== this.searchGeneration || !turn.current()) return;
      // The saved tag view can outlive a provider or a card that declared tags.
      if (
        ['suggested', 'untagged'].includes(query.view) &&
        error.status === 409 &&
        !relabelled &&
        !more &&
        !query.collectionID
      ) {
        document.getElementById('projectLibraryView').value = 'all';
        const shown = await this.runSearch(false, { restoring, relabelled: true });
        if (shown) this.status('The tag view is unavailable. Showing all songs.');
        return shown;
      }
      if (grouping === TAGS_GROUPING && error.status === 409 && !relabelled) {
        // The Home no longer has the tags to group by (its package was
        // turned off while the list was open): read its words again, which
        // takes the choice away, and show the list ungrouped.
        const name = tagsField(this.projectWords())?.label || 'That grouping';
        await this.loadSummary();
        const select = document.getElementById('projectLibraryGroup');
        if (select) select.value = '';
        const shown = await this.runSearch(false, { restoring, relabelled: true });
        this.status(
          `Grouping by ${name} is not available on this Base now, so the list is not grouped.`
        );
        return shown;
      }
      this.cursor = '';
      moreButton.hidden = true;
      if (this.surface === 'songs' && !more) void this.renderFoldersLine('');
      if (grouping && !query.collectionID) {
        // Never another grouping's (or an older list's) songs under a heading.
        this.rows = [];
        this.grouped = null;
        tbody?.replaceChildren();
        this.renderQueueControls();
      }
      if (query.collectionID) {
        this.rows = [];
        tbody?.replaceChildren();
        this.clearBrowserSelection(
          'Selection cleared because collection membership could not be checked.'
        );
        this.browser.clear();
        this.renderQueueControls();
        document.getElementById('projectLibraryCount').textContent = 'Collection unavailable';
        const empty = document.getElementById('projectLibraryEmpty');
        if (empty) empty.hidden = true;
      }
      this.status(
        query.collectionID
          ? 'This collection changed or is unavailable. Refresh membership to recheck this same collection, or explicitly leave it. No unrelated projects were loaded.'
          : error.message || 'Could not load this page. Refresh the library and retry.'
      );
      return false;
    } finally {
      if (turn.current()) {
        this.searchInFlight = false;
        moreButton.disabled = false;
      }
    }
  }

  renderListCount(total) {
    const count = document.getElementById('projectLibraryCount');
    if (count) count.textContent = `${this.rows.length} of ${total} projects`;
  }

  // One read of the grouped list (home-songs-group): the server's headings,
  // their counts over the whole filtered list and the songs of one heading,
  // then one read for each other heading kept open and the pages it had. Each
  // answer must be the list's revision; otherwise the list changed and the
  // read starts again, once, and keeps what is consistent after that. `song`
  // opens the heading that holds it, through the page that shows it.
  async readGrouped(base, grouping, { signal, current, song = '', headings = null }) {
    const timeZone = viewerTimeZone();
    const read = (heading, cursor = '', show = '') =>
      this.request(
        `/projects?${libraryQuery({ ...base, grouping, heading, timeZone, cursor, song: show })}`,
        { signal }
      );
    // A refused cursor is a changed list, not a failed one.
    const readOrStale = (heading, cursor) =>
      read(heading, cursor).catch(error => {
        if (error.status === 409) return null;
        throw error;
      });
    const wanted = Array.isArray(headings) ? headings.slice(0, 20) : null;
    for (let attempt = 0; ; attempt++) {
      const first = wanted?.[0]?.id || '';
      const page = await read(first, '', first ? '' : song);
      if (!current()) return null;
      if (page.group !== grouping)
        throw new Error('The list changed. Refresh the library and retry.');
      const list = new GroupedList(grouping, page);
      list.base = base;
      // A re-read after every heading was closed keeps them closed.
      if (wanted && !first) list.open.clear();
      let reads = 20;
      let changed = false;
      for (const item of wanted || []) {
        if (!list.has(item.id)) continue;
        if (!list.isOpen(item.id)) {
          if (reads-- <= 0) break;
          const answer = await readOrStale(item.id, '');
          if (!current()) return null;
          if (!list.take(item.id, answer)) changed = true;
        }
        while (!changed && list.open.get(item.id).pages < item.pages && list.cursor(item.id)) {
          if (reads-- <= 0) break;
          const answer = await readOrStale(item.id, list.cursor(item.id));
          if (!current()) return null;
          if (!list.take(item.id, answer, true)) changed = true;
        }
        if (changed) break;
      }
      // The song to show moved under a heading that was closed (its label was
      // just set, home-songs-style): open that heading too, through the page
      // that shows it, so its pane and the keyboard's place stay with it.
      if (!changed && song && wanted && !list.rows().some(row => row.id === song) && reads > 0) {
        const answer = await read('', '', song).catch(error => {
          if (error.status === 409) return null;
          throw error;
        });
        if (!current()) return null;
        const holder = answer?.heading || '';
        if (holder && list.has(holder) && !list.isOpen(holder) && !list.take(holder, answer))
          changed = true;
      }
      if (!changed || attempt > 0) return { page, list };
    }
  }

  // A heading opens or closes (home-songs-group). Closing forgets its loaded
  // songs, so what is loaded is what is shown; the selection stays.
  async toggleHeading(id) {
    const list = this.grouped;
    if (!list || !list.has(id) || list.loading.has(id)) return;
    if (!list.isOpen(id)) {
      await this.readHeading(id, false);
      return;
    }
    list.close(id);
    this.showGrouped({ heading: id });
  }

  // The first or the next page of one heading, under the very query its
  // headings were counted with. An answer from another revision, or a cursor
  // the server refuses, reads the whole list again.
  async readHeading(id, more) {
    const list = this.grouped;
    if (!list || list.loading.has(id) || (more && !list.cursor(id))) return;
    list.loading.add(id);
    const loaded = list.open.get(id)?.rows.length || 0;
    // The pressed button says it is busy and keeps focus; the list is drawn
    // again once the answer is in.
    const attribute = more ? 'data-library-heading-more' : 'data-library-heading';
    [...(document.querySelectorAll?.(`[${attribute}]`) || [])]
      .find(element => element.getAttribute(attribute) === id)
      ?.setAttribute('aria-busy', 'true');
    let answer = null;
    try {
      const params = libraryQuery({
        ...list.base,
        grouping: list.by,
        heading: id,
        timeZone: viewerTimeZone(),
        cursor: more ? list.cursor(id) : ''
      });
      answer = await this.readWithStars(
        () => list === this.grouped,
        () => this.request(`/projects?${params}`)
      );
    } catch (error) {
      if (list !== this.grouped) return;
      list.loading.delete(id);
      if (error.status !== 409) {
        this.showGrouped({ heading: id });
        this.status(error.message || 'Could not load this heading. Refresh the library and retry.');
        return;
      }
    }
    if (list !== this.grouped) return; // a newer list replaced this one
    list.loading.delete(id);
    if (!list.take(id, answer, more)) {
      await this.reloadChangedList(id, more);
      return;
    }
    this.showGrouped(more ? { more: id, after: loaded } : { heading: id });
  }

  // The list changed after its headings were counted (a scan, an edit
  // elsewhere): read it again with the same headings open, plus the one just
  // pressed, or one more page of the heading whose More was pressed. A heading
  // never shows songs of another grouping or of an older list.
  async reloadChangedList(pressed = '', more = false) {
    const intent = this.browserIntent();
    const open = Array.isArray(intent.headings) ? intent.headings : [];
    const kept = open.find(heading => heading.id === pressed);
    if (kept && more) kept.pages += 1;
    else if (pressed && !kept) open.push({ id: pressed, pages: 1 });
    this.pendingBrowserIntent = { ...intent, headings: open };
    if (await this.restoreBrowserResults({ metadataOnly: true })) {
      this.status('The list changed while it was open, so it was read again.');
      if (pressed) this.showGrouped({ heading: pressed });
    }
  }

  // Redraw the grouped list from what is loaded, keeping keyboard focus on
  // the heading pressed, or on a heading's More, or on the first song a More
  // brought.
  showGrouped({ heading = '', more = '', after = -1 } = {}) {
    if (!this.grouped) return;
    this.rows = this.grouped.rows();
    this.renderRows();
    this.renderQueueControls();
    this.renderListCount(this.grouped.total);
    this.saveBrowserNavigation();
    const find = (attribute, id) =>
      [...(document.querySelectorAll?.(`[${attribute}]`) || [])].find(
        element => element.getAttribute(attribute) === id
      );
    let target = null;
    if (heading) target = find('data-library-heading', heading);
    else if (more) {
      const rows = this.grouped.open.get(more)?.rows || [];
      target =
        after >= 0 && rows[after]
          ? find('data-library-entry', rows[after].id)
          : find('data-library-heading-more', more);
      target ||= find('data-library-heading', more);
    }
    target?.focus?.();
  }

  // The columns read from each project's own file, while the Home's details are
  // on. A Home without them keeps the list as it is.
  factColumns() {
    const on = this.state?.song_details?.state === 'on';
    for (const { column } of FACT_COLUMNS) {
      const heading = document.getElementById(column);
      if (heading) heading.hidden = !on;
    }
    document.getElementById('projectLibraryBrowser')?.classList.toggle('has-facts', on);
    return on ? FACT_COLUMNS : [];
  }

  renderRows() {
    const tbody = document.getElementById('projectLibraryRows');
    if (!tbody) return;
    // The Songs dialog draws its own columns (renderColumns).
    const facts = this.surface === 'songs' ? [] : this.factColumns();
    tbody.replaceChildren();
    if (this.grouped) {
      // Each heading, then the loaded songs of an open one and its own More
      // (home-songs-group).
      for (const heading of this.grouped.headings) {
        tbody.append(this.headingRow(heading));
        const section = this.grouped.open.get(heading.id);
        if (!section) continue;
        for (const row of section.rows) tbody.append(this.rowNode(row, facts));
        if (section.cursor) tbody.append(this.headingMoreRow(heading));
      }
      return;
    }
    for (const row of this.rows) tbody.append(this.rowNode(row, facts));
  }

  // The number of cells a row of the list has: the tick box, Name, the
  // Home's columns and the row's own action (the Songs dialog).
  rowCellCount() {
    return this.columns.length + 3;
  }

  // "12 songs", in the Home's words.
  songCount(count) {
    const n = Number.isInteger(count) && count > 0 ? count : 0;
    return `${n} ${lowerNoun(this.projectWords(), { plural: n !== 1 })}`;
  }

  // A heading of the grouped list: a native button that says whether it is
  // open, with the heading's count of the whole filtered list.
  headingRow(heading) {
    const list = this.grouped;
    const tr = node('tr', 'project-library-heading-row');
    tr.setAttribute('role', 'row');
    const cell = node('th', 'project-library-heading-cell');
    cell.setAttribute('role', 'rowheader');
    cell.setAttribute('scope', 'rowgroup');
    cell.colSpan = this.rowCellCount();
    const button = node('button', 'project-library-heading');
    button.type = 'button';
    button.dataset.libraryHeading = heading.id;
    button.setAttribute('aria-expanded', String(list.isOpen(heading.id)));
    if (list.loading.has(heading.id)) button.setAttribute('aria-busy', 'true');
    const label = node(
      'span',
      'project-library-heading-label',
      headingLabel(list.by, heading, this.headingNone(list.by))
    );
    const count = node('span', 'project-library-heading-count', this.songCount(heading.count));
    // Two folders of one name each name their linked folder, as in Files.
    // Real spaces between the parts, so the button's name reads "2025 3 songs".
    const place = headingPlace(heading);
    button.append(
      label,
      ' ',
      ...(place ? [node('span', 'project-library-heading-place', place), ' '] : []),
      count
    );
    button.addEventListener('click', () => void this.toggleHeading(heading.id));
    cell.append(button);
    tr.append(cell);
    return tr;
  }

  // The More of one open heading with songs left to load.
  headingMoreRow(heading) {
    const tr = node('tr', 'project-library-heading-more');
    tr.setAttribute('role', 'row');
    const cell = node('td');
    cell.setAttribute('role', 'cell');
    cell.colSpan = this.rowCellCount();
    const label = headingLabel(this.grouped.by, heading, this.headingNone(this.grouped.by));
    const more = node('button', 'modern-btn modern-btn-secondary', 'More projects');
    more.type = 'button';
    more.dataset.libraryHeadingMore = heading.id;
    more.setAttribute('aria-label', `More projects in ${label}`);
    if (this.grouped.loading.has(heading.id)) more.setAttribute('aria-busy', 'true');
    more.addEventListener('click', () => void this.readHeading(heading.id, true));
    cell.append(more);
    tr.append(cell);
    return tr;
  }

  rowNode(row, facts) {
    const tr = node('tr');
    tr.setAttribute('role', 'row');
    const pick = node('td');
    // Every song can be picked for a bulk stage/status/priority edit; the
    // setup queue still takes only the catalog-only ones (queueIds).
    if (this.selectedProjects.has(row.id)) this.selectedRows.set(row.id, row);
    if (!this.readOnly) {
      const checkbox = node('input');
      checkbox.type = 'checkbox';
      checkbox.checked = this.selectedProjects.has(row.id);
      checkbox.setAttribute('aria-label', `Select ${row.name}`);
      checkbox.addEventListener('change', () => {
        const notice = document.getElementById('projectLibrarySelectionNotice');
        if (notice) notice.textContent = '';
        if (checkbox.checked && this.selectedProjects.size >= QUEUE_LIMIT) {
          checkbox.checked = false;
          this.status(`Select at most ${QUEUE_LIMIT} projects at once.`);
          return;
        }
        if (checkbox.checked) {
          this.selectedProjects.add(row.id);
          this.selectedRows.set(row.id, row);
        } else {
          this.selectedProjects.delete(row.id);
          this.selectedRows.delete(row.id);
        }
        this.renderQueueControls();
      });
      const target = node('label', 'project-library-pick');
      target.append(checkbox);
      pick.append(target);
    }
    const name = node('td');
    const inspect = node(
      'button',
      `project-library-name modern-btn ${this.tagReview ? 'modern-btn-quiet' : 'modern-btn-secondary'}`,
      row.name || 'Unnamed project'
    );
    inspect.type = 'button';
    inspect.dataset.libraryEntry = row.id;
    inspect.setAttribute('aria-label', `Inspect ${row.name || 'Unnamed project'}`);
    inspect.setAttribute('aria-pressed', String(this.browser.selected === row.id));
    inspect.addEventListener('click', () => void this.details(row.id, inspect));
    tr.className = this.browser.selected === row.id ? 'is-selected' : '';
    name.append(inspect);
    const star = this.surface === 'songs' ? this.starNode(row) : null;
    if (star) {
      name.className = 'project-library-has-star';
      name.append(star);
    }
    // The Songs dialog shows the song's group under its name (B6), and beside
    // it the song's tags in the owner's words as #chips, named for a screen
    // reader by the declared name (home-songs-style).
    const rowField = this.surface === 'songs' ? tagsField(this.projectWords()) : null;
    const rowTags = rowField && Array.isArray(row.tags) ? row.tags.filter(Boolean) : [];
    if (this.surface === 'songs' && (row.group || rowTags.length)) {
      const meta = node('small', 'project-library-group');
      if (row.group) meta.append(node('span', '', row.group));
      if (row.group && rowTags.length) {
        const separator = node('span', 'project-library-meta-separator', ' · ');
        separator.setAttribute('aria-hidden', 'true');
        meta.append(separator);
      }
      if (rowTags.length) meta.append(this.tagChips(rowField, rowTags));
      name.append(meta);
    }
    if (
      rowField &&
      this.tagReview &&
      !this.readOnly &&
      !rowTags.length &&
      Number.isInteger(row.fields_revision)
    ) {
      const line = node('div', 'library-song-line');
      name.insertBefore(line, inspect);
      line.append(
        inspect,
        inlineTagReview(
          row,
          rowField,
          (answer, trigger) => void this.answerTagAsk(row, answer, trigger, { inline: true })
        )
      );
    }
    const moved = movedNoteNode(row.moved, this.state?.roots);
    if (moved) name.append(moved);
    if (row.next_action) name.append(node('small', '', row.next_action));
    if (star && row.starred && !row.can_star)
      name.append(node('small', 'project-library-star-note', STAR_HELD));
    const exception = rowException(row);
    if (exception) name.append(node('small', 'project-library-exception', exception));
    const stage = node('td', '', row.stage && row.stage !== 'unknown' ? label(row.stage) : '—');
    if (!row.stage || row.stage === 'unknown') stage.setAttribute('aria-label', 'Stage not set');
    const saved = node('td', '', lastSavedLabel(row.last_saved_at) || '—');
    if (!row.last_saved_at) saved.setAttribute('aria-label', 'Project-file save time not known');
    stage.dataset.columnLabel =
      document.getElementById('projectLibraryStageColumn')?.textContent || '';
    saved.dataset.columnLabel =
      document.getElementById('projectLibrarySavedColumn')?.textContent || '';
    const read = facts.map(({ kind, column, unknown }) => {
      const value = factCell(row.facts, kind);
      const cell = node('td', 'project-library-fact', value || '—');
      if (!value) cell.setAttribute('aria-label', unknown);
      cell.dataset.columnLabel = document.getElementById(column)?.textContent || '';
      return cell;
    });
    // The Songs dialog's columns are Name and the Home's declared ones (B6).
    const cells =
      this.surface === 'songs'
        ? [pick, name, ...this.columns.map(column => this.columnCell(row, column))]
        : [pick, name, stage, saved, ...read];
    if (this.surface === 'songs') {
      // The Songs dialog: the row's own Open or Set up (B9), and a press
      // anywhere else on the row opens its pane (B10).
      cells.push(this.rowActionCell(row));
      tr.addEventListener('click', event => {
        if (event.target?.closest?.('button, a, input, label, select')) return;
        void this.details(row.id, inspect);
      });
    }
    for (const cell of cells) cell.setAttribute('role', 'cell');
    tr.append(...cells);
    return tr;
  }

  renderTagViews() {
    const review = this.tagReview;
    this.panel?.classList?.toggle('has-tag-review', Boolean(review));
    const search = document.getElementById('projectLibrarySearch');
    if (search)
      search.placeholder = review ? 'Search songs or next actions' : 'Project name or next action';
    const searchLabel = document.querySelector?.('label[for="projectLibrarySearch"]');
    searchLabel?.classList?.toggle('visually-hidden', Boolean(review));
    const all = document.querySelector?.('[data-library-view="all"]');
    if (all) all.textContent = review ? `All songs (${review.all})` : 'All';
    for (const [key, label] of [
      ['suggested', 'Suggested tags'],
      ['untagged', 'Untagged']
    ]) {
      const button = document.querySelector?.(`[data-library-view="${key}"]`);
      if (!button) continue;
      button.hidden = !review;
      if (review)
        button.textContent = `${label} (${key === 'suggested' ? review.suggested : this.untagged})`;
    }
  }

  // The dialog's Shortlist view, with how many songs it holds.
  renderShortlist() {
    const button = document.querySelector?.('[data-library-view="shortlist"]');
    if (!button) return;
    button.hidden = this.shortlist === null;
    button.textContent = `Shortlist (${this.shortlist || 0})`;
  }

  // The song's star. One whose folder is no longer linked can only be taken
  // off, and is then gone.
  starNode(row) {
    if (!Number.isInteger(this.shortlist) || !(row.starred || row.can_star)) return null;
    if (this.readOnly) {
      if (!row.starred) return null;
      const mark = node('span', 'project-library-star', '★');
      mark.setAttribute('role', 'img');
      mark.setAttribute('aria-label', 'On the shortlist');
      return mark;
    }
    const button = node('button', 'project-library-star', row.starred ? '★' : '☆');
    button.type = 'button';
    button.dataset.libraryStar = row.id;
    button.setAttribute('aria-pressed', String(Boolean(row.starred)));
    button.setAttribute('aria-label', starLabel(row.name, Boolean(row.starred)));
    button.addEventListener('click', () => void this.toggleStar(row, button));
    return button;
  }

  // Reads rows with the stars as last saved: an answer that a star's save
  // overlapped may hold the old star, so it is read again, never drawn.
  async readWithStars(current, read) {
    for (;;) {
      if (this.starSaves.size) await Promise.allSettled([...this.starSaves]);
      const turn = this.starTurn;
      const answer = await read();
      if (turn === this.starTurn || !current()) return answer;
    }
  }

  // Saves one star. The picks for a bulk edit, the filters and the loaded
  // pages stay as they are: a song unstarred in the Shortlist view keeps its
  // row, so the press can be taken back, until the list is next read.
  async toggleStar(row, button) {
    if (button.getAttribute('aria-busy') === 'true') return;
    button.setAttribute('aria-busy', 'true');
    const starred = !row.starred;
    const generation = this.searchGeneration;
    const saving = saveStar(this.workspaceId, row.id, starred, this.fetchImpl);
    this.starSaves.add(saving);
    this.starTurn++;
    try {
      await saving.finally(() => this.starSaves.delete(saving));
    } catch (error) {
      button.removeAttribute('aria-busy');
      this.status(error.message);
      return;
    }
    row.starred = starred;
    // A list read again meanwhile brought its own count and rows.
    if (generation === this.searchGeneration && row.can_star) {
      this.shortlist = Math.max(0, this.shortlist + (starred ? 1 : -1));
      this.renderShortlist();
    }
    const next = this.starNode(row);
    const focused = document.activeElement === button;
    if (next) button.replaceWith(next);
    else {
      const name = button.parentElement?.querySelector('[data-library-entry]');
      button.remove();
      if (focused) name?.focus();
    }
    if (next && focused) next.focus();
    const song = row.name || 'Unnamed project';
    this.status(starred ? `${song} is on the shortlist.` : `${song} is off the shortlist.`);
  }

  rowActionOptions() {
    return { readOnly: this.readOnly, app: this.projectApp, formats: this.songFormats };
  }

  async reviewMusicProject(row, trigger) {
    const id = this.workspaceId;
    const { openMusicProject } = await import('./music-project.js');
    const active = () => this.workspaceId === id && trigger.isConnected;
    if (active())
      openMusicProject({
        id,
        trigger,
        entry: row.id,
        active,
        navigate: () => this.saveBrowserNavigation()
      });
  }

  rowActionCell(row) {
    const cell = node('td', 'project-library-row-action');
    const action = songRowAction(row, this.rowActionOptions());
    if (!action) {
      // A song no app on the Base opens says so in place of the button.
      const note = songRowNote(row, this.rowActionOptions());
      if (note) cell.append(node('small', 'project-library-row-note', note));
      return cell;
    }
    const button = node(
      'button',
      `modern-btn ${action.kind === 'open' ? 'modern-btn-primary' : 'modern-btn-secondary'}`,
      action.label
    );
    button.type = 'button';
    button.dataset.libraryRowAction = row.id;
    button.setAttribute('aria-label', `${action.label}: ${row.name || 'this project'}`);
    button.addEventListener('click', () => void this.runRowAction(row, button));
    cell.append(button);
    if (this.musicHandoff && action.kind === 'setup') {
      const choose = this.browserButton('Review workspace', trigger =>
        this.reviewMusicProject(row, trigger)
      );
      choose.setAttribute('aria-label', 'Review workspace for ' + row.name);
      cell.append(choose);
    }
    return cell;
  }

  // A row's main button: Open asks the Home to open the song in its app, with
  // every check the one-press open makes; Set up starts the existing review,
  // which sets nothing up until the owner confirms it.
  async runRowAction(row, trigger = null) {
    const action = songRowAction(row, this.rowActionOptions());
    if (!action) {
      this.status(songRowBlocked(row, this.rowActionOptions()));
      return;
    }
    if (action.kind === 'setup') {
      this.hideTagAsk();
      this.openSetupSheet(trigger, row.id);
      return;
    }
    if (action.kind === 'workspace') {
      // A song with no app opens its workspace: the saved link is checked
      // again before the page goes there (open-in-live R7).
      this.hideTagAsk();
      this.saveBrowserNavigation();
      await this.openLinkedWorkspace(trigger, row.id, row.workspace_id);
      return;
    }
    if (this.opening) return;
    this.opening = true;
    if (trigger) trigger.disabled = true;
    this.hideTagAsk();
    this.status(openSongChecking(action.app));
    try {
      const outcome = await openSongInAppOutcome(this, {
        entryId: row.id,
        workspaceId: row.workspace_id,
        app: action.app,
        name: row.name,
        words: this.projectWords()
      });
      this.status(outcome.text);
      // An Open that went through asks for a song's tags in the same line;
      // the song is already opening, so the question never holds it up.
      if (outcome.opened) this.askTags(row);
    } finally {
      this.opening = false;
      if (trigger?.isConnected) {
        trigger.disabled = false;
        // A song with several project files asked which one in a dialog; the
        // button was disabled meanwhile, so the browser could not hand it the
        // focus back. A tag question that took the focus keeps it.
        if (unheldFocus(trigger.ownerDocument)) trigger.focus();
      }
    }
  }

  // Enter in the search box (B4): what the first row's main button does, on the
  // answer to what was typed. A pending search is finished first; a row with no
  // main button says why and nothing happens.
  async openFirstRow() {
    if (this.typingTimer) {
      clearTimeout(this.typingTimer);
      this.typingTimer = null;
      this.search(false, { typing: true });
    }
    let pending;
    do {
      pending = this.currentSearch;
      await pending;
    } while (pending !== this.currentSearch);
    const row = this.rows[0];
    if (!row) {
      this.status('Nothing matches, so there is nothing to open.');
      return;
    }
    const button = [...(document.querySelectorAll?.('[data-library-row-action]') || [])].find(
      item => item.dataset.libraryRowAction === row.id
    );
    await this.runRowAction(row, button || null);
  }

  // The list narrows as the owner types (B3): one request once typing pauses,
  // not one per keystroke.
  scheduleTypingSearch() {
    clearTimeout(this.typingTimer);
    this.typingTimer = setTimeout(() => {
      this.typingTimer = null;
      void this.search(false, { typing: true });
    }, TYPING_PAUSE_MS);
  }

  // Open one song in one click: its workspace is made (or the one it has is
  // used), the Home's shared assistant joins it, and the page goes there. The
  // server repeats every check; a folder with several project files comes back
  // as chips, and the same request ID makes a retry finish what is missing.
  async openRow(row, trigger, cell, selectedFile = '') {
    if (this.busy || this.readOnly || !row?.id) return;
    this.openRequests = this.openRequests || new Map();
    const requestID = this.openRequests.get(row.id) || `open-${globalThis.crypto.randomUUID()}`;
    this.openRequests.set(row.id, requestID);
    const body = { request_id: requestID };
    if (selectedFile) body.selected_file = selectedFile;
    const label = trigger?.textContent || 'Open';
    this.busy = true;
    cell?.setAttribute('aria-busy', 'true');
    if (trigger) {
      trigger.disabled = true;
      trigger.textContent = 'Opening…';
    }
    const sharing = this.state?.sharing;
    this.status(
      sharing?.state === 'on' && !sharing.assistant_missing
        ? `Opening ${row.name}… making its workspace and adding your assistant.`
        : `Opening ${row.name}… making its workspace.`
    );
    try {
      const result = await this.post(`/projects/${encodeURIComponent(row.id)}/open`, body);
      this.openRequests.delete(row.id);
      this.status(libraryOpenedMessage(row.name, result));
      const route = libraryOpenRoute(result);
      if (route) globalThis.location.assign(route);
      else void this.renderRecent(); // Staying here: the song is connected now.
    } catch (error) {
      const choices = libraryOpenChoices(error);
      if (choices.length && cell) {
        this.renderOpenChoices(row, cell, choices);
        this.status(`${row.name} has more than one project file. Choose the one to open.`);
      } else {
        this.status(error.message || `${row.name} could not be opened. Nothing was changed.`);
      }
    } finally {
      this.busy = false;
      cell?.setAttribute('aria-busy', 'false');
      if (trigger?.isConnected) {
        trigger.disabled = false;
        trigger.textContent = label;
      }
    }
  }

  // The file chips for a song folder with several project files.
  renderOpenChoices(row, cell, choices) {
    cell.querySelector('.project-library-open-choice')?.remove();
    const group = node('div', 'project-library-open-choice');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Project file to open for ${row.name}`);
    for (const name of choices) {
      const chip = node('button', 'modern-btn modern-btn-secondary', name);
      chip.type = 'button';
      chip.dataset.libraryOpenFile = name;
      chip.addEventListener('click', () => void this.openRow(row, chip, cell, name));
      group.append(chip);
    }
    cell.append(group);
    group.querySelector('button')?.focus();
  }

  // Bulk fields apply to every loaded canonical entry. The review uses
  // queueIds separately; connected and needs-review entries are not excluded.
  selectableRows() {
    return this.readOnly ? [] : this.rows;
  }

  // The selected songs the review takes: catalog-only ones. A song picked
  // only for a bulk edit stays out.
  queueIds() {
    return [...this.selectedProjects].filter(
      id => (this.selectedRows.get(id)?.connection ?? 'catalog_only') === 'catalog_only'
    );
  }

  clearBrowserSelection(message) {
    const count = this.selectedProjects.size;
    this.clearSelection();
    const notice = document.getElementById('projectLibrarySelectionNotice');
    if (notice && count) notice.textContent = message;
  }

  clearSelection() {
    this.selectedProjects.clear();
    this.selectedRows.clear();
  }

  toggleSelectAll() {
    const pickable = this.selectableRows();
    if (this.queue || !pickable.length) return;
    const notice = globalThis.document?.getElementById('projectLibrarySelectionNotice');
    if (notice) notice.textContent = '';
    if (this.selectedProjects.size) {
      this.clearSelection();
    } else {
      let left = 0;
      for (const row of pickable) {
        if (this.selectedProjects.has(row.id)) continue;
        if (this.selectedProjects.size >= QUEUE_LIMIT) left++;
        else {
          this.selectedProjects.add(row.id);
          this.selectedRows.set(row.id, row);
        }
      }
      if (left)
        this.status(
          `Selected ${QUEUE_LIMIT}, the limit for one action; ${left} loaded projects were left out.`
        );
      else if (this.cursor || this.grouped?.hasMore())
        this.status(
          'Selected the loaded projects only. Loading more does not select additional projects.'
        );
    }
    this.renderRows();
    this.renderQueueControls();
  }

  // The selection tools, and a review queue saved before songs-on-the-map:
  // shown only while one exists, to resume or discard it. No new one starts.
  renderQueueControls() {
    const message = document.getElementById('projectLibraryQueueStatus');
    const resume = document.getElementById('projectLibraryQueueResume');
    const discard = document.getElementById('projectLibraryQueueDiscard');
    if (!message || !resume || !discard) return;
    const pending = this.queue;
    message.textContent =
      pending?.status === 'expired'
        ? 'A saved review queue expired. Discard it; nothing was put on the map by expiry.'
        : pending
          ? `A saved review queue: ${pending.index} of ${pending.ids.length} handled · ${pending.skipped?.length || 0} skipped. Each remaining song needs its own review; songs already on the map stay there.`
          : '';
    const selectAll = document.getElementById('projectLibrarySelectAll');
    if (selectAll) {
      const pickable = this.selectableRows();
      selectAll.textContent = this.selectedProjects.size
        ? 'Clear selection'
        : pickable.length > QUEUE_LIMIT
          ? `Select first ${QUEUE_LIMIT} loaded projects`
          : `Select loaded projects (${pickable.length})`;
      selectAll.hidden = this.readOnly;
      selectAll.disabled = this.busy || this.readOnly || !!pending || pickable.length === 0;
    }
    resume.hidden = discard.hidden = !pending;
    resume.disabled = this.busy || this.readOnly || pending?.status === 'expired';
    discard.disabled = this.busy;
    const setupActions = document.getElementById('projectLibraryQueueActions');
    if (setupActions) setupActions.hidden = !pending;
    this.renderBulkControls();
    // The count line's button follows the ticks: Put all, or Put N.
    this.renderSetupLine();
  }

  // The selected songs a bulk edit sends, with the row each had when picked.
  bulkTargets() {
    return [...this.selectedProjects]
      .map(id => this.selectedRows.get(id))
      .filter(row => row && Number.isInteger(row.fields_revision));
  }

  // Set stage… / Set status… / Set priority… (FR16, FR21): shown from one
  // selected song; a read-only Home has no checkboxes and no bulk controls.
  renderBulkControls() {
    const bar = document.getElementById('projectLibraryBulk');
    if (!bar) return;
    const targets = this.bulkTargets();
    bar.hidden = this.readOnly || targets.length === 0;
    const count = document.getElementById('projectLibraryBulkCount');
    if (count) count.textContent = bulkCountText(targets.length);
    for (const field of Object.keys(BULK_FIELDS)) {
      const select = document.getElementById(BULK_FIELDS[field].control);
      if (select) select.disabled = this.busy || this.readOnly || targets.length === 0;
    }
    this.renderBulkTagControls(targets);
  }

  // Draw a select's options only when they change, so an open one keeps its
  // place. An entry with `group` is an option group of its `options`.
  fillSelect(select, options) {
    const key = JSON.stringify(options);
    if (select.dataset.options === key || typeof document.createElement !== 'function') return;
    const optionNode = option => {
      const element = node('option', '', option.text);
      element.value = option.value;
      return element;
    };
    select.replaceChildren(
      ...options.map(option => {
        if (!Array.isArray(option.options)) return optionNode(option);
        const group = node('optgroup');
        group.label = option.group;
        group.append(...option.options.map(optionNode));
        return group;
      })
    );
    select.dataset.options = key;
  }

  // Add to <tags> and Remove from <tags> (home-songs-style 2.0): only on a
  // Home whose words declare tags, named by them. Add offers every tag in use
  // (most used first) and a new one; Remove the tags the ticked songs hold.
  renderBulkTagControls(targets) {
    const add = document.getElementById('projectLibraryBulkTagAdd');
    const remove = document.getElementById('projectLibraryBulkTagRemove');
    if (!add || !remove) return;
    const field = tagsField(this.projectWords());
    add.hidden = remove.hidden = !field;
    if (!field) {
      this.showBulkTagForm(false);
      return;
    }
    const name = field.label.toLowerCase();
    const plural = lowerNoun(this.projectWords(), { plural: true });
    add.setAttribute('aria-label', `Add to ${name} of the selected ${plural}`);
    remove.setAttribute('aria-label', `Remove from ${name} of the selected ${plural}`);
    const off = this.busy || this.readOnly || targets.length === 0;
    add.disabled = off;
    this.fillSelect(add, tagAddChoices(field, this.tagUses, this.tagListView));
    const removable = tagRemoveOptions(field, targets);
    remove.disabled = off || removable.length < 2;
    this.fillSelect(remove, removable);
    const label = document.getElementById('projectLibraryBulkTagNewLabel');
    if (label) label.textContent = `Add to ${name}`;
    const apply = document.getElementById('projectLibraryBulkTagApply');
    if (apply) apply.disabled = off;
  }

  // The field for new tags, beside Add to <tags>.
  showBulkTagForm(open) {
    const form = document.getElementById('projectLibraryBulkTagNew');
    if (!form) return;
    form.hidden = !open;
    const input = document.getElementById('projectLibraryBulkTagInput');
    if (!input) return;
    input.value = '';
    input.setCustomValidity?.('');
    if (open) input.focus?.();
  }

  // One revision-checked bulk write that adds or removes tags on every ticked
  // song: the same write, cap, skips, replay and Undo as stage, status and
  // priority. Each song keeps its other tags and plugin fields; a song that
  // would hold too many is skipped; Undo puts back each song's own earlier
  // tags, none included.
  async applyBulkTags(action, tags, trigger) {
    const field = tagsField(this.projectWords());
    const targets = this.bulkTargets();
    if (!field || !tags.length || this.readOnly || this.busy || !targets.length) return;
    const previous = new Map(
      targets.map(row => [row.id, Array.isArray(row.tags) ? [...row.tags] : []])
    );
    let outcome = null;
    await this.run(
      trigger,
      `${action === 'remove' ? 'Removing' : 'Adding'} for ${bulkCountText(targets.length)}…`,
      async () => {
        outcome = await this.post('/projects/fields/bulk', {
          entries: targets.map(row => ({
            entry_id: row.id,
            if_fields_revision: row.fields_revision
          })),
          patch: action === 'remove' ? removeTagsPatch(field, tags) : addTagsPatch(field, tags),
          idempotency_key: operationKey('bulk-fields')
        });
        this.applyBulkOutcome(outcome);
        this.showBulkTagForm(false);
        this.clearSelection();
        this.renderRows();
        await this.refreshBrowserMetadata();
      }
    );
    if (!outcome) return;
    const updated = Array.isArray(outcome.updated) ? outcome.updated : [];
    // The line names the tags as the Home now spells them.
    const spelled =
      action === 'add' && updated.length
        ? tags.map(
            tag =>
              storedTagValues(updated[0].fields, field).find(
                held => held.toLowerCase() === tag.toLowerCase()
              ) || tag
          )
        : tags;
    this.showBulkResult(
      tagBulkResultText(
        action,
        spelled.join(' #'),
        bulkCountText(updated.length),
        bulkSkippedText(outcome.skipped)
      ),
      {
        field: 'tags',
        entries: updated.map(item => ({
          id: item.entry_id,
          previous: previous.get(item.entry_id),
          revision: item.fields?.revision
        }))
      }
    );
  }

  // One existing revision-checked bulk request. Refresh only saved result and
  // selected-pane metadata afterward; never scan or refresh Files implicitly.
  async applyBulk(field, choice, trigger) {
    const spec = BULK_FIELDS[field];
    const targets = this.bulkTargets();
    if (!spec || !choice || this.readOnly || this.busy || !targets.length) return;
    const patch = spec.patch(choice);
    const previous = new Map(targets.map(row => [row.id, spec.read(row)]));
    let outcome = null;
    await this.run(
      trigger,
      `Setting ${spec.name} for ${bulkCountText(targets.length)}…`,
      async () => {
        outcome = await this.post('/projects/fields/bulk', {
          entries: targets.map(row => ({
            entry_id: row.id,
            if_fields_revision: row.fields_revision
          })),
          patch,
          idempotency_key: operationKey('bulk-fields')
        });
        this.applyBulkOutcome(outcome);
        this.clearSelection();
        this.renderRows();
        await this.refreshBrowserMetadata();
      }
    );
    if (!outcome) return;
    const updated = Array.isArray(outcome.updated) ? outcome.updated : [];
    this.showBulkResult(bulkResultText(field, choice, updated.length, outcome.skipped), {
      field,
      entries: updated.map(item => ({
        id: item.entry_id,
        previous: previous.get(item.entry_id),
        revision: item.fields?.revision
      }))
    });
  }

  // Updated songs take the server's fields; the shelf keeps its row order.
  applyBulkOutcome(outcome) {
    const field = tagsField(this.projectWords());
    for (const item of Array.isArray(outcome?.updated) ? outcome.updated : []) {
      const row = this.rows.find(candidate => candidate.id === item.entry_id);
      if (!row || !item.fields) continue;
      row.stage = item.fields.stage || 'unknown';
      row.status = item.fields.status || 'unknown';
      if (item.fields.priority == null) delete row.priority;
      else row.priority = item.fields.priority;
      row.fields_revision = item.fields.revision;
      if (field) {
        row.tags = storedTagValues(item.fields, field);
        row.tags_passed = Boolean(item.tags_passed);
        if (row.tags.length || row.tags_passed) delete row.suggested_tags;
      }
    }
  }

  showBulkResult(text, undo) {
    const line = document.getElementById('projectLibraryBulkResult');
    const message = document.getElementById('projectLibraryBulkResultText');
    const button = document.getElementById('projectLibraryBulkUndo');
    globalThis.clearTimeout?.(this.bulkUndo?.timer);
    this.bulkUndo = null;
    if (message) message.textContent = text;
    if (line) line.hidden = false;
    const undoable =
      undo &&
      undo.entries.some(entry =>
        Number.isInteger(undo.field === 'review' ? entry.if_fields_revision : entry.revision)
      );
    if (button) {
      button.hidden = !undoable;
      button.disabled = false;
    }
    if (!undoable) return;
    // Undo is client state only and lasts thirty seconds (FR19).
    this.bulkUndo = {
      ...undo,
      timer: globalThis.setTimeout?.(() => {
        this.bulkUndo = null;
        if (button) button.hidden = true;
      }, BULK_UNDO_MS)
    };
  }

  // Undo sends the inverse: each song's previous value, with the revision the
  // bulk edit returned. Songs that shared a previous value go in one request.
  async undoBulk(trigger) {
    const undo = this.bulkUndo;
    if (!undo || this.busy) return;
    globalThis.clearTimeout?.(undo.timer);
    this.bulkUndo = null;
    // A tags edit's inverse sets each song's own earlier tags, none included
    // (home-songs-style); a Home that no longer declares tags refuses it, and
    // the line says so.
    const field = tagsField(this.projectWords());
    const spec =
      undo.field === 'tags'
        ? { inverse: previous => setTagsPatch(field || { id: '' }, previous || []) }
        : BULK_FIELDS[undo.field];
    const groups = new Map();
    if (undo.field === 'review') {
      groups.set('review', { entries: undo.entries });
    } else {
      for (const entry of undo.entries) {
        if (!Number.isInteger(entry.revision)) continue;
        const key = JSON.stringify(entry.previous ?? null);
        if (!groups.has(key)) groups.set(key, { patch: spec.inverse(entry.previous), entries: [] });
        groups.get(key).entries.push({ entry_id: entry.id, if_fields_revision: entry.revision });
      }
    }
    let restored = 0;
    let finished = false;
    const skipped = [];
    await this.run(trigger, 'Undoing…', async () => {
      try {
        for (const group of groups.values()) {
          const outcome = await this.post('/projects/fields/bulk', {
            ...group,
            idempotency_key: operationKey('bulk-undo')
          });
          this.applyBulkOutcome(outcome);
          restored += Array.isArray(outcome.updated) ? outcome.updated.length : 0;
          skipped.push(...(Array.isArray(outcome.skipped) ? outcome.skipped : []));
        }
        finished = true;
      } finally {
        this.renderRows();
        await this.refreshBrowserMetadata();
      }
    });
    this.showBulkResult(
      finished
        ? `Undid: restored ${bulkCountText(restored)}${bulkSkippedText(skipped)}`
        : `Undo stopped after restoring ${bulkCountText(restored)}. Refresh the shelf to see each song.`,
      null
    );
  }

  // Browser storage is only an optional same-tab, previously confirmed creator
  // retry key. Home order, skips and connection receipts come from the server.
  renderQueueHistory() {
    if (typeof document === 'undefined') return;
    const section = document.getElementById('projectLibraryQueueHistory');
    const rows = document.getElementById('projectLibraryQueueHistoryRows');
    if (!section || !rows) return;
    rows.replaceChildren();
    section.hidden = !this.recentQueues.length;
    for (const outcome of this.recentQueues.slice(0, 5)) {
      rows.append(
        node(
          'li',
          '',
          `${outcome.status === 'complete' ? 'Completed' : 'Discarded'} ${new Date(outcome.finished_at).toLocaleDateString()} · ${outcome.connected_count} connected · ${outcome.skipped_count} skipped. ${outcome.status === 'discarded' ? 'Unreviewed songs were not activated.' : 'Every song was handled individually.'}`
        )
      );
    }
  }

  saveQueue() {
    const key = `ori:library-queue:${this.workspaceId}`;
    try {
      if (this.queue) globalThis.sessionStorage.setItem(key, JSON.stringify(this.queue));
      else globalThis.sessionStorage.removeItem(key);
      this.renderQueueControls();
      return true;
    } catch (_) {
      this.renderQueueControls();
      return false;
    }
  }

  async restoreQueue() {
    const local = readActivationQueue(this.workspaceId);
    const { queue, recent } = await this.request('/queue');
    this.recentQueues = Array.isArray(recent) ? recent.slice(0, 5) : [];
    if (queue?.status === 'expired') {
      this.queue = {
        ...queue,
        home_id: this.workspaceId,
        created_at: Date.parse(queue.created_at),
        pending: null
      };
      this.status(
        'Saved review queue expired. Discard it before starting another. No project was created by expiry.'
      );
    } else if (queue?.status === 'active') {
      this.queue = {
        ...queue,
        home_id: this.workspaceId,
        created_at: Date.parse(queue.created_at),
        pending:
          local?.id === queue.id && local.ids[local.index] === queue.ids[queue.index]
            ? local.pending
            : null
      };
    } else {
      // A legacy tab-only queue is never promoted to authority.
      this.queue = local && !local.id ? local : null;
    }
    this.saveQueue();
    this.renderQueueHistory();
  }

  async progressQueue(action, entryID) {
    if (!this.queue?.id) {
      this.queue.index++; // legacy tab-only queue, never a new queue
      this.queue.pending = null;
      return;
    }
    const queue = this.queue;
    const result = await this.post(`/queue/${encodeURIComponent(queue.id)}/progress`, {
      entry_id: entryID,
      action,
      if_revision: queue.revision,
      request_key: operationKey(`queue-${action}`)
    });
    this.queue = {
      ...this.queue,
      ...result.queue,
      created_at: Date.parse(result.queue.created_at),
      pending: null
    };
    this.saveQueue();
  }

  // No new review queue starts (songs-on-the-map: the one review takes the
  // ticked songs). A queue saved before can still be resumed or discarded
  // until it is gone; the queue endpoints stay for it.
  async discardQueue(trigger) {
    if (
      !this.queue ||
      this.busy ||
      !(await this.confirm(
        'Discard this review queue?',
        [
          'This discards the saved Base queue and its skip/order history. Any project you separately confirmed stays connected.'
        ],
        'Discard queue',
        trigger
      ))
    )
      return;
    try {
      if (this.queue.id) {
        await this.post(`/queue/${encodeURIComponent(this.queue.id)}/discard`, {
          if_revision: this.queue.revision,
          request_key: operationKey('queue-discard'),
          confirm: true
        });
      }
      this.queue = null;
      this.saveQueue();
      await this.restoreQueue();
      this.status('Saved review queue discarded. Connected projects were not changed.');
    } catch (error) {
      await this.restoreQueue().catch(() => {});
      this.status(error.message);
    }
  }

  // `offer` is the host's reviewed-integration offer for a song that cannot be
  // set up yet. Choosing it pauses the queue at this same song (no progress, no
  // creator, no review token); it resumes from here with a fresh review.
  queueChoice(name, position, count, trigger, reason = '', offer = null) {
    return new Promise(resolve => {
      const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
      const form = node('form');
      form.method = 'dialog';
      const heading = node('h2', '', `Song ${position} of ${count} · ${name}`);
      heading.id = operationKey('queue-heading');
      dialog.setAttribute('aria-labelledby', heading.id);
      const actions = node('div', 'assistant-program-dialog-actions');
      const pause = node('button', 'modern-btn modern-btn-secondary', 'Pause queue');
      const skip = node('button', 'modern-btn modern-btn-secondary', 'Skip this song');
      const proceed = node('button', 'modern-btn modern-btn-primary', 'Review this song');
      pause.type = skip.type = 'button';
      proceed.type = 'submit';
      let choice = 'pause';
      pause.addEventListener('click', () => dialog.close());
      skip.addEventListener('click', () => {
        choice = 'skip';
        dialog.close();
      });
      form.addEventListener('submit', event => {
        if (reason) {
          event.preventDefault(); // an unavailable item can be skipped, never reviewed
          return;
        }
        choice = 'review';
      });
      actions.append(pause, skip);
      if (reason && offer?.quest_id && offer?.display_name) {
        const integration = node(
          'button',
          'modern-btn modern-btn-primary',
          `Review the ${offer.display_name} integration`
        );
        integration.type = 'button';
        integration.addEventListener('click', () => {
          choice = 'integration';
          dialog.close();
        });
        actions.append(integration);
      }
      if (!reason) actions.append(proceed);
      form.append(
        heading,
        node(
          'p',
          '',
          reason
            ? `${reason} Project setup is unavailable. Skip this song or pause the saved Base queue; neither action creates a project.${offer ? ' You can also review the integration; the queue stays paused on this song until you resume it.' : ''}`
            : 'This song needs its own authoritative-file choice and final confirmation. Skipping creates nothing; pausing keeps the saved Base queue.'
        ),
        actions
      );
      dialog.append(form);
      document.body.append(dialog);
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          trigger?.focus?.();
          resolve(choice);
        },
        { once: true }
      );
      dialog.showModal();
      pause.focus();
    });
  }

  async continueQueue(trigger) {
    if (!this.queue || this.readOnly || this.busy) return;
    await this.run(trigger, 'Checking the next saved project before review…', async () => {
      await this.restoreQueue();
      if (this.queue?.status === 'expired') {
        this.status(
          'Queue expired. Discard it and start a new review; no project was created by expiry.'
        );
        return;
      }
      if (!this.queue) return;
      while (this.queue && this.queue.index < this.queue.ids.length) {
        const id = this.queue.ids[this.queue.index];
        const path = `/projects/${encodeURIComponent(id)}`;
        try {
          let detail;
          try {
            detail = await this.request(path);
          } catch (error) {
            if (error.status !== 404) throw error;
            // An explicit Home forget may remove the current catalog record.
            // It cannot silently abandon later queued songs: only a new Skip
            // gesture may advance, and no review/creator path is offered.
            const action = await this.queueChoice(
              'No longer in this Base library',
              this.queue.index + 1,
              this.queue.ids.length,
              trigger,
              'This saved catalog record was removed.'
            );
            if (action === 'pause') {
              this.status('Review queue paused; no other song was connected.');
              return;
            }
            await this.progressQueue('skip', id);
            if (this.queue?.index === this.queue.ids.length) {
              this.queue = null;
              this.saveQueue();
              await this.restoreQueue();
              this.status('Review queue complete. Only separately confirmed songs were connected.');
              return;
            }
            this.saveQueue();
            continue;
          }
          if (detail.row.connection === 'connected') {
            await this.progressQueue('connected', id);
          } else if (this.queue.pending) {
            await this.post(`${path}/activation/commit`, {
              review_token: this.queue.pending.token,
              idempotency_key: this.queue.pending.key,
              confirm: true
            });
            await this.progressQueue('connected', id);
            await this.refresh();
          } else {
            const eligibility = await this.request(`${path}/activation`);
            const canReview = ['review_available', 'file_choice_required'].includes(
              eligibility.state
            );
            const action = await this.queueChoice(
              detail.row.name,
              this.queue.index + 1,
              this.queue.ids.length,
              trigger,
              canReview ? '' : eligibility.reason || 'Project setup needs a fresh review.',
              canReview ? null : eligibility.integration_offer || null
            );
            if (action === 'pause') {
              this.status('Review queue paused; no other song was connected.');
              return;
            }
            if (action === 'integration' && eligibility.integration_offer) {
              // The queue stays exactly here: same song, no progress, no creator.
              this.status(
                'Review queue paused on this song while you review the integration. Resume it afterwards for a fresh check.'
              );
              this.startIntegrationReview(detail, eligibility.integration_offer);
              return;
            }
            if (action === 'skip') {
              await this.progressQueue('skip', id);
            } else if (!canReview) {
              this.status(`${detail.row.name}: project setup is unavailable. Queue paused.`);
              return;
            } else {
              const input = await this.activationInput(detail, eligibility, trigger);
              if (!input) {
                this.status('Review queue paused before project setup.');
                return;
              }
              const review = await this.post(`${path}/activation/review`, input);
              if (
                !(await this.confirm(
                  'Connect this one project?',
                  [
                    `Queue item ${this.queue.index + 1} of ${this.queue.ids.length}: ${review.workspace_name}`,
                    `Authoritative file: ${review.project_file}`,
                    `Installed project roles: ${(review.project_role_labels || []).join(', ')}`,
                    review.statement,
                    'Other queued songs remain untouched until separately confirmed.'
                  ],
                  'Connect project',
                  trigger
                ))
              ) {
                this.status('Review queue paused without connecting this song.');
                return;
              }
              this.queue.pending = {
                id,
                token: review.token,
                key: operationKey('queue-activation')
              };
              if (!this.saveQueue()) {
                throw new Error(
                  'This tab cannot retain a confirmed creator retry key; no project was created. Use one-project review instead.'
                );
              }
              await this.post(`${path}/activation/commit`, {
                review_token: review.token,
                idempotency_key: this.queue.pending.key,
                confirm: true
              });
              await this.progressQueue('connected', id);
              await this.refresh();
            }
          }
          if (!this.queue || this.queue.index === this.queue.ids.length) {
            this.queue = null;
            this.saveQueue();
            await this.restoreQueue();
            this.status('Review queue complete. Only separately confirmed songs were connected.');
            if (typeof document !== 'undefined')
              document.getElementById('projectLibraryStatus')?.focus();
            return;
          }
          this.saveQueue();
        } catch (error) {
          if (this.queue?.pending) {
            // A lost HTTP reply does not prove the creator failed. Refresh
            // the saved link projection before showing the paused queue;
            // resume still reconciles the exact confirmed operation key.
            try {
              await this.refresh();
            } catch (_) {
              // Keep the retry key. The next explicit resume rechecks it.
            }
            this.status(
              `${error.message || 'The result is uncertain'}. Review the saved link above. Queue paused; resume with this tab’s confirmed key. If this tab closes after a child was created but before the Base recorded it, return to this Base’s Review linked projects shelf to separately review its exact reciprocal link. Base queue order and skips survive tab closure; only this tab’s confirmed retry key does not.`
            );
          } else {
            this.status(
              `${error.message || 'Project setup needs a fresh review.'} Queue paused; previously confirmed projects remain connected.`
            );
          }
          return;
        }
      }
    });
  }

  // Resolves true for the primary action, false for Cancel and, when an
  // `alternative` label is given, 'alternative' for that second action.
  confirm(
    title,
    lines,
    action,
    trigger,
    { destructive = false, alternative = '', cancelLabel = 'Cancel' } = {}
  ) {
    return new Promise(resolve => {
      const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
      const form = node('form');
      form.method = 'dialog';
      const heading = node('h2', '', title);
      heading.id = operationKey('heading');
      dialog.setAttribute('aria-labelledby', heading.id);
      const list = node('ul');
      for (const line of lines) list.append(node('li', '', line));
      const actions = node('div', 'assistant-program-dialog-actions');
      const cancel = node('button', 'modern-btn modern-btn-secondary', cancelLabel);
      cancel.type = 'button';
      const accept = node(
        'button',
        `modern-btn ${destructive ? 'modern-btn-danger' : 'modern-btn-primary'}`,
        action
      );
      accept.type = 'submit';
      actions.append(cancel);
      let accepted = false;
      if (alternative) {
        const other = node('button', 'modern-btn modern-btn-secondary', alternative);
        other.type = 'button';
        other.setAttribute('data-confirm-alternative', '');
        other.addEventListener('click', () => {
          accepted = 'alternative';
          dialog.close();
        });
        actions.append(other);
      }
      actions.append(accept);
      form.append(heading, list, actions);
      dialog.append(form);
      document.body.append(dialog);
      cancel.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', () => {
        accepted = true;
      });
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          trigger?.focus?.();
          resolve(accepted);
        },
        { once: true }
      );
      dialog.showModal();
      cancel.focus();
    });
  }

  // announced: the setup card's button already said it starts the library (for a
  // collection the person chose), and the folder's own review follows, so this
  // step needs no dialog of its own. Any other entry still asks first.
  async initialize(trigger, { announced = false } = {}) {
    await this.run(trigger, 'Preparing your saved project links for review…', async () => {
      const review = await this.post('/initialize/review');
      if (
        !announced &&
        !(await this.confirm(
          'Start a Base project library?',
          [
            `${review.linked_count} exact linked projects will be represented without creating a workspace or scanning a folder.`,
            'Saved user notes are copied once; existing project files stay unchanged.'
          ],
          'Start library',
          trigger
        ))
      )
        return;
      await this.post('/initialize/commit', {
        review_token: review.token,
        idempotency_key: operationKey('initialize'),
        confirm: true
      });
      await this.refresh();
    });
    if (this.offerID && this.state?.initialized === true)
      await this.addFolder(trigger, this.offerID);
  }

  // The carried collection has been used: forget it and drop it from the address
  // so a reload does not offer it again.
  consumeOffer(offerID) {
    this.offerID = '';
    this.onOfferConsumed?.(offerID);
    if (offerID && globalThis.history?.replaceState && globalThis.location?.href) {
      const url = new URL(globalThis.location.href);
      url.searchParams.delete('folder_offer_id');
      globalThis.history.replaceState(globalThis.history.state, '', url);
    }
  }

  async addFolder(trigger, offerID = this.offerID) {
    await this.run(trigger, 'Preparing the folder selection…', async () => {
      let picked;
      if (offerID) {
        try {
          picked = await this.post('/roots/pick-offer', { offer_id: offerID });
        } catch (error) {
          // Ask the server why, rather than telling every failure "expired or
          // changed". Package/Home/picker problems are not fixed by a new pick.
          await this.restoreCollectionContinuation({ adopt: false });
          const recovery = selectionRecovery({
            reason: error.reason,
            continuation: this.continuations.find(item => item.offer_id === offerID) || null
          });
          if (!recovery.repick) {
            this.status(recovery.message);
            return;
          }
          if (
            !(await this.confirm(
              'Choose the folder again?',
              [recovery.message],
              'Open folder picker',
              trigger
            ))
          )
            return;
        }
      }
      if (!picked) picked = await this.post('/roots/pick');
      if (picked.cancelled) {
        this.status('No folder was chosen. Nothing was connected or read.');
        return;
      }
      if (picked.existing_root_id) {
        // This Home already approved the folder. A second root review would end
        // in a refused duplicate after the user confirmed it, so continue at that
        // root's own scan review. The offer is spent: nothing else to grant.
        this.consumeOffer(offerID);
        await this.refresh();
        this.status('This folder is already connected to your Base. Review a fresh scan of it.');
        await this.scanRootFlow(picked.existing_root_id, trigger);
        return;
      }
      const review = await this.post('/roots/review', {
        selection_token: picked.selection_token,
        if_revision: this.state.revision
      });
      if (
        !(await this.confirm(
          'Connect this discovery folder?',
          [
            review.root_path,
            review.scope,
            'Connecting permits metadata-only reads; it does not start a scan, open a session, or activate a project.'
          ],
          'Connect folder',
          trigger
        ))
      ) {
        // The inert review still advanced the Home document revision; without a
        // refresh the next attempt would send a stale one and be refused.
        await this.refresh();
        this.status('Folder not connected. Nothing was granted or read.');
        return;
      }
      const receipt = await this.post('/roots/commit', {
        review_token: review.token,
        idempotency_key: operationKey('root'),
        confirm: true
      });
      this.consumeOffer(offerID);
      await this.refresh();
      // The next review follows the refreshed revision of the grant just made.
      // The scan review is itself the disclosure and confirmation (folder,
      // bounds, cancel), so a separate "scan now?" question only added a stop.
      // Cancelling it keeps the connected root; the setup card then offers the
      // scan again without another folder pick.
      await this.scanRootFlow(receipt.root_id, trigger);
    });
  }

  async knownScopes(root, trigger) {
    await this.run(trigger, 'Loading previously observed folders…', async () => {
      const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
      const heading = node('h2', '', 'Choose a smaller folder');
      heading.id = operationKey('scope-heading');
      dialog.setAttribute('aria-labelledby', heading.id);
      const explanation = node(
        'p',
        '',
        'These names were observed during an earlier scan. Choosing one only opens a separate metadata-scan review; unavailable folders cannot be scanned.'
      );
      const choices = node('ul', 'project-library-scope-list');
      const note = node('p', '', '');
      note.setAttribute('role', 'status');
      const actions = node('div', 'assistant-program-dialog-actions');
      const more = node('button', 'modern-btn modern-btn-secondary', 'More folders');
      more.type = 'button';
      more.hidden = true;
      const close = node('button', 'modern-btn modern-btn-secondary', 'Close');
      close.type = 'button';
      close.addEventListener('click', () => dialog.close());
      actions.append(more, close);
      dialog.append(heading, explanation, choices, note, actions);
      let nextOffset = 0;
      const load = async offset => {
        const page = await this.request(
          `/roots/${encodeURIComponent(root.id)}/scopes?${new URLSearchParams({ if_revision: String(this.state.revision), offset: String(offset) })}`
        );
        for (const choice of page.rows || []) {
          const item = node('li');
          const select = node('button', 'modern-btn modern-btn-secondary', choice.relative_folder);
          select.type = 'button';
          select.addEventListener('click', () => {
            dialog.close();
            void this.scanRoot(root, trigger, choice.id);
          });
          item.append(select);
          choices.append(item);
        }
        nextOffset = page.next_offset || 0;
        more.hidden = !nextOffset;
        note.textContent = `${choices.children.length} of ${page.total} previously observed folders`;
      };
      await load(0);
      more.addEventListener('click', async () => {
        more.disabled = true;
        try {
          await load(nextOffset);
        } catch (error) {
          note.textContent = `${error.message || 'The library changed.'} Close and retry.`;
          more.hidden = true;
        } finally {
          more.disabled = false;
        }
      });
      document.body.append(dialog);
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          trigger?.focus?.();
        },
        { once: true }
      );
      dialog.showModal();
      close.focus();
    });
  }

  async scanRoot(root, trigger, scopeID = '', options) {
    await this.run(trigger, 'Preparing a one-time metadata scan review…', () =>
      this.scanRootFlow(root.id, trigger, scopeID, options)
    );
  }

  // Rescan (FR2): the same review and commit pair as "Review scan" for every
  // connected root in turn, without the confirmation page: a rescan of an
  // already approved folder reads names only and grants nothing new. Each
  // commit finishes before the next review starts, so two scans never overlap,
  // and each review uses the revision the previous scan left.
  async rescanAll(trigger) {
    const roots = rescanRoots(this.state);
    if (this.busy || this.readOnly || !roots.length) return;
    const outcomes = [];
    await this.run(trigger, 'Scanning…', async () => {
      try {
        for (const [index, root] of roots.entries()) {
          this.rescanProgress = { index: index + 1, total: roots.length };
          this.renderFreshness();
          // The state may have been re-read after the previous scan.
          if (!rescanRoots(this.state).some(item => item.id === root.id)) continue;
          outcomes.push(await this.scanRootFlow(root.id, trigger, '', { confirmed: true }));
        }
      } finally {
        this.rescanProgress = null;
        this.renderFreshness();
      }
      if (outcomes.length > 1) {
        const complete = outcomes.filter(item => item?.status === 'complete').length;
        this.status(
          `Rescanned ${outcomes.length} folders · ${complete} complete${
            complete < outcomes.length ? ` · ${outcomes.length - complete} did not finish` : ''
          }.`
        );
      }
    });
    this.renderFreshness(); // busy is released only after run() returns.
  }

  // The freshness line (FR1, FR3, FR5): how old the newest complete scan is,
  // from the summary the shelf already read, and the Rescan button.
  renderFreshness(now = Date.now()) {
    const line = document.getElementById('projectLibraryFreshness');
    if (!line) return;
    const roots = rescanRoots(this.state);
    line.hidden = !this.summary || this.state?.initialized !== true || !roots.length;
    if (line.hidden) return;
    const view = libraryFreshness(this.summary, now);
    const text = document.getElementById('projectLibraryFreshnessText');
    if (text) text.textContent = view.text;
    line.classList.toggle('is-stale', view.stale);
    const button = document.getElementById('projectLibraryRescan');
    if (!button) return;
    button.hidden = this.readOnly;
    const progress = this.rescanProgress;
    button.textContent = progress
      ? progress.total > 1
        ? `Scanning ${progress.index} of ${progress.total}…`
        : 'Scanning…'
      : 'Rescan';
    button.disabled = this.busy || !!progress;
  }

  async scanRootFlow(
    rootID,
    trigger,
    scopeID = '',
    {
      confirmed = false,
      includeSubfolders = false,
      reviewTree,
      openPicker = true,
      redrawn = false
    } = {}
  ) {
    // The one-click Rescan keeps its shallow consent. Nested discovery always
    // has its own server-bound review; a narrower choice stays narrow.
    const tree = !scopeID && !confirmed && includeSubfolders;
    const selection = scopeID ? { scope_id: scopeID } : tree ? { include_subfolders: true } : {};
    const recordedScan = () =>
      (this.state?.roots || []).find(item => item.id === rootID)?.last_scan || null;
    const priorScanID = recordedScan()?.id || '';
    const askReview = () =>
      this.post(`/roots/${encodeURIComponent(rootID)}/scans/review`, {
        if_revision: this.state.revision,
        ...selection
      });
    // Work that follows a scan (the Manager's turn, the song-facts pass) can
    // advance the Home revision after the shelf re-read it. Rescan has no page
    // in between to absorb that, so it reads the current revision first and
    // asks once more if the review still finds it stale; a review grants
    // nothing, so asking again is safe.
    const freshRevision = async () => {
      const current = await this.request('/roots');
      if (Number.isSafeInteger(current?.revision)) this.state.revision = current.revision;
    };
    let review;
    if (confirmed) {
      await freshRevision();
      try {
        review = await askReview();
      } catch (error) {
        if (error.reason !== 'stale_review') throw error;
        await freshRevision();
        review = await askReview();
      }
    } else {
      review = await askReview();
    }
    // Rows this scan would list as their songs. Rescan, which skips the
    // confirmation page, stops for them, and nothing is applied before the
    // owner confirms (side-by-side songs).
    const splits = Array.isArray(review.splits) ? review.splits : [];
    const splitLines = splits.length
      ? [...splitReviewLines(splits), 'Nothing changes until you confirm.']
      : [];
    if (confirmed && splits.length) {
      if (
        !(await this.confirm(
          'Some rows become songs of their own',
          splitLines,
          'List them as songs',
          trigger
        ))
      ) {
        await this.refresh(); // The inert review still advances the Home document revision.
        this.status('Nothing changed. Each row stays one row until you confirm its songs.');
        return null;
      }
    }
    if (
      !confirmed &&
      !(tree && reviewTree && !splits.length
        ? await reviewTree(review)
        : await this.confirm(
            tree
              ? 'Find projects in this folder and its subfolders?'
              : scopeID
                ? 'Scan this selected folder once?'
                : 'Scan this discovery folder once?',
            [
              review.root_path,
              ...(scopeID ? [review.relative_folder] : []),
              review.scope,
              ...(tree
                ? [
                    'Your Base manager can recommend songs for the Map. You choose which get workspaces; the scan creates none.'
                  ]
                : []),
              `At most ${review.max_entries} entries. Partial or skipped coverage will remain visible.`,
              ...(review.interrupts_prior_scan
                ? ['This also marks an interrupted prior scan as interrupted.']
                : []),
              ...splitLines
            ],
            tree ? 'Scan folder and subfolders' : 'Scan metadata',
            trigger
          ))
    ) {
      await this.refresh(); // The inert review still advances the Home document revision.
      this.status('Scan canceled. The folder was not read.');
      return null;
    }
    // A folder that changed since its review: nothing was applied; draw the
    // review again, once.
    const redraw = () =>
      this.scanRootFlow(rootID, trigger, scopeID, {
        confirmed,
        includeSubfolders,
        reviewTree,
        openPicker,
        redrawn: true
      });
    const idempotencyKey = operationKey('scan');
    const commit = () =>
      this.post(`/roots/${encodeURIComponent(rootID)}/scans/commit`, {
        review_token: review.token,
        idempotency_key: idempotencyKey,
        confirm: true,
        ...(splits.length ? { apply_splits: true } : {}),
        ...selection
      });
    let receipt;
    try {
      receipt = await commit();
    } catch (error) {
      if (error.reason === 'split_changed' && !redrawn) {
        await this.refresh();
        return redraw();
      }
      // A definite refusal (4xx) is final. No answer at all (a dropped
      // connection) or a server error is uncertain: the scan may have been
      // recorded. The same review and key are a replay on the server, which
      // returns the scan it already recorded and never scans twice.
      if (!(error.status === undefined || error.status >= 500)) throw error;
      try {
        receipt = await commit();
      } catch (again) {
        await this.refresh();
        const seen = recordedScan();
        if (seen && seen.id !== priorScanID) {
          this.status(
            `The reply was lost, but this scan was recorded: ${label(seen.status)} · ${seen.entries_seen} names checked. It was not repeated.`
          );
          return seen;
        }
        throw again;
      }
    }
    await this.refresh();
    if (receipt.partial_reason === 'split_changed' && !redrawn) return redraw();
    this.status(
      `${label(receipt.status)} scan · ${receipt.entries_seen} entries seen · ${receipt.skipped_links + receipt.skipped_other} skipped${receipt.partial_reason ? ` · ${receipt.partial_reason}` : ''}.`
    );
    if (tree && openPicker && (receipt.status === 'complete' || receipt.status === 'partial'))
      this.openSetupSheet(trigger, '', rootID);
    return receipt;
  }

  async revokeRoot(root, trigger) {
    await this.run(trigger, 'Preparing root disconnect impact…', async () => {
      const review = await this.post(`/roots/${encodeURIComponent(root.id)}/revoke/review`, {
        if_revision: this.state.revision
      });
      if (
        !(await this.confirm(
          'Disconnect this discovery folder?',
          [
            root.path,
            `${review.entry_count} catalog records retain their historical notes.`,
            'Further scans stop. Already connected projects and external source files remain unchanged.'
          ],
          'Disconnect folder',
          trigger
        ))
      ) {
        await this.refresh(); // A canceled review is not a revoke, but it changes the revision.
        this.status('Disconnect canceled. Discovery consent is unchanged.');
        return;
      }
      await this.post(`/roots/${encodeURIComponent(root.id)}/revoke/commit`, {
        review_token: review.token,
        idempotency_key: operationKey('revoke'),
        confirm: true
      });
      await this.refresh();
    });
  }

  // Sends the person to the host's reviewed install quest for this song's
  // integration, remembering only where to come back to. The quest ID comes from
  // the server's offer (validated again by the quest link builder), never from
  // the row; the hint is navigation only and grants nothing.
  startIntegrationReview(detail, offer) {
    let target;
    try {
      target = setupQuestURL({ source: 'host', id: offer.quest_id });
    } catch (_) {
      this.status('That integration review is unavailable right now. Nothing was changed.');
      return;
    }
    const remembered = writeLibraryReturn({
      homeID: this.workspaceId,
      entryID: detail.row.id,
      questID: offer.quest_id,
      path: globalThis.location?.pathname || ''
    });
    if (!remembered) {
      this.status(
        'Ori could not remember where to bring you back to. Open the integration from the Plugins page instead; nothing was changed.'
      );
      return;
    }
    globalThis.location.assign(target);
  }

  // Back from the integration review (or the Plugins page): reopen the same song
  // so it shows its fresh eligibility. The hint names the Home and an opaque
  // song ID and is checked against this exact Home; the song, its source and
  // its eligibility are re-read from the server like any other click. Nothing is
  // created, no folder grant is restored, and no application is launched.
  async resumeFromIntegration() {
    const hint = readLibraryReturn();
    if (!hint || hint.home_id !== this.workspaceId) return;
    clearLibraryReturn(); // one return per hint; a reload never repeats it
    try {
      await this.request(`/projects/${encodeURIComponent(hint.entry_id)}`);
    } catch (error) {
      this.status(
        error.status === 404
          ? 'The song you were checking is no longer in this library. Nothing was changed.'
          : 'Ori could not re-check that song just now. Open it from the shelf to check again.'
      );
      return;
    }
    await this.details(hint.entry_id, null, 'overview');
    // Return to saved metadata; checking setup remains an explicit action.
    this.status('Back on your song. Inspect its saved information or check setup options.');
  }

  browserQuery() {
    const query = Object.fromEntries(
      Object.entries(LIBRARY_FILTERS).map(([field, id]) => [
        field,
        document.getElementById(id)?.value || ''
      ])
    );
    if (query.view === 'recently_saved') {
      query.sort = 'last_saved';
      query.direction = 'desc';
    }
    // A remembered sort by a column this Home no longer shows opens on the
    // last save, newest first, instead (B6).
    if (this.surface === 'songs' && !query.sort) {
      query.sort = 'last_saved';
      query.direction = 'desc';
    }
    if (this.surface === 'songs' && Object.keys(this.ranges).length) query.ranges = this.ranges;
    return query;
  }

  browserIntent() {
    return {
      query: this.browserQuery(),
      pages: this.loadedPages,
      // The open headings, for a re-read in this page only: the stored
      // navigation drops them, so a reopened dialog opens the first heading.
      headings: this.grouped?.openIntent() ?? null,
      selected: this.browser.selected,
      tab: this.browser.tab,
      scroll: document.getElementById('projectLibraryListScroll')?.scrollTop || 0
    };
  }

  saveBrowserNavigation() {
    if (this.restoringBrowser) return;
    try {
      saveNavigation(
        globalThis.sessionStorage,
        this.browserUser,
        this.workspaceId,
        this.browserIntent()
      );
    } catch (_) {
      /* Optional storage. */
    }
  }

  async restoreBrowserNavigation() {
    try {
      const response = await this.fetchImpl('/api/user/profile', {
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) return;
      this.browserUser = (await payload(response)).profile?.id || '';
      this.pendingBrowserIntent = readNavigation(
        globalThis.sessionStorage,
        this.browserUser,
        this.workspaceId
      );
    } catch (_) {
      /* Browsing works without storage or a profile projection. */
    }
  }

  async refreshBrowserMetadata({ say = true } = {}) {
    if (!document.getElementById('projectLibraryBrowser')) return;
    this.pendingBrowserIntent = this.browserIntent();
    if ((await this.restoreBrowserResults({ metadataOnly: true })) && say) {
      this.status(
        'Saved results refreshed; rows that no longer match your filters are no longer shown. No folder scan ran.'
      );
    }
  }

  async restoreBrowserResults({ metadataOnly = false } = {}) {
    const turn = this.restoreRead.begin();
    let intent = this.pendingBrowserIntent || this.browserIntent();
    this.pendingBrowserIntent = null;
    // The map names only an entry in this Home. Do not restore a previous
    // project's Files tab (or require this entry to be on the first page).
    const notes = /^#project-session=([a-zA-Z0-9_-]{1,160})$/.exec(globalThis.location?.hash || '');
    const link = metadataOnly ? null : this.linkArrival;
    // An arrival for one song keeps the Home's grouping, so the song's heading
    // opens with its row shown (home-songs-group); it sets no other filter.
    const kept = intent.query?.group ? { group: intent.query.group } : {};
    const view = metadataOnly ? '' : this.viewArrival;
    if (view) this.viewArrival = '';
    const fromSubset = ['shortlist', 'suggested', 'untagged'].includes(intent.query?.view);
    if (view === 'shortlist' || view === 'suggested' || (view === 'all' && fromSubset)) {
      // Drop searches that could hide the requested subset, or keep it
      // filtered on the way back. Other saved browsing filters stay intact.
      this.clearBrowserSelection('Selection cleared because the result scope changed.');
      if (this.browser.selected) this.browser.clear();
      this.handoffEntry = '';
      const none = Object.fromEntries(Object.keys(LIBRARY_FILTERS).map(field => [field, '']));
      const order = {
        sort: intent.query?.sort || '',
        direction: intent.query?.direction || 'desc'
      };
      intent = { query: { ...none, ...kept, ...order, view }, pages: 1 };
    }
    if (link) {
      // A link into the Songs dialog named one song: show its pane on the tab
      // it named, wherever the song falls in the results (B14).
      this.linkArrival = null;
      this.focusPane = true;
      this.mapNotesArrival = this.handoffEntry = link.song;
      this.paneHidden = false;
      intent = { query: kept, pages: 1, selected: link.song, tab: link.tab };
    } else if (notes && this.musicHandoff && !this.mapNotesArrival && !metadataOnly) {
      this.mapNotesArrival = this.handoffEntry = notes[1];
      this.paneHidden = false;
      intent = { query: kept, pages: 1, selected: notes[1], tab: 'sessions' };
    }
    this.restoringBrowser = true;
    this.collectionScope = null; // Return/reload resolves fresh membership; no stored revision is authority.
    try {
      for (const [field, value] of Object.entries(intent.query || {})) {
        const input = LIBRARY_FILTERS[field] && document.getElementById(LIBRARY_FILTERS[field]);
        if (input) input.value = value;
      }
      if (this.surface === 'songs') {
        // Ranges for the columns shown now; a sort by a column the Home no
        // longer declares falls back to the last save, newest first (B6).
        if (intent.query) {
          const shown = this.columns.filter(isNumberColumn).map(column => column.id);
          this.ranges = Object.fromEntries(
            Object.entries(rangesIntent(intent.query.ranges)).filter(([id]) => shown.includes(id))
          );
          this.renderRanges();
        }
        const sort = document.getElementById('projectLibrarySort');
        const direction = document.getElementById('projectLibraryDirection');
        if (sort && direction && !sort.value) {
          sort.value = 'last_saved';
          direction.value = 'desc';
        }
      }
      // A grouped list opens the heading of the song to show (a link's, or
      // the one selected), with its row shown (home-songs-group).
      if (
        !(await this.search(false, {
          restoring: true,
          song: intent.selected || '',
          headings: Array.isArray(intent.headings) ? intent.headings : null
        }))
      )
        return false;
      if (!turn.current()) return;
      for (let page = 1; page < Math.min(20, intent.pages || 1) && this.cursor; page++) {
        if (!(await this.search(true, { restoring: true }))) return false;
        if (!turn.current()) return;
      }
      if (
        intent.selected &&
        (intent.selected === this.handoffEntry || this.rows.some(row => row.id === intent.selected))
      ) {
        if (metadataOnly) {
          const detailTurn = this.browser.detailRead.begin();
          try {
            const detail = await this.request(`/projects/${encodeURIComponent(intent.selected)}`, {
              signal: detailTurn.signal
            });
            if (
              !turn.current() ||
              !detailTurn.current() ||
              this.browser.selected !== intent.selected
            )
              return;
            if (detail?.row?.id !== intent.selected) throw new Error('Project changed');
            this.browser.detail = detail;
            if (this.browser.tab === 'overview') await this.renderBrowser();
          } catch (_) {
            if (turn.current() && detailTurn.current()) this.browser.clear();
          }
        } else await this.browser.select(intent.selected, intent.tab);
      } else if (intent.selected) {
        this.browser.clear();
        this.status('The selected project is no longer in these results. Select another project.');
      }
      if (!turn.current()) return;
      const list = document.getElementById('projectLibraryListScroll');
      if (list) list.scrollTop = intent.scroll || 0;
      return true;
    } finally {
      if (turn.current()) {
        this.restoringBrowser = false;
        this.saveBrowserNavigation();
      }
    }
  }

  initBrowser() {
    for (const button of document.querySelectorAll('[data-library-view]')) {
      button.addEventListener('click', () => {
        document.getElementById('projectLibraryView').value = button.dataset.libraryView;
        void this.search(false);
      });
    }
    document.getElementById('projectLibraryLeaveCollection')?.addEventListener('click', () => {
      document.getElementById('projectLibraryCollection').value = '';
      this.collectionScope = null;
      void this.search(false);
    });
    document.getElementById('projectLibraryRefreshCollection')?.addEventListener('click', () => {
      this.collectionScope = null;
      void this.search(false);
      void this.renderCollections();
    });
    for (const id of Object.values(LIBRARY_FILTERS)) {
      document.getElementById(id)?.addEventListener('input', () => {
        if (!this.selectedProjects.size) return;
        this.clearBrowserSelection('Selection cleared. Apply the filters to refresh the results.');
        this.renderRows();
        this.renderQueueControls();
      });
    }
    const tabs = [...document.querySelectorAll('[data-library-tab]')];
    for (const [index, tab] of tabs.entries()) {
      tab.addEventListener('click', () => this.browser.changeTab(tab.dataset.libraryTab));
      tab.addEventListener('keydown', event => {
        const next = {
          ArrowRight: (index + 1) % tabs.length,
          ArrowLeft: (index + tabs.length - 1) % tabs.length,
          Home: 0,
          End: tabs.length - 1
        }[event.key];
        if (next == null) return;
        event.preventDefault();
        tabs[next].focus();
        this.browser.changeTab(tabs[next].dataset.libraryTab);
      });
    }
    document
      .getElementById('projectLibraryBack')
      ?.addEventListener('click', () => this.backToLibrary());
    document.getElementById('projectLibraryClear')?.addEventListener('click', () => {
      for (const [field, id] of Object.entries(LIBRARY_FILTERS)) {
        if (field === 'sort' || field === 'direction' || field === 'group') continue;
        const input = document.getElementById(id);
        if (input) input.value = '';
      }
      this.ranges = {};
      this.renderRanges();
      void this.search(false);
    });
    document
      .getElementById('projectLibraryListScroll')
      ?.addEventListener('scroll', () => this.saveBrowserNavigation(), { passive: true });
    globalThis.addEventListener?.('pagehide', event => {
      this.saveBrowserNavigation();
      this.listRead.cancel();
      this.restoreRead.cancel();
      this.resumeRead.cancel();
      this.browser.detailRead.cancel();
      this.browser.tabRead.cancel();
      if (!event.persisted) this.browser.destroy();
    });
    globalThis.addEventListener?.('pageshow', event => {
      // A BFCache image is not fresh authority. A closed Songs dialog reads
      // the Home again when it next opens.
      if (event.persisted && (this.surface !== 'songs' || this.dialog?.open)) void this.refresh();
    });
  }

  renderAppliedFilters(query) {
    const view = query.view || 'all';
    for (const button of document.querySelectorAll('[data-library-view]'))
      button.setAttribute('aria-pressed', String(button.dataset.libraryView === view));
    const note = document.getElementById('projectLibraryViewNote');
    if (note)
      note.textContent =
        {
          suggested:
            'Suggestions come from song and folder names. Dismiss keeps the song untagged.',
          untagged:
            'Songs without saved tags, including those with pending or dismissed suggestions.',
          shortlist:
            'What you starred, while its folder is linked or its workspace is connected. A star opens nothing and starts nothing.',
          recently_saved:
            'Observed project-file save time, newest first; unknown dates last. This is not evidence of recent work.',
          needs_attention:
            'Saved link or availability exceptions: links needing review, unavailable or ambiguous sources, and ended discovery consent. No production stage is inferred.',
          archived:
            'Saved administrative status only. Archiving does not move or delete project files.'
        }[view] || '';
    for (const field of ['sort', 'direction']) {
      const input = document.getElementById(LIBRARY_FILTERS[field]);
      if (input) {
        input.disabled = view === 'recently_saved';
        if (input.disabled) input.value = query[field];
      }
    }
    const scope = document.getElementById('projectLibraryCollectionScope');
    if (scope) scope.hidden = !query.collectionID;
    const collectionLabel = document.getElementById('projectLibraryCollectionLabel');
    if (collectionLabel)
      collectionLabel.textContent = query.collectionID
        ? `Collection: ${this.collectionScope?.id === query.collectionID ? this.collectionScope.name : query.collectionID}`
        : '';
    const labels = [];
    for (const [field, id] of Object.entries(LIBRARY_FILTERS)) {
      if (
        !query[field] ||
        field === 'sort' ||
        field === 'direction' ||
        field === 'group' ||
        (field === 'view' &&
          (query.view === 'all' ||
            (this.tagReview && ['suggested', 'untagged'].includes(query.view))))
      )
        continue;
      const input = document.getElementById(id);
      labels.push(
        field === 'text'
          ? `Search: ${query.text}`
          : field === 'view'
            ? LIBRARY_VIEWS[query.view]
            : field === 'collectionID'
              ? 'Within selected collection'
              : input?.selectedOptions?.[0]?.textContent || label(query[field])
      );
    }
    if (this.surface === 'songs') {
      for (const column of this.columns.filter(isNumberColumn)) {
        const text = rangeLabel(column, query.ranges?.[column.id]);
        if (text) labels.push(text);
      }
      this.renderSortHeaders(query);
    }
    const summary = document.getElementById('projectLibraryApplied');
    if (summary) summary.textContent = labels.join(' · ');
    const clear = document.getElementById('projectLibraryClear');
    if (clear) clear.hidden = labels.length === 0;
  }

  focusLibraryTarget(target) {
    if (!target) {
      target = document.getElementById('projectLibraryTitle');
      target?.setAttribute('tabindex', '-1');
    }
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }

  backToLibrary() {
    const entry = this.browser.selected;
    const fromHandoff = !!entry && this.handoffEntry === entry;
    this.paneHidden = true;
    this.browser.tabRead.cancel();
    document.getElementById('projectLibraryBrowser')?.classList.remove('is-inspecting');
    const row = [...document.querySelectorAll('[data-library-entry]')].find(
      button => button.dataset.libraryEntry === entry
    );
    if (fromHandoff) {
      this.handoffEntry = '';
      this.restoreRead.cancel();
      this.restoringBrowser = false;
      const visibleRow =
        this.browser.status !== 'error' &&
        this.rows.some(item => item.id === entry) &&
        !row?.closest('[hidden]')
          ? row
          : null;
      this.browser.clear(); // Back also cancels a pending detail and its tab reads.
      if (visibleRow) {
        visibleRow.classList.add('is-handoff-return');
        visibleRow.addEventListener(
          'blur',
          () => visibleRow.classList.remove('is-handoff-return'),
          { once: true }
        );
        this.focusLibraryTarget(visibleRow);
      } else {
        const trigger = [...document.querySelectorAll('[data-library-session-entry]')].find(
          button => button.dataset.librarySessionEntry === entry && !button.closest('[hidden]')
        );
        this.focusLibraryTarget(trigger);
      }
    } else {
      const target = row || document.getElementById('projectLibraryTitle');
      if (!row) target?.setAttribute('tabindex', '-1');
      target?.focus();
    }
    this.saveBrowserNavigation();
  }

  async details(entryID, trigger, tab = this.browser.tab) {
    // Team and settings has no list: the song's pane is in the Songs dialog.
    if (!this.hasSongs) return this.goToSongs({ song: entryID, tab });
    this.restoreRead.cancel();
    this.restoringBrowser = false;
    this.paneHidden = false;
    this.handoffEntry = trigger?.dataset?.librarySessionEntry === entryID ? entryID : '';
    const pending = this.browser.select(entryID, tab);
    if (this.handoffEntry || globalThis.matchMedia?.('(max-width: 900px)').matches) {
      const heading = document.getElementById('projectLibraryPaneTitle');
      heading?.focus({ preventScroll: true });
      // Keep both Back and the focused heading below the fixed, wrapping navbar.
      // Scroll viewport padding follows the navbar's live height in zoomed layouts.
      const header = heading?.closest?.('.project-library-pane-head') || heading;
      header?.scrollIntoView?.({ block: 'start', behavior: 'instant' });
    }
    await pending;
  }

  async renderBrowser() {
    if (typeof document === 'undefined') return;
    const content = document.getElementById('projectLibraryTabPanel');
    if (!content) return;
    const state = this.browser;
    const turn = state.tabRead.begin();
    const title = document.getElementById('projectLibraryPaneTitle');
    title.textContent =
      state.detail?.row?.name || (state.selected ? 'Loading project…' : 'Select a project');
    document
      .getElementById('projectLibraryBrowser')
      ?.classList.toggle('is-inspecting', !!state.selected && !this.paneHidden);
    document.getElementById('projectLibraryBack').hidden = !state.selected;
    document.getElementById('projectLibraryTabs').hidden = state.status !== 'ready';
    for (const button of document.querySelectorAll('[data-library-entry]')) {
      const selected = button.dataset.libraryEntry === state.selected;
      button.setAttribute('aria-pressed', String(selected));
      button.closest('tr')?.classList.toggle('is-selected', selected);
    }
    for (const tab of document.querySelectorAll('[data-library-tab]')) {
      const selected = tab.dataset.libraryTab === state.tab;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      if (selected) content.setAttribute('aria-labelledby', tab.id);
    }
    content.replaceChildren();
    content.setAttribute('aria-busy', String(state.status === 'loading'));
    if (state.status !== 'ready') {
      const message = node(
        'p',
        '',
        state.status === 'loading'
          ? 'Loading saved project information…'
          : state.status === 'error'
            ? state.error
            : 'Inspect saved information without opening a workspace or a project application.'
      );
      message.setAttribute('role', 'status');
      content.append(message);
      if (state.status === 'error') {
        title.textContent = 'Project unavailable';
        content.append(
          this.browserButton('Retry project', () => this.browser.select(state.selected))
        );
      }
      this.saveBrowserNavigation();
      return;
    }
    this.saveBrowserNavigation();
    try {
      if (state.tab === 'overview') await this.renderBrowserOverview(state.detail, content, turn);
      else if (state.tab === 'sessions')
        await this.renderBrowserSessions(state.detail, content, turn);
      else {
        const base = `/projects/${encodeURIComponent(state.detail.row.id)}`;
        mountLibraryFiles(content, {
          signal: turn.signal,
          request: async (path, signal) => {
            try {
              return await this.request(`${base}/files?${new URLSearchParams({ path })}`, {
                signal
              });
            } catch (error) {
              error.code = error.payload?.code || error.code;
              throw error;
            }
          },
          preview: async (entry, signal) => {
            const response = await this.fetchImpl(
              this.url(
                `${base}/preview?${new URLSearchParams({ path: entry.path, version: entry.version })}`
              ),
              { signal }
            );
            return boundedPreview(response, signal);
          }
        });
      }
    } catch (error) {
      if (!turn.current()) return;
      content.replaceChildren(
        node('p', '', error.message || 'This information could not be read.')
      );
      content.append(this.browserButton('Retry', () => this.browser.changeTab(state.tab)));
    } finally {
      if (turn.current()) content.setAttribute('aria-busy', 'false');
    }
  }

  browserButton(text, action) {
    const button = node('button', 'modern-btn modern-btn-secondary', text);
    button.type = 'button';
    button.addEventListener('click', () => void action(button));
    return button;
  }

  // A song's tags as #chips, named for a screen reader by the declared name.
  // `remove` adds each chip's × to take that tag away (the song's pane).
  tagChips(field, tags, remove = null) {
    const list = node('span', 'project-library-tags');
    list.append(node('span', 'visually-hidden', `${field.label}: `));
    tags.forEach((tag, index) => {
      const chip = node('span', 'project-library-tag');
      chip.dataset.libraryTag = tag;
      const hash = node('span', 'project-library-tag-hash', '#');
      hash.setAttribute('aria-hidden', 'true');
      chip.append(hash, tag);
      if (remove) {
        const button = node('button', 'project-library-tag-remove', '×');
        button.type = 'button';
        button.setAttribute('aria-label', `Remove ${tag} from ${field.label.toLowerCase()}`);
        button.addEventListener('click', () => void remove(tag, button));
        chip.append(button);
      }
      if (index > 0) list.append(' ');
      list.append(chip);
    });
    return list;
  }

  // The selected song's tags (home-songs-style), under the Home's declared
  // name for them: its #chips, each with × to remove it, or "No <tags>"; the
  // Home's tags in use the song does not hold as one-press buttons (most used
  // first, from every song, not the rows loaded); and a field to add new ones
  // (a comma separates several). A read-only Home shows the chips only. Null
  // when the words declare no tags, which is also what a turned-off package's
  // words say.
  tagsPanel(detail) {
    const field = tagsField(this.projectWords());
    if (!field || !detail?.row) return null;
    const name = field.label.toLowerCase();
    const current = storedTagValues(detail.fields, field);
    const editable = !this.readOnly;
    const section = node('section', 'project-library-tags-panel');
    section.dataset.libraryTagsPanel = field.id;
    const heading = node('h4', '', field.label);
    heading.id = `projectLibraryTagsHeading-${field.id}`;
    section.setAttribute('aria-labelledby', heading.id);
    const held = node('p', 'project-library-tags-current');
    held.tabIndex = -1;
    if (current.length)
      held.append(
        this.tagChips(
          field,
          current,
          editable ? (tag, button) => this.editSongTags(detail, { remove: [tag] }, button) : null
        )
      );
    else held.textContent = noTagsText(field);
    section.append(heading, held);
    if (!editable) return section;
    if (current.length >= TAGS_PER_SONG) {
      const noun = lowerNoun(this.projectWords());
      section.append(
        node('p', 'project-library-note', `A ${noun} holds at most ${TAGS_PER_SONG} ${name}.`)
      );
      return section;
    }
    const uses = Array.isArray(this.tagUses) ? this.tagUses : [];
    // With kinds (tags-by-kind R14), one row per kind of the words the song
    // does not hold takes the place of the most used tags. Edit list beside
    // them changes the list in place (3.0) and, while on, stands in for them.
    const list = this.tagListView;
    this.tagsPanelDetail = detail;
    if (list) {
      const toggle = editListButton(Boolean(this.tagListEditing), () => {
        this.tagListEditing = !this.tagListEditing;
        this.tagListMessage = '';
        this.tagListRefresh = false;
        this.tagListAsk = null;
        this.redrawTagsPanel('[data-library-tag-list-switch]');
      });
      toggle.dataset.libraryTagListSwitch = '';
      section.append(toggle);
      if (this.tagListEditing) {
        const box = node('div');
        renderTagListEditor(
          box,
          {
            list,
            busy: this.tagListBusy || this.busy,
            openKinds: this.tagListOpenKinds,
            focus: this.tagListFocus,
            message: this.tagListMessage,
            undo: Boolean(this.tagListUndo),
            refresh: this.tagListRefresh,
            ask: this.tagListAsk || null,
            noun: listNouns(this.projectWords(), field)
          },
          this.tagListEditorActions(field)
        );
        section.append(box);
        return section;
      }
      section.append(this.tagKindRows(detail, field, list, current));
    }
    const offers = list ? [] : tagOffers(uses, current);
    if (offers.length) {
      const group = node('div', 'project-library-tag-offers');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `Add to ${name}`);
      for (const use of offers) {
        const button = node(
          'button',
          'modern-btn modern-btn-secondary project-library-tag-offer',
          `#${use.value}`
        );
        button.type = 'button';
        button.dataset.libraryTagOffer = use.value;
        button.setAttribute('aria-label', `Add ${use.value} to ${name}`);
        button.addEventListener(
          'click',
          () => void this.editSongTags(detail, { add: [use.value] }, button)
        );
        group.append(button);
      }
      section.append(group);
    }
    const form = node('form', 'project-library-tag-new');
    const input = node('input', 'form-control');
    input.id = `projectLibraryTagInput-${field.id}`;
    input.type = 'text';
    input.maxLength = 300;
    input.autocomplete = 'off';
    input.spellcheck = false;
    const inputLabel = node('label', '', `Add to ${name}`);
    inputLabel.htmlFor = input.id;
    // Every tag in use, for typing one of the many not offered as a button.
    if (uses.length) {
      const list = node('datalist');
      list.id = `${input.id}-uses`;
      for (const use of uses) {
        const option = node('option');
        option.value = use.value;
        list.append(option);
      }
      input.setAttribute('list', list.id);
      form.append(list);
    }
    const save = node('button', 'modern-btn modern-btn-primary', 'Add');
    save.type = 'submit';
    input.addEventListener('input', () => input.setCustomValidity(''));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const typed = typedTags(input.value);
      if (typed.error) {
        input.setCustomValidity(this.tagInputError(field, typed.error));
        input.reportValidity?.();
        return;
      }
      void this.editSongTags(detail, { add: typed.tags }, save);
    });
    form.append(inputLabel, input, save);
    section.append(form);
    return section;
  }

  // The Tags panel's rows by kind: each kind's words the song does not hold as
  // one-press buttons, the first few until "N more" is pressed, and the kind's
  // "+" (not Other's: the typed field below does that job). A word typed at a
  // "+" is added to the song at once and, when the list does not hold it yet,
  // recorded under that kind by the same write (R16); one the list holds
  // elsewhere is added where it lives, and the line says where (R17).
  tagKindRows(detail, field, list, current) {
    const box = node('div', 'project-library-tag-kinds');
    for (const kind of list.kinds) {
      const group = node('div', 'project-library-tag-kind');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `Add to ${field.label.toLowerCase()}: ${kind.label}`);
      const draw = open => {
        const row = kindRow(kind, { held: current, open });
        if (kind.other && !row.words.length) {
          group.hidden = true;
          return;
        }
        group.replaceChildren(node('span', 'project-library-tag-kind-label', kind.label));
        for (const value of row.words) {
          const button = node(
            'button',
            'modern-btn modern-btn-secondary project-library-tag-offer',
            `#${value}`
          );
          button.type = 'button';
          button.dataset.libraryTagOffer = value;
          button.setAttribute('aria-label', `Add ${value} (${kind.label})`);
          button.addEventListener(
            'click',
            () => void this.editSongTags(detail, { add: [value] }, button)
          );
          group.append(button);
        }
        if (row.more > 0) {
          const more = node(
            'button',
            'modern-btn modern-btn-secondary project-library-tag-kind-more',
            `${row.more} more`
          );
          more.type = 'button';
          more.setAttribute('aria-label', `${row.more} more under ${kind.label}`);
          more.addEventListener('click', () => {
            draw(true);
            group.querySelectorAll('[data-library-tag-offer]')[row.words.length]?.focus?.();
          });
          group.append(more);
        }
        if (!kind.other) group.append(this.tagKindPlus(detail, field, list, kind));
      };
      draw(false);
      box.append(group);
    }
    return box;
  }

  // The Tags panel's Edit list actions (tags-by-kind 3.0).
  tagListEditorActions(field) {
    return {
      add: (kindId, raw) => {
        const typed = typedListWord(raw);
        if (typed.error)
          return typed.error === 'one'
            ? 'Add one word at a time.'
            : this.tagInputError(field, typed.error);
        this.tagListFocus = `add:${kindId}`;
        void this.tagListChange({ action: 'add', value: typed.value, kind: kindId });
        return '';
      },
      remove: value => {
        this.tagListFocus = 'done';
        void this.tagListChange({ action: 'remove', value });
      },
      move: (value, _from, to) => {
        this.tagListFocus = 'done';
        void this.tagListChange({ action: 'move', value, kind: to });
      },
      more: kindId => {
        (this.tagListOpenKinds ||= new Set()).add(kindId);
        this.redrawTagsPanel();
      },
      done: () => {
        this.tagListEditing = false;
        this.tagListMessage = '';
        this.tagListRefresh = false;
        this.tagListAsk = null;
        this.redrawTagsPanel('[data-library-tag-list-switch]');
      },
      undo: () => {
        const undo = this.tagListUndo;
        this.clearTagListUndo();
        if (undo) void this.tagListChange(undo);
      },
      // The question's yes carries the number it showed (remove-used-tag).
      takeOff: () => {
        const ask = this.tagListAsk;
        if (ask)
          void this.tagListChange({ action: 'remove', value: ask.value, if_count: ask.count });
      },
      keep: () => {
        const ask = this.tagListAsk;
        if (!ask) return;
        this.tagListAsk = null;
        this.tagListMessage = keptText(ask.value);
        this.tagListFocus = `remove:${tagKey(ask.value)}`;
        this.redrawTagsPanel();
        this.tagListFocus = '';
      },
      refresh: async () => {
        await this.refreshBrowserMetadata();
        this.tagListMessage = 'Your list is as it is now.';
        this.tagListRefresh = false;
        // Refresh leaves the line, so focus goes on to Done.
        this.tagListFocus = 'done';
        this.redrawTagsPanel();
        this.tagListFocus = '';
      }
    };
  }

  // One Edit list change from the Tags panel, saved at once. × on a word songs
  // hold asks first; its yes takes the word off those songs too, and then the
  // songs, the open song's panel and the no-tags line are read again
  // (remove-used-tag). The panel and the bar's Add choice draw the new list.
  // Any change closes an open question.
  async tagListChange(edit) {
    if (this.tagListBusy || this.readOnly || !this.tagListView) return;
    // A new change ends the last removal's Undo, and the question.
    this.clearTagListUndo();
    this.tagListAsk = null;
    this.tagListBusy = true;
    this.redrawTagsPanel();
    const before = this.tagListView;
    const result = await editTagList(this, before, edit);
    const shown = listChangeView(
      result,
      edit,
      before,
      listNouns(this.projectWords(), tagsField(this.projectWords()))
    );
    this.tagListRefresh = Boolean(shown.refresh);
    this.tagListMessage = shown.message;
    this.tagListFocus = shown.focus || '';
    this.tagListAsk = shown.ask || null;
    if (shown.list) this.tagListView = tagList({ tag_list: shown.list });
    const undo = shown.undo;
    if (undo) {
      this.tagListUndo = undo;
      this.tagListUndoTimer = globalThis.setTimeout?.(() => {
        if (this.tagListUndo !== undo) return;
        this.tagListUndo = null;
        this.redrawTagsPanel();
      }, LIST_UNDO_MS);
    }
    // Songs' tags changed: the rows, the open song, the tags in use and the
    // no-tags line are read again, with no status line of their own (the
    // panel's line says what happened).
    if (shown.songs) await this.refreshBrowserMetadata({ say: false });
    this.tagListBusy = false;
    this.redrawTagsPanel();
    this.tagListFocus = '';
    this.renderBulkControls?.();
  }

  clearTagListUndo() {
    globalThis.clearTimeout?.(this.tagListUndoTimer);
    this.tagListUndo = null;
  }

  // Draws the selected song's Tags panel again in place, and puts focus on
  // the control `focus` names, when given.
  redrawTagsPanel(focus = '') {
    const current = document.querySelector?.('[data-library-tags-panel]');
    if (!current || !this.tagsPanelDetail) return;
    const next = this.tagsPanel(this.tagsPanelDetail);
    if (!next) return;
    current.replaceWith(next);
    // The editor's own target first (after an Edit list change), now that
    // the panel is in the document.
    const target = this.tagListEditing ? listFocusTarget(next, this.tagListFocus) : null;
    if (target) target.focus?.();
    else if (focus) next.querySelector?.(focus)?.focus?.();
  }

  // A kind's "+": a button that opens a small field in its place.
  tagKindPlus(detail, field, list, kind) {
    const plus = node(
      'button',
      'modern-btn modern-btn-secondary project-library-tag-kind-plus',
      '+'
    );
    plus.type = 'button';
    plus.setAttribute('aria-label', `A new word under ${kind.label}`);
    plus.addEventListener('click', () => {
      const form = node('form', 'project-library-tag-new project-library-tag-kind-new');
      const input = node('input', 'form-control');
      input.id = `projectLibraryTagKindInput-${field.id}-${kind.id}`;
      input.type = 'text';
      input.maxLength = 300;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.placeholder = 'A new one';
      const label = node('label', 'visually-hidden', `A new word under ${kind.label}`);
      label.htmlFor = input.id;
      const save = node('button', 'modern-btn modern-btn-primary', 'Add');
      save.type = 'submit';
      const close = () => {
        form.replaceWith(plus);
        plus.focus?.();
      };
      input.addEventListener('input', () => input.setCustomValidity(''));
      input.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
        }
      });
      form.addEventListener('submit', event => {
        event.preventDefault();
        const typed = typedTags(input.value);
        if (typed.error) {
          input.setCustomValidity(this.tagInputError(field, typed.error));
          input.reportValidity?.();
          return;
        }
        const listAdd = [];
        const notes = [];
        for (const tag of typed.tags) {
          const where = listKindOf(list, tag);
          if (!where) listAdd.push({ value: tag, kind: kind.id });
          else if (where.id !== kind.id) notes.push(underKindText(tag, where));
        }
        void this.editSongTags(detail, { add: typed.tags, listAdd, notes }, save);
      });
      form.append(label, input, save);
      plus.replaceWith(form);
      input.focus?.();
    });
    return plus;
  }

  // One press adds or removes the selected song's tags: the bulk edit's own
  // write with one song, no review step, checked against the revision the
  // pane read. A song changed elsewhere, or already full, is read again and
  // says so. The list and the pane are read again, so the row, the offers and
  // any heading follow. listAdd are words typed at a kind's "+" that the
  // write records under it; notes are said after the line (R17).
  async editSongTags(detail, { add = [], remove = [], listAdd = [], notes = [] }, trigger) {
    const field = tagsField(this.projectWords());
    const row = detail?.row;
    if (!field || !row || !Number.isInteger(row.fields_revision) || this.readOnly || this.busy)
      return;
    let outcome = null;
    await this.run(trigger, 'Saving…', async () => {
      outcome = await this.post('/projects/fields/bulk', {
        entries: [{ entry_id: row.id, if_fields_revision: row.fields_revision }],
        patch: add.length ? addTagsPatch(field, add) : removeTagsPatch(field, remove),
        ...(add.length && listAdd.length ? { list_add: listAdd } : {}),
        idempotency_key: operationKey('tags')
      });
      this.applyBulkOutcome(outcome);
      await this.refreshBrowserMetadata();
    });
    if (!outcome) return;
    const updated = Array.isArray(outcome.updated) ? outcome.updated[0] : null;
    // The line names added tags as the Home now spells them.
    const spelled = updated
      ? add.map(
          tag =>
            storedTagValues(updated.fields, field).find(
              held => held.toLowerCase() === tag.toLowerCase()
            ) || tag
        )
      : add;
    this.status(
      updated
        ? [tagSavedText(spelled, remove), ...notes].join(' ')
        : tagSkippedText(field, outcome.skipped?.[0]?.reason, lowerNoun(this.projectWords()))
    );
    document.querySelector?.('[data-library-tags-panel] .project-library-tags-current')?.focus?.();
  }

  async renderBrowserOverview(detail, content, turn) {
    const row = detail.row;
    const fields = detail.fields || {};
    const summary = node('dl', 'project-library-overview-facts');
    for (const [name, value] of [
      ['Stage', row.stage],
      ['Status', row.status],
      ['Connection', row.connection],
      ['Last observed source', row.last_observed_availability],
      ['Purpose', fields.purpose],
      ['Next action', fields.next_action],
      ['Last saved', lastSavedLabel(row.last_saved_at)],
      ['Observed project details', songFactsLabel(row.facts, this.projectWords())],
      ['Last scanned', savedMetadataTime(row.last_scanned_at)],
      ['Saved-note activity', savedMetadataTime(row.sourced_activity_at)]
    ]) {
      const shown = value && value !== 'unknown' ? label(value) : '';
      const description = node('dd', '', shown || '—');
      if (!shown) description.setAttribute('aria-label', `${name} not known or not set`);
      summary.append(node('dt', '', name), description);
    }
    // Plugin-declared fields under their declared labels (PRD #792 FR29), as
    // the owner typed them; a stored id the package no longer declares is not
    // sent by the server.
    for (const [name, lines] of extraFieldRows(fields.extra, this.projectWords())) {
      const description = node('dd', '', lines.join('; ') || '—');
      if (!lines.length) description.setAttribute('aria-label', `${name} not set`);
      summary.append(node('dt', '', name), description);
    }
    content.append(summary);
    const tagsPanel = this.tagsPanel(detail);
    if (tagsPanel) content.append(tagsPanel);
    // What was learned from the project file (names, markers and regions, or
    // why it was not read): the server sends it only to this view and only
    // under a consent that covers it; it is drawn as text only.
    const learned = renderLearned(document, learnedView(detail.learned));
    if (learned) content.append(learned);
    content.append(node('h4', '', 'Saved source observations'));
    const sources = node('ul');
    for (const source of detail.sources || []) {
      sources.append(
        node(
          'li',
          '',
          `${source.relative_folder || 'Selected discovery folder'} · ${label(source.format)} · ${label(source.last_observed_availability)}${source.total_alternates ? ` · ${source.total_alternates} observed project-file choices` : ''}`
        )
      );
    }
    if (!sources.children.length)
      sources.append(
        node('li', '', 'Exact linked-project metadata; no discovery source was recorded.')
      );
    content.append(sources);
    if ((detail.total_sources || 0) > (detail.sources || []).length)
      content.append(
        node(
          'p',
          '',
          `Showing ${(detail.sources || []).length} of ${detail.total_sources} saved sources.`
        )
      );
    const moved = movedNoteNode(row.moved, this.state?.roots);
    if (moved) content.append(moved);
    content.append(
      node(
        'p',
        'project-library-note',
        'Saved observations are not a current filesystem check. Inspecting this information grants no access and changes nothing.'
      )
    );
    const actions = node('div', 'project-library-pane-actions');
    content.append(actions);
    if (row.connection === 'connected' && detail.workspace_id) {
      const route = await this.workspacePage(detail.workspace_id);
      if (!turn.current()) return;
      // The pane's main button is the row's (open-in-live R6): the app the
      // server names for the song's own project file. A song with no app has
      // the workspace link as its main button.
      // The detail's row names its workspace on the detail itself.
      const song = { ...row, workspace_id: row.workspace_id || detail.workspace_id };
      const main = songRowAction(song, this.rowActionOptions());
      if (main?.kind === 'open') {
        const openApp = this.browserButton(main.label, button => this.runRowAction(song, button));
        openApp.classList.replace('modern-btn-secondary', 'modern-btn-primary');
        openApp.dataset.libraryPaneOpenApp = row.id;
        actions.append(openApp);
      }
      if (route.route) {
        const kind = main?.kind === 'workspace' ? 'modern-btn-primary' : 'modern-btn-secondary';
        const open = node('a', `modern-btn ${kind}`, 'Open connected workspace');
        open.href = route.route;
        open.addEventListener('click', () => this.saveBrowserNavigation());
        actions.append(open);
      }
      if (!this.readOnly)
        actions.append(
          this.browserButton('Show project folder', button =>
            this.showConnectedFolder(row.id, detail.workspace_id, button)
          )
        );
    }
    if (!this.readOnly) {
      if (this.musicHandoff && row.connection === 'catalog_only')
        actions.append(
          this.browserButton('Review workspace', trigger => this.reviewMusicProject(row, trigger))
        );
      actions.append(
        this.browserButton('Check setup options', button => this.setupOptions(row.id, button)),
        this.browserButton('Edit project notes', button => this.editFields(detail, button))
      );
    }
    if (row.connection === 'catalog_only' && row.last_observed_availability === 'revoked_source') {
      actions.append(
        this.browserButton('Review forgetting this Base record', button =>
          this.forgetRecord(detail, button)
        )
      );
    }
  }

  async renderBrowserSessions(detail, content, turn) {
    content.setAttribute('aria-busy', 'true');
    content.append(node('p', '', 'Loading saved studio sessions…'));
    const path = `/projects/${encodeURIComponent(detail.row.id)}/sessions`;
    const sessions = await this.request(path, { signal: turn.signal });
    if (!turn.current()) return;
    content.replaceChildren();
    const section = node('section', 'project-library-session-history');
    section.append(node('h4', '', 'Studio sessions'));
    const connection = {
      catalog_only: 'Catalog only',
      connected: 'Connected workspace',
      needs_review: 'Project link needs review'
    }[detail.row.connection];
    if (connection) section.append(node('p', 'project-library-note', connection));
    let readOnly = sessions.provider_read_only ?? detail.provider_read_only ?? this.readOnly;
    const providerNote = node(
      'p',
      'project-library-note',
      'Read-only: the Base provider is unavailable.'
    );
    providerNote.hidden = !readOnly;
    section.append(providerNote);
    const writeActions = [];
    const addWriteAction = (parent, text, action) => {
      if (readOnly) return;
      const button = this.browserButton(text, action);
      writeActions.push(button);
      parent.append(button);
    };
    if (!sessions.total)
      section.append(
        node(
          'p',
          '',
          readOnly
            ? 'No saved goals yet.'
            : 'No saved goals yet. Planning a session saves notes, without connecting a project or starting work.'
        )
      );
    const list = node('ul');
    const append = records => {
      for (const record of records || []) {
        const item = node('li');
        item.append(
          node('strong', '', record.goal),
          node(
            'small',
            '',
            `Saved by ${record.author} · ${new Date(record.updated_at).toLocaleDateString()}`
          ),
          node(
            'p',
            '',
            record.recap
              ? `${record.shared_from_project ? 'User-authored linked-project recap' : 'User recap'}: ${record.recap}`
              : 'No recap saved yet.'
          )
        );
        if (record.next_action)
          item.append(node('p', '', `Saved session next action: ${record.next_action}`));
        item.append(
          this.browserButton('View full session', button =>
            this.fullStudioSession(detail, record, button)
          )
        );
        if (!record.recap)
          addWriteAction(item, 'Wrap up session', button =>
            this.sessionForm(detail, record, button)
          );
        list.append(item);
      }
    };
    append(sessions.rows);
    section.append(list);
    addWriteAction(section, 'Plan a session', button => this.sessionForm(detail, null, button));
    let offset = sessions.next_offset;
    if (offset) {
      const more = this.browserButton('Load older sessions', async button => {
        button.disabled = true;
        try {
          const page = await this.request(
            `${path}?revision=${sessions.revision}&offset=${offset}`,
            { signal: turn.signal }
          );
          if (!turn.current()) return;
          if (page.provider_read_only) {
            readOnly = true;
            providerNote.hidden = false;
            for (const write of writeActions.splice(0)) write.remove();
          }
          append(page.rows);
          offset = page.next_offset;
          button.hidden = !offset;
        } catch (error) {
          if (turn.current())
            section.append(
              node('p', '', error.message || 'Session history changed. Reopen Sessions to refresh.')
            );
        } finally {
          if (turn.current()) button.disabled = false;
        }
      });
      section.append(more);
    }
    content.append(section);
  }

  async setupOptions(entryID, trigger) {
    await this.run(trigger, 'Checking setup options…', async () => {
      const detail = await this.request(`/projects/${encodeURIComponent(entryID)}`);
      // Eligibility is an inert, fresh installed-provider/source check. A
      // failed eligibility read must not hide saved notes or offer setup.
      const activation = await this.request(
        `/projects/${encodeURIComponent(entryID)}/activation`
      ).catch(() => ({
        reason: 'Setup options cannot be checked right now. Saved notes remain available.'
      }));
      const dialog = node(
        'dialog',
        'assistant-program-hire-dialog project-library-dialog project-library-detail-dialog'
      );
      const heading = node('h2', '', `Setup options: ${detail.row.name}`);
      heading.id = operationKey('detail');
      dialog.setAttribute('aria-labelledby', heading.id);
      const setup = node('section', 'project-library-setup-preview');
      setup.append(
        node('h3', '', 'Project setup'),
        node('p', 'project-library-state', activationStateLabel(activation.state)),
        node('p', '', activation.reason),
        node(
          'p',
          'project-library-note',
          'Based on the last scan and the integrations installed now. No project application was opened or checked.'
        )
      );
      if (activation.state === 'project_provider_unavailable') {
        // The host offers a reviewed integration only when it is the honest
        // remedy for this song's observed format on this computer. Formats no
        // reviewed integration supports get no install offer, only notes and
        // session planning below.
        const offer = activation.integration_offer;
        const remedies = node('div', 'project-library-remedies');
        if (offer?.quest_id && offer?.display_name && !this.readOnly) {
          const review = node(
            'button',
            'modern-btn modern-btn-primary',
            `Review the ${offer.display_name} integration`
          );
          review.type = 'button';
          review.title =
            'Opens the reviewed install. Nothing is installed or connected until you confirm it there; you return to this song afterwards.';
          review.addEventListener('click', () => this.startIntegrationReview(detail, offer));
          remedies.append(review);
        }
        const plugins = node('a', '', 'Review integrations on the Plugins page');
        plugins.href = '/plugins';
        remedies.append(plugins);
        setup.append(remedies);
      }
      if (activation.project_role_labels?.length)
        setup.append(
          node('p', '', `Installed project roles: ${activation.project_role_labels.join(', ')}`)
        );
      if (activation.project_files?.length)
        setup.append(
          node(
            'p',
            '',
            `Observed project files: ${activation.project_files.join(', ')}. File selection and project creation require a separate review.`
          )
        );
      const actions = node('div', 'assistant-program-dialog-actions');
      const close = node('button', 'modern-btn modern-btn-secondary', 'Close');
      close.type = 'button';
      close.addEventListener('click', () => dialog.close());
      actions.append(close);
      if (
        activation.state === 'connected' &&
        detail.row.connection === 'connected' &&
        activation.workspace_id
      ) {
        // Routed by slug; with no resolvable page there is no link to offer.
        const route = await this.workspaceRoute(activation.workspace_id);
        if (route) {
          const open = node('a', 'modern-btn modern-btn-secondary', 'Open connected workspace');
          open.href = route;
          actions.append(open);
        }
        if (!this.readOnly) {
          const showFolder = node(
            'button',
            'modern-btn modern-btn-secondary',
            'Show project folder'
          );
          showFolder.type = 'button';
          showFolder.title =
            'Show the connected project folder on this computer; do not open the project or start a DAW';
          showFolder.addEventListener('click', () => {
            void this.showConnectedFolder(entryID, activation.workspace_id, showFolder);
          });
          actions.append(showFolder);
        }
      }
      if (
        !this.readOnly &&
        ['review_available', 'file_choice_required'].includes(activation.state)
      ) {
        const activate = node('button', 'modern-btn modern-btn-primary', 'Review project setup');
        activate.type = 'button';
        activate.addEventListener('click', () => {
          dialog.close();
          this.activationForm(detail, activation, trigger);
        });
        actions.append(activate);
      }
      if (
        detail.row.connection === 'catalog_only' &&
        (detail.row.last_observed_availability || detail.row.availability) === 'revoked_source'
      ) {
        const forget = node(
          'button',
          'modern-btn modern-btn-secondary',
          'Review forgetting this Base record'
        );
        forget.type = 'button';
        forget.addEventListener('click', () => {
          dialog.close();
          void this.forgetRecord(detail, trigger);
        });
        actions.append(forget);
      }
      if (!this.readOnly) {
        const plan = node('button', 'modern-btn modern-btn-secondary', 'Plan a session');
        plan.type = 'button';
        plan.addEventListener('click', () => {
          dialog.close();
          this.sessionForm(detail, null, trigger);
        });
        actions.append(plan);
        const edit = node('button', 'modern-btn modern-btn-primary', 'Edit project notes');
        edit.type = 'button';
        edit.addEventListener('click', () => {
          dialog.close();
          void this.editFields(detail, trigger);
        });
        actions.append(edit);
      }
      dialog.append(heading, setup, actions);
      document.body.append(dialog);
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          if (!document.querySelector('dialog[open]')) trigger?.focus?.();
        },
        { once: true }
      );
      dialog.showModal();
      close.focus();
    });
  }

  async forgetRecord(detail, trigger) {
    await this.run(trigger, 'Reviewing the saved Base record and its sessions…', async () => {
      const id = encodeURIComponent(detail.row.id);
      const review = await this.post(`/projects/${id}/forget/review`, {
        revision: detail.revision
      });
      if (
        !(await this.confirm(
          `Forget ${review.project_name} from this Base?`,
          [
            `${review.source_count} historical discovery source(s) will be removed from this Base record.`,
            `${review.session_count} saved studio session(s) and this project's Base notes will be erased.`,
            ...(review.collection_count > 0
              ? [`Membership in ${review.collection_count} logical collection(s) will be removed.`]
              : []),
            ...(review.arrangement_count > 0
              ? [
                  `${review.arrangement_count} saved arrangement draft(s) will be invalidated. Their generated text and selections will be erased to prevent forgotten history from being recovered.`
                ]
              : []),
            ...(review.queued_at
              ? [
                  `This is song ${review.queued_at} in the saved review queue. The queue stays in order, but setup for this record becomes unavailable; you must separately skip it or discard the queue.`
                ]
              : []),
            'Project files, other catalog records, discovery root grants and any separate workspace are not deleted. This cannot be undone.'
          ],
          'Forget saved Base record',
          trigger,
          { destructive: true }
        ))
      ) {
        await this.refresh();
        this.status('Forget canceled. Your saved project record is unchanged.');
        return;
      }
      await this.post(`/projects/${id}/forget/commit`, {
        review_token: review.token,
        idempotency_key: operationKey('forget-entry'),
        confirm: true
      });
      await this.refresh();
      this.status(
        `${review.project_name} was forgotten from this Base. Source files and grants were not changed.`
      );
    });
  }

  async fullStudioSession(detail, session, trigger) {
    await this.run(trigger, 'Loading the saved studio session…', async () => {
      const record = await this.request(
        `/projects/${encodeURIComponent(detail.row.id)}/sessions/${encodeURIComponent(session.id)}`
      );
      const dialog = node(
        'dialog',
        'assistant-program-hire-dialog project-library-dialog project-library-detail-dialog'
      );
      const heading = node('h2', '', `Studio session · ${detail.row.name}`);
      heading.id = operationKey('full-session');
      dialog.setAttribute('aria-labelledby', heading.id);
      const facts = node('div', 'project-library-session-history');
      facts.append(
        node('p', '', `User goal: ${record.goal}`),
        node('p', '', `Desired outcome: ${record.outcome || 'Not specified'}`),
        node(
          'p',
          '',
          `Available time: ${record.time_minutes ? `${record.time_minutes} minutes` : 'Not specified'}`
        ),
        node('p', '', `Planned date: ${record.planned_date || 'Not specified'}`),
        node('p', '', `User-entered actual date: ${record.actual_date || 'Not specified'}`),
        node(
          'p',
          '',
          `${record.shared_from_project ? 'User-authored linked-project recap' : 'Saved recap'}: ${record.recap || 'No recap yet'}`
        ),
        node('p', '', `Session next action: ${record.next_action || 'Not set'}`),
        node(
          'small',
          '',
          `User-authored by ${record.author} · saved ${new Date(record.updated_at).toLocaleDateString()}`
        )
      );
      if (record.handoff_citation) {
        facts.append(
          node(
            'p',
            '',
            `Prior Base handoff: Ticket #${record.handoff_citation.ticket_number || '?'} (${record.handoff_citation.ticket_id}), recorded ${new Date(record.handoff_citation.recorded_at).toLocaleDateString()}. Historical receipt only; current Ticket status and completion have not been checked.`
          )
        );
      }
      for (const [title, values] of [
        ['Decisions', record.decisions || []],
        ['Blockers', record.blockers || []]
      ]) {
        if (!values.length) continue;
        const list = node('ul');
        for (const value of values) list.append(node('li', '', value));
        facts.append(node('h3', '', title), list);
      }
      const close = node('button', 'modern-btn modern-btn-secondary', 'Close');
      close.type = 'button';
      close.addEventListener('click', () => dialog.close());
      dialog.append(heading, facts, close);
      document.body.append(dialog);
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          if (!document.querySelector('dialog[open]')) trigger?.focus?.();
        },
        { once: true }
      );
      dialog.showModal();
      close.focus();
    });
  }

  activationForm(detail, eligibility, trigger) {
    void this.activationInput(detail, eligibility, trigger).then(input => {
      if (input) void this.saveActivation(detail, input, trigger);
    });
  }

  activationInput(detail, eligibility, trigger) {
    return new Promise(resolve => {
      const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
      const form = node('form');
      const heading = node('h2', '', `Set up ${detail.row.name}`);
      heading.id = operationKey('activate-heading');
      dialog.setAttribute('aria-labelledby', heading.id);
      const fields = node('div', 'project-library-fields');
      const name = node('input', 'form-control');
      name.required = true;
      name.maxLength = 128;
      name.value = detail.row.name.slice(0, 128);
      const nameLabel = node('label', '', 'Project workspace name');
      nameLabel.append(name);
      fields.append(nameLabel);
      const choice = node('select', 'form-select');
      choice.required = true;
      // The file set-up takes is already chosen (the only one, or the newest
      // saved of several files of one app); the person may pick another. Only
      // a folder with project files of more than one app starts unchosen.
      const taken = setupFile(eligibility);
      if (!taken) {
        const placeholder = node('option', '', 'Choose the authoritative file…');
        placeholder.value = '';
        placeholder.disabled = true;
        placeholder.selected = true;
        choice.append(placeholder);
      }
      for (const filename of eligibility.project_files || []) {
        const option = node('option', '', filename);
        option.value = filename;
        option.selected = filename === taken;
        choice.append(option);
      }
      const fileLabel = node('label', '', 'Authoritative project file');
      fileLabel.append(choice);
      fields.append(fileLabel);
      const actions = node('div', 'assistant-program-dialog-actions');
      const cancel = node('button', 'modern-btn modern-btn-secondary', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', () => dialog.close());
      const review = node('button', 'modern-btn modern-btn-primary', 'Review this project');
      review.type = 'submit';
      actions.append(cancel, review);
      form.append(
        heading,
        node(
          'p',
          '',
          'One saved song only. The selected file remains in place. No agent, live connection or file-opening action is granted here.'
        ),
        fields,
        actions
      );
      dialog.append(form);
      document.body.append(dialog);
      let input = null;
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          if (!document.querySelector('dialog[open]')) trigger?.focus?.();
          resolve(input);
        },
        { once: true }
      );
      form.addEventListener('submit', event => {
        event.preventDefault();
        input = {
          workspace_name: name.value.trim(),
          project_file: choice.value,
          if_revision: detail.revision
        };
        dialog.close();
      });
      dialog.showModal();
      choice.focus();
    });
  }

  // A workspace page is routed by its folder slug, never its ID: /workspaces/<id>
  // is a 404. Resolve the slug from the canonical workspace read. Returns '' when
  // it cannot be resolved, so a caller shows no link rather than a dead one.
  async workspaceRoute(workspaceID) {
    return (await this.workspacePage(workspaceID)).route;
  }

  // One read of the canonical workspace gives both facts a link to it needs: its
  // page route and whether it has chosen how it works (its workspace mode). A
  // project that has not chosen a mode opens its own mode wizard first, so its
  // team form must not be requested on top of that.
  async workspacePage(workspaceID) {
    const none = { route: '', modeChosen: false };
    if (!workspaceID) return none;
    try {
      const response = await this.fetchImpl(`/api/workspaces/${encodeURIComponent(workspaceID)}`, {
        headers: { Accept: 'application/json' }
      });
      if (!response.ok) return none;
      const workspace = await payload(response);
      const slug = String(workspace?.folder_slug || '').trim();
      return {
        route: slug ? workspacePageURL(slug) : '',
        modeChosen: String(workspace?.runtime_state?.selected_mode_id || '').trim() !== ''
      };
    } catch (_) {
      return none;
    }
  }

  // The connected project's own roster, read from the canonical project route
  // (not the library's), turned into the link that opens its team setup form.
  // Best effort: any failure just means the plain project link, never an error
  // after a project was already connected.
  async projectTeamLink(workspaceID, route) {
    try {
      const response = await this.fetchImpl(
        `/api/workspaces/${encodeURIComponent(workspaceID)}/roles`,
        { headers: { Accept: 'application/json' } }
      );
      return projectTeamURL(route, response.ok ? await payload(response) : null);
    } catch (_) {
      return projectTeamURL(route, null);
    }
  }

  async saveActivation(detail, input, trigger) {
    await this.run(trigger, 'Preparing one project for review…', async () => {
      const path = `/projects/${encodeURIComponent(detail.row.id)}/activation`;
      const review = await this.post(`${path}/review`, input);
      if (
        !(await this.confirm(
          'Connect this one project?',
          [
            `Project: ${review.workspace_name}`,
            `Authoritative file: ${review.project_file}`,
            `Installed project roles: ${(review.project_role_labels || []).join(', ')}`,
            review.statement,
            'No other catalog projects are created. Staffing and live project access are separate choices.'
          ],
          'Connect project',
          trigger
        ))
      )
        return;
      const result = await this.post(`${path}/commit`, {
        review_token: review.token,
        idempotency_key: operationKey('activation'),
        confirm: true
      });
      await this.refresh();
      this.status(
        'One project connected. Open its workspace to review project roles and File-only setup.'
      );
      const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
      const form = node('form');
      const heading = node('h2', '', `${review.workspace_name} is connected`);
      heading.id = operationKey('connected-project');
      dialog.setAttribute('aria-labelledby', heading.id);
      // The project's team is the next step and its own review. Point straight at
      // its setup form when the project's roster has an empty role to fill.
      const page = await this.workspacePage(result.workspace_id);
      const route = page.route;
      // The team form is requested directly only once the project has chosen how
      // it works. Until then its page opens the mode wizard first (File-only is
      // the starting option), and the team is set up right after.
      const teamURL =
        route && page.modeChosen ? await this.projectTeamLink(result.workspace_id, route) : '';
      const hasTeamStep = teamURL.includes('?role=');
      const close = node('button', 'modern-btn modern-btn-secondary', 'Stay in library');
      close.type = 'button';
      close.addEventListener('click', () => dialog.close());
      const actions = node('div', 'assistant-program-dialog-actions');
      actions.append(close);
      // Routed by slug (an ID path is a 404). With no resolvable page there is no
      // link to offer, and the project stays reachable from the library shelf.
      if (route) {
        const open = node(
          'a',
          `modern-btn ${hasTeamStep ? 'modern-btn-secondary' : 'modern-btn-primary'}`,
          'Open project workspace'
        );
        open.href = route;
        actions.append(open);
      }
      if (hasTeamStep) {
        const team = node('a', 'modern-btn modern-btn-primary', 'Set up the project team');
        team.href = teamURL;
        actions.append(team);
      }
      form.append(
        heading,
        node(
          'p',
          '',
          hasTeamStep
            ? 'The saved folder is referenced, not copied or launched. No project role was staffed and no live access was granted; the project’s team is set up in its own review next.'
            : 'The saved folder is referenced, not copied or launched. No project role was staffed and no live access was granted. Open the project to choose how it works (File-only is the starting option); its team is set up in its own review right after.'
        ),
        actions
      );
      dialog.append(form);
      document.body.append(dialog);
      dialog.addEventListener(
        'close',
        () => {
          dialog.remove();
          if (!document.querySelector('dialog[open]')) trigger?.focus?.();
        },
        { once: true }
      );
      dialog.showModal();
      close.focus();
    });
  }

  sessionForm(detail, session, trigger, suggestedGoal = null, suggestedRecap = null) {
    const wrapping = Boolean(session);
    const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
    const form = node('form');
    const heading = node('h2', '', wrapping ? 'Wrap up studio session' : 'Plan a studio session');
    heading.id = operationKey('studio-heading');
    dialog.setAttribute('aria-labelledby', heading.id);
    const fields = node('div', 'project-library-fields');
    const notes = node('textarea', 'form-control');
    notes.required = true;
    notes.maxLength = wrapping ? 2000 : 500;
    notes.rows = wrapping ? 5 : 3;
    if (!wrapping) notes.value = sessionGoalSuggestion(detail, suggestedGoal);
    if (wrapping && suggestedRecap) notes.value = suggestedRecap;
    const extra = node(wrapping ? 'input' : 'textarea', 'form-control');
    extra.maxLength = wrapping ? 240 : 500;
    if (!wrapping) extra.rows = 2;
    if (!wrapping && suggestedGoal) extra.value = suggestedGoal.desired_outcome || '';
    const date = node('input', 'form-control');
    date.type = 'date';
    const labeled = (text, input) => {
      const labelNode = node('label', '', text);
      labelNode.append(input);
      fields.append(labelNode);
    };
    labeled(wrapping ? 'Your recap' : 'Session goal', notes);
    labeled(wrapping ? 'Proposed next action' : 'Desired outcome', extra);
    labeled(wrapping ? 'Actual date (optional)' : 'Planned date (optional)', date);
    let time;
    let update;
    let share;
    let handoff;
    let decisions;
    let blockers;
    if (wrapping) {
      decisions = node('textarea', 'form-control');
      blockers = node('textarea', 'form-control');
      for (const control of [decisions, blockers]) {
        control.rows = 2;
        control.maxLength = 4096;
      }
      labeled('Decisions (optional, one per line; up to 16)', decisions);
      labeled('Blockers (optional, one per line; up to 16)', blockers);
      for (const control of [decisions, blockers, extra])
        control.addEventListener('input', () => control.setCustomValidity(''));
      update = node('input');
      update.type = 'checkbox';
      labeled(
        'Also update this project’s saved next action (separate from the session note)',
        update
      );
      if (detail.row.connection === 'connected') {
        share = node('input');
        share.type = 'checkbox';
        labeled(
          'Mark this Base recap as a user-authored summary of the exact linked project (no project files, chats or tickets are read)',
          share
        );
        handoff = node('select', 'form-select');
        handoff.disabled = true;
        const none = node('option', '', 'No handoff Ticket cited');
        none.value = '';
        handoff.append(none);
        labeled(
          'Optional prior Base handoff receipt (historical ID, not Ticket status or completion)',
          handoff
        );
        const hint = node(
          'p',
          'project-library-help',
          'Checking this Base’s saved handoff receipts…'
        );
        fields.append(hint);
        void this.request(`/projects/${encodeURIComponent(detail.row.id)}/handoff-receipts`)
          .then(result => {
            if (!dialog.isConnected) return;
            for (const receipt of result.rows || []) {
              const option = node(
                'option',
                '',
                `Ticket #${receipt.ticket_number || '?'} · ${receipt.ticket_id} · ${new Date(receipt.recorded_at).toLocaleDateString()}`
              );
              option.value = receipt.ticket_id;
              handoff.append(option);
            }
            handoff.disabled = !(result.rows || []).length;
            hint.textContent = handoff.disabled
              ? 'No prior confirmed Base handoff receipts for this exact project.'
              : 'A citation records only the prior Base handoff ID; it does not read or verify a child Ticket.';
          })
          .catch(() => {
            if (dialog.isConnected)
              hint.textContent =
                'Handoff receipts are unavailable. You can save this recap without a Ticket citation.';
          });
      }
    } else {
      time = node('input', 'form-control');
      time.type = 'number';
      time.min = '1';
      time.max = '480';
      time.placeholder = 'Optional';
      if (suggestedGoal?.time_minutes) time.value = String(suggestedGoal.time_minutes);
      labeled('Available minutes (optional, 1–480)', time);
    }
    if (!wrapping && !suggestedGoal && detail.studio_goal && notes.value === detail.studio_goal) {
      fields.append(
        node(
          'p',
          'project-library-help',
          'Suggested from Your studio. Edit it for this song before review.'
        )
      );
    }
    const actions = node('div', 'assistant-program-dialog-actions');
    const cancel = node('button', 'modern-btn modern-btn-secondary', 'Cancel');
    cancel.type = 'button';
    cancel.addEventListener('click', () => dialog.close());
    const review = node('button', 'modern-btn modern-btn-primary', 'Review session');
    review.type = 'submit';
    actions.append(cancel, review);
    form.append(
      heading,
      node(
        'p',
        '',
        suggestedGoal
          ? 'Manager suggestion (untrusted draft). Edit it before your separate review and confirmation. Cancel saves no studio session, ticket or DAW work.'
          : suggestedRecap
            ? 'Manager suggestion (untrusted draft, not evidence of work). Edit and separately review/confirm it. No actual date, decisions, next action or project note was supplied. Cancel saves nothing.'
            : 'Your notes do not start a run, open a DAW, or prove work happened.'
      ),
      fields,
      actions
    );
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        if (!document.querySelector('dialog[open]')) trigger?.focus?.();
      },
      { once: true }
    );
    form.addEventListener('submit', event => {
      event.preventDefault();
      const lines = control =>
        control.value
          .split(/\r?\n/)
          .map(value => value.trim())
          .filter(Boolean);
      if (wrapping) {
        for (const control of [decisions, blockers]) {
          const items = lines(control);
          control.setCustomValidity(
            items.length > 16 || items.some(item => item.length > 240)
              ? 'Use at most 16 lines of up to 240 characters each.'
              : ''
          );
          if (!control.reportValidity()) return;
        }
        extra.setCustomValidity(
          update.checked && !extra.value.trim()
            ? 'Enter a next action to update the project note.'
            : ''
        );
        if (!extra.reportValidity()) return;
        if (handoff) {
          handoff.setCustomValidity(
            handoff.value && !share.checked
              ? 'Mark linked-project attribution separately to cite a prior Base handoff.'
              : ''
          );
          if (!handoff.reportValidity()) return;
        }
      }
      const input = wrapping
        ? {
            recap: notes.value.trim(),
            decisions: lines(decisions),
            blockers: lines(blockers),
            next_action: extra.value.trim(),
            actual_date: date.value,
            update_project_next_action: update.checked,
            share_linked_project: Boolean(share?.checked),
            handoff_ticket_id: handoff?.value || ''
          }
        : {
            goal: notes.value.trim(),
            desired_outcome: extra.value.trim(),
            planned_date: date.value,
            time_minutes: time.value ? Number(time.value) : 0
          };
      dialog.close();
      void this.saveStudioSession(detail, session, input, trigger);
    });
    dialog.showModal();
    notes.focus();
  }

  async saveStudioSession(detail, session, input, trigger) {
    await this.run(trigger, 'Preparing your studio session for review…', async () => {
      const base = `/projects/${encodeURIComponent(detail.row.id)}/sessions`;
      const path = session ? `${base}/${encodeURIComponent(session.id)}/recaps` : `${base}/goals`;
      const request = session
        ? {
            if_session_revision: session.revision,
            if_fields_revision: detail.row.fields_revision,
            recap: input
          }
        : { if_entry_revision: detail.entry_revision, goal: input };
      const preview = await this.post(`${path}/review`, request);
      if (
        session &&
        input.share_linked_project &&
        !preview.session?.shared_from_project?.workspace_id
      )
        throw new Error(
          'The exact linked project could not be verified. Reopen the current Base record.'
        );
      if (
        input.handoff_ticket_id &&
        preview.session?.handoff_citation?.ticket_id !== input.handoff_ticket_id
      )
        throw new Error('The saved handoff receipt changed. Reopen the current Base record.');
      const consequences = session
        ? [
            detail.row.name,
            `Recap: ${input.recap}`,
            ...input.decisions.map(value => `Decision: ${value}`),
            ...input.blockers.map(value => `Blocker: ${value}`),
            `Next action: ${input.next_action || 'None saved'}`,
            input.update_project_next_action
              ? 'Also replaces the project’s saved next action.'
              : 'The project’s saved next action is unchanged.',
            input.share_linked_project
              ? `Mark this user-written Base recap as a summary of linked workspace ${preview.session.shared_from_project.workspace_id}. No files, chats, tickets or DAW state were read. Disconnecting the child prevents new linked summaries but keeps this accepted note.`
              : 'Base-only note; it is not marked as a linked-project summary.',
            ...(input.handoff_ticket_id
              ? [
                  `Cite this Base’s earlier reviewed handoff: Ticket #${preview.session.handoff_citation.ticket_number || '?'} (${preview.session.handoff_citation.ticket_id}). This is a historical receipt, not current child status or proof of completion.`
                ]
              : [])
          ]
        : [
            detail.row.name,
            `Goal: ${input.goal}`,
            `Desired outcome: ${input.desired_outcome || 'Not specified'}`,
            'No project connection, ticket, or DAW operation is created.'
          ];
      if (
        !(await this.confirm(
          session ? 'Save this recap?' : 'Save this goal?',
          consequences,
          session ? 'Save recap' : 'Save goal',
          trigger
        ))
      )
        return;
      await this.post(`${path}/commit`, {
        ...request,
        review_token: preview.token,
        idempotency_key: operationKey(session ? 'recap' : 'goal'),
        confirm: true
      });
      await this.refresh();
      this.status(
        session
          ? input.share_linked_project
            ? 'User-authored Base recap saved with linked-project attribution. Return to Details to resume.'
            : 'Recap saved. Return to Details to resume.'
          : 'Goal saved. Return to Details to wrap up later.'
      );
    });
  }

  async editFields(detail, trigger) {
    const dialog = node('dialog', 'assistant-program-hire-dialog project-library-dialog');
    const heading = node('h2', '', `Edit ${detail.row.name}`);
    heading.id = operationKey('edit');
    dialog.setAttribute('aria-labelledby', heading.id);
    const form = node('form');
    form.method = 'dialog';
    const fields = node('div', 'project-library-fields');
    const stage = document.getElementById('projectLibraryStage').cloneNode(true);
    stage.removeAttribute('id');
    stage.value = detail.fields.stage || 'unknown';
    const status = document.getElementById('projectLibraryStatusFilter').cloneNode(true);
    status.removeAttribute('id');
    status.value = detail.fields.status || 'unknown';
    const action = node('input', 'form-control');
    action.maxLength = 240;
    action.value = detail.fields.next_action || '';
    const purpose = node('input', 'form-control');
    purpose.maxLength = 240;
    purpose.value = detail.fields.purpose || '';
    const sessionDate = node('input', 'form-control');
    sessionDate.type = 'date';
    sessionDate.value = detail.fields.session_date || '';
    const releaseDate = node('input', 'form-control');
    releaseDate.type = 'date';
    releaseDate.value = detail.fields.release_date || '';
    const blockers = node('textarea', 'form-control');
    blockers.rows = 3;
    blockers.maxLength = 4096;
    blockers.value = (detail.fields.blockers || []).join('\n');
    const deliverables = node('textarea', 'form-control');
    deliverables.rows = 3;
    deliverables.maxLength = 4096;
    deliverables.value = (detail.fields.deliverables || []).join('\n');
    for (const list of [blockers, deliverables])
      list.addEventListener('input', () => list.setCustomValidity(''));
    const archive = node('select', 'form-select');
    for (const [value, text] of [
      ['', 'Not recorded'],
      ['not_ready', 'Not ready'],
      ['ready', 'Ready for review'],
      ['reviewed', 'Reviewed']
    ]) {
      const option = node('option', '', text);
      option.value = value;
      archive.append(option);
    }
    archive.value = detail.fields.archive_review_state || '';
    const milestones = node('fieldset', 'project-library-milestones');
    milestones.append(node('legend', '', 'Milestones (user-entered, up to 16)'));
    const milestoneList = node('div', 'project-library-milestone-list');
    const addMilestone = node('button', 'modern-btn modern-btn-secondary', 'Add milestone');
    addMilestone.type = 'button';
    const milestoneControls = [];
    const newMilestone = saved => {
      if (milestoneList.children.length >= 16) return;
      const row = node('div', 'project-library-milestone');
      const title = node('input', 'form-control');
      title.required = true;
      title.maxLength = 240;
      title.value = saved?.label || '';
      const date = node('input', 'form-control');
      date.type = 'date';
      date.value = saved?.due_date || '';
      const complete = node('input');
      complete.type = 'checkbox';
      complete.checked = !!saved?.complete;
      for (const [caption, control] of [
        ['Milestone', title],
        ['Due date', date],
        ['Complete', complete]
      ]) {
        const labelNode = node('label', '', caption);
        labelNode.append(control);
        row.append(labelNode);
      }
      const remove = node('button', 'modern-btn modern-btn-secondary', 'Remove milestone');
      remove.type = 'button';
      remove.addEventListener('click', () => {
        row.remove();
        addMilestone.disabled = false;
      });
      row.append(remove);
      milestoneList.append(row);
      milestoneControls.push({
        id: saved?.id || operationKey('milestone'),
        row,
        title,
        date,
        complete
      });
      addMilestone.disabled = milestoneList.children.length >= 16;
      if (!saved) title.focus();
    };
    for (const saved of detail.fields.milestones || []) newMilestone(saved);
    addMilestone.addEventListener('click', () => newMilestone());
    milestones.append(milestoneList, addMilestone);
    const priority = node('select', 'form-select');
    for (const [value, name] of [
      ['', 'Unset'],
      ...Array.from({ length: 6 }, (_, i) => [String(i), String(i)])
    ]) {
      const option = node('option', '', name);
      option.value = value;
      priority.append(option);
    }
    priority.value = detail.fields.priority == null ? '' : String(detail.fields.priority);
    for (const [name, control] of [
      ['Production stage', stage],
      ['Administrative status', status],
      ['Project purpose (user-entered)', purpose],
      ['Next action', action],
      ['Priority', priority],
      ['Session date (user-entered)', sessionDate],
      ['Release date (user-entered)', releaseDate],
      ['Blockers (one per line, up to 16)', blockers],
      ['Deliverables (one per line, up to 16)', deliverables],
      ['Archive review (metadata only; does not move files)', archive]
    ]) {
      const labelNode = node('label', '', name);
      labelNode.append(control);
      fields.append(labelNode);
    }
    fields.append(milestones);
    // One control per plugin-declared field, under its declared label (PRD
    // #792 FR29): an input for text, a textarea for a list. The label is set
    // with one press on the song's pane, never here (home-songs-style).
    const savedExtra = detail.fields.extra || {};
    const extraControls = editableFields(this.projectWords().fields).map(field => {
      const list = field.kind === 'list';
      const input = node(list ? 'textarea' : 'input', 'form-control');
      if (list) input.rows = 3;
      input.maxLength = list ? 4096 : 240;
      input.value = (savedExtra[field.id] || []).join(list ? '\n' : ' ');
      input.dataset.extraField = field.id;
      input.addEventListener('input', () => input.setCustomValidity(''));
      const labelNode = node(
        'label',
        '',
        list ? `${field.label} (one per line, up to 16)` : field.label
      );
      labelNode.append(input);
      fields.append(labelNode);
      return { field, input };
    });
    const actions = node('div', 'assistant-program-dialog-actions');
    const cancel = node('button', 'modern-btn modern-btn-secondary', 'Cancel');
    cancel.type = 'button';
    const save = node('button', 'modern-btn modern-btn-primary', 'Review changes');
    save.type = 'submit';
    cancel.addEventListener('click', () => dialog.close());
    actions.append(cancel, save);
    form.append(
      heading,
      node(
        'p',
        '',
        'Only the fields you changed will be reviewed. Folder observations never set musical progress.'
      ),
      fields,
      actions
    );
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        trigger?.focus?.();
      },
      { once: true }
    );
    form.addEventListener('submit', event => {
      event.preventDefault();
      const patch = {};
      const listChanges = [];
      for (const [field, input] of [
        ['blockers', blockers],
        ['deliverables', deliverables]
      ]) {
        const entries = input.value
          .split(/\r?\n/)
          .map(value => value.trim())
          .filter(Boolean);
        if (entries.length > 16 || entries.some(value => value.length > 240)) {
          input.setCustomValidity('Use no more than 16 entries, each at most 240 characters.');
          input.reportValidity();
          return;
        }
        if (JSON.stringify(entries) !== JSON.stringify(detail.fields[field] || []))
          listChanges.push([field, entries]);
      }
      for (const [name, input, previous] of [
        ['stage', stage, detail.fields.stage || ''],
        ['status', status, detail.fields.status || ''],
        ['purpose', purpose, detail.fields.purpose || ''],
        ['next_action', action, detail.fields.next_action || ''],
        ['session_date', sessionDate, detail.fields.session_date || ''],
        ['release_date', releaseDate, detail.fields.release_date || ''],
        ['archive_review_state', archive, detail.fields.archive_review_state || '']
      ]) {
        const value = input.value === 'unknown' ? '' : input.value;
        if (value !== previous) patch[name] = value;
      }
      for (const [field, entries] of listChanges) patch[field] = entries;
      const currentMilestones = milestoneControls
        .filter(control => milestoneList.contains(control.row))
        .map(control => ({
          id: control.id,
          label: control.title.value.trim(),
          due_date: control.date.value,
          complete: control.complete.checked
        }));
      const normalizedMilestones = (detail.fields.milestones || []).map(item => ({
        id: item.id,
        label: item.label,
        due_date: item.due_date || '',
        complete: !!item.complete
      }));
      if (JSON.stringify(currentMilestones) !== JSON.stringify(normalizedMilestones))
        patch.milestones = currentMilestones;
      if (extraControls.length) {
        const { extra, error } = extraFieldValues(extraControls);
        if (error) {
          error.setCustomValidity('Use no more than 16 entries, each at most 240 characters.');
          error.reportValidity();
          return;
        }
        // The whole declared map is sent when anything in it changed; the
        // server keeps any stored field the package no longer declares.
        const before = Object.fromEntries(
          extraControls
            .filter(({ field }) => (savedExtra[field.id] || []).length)
            .map(({ field }) => [field.id, savedExtra[field.id]])
        );
        if (JSON.stringify(extra) !== JSON.stringify(before)) patch.extra = extra;
      }
      const beforePriority = detail.fields.priority == null ? '' : String(detail.fields.priority);
      if (priority.value !== beforePriority) {
        if (priority.value === '') patch.clear_priority = true;
        else patch.priority = Number(priority.value);
      }
      dialog.close();
      if (!Object.keys(patch).length) {
        this.status('No project fields changed.');
        return;
      }
      void this.saveFields(detail, patch, trigger);
    });
    dialog.showModal();
    cancel.focus();
  }

  async saveFields(detail, patch, trigger) {
    await this.run(trigger, 'Preparing your project notes for review…', async () => {
      const path = `/projects/${encodeURIComponent(detail.row.id)}/fields`;
      const request = { if_fields_revision: detail.row.fields_revision, patch };
      const review = await this.post(`${path}/review`, request);
      if (
        !(await this.confirm(
          'Save these project notes?',
          [
            detail.row.name,
            ...fieldsPatchLines(patch, this.projectWords()),
            ...(patch.archive_review_state != null
              ? ['Archive review is a note, not a file move.']
              : [])
          ],
          'Save notes',
          trigger
        ))
      )
        return;
      await this.post(`${path}/commit`, {
        ...request,
        review_token: review.token,
        idempotency_key: operationKey('fields'),
        confirm: true
      });
      await this.refresh();
    });
  }
}
