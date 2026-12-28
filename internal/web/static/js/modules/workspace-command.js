/*
 * workspace-command.js — Workspace Command view (the workspace detail page)
 *
 * The tactical layout that IS the workspace detail page. It reuses the live
 * WorkspaceDetailPage instance (a headless data/action layer plus shared
 * modals and hidden shared hosts — see #workspace-detail-shared-hosts) and
 * renders into #workspaceCommandView.
 */
import { reviewHireModel } from './memory-provider.js';
// Shared task-presentation model — single source of truth for task status
// predicates (and, in later groups, labels/counts/actions). The Map's status
// predicates delegate here so no surface keeps a parallel copy (FR29).
import {
  isBlockedTask as sharedIsBlockedTask,
  isNeedsInputTask as sharedIsNeedsInputTask,
  isWorkingTask as sharedIsWorkingTask,
  isQueuedTask as sharedIsQueuedTask,
  resolveTaskPresentation,
  resolveTicketStatePill,
  resolveRunSignal,
  taskMatchesFilter,
  FILTER
} from './task-presentation.js';
import {
  anchorFolder,
  shortenWorkspacePath,
  filesystemBindingSubtitle
} from './workspace-folder-shape.js';
import { mailroomSign, mailroomStation, openMailroom } from './downloads-mailroom.js';
import { WorkspaceExecutionController, RUN_PHASE } from './workspace-execution-controller.js';
import { readRestoreResult, showRestoreManagerNote } from './workspace-restore-result.js';
import {
  createMapFolderSelection,
  renderMapFolderDetails
} from './workspace-map-folder-details.js';
import { workspaceNavigationHTML, workspaceSettingsHTML } from './workspace-command-chrome.js';
import { isOrdinaryWorkspace } from './ordinary-workspace.js';
import { renderWithDesign } from './workspace-app-conversation.js';
import { WorkspacePanels } from './workspace-panels.js';
import { isBase } from './workspace-navigation.js';
import {
  baseURL,
  canRestoreBaseMap,
  parentPlace,
  prepareVisit,
  restoreBaseMap
} from './base-place.js';
import { baseKind, baseLandmarks } from './base-room.js';
import { loadBaseRoom } from './interest-base.js';
import { libraryToSetUp, songCountLabel } from './home-library-badges.js';
import {
  searchWithoutSetupArrival,
  setupArrivalFromSearch,
  setupArrivalShouldOpen,
  setupArrivalTile
} from './home-setup-arrival.js';
import {
  readTicketURLState,
  writeTicketURLState,
  ticketURLStatesEqual
} from './workspace-ticket-url-state.js';
import {
  overviewHTML,
  bindOverview,
  captureOverview,
  addWorkspaceMenuHTML,
  activeUnmapped,
  quietMapState,
  setupProjectsChipHTML
} from './workspace-overview.js';
import { workspaceOverlayCoordinator } from './workspace-overlay-coordinator.js';
import {
  linkedLookSign,
  stationOpensLinkedReport,
  linkedLookStatus,
  linkedLookWords
} from './linked-folder-looks.js';
import { observeMapHireCue } from './map-hire-cue.js';
import {
  emptyRosterWords,
  firstLookDisclosure,
  lookAroundPending,
  showHireLookSentence
} from './hire-look.js';
import { folderAgentWaiting } from './commander-speech.js';
import { chatRefOf } from './folder-agent-chat.js';
import { groundsLayout } from './hq-grounds-layout.js';
import { workspaceUpdates } from './workspace-updates.js';
import {
  parseWorkspaceUpdateIntent,
  withoutWorkspaceUpdateIntent,
  matchesWorkspaceUpdateIntent
} from './workspace-update-signals.js';
import { TicketCounts } from './ticket-count-line.js';
import {
  consumeGroupTemplateLanding,
  fetchGroupTemplateStatus,
  groupTemplateIntegrationFact,
  groupTemplateProviderLabel,
  groupTemplateRolePromptNote,
  groupTemplateTeamFact
} from './group-template-status.js';
import { workspacePageURL, workspaceRootURL } from './workspace-routes.js';
import { fetchWorkspaceProtection, protectionFactView } from './workspace-protection.js';
import { openLibrarySheet } from './map-library-sheet.js';
import { resumeMapSong, restoreMapSong } from './music-map-resume.js';
import { deliverFindArrival } from './find-map.js';
import { openHomePin, paintHomePin } from './base-home-pins.js';
import { folderMapTree, drawFolderMap } from './music-folder-map.js';
import { readWorkspaceSourceFolders } from './workspace-source-folders.js';
import { renderReplyMarkdownHTML } from './reply-markdown.js';
import {
  addSharedAssistant,
  loadProjectStaffing,
  projectStaffingOffer,
  sharedAssistantOfferHTML
} from './library-staffing.js';
import {
  flattenWorkspaceTree,
  buildMapMetadata,
  isGroupWorkspace as isGroupRow
} from './workspace-map-snapshot.js';
import { rosterURL, songFactsSnapshot } from './home-song-roster.js';
import { homeAgentPortraitHTML } from './home-agent-portrait.js';
import {
  folderAgentReportView,
  readFolderAgents,
  postFolderAgentAction,
  renderFolderAgentReport
} from './folder-agent-card.js';
import {
  MEMBER_POLL_FAST_MS,
  memberFolderAgentState,
  memberSetupsFinished
} from './member-folder-agents.js';
import { BASE_LEARNING_EVENT } from './base-learning.js';
import { refreshExperience, studioVacancy } from './home-experience.js';
import { FILL_CLOSED_EVENT } from './base-fill-events.js';
import { SONGS_CLOSED_EVENT } from './home-songs.js';
import { openHomeFeed, pendingHomeFeeds, homeFolderChips } from './home-map-folders.js';
import { memberCommanders } from './member-commanders.js';
import { nodeAgentNames } from './linked-agents.js';
import { mountMapTeamDeck } from './map-team-deck.js';
import { renderInteractiveSongCard, songCardURL, songCardView } from './song-card.js';
import {
  deleteWorkspace as deleteWorkspaceAction,
  deleteWorkspaces as deleteWorkspacesAction,
  moveMembersIntoGroup,
  topLevelIds
} from './workspace-bulk-actions.js';
import { OperationsMapActivity } from './operations-map-activity.js';
import { WorkspaceFilesView } from './workspace-files-view.js';
import { HOME_FILES } from './workspace-files-songs.js';
import { AddFilesDialog, addFilesButtonHTML } from './workspace-add-dialog.js';
import {
  MORE_FOLDERS_KEY,
  folderBuildings,
  folderStationKey,
  folderStationPosition,
  folderStationState,
  STORED_FILES_STATION,
  storedFilesState
} from './workspace-folder-stations.js';
import { openDesktopWorkbench } from './desktop-workbench.js';
import { isFolderStationKey } from './hq-map-flow.js';
import { mountDailyBrief } from './home-daily-brief.js';
import { openParcelByRef } from './parcel-open.js';
import {
  DAILY_BRIEF_STATION,
  briefPanelMeta,
  dailyBriefStationLink,
  dailyBriefStationState,
  dailyBriefStatus
} from './daily-brief-station.js';
import {
  MAC_PROBLEM_WORDS,
  calendarLookOutcome,
  calendarService,
  calendarStationTitle,
  hasUsableCalendar,
  isMacStation,
  macCalendarCardHTML,
  macConnectHTML,
  macConnectedHTML,
  macGuidanceHTML,
  macProblem,
  macProblemHTML,
  macStationTile,
  macUnavailableHTML,
  macWaitingHTML,
  mergeCalendarTicks,
  tickedIDs
} from './calendar-station.js';
import { createCalendarLooker } from './calendar-station-looking.js';
import { CONTACTS_STATION, ContactsStation } from './contacts-station.js';
import { stationFromSearch } from './workspace-station-link.js';
import { groupReviewedKnowledge } from './personal-hq-knowledge.js';
import {
  MEMORY_STATION,
  memoryOneLiner,
  memoryStationState as memoryBadgeState,
  memoryStationSummary,
  readMemoryStationBaseline,
  writeMemoryStationBaseline
} from './memory-station.js';
import {
  WORKSPACE_NOTES_STATION,
  WorkspaceNotesPanel,
  notesSnapshot,
  notesStationState
} from './workspace-notes-station.js';

// The HQ's Notes station: the user's connected notes folder. Its key is not
// "notes", which names the workspace's own notes section on the map.
export const NOTES_STATION = 'second-brain';
import { notesBadge, notesNudge } from './notes-station.js';
import { openNotesSetup } from './notes-setup-wizard.js';
import { HQQuickCapture, MY_NOTES_URL } from './hq-quick-capture.js';
import { HQNoteInventory, NOTE_INVENTORY_TITLE } from './hq-note-inventory.js';
import {
  parseWorkspaceURLState,
  sanitizeWorkspaceURLState,
  statesEqual as urlStatesEqual,
  resolveEffectiveMode,
  buildReturnTarget,
  buildWorkspaceURL,
  isPluginDashboardMode,
  pluginDashboardMode
} from './workspace-url-state.js';
import { readRailSection, resolveRailSection, writeRailSection } from './workspace-command-rail.js';
import {
  ARRIVAL_MESSAGES as SUGGESTED_TICKET_MESSAGES,
  offerSuggestedTicket,
  searchWithoutSuggestedTicketArrival,
  suggestedTicketArrivalFromSearch
} from './workspace-suggested-ticket.js';
import { HQ_LABELS, portabilityWord } from './hq-labels.js';
import { HQFirstVisitCard } from './hq-first-visit-card.js';
import { hqGreetingView as buildHQGreetingView } from './hq-first-visit.js';
import { createHqTipLayer, TIP_ID } from './hq-tip-layer.js';
import {
  MAP_HINT_PART,
  NOTES_PART,
  partKeyForCard,
  partKeyForFlowNode,
  partTipsView,
  whatIsLabel
} from './hq-part-tips.js';
import { clearTipsLooked, readTipsLooked, writeTipLooked } from './hq-tip-looked.js';
import { WORK_LABELS, startFromBacklogLabel } from './work-labels.js';
import { hqNeedsYouRows } from './hq-attention.js';
import { createHQReview, reviewPanel, reviewRows } from './hq-review.js';
import { openDocumentsLibrary } from './documents-library.js';
import { HQOffice } from './hq-office.js';
import { builtHQStations, openStationCatalog, visibleHQStations } from './hq-station-catalog.js';
import { hqStationCards, hqStationGroups, stationsNeedingYou } from './hq-stations-grid.js';
import {
  briefScopeHasOthers,
  flowModel,
  readMapArrangement,
  writeMapArrangement
} from './hq-map-flow.js';
import { MODEL_SETTINGS_URL } from './setup-journey-account-steps.js';
import { FOLDER_PROPOSAL_REVIEW_EVENT, getProposal } from './folder-proposal-store.js';
import { TICKET_MOVE_REVIEW_EVENT } from './workspace-ticket-move.js';

// The feature mounts the HQ's Details page hides above its header, read for
// the attention strip in its setup order (PRD 766 FR11.2, FR13). Each keeps
// running; the strip shows what it says and clicks its own buttons.
const HQ_SETUP_MOUNTS = [
  { key: 'wizard', id: 'setupWizardBanner' },
  { key: 'intake', id: 'blueprintIntakePending' },
  { key: 'group', id: 'workspaceGroupRequirementStatus' },
  { key: 'email', id: 'workspaceEmailConnectMount', category: 'Email' },
  { key: 'first-task', id: 'workspaceFirstTaskBanner' }
];
// The HQ controls whose focus a re-render carries to their replacement.
const HQ_FOCUS_ATTRS = [
  'data-office-action',
  'data-hq-firstvisit',
  'data-hq-firstvisit-action',
  'data-cmd-hq-rail-more',
  'data-cmd-hq-card',
  'data-cmd-hq-needs-action',
  'data-cmd-hq-needs-all',
  'data-cmd-hq-attention-action',
  'data-cmd-hq-attention-more',
  'data-cmd-hq-jump',
  'data-cmd-hq-more-toggle',
  'data-cmd-hq-goal-edit',
  'data-hq-capture-control',
  'data-cmd-hq-rail',
  'data-cmd-add-task',
  // The first-visit `?` beside a part (hq-part-tips.js); never the part itself.
  'data-hq-tip-mark'
];
// A role's Create when Ori has no default model (hire-asks-for-model): the
// same words as the folder card's Hire section.
const ROLE_CREATE_CHOOSE_MODEL = 'Choose a model';
const ROLE_CREATE_ASK_MODEL_NOTE =
  "Ori has no default model yet. The one you choose here becomes Ori's default too. You can change it in Settings.";
const ROLE_CREATE_NO_MODEL = 'No model yet';
const ROLE_CREATE_NO_MODEL_NOTE =
  'No model is set up yet. You can still hire, but the agent cannot work until it has one.';
// Legacy view preference from the deleted Detailed/Command toggle; cleared on boot.
const LEGACY_STORAGE_KEY = 'oriWorkspaceDetailView';
const VIEW_MODE_STORAGE_KEY = 'oriWorkspaceCommandViewMode';
const AGENT_TAB_KEYS = ['overview', 'tasks', 'loadout', 'recent'];
// Tickets is a first-class view, not a panel inside one
// (tasks/prd-workspace-ticket-management.md FR-65): it is the destination
// where durable work is managed, so it sits beside Details and Map rather than
// one click deeper inside a modal.
// 'dashboard' is conditional: it is only reachable when this workspace actually
// has a user-authored dashboard. It stays in this list so a saved or shared URL
// naming it survives sanitization; hasCustomDashboard() gates the tab and
// resolveViewMode() falls back when the dashboard is gone.
const COMMAND_VIEW_MODES = ['details', 'map', 'files', 'tickets', 'dashboard'];
const WORKSPACE_VIEW_MODE_EVENT = 'ori:workspace-view-mode-changed';

// The surface key every user dashboard resolves under. Identical for every
// workspace by design: scoping comes from resolving per workspace, not the key.
const CUSTOM_DASHBOARD_SURFACE_KEY = 'user:ori.dashboard:dashboard:main';

// An older link to a Home's Recent Projects panel named this workspace page.
// The panel now lives on the Home's page with its Project shelf, so such an
// anchor is forwarded there with the same panel id (home-song-tree R34).
export function recentProjectsAnchorTarget(hash, slug) {
  if (!slug || !/^#[a-z0-9][a-z0-9_-]*-recent-projects$/.test(String(hash || ''))) return '';
  return `/workspaces/${encodeURIComponent(slug)}/assistant${hash}`;
}

function forwardRecentProjectsAnchor() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const target = recentProjectsAnchorTarget(
    window.location?.hash,
    document.body?.dataset?.workspaceSlug
  );
  if (target) window.location.replace(target);
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// A capability's README and instructions come from a plugin or an MCP server:
// the reply rules, not DOMPurify's default (which keeps style, img and form).
// Exported for tests/untrusted-markdown.spec.ts.
export function renderCapabilityMarkdown(value) {
  const markdown = String(value || '');
  if (!markdown) return '';
  const safeHtml = renderReplyMarkdownHTML(markdown);
  if (safeHtml !== null) return safeHtml;
  return '<pre>' + escapeHtml(markdown) + '</pre>';
}

// A Backlog ticket a goal run suggested carries source_type goal_suggestion
// and its reason in context.goal_suggestion (workspace-goal-suggestions FR15).
// Returns that reason, or null for any other ticket. action names the button a
// ticket that meets a host precondition offers (backup-first FR15).
export function goalSuggestionOf(task) {
  if (!task || task.source_type !== 'goal_suggestion') return null;
  const reason = (task.context && task.context.goal_suggestion) || {};
  const text = key => String(reason[key] || '').trim();
  return {
    why: text('why'),
    evidence: text('evidence'),
    firstStep: text('first_step'),
    suggestedAgent: text('suggested_agent'),
    effort: text('effort'),
    confidence: text('confidence'),
    action: text('action')
  };
}

// Clamp an HQ station's fractional map coordinate into [0,1]. Non-finite input
// (a corrupt saved value) collapses to 0 so a station can never render or
// persist off-field (FR11/FR13).
function clampFraction(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

// A short, stable FNV-1a hex digest. Used only where a readable key would be
// too long to be a map anchor id; the same input always yields the same key.
function stableHash(value) {
  let hash = 0x811c9dc5;
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

// Formats a Calendar Ops portal event's start_time as a short clock label
// ("2:30 PM") for the HQ station/panel. Returns '' for a missing/unparsable
// value rather than throwing.
function calendarOpsMeetingTimeLabel(evt) {
  const start = Date.parse(String((evt && evt.start_time) || ''));
  if (!Number.isFinite(start)) return '';
  try {
    return new Date(start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  } catch (_) {
    return '';
  }
}

// The Calendar station's states that take over from its guidance ("where do
// you keep your calendars?"): access is off, not allowed, add-only or needs
// asking again, or the helper is unavailable (calendar-station.js macProblem).
const CALENDAR_GUIDE_YIELDS_TO = new Set([
  'denied',
  'restricted',
  'add_only',
  'not_asked_again',
  'unavailable'
]);

// After the card arrives by itself, Ori looks this many more times (a minute
// at the looking's pace) so an account's calendars that arrive one after
// another all reach the card.
const CALENDAR_FOLLOW_LOOKS = 12;

// Only the grounds use a short sign; panels, Flow and Overview keep the full state.
function stationGroundsSign(state) {
  // A linked folder always says what it is: "Linked folder", "… · read only".
  if (state.sign) return state.sign;
  const value = String(state.value || '');
  if (state.tone === 'loading') return value === 'Preparing…' ? value : 'Loading…';
  if (state.tone === 'degraded')
    return /failed|needs attention/i.test(value) ? value : 'Unavailable';
  if (/^(set up|finish setup|not set up|setup needed)\b/i.test(value)) return 'Setup needed';
  if (state.tone === 'attention' || state.buildPart || value === 'Preparing preview…') return value;
  return '';
}

// Below 768px an ordinary workspace's Map stands its buildings in rows under
// the commander's card (workspace-command.css); groups and the Personal HQ's
// Grounds keep their own layouts.
const STATION_ROWS_QUERY = '(max-width: 767.98px)';
function stationsStandInRows(station) {
  const world = station?.closest?.('.ws-cmd-map-world');
  if (
    !world ||
    world.classList.contains('is-overlay') ||
    world.classList.contains('ws-cmd-grounds')
  )
    return false;
  return globalThis.window?.matchMedia?.(STATION_ROWS_QUERY)?.matches === true;
}

// Pointer travel (px) from the press origin past which a press on a station
// becomes a drag rather than a click (FR9).
const STATION_DRAG_THRESHOLD_PX = 5;

// How long after arriving in Details a re-render still replays the entrance
// fade: the longest entrance animation in workspace-command.css (0.4s after a
// 0.05s delay).
const DETAILS_ENTRANCE_MS = 450;

// The rail controls whose focus is carried across a re-render, each found
// again by this one attribute: row toggles, row "+" buttons, body verbs,
// Systems tabs and station rows.
const RAIL_FOCUS_ATTRIBUTES = [
  'data-cmd-manage-section',
  'data-cmd-primary-section',
  'data-cmd-section-verb',
  'data-cmd-system-tab',
  'data-cmd-hq-station'
];

export class WorkspaceCommandView {
  /**
   * @param {object} page - the live WorkspaceDetailPage instance (window.workspaceDetail).
   */
  constructor(page) {
    this.page = page || null;
    this.container = document.getElementById('workspaceCommandView');
    this.projectPath = this.container?.parentElement?.querySelector?.('[data-project-path]');
    this.active = false;
    this.firstVisit = new HQFirstVisitCard(this);
    // URL/history restoration (group 6): read the URL once at boot. `mode`
    // wins over the localStorage preference (FR85); panel/task/agent/run are
    // held pending until page data is available to sanitize against (FR91).
    this._urlBootState =
      typeof window !== 'undefined' ? parseWorkspaceURLState(window.location.search) : null;
    this._updateArrival =
      typeof window !== 'undefined' ? parseWorkspaceUpdateIntent(window.location.search) : null;
    this._urlStateApplied = false;
    this._urlSyncEnabled = false;
    this._lastSyncedURLState = null;
    // `?station=` is read here too: URL normalization drops parameters it does
    // not own, and the station can only open once the workspace has loaded.
    this._bootStation =
      typeof window !== 'undefined' ? stationFromSearch(window.location.search) : '';
    // A folder setup that ran this Home's step lands here asking for the
    // projects sheet once (home-setup-arrival.js). The parameters leave the
    // address at once, so a reload or Back never asks again; the request
    // lives on this view until the library summary has been read.
    this._setupArrival =
      typeof window !== 'undefined' ? setupArrivalFromSearch(window.location.search) : null;
    if (this._setupArrival) {
      try {
        const url = new URL(window.location.href);
        const search = searchWithoutSetupArrival(url.search);
        window.history.replaceState(window.history.state, '', url.pathname + search + url.hash);
      } catch {
        /* the sheet still opens once; only the address keeps the parameters */
      }
    }
    // A finished first assessment's suggested ticket (`?next=assessment`) opens
    // Give work once, with the suggestion in it and nothing saved
    // (workspace-suggested-ticket.js). The parameter leaves the address at once,
    // so a reload, Back or Forward never asks again; the request lives on this
    // view until the workspace has loaded.
    this._suggestedTicketArrival =
      typeof window !== 'undefined'
        ? suggestedTicketArrivalFromSearch(window.location.search)
        : null;
    if (this._suggestedTicketArrival) {
      try {
        const url = new URL(window.location.href);
        const search = searchWithoutSuggestedTicketArrival(url.search);
        window.history.replaceState(window.history.state, '', url.pathname + search + url.hash);
      } catch {
        /* the dialog still opens once; only the address keeps the parameter */
      }
    }
    // A Home whose Files tab is a declared tree opens on Files; a link that
    // names a view still opens what it names (home-song-tree R32). The server
    // decides it from the Home's declaration, never from a plugin's name.
    this.fileTreeHome = document.body?.dataset?.fileTree === '1';
    // A bare Personal HQ link opens the office, independently of the last
    // ordinary workspace. Explicit Map, Files and other destinations win.
    // A clean history entry for Overview must survive a reload even when
    // this Home normally opens on Files.
    const entry = this.page?.baseVisit;
    this.baseMapReturnAllowed = canRestoreBaseMap(entry, globalThis.window);
    this.viewMode = resolveEffectiveMode(
      this._urlBootState?.mode || (entry?.mode === 'details' ? 'details' : null),
      document.body?.dataset?.guidedHq
        ? 'details'
        : this.fileTreeHome
          ? 'files'
          : this.readCommandViewModePreference()
    );
    forwardRecentProjectsAnchor();
    // The HQ Map's arrangement, Flow or Free (PRD 767 FR3). Remembered per
    // workspace, so it is read once the workspace is known
    // (currentMapArrangement), the way the rail section is.
    this.mapArrangement = '';
    this.mapArrangementFor = '';
    // The Flow node whose map window is open, to take focus back on close.
    this.flowOpener = '';
    this.activeRailSection = '';
    // Which section to open is chosen when Details is first shown and again
    // on every return to it from another mode (see settleRailSection).
    this.railSectionSettled = false;
    // Whether the Tickets view has fetched since it was last entered. Reset on
    // leaving, so re-entry always shows current data without every unrelated
    // re-render re-fetching. See syncTicketsView.
    this.ticketsViewLoaded = false;
    this.activeMapWindow = '';
    this.mapInventoryOpen = false;
    this.mapInventorySection = '';
    this.statModalSection = '';
    this.statModalEl = null;
    this.statModalTrigger = null;
    this.taskModalShowAll = false;
    this.taskModalBoardMode = false;
    // Persistent, non-modal task drawer (group 3) — replaces the Objectives→Open
    // Tasks modal stack. Rendered as a side panel that survives full re-renders.
    // The group page's Detachment map (group-map-build FR-1 – FR-6). The host
    // element is owned here and survives the innerHTML rebuilds; see
    // syncDetachmentMap for why.
    this.detachmentMapEl = null;
    this.detachmentMountedKey = '';
    this.detachmentUnitsSignature = '';
    // The folder agents of this group's members (waiting-agents-on-parent-map):
    // what the mounted map was last told, plus the read's timer and token. See
    // refreshMemberFolderAgents.
    this.memberFolderAgents = { waits: {}, lines: {}, views: [] };
    this.memberFolderAgentTimer = 0;
    this.memberFolderAgentToken = 0;
    this.memberFolderAgentEmpties = 0;
    // Each member's last seen setup finish time (null before the first read),
    // and the one balloon a mark's activation opens (created on first use).
    this.memberFolderAgentSetups = null;
    this.memberCommanders = null;
    this.detachmentPickerOpen = false;
    this.pendingDetachmentSelectionId = '';
    // Persistent, non-modal Backlog drawer (PRD workspace-backlog FR30, 35-37)
    // — the shared full interaction surface opened from both the Details rail
    // panel and the Map Backlog window (group 5). Backlog is presented
    // separately from Tickets: capture stays non-executable until an explicit
    // Promote to Ready action (FR19, 39).
    this.backlogDrawerOpen = false;
    this.backlogDrawerEl = null;
    this.backlogDrawerTrigger = null;
    this.backlogDrawerSelectedId = '';
    this.backlogQuickCaptureOpen = false;
    this.backlogQuickCaptureDraft = '';
    this.backlogQuickCaptureDetailsDraft = '';
    this.backlogQuickCaptureError = '';
    this.backlogQuickCaptureSubmitting = false;
    this.backlogPromoteConfirmId = '';
    this.backlogPromoteBusy = false;
    // Map Backlog window "Start" (group 5) — id of the item currently
    // being promoted directly from the Map window, separate from the
    // drawer's own confirm/busy state above.
    this.mapAcceptQuestBusyId = '';
    // Post-creation supported-field editing (FR20: details/tags/priority/
    // reference URL may be added or edited before or after creation, not
    // only at quick-capture time).
    this.backlogEditItemId = '';
    this.backlogEditDraft = null;
    this.backlogEditError = '';
    this.backlogEditSubmitting = false;
    this._backlogDrawerAnnounce = '';
    // Sticky execution tray (group 4) — a collapsible mini-player that renders
    // from the workspace-scoped execution controller. Monitoring survives
    // collapse and any view change (it lives in the controller, not a modal).
    this.execController = null;
    this.trayEl = null;
    this.trayOpen = false;
    this.trayCollapsed = false;
    this.identityExpanded = false;
    this.identityEditMode = '';
    this.identitySaving = false;
    this.commandTagInput = null;
    this.commandTagDraft = [];
    this.commandTagError = '';
    // Memory is a station now (PRD memory-station FR12); Systems opens on Triggers.
    this.activeSystemTab = 'triggers';
    this.activeToolsTab = 'mcp';
    this.selectedAgentKey = '';
    this.agentSelectionInitialized = false;
    this.activeAgentTab = 'overview';
    this.agentRosterScroll = { top: 0, left: 0 };
    this.agentOverviewScroll = 0;
    this.pendingAgentFocusKey = '';
    this.pendingAgentTabFocus = '';
    this.agentPromptLoadingKey = '';
    this.lastAnnouncedAgentStatus = '';
    // Interactive loadout editing (shared by map Unit Sheet + details Loadout tab).
    this.loadoutAddOpen = ''; // '' | 'skill' | 'mcp' — which Add modal is open
    this.loadoutAddAgent = '';
    this.loadoutAddOptions = [];
    this.loadoutAddLoading = false;
    this.loadoutAddRequestId = 0;
    this.loadoutAddPreviewRequestId = 0;
    this.loadoutAddPreview = this.emptyLoadoutAddPreviewState();
    this.pendingLoadoutAddFocus = '';
    this.loadoutBusyKey = ''; // "<kind>:<bindingId>" or "<kind>:add:<name>" while mutating
    this.loadoutError = '';
    this.capabilityInspector = this.emptyCapabilityInspectorState();
    this.capabilityInspectorRequestId = 0;
    this.pendingCapabilityInspectorFocus = '';
    this.sharedSurfaceAnchors = {};
    this.boundExperienceRefresh = () => void refreshExperience(this);
    this.boundGoalState = () => {
      if (this.active) this.render();
    };
    this.boundGlobalKeydown = event => this.handleGlobalKeydown(event);
    this.boundPopState = event => this.handlePopState(event);
    this.boundWorkspacesChanged = event => void this.handleWorkspacesChanged(event);
    this.boundFolderAgentChanged = () => this.handleFolderAgentChanged();
    // A folder proposal's card in the lead's chat: "Review in Files".
    this.boundProposalReview = event => this.openFilesAtProposal(event?.detail?.id);
    // A ticket's "Review the move in Files".
    this.boundTicketMoveReview = event => this.openFilesAtTicketMove(event?.detail);
    this.setup();
  }

  // Files, in Split view on a folder proposal Files asked for in this
  // workspace. Nothing is sent: the proposal is read from the shared store.
  openFilesAtProposal(id) {
    const proposal = getProposal(id);
    if (!this.active || !proposal || proposal.workspace_id !== this.workspaceId()) return;
    this.setCommandViewMode('files', { focus: false });
    this.filesView?.reviewProposal(proposal);
  }

  // Files, on the review of a ticket's own move. Opening it moves nothing.
  openFilesAtTicketMove(ticket) {
    if (!this.active || !ticket?.ticketId) return;
    // Early in a page load Files is not up yet: the review opens once it is.
    this.pendingTicketMove = ticket;
    this.setCommandViewMode('files', { focus: false });
    this.openPendingTicketMove();
  }

  openPendingTicketMove() {
    const ticket = this.pendingTicketMove;
    if (!ticket || !this.filesView?.controller) return;
    this.pendingTicketMove = null;
    void this.filesView.reviewTicketMove(ticket);
  }

  // Back from Files to the ticket, with focus on its first action.
  openTicketFromFiles(owner, ticketId) {
    const tickets = typeof window === 'undefined' ? null : window.WorkspaceHubTickets;
    this.setCommandViewMode('tickets', { focus: false });
    if (!tickets?.openDetail) return;
    tickets.init?.();
    Promise.resolve(tickets.openDetail(owner || this.workspaceId(), ticketId))
      .then(() => {
        document.getElementById('hubTicketDetail')?.scrollIntoView?.({ block: 'nearest' });
        tickets.focusDetailActions?.();
      })
      .catch(() => {});
  }

  setup() {
    if (!this.container) return;
    this.retireLegacyViewPreference();
    this.activate();
  }

  normalizeCommandViewMode(mode) {
    const normalized = String(mode || '')
      .trim()
      .toLowerCase();
    // A plugin dashboard tab follows the same rule as the user's dashboard:
    // held while the catalog is in flight, dropped to Details once it answers
    // without that plugin's dashboard (disabled, uninstalled, not attached).
    if (isPluginDashboardMode(normalized)) {
      if (this.surfaceCatalogLoaded() && !this.pluginDashboardEntry(normalized)) return 'details';
      return normalized;
    }
    if (!COMMAND_VIEW_MODES.includes(normalized)) return 'details';
    // The dashboard mode exists only while the workspace has a dashboard file,
    // so a stored preference or a shared link naming it must fall back rather
    // than strand the user on an empty view.
    //
    // But only once we actually know. The surface catalog loads asynchronously,
    // and a `?mode=dashboard` link is resolved during boot, before the first
    // catalog response arrives — deciding then would drop every deep link. The
    // mode is kept until the catalog answers, and ensureSurfaceStations
    // re-normalizes when it does.
    if (normalized === 'dashboard' && this.surfaceCatalogLoaded() && !this.hasCustomDashboard()) {
      return 'details';
    }
    return normalized;
  }

  /** Whether the surface catalog has answered at least once. */
  surfaceCatalogLoaded() {
    const surfaceHost = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    return Boolean(surfaceHost?.catalogLoaded);
  }

  /** This workspace's dashboard catalog entry, if the catalog has one. */
  customDashboardSurface() {
    const surfaceHost = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    const surfaces = Array.isArray(surfaceHost?.surfaces) ? surfaceHost.surfaces : [];
    return surfaces.find(surface => surface?.key === CUSTOM_DASHBOARD_SURFACE_KEY) || null;
  }

  /**
   * Whether this workspace has a user-authored dashboard, according to the
   * surface catalog the host has already loaded. The file's presence is
   * re-read server-side on every catalog request, so this follows the disk.
   *
   * A dashboard the server marked unavailable still counts. The user put a file
   * in the folder and got something wrong; hiding the tab would leave them with
   * no way to find out what (FR26). The tab opens onto the reason instead.
   *
   * Strict about loading, though: false while the catalog is still in flight,
   * so no Dashboard tab flashes onto a workspace that turns out not to have one.
   */
  hasCustomDashboard() {
    return this.customDashboardSurface() !== null;
  }

  /**
   * Plugin dashboards attached to this workspace, as tabs: [{ mode, label,
   * pluginId, surface }]. The catalog decides attachment; this only reads it,
   * ordered by label so tabs keep their places across a disable/enable.
   * Empty while the catalog is in flight, like hasCustomDashboard().
   */
  pluginDashboardEntries() {
    const surfaceHost = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    const surfaces = Array.isArray(surfaceHost?.surfaces) ? surfaceHost.surfaces : [];
    return surfaces
      .filter(
        surface =>
          surface?.placement === 'workspace_view' &&
          surface?.plugin?.kind === 'plugin' &&
          pluginDashboardMode(surface?.plugin?.id)
      )
      .map(surface => ({
        mode: pluginDashboardMode(surface.plugin.id),
        label: String(surface.label || surface.plugin.id),
        pluginId: String(surface.plugin.id),
        surface
      }))
      .sort((a, b) => a.label.localeCompare(b.label) || a.pluginId.localeCompare(b.pluginId));
  }

  /** The plugin dashboard tab for one `plugin:<id>` mode, if attached. */
  pluginDashboardEntry(mode) {
    return this.pluginDashboardEntries().find(entry => entry.mode === mode) || null;
  }

  readCommandViewModePreference() {
    if (typeof localStorage === 'undefined') return 'details';
    try {
      return this.normalizeCommandViewMode(localStorage.getItem(VIEW_MODE_STORAGE_KEY));
    } catch (_error) {
      return 'details';
    }
  }

  persistCommandViewMode(mode) {
    // The reader is a destination within this visit, not a new landing preference.
    // A plugin's tab never becomes one either: a plugin must not change which
    // view opens first (plugin dashboards PRD 5). The URL still carries it.
    if (mode === 'files' || isPluginDashboardMode(mode) || typeof localStorage === 'undefined')
      return;
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, this.normalizeCommandViewMode(mode));
    } catch (_error) {
      // Storage is best effort; the current render can continue without persistence.
    }
  }

  setCommandViewMode(mode, { focus = true } = {}) {
    const nextMode = this.normalizeCommandViewMode(mode);
    if (nextMode === this.viewMode) return;
    this.viewMode = nextMode;
    if (nextMode !== 'details') this.roomDestination = null;
    this.persistCommandViewMode(nextMode);
    if (nextMode !== 'map' && this.capabilityInspector?.open) {
      this.resetCapabilityInspector();
    }
    if (this.loadoutAddOpen) this.resetLoadoutPicker();
    // Leaving Details closes the rail; coming back chooses its section afresh.
    this.activeRailSection = '';
    this.railSectionSettled = false;
    // Map inspection is presentation state: hide it with the map, but retain
    // the selected owner for the return trip. Explicit close still clears it.
    this.restoreSharedSurfaces();
    this.render();
    this.syncURLState();
    if (!focus || !this.container || typeof this.container.querySelector !== 'function') return;
    const btn = this.container.querySelector('[data-cmd-view-mode="' + nextMode + '"]');
    if (btn && typeof btn.focus === 'function') btn.focus();
  }

  // Drop the stale preference and URL param from the old deleted Detailed/Command toggle.
  retireLegacyViewPreference() {
    try {
      localStorage.removeItem(LEGACY_STORAGE_KEY);
    } catch (err) {
      /* storage may be unavailable */
    }
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has('view')) {
        params.delete('view');
        const query = params.toString();
        const nextUrl = query ? `${window.location.pathname}?${query}` : window.location.pathname;
        window.history.replaceState(null, '', nextUrl);
      }
    } catch (err) {
      // no-op: history API may be unavailable in some embedding contexts
    }
  }

  activate() {
    this.active = true;
    this.render();
    if (this.container) this.container.hidden = false;
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('keydown', this.boundGlobalKeydown);
      document.addEventListener('ori:workspace-goal-state', this.boundGoalState);
      document.addEventListener(SONGS_CLOSED_EVENT, this.boundExperienceRefresh);
      document.addEventListener(FILL_CLOSED_EVENT, this.boundExperienceRefresh);
      document.addEventListener(BASE_LEARNING_EVENT, event => {
        // The lead's watcher reads the Base while a reading runs; the
        // Overview's one line follows it to its result.
        const reading =
          this.homeExperience?.filling || this.homeExperience?.details?.state === 'reading';
        if (reading && event.detail?.workspaceId === this.workspaceId())
          this.boundExperienceRefresh();
      });
      document.addEventListener('ori:workspace-surfaces-changed', this.boundExperienceRefresh);
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('popstate', this.boundPopState);
      // A member built or moved from this page changes the detachment, and the
      // creator that did it lives elsewhere (group-map-build FR-18, FR-25).
      window.addEventListener('ori:workspaces-changed', this.boundWorkspacesChanged);
      // A member's folder agent was answered or changed anywhere on the page
      // (waiting-agents-on-parent-map): its mark is read again.
      window.addEventListener('ori:folder-agent-changed', this.boundFolderAgentChanged);
      window.addEventListener(FOLDER_PROPOSAL_REVIEW_EVENT, this.boundProposalReview);
      window.addEventListener(TICKET_MOVE_REVIEW_EVENT, this.boundTicketMoveReview);
    }
    this.ensureCapabilityStations();
    this.ensureSurfaceStations();
    this.ensureRoleRoster();
    this.ensureGroupTemplateStatus();
    this.ensureWorkspaceProtection();
    this.applyBootURLState();
    void this.consumeUpdateArrival();
    void this.consumeSuggestedTicketArrival();
  }

  // The linked folder's Protection fact is stored evidence the server reads;
  // it is shown, never acted on, here (folder protection FR11).
  ensureWorkspaceProtection() {
    const workspaceId = this.workspaceId();
    if (!workspaceId) return Promise.resolve(null);
    const token = (this.workspaceProtectionToken || 0) + 1;
    this.workspaceProtectionToken = token;
    return fetchWorkspaceProtection(workspaceId).then(fact => {
      if (this.workspaceProtectionToken !== token || this.workspaceId() !== workspaceId)
        return null;
      this.workspaceProtection = fact;
      if (this.active) this.render();
      return fact;
    });
  }

  protectionFactHTML() {
    const view = protectionFactView(this.workspaceProtection);
    if (!view) return '';
    const link = view.route
      ? ' <a class="ws-cmd-protection-link" href="' +
        escapeHtml(view.route) +
        '">' +
        escapeHtml(view.routeLabel) +
        '</a>'
      : '';
    return (
      '<p class="ws-cmd-protection-fact is-' +
      escapeHtml(view.state.replace('_', '-')) +
      '" data-cmd-protection="' +
      escapeHtml(view.state) +
      '"><i class="bi bi-life-preserver" aria-hidden="true"></i> <span>' +
      escapeHtml(view.sentence) +
      '</span>' +
      link +
      '</p>'
    );
  }

  // A group's template type, provider, staffing, and integration are three
  // independent server facts. They are re-read on activation and after every
  // role change; nothing here is inferred from the group's name or agents.
  ensureGroupTemplateStatus() {
    if (!this.isGroupWorkspace()) {
      this.groupTemplateStatus = null;
      void refreshExperience(this);
      return Promise.resolve(null);
    }
    const workspaceId = this.workspaceId();
    if (!workspaceId) return Promise.resolve(null);
    const token = (this.groupTemplateStatusToken || 0) + 1;
    this.groupTemplateStatusToken = token;
    this.groupTemplateStatusPending = fetchGroupTemplateStatus(workspaceId).then(status => {
      if (this.groupTemplateStatusToken !== token || this.workspaceId() !== workspaceId)
        return null;
      this.groupTemplateStatus = status;
      void refreshExperience(this);
      // A managed Home's library may have projects to set up; the empty lot
      // says so (folder-to-map-handoff FR-6, FR-9).
      void this.loadLibraryEmptyState();
      if (this.roleCreateForm && this.roleCreateTemplateNote) {
        const note = document.querySelector(
          '#agentCreateFormHost [data-agent-create-note="systemPrompt"]'
        );
        if (note) note.textContent = groupTemplateRolePromptNote(status);
      }
      if (this.active) this.render();
      return this.groupTemplateStatus;
    });
    return this.groupTemplateStatusPending;
  }

  groupTemplateStatusHTML({ quietSuccess = false } = {}) {
    const status = this.groupTemplateStatus;
    if (!this.isGroupWorkspace() || !status || status.kind !== 'managed_home') return '';
    const team = status.team || {};
    const provider = groupTemplateProviderLabel(status);
    const {
      copy: teamCopy,
      className: teamClass,
      verified,
      missing
    } = groupTemplateTeamFact(status);
    const integration = status.integration || {};
    const { copy: integrationCopy, className: integrationClass } =
      groupTemplateIntegrationFact(integration);
    if (quietSuccess && verified && team.state === 'ready' && integration.state === 'available')
      return '';
    const optional = Array.isArray(team.optional_home_roles)
      ? team.optional_home_roles.map(role => role.label).filter(Boolean)
      : [];
    const projectRoles = Array.isArray(team.project_roles_note) ? team.project_roles_note : [];
    const setup =
      verified && missing.length && (team.actions || []).includes('open_group_roles')
        ? '<button type="button" class="ws-cmd-agent-action is-primary" data-cmd-group-template-setup="' +
          escapeHtml(missing[0].role_id) +
          '">Set up ' +
          escapeHtml(missing[0].label) +
          '</button>'
        : '';
    const manage = (integration.actions || []).includes('manage_plugins')
      ? '<a class="ws-cmd-nav-btn" href="/plugins">Manage plugins</a>'
      : '';
    return (
      '<section class="ws-cmd-group-template" aria-label="Group template status">' +
      '<p class="ws-cmd-group-template-identity">' +
      '<span class="ws-cmd-group-template-kicker">Template</span> ' +
      '<strong>' +
      escapeHtml(status.template?.name || 'Group template') +
      '</strong>' +
      (provider
        ? ' <span class="ws-cmd-group-template-provider">· ' + escapeHtml(provider) + '</span>'
        : '') +
      '</p>' +
      '<ul class="ws-cmd-group-template-facts">' +
      '<li class="is-ready"><span>Group</span> Created</li>' +
      '<li class="' +
      teamClass +
      '"><span>Coordinator</span> ' +
      escapeHtml(teamCopy) +
      '</li>' +
      '<li class="' +
      integrationClass +
      '"><span>Integration</span> ' +
      escapeHtml(integrationCopy) +
      '</li>' +
      '</ul>' +
      (optional.length || projectRoles.length
        ? '<p class="ws-cmd-group-template-note">' +
          escapeHtml(
            [
              optional.length ? 'Optional: ' + optional.join(', ') : '',
              projectRoles.length ? 'Project-local: ' + projectRoles.join(', ') : ''
            ]
              .filter(Boolean)
              .join(' · ')
          ) +
          '</p>'
        : '') +
      (setup || manage
        ? '<div class="ws-cmd-group-template-actions">' + setup + manage + '</div>'
        : '') +
      '</section>'
    );
  }

  bindGroupTemplateStatus() {
    const button = this.container?.querySelector('[data-cmd-group-template-setup]');
    if (!button) return;
    button.addEventListener('click', async () => {
      const roleId = button.getAttribute('data-cmd-group-template-setup');
      if (!this.roleRoster) await this.loadRoleRoster(true);
      const row = (window.WorkspaceRoleRoster?.rowsFrom(this.roleRoster) || []).find(
        item => item.roleId === roleId
      );
      this.container?.querySelector('[data-cmd-role-roster]')?.scrollIntoView({ block: 'nearest' });
      if (row) this.openRoleCreateModal(roleId, row);
      else this.announceRole('That role is not available on this group right now.');
    });
  }

  // The roster is re-read on every activation rather than cached across them,
  // so a role whose agent was deleted on /agents shows as empty again on the
  // next load (FR42).
  ensureRoleRoster() {
    void this.loadRoleRoster(true).then(async () => {
      // A project linked to a Home, with an empty role, may get that Home's
      // shared assistant instead of a fresh hire (library-setup-staffing). Read
      // only, and only asked of a workspace the roster says belongs to a Home
      // (its group_workspace_id is the Home's, not its own): an ordinary
      // workspace makes no extra request.
      if (this.linkedProjectWithEmptyRoster()) await this.loadSharedAssistantOffer();
      else this.sharedAssistantView = null;
      // The Base actions and the empty team's hire offer depend on this answer.
      if (
        this.active &&
        (!this.agentGroups().agents.length ||
          this.page?.interestBase ||
          this.page?.workspace?.shared_data?.anchor_directory_reference_id)
      )
        this.render();
      else if (this.active) this.mountRoleRoster();
      this.showGroupTemplateLanding();
      // The role form names the template its instructions come from, so it
      // opens once the group's template status has been read (or failed).
      void Promise.resolve(this.groupTemplateStatusPending).then(() => this.applyBootRole());
    });
    void this.loadRoleProviders();
  }

  loadRoleProviders() {
    // Providers seed the Create modal's model choices. Loaded once, and a
    // failure just leaves the picker on "Use Ori default" rather than blocking.
    // Whether Ori has a default model decides whether Create asks for one
    // (hire-asks-for-model); unknown is treated as "it has one", as before.
    if (!this.roleProvidersPending) {
      this.roleProvidersPending = Promise.all([
        fetch('/api/providers')
          .then(response => (response.ok ? response.json() : null))
          .then(data => {
            const providers = Array.isArray(data) ? data : data?.providers;
            if (Array.isArray(providers)) this.roleRosterProviders = providers;
          })
          .catch(() => {}),
        fetch('/api/settings/system-model')
          .then(response => (response.ok ? response.json() : null))
          .then(data => {
            if (typeof data?.configured === 'boolean') this.roleDefaultModelSet = data.configured;
          })
          .catch(() => {})
      ]);
    }
    return this.roleProvidersPending;
  }

  // How a role's Create asks for a model, or null while Ori has a default
  // model (or whether it has one is not known yet). Like the folder card, it
  // offers only providers that are connected and not a local server, and the
  // one chosen becomes Ori's default; with none it says where to add one and
  // the hire goes ahead without (hire-asks-for-model).
  roleCreateModelAsk() {
    if (this.roleDefaultModelSet !== false) return null;
    const providers = (
      Array.isArray(this.roleRosterProviders) ? this.roleRosterProviders : []
    ).filter(
      provider =>
        provider &&
        provider.available !== false &&
        provider.type !== 'local' &&
        Array.isArray(provider.models) &&
        provider.models.length > 0
    );
    if (providers.length) {
      return {
        providers,
        required: true,
        placeholder: ROLE_CREATE_CHOOSE_MODEL,
        note: ROLE_CREATE_ASK_MODEL_NOTE
      };
    }
    return {
      providers: [],
      required: false,
      placeholder: ROLE_CREATE_NO_MODEL,
      note: {
        text: ROLE_CREATE_NO_MODEL_NOTE,
        link: { label: 'Add one in Settings', href: '/settings#system-model' }
      }
    };
  }

  // Create waits for the model a role's Create asks for.
  syncRoleCreateButton() {
    const createButton = document.getElementById('createAgentBtn');
    if (!createButton || !this.roleCreateForm) return;
    createButton.disabled = Boolean(
      this.roleCreateAsksModel && !this.roleCreateForm.modelChosen?.()
    );
  }

  // The group creator lands here after creating or reusing a group from its
  // template, and leaves one notice naming which roles were staffed and which
  // were not. It is shown once, as a toast, after the roster it describes has
  // loaded; its error is kept for the role setup form the landing opens.
  showGroupTemplateLanding() {
    if (this.groupTemplateLandingRead || typeof window === 'undefined') return null;
    const workspaceId = this.workspaceId();
    if (!workspaceId) return null;
    this.groupTemplateLandingRead = true;
    let storage = null;
    try {
      storage = window.sessionStorage;
    } catch (_error) {
      storage = null;
    }
    const notice = consumeGroupTemplateLanding(storage, workspaceId);
    this.groupTemplateLanding = notice;
    if (!notice) return null;
    const toast = window.Toast && window.Toast[notice.tone];
    if (typeof toast === 'function') {
      toast.call(window.Toast, notice.message, { title: notice.title, duration: 9000 });
    }
    return notice;
  }

  // `?role=<id>` asks for one empty role's setup form, once — the group creator
  // lands here this way when a role still needs someone. A role that is already
  // filled, read-only, or unknown opens nothing. The parameter is removed from
  // the address bar either way, so a reload or a shared link never reopens it.
  applyBootRole() {
    if (this._bootRoleApplied) return false;
    const requested = String((this._urlBootState && this._urlBootState.role) || '').trim();
    if (!requested) return false;
    const roster = this.roleRoster;
    if (!roster) return false;
    this._bootRoleApplied = true;
    this.stripRoleURLParam();
    const component = typeof window === 'undefined' ? null : window.WorkspaceRoleRoster;
    const rows = component ? component.rowsFrom(roster) : [];
    const { state } = sanitizeWorkspaceURLState(
      { role: requested },
      { validRoleIds: rows.map(row => row.roleId) }
    );
    const row = rows.find(item => item.roleId === state.role);
    if (!row || row.state === 'filled' || row.readOnly || row.needsClear) return false;
    this.container?.querySelector('[data-cmd-role-roster]')?.scrollIntoView?.({ block: 'nearest' });
    this.openRoleCreateModal(row.roleId, row);
    const landing = this.groupTemplateLanding;
    if (landing && landing.error && landing.roleId === row.roleId) {
      const error = document.getElementById('agentCreateDraftError');
      if (error) {
        error.textContent = landing.error;
        error.hidden = false;
      }
    }
    return true;
  }

  stripRoleURLParam() {
    if (typeof window === 'undefined' || !window.history || !window.location) return;
    const params = new URLSearchParams(String(window.location.search || '').replace(/^\?/, ''));
    if (!params.has('role')) return;
    params.delete('role');
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + (query ? '?' + query : '') + (window.location.hash || '')
    );
  }

  // A program Home's roles carry no `proposed` setup: their instructions come
  // from the template and are applied server-side, never shown or accepted
  // here. Its Create form therefore has no prompt box.
  roleUsesTemplateInstructions(row) {
    const roster = this.roleRoster || {};
    const home = String(roster.group_workspace_id || '');
    return Boolean(
      row &&
      row.scope === 'home' &&
      !row.proposed &&
      home &&
      home === String(roster.workspace_id || '')
    );
  }

  // Installed capabilities drive Map stations, so the catalog has to be loaded
  // before the map can render one — and re-rendered when an install changes it,
  // in place rather than through a page reload (FR-99).
  ensureCapabilityStations() {
    const catalog = typeof window === 'undefined' ? null : window.WorkspaceCapabilities;
    if (!catalog || typeof catalog.load !== 'function') return;

    if (!this.boundCapabilitiesChanged) {
      this.boundCapabilitiesChanged = () => {
        if (this.active) this.render();
      };
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener('ori:capabilities-changed', this.boundCapabilitiesChanged);
      }
    }

    if (this.capabilityCatalogRequested) return;
    this.capabilityCatalogRequested = true;
    void Promise.resolve(catalog.load()).then(() => {
      if (this.active) this.render();
    });
  }

  // Plugin-contributed stations arrive through one generic authenticated
  // catalog. The command view knows no plugin/capability names: it asks the
  // surface host for sanitized station descriptors and re-renders when their
  // catalog changes.
  ensureSurfaceStations() {
    const host = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    if (!host || typeof host.loadCatalog !== 'function') return;

    if (!this.boundWorkspaceSurfacesChanged) {
      this.boundWorkspaceSurfacesChanged = () => {
        if (!this.active) return;
        // Now that the catalog has answered, a dashboard mode held optimistically
        // through boot either resolves or falls back.
        this.settleDashboardViewMode();
        this.render();
      };
      if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
        document.addEventListener(
          'ori:workspace-surfaces-changed',
          this.boundWorkspaceSurfacesChanged
        );
      }
    }

    if (this.workspaceSurfaceCatalogRequested) return;
    this.workspaceSurfaceCatalogRequested = true;
    void Promise.resolve(host.loadCatalog()).then(() => {
      this.settleDashboardViewMode();
      if (this.active) this.render();
    });
  }

  /**
   * Resolve a dashboard view mode that was held while the surface catalog was
   * still loading. A `?mode=dashboard` link on a workspace whose dashboard was
   * deleted lands on Details instead of an empty view.
   */
  settleDashboardViewMode() {
    if (this.viewMode !== 'dashboard' && !isPluginDashboardMode(this.viewMode)) return;
    const settled = this.normalizeCommandViewMode(this.viewMode);
    if (settled === this.viewMode) return;
    this.viewMode = settled;
    this.persistCommandViewMode(settled);
    this.syncURLState({ replace: true });
  }

  /**
   * Publish the normalized view outside the subtree render() replaces.
   *
   * Details-only capability summaries live beside #workspaceCommandView, so
   * they cannot infer whether the command subtree currently contains Details,
   * Map, Tickets, or Dashboard. The body data value is the durable initial/read
   * contract; the event lets an already-rendered controller converge without
   * polling. Workspace Command never names an individual capability here.
   */
  publishWorkspaceViewMode() {
    if (typeof document === 'undefined' || !document.body) return;
    const mode = this.normalizeCommandViewMode(this.viewMode);
    const dataset = document.body.dataset;
    if (!dataset) return;
    const previous = dataset.workspaceViewMode || '';
    dataset.workspaceViewMode = mode;
    // The HQ's Details page hides the feature mounts above the Command view
    // (PRD 766 FR13). The server marks a known HQ before the first paint; once
    // the workspace has loaded, this keeps the mark right for the view mode.
    if (this.page && this.page.workspace && this.page.workspace.id) {
      const hqDetails = this.isPersonalHQ() && mode === 'details';
      if (hqDetails) dataset.hqDetails = '1';
      else delete dataset.hqDetails;
    }
    if (previous === mode || typeof document.dispatchEvent !== 'function') return;
    if (typeof CustomEvent !== 'function') return;
    document.dispatchEvent(
      new CustomEvent(WORKSPACE_VIEW_MODE_EVENT, {
        detail: { mode }
      })
    );
  }

  // ---------- the task-run show on the Operations map (task-run-show §4.5) ----------

  // A group's map is the scoped Workspace Map, which already shows its units
  // working from the shared activity feed; this layer is for a workspace's own
  // units.
  mapActivityLayer() {
    if (!this.mapActivity) {
      this.mapActivity = new OperationsMapActivity({
        root: () =>
          this.active && this.viewMode === 'map' && this.container && !this.isGroupWorkspace()
            ? this.container.querySelector('.ws-cmd-opmap')
            : null,
        workspaceId: () => this.workspaceId(),
        workspaceName: () =>
          String((this.page && this.page.workspace && this.page.workspace.name) || ''),
        onOpenResult: payload => this.followMapParcel(payload && payload.parcel),
        // The Commander narrates its tickets in its balloon on this map
        // (commander-map.js), never in a plain bubble.
        commanderSpeaks: () => true
      });
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        // Parcels are placed from measured unit positions.
        window.addEventListener('resize', () => this.mapActivity.paint());
      }
    }
    return this.mapActivity;
  }

  // Where a result card's primary action goes from this page: the task's
  // result or the Daily Brief station,
  // which is where a brief is read.
  followMapParcel(parcel) {
    if (!parcel) return;
    const page = this.page || {};
    if (parcel.kind === 'task' && parcel.ref_id && typeof page.showTaskResult === 'function') {
      page.showTaskResult(parcel.ref_id);
      return;
    }
    if (typeof window === 'undefined') return;
    if (parcel.kind === 'daily_brief') {
      // On My HQ the station is right here; anywhere else, go to it.
      if (this.isPersonalHQ()) this.openDailyBriefPanel(null);
      else void this.goToDailyBriefStation();
    }
  }

  // Navigates to the Daily Brief station of the Personal HQ this installation
  // has now. A brief's card can outlive its workspace being the HQ, so the
  // destination is read rather than assumed; with no HQ it is Home.
  async goToDailyBriefStation() {
    let target = '/';
    try {
      const response = await fetch('/api/personal-hq/status', {
        headers: { Accept: 'application/json' }
      });
      if (response && response.ok) {
        const status = (await response.json())?.status;
        target = dailyBriefStationLink(status?.workspace?.folder_slug) || '/';
      }
    } catch {
      /* Home is the fallback */
    }
    window.location.href = target;
  }

  /** The page forwards every realtime event it receives (FR30: no second stream). */
  handleActivityEvent(event) {
    this.noteMemoryStationActivity(event);
    if (this.isGroupWorkspace()) return false;
    return this.mapActivityLayer().handleRealtimeEvent(event);
  }

  // announceMapRendered tells whoever draws over the map (the Commander's
  // balloon) that the Map tab was rebuilt, so it can attach again.
  announceMapRendered() {
    if (typeof document === 'undefined' || typeof CustomEvent !== 'function') return;
    document.dispatchEvent?.(
      new CustomEvent('ori:workspace-map-rendered', {
        detail: { workspaceId: this.workspaceId() }
      })
    );
  }

  paintMapActivity() {
    if (this.isGroupWorkspace()) return;
    const layer = this.mapActivityLayer();
    layer.paint();
    if (this.mapActivityLoadedFor !== this.workspaceId()) {
      this.mapActivityLoadedFor = this.workspaceId();
      void layer.loadParcels();
    }
  }

  /** Re-render if active — called by the page after its data loads/refreshes. */
  refresh() {
    if (this.active) this.render();
    else if (this.statModalSection) this.renderStatModalBody();
    // Data may not have been ready the first time activate() ran; retry once
    // page.tasks/agents are actually populated (FR90: refresh restores from URL).
    this.applyBootURLState();
    void this.consumeUpdateArrival();
    void this.consumeSuggestedTicketArrival();
  }

  // ---------- URL / history restoration (group 6) ----------
  //
  // Canonical params: mode, panel, task, agent, run (FR80). URL wins over the
  // localStorage view-mode preference (FR85, applied in the constructor).
  // Meaningful transitions (mode/drawer/task/agent/run changes) push or
  // replace history; presentational changes (scroll, tray collapse) never
  // touch the URL and are instead captured into history.state (FR86-FR87).

  /** Build the validation context sanitizeWorkspaceURLState needs (FR91). */
  urlStateContext() {
    const page = this.page || {};
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    const validTaskIds = tasks.map(t => String(t?.id || '')).filter(Boolean);
    const backlogItems = Array.isArray(page.backlogItems) ? page.backlogItems : [];
    const validBacklogIds = backlogItems
      .map(it => String((it && (it.task || it).id) || ''))
      .filter(Boolean);
    let validAgentKeys = [];
    try {
      validAgentKeys = this.agentGroups().agents.map(g => this.normalizeAgentKey(g.key || g.name));
    } catch (_error) {
      validAgentKeys = [];
    }
    return { validTaskIds, validAgentKeys, validRunTaskIds: validTaskIds, validBacklogIds };
  }

  /**
   * Apply the URL state captured at construction, once page data exists to
   * sanitize against. Idempotent — safe to call from both activate() and
   * refresh(); only the first call with usable context takes effect.
   *
   * WorkspaceCommandView is constructed synchronously right after the page
   * kicks off its (async) initial data load, so `page.tasks`/agent groups are
   * still empty on the very first call — merely checking `Array.isArray` is
   * not enough to tell "no data yet" apart from "genuinely zero tasks." If the
   * boot URL names a task/agent/run but the currently-known valid set is
   * completely empty, treat that as "not loaded yet" and retry on the next
   * refresh() (which the page calls once real data arrives), bounded so a
   * truly stale link still eventually gets dropped per FR91.
   */
  /**
   * Switches to the Tickets view when the URL carries `?ticket=<stable id>`
   * (tasks/prd-workspace-ticket-management.md FR-83, FR-84).
   *
   * Tickets is not the default view mode, so a deep link that only told the
   * module which ticket to show would be a silent no-op — the surface it
   * renders into is hidden. Switching the view is what makes the link
   * actually land somewhere.
   *
   * The ticket module itself reads the same parameter and opens detail once
   * its surface is mounted.
   */
  applyTicketDeepLink() {
    if (this._ticketDeepLinkApplied || typeof window === 'undefined') return;
    let params;
    try {
      params = new URLSearchParams(window.location.search);
    } catch {
      return;
    }
    // Either shape opens the destination: `?ticket=<id>` for one ticket,
    // `?tickets=<state>` for a filtered list behind a count.
    if (!params.get('ticket') && !params.get('tickets')) return;

    this._ticketDeepLinkApplied = true;
    this.setCommandViewMode('tickets', { focus: false });
  }

  /**
   * Opens the Tickets destination filtered to one canonical state (FR-65,
   * FR-80, FR-81).
   *
   * This is what a count shortcut does: a panel that shows "Backlog 3" hands
   * the user the three tickets behind the number, in the surface where they
   * are actually managed — rather than being a third place to manage them.
   */
  openTicketsFiltered(state) {
    const tickets = typeof window === 'undefined' ? null : window.WorkspaceHubTickets;
    // Set the owning filter before the mode push: one user door, one entry.
    tickets?.setFilterState?.(state);
    this.setCommandViewMode('tickets', { focus: false });
  }

  /**
   * The Goal card's "View in Tickets". The list must hold every ticket the card
   * counted, and only this workspace's, so the other filters left from an
   * earlier visit go. The link leaves the page with the card, so focus moves to the Backlog filter.
   */
  openWaitingSuggestions() {
    // Opened from the Map, the goal window must not be waiting there after.
    this.activeMapWindow = '';
    window.WorkspaceHubTickets?.clearOtherFilters?.();
    this.openTicketsFiltered('backlog');
    document
      .querySelector('#hubTicketsFilters [data-ticket-state-filter="backlog"]')
      ?.focus({ preventScroll: true });
  }

  /**
   * Opens a station's panel when the URL carries `?station=<key>`, then takes
   * the parameter off the address bar so a reload does not reopen it.
   *
   * Which stations a workspace has (the Daily Brief only on the designated
   * Personal HQ, Memory on every workspace) is known only once the workspace
   * has loaded, so this waits for it; refresh() calls again when the data
   * arrives. A key this workspace has no station for is dropped without
   * opening anything.
   */
  applyStationDeepLink() {
    if (!this._bootStation || typeof window === 'undefined') return;
    const workspace = this.page && this.page.workspace;
    if (!workspace || !workspace.id) return;
    const station = this._bootStation;
    this._bootStation = '';
    if (station === NOTES_STATION && this.isPersonalHQ()) {
      window.location.replace(MY_NOTES_URL);
      return;
    }
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('station')) {
        url.searchParams.delete('station');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      }
    } catch {
      /* the panel still opens; only the address bar keeps the parameter */
    }
    // A direct link has no opener: each station's action falls back to its
    // own building, so closing the panel lands there. A key this workspace
    // has no station for dispatches nothing.
    if (station === 'notes-setup' && this.isPersonalHQ()) {
      if (this.firstVisit) this.firstVisit.entryChecked = true;
      void this.openNotesStation();
    } else this.runHQStationAction(station, null);
  }

  applyBootURLState() {
    this.applyTicketDeepLink();
    if (this._urlStateApplied || !this._urlBootState) {
      this._urlSyncEnabled = true;
      this.applyStationDeepLink();
      return;
    }
    const page = this.page || {};
    if (!Array.isArray(page.tasks)) return;

    const context = this.urlStateContext();
    const boot = this._urlBootState;
    const bootWantsBacklogTask = Boolean(boot.task) && boot.panel === 'backlog';
    const bootWantsTicket = Boolean(boot.task) && boot.panel === 'tasks';
    const dataLooksUnready =
      (bootWantsTicket && context.validTaskIds.length === 0) ||
      (bootWantsBacklogTask && context.validBacklogIds.length === 0) ||
      (boot.agent && context.validAgentKeys.length === 0) ||
      (boot.run && (context.validRunTaskIds || context.validTaskIds).length === 0);
    this._bootApplyAttempts = (this._bootApplyAttempts || 0) + 1;
    const MAX_BOOT_ATTEMPTS = 20;
    if (dataLooksUnready && this._bootApplyAttempts < MAX_BOOT_ATTEMPTS) return;

    // `role` is validated against the role roster, which loads separately;
    // applyBootRole owns it, so it is neither applied nor reported stale here.
    const { state, dropped } = sanitizeWorkspaceURLState({ ...boot, role: '' }, context);
    this._urlStateApplied = true;

    if (dropped.length && typeof window !== 'undefined' && window.Toast) {
      window.Toast.info('Some link details were out of date and were ignored.');
    }

    // normalizeCommandViewMode, not the raw resolution: `?mode=dashboard` on a
    // workspace with no dashboard must land on Details rather than an empty view.
    const effectiveMode = this.normalizeCommandViewMode(
      resolveEffectiveMode(state.mode, this.viewMode, this.viewMode)
    );
    if (effectiveMode !== this.viewMode) {
      this.viewMode = effectiveMode;
      this.persistCommandViewMode(effectiveMode);
    }
    if (state.agent) {
      this.selectedAgentKey = state.agent;
      this.agentSelectionInitialized = true;
      if (effectiveMode === 'details') this.teamExpanded = true;
      this.persistAgentKey(state.agent);
    }
    if (state.panel === 'settings') {
      // Held until after render() below: the Manager Settings modal mounts the
      // shared config surface into the container, and opening it here would
      // mount into markup that render() is about to replace.
      this._pendingSettingsPanel = true;
    } else if (state.panel === 'tasks') {
      // An older link to the task drawer lands on the board, on that ticket.
      this._pendingTicketsView = { ticketId: state.task || '' };
    } else if (state.panel === 'backlog') {
      // Global Workspace Map deep link (FR59): opens the shared Backlog
      // drawer, never mutates/promotes/deletes directly.
      this.backlogDrawerOpen = true;
      if (state.task) this.backlogDrawerSelectedId = state.task;
    }
    if (state.run) this.trackAndShowTray(state.run);

    this._urlSyncEnabled = true;
    this.render();
    if (this._pendingTicketsView) {
      const { ticketId } = this._pendingTicketsView;
      this._pendingTicketsView = null;
      this.openTicketsView(ticketId);
    }
    if (this.backlogDrawerOpen) {
      const el = this.ensureBacklogDrawer();
      if (el) {
        el.hidden = false;
        this.renderBacklogDrawerBody();
      }
    }
    if (this._pendingSettingsPanel) {
      this._pendingSettingsPanel = false;
      // Opened after render() so the shared config surface mounts into the
      // container that actually survives.
      this.openStatModal('settings', null);
    }
    // Normalize the URL to the sanitized state without adding a history entry.
    this.syncURLState({ replace: true });
    this.applyStationDeepLink();
  }

  /** Current URL-relevant state derived from live view state. */
  currentURLState() {
    return {
      // 'details' is the historical default; omit it so a details-mode URL
      // stays clean (no ?mode=details noise) and only an explicit `map` or
      // `dashboard` needs to survive reload/sharing.
      mode:
        ['map', 'files', 'dashboard'].includes(this.viewMode) ||
        isPluginDashboardMode(this.viewMode)
          ? this.viewMode
          : null,
      // `settings` is last: it names an open modal, so a drawer underneath it
      // still owns the URL. It is reported at all so that the Plans page's
      // "Open Workspace Settings" link survives a reload instead of
      // normalizing itself away the moment it arrives.
      panel: this.backlogDrawerOpen
        ? 'backlog'
        : this.statModalSection === 'settings'
          ? 'settings'
          : '',
      task: this.backlogDrawerOpen ? this.backlogDrawerSelectedId : '',
      agent: this.selectedAgentKey || '',
      run:
        this.execController && typeof this.execController.getSelectedTaskId === 'function'
          ? this.execController.getSelectedTaskId()
          : ''
    };
  }

  /** Best-effort selector for the last meaningfully focused control (FR89). */
  currentFocusSelector() {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!active || typeof active.getAttribute !== 'function') return null;
    for (const attr of [
      'data-cmd-map-select-agent',
      'data-cmd-open-tickets',
      'data-cmd-backlog-select',
      'data-cmd-open-backlog-drawer'
    ]) {
      const value = active.getAttribute(attr);
      if (value) return '[' + attr + '="' + value.replace(/"/g, '\\"') + '"]';
    }
    return null;
  }

  /** Snapshot scroll/focus into the CURRENT history entry before navigating away (FR89). */
  captureHistoryPresentationState() {
    if (typeof window === 'undefined' || !window.history) return;
    const current = window.history.state || {};
    window.history.replaceState(
      {
        ...current,
        focusSelector: this.currentFocusSelector() || current.focusSelector || null,
        trayCollapsed: this.trayCollapsed
      },
      '',
      window.location.href
    );
  }

  /** Canonical Ticket IDs/filters come from their existing owning controller. */
  currentTicketURLState() {
    if (this.viewMode !== 'tickets' || typeof window === 'undefined') return {};
    const owned = window.WorkspaceHubTickets?.getPresentationState?.();
    if (owned) return owned;
    const incoming = readTicketURLState(window.location?.search || '');
    return incoming.ticket || incoming.tickets ? incoming : { tickets: 'all' };
  }

  /** One shared history entry; normalization replaces, genuine navigation pushes. */
  syncURLState({ replace = false } = {}) {
    if (
      !this._urlSyncEnabled ||
      (this._restoringHistory && !replace) ||
      typeof window === 'undefined' ||
      !window.history
    )
      return;
    const nextState = this.currentURLState();
    let ticketState = this.currentTicketURLState();
    if (this.viewMode === 'tickets') this._ticketDeepLinkApplied = true;
    const incoming = readTicketURLState(window.location.search || '');
    // Initial legacy normalization must not consume another owner's arrival
    // before the canonical Tickets surface has initialized.
    if (replace && !this._ticketDeepLinkApplied && (incoming.ticket || incoming.tickets))
      ticketState = incoming;
    if (
      urlStatesEqual(nextState, this._lastSyncedURLState) &&
      ticketURLStatesEqual(ticketState, this._lastSyncedTicketURLState)
    )
      return;
    const url = buildWorkspaceURL(
      window.location.pathname,
      nextState,
      writeTicketURLState(window.location.search || '', ticketState),
      window.location.hash || ''
    );
    // Nothing to rewrite if the target URL already matches the address bar —
    // avoids an unnecessary history.replaceState on an already-clean URL.
    const currentUrl =
      window.location.pathname + (window.location.search || '') + (window.location.hash || '');
    if (url === currentUrl) {
      this._lastSyncedURLState = nextState;
      this._lastSyncedTicketURLState = ticketState;
      return;
    }
    if (!replace) this.captureHistoryPresentationState();
    const historyEntryState = replace
      ? { ...(window.history.state || {}) }
      : { drawerScroll: 0, focusSelector: null, trayCollapsed: this.trayCollapsed };
    if (this.page?.baseVisit?.origin) {
      historyEntryState.baseVisit = {
        target: this.workspaceId(),
        origin: this.page.baseVisit.origin,
        mode: this.viewMode
      };
    }
    if (replace) window.history.replaceState(historyEntryState, '', url);
    else window.history.pushState(historyEntryState, '', url);
    this._lastSyncedURLState = nextState;
    this._lastSyncedTicketURLState = ticketState;
  }

  /** Restore view state from Back/Forward navigation (FR88-FR89). */
  handlePopState(event) {
    if (!this._urlSyncEnabled) return;
    const wasRestoring = this._restoringHistory;
    this._restoringHistory = true;
    try {
      const ticketState = readTicketURLState(window.location.search);
      this._lastSyncedTicketURLState = ticketState;
      const context = this.urlStateContext();
      const { state } = sanitizeWorkspaceURLState(
        parseWorkspaceURLState(window.location.search),
        context
      );
      this._lastSyncedURLState = state;

      // A clean workspace URL is the canonical Details history entry. Initial
      // boot may honor the saved preference, but popstate describes a concrete
      // entry the user is returning to: resolving an absent mode through the
      // current/persisted Map value made Back remove ?mode=map while leaving the
      // rendered Map active.
      const effectiveMode =
        ticketState.ticket || ticketState.tickets
          ? 'tickets'
          : this.normalizeCommandViewMode(resolveEffectiveMode(state.mode, null, 'details'));
      if (
        (effectiveMode !== 'map' || (state.agent && state.agent !== this.selectedAgentKey)) &&
        this.capabilityInspector?.open
      ) {
        this.resetCapabilityInspector();
      }
      if (this.loadoutAddOpen) this.resetLoadoutPicker();
      this.viewMode = effectiveMode;
      if (state.agent) {
        this.selectedAgentKey = state.agent;
        this.agentSelectionInitialized = true;
      }
      const historyState = (event && event.state) || {};
      this.trayCollapsed = Boolean(historyState.trayCollapsed);
      if (state.run) this.trackAndShowTray(state.run);
      if (effectiveMode === 'tickets') {
        this._ticketDeepLinkApplied = true;
        const owner = window.WorkspaceHubTickets;
        if (owner?.getPresentationState?.()) {
          void Promise.resolve(owner.applyPresentationState?.(ticketState)).catch(error =>
            console.warn('Ticket history restore failed:', error)
          );
        } else owner?.init?.();
      }
      this.render();
      if (state.panel === 'tasks') this.openTicketsView(state.task || '');
      if (
        historyState.focusSelector &&
        this.container &&
        typeof this.container.querySelector === 'function'
      ) {
        const target = this.container.querySelector(historyState.focusSelector);
        if (target && typeof target.focus === 'function') target.focus({ preventScroll: true });
      }
      if (state.panel === 'tasks') this.syncURLState({ replace: true });
      this._lastSyncedTicketURLState = readTicketURLState(window.location.search);
    } finally {
      this._restoringHistory = wasRestoring;
    }
  }

  /** A safe, same-origin `Open Full Task` href carrying a validated return target (FR92). */
  taskHrefWithReturn(taskId) {
    const workspaceSlug = this.workspaceSlug();
    const base = workspacePageURL(workspaceSlug, ['task', taskId]);
    let returnTarget = buildReturnTarget(workspaceSlug, this.currentURLState());
    if (returnTarget && this.viewMode === 'tickets') {
      const [pathname, search = ''] = returnTarget.split('?');
      const query = writeTicketURLState(search, this.currentTicketURLState());
      returnTarget = pathname + (query ? '?' + query : '');
    }
    return returnTarget ? base + '?return=' + encodeURIComponent(returnTarget) : base;
  }

  handleGlobalKeydown(event) {
    this.noteRailKeyboard(event);
    if (!this.active || !event || event.key !== 'Escape') return;
    if (this.statModalSection || this.identityEditMode || this.workspacePanels?.kind) return;
    if (this.backlogDrawerOpen) {
      this.closeBacklogDrawer();
      return;
    }
    // Collapse (not close) an expanded tray on Escape — collapsing is
    // reversible and never stops monitoring, unlike closing (FR52, FR123).
    if (this.trayOpen && !this.trayCollapsed) {
      this.toggleTrayCollapsed();
      return;
    }
    if (this.loadoutAddOpen) {
      this.closeLoadoutPicker();
      return;
    }
    if (
      this.viewMode === 'map' &&
      this.activeMapWindow === 'inspector' &&
      this.capabilityInspector?.open
    ) {
      this.closeCapabilityInspector();
      return;
    }
    if (this.viewMode === 'map' && this.activeMapWindow) {
      this.resetCapabilityInspector();
      this.activeMapWindow = '';
      this.render();
      return;
    }
    if (this.viewMode === 'map' && this.mapInventoryOpen) {
      this.mapInventoryOpen = false;
      this.render();
      return;
    }
    // The Map's first-visit hint is the quietest thing here: it goes last. (A
    // tip that is open takes Escape before this handler ever runs.)
    if (this.viewMode === 'map' && this.closeHQMapHint()) return;
    if (!this.activeRailSection) return;
    const closed = this.activeRailSection;
    // Escape is page-wide. Only when the keyboard was inside the rail does
    // focus belong on the row that just closed; otherwise leave it alone.
    const rail = this.container && this.container.querySelector('.ws-cmd-rail');
    const focused = typeof document === 'undefined' ? null : document.activeElement;
    const focusWasInRail = Boolean(
      rail && focused && typeof rail.contains === 'function' && rail.contains(focused)
    );
    this.activeRailSection = '';
    // Closing is a decision: the default must not reopen a section behind it.
    this.railSectionSettled = true;
    this.render();
    if (focusWasInRail) this.focusRailControl('data-cmd-manage-section', closed);
  }

  computeStats() {
    const page = this.page || {};
    const ws = page.workspace || {};
    let agents = 0;
    try {
      agents = (page.buildAgentGroups() || []).filter(
        g => g.isWorkspaceAgent && !g.isUnassigned
      ).length;
    } catch (err) {
      agents = Array.isArray(ws.agent_instances) ? ws.agent_instances.length : 0;
    }
    // The work count is not a stat here: it comes from the server's per-state
    // ticket counts, never from the browser's task list (see workTileHTML).
    const mcp = Array.isArray(ws.mcp_bindings) ? ws.mcp_bindings.length : 0;
    const skills = Array.isArray(ws.skill_bindings) ? ws.skill_bindings.length : 0;
    // "Tools" groups the capability providers (MCP + Skills + Plugins). Plugins install
    // themselves as MCP/skill bindings, so they are already reflected in this count.
    return { agents, mcp, skills, tools: mcp + skills };
  }

  opsModeLabel() {
    const ws = (this.page && this.page.workspace) || {};
    const settings = ws.workspace_settings || {};
    const mode = String((settings.workflow && settings.workflow.mode) || '').toLowerCase();
    switch (mode) {
      case 'guided':
        return 'Guided';
      case 'direct':
        return 'Direct';
      case 'plan_then_execute':
        return 'Autonomous';
      case '':
        return '';
      default:
        return mode.charAt(0).toUpperCase() + mode.slice(1);
    }
  }

  missionSummary() {
    const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
    if (mission && typeof mission.getSummary === 'function') {
      try {
        return mission.getSummary() || {};
      } catch (err) {
        return {};
      }
    }
    return {};
  }

  commandSubtitle(mode) {
    const workflow = mode ? 'Workflow · ' + mode : '';
    const mission = this.missionSummary();
    const missionLabel = mission && mission.label ? 'Goal · ' + mission.label : '';
    return [workflow, missionLabel].filter(Boolean).join(' · ');
  }

  workspaceId() {
    const page = this.page || {};
    return String(page.workspaceId || (page.workspace && page.workspace.id) || '').trim();
  }

  workspaceSlug() {
    const page = this.page || {};
    return String(
      page.workspaceSlug || (page.workspace && page.workspace.folder_slug) || page.workspaceId || ''
    ).trim();
  }

  workspaceTags() {
    const page = this.page || {};
    if (typeof page.getWorkspaceTags === 'function') {
      try {
        return page.getWorkspaceTags();
      } catch (err) {
        return [];
      }
    }
    const ws = page.workspace || {};
    return Array.isArray(ws.tags)
      ? ws.tags.map(tag => String(tag || '').trim()).filter(Boolean)
      : [];
  }

  workflowHref() {
    const page = this.page || {};
    if (
      typeof page.collectWorkspaceWorkflowReferences === 'function' &&
      typeof page.buildBehaviorStudioHref === 'function'
    ) {
      try {
        const refs = page.collectWorkspaceWorkflowReferences();
        if (Array.isArray(refs) && refs.length === 1) {
          return page.buildBehaviorStudioHref(refs[0].templateId);
        }
      } catch (err) {
        return '/workflows';
      }
    }
    return '/workflows';
  }

  workspaceRoute(suffix = '') {
    const slug = this.workspaceSlug();
    return slug ? workspaceRootURL(slug) + suffix : '#';
  }

  // The group this workspace sits in, as the page resolved it from its tree
  // read. Null until then, and for a descriptor resolved for another workspace.
  parentGroupNav() {
    const group = this.page && this.page.parentGroup;
    const workspaceId = this.workspaceId();
    const slug = String((group && group.slug) || '').trim();
    if (!group || !slug || !workspaceId) return null;
    if (group.workspaceId !== workspaceId || group.id === workspaceId) return null;
    const name = String(group.name || '').trim() || slug;
    if (group.base) {
      return {
        base: true,
        name,
        href: baseURL(group, parentPlace(this.page.baseVisit, group)),
        title: 'Open the Base ' + name
      };
    }
    // The group's own root route: none of this page's query, task, or hash.
    return { name, href: workspaceRootURL(slug), title: 'Open the group ' + name };
  }

  // One level up, right after Home. A real link, so Back, new-tab, and
  // keyboard activation behave natively; the visible name may be cut short
  // by CSS, but the link's text and title keep all of it.
  parentGroupLinkHTML() {
    const group = this.parentGroupNav();
    if (!group) return '';
    if (group.base) {
      const href = escapeHtml(group.href);
      const project = escapeHtml(this.page.workspace?.name || this.page.workspaceSlug);
      const via = (this.page.parentGroup.via || [])
        .map(
          row =>
            `<span aria-hidden="true">›</span><a class="ws-cmd-nav-btn ws-cmd-nav-parent" data-map-member="${escapeHtml(row.id)}" href="${escapeHtml(workspaceRootURL(row.slug))}"><span class="ws-cmd-nav-parent-name">${escapeHtml(row.name)}</span></a>`
        )
        .join('');
      return `<span data-base-path>
        <span aria-hidden="true">›</span>
        <a class="ws-cmd-nav-btn ws-cmd-nav-parent" data-cmd-parent-group data-base-return href="${href}" title="${escapeHtml(group.title)}"><span class="ws-cmd-nav-parent-name">${escapeHtml(group.name)}</span></a>${via}
        <span aria-hidden="true">›</span>
        <span aria-current="page" title="${project}">${project}</span>
        <a class="ws-cmd-nav-btn" data-base-return data-back-to-base href="${href}">Back to Base</a></span>`;
    }
    return (
      '<a class="ws-cmd-nav-btn ws-cmd-nav-parent" data-cmd-parent-group href="' +
      escapeHtml(group.href) +
      '" title="' +
      escapeHtml(group.title) +
      '"><span class="ws-cmd-nav-parent-arrow" aria-hidden="true">←</span>' +
      '<span class="ws-cmd-nav-parent-label">Group: <span class="ws-cmd-nav-parent-name">' +
      escapeHtml(group.name) +
      '</span></span></a>'
    );
  }

  // A song card can fill a phone before Command starts. Keep the same
  // links above the card, leaving the project action in Command's toolbar.
  placeProjectPath(nav) {
    const top = this.projectPath;
    if (!top || !nav) return nav;
    const path = nav.querySelector('[data-base-path]');
    if (path && nav !== top) {
      top.replaceChildren(nav.querySelector('[data-cmd-nav-home]'), path);
    } else if (!path && nav === top) {
      nav = this.container.querySelector('.ws-cmd-nav');
      nav?.prepend(...top.childNodes);
    } else if (!path) {
      top.replaceChildren();
    }
    top.hidden = !path;
    return path ? top : nav;
  }

  // Called by the page when its parent group changes. Patches just that link
  // in the rendered header, so the selected mode and any mounted surface stay
  // as they are; a full render reads the same state through commandBarHTML.
  syncParentGroupLink() {
    const nav =
      this.projectPath && !this.projectPath.hidden
        ? this.projectPath
        : this.container?.querySelector?.('.ws-cmd-nav');
    if (!nav) return;
    const existing = nav.querySelector('[data-cmd-parent-group]');
    const group = this.parentGroupNav();
    nav.querySelector('[data-cmd-nav-home]')?.setAttribute?.('href', this.homeNavURL());
    if (
      existing &&
      group &&
      existing.getAttribute('href') === group.href &&
      existing.getAttribute('title') === group.title
    )
      return;
    const hadFocus =
      Boolean(existing) && typeof document !== 'undefined' && document.activeElement === existing;
    const backFocused = Boolean(
      existing && document.activeElement?.hasAttribute?.('data-back-to-base')
    );
    (existing?.closest?.('[data-base-path]') || existing)?.remove();
    if (group)
      nav
        .querySelector('[data-cmd-nav-home]')
        ?.insertAdjacentHTML('afterend', this.parentGroupLinkHTML());
    const activeNav = this.placeProjectPath(nav);
    if (hadFocus || backFocused) this.restoreParentGroupFocus(activeNav, backFocused);
  }

  homeNavURL() {
    return this.parentGroupNav()?.base ||
      isBase(this.page?.membersPanel?.group) ||
      isBase(this.page?.currentDestination)
      ? '/?view=map'
      : '/';
  }

  // Focus follows the link to its replacement, or to Home when it is gone.
  // Only ever called when the link itself had focus, so it never steals it.
  restoreParentGroupFocus(root, back = false) {
    const target =
      (back && root?.querySelector?.('[data-back-to-base]')) ||
      root?.querySelector?.('[data-cmd-parent-group]') ||
      root?.querySelector?.('[data-cmd-nav-home]');
    target?.focus?.({ preventScroll: true });
  }

  hasAttentionTasks() {
    const page = this.page || {};
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    return tasks.some(task => taskMatchesFilter(task, FILTER.NEEDS_ATTENTION));
  }

  statBoxHTML(value, label, sectionKey, ariaLabel, extraClass = '') {
    const className = ('ws-cmd-stat ' + String(extraClass || '')).trim();
    return (
      '<button type="button" class="' +
      escapeHtml(className) +
      '" data-cmd-section="' +
      escapeHtml(sectionKey) +
      '" aria-label="' +
      escapeHtml(ariaLabel) +
      '"><div class="ws-v">' +
      escapeHtml(value) +
      '</div><div class="ws-l">' +
      escapeHtml(label) +
      '</div></button>'
    );
  }

  commandViewSwitchHTML() {
    return workspaceNavigationHTML({
      mode: this.viewMode,
      dashboard: this.hasCustomDashboard(),
      pluginDashboards: this.pluginDashboardEntries().map(({ mode, label }) => ({ mode, label })),
      ticketCount: TicketCounts.isKnown(this.currentTicketCounts())
        ? TicketCounts.openCount(this.currentTicketCounts())
        : '—',
      ticketDescription:
        TicketCounts.describe(this.currentTicketCounts()) || 'Ticket counts unavailable',
      ticketAlert: this.hasAttentionTasks()
    });
  }

  // quiet (the Map tab) says nothing while the folder is where it should be;
  // a missing folder is said everywhere, with its Relink.
  anchorDetailsHTML({ quiet = false } = {}) {
    const ws = this.page?.workspace || {};
    const anchor = anchorFolder(ws);
    if (!anchor || (quiet && !anchor.missing)) return '';
    return (
      '<div class="ws-cmd-anchor-details">' +
      '<div>Anchored to ' +
      escapeHtml(shortenWorkspacePath(anchor.path, ws)) +
      '</div>' +
      '<small>Ori’s notes and settings: ' +
      escapeHtml(shortenWorkspacePath(ws.sidecar_path, ws)) +
      '</small>' +
      (anchor.missing
        ? '<div class="workspace-anchor-missing" role="status">Folder not found · Ori can’t find this folder on this machine. ' +
          '<button type="button" class="ws-cmd-mini-btn" data-cmd-relink-anchor="' +
          escapeHtml(anchor.id) +
          '">Relink</button></div>'
        : '') +
      '</div>'
    );
  }

  projectOpenActionHTML() {
    const page = this.page || {};
    if (typeof page.hasProjectEntry !== 'function' || !page.hasProjectEntry()) return '';

    const busy = page.projectOpenBusy === true;
    return (
      '<button type="button" class="ws-cmd-nav-btn" data-cmd-open-project ' +
      'aria-label="Open project using the system default application" aria-busy="' +
      (busy ? 'true' : 'false') +
      '"' +
      (busy ? ' disabled' : '') +
      '>' +
      (busy ? 'Opening Project...' : 'Open Project') +
      '</button>'
    );
  }

  isGroupWorkspace() {
    const ws = (this.page && this.page.workspace) || {};
    return (
      String(ws.kind || '')
        .trim()
        .toLowerCase() === 'group'
    );
  }

  // Single source of HQ-ness for the view (FR8): reads the workspace payload's
  // designation field rather than correlating window.OriHQEmailSetup.isHQ,
  // which only reflects one HQ feature (email) and only after it loads.
  isPersonalHQ() {
    const ws = (this.page && this.page.workspace) || {};
    return (
      String(ws.designation || '')
        .trim()
        .toLowerCase() === 'personal_hq'
    );
  }

  hexToRgba(hex, alpha) {
    if (!hex || typeof hex !== 'string') return '';
    const cleaned = hex.replace('#', '').trim();
    if (cleaned.length !== 6) return '';
    const r = parseInt(cleaned.slice(0, 2), 16);
    const g = parseInt(cleaned.slice(2, 4), 16);
    const b = parseInt(cleaned.slice(4, 6), 16);
    if ([r, g, b].some(Number.isNaN)) return '';
    return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')';
  }

  groupColor(ws) {
    // The detail workspace object carries no color; the tree node loaded by the
    // members panel is the reliable source. Fall back to any color on ws.
    const panelGroup = this.page && this.page.membersPanel && this.page.membersPanel.group;
    const fromPanel = panelGroup ? panelGroup.color : '';
    return String(fromPanel || (ws && ws.color) || '').trim();
  }

  groupAccentStyle(ws) {
    if (!this.isGroupWorkspace()) return '';
    const color = this.groupColor(ws);
    if (!color) return '';
    const soft = this.hexToRgba(color, 0.14);
    const line = this.hexToRgba(color, 0.5);
    const vars = ['--ws-group-accent: ' + color];
    if (soft) vars.push('--ws-group-accent-soft: ' + soft);
    if (line) vars.push('--ws-group-accent-line: ' + line);
    return ' style="' + escapeHtml(vars.join('; ')) + '"';
  }

  // "How this was set up": for a workspace the Personal Assistant built in
  // conversation, who built it and when, what the user asked for, and the
  // reason behind each choice. Read-only; it records what happened and
  // controls nothing.
  buildSummaryHTML(ws) {
    const summary = ws && ws.build_summary;
    if (!summary || typeof summary !== 'object') return '';
    const assistant = String(summary.assistant_name || '').trim() || 'Your assistant';
    const when = summary.created_at ? new Date(summary.created_at) : null;
    const date =
      when && !Number.isNaN(when.getTime())
        ? when.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
        : '';
    const request = String(summary.user_request || '').trim();
    const sections = {
      blueprint: 'Blueprint',
      details: 'Details',
      team: 'Team',
      placement: 'Placement',
      folder: 'Folder',
      link: 'Link'
    };
    const decisions = (Array.isArray(summary.decisions) ? summary.decisions : [])
      .filter(decision => decision && String(decision.text || '').trim())
      .slice(0, 8);
    return (
      '<details class="ws-cmd-build-summary"' +
      (this.buildSummaryOpen ? ' open' : '') +
      '>' +
      '<summary>How this was set up</summary>' +
      '<p class="ws-cmd-build-summary-meta">Built with ' +
      escapeHtml(assistant) +
      (date ? ' · ' + escapeHtml(date) : '') +
      '</p>' +
      (request
        ? '<p class="ws-cmd-build-summary-request"><span>You asked</span> “' +
          escapeHtml(request) +
          '”</p>'
        : '') +
      (decisions.length
        ? '<ul class="ws-cmd-build-summary-decisions">' +
          decisions
            .map(
              decision =>
                '<li><strong>' +
                escapeHtml(sections[decision.section] || String(decision.section || '')) +
                '</strong> ' +
                escapeHtml(String(decision.text)) +
                '</li>'
            )
            .join('') +
          '</ul>'
        : '') +
      '</details>'
    );
  }

  // The block keeps its open state across the Command view's re-renders.
  bindBuildSummary() {
    const details = this.container?.querySelector?.('.ws-cmd-build-summary');
    if (!details) return;
    details.addEventListener('toggle', () => {
      this.buildSummaryOpen = details.open;
    });
  }

  commandBarHTML(ws, name, mode, _stats) {
    const description = String(ws?.description || '').trim();
    const tags = this.workspaceTags();
    const long = Array.from(description).length > 150;
    const hqDetails = this.isPersonalHQ() && this.viewMode === 'details';
    // The Map tab gives its height to the map: the folder facts and the
    // workflow line stay on Overview and in Settings unless something is wrong.
    const mapTab = this.viewMode === 'map';
    return (
      '<header class="ws-cmd-topbar ws-cmd-compact' +
      (this.isGroupWorkspace() ? ' is-group' : '') +
      (hqDetails ? ' ws-hq-header' : '') +
      (mapTab ? ' is-map' : '') +
      '"' +
      this.groupAccentStyle(ws) +
      '>' +
      '<div class="ws-cmd-nav">' +
      '<a class="ws-cmd-nav-btn" data-cmd-nav-home href="' +
      this.homeNavURL() +
      '" aria-label="Back to the workspace map on Home">Home</a>' +
      this.parentGroupLinkHTML() +
      this.projectOpenActionHTML() +
      '</div>' +
      '<div class="ws-cmd-identity-line"><div class="ws-cmd-title">' +
      '<div class="ws-cmd-title-row"><h2>' +
      escapeHtml(name) +
      '</h2>' +
      (this.isPersonalHQ()
        ? '<span class="ws-cmd-hq-badge">Personal HQ</span>'
        : this.isGroupWorkspace()
          ? '<span class="ws-cmd-group-badge">' +
            (this.page?.interestBase || isBase(this.page?.membersPanel?.group) ? 'Base' : 'Group') +
            '</span>'
          : '') +
      '</div>' +
      (description
        ? '<div class="ws-cmd-description-row"><p class="ws-cmd-description' +
          (long && !this.identityExpanded ? ' is-collapsed' : '') +
          '">' +
          escapeHtml(description) +
          '</p>' +
          (long
            ? '<button type="button" class="ws-cmd-mini-btn" data-cmd-toggle-description aria-expanded="' +
              Boolean(this.identityExpanded) +
              '">' +
              (this.identityExpanded ? 'Less' : 'More') +
              '</button>'
            : '') +
          '</div>'
        : '') +
      (tags.length ? '<div class="ws-cmd-tags">' + this.commandTagsHTML(tags) + '</div>' : '') +
      '</div><div class="ws-cmd-header-actions">' +
      (isOrdinaryWorkspace(ws)
        ? `<a class="ws-cmd-nav-btn" href="/workspace-app#${encodeURIComponent(ws.id)}">Records &amp; recovery</a>` +
          '<button type="button" class="ws-cmd-nav-btn" data-cmd-write-note aria-haspopup="dialog">Write a note</button>' +
          '<button type="button" class="ws-cmd-nav-btn" data-cmd-ask-assistant>Ask your assistant</button>'
        : '') +
      (hqDetails || (mapTab && this.isPersonalHQ())
        ? '<button type="button" class="ws-cmd-nav-btn" data-hq-add-station aria-haspopup="dialog"><i class="bi bi-plus-lg" aria-hidden="true"></i> Add a station</button>' +
          (this.firstVisit?.headerHTML?.() || '')
        : '') +
      (this.page?.documentsManager
        ? (this.page.documentsManager.libraryUnavailable
            ? ''
            : '<button type="button" class="ws-cmd-nav-btn" data-cmd-library aria-haspopup="dialog"><i class="bi bi-book" aria-hidden="true"></i> Documents Library</button>') +
          `<button type="button" class="ws-cmd-nav-btn" data-cmd-documents-manager aria-haspopup="dialog">${escapeHtml(this.page.documentsManager.name)}</button>`
        : '') +
      (this.roleRoster?.workspace_id === ws.id &&
      this.roleRoster?.total_count === 1 &&
      (this.roleRoster.roles?.[0]?.role_id === 'ask-ori' ||
        (this.roleRoster.roles?.[0]?.role_id === 'manager' &&
          ws.shared_data?.anchor_directory_reference_id)) &&
      !this.roleRoster.filled_count &&
      !this.roleRoster.unassigned?.length
        ? '<button type="button" class="ws-cmd-nav-btn" data-cmd-staff-workspace aria-haspopup="dialog">Add an agent…</button>'
        : '') +
      workspaceSettingsHTML({
        diagnostics: this.workspaceRoute('/diagnostics'),
        workflow: this.workflowHref()
      }) +
      '<button type="button" class="ws-cmd-nav-btn ws-cmd-give-work" data-cmd-give-work aria-haspopup="dialog">Give work</button>' +
      '</div></div>' +
      this.identityEditorHTML(name, description) +
      '<div class="ws-cmd-destinations">' +
      this.commandViewSwitchHTML() +
      '</div>' +
      // Studio preferences don't require staffing. Put the optional Overview
      // invitation before the coordinator vacancy, including on narrow screens.
      (this.viewMode === 'details' && this.isGroupWorkspace() && !this.homeExperience?.read_only
        ? '<section data-studio-overview hidden></section>'
        : '') +
      // Keep safety/setup sources visible until their Group 2 replacements exist.
      '<div class="ws-cmd-header-status">' +
      (studioVacancy(this) ? '' : this.groupTemplateStatusHTML({ quietSuccess: true })) +
      this.anchorDetailsHTML({ quiet: mapTab }) +
      (hqDetails ? '' : '<span class="ws-cmd-continuity-mount" data-cmd-continuity-mount></span>') +
      (mapTab || hqDetails
        ? ''
        : '<span class="ws-sub" id="workspace-command-subtitle" data-workflow-label="' +
          escapeHtml(mode ? 'Workflow · ' + mode : '') +
          '"' +
          (mode ? '' : ' hidden') +
          '>' +
          escapeHtml(mode ? 'Workflow · ' + mode : '') +
          '</span>') +
      '</div>' +
      this.buildSummaryHTML(ws) +
      '</header>'
    );
  }

  /**
   * This workspace's tickets by state, as the server counted them. It is read
   * from the workspace the page already loaded, so painting costs no request;
   * refreshTicketCounts replaces it after a ticket is created or moved.
   */
  currentTicketCounts() {
    const ws = (this.page && this.page.workspace) || null;
    return ws && ws.ticket_counts && typeof ws.ticket_counts === 'object' ? ws.ticket_counts : null;
  }

  /**
   * The one work tile: "1 in review · 2 in progress · 3 ready", or "No open
   * work". Selecting it opens the ticket board. The count is server-authored
   * (PRD 760 FR-6): deriving it here from legacy task status is the inference
   * this feature removes. The alert treatment stays for work that needs a
   * person (FR-9).
   */
  workTileHTML() {
    const counts = this.currentTicketCounts();
    // An em dash until the server's counts have arrived: "No open work" is a
    // claim, and an unloaded page cannot back it.
    const line = TicketCounts.format(counts) || '—';
    const spoken = TicketCounts.describe(counts);
    return this.statBoxHTML(
      line,
      'Tickets',
      'tickets',
      spoken ? 'Open tickets. ' + spoken : 'Open tickets',
      ('ws-cmd-stat-work ' + (this.hasAttentionTasks() ? 'is-alert' : '')).trim()
    );
  }

  /** Repaints the work tile's value and name in place, without a full render. */
  paintWorkTile() {
    if (!this.container || typeof this.container.querySelector !== 'function') return;
    const destination = this.container.querySelector('[data-cmd-view-mode="tickets"]');
    if (destination) {
      const counts = this.currentTicketCounts();
      const count = destination.querySelector('[data-cmd-ticket-count]');
      if (count)
        count.textContent = TicketCounts.isKnown(counts)
          ? String(TicketCounts.openCount(counts))
          : '—';
      destination.setAttribute(
        'title',
        TicketCounts.describe(counts) || 'Ticket counts unavailable'
      );
      destination.classList?.toggle('is-alert', this.hasAttentionTasks());
    }
    const tile = this.container.querySelector('[data-cmd-section="tickets"]');
    if (!tile) return;
    // The HQ's header shows the same counts as one number, "Open tickets".
    if (this.viewMode === 'details' && this.isPersonalHQ()) {
      const fresh = this.hqTilesValues().tickets;
      const hqValue = tile.querySelector('.ws-v');
      if (hqValue) hqValue.textContent = String(fresh.value);
      tile.setAttribute('aria-label', fresh.aria);
      return;
    }
    const counts = this.currentTicketCounts();
    const line = TicketCounts.format(counts) || '—';
    const spoken = TicketCounts.describe(counts);
    const value = tile.querySelector('.ws-v');
    if (value) value.textContent = line;
    tile.setAttribute('aria-label', spoken ? 'Open tickets. ' + spoken : 'Open tickets');
  }

  /**
   * Asks the server for the workspace's counts and repaints the tile. It runs
   * when a ticket is created, moved or deleted (the ori:tickets-changed event),
   * never from render(): render() fires on every workspace refresh, and a
   * fetch there turned one board move into five list requests.
   *
   * A one-row list request is enough, because every list response carries the
   * workspace-wide counts. A change that lands while a request is in flight
   * asks for one more pass afterwards, so the tile cannot settle on a count
   * that predates the last change.
   */
  async refreshTicketCounts() {
    const tickets = typeof window !== 'undefined' ? window.WorkspaceHubTickets : null;
    const studioId = this.workspaceId();
    if (!tickets || !studioId) return;
    if (this.ticketCountsInFlight) {
      this.ticketCountsStale = true;
      return;
    }
    this.ticketCountsInFlight = true;
    this.ticketCountsStale = false;
    try {
      const result = await tickets.api.list(studioId, { limit: 1 });
      const ws = this.page && this.page.workspace;
      if (ws && result && result.counts) ws.ticket_counts = result.counts;
      window.workspaceMission?.setWaitingSuggestions?.(
        result?.waitingSuggestions,
        result?.answersToPlan,
        result?.goalRunInFlight
      );
    } catch (_error) {
      // The Goal card says nothing rather than a number that may have moved.
      window.workspaceMission?.setWaitingSuggestions?.(null);
      // The tile keeps the last known count rather than showing a wrong one;
      // the board surfaces the real error when it is opened. A change that
      // landed meanwhile still gets its own pass below.
    } finally {
      // Always clear, including on the failure path: a stuck flag would
      // silently retire the count for the rest of the session.
      this.ticketCountsInFlight = false;
    }
    this.paintWorkTile();
    if (this.ticketCountsStale) {
      this.ticketCountsStale = false;
      await this.refreshTicketCounts();
    }
  }

  /** Listens once for the ticket client's events (see workspace-hub-tickets.js). */
  bindTicketChangeEvents() {
    if (this.ticketChangeBound || typeof window === 'undefined') return;
    if (typeof window.addEventListener !== 'function') return;
    this.ticketChangeBound = true;
    window.addEventListener('ori:ticket-view', event => {
      if (
        String(event.detail?.studioId || '') === this.workspaceId() &&
        this.viewMode === 'tickets'
      )
        this.syncURLState();
    });
    window.addEventListener('ori:tickets-changed', event => {
      const changed = String((event && event.detail && event.detail.studioId) || '');
      if (changed && changed !== this.workspaceId()) return;
      void this.noteReviews?.refresh();
      Promise.resolve(this.refreshTicketCounts()).catch(() => {});
    });
    // Any list response already carries the counts, so a board load or its
    // Refresh updates the tile without another request.
    window.addEventListener('ori:ticket-counts', event => {
      const detail = (event && event.detail) || {};
      if (String(detail.studioId || '') !== this.workspaceId()) return;
      window.workspaceMission?.setWaitingSuggestions?.(
        detail.waitingSuggestions,
        detail.answersToPlan,
        detail.goalRunInFlight
      );
      if (!detail.counts) return;
      const ws = this.page && this.page.workspace;
      if (ws) ws.ticket_counts = detail.counts;
      this.paintWorkTile();
    });
  }

  /**
   * A live event says a ticket may have moved: a run started or finished with no
   * click here. Runs in bursts, so this settles first, then makes one request: the
   * open board's load when it is showing (its response updates the tile), or a
   * count refresh otherwise.
   */
  noteTicketWorkChanged() {
    if (this.ticketWorkChangedTimer) clearTimeout(this.ticketWorkChangedTimer);
    this.ticketWorkChangedTimer = setTimeout(() => {
      this.ticketWorkChangedTimer = null;
      void this.noteReviews?.refresh();
      const tickets = typeof window !== 'undefined' ? window.WorkspaceHubTickets : null;
      const work =
        this.viewMode === 'tickets' && tickets && typeof tickets.load === 'function'
          ? tickets.load()
          : this.refreshTicketCounts();
      Promise.resolve(work).catch(() => {});
    }, 300);
  }

  // ---------- A first folder ----------
  //
  // An empty team is asked about once, in Team. A workspace with no folder of
  // the person's own is offered one here, until one is linked. It is the
  // Files tab's own door: the same dialog, granting the same access, and it
  // asks for no look of its own.

  // True while Overview offers Link a folder: the folders have been read, the
  // page has the link dialog Files opens, and nothing but the workspace's own
  // folder is there. A missing link still counts as linked (Files offers
  // Relink for it), and an unread or failed read offers nothing.
  firstFolderOffered() {
    const page = this.page;
    if (!page?.directoriesLoaded || page.directoriesLoadFailed) return false;
    if (this.isPersonalHQ() || typeof page.showLinkFolderDialog !== 'function') return false;
    if (this.getWorkspaceProjectPath()) return false;
    const dirs = Array.isArray(page.directories) ? page.directories : [];
    return !dirs.some(dir => dir && !dir.internal);
  }

  firstFolderHTML() {
    if (!this.firstFolderOffered()) return '';
    return (
      '<section class="ws-cmd-first-folder" aria-label="Folders">' +
      '<p class="ws-cmd-first-folder-copy">Link a folder to work with files where they already are.</p>' +
      '<button type="button" class="ws-cmd-agent-action" data-cmd-first-folder>Link a folder</button>' +
      '</section>'
    );
  }

  openFirstFolderLink() {
    this.page?.showLinkFolderDialog?.({
      // The page has read the folder back by now: Overview drops this entry
      // and Team names the folder.
      onLinked: () => this.render()
    });
  }

  // The goal text leads the card (workspace-goal-suggestions FR8): it is the
  // heading itself, and the paragraph below is reserved for the empty-state
  // prompt (or the loading line before the goal state arrives).
  renderMissionPanel() {
    const summary = this.missionSummary();
    // Known, unconfigured optional goals live in Settings; unknown/error is
    // not empty, and keeps the owning status visible.
    if (summary.mission === '' && !summary.running && !summary.hasFindings && !summary.unavailable)
      return '';
    const missionText = String(summary.mission || '').trim();
    const loaded = typeof summary.mission === 'string';
    const title = summary.title || missionText || 'Workspace goal';
    const text = loaded ? String(summary.text || '') : 'Loading workspace goal...';
    const statusLabel = summary.label || 'Loading';
    const statusClass = summary.className || 'is-loading';
    const cadence = summary.cadenceLabel || 'Cadence: loading';
    const nextRun = summary.nextLabel || 'Next: loading';
    const lastRun = summary.lastLabel || 'Last: loading';
    const findingsHref =
      summary.findingsHref ||
      (this.workspaceId()
        ? '/action-center?workspace=' + encodeURIComponent(this.workspaceId())
        : '/action-center');
    const findingsLabel = summary.findingsLabel || 'Findings';
    const runDisabled = summary.canRun === true ? '' : ' disabled';
    const runTitle = summary.runTitle || 'Set a goal before running';
    const actionStatus = summary.actionStatus || '';
    const extrasHTML = loaded ? String(summary.extrasHTML || '') : '';

    const editLabel = missionText ? 'Edit Goal' : 'Set Goal';
    const missionClass = 'ws-cmd-mission' + (missionText ? '' : ' is-empty');

    return (
      '<section class="' +
      missionClass +
      '" id="workspace-command-mission-card" aria-labelledby="workspace-command-mission-title">' +
      '<div class="ws-cmd-mission-main">' +
      '<div class="ws-cmd-mission-head">' +
      '<span class="ws-cmd-mission-kicker">Goal</span>' +
      '<span class="ws-cmd-mission-status ' +
      escapeHtml(statusClass) +
      '" id="workspace-command-mission-status">' +
      escapeHtml(statusLabel) +
      '</span>' +
      '</div>' +
      '<h3 id="workspace-command-mission-title" class="ws-cmd-mission-title' +
      (missionText ? ' is-goal' : '') +
      '">' +
      escapeHtml(title) +
      '</h3>' +
      '<p id="workspace-command-mission-text" class="ws-cmd-mission-text' +
      (missionText ? '' : ' is-empty') +
      '"' +
      (text ? '' : ' hidden') +
      '>' +
      escapeHtml(text) +
      '</p>' +
      // The charter line and the run's assessment blocks: HTML the mission
      // module builds with every model-written string escaped.
      '<div id="workspace-command-mission-extras" class="ws-cmd-mission-extras"' +
      (extrasHTML ? '' : ' hidden') +
      '>' +
      extrasHTML +
      '</div>' +
      '<div class="ws-cmd-mission-meta" aria-label="Mission automation timing">' +
      '<span id="workspace-command-mission-cadence">' +
      escapeHtml(cadence) +
      '</span>' +
      '<span id="workspace-command-mission-next-run">' +
      escapeHtml(nextRun) +
      '</span>' +
      '<span id="workspace-command-mission-last-run">' +
      escapeHtml(lastRun) +
      '</span>' +
      '</div>' +
      '<div class="ws-cmd-mission-action-status" id="workspace-command-mission-action-status" aria-live="polite">' +
      escapeHtml(actionStatus) +
      '</div>' +
      '</div>' +
      '<div class="ws-cmd-mission-actions">' +
      '<button type="button" class="ws-cmd-mission-btn" id="workspace-command-mission-edit" data-cmd-mission-action="edit">' +
      editLabel +
      '</button>' +
      '<button type="button" class="ws-cmd-mission-btn' +
      this.secondaryActionClass() +
      '" id="workspace-command-mission-run" data-cmd-mission-action="run"' +
      runDisabled +
      ' title="' +
      escapeHtml(runTitle) +
      '">Run now</button>' +
      '<a class="ws-cmd-mission-btn" id="workspace-command-mission-findings" href="' +
      escapeHtml(findingsHref) +
      '">' +
      escapeHtml(findingsLabel) +
      '</a>' +
      '</div>' +
      '</section>'
    );
  }

  commandTagsHTML(tags) {
    const arr = Array.isArray(tags) ? tags : [];
    if (!arr.length) return '<span class="ws-cmd-tag-empty">No tags</span>';
    const limit = 8;
    const shown = arr
      .slice(0, limit)
      .map(tag => '<span class="ws-cmd-tag">' + escapeHtml(tag) + '</span>')
      .join('');
    const more =
      arr.length > limit
        ? '<span class="ws-cmd-tag is-more">+' + (arr.length - limit) + '</span>'
        : '';
    return shown + more;
  }

  identityEditorHTML(name, description) {
    const mode = this.identityEditMode;
    if (!mode) return '';
    if (mode === 'name' || mode === 'description') {
      const isDescription = mode === 'description';
      const value = isDescription ? description : name;
      const field = isDescription
        ? '<textarea class="ws-cmd-identity-field" data-cmd-identity-input rows="2">' +
          escapeHtml(value) +
          '</textarea>'
        : '<input class="ws-cmd-identity-field" data-cmd-identity-input type="text" value="' +
          escapeHtml(value) +
          '">';
      return (
        '<form class="ws-cmd-identity-editor" data-cmd-identity-form="' +
        escapeHtml(mode) +
        '">' +
        field +
        '<div class="ws-cmd-identity-actions">' +
        '<button type="submit" class="ws-cmd-identity-save"' +
        (this.identitySaving ? ' disabled' : '') +
        '>Save</button>' +
        '<button type="button" class="ws-cmd-identity-cancel" data-cmd-cancel-identity>Cancel</button>' +
        '</div>' +
        '</form>'
      );
    }
    if (mode === 'tags') {
      return (
        '<div class="ws-cmd-identity-editor" data-cmd-identity-form="tags">' +
        '<div class="ws-cmd-tags-editor-mount" data-cmd-tags-mount></div>' +
        (this.commandTagError
          ? '<div class="ws-cmd-identity-error" role="alert">' +
            escapeHtml(this.commandTagError) +
            '</div>'
          : '') +
        '<div class="ws-cmd-identity-actions">' +
        '<button type="button" class="ws-cmd-identity-save" data-cmd-save-tags' +
        (this.identitySaving ? ' disabled' : '') +
        '>Save</button>' +
        '<button type="button" class="ws-cmd-identity-cancel" data-cmd-cancel-identity>Cancel</button>' +
        '</div>' +
        '</div>'
      );
    }
    return '';
  }

  refreshWorkspaceView(workspaceId) {
    if (this.active && this.workspaceId() === workspaceId) this.render();
  }

  // The folder agent's view, handed over by the workspace page each time it
  // draws (WorkspaceDetailPage.noteFolderAgentView): the Commander card and
  // launcher speak for it. entry is {view, raw, review} or null. Only a
  // change in what the Commander waits on redraws the command, so a look's
  // progress polling does not.
  setFolderAgent(workspaceId, entry) {
    const id = String(workspaceId || '');
    if (id && id !== this.workspaceId()) return;
    const before = this.folderAgentWordsKey();
    this._folderAgent = entry?.view ? { ...entry, workspaceId: id } : null;
    if (before !== this.folderAgentWordsKey()) this.refreshWorkspaceView(id);
    if (typeof window !== 'undefined') window.PersonalAssistantPanel?.refreshQuestionCue?.();
  }

  // setLinkedLooks hears the reports for this workspace's linked folders
  // (link-folder-look); the view redraws only when what they say changed.
  setLinkedLooks(workspaceId, views) {
    if (String(workspaceId || '') !== this.workspaceId()) return;
    const list = Array.isArray(views) ? views : [];
    const key = JSON.stringify(
      list.map(view => [view.link, view.state, view.asks_where, linkedLookWords(view)])
    );
    if (key === this._linkedLooksKey) return;
    this._linkedLooksKey = key;
    this.filesView?.repaintLooks?.();
    this.refreshWorkspaceView(this.workspaceId());
  }

  refreshDownloads(workspaceId, link) {
    if (workspaceId !== this.workspaceId()) return;
    this.filesView?.repaintLooks?.();
    // Updating one sign must not restart the grounds' entrance animation,
    // displace the camera or remove the focused building under the dialog.
    const dir = this.page?.directories?.find(d => d.id === link && d.downloads && !d.missing);
    if (dir) {
      const key = folderStationKey(link);
      const button = Array.from(
        this.container?.querySelectorAll?.('.ws-cmd-map-hq-station[data-cmd-hq-station]') || []
      ).find(el => el.getAttribute('data-cmd-hq-station') === key);
      const sign = button?.querySelector('.ws-cmd-map-hq-station-state');
      if (sign) {
        const state = mailroomStation(
          this.page.linkedLooks?.downloads?.get(link),
          anchorFolder(this.page.workspace)?.id === link
        );
        sign.textContent = state.sign;
        const name = dir.name || this.folderDisplayName(dir.path);
        button.setAttribute(
          'aria-label',
          name + ' station, ' + state.value + ', ' + state.description
        );
        for (const tone of ['loading', 'degraded', 'attention'])
          button.classList.toggle('is-' + tone, state.tone === tone);
        return;
      }
    }
    this.refreshWorkspaceView(workspaceId);
  }

  // linkedLookViews are the reports for the folders linked to the workspace
  // shown, oldest first, as the page last read them.
  linkedLookViews() {
    const page = this.page || {};
    if (page.workspaceId !== this.workspaceId()) return [];
    const views = page.linkedLooks?.views?.();
    return Array.isArray(views) ? views : [];
  }

  // linkedLookFor is the report for one linked folder, or null.
  linkedLookFor(dirId) {
    return this.linkedLookViews().find(view => view.link === dirId) || null;
  }

  folderLookSign(dirId) {
    if (this.page?.directories?.some(dir => dir.id === dirId && dir.downloads))
      return mailroomSign(this.page?.linkedLooks?.downloads?.get(dirId));
    return linkedLookSign(this.linkedLookFor(dirId), this.page?.linkedLooks?.downloads);
  }

  // The Files row's one action for a linked folder's look (PRD 20): View
  // progress while it looks or sets up, View report once there is one, and
  // Look around where none has run and a look can start here.
  linkedLookActionLabel(dirId) {
    if (!dirId || anchorFolder(this.page?.workspace)?.id === dirId) return '';
    const view = this.linkedLookFor(dirId);
    if (view)
      return ['looking', 'setting_up'].includes(view.state) ? 'View progress' : 'View report';
    return this.page?.workspace?.link_access?.look ? 'Look around' : '';
  }

  async runLinkedLook(dirId, trigger, reviewed) {
    const page = this.page || {};
    if (this.linkedLookFor(dirId)) {
      return page.openLinkedReport?.(dirId, trigger)
        ? { ok: true }
        : { ok: false, error: 'The report is not available right now.' };
    }
    const offer = lookAroundPending(page.linkedLookOffer, this.linkedLookViews()).find(
      f => f.id === dirId
    );
    if (offer?.review && !reviewed) {
      if (!window.confirm(firstLookDisclosure(offer))) return { ok: true };
      reviewed = offer.review;
    }
    try {
      const response = await fetch(
        `/api/personal-assistant/folder-agent/${encodeURIComponent(this.workspaceId())}/links/${encodeURIComponent(dirId)}/look`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ review: reviewed })
        }
      );
      const payload = await response.json().catch(() => ({}));
      if (!response.ok)
        return { ok: false, error: String(payload?.error || 'The look could not start.') };
    } catch {
      return { ok: false, error: 'The look could not start right now.' };
    }
    await page.linkedLooks?.refresh?.();
    void page.loadTasks?.();
    return { ok: true };
  }

  // lookAroundOffered says the folder is still offered Look around: the
  // server named it, and no look has started since (hire-starts-look PRD 19).
  lookAroundOffered(dirId) {
    return lookAroundPending(this.page?.linkedLookOffer, this.linkedLookViews()).some(
      folder => folder.id === dirId
    );
  }

  // The building uses the same Look around action as Files and reports errors in place.
  async lookAroundFolder(dirId, trigger, reviewed) {
    if (this._lookAroundStarting) return;
    this._lookAroundStarting = true;
    let result;
    try {
      result = await this.runLinkedLook(dirId, trigger, reviewed);
    } finally {
      this._lookAroundStarting = false;
    }
    this.lookAroundErrors ??= {};
    delete this.lookAroundErrors[dirId];
    if (!result?.ok) {
      const error = result?.error || 'The look could not start.';
      this.lookAroundErrors[dirId] = error;
      this.announceRole(error);
    }
    this.render();
  }

  // folderAgentView is the folder agent's view for the workspace shown, or null.
  folderAgentView() {
    const entry = this._folderAgent;
    return entry?.view && entry.workspaceId === this.workspaceId() ? entry.view : null;
  }

  // folderAgentWordsKey changes only when the words of a waiting moment do.
  folderAgentWordsKey() {
    const view = this.folderAgentView();
    const waiting = folderAgentWaiting(view, this.workspaceId());
    const words = waiting
      ? [waiting.phase, waiting.text, waiting.action, waiting.status].join('|')
      : '';
    return words;
  }

  // folderAgentWaitingFor is the waiting words when the named agent is the
  // folder's Commander and it waits on the person; null otherwise.
  folderAgentWaitingFor(agentName) {
    const view = this.folderAgentView();
    const name = String(agentName || '')
      .trim()
      .toLowerCase();
    if (
      !view ||
      !name ||
      String(view.agent || '')
        .trim()
        .toLowerCase() !== name
    )
      return null;
    return folderAgentWaiting(view, this.workspaceId());
  }

  // Opening/seeing a message doesn't answer its card. The same message can
  // hold the premise, then a plan, then a separate songs question.
  folderAgentQuestion(workspaceId, agentName) {
    if (!workspaceId || this.workspaceId() !== workspaceId) return null;
    const words = this.folderAgentWaitingFor(agentName);
    if (words?.phase !== 'premise' && words?.phase !== 'songs') return null;
    const ref = chatRefOf(this._folderAgent.raw);
    return {
      status: words.status,
      key: ref ? JSON.stringify([workspaceId, ref.sessionID, ref.messageID, words.phase]) : ''
    };
  }

  // The launcher opens the Commander's chat thread at the report's message when
  // the question or plan has one, and otherwise does what Review on the
  // one-line card does.
  openFolderAgent(trigger) {
    const entry = this._folderAgent;
    if (!entry?.view) return false;
    const ref = chatRefOf(entry.raw);
    const panel = typeof window === 'undefined' ? null : window.PersonalAssistantPanel;
    if (ref && typeof panel?.openFolderReport === 'function') {
      void panel.openFolderReport(this.workspaceId(), ref, trigger);
      return true;
    }
    return entry.review?.() === true;
  }

  disposeCommandSubscriptions() {
    if (typeof window !== 'undefined' && this.chromeResize) {
      window.removeEventListener?.('resize', this.chromeResize);
      this.chromeResize = null;
    }
    if (typeof document !== 'undefined' && this.chromeOutsideClick) {
      document.removeEventListener?.('click', this.chromeOutsideClick);
      this.chromeOutsideClick = null;
    }
    this._renderDeferredByDrag = false;
  }

  secondaryActionClass() {
    return !this.isGroupWorkspace() &&
      !this.isPersonalHQ() &&
      ['details', 'map'].includes(this.viewMode)
      ? ''
      : ' is-primary';
  }

  async openUpdateMessage(trigger, expected = null) {
    const id = this.workspaceId();
    const opened = await window.PersonalAssistantPanel?.openWorkspaceWelcome?.(
      id,
      trigger,
      expected
    );
    if (!opened && this.active && this.workspaceId() === id) {
      this.workNotice =
        'The conversation could not be opened. Finish any draft or active reply, or refresh workspace status.';
      this.render();
    }
    return Boolean(opened);
  }

  async consumeUpdateArrival() {
    if (!this.active || !this.workspaceId() || !this._updateArrival || this._updateArrivalWaiting)
      return;
    if (typeof document !== 'undefined' && document.readyState === 'loading') {
      this._updateArrivalWaiting = true;
      document.addEventListener(
        'DOMContentLoaded',
        () => {
          this._updateArrivalWaiting = false;
          void this.consumeUpdateArrival();
        },
        { once: true }
      );
      return;
    }
    const intent = this._updateArrival;
    const id = this.workspaceId();
    this._updateArrival = null; // consumed before any asynchronous source read
    const unavailable = () => {
      this.workNotice =
        'This update is unavailable or its destination changed. Refresh workspace status to see current updates.';
      this.render();
      window.Toast?.info?.(this.workNotice);
    };
    const query = withoutWorkspaceUpdateIntent(window.location.search);
    try {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + (query ? `?${query}` : '') + (window.location.hash || '')
      );
    } catch (_) {
      return unavailable(); // do not leave a replayable intent after navigation
    }
    if (intent.invalid || intent.workspaceId !== id) return unavailable();
    const view = await workspaceUpdates.refresh(id);
    if (!this.active || this.workspaceId() !== id) return;
    if (view.state !== 'ready' || view.stale || !matchesWorkspaceUpdateIntent(intent, view.data))
      return unavailable();
    const opened =
      intent.kind === 'welcome' ? await this.openUpdateMessage(undefined, intent) : unavailable();
    if (!opened && this.active && this.workspaceId() === id) window.Toast?.info?.(this.workNotice);
  }

  // Opens Give work with the first assessment's suggested ticket, once, when the
  // address asked for it (`?next=assessment`). Waits for the workspace to load,
  // is consumed before the asynchronous read, and drops a late answer if the
  // person has moved to another workspace. It opens a form, never a ticket:
  // saving is the person's own press of Give work.
  async consumeSuggestedTicketArrival() {
    if (!this._suggestedTicketArrival || this._suggestedTicketArrivalRunning) return;
    const page = this.page;
    const id = this.workspaceId();
    if (!id || !page || !page.workspace || typeof page.showAddTaskModal !== 'function') return;
    this._suggestedTicketArrival = null; // consumed before any asynchronous read
    this._suggestedTicketArrivalRunning = true;
    let result = 'stale';
    try {
      result = await offerSuggestedTicket({
        workspaceId: id,
        trigger:
          (typeof document !== 'undefined' && document.querySelector?.('[data-cmd-give-work]')) ||
          (typeof document !== 'undefined' ? document.activeElement : null),
        request: async path => {
          const response = await fetch(path, { headers: { Accept: 'application/json' } });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        },
        isCurrent: () => this.page === page && this.workspaceId() === id,
        dialogOpen: () =>
          typeof document !== 'undefined' && Boolean(document.querySelector?.('dialog.give-work')),
        openGiveWork: options =>
          page.showAddTaskModal({
            what: options.what,
            details: options.details,
            trigger: options.trigger
          })
      });
    } finally {
      this._suggestedTicketArrivalRunning = false;
    }
    if (result === 'opened' || result === 'stale') return;
    this.workNotice = SUGGESTED_TICKET_MESSAGES[result] || SUGGESTED_TICKET_MESSAGES.unavailable;
    this.render();
    window.Toast?.info?.(this.workNotice);
  }

  renderWorkspaceAdmin() {
    const ws = this.page?.workspace || {};
    return (
      `<details class="ws-cmd-work-admin" data-cmd-admin${this.adminExpanded || this.identityEditMode ? ' open' : ''}><summary>Workspace details &amp; settings</summary>` +
      '<div class="ws-cmd-work-admin-actions">' +
      ['name', 'description', 'tags']
        .map(
          field =>
            `<button type="button" class="ws-cmd-agent-action" data-cmd-edit-identity="${field}">Edit workspace ${field}</button>`
        )
        .join('') +
      `<a class="ws-cmd-agent-action" href="${escapeHtml(this.workspaceRoute('/diagnostics'))}">Diagnostics</a></div>` +
      this.identityEditorHTML(String(ws.name || ''), String(ws.description || '')) +
      '</details>'
    );
  }

  // HQ opens the ticket on its board, with the current state in view.
  runWorkAction(_action, id) {
    this.workNotice = '';
    this.openTicketsView(id);
  }

  /** The detail renders below the board, so bring it into view and move focus. */
  revealTicketDetail() {
    if (typeof document === 'undefined') return;
    const detail = document.getElementById('hubTicketDetail');
    if (!detail) return;
    if (typeof detail.scrollIntoView === 'function') detail.scrollIntoView({ block: 'start' });
    const title = document.getElementById('hubTicketDetailTitle');
    if (title && typeof title.focus === 'function') {
      if (typeof title.setAttribute === 'function') title.setAttribute('tabindex', '-1');
      title.focus({ preventScroll: true });
    }
  }

  /** A ticket's state, plus how its latest run went when that matters (FR-4). */
  ticketStatusText(task) {
    const state = resolveTicketStatePill(task).label;
    const signal = resolveRunSignal(task);
    return signal ? state + ' · ' + signal : state;
  }

  /** Opens the board, and one ticket on it when given. The URL says which. */
  openTicketsView(ticketId = '') {
    const id = String(ticketId || '').trim();
    this.setCommandViewMode('tickets', { focus: false });
    if (!id) return;
    const tickets = typeof window !== 'undefined' ? window.WorkspaceHubTickets : null;
    if (tickets && typeof tickets.openDetail === 'function') {
      if (typeof tickets.init === 'function') tickets.init();
      Promise.resolve(tickets.openDetail(this.workspaceId(), id))
        .then(() => this.revealTicketDetail())
        .catch(() => {});
    }
    if (typeof window !== 'undefined' && window.history && window.location) {
      const url = new URL(window.location.href);
      url.searchParams.set('ticket', id);
      window.history.replaceState(window.history.state, '', url);
    }
  }

  // Whether this render rebuilds a Details view that has already arrived.
  //
  // The entrance fade belongs to arriving in Details, not to each rebuild of
  // it: the container is replaced on every render, so a rail row toggling (or
  // data refreshing) would otherwise fade the whole view in again. Renders in
  // the first moments after arriving still count as the entrance, because the
  // page's data lands then and those rebuilds have always restarted the fade.
  // Map mode is left as it was and never reports settled.
  detailsViewSettled(now = Date.now()) {
    if (this._enteredViewMode !== this.viewMode) {
      this._enteredViewMode = this.viewMode;
      this._enteredViewModeAt = now;
    }
    return this.viewMode === 'details' && now - this._enteredViewModeAt > DETAILS_ENTRANCE_MS;
  }

  render() {
    const surfaceHost = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    if (surfaceHost && typeof surfaceHost.setMapVisible === 'function') {
      surfaceHost.setMapVisible(this.active && this.viewMode === 'map');
    }
    if (!this.container) return;
    // Publish before the drag guard: a status repaint may be deferred while a
    // station owns the map DOM, but an external Details-only summary still
    // needs the authoritative view immediately.
    this.publishWorkspaceViewMode();
    // Includes Back, Forward and dashboard fallback as well as tab presses.
    if (this.experienceMode !== this.viewMode) {
      this.experienceMode = this.viewMode;
      void refreshExperience(this);
    }
    this.firstVisit?.ensure();
    // An active station drag owns the DOM: render() rebuilds it wholesale,
    // which would tear the dragged element out mid-gesture. Skip background
    // re-renders while dragging; the drop path re-renders once the gesture
    // ends, picking up any data that changed in the meantime (FR11).
    if (this._stationDragActive) {
      this._renderDeferredByDrag = true;
      return;
    }
    // Same for a gesture inside the Detachment map: this render would move its
    // host node out from under the pointer (group-map-build FR-5).
    if (this._detachmentDragActive) {
      this._renderDeferredByDrag = true;
      return;
    }
    this._renderDeferredByDrag = false;
    this.workspacePanels?.syncIdentity();
    this.captureChromeState();
    captureOverview(this);
    const backFocused =
      typeof document !== 'undefined' &&
      document.activeElement?.hasAttribute?.('data-back-to-base');
    const parentGroupFocus =
      backFocused ||
      (typeof document !== 'undefined' &&
        Boolean(document.activeElement?.hasAttribute?.('data-cmd-parent-group')));
    const admin = this.container.querySelector?.('[data-cmd-admin]');
    if (admin) this.adminExpanded = admin.open;
    this.rememberCapabilityInspectorFocus();
    this.rememberLoadoutAddFocus();
    this.rememberRailFocus();
    this.rememberMapStationFocus();
    // The Add door keeps focus through a repaint too: a group map re-renders
    // when its membership answer arrives, often just as a dialog hands focus
    // back to the button.
    this._addFilesFocus =
      typeof document !== 'undefined' &&
      !!document.activeElement?.matches?.('[data-cmd-add-files]') &&
      !!this.container?.contains?.(document.activeElement);
    this.captureAgentDeckViewState();
    this.captureDailyBriefPanelView();
    this.captureStatModalFocus();
    if (this.commandTagInput) {
      try {
        this.commandTagDraft = this.commandTagInput.getTags();
      } catch (err) {
        /* keep existing draft */
      }
      this.destroyCommandTagInput();
    }
    const ws = (this.page && this.page.workspace) || {};
    if (!this.isPersonalHQ() || this.hqReview?.hq !== this.watchtowerWorkspaceID()) {
      this.hqReview = null;
      this.hqOffice?.dispose();
      this.hqOffice = null;
      this.hqNeedsYouExpanded = false;
    }
    if (
      this.isPersonalHQ() &&
      !this.hqReview &&
      this.watchtowerWorkspaceID() &&
      typeof window !== 'undefined' &&
      window.fetch
    ) {
      this.hqReview = createHQReview(this, this.watchtowerWorkspaceID());
      this.watchHQSources();
      void this.hqReview.refresh();
    }
    // The workspace kind may arrive after activation; request a group's
    // template status once per workspace the first time it is known.
    if (this.isGroupWorkspace() && this.groupTemplateStatusFor !== this.workspaceId()) {
      this.groupTemplateStatusFor = this.workspaceId();
      void this.ensureGroupTemplateStatus();
    }
    const name = String(ws.name || 'Workspace');
    const mode = this.opsModeLabel();
    const stats = this.computeStats();
    if (this.viewMode === 'details') this.settleRailSection();

    // Tickets renders NOTHING inside this container. Its surface is real DOM
    // with bound listeners living beside the container, and this container is
    // rebuilt with innerHTML on every render — which is exactly why the Board
    // and config panels have to be relocated in and out. Keeping Tickets
    // outside avoids that dance entirely, and with it the orphaning risk of
    // forgetting to restore a moved node.
    const body =
      ['tickets', 'files', 'dashboard'].includes(this.viewMode) ||
      isPluginDashboardMode(this.viewMode)
        ? ''
        : this.viewMode === 'map'
          ? this.renderOperationsMap() + this.renderFollowUpsHost()
          : this.isPersonalHQ()
            ? this.renderHQDetails()
            : overviewHTML(this);

    if (this.container.classList) {
      this.container.classList.toggle('is-settled', this.detailsViewSettled());
      this.container.classList.toggle('is-tickets', this.viewMode === 'tickets');
      this.container.classList.toggle('is-files', this.viewMode === 'files');
    }

    // The follow-ups panel may be mounted inside this container; take it home
    // before the rebuild so it is never detached (syncSharedSurfaces mounts it
    // again below). The HQ's Notes panel is parked the same way.
    this.parkFollowUpsSurface();
    this.parkHQPanels();
    const membersNode = this.sharedSurfaceAnchors?.members?.node;
    const memberActive = typeof document === 'undefined' ? null : document.activeElement;
    if (memberActive && membersNode?.contains?.(memberActive)) this.membersFocus = memberActive;
    this.restoreSharedSurface('members');
    this.mapTeamDeck?.rememberFocus();
    const hqDetails = this.viewMode === 'details' && this.isPersonalHQ();
    const designOverview = Boolean(
      body.includes('ws-cmd-overview') &&
      isOrdinaryWorkspace(ws) &&
      typeof window !== 'undefined' &&
      window.fetch
    );
    const staffed = Boolean(ws?.agent_count || this.roleRoster?.filled_count);
    renderWithDesign(
      this.container,
      ws,
      this.commandBarHTML(ws, name, mode, stats) +
        (this.viewMode === 'details' && ws.shared_data?.assistant_project_note_id
          ? '<div class="note-reviews project-look" data-project-look hidden></div>'
          : '') +
        (this.viewMode === 'details'
          ? '<div class="note-reviews" data-note-reviews hidden></div>'
          : ''),
      body + this.loadoutAddModalHTML(this.loadoutAddAgent),
      designOverview && staffed,
      designOverview && !staffed && this.firstOpenRole()?.roleId === 'manager'
        ? () => this.requestHire('manager')
        : null
    );

    this.bindIdentityControls();
    this.bindChromeDisclosures();
    if (this.pluginDashboardEntries().length) {
      this.fitPluginTabs();
      this.watchPluginTabFit();
    }
    this.bindConfigDrafts();
    bindOverview(this);
    const activeNav = this.placeProjectPath(this.container.querySelector?.('.ws-cmd-nav'));
    if (parentGroupFocus) this.restoreParentGroupFocus(activeNav, backFocused);
    this.bindBuildSummary();
    this.bindReadout();
    this.bindMissionPanel();
    if (hqDetails) {
      this.bindHQDetails();
      this.hqOffice?.mount(this.container.querySelector('[data-hq-office]'));
    }
    if (hqDetails || (this.viewMode === 'map' && this.isPersonalHQ())) {
      this.firstVisit?.bind();
      this.container
        .querySelector('[data-hq-add-station]')
        ?.addEventListener('click', () => openStationCatalog(this));
    }
    this.mapHireObserver?.disconnect();
    if (this.viewMode === 'map') {
      // Wait for the workspace and its roles: a loading roster isn't a vacancy.
      if (
        this.page?.workspace &&
        this.roleRoster &&
        !this.isGroupWorkspace() &&
        !this.isPersonalHQ()
      ) {
        this.mapHireObserver = observeMapHireCue(
          this.container.querySelector('.is-agent-empty [data-cmd-add-agent]'),
          this.workspaceId()
        );
      }
      this.bindOperationsMap();
      this.paintMapActivity();
      this.announceMapRendered();
    } else {
      // Leaving Map mode takes the map's listeners and timers with it (FR-6).
      this.unmountDetachmentMap();
      if (this.viewMode === 'details') {
        this.bindGarrison();
        this.bindRail();
      }
    }
    this.bindLoadoutAddModal();
    this.bindGroupTemplateStatus();
    // Filled after innerHTML, never serialized into it: the roster is real DOM
    // with bound listeners and this container is rebuilt on every render.
    this.mountRoleRoster();
    this.syncTicketsView();
    this.syncDashboardView();
    this.syncFilesView();
    this.mountCommandTagInput();
    this.syncMissionPanel();
    this.syncSharedSurfaces();
    this.mountNoteFilterBar();
    this.restoreAgentDeckViewState();
    this.restoreCapabilityInspectorFocus();
    this.restoreLoadoutAddFocus();
    this.restoreRailFocus();
    this.restoreMapStationFocus();
    if (this._addFilesFocus) {
      this._addFilesFocus = false;
      const door = this.container?.querySelector?.('[data-cmd-add-files]');
      if (door && document.activeElement !== door) door.focus({ preventScroll: true });
    }
    this.syncHQTips();
    this.notifyHQGreeting();
    this.hydrateActiveAgentPrompt();
    // The Workshop host only exists once the Toolbox tab has rendered, so it is
    // mounted here rather than at page load. Idempotent per instance.
    this.mountToolboxWorkshop();

    // The stat manager modal lives inside the .ws-cmd container (so it inherits
    // the tactical tokens) but survives full re-renders: re-attach + repaint it.
    if (this.statModalEl && this.container && this.container.appendChild) {
      if (!this.statModalEl.parentNode) document.body.appendChild(this.statModalEl);
      if (this.statModalSection && !this.statModalEl.hidden) {
        this.renderStatModalBody();
        this.setCommandBackgroundInert(true);
        this.restoreDailyBriefPanelView();
        this.restoreStatModalFocus();
      }
    }

    // The work tile refreshes on a ticket change, never on render (PRD 760
    // FR-11). Binding is idempotent, so doing it here costs one check.
    this.bindTicketChangeEvents();

    // The Backlog drawer survives full re-renders too — same pattern.
    if (this.backlogDrawerEl && this.container && this.container.appendChild) {
      this.container.appendChild(this.backlogDrawerEl);
      if (this.backlogDrawerOpen) {
        this.backlogDrawerEl.hidden = false;
        this.renderBacklogDrawerBody();
      }
    }

    // The sticky execution tray survives full re-renders too — monitoring never
    // depends on the DOM being present (FR50-FR51).
    if (this.trayEl && this.container && this.container.appendChild) {
      this.container.appendChild(this.trayEl);
      if (this.trayOpen) {
        this.trayEl.hidden = false;
        this.renderTrayBody();
      }
    }
  }

  // Settings is the one workspace panel; Resources was retired (its doors are
  // the Map's Add button, Files and Overview).
  openWorkspacePanel(kind, trigger, section = '') {
    if (kind !== 'settings') return;
    if (!this.workspacePanels) this.workspacePanels = new WorkspacePanels(this);
    this.workspacePanels.open(kind, trigger, section);
  }

  bindConfigDrafts() {
    if (typeof document === 'undefined') return;
    for (const id of ['workspace-detail-intent-form', 'workspace-detail-settings-form']) {
      const form = document.getElementById?.(id);
      if (!form || form.dataset?.draftBound) continue;
      form.dataset.draftBound = '1';
      form.addEventListener('input', () => {
        form.dataset.draftDirty = this.workspaceId();
      });
      form.addEventListener('change', () => {
        form.dataset.draftDirty = this.workspaceId();
      });
    }
  }

  captureChromeState() {
    const root = this.container?.querySelector?.('.ws-cmd-topbar');
    if (!root) return;
    this.chromeOpen = Array.from(root.querySelectorAll?.('[data-cmd-disclosure]') || [])
      .filter(node => node.open)
      .map(node => node.getAttribute('data-cmd-disclosure'));
    const active = typeof document === 'undefined' ? null : document.activeElement;
    this.chromeFocus = null;
    if (active && root.contains?.(active)) {
      for (const attribute of [
        'data-cmd-view-mode',
        'data-cmd-give-work',
        'data-cmd-staff-workspace',
        'data-cmd-write-note',
        'data-cmd-ask-assistant',
        'data-cmd-documents-manager',
        'data-cmd-library',
        'data-cmd-settings'
      ]) {
        if (active.hasAttribute?.(attribute))
          this.chromeFocus = { attribute, value: active.getAttribute(attribute) };
      }
      const disclosure = active.closest?.('[data-cmd-disclosure]');
      if (disclosure && active.tagName === 'SUMMARY')
        this.chromeFocus = { disclosure: disclosure.getAttribute('data-cmd-disclosure') };
    }
  }

  bindChromeDisclosures() {
    const root = this.container?.querySelector?.('.ws-cmd-topbar');
    if (!root) return;
    const disclosures = Array.from(root.querySelectorAll?.('[data-cmd-disclosure]') || []);
    const position = node => {
      if (!node.open || typeof window === 'undefined') return;
      const body = node.querySelector('.ws-cmd-disclosure-body');
      if (!body) return;
      const edge = 16;
      const left = node.getBoundingClientRect().left;
      const width = body.getBoundingClientRect().width;
      body.style.right = 'auto';
      body.style.left =
        Math.max(edge, Math.min(left, window.innerWidth - width - edge)) - left + 'px';
    };
    disclosures.forEach(node => {
      node.open = (this.chromeOpen || []).includes(node.getAttribute('data-cmd-disclosure'));
      node.addEventListener('toggle', () => position(node));
      position(node);
      node.addEventListener('keydown', event => {
        if (event.key !== 'Escape' || !node.open) return;
        event.preventDefault();
        event.stopPropagation();
        node.open = false;
        node.querySelector('summary')?.focus();
      });
      node.addEventListener('click', event => {
        if (event.target.closest('button, a')) node.open = false;
      });
    });
    if (typeof document !== 'undefined') {
      if (this.chromeOutsideClick) document.removeEventListener?.('click', this.chromeOutsideClick);
      this.chromeOutsideClick = event =>
        disclosures.forEach(node => {
          if (!node.contains(event.target)) node.open = false;
        });
      document.addEventListener?.('click', this.chromeOutsideClick);
    }
    if (typeof window !== 'undefined') {
      if (this.chromeResize) window.removeEventListener?.('resize', this.chromeResize);
      this.chromeResize = () => disclosures.forEach(position);
      window.addEventListener?.('resize', this.chromeResize);
    }
    const focus = this.chromeFocus;
    this.chromeFocus = null;
    if (focus?.disclosure) {
      disclosures
        .find(node => node.getAttribute('data-cmd-disclosure') === focus.disclosure)
        ?.querySelector('summary')
        ?.focus?.({ preventScroll: true });
    } else if (focus) {
      Array.from(root.querySelectorAll?.('[' + focus.attribute + ']') || [])
        .find(node => node.getAttribute(focus.attribute) === focus.value)
        ?.focus?.({ preventScroll: true });
    }
  }

  bindIdentityControls(root = this.container && this.container.querySelector('.ws-cmd-topbar')) {
    if (!root) return;

    root.addEventListener('click', event => {
      if (event.target.closest('[data-cmd-write-note]')) {
        this.page?.showNoteModal();
        return;
      }
      const ask = event.target.closest('[data-cmd-ask-assistant]');
      if (ask) {
        const panel = window.PersonalAssistantPanel;
        if (isOrdinaryWorkspace(this.page?.workspace) && panel?.openWorkspaceConversation)
          panel.openWorkspaceConversation(ask, this.page.workspace.id);
        else if (panel?.open(ask)) panel.choosePersonal();
        return;
      }
      const library = event.target.closest('[data-cmd-library]');
      if (library) {
        openDocumentsLibrary(this.page, library);
        return;
      }
      if (event.target.closest('[data-cmd-documents-manager]')) {
        this.page?.documentsManager?.open();
        return;
      }
      if (event.target.closest('[data-cmd-staff-workspace]')) {
        void this.page?.openAddAgentModal?.();
        return;
      }
      const giveWork = event.target.closest('[data-cmd-give-work]');
      if (giveWork) {
        this.page?.showAddTaskModal?.({ trigger: giveWork });
        return;
      }
      const panelDoor = event.target.closest('[data-cmd-settings]');
      if (panelDoor) {
        this.openWorkspacePanel('settings', panelDoor);
        return;
      }
      const settingsOwner = event.target.closest('[data-cmd-settings-owner]');
      if (settingsOwner) {
        this.openStatModal(settingsOwner.getAttribute('data-cmd-settings-owner'), settingsOwner);
        return;
      }
      const relinkAnchor = event.target.closest('[data-cmd-relink-anchor]');
      if (relinkAnchor) {
        event.preventDefault();
        void this.page?.promptRelinkDirectory(
          relinkAnchor.getAttribute('data-cmd-relink-anchor'),
          'reference',
          relinkAnchor
        );
        return;
      }
      const openProjectBtn = event.target.closest('[data-cmd-open-project]');
      if (openProjectBtn) {
        const page = this.page || {};
        if (!openProjectBtn.disabled && typeof page.openProject === 'function') {
          void page.openProject();
        }
        return;
      }
      const moreToggle = event.target.closest('[data-cmd-plugin-more]');
      if (moreToggle) {
        this.togglePluginMoreMenu(moreToggle.getAttribute('aria-expanded') !== 'true');
        return;
      }
      const moreItem = event.target.closest('[data-cmd-plugin-more-item]');
      if (moreItem) {
        this.togglePluginMoreMenu(false);
        this.setCommandViewMode(moreItem.getAttribute('data-cmd-plugin-more-item'), {
          focus: false
        });
        return;
      }
      const viewBtn = event.target.closest('[data-cmd-view-mode]');
      if (viewBtn) {
        this.setCommandViewMode(viewBtn.getAttribute('data-cmd-view-mode'), { focus: false });
        return;
      }
      const editBtn = event.target.closest('[data-cmd-edit-identity]');
      if (editBtn) {
        const field = editBtn.getAttribute('data-cmd-edit-identity');
        // "Edit description" now opens the full Workspace Intent editor (description +
        // systems + capabilities + key context), which replaced the Intent & Setup tab.
        // Name and tags keep their lightweight inline editors.
        if (field === 'description') {
          this.openStatModal('intent', editBtn);
        } else {
          this.startIdentityEdit(field);
        }
        return;
      }
      const toggleBtn = event.target.closest('[data-cmd-toggle-description]');
      if (toggleBtn) {
        this.identityExpanded = !this.identityExpanded;
        this.render();
        return;
      }
      const cancelBtn = event.target.closest('[data-cmd-cancel-identity]');
      if (cancelBtn) {
        this.cancelIdentityEdit();
        return;
      }
      const saveTagsBtn = event.target.closest('[data-cmd-save-tags]');
      if (saveTagsBtn) {
        this.saveCommandTags();
      }
    });

    root.addEventListener('submit', event => {
      const form = event.target.closest('[data-cmd-identity-form]');
      if (!form) return;
      event.preventDefault();
      const mode = form.getAttribute('data-cmd-identity-form');
      if (mode === 'name' || mode === 'description') {
        const input = form.querySelector('[data-cmd-identity-input]');
        this.saveIdentityField(mode, input ? input.value : '');
      }
    });

    root.addEventListener('keydown', event => {
      if (event.key === 'Escape' && event.target.closest('[data-cmd-identity-form]')) {
        event.preventDefault();
        this.cancelIdentityEdit();
      }
      if (
        event.key === 'Enter' &&
        event.target.matches('textarea[data-cmd-identity-input]') &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        this.saveIdentityField('description', event.target.value);
      }
    });
  }

  startIdentityEdit(mode) {
    const nextMode = String(mode || '').trim();
    if (!['name', 'description', 'tags'].includes(nextMode)) return;
    this.identityEditMode = nextMode;
    this.commandTagError = '';
    if (nextMode === 'tags') this.commandTagDraft = this.workspaceTags();
    this.render();
    const input = this.container && this.container.querySelector('[data-cmd-identity-input]');
    if (input && typeof input.focus === 'function') {
      try {
        input.focus({ preventScroll: true });
      } catch (err) {
        input.focus();
      }
      if (typeof input.select === 'function') input.select();
    }
  }

  cancelIdentityEdit() {
    this.identityEditMode = '';
    this.identitySaving = false;
    this.commandTagError = '';
    this.commandTagDraft = [];
    this.destroyCommandTagInput();
    this.render();
  }

  async saveIdentityField(mode, value) {
    const page = this.page || {};
    if (typeof page.saveWorkspaceIdentityField !== 'function') return;
    const ws = page.workspace || {};
    const currentValue =
      mode === 'description' ? String(ws.description || '') : String(ws.name || '');
    this.identitySaving = true;
    const result = await page.saveWorkspaceIdentityField(mode, value, { currentValue });
    this.identitySaving = false;
    if (result && (result.error || result.invalid)) {
      this.render();
      return;
    }
    this.identityEditMode = '';
    this.render();
  }

  mountCommandTagInput() {
    if (this.identityEditMode !== 'tags' || this.commandTagInput) return;
    const mount = this.container && this.container.querySelector('[data-cmd-tags-mount]');
    if (!mount || !window.OriTagInput?.createTagInput) return;
    this.commandTagInput = window.OriTagInput.createTagInput({
      container: mount,
      initialTags: this.commandTagDraft,
      onChange: tags => {
        this.commandTagDraft = tags;
        this.commandTagError = '';
      }
    });
    this.commandTagInput?.focus?.();
  }

  destroyCommandTagInput() {
    if (!this.commandTagInput) return;
    try {
      this.commandTagInput.destroy?.();
    } catch (err) {
      /* no-op */
    }
    this.commandTagInput = null;
  }

  async saveCommandTags() {
    const page = this.page || {};
    if (typeof page.saveWorkspaceTagList !== 'function') return;
    const tags = this.commandTagInput ? this.commandTagInput.getTags() : this.commandTagDraft;
    this.identitySaving = true;
    this.commandTagError = '';
    try {
      await page.saveWorkspaceTagList(tags);
      this.identityEditMode = '';
      this.commandTagDraft = [];
      this.destroyCommandTagInput();
    } catch (error) {
      this.commandTagError = error.message || 'Failed to update tags';
    } finally {
      this.identitySaving = false;
      this.render();
    }
  }

  bindReadout() {
    const root = this.container && this.container.querySelector('.ws-cmd-readout');
    if (!root) return;
    root.addEventListener('click', event => {
      const sectionBtn = event.target.closest('[data-cmd-section]');
      if (!sectionBtn) return;
      const section = sectionBtn.getAttribute('data-cmd-section');
      // Tickets is a view mode, not a stat modal, so its tile switches the
      // view rather than opening a panel over it.
      if (section === 'tickets') {
        this.setCommandViewMode('tickets', { focus: false });
        return;
      }
      this.openStatModal(section, sectionBtn);
    });
  }

  bindMissionPanel() {
    const root = this.container && this.container.querySelector('.ws-cmd-mission');
    if (!root) return;
    root.addEventListener('click', event => {
      const btn = event.target.closest('[data-cmd-mission-action]');
      if (!btn) return;
      const action = btn.getAttribute('data-cmd-mission-action');
      const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
      if (action === 'edit' && mission && typeof mission.openGoalModal === 'function') {
        mission.openGoalModal();
      } else if (action === 'run' && mission && typeof mission.runNow === 'function') {
        mission.runNow(btn);
      } else if (mission && typeof mission.cardAction === 'function') {
        // The Goal card's own blocks (assessment, suggested charter).
        mission.cardAction(action, btn);
      }
    });
    // A render replaced the card: keep the person on the button they were on.
    const { attribute, value } = this.overviewFocus || {};
    if (attribute === 'data-cmd-mission-action')
      root
        .querySelector('[data-cmd-mission-action="' + value + '"]')
        ?.focus({ preventScroll: true });
  }

  syncMissionPanel() {
    const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
    if (!mission) return;
    if (typeof mission.renderCommandSurfaces === 'function') {
      mission.renderCommandSurfaces();
    }
    // The Command view is the primary mission surface, but the mission module's
    // initial auto-load is gated on the legacy Detailed goal card
    // (#workspace-detail-goal-card), which no longer exists — so without this the
    // panel sits at "Loading" until the user opens the Goal Settings tab. Kick
    // off the first load ourselves when no state has been fetched yet.
    if (
      !this._missionLoadKicked &&
      typeof mission.getState === 'function' &&
      !mission.getState() &&
      typeof mission.reload === 'function'
    ) {
      this._missionLoadKicked = true;
      Promise.resolve(mission.reload()).catch(() => {
        // Let a later render retry if the first load failed.
        this._missionLoadKicked = false;
      });
    }
  }

  // ---------- stat manager modal (agents / tasks / mcp / skills) ----------

  statSectionMeta(section) {
    switch (String(section || '')) {
      case 'watchtower':
        return { title: 'Watchtower', addLabel: '' };
      case 'calendar-ops':
        return { title: calendarStationTitle(this.calendarOpsPortalState()), addLabel: '' };
      case CONTACTS_STATION:
        return { title: 'Contacts', addLabel: '' };
      case DAILY_BRIEF_STATION:
        return { title: 'Daily Brief', addLabel: '' };
      case MEMORY_STATION:
        return { title: HQ_LABELS.memory, addLabel: '' };
      // Only the map opens it (openNoteInventory); every other door to the
      // Notes station goes to /my-notes.
      case NOTES_STATION:
        return { title: NOTE_INVENTORY_TITLE, addLabel: '' };
      case WORKSPACE_NOTES_STATION:
        return { title: 'Notes', addLabel: '' };
      case 'agents':
        return { title: 'Agents', addLabel: '＋ Add Agent' };
      case 'tasks':
        return {
          title: this.taskModalShowAll ? 'Tickets' : 'Open Tickets',
          addLabel: '＋ Add Ticket'
        };
      case 'mcp':
        return { title: 'MCP Servers', addLabel: '＋ Add MCP' };
      case 'skills':
        return { title: 'Skills', addLabel: '＋ Add Skill' };
      case 'tools':
        return { title: 'Tools', addLabel: '' };
      case 'settings':
        return { title: 'Manager Settings', addLabel: '' };
      case 'mission':
        return { title: 'Goal Settings', addLabel: '' };
      case 'triggers':
        return { title: 'Triggers', addLabel: '' };
      case 'intent':
        return { title: 'Workspace Intent', addLabel: '' };
      default:
        return null;
    }
  }

  openStatModal(sectionKey, trigger) {
    const section = String(sectionKey || '').trim();
    if (!this.statSectionMeta(section)) return;
    this.statModalSection = section;
    if (section === 'tasks') {
      this.taskModalShowAll = false;
      this.taskModalBoardMode = false;
    }
    if (section === 'tools') {
      this.activeToolsTab = this.toolsTab(this.activeToolsTab).key;
    }
    this._memoryPanelLoaded = false;
    this._configModalVisit = '';
    this.statModalTrigger = trigger || null;
    const el = this.ensureStatModal();
    if (!el) return;
    // Un-hide before rendering the body: mounting the live config surface into the
    // MCP/Skills modal is gated on the modal being visible (syncConfigModalSurface).
    el.hidden = false;
    this.renderStatModalBody();
    this.setCommandBackgroundInert(true);
    workspaceOverlayCoordinator().open({
      id: 'workspace-command-manager',
      kind: 'modal',
      container: el,
      // The coordinator releases body-level inertness before returning focus.
      trigger: trigger
        ? { focus: () => this.resolveStatModalTrigger(trigger)?.focus?.({ preventScroll: true }) }
        : null,
      canEscape: () => this.canCloseStatModal(),
      onClose: info => {
        el.hidden = true;
        if (info.reason === 'closed') this.closeStatModal({ coordinated: true });
      },
      onResume: () => {
        el.hidden = false;
      }
    });
    const panel = el.querySelector('.ws-cmd-modal-panel');
    if (panel && typeof panel.focus === 'function') {
      try {
        panel.focus({ preventScroll: true });
      } catch (err) {
        panel.focus();
      }
    }
  }

  canCloseStatModal() {
    if (typeof document === 'undefined') return true;
    return !['workspace-detail-intent-form', 'workspace-detail-settings-form'].some(
      id => document.getElementById?.(id)?.dataset?.draftDirty === this.workspaceId()
    );
  }

  closeStatModal({ coordinated = false } = {}) {
    if (
      !coordinated &&
      !this.canCloseStatModal() &&
      !window.confirm('Close this editor? Unsaved changes remain until you leave this workspace.')
    )
      return;
    if (!coordinated && workspaceOverlayCoordinator().close('workspace-command-manager')) return;
    const trigger = this.statModalTrigger;
    const wasSection = this.statModalSection;
    const wasBoard = this.taskModalBoardMode;
    const wasConfig = this.sectionUsesConfigSurface(wasSection);
    const wasTools = wasSection === 'tools';
    this.statModalSection = '';
    this.statModalTrigger = null;
    this.taskModalBoardMode = false;
    // Hand the live board node back to its Detailed home before hiding.
    if (wasBoard) {
      this.restoreSharedSurface('board');
      const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
      if (page && typeof page.setView === 'function') page.setView('list');
    }
    // Hand the live config surface back, then re-offer it to the Systems rail if it is
    // still expanded on a config-host tab (single-node arbitration — see PRD FR6.26).
    if (wasConfig) {
      this.releaseConfigModalSurface();
    }
    if (wasTools) {
      this.releaseToolsModalSurface();
    }
    if (this.statModalEl) this.statModalEl.hidden = true;
    this.setCommandBackgroundInert(false);
    // A station's registry entry says what its panel's closing means (the
    // Daily Brief stops polling; Memory repaints its building and re-reads).
    // It runs after the modal is hidden and before focus returns, so a
    // repaint lands focus on the new building.
    const station = this.mapStationRegistry().find(entry => entry.key === wasSection);
    if (station && typeof station.onPanelClosed === 'function') station.onPanelClosed();
    const opener = this.resolveStatModalTrigger(trigger);
    if (!coordinated && opener && typeof opener.focus === 'function') opener.focus();
  }

  // render() takes the open stat modal out of the container and puts it back,
  // and a modal hosting a shared surface re-mounts it, so focus inside falls
  // to <body> on the way, taking Escape and the focus trap with it. The
  // focused control gets focus back (a node of the shared surface survives the
  // move, caret included); one that was rebuilt hands focus to the panel.
  captureStatModalFocus() {
    this._statModalFocus = null;
    if (!this.statModalSection || !this.statModalEl || typeof document === 'undefined') return;
    const active = document.activeElement;
    if (!active || typeof this.statModalEl.contains !== 'function') return;
    if (!this.statModalEl.contains(active)) return;
    const caret =
      typeof active.selectionStart === 'number'
        ? [active.selectionStart, active.selectionEnd]
        : null;
    this._statModalFocus = { el: active, caret };
  }

  restoreStatModalFocus() {
    const saved = this._statModalFocus;
    this._statModalFocus = null;
    if (!saved || !this.statModalSection || !this.statModalEl) return;
    if (typeof document === 'undefined' || document.activeElement === saved.el) return;
    const target = saved.el.isConnected
      ? saved.el
      : this.statModalEl.querySelector('.ws-cmd-modal-panel');
    if (!target || typeof target.focus !== 'function') return;
    try {
      target.focus({ preventScroll: true });
    } catch (err) {
      target.focus();
    }
    if (target === saved.el && saved.caret && typeof target.setSelectionRange === 'function') {
      try {
        target.setSelectionRange(saved.caret[0], saved.caret[1]);
      } catch (err) {
        /* not a text control */
      }
    }
  }

  // render() rebuilds the container, so the element that opened a panel may be
  // gone by the time the panel closes. A station's opener is found again by its
  // key, so focus still returns to where the user was.
  resolveStatModalTrigger(trigger) {
    if (!trigger) return null;
    // A building on the map or rail, a card in the HQ's stations grid
    // (PRD 766) or a Flow map node (PRD 767), rebuilt by a render while its
    // panel was open.
    const has = name => typeof trigger.hasAttribute === 'function' && trigger.hasAttribute(name);
    if (
      has('data-cmd-settings') ||
      has('data-cmd-settings-owner') ||
      has('data-cmd-edit-identity')
    ) {
      return this.container?.querySelector?.('[data-cmd-settings]') || null;
    }
    if (
      has('data-hq-firstvisit-action') &&
      trigger.getAttribute('data-hq-firstvisit-action') === 'open'
    ) {
      return this.firstVisit?.door() || null;
    }
    if (trigger.isConnected !== false) return trigger;
    const attr = has('data-office-action')
      ? 'data-office-action'
      : has('data-cmd-hq-card')
        ? 'data-cmd-hq-card'
        : has('data-cmd-flow-node')
          ? 'data-cmd-flow-node'
          : 'data-cmd-hq-station';
    const key = typeof trigger.getAttribute === 'function' ? trigger.getAttribute(attr) : '';
    if (!key || !this.container || typeof this.container.querySelectorAll !== 'function') {
      return null;
    }
    const kind = trigger.classList ? trigger.classList[0] : '';
    const matches = Array.from(this.container.querySelectorAll('[' + attr + ']')).filter(
      el => el.getAttribute(attr) === key
    );
    return matches.find(el => el.classList && el.classList[0] === kind) || matches[0] || null;
  }

  setCommandBackgroundInert(isInert) {
    if (!this.container || !this.container.children) return;
    Array.from(this.container.children).forEach(child => {
      if (child === this.statModalEl) return;
      if (isInert) {
        child.setAttribute('aria-hidden', 'true');
        try {
          child.inert = true;
        } catch (err) {
          /* inert may be readonly in tests */
        }
      } else {
        child.removeAttribute('aria-hidden');
        try {
          child.inert = false;
        } catch (err) {
          /* inert may be readonly in tests */
        }
      }
    });
  }

  modalFocusableElements() {
    const panel = this.statModalEl && this.statModalEl.querySelector('.ws-cmd-modal-panel');
    if (!panel || typeof panel.querySelectorAll !== 'function') return [];
    return Array.from(
      panel.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(el => el && !el.hidden && typeof el.focus === 'function');
  }

  trapStatModalFocus(event) {
    if (!event || event.key !== 'Tab') return;
    const focusable = this.modalFocusableElements();
    if (!focusable.length) {
      event.preventDefault();
      const panel = this.statModalEl && this.statModalEl.querySelector('.ws-cmd-modal-panel');
      if (panel && typeof panel.focus === 'function') panel.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
    if (event.shiftKey && activeEl === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && activeEl === last) {
      event.preventDefault();
      first.focus();
    }
  }

  ensureStatModal() {
    if (this.statModalEl) return this.statModalEl;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const el = document.createElement('div');
    el.className = 'ws-cmd ws-cmd-modal';
    el.hidden = true;
    el.innerHTML =
      '<div class="ws-cmd-modal-backdrop" data-cmd-modal-action="close"></div>' +
      '<div class="ws-cmd-modal-panel" role="dialog" aria-modal="true" tabindex="-1"></div>';
    el.addEventListener('click', event => {
      const toolsTab = event.target.closest('[data-cmd-tools-tab]');
      if (toolsTab) {
        this.setToolsTab(toolsTab.getAttribute('data-cmd-tools-tab'));
        return;
      }
      const sharedAssistantBtn = event.target.closest('[data-shared-assistant-add]');
      if (sharedAssistantBtn) {
        void this.addSharedAssistantFromOffer(sharedAssistantBtn);
        return;
      }
      const btn = event.target.closest('[data-cmd-modal-action]');
      if (!btn) return;
      this.handleStatModalAction(
        btn.getAttribute('data-cmd-modal-action'),
        btn.getAttribute('data-cmd-id')
      );
    });
    el.addEventListener('keydown', event => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        this.closeStatModal();
        return;
      }
      this.trapStatModalFocus(event);
    });
    this.statModalEl = el;
    document.body.appendChild(el);
    return el;
  }

  renderStatModalBody() {
    const el = this.statModalEl;
    if (!el || typeof el.querySelector !== 'function') return;
    const panel = el.querySelector('.ws-cmd-modal-panel');
    if (!panel) return;
    const meta = this.statSectionMeta(this.statModalSection);
    if (meta) panel.setAttribute('aria-label', meta.title);
    const boardMode = this.statModalSection === 'tasks' && this.taskModalBoardMode;
    if (panel.classList) panel.classList.toggle('is-board', boardMode);
    // Config-surface and Tools modals get the wide panel treatment.
    const isConfig = this.statModalHoldsSharedSurface();
    if (panel.classList) panel.classList.toggle('is-config', isConfig);
    // A station's panel (Daily Brief, Memory) is a tall reading surface with
    // its own width (FR10); the Daily Brief panel is also live DOM with its
    // own controller, so it is attached rather than re-serialized on every
    // repaint.
    const isBrief = this.statModalSection === DAILY_BRIEF_STATION;
    // The note inventory is live DOM too, for the same reason.
    const isInventory = this.statModalSection === NOTES_STATION;
    const isWorkspaceNotes = this.statModalSection === WORKSPACE_NOTES_STATION;
    if (panel.classList) {
      panel.classList.toggle(
        'is-station',
        this.mapStationRegistry().some(entry => entry.key === this.statModalSection)
      );
      panel.classList.toggle('is-daily-brief', isBrief);
      panel.classList.toggle('is-memory', this.statModalSection === MEMORY_STATION);
      panel.classList.toggle('is-note-inventory', isInventory);
      panel.classList.toggle('is-workspace-notes', isWorkspaceNotes);
    }
    if (isBrief) this.mountDailyBriefPanel(panel);
    else if (isInventory) this.mountNoteInventory(panel);
    else if (isWorkspaceNotes) this.mountWorkspaceNotes(panel);
    else panel.innerHTML = this.statModalHTML(this.statModalSection);
    this.syncBoardSurface();
    this.syncConfigModalSurface();
    this.syncToolsModalSurface();
    this.mountTaskFilterBar();
  }

  /**
   * Shows or hides the Tickets view.
   *
   * Tickets is a view MODE, not a relocated panel: its surface is real DOM
   * with bound listeners that lives beside the command container and is simply
   * shown or hidden. Nothing is moved, so nothing can be orphaned by a missed
   * restore — the failure this page's shared-surface pattern invites.
   */
  syncTicketsView() {
    if (typeof document === 'undefined') return;
    const surface = document.getElementById('workspace-detail-tickets-surface');
    if (!surface) return;

    const active = this.viewMode === 'tickets';
    surface.hidden = !active;
    if (surface.style) surface.style.display = active ? '' : 'none';
    if (!active) {
      this.ticketsViewLoaded = false;
      return;
    }

    // Load on ENTRY only. This runs from render(), which fires again on every
    // workspace refresh — including the one a ticket transition triggers — so
    // reloading unconditionally turned a single board move into five list
    // fetches, throwing away the user's scroll and filter work each time. The
    // Tickets module refreshes itself after its own mutations; entering the
    // view is the only moment this owns.
    if (this.ticketsViewLoaded) return;
    const tickets = typeof window !== 'undefined' ? window.WorkspaceHubTickets : null;
    if (!tickets) return;
    this.ticketsViewLoaded = true;
    tickets.init();
    Promise.resolve(tickets.load()).catch(() => {
      /* the module renders its own error state */
    });
  }

  syncFilesView() {
    const host = typeof document !== 'undefined' && document.getElementById('workspace-files-view');
    if (!host) return;
    const root = this.page?.workspace;
    if (this.filesView && this.filesView.root.id !== root?.id) {
      this.filesView.leave();
      this.filesView = null;
    }
    if (this.viewMode !== 'files' || !root?.id) {
      // A review asked for waits only while Files is still coming up.
      if (this.viewMode !== 'files') this.pendingTicketMove = null;
      this.filesView?.leave();
      host.hidden = true;
      return;
    }
    host.hidden = false;
    this.filesView ??= new WorkspaceFilesView(
      host,
      root,
      (element, entryID) => this.openLibrarySetupSheet(element, null, '', entryID),
      this.filesDoors()
    );
    const home = (this.groupTemplateStatus || root.group_template)?.kind === 'managed_home';
    this.filesView.enter(root, home);
    this.openPendingTicketMove();
  }

  // The page's own flows, offered by the Files tab. Copying, linking and
  // unlinking stay where they are; the tab repaints what they changed.
  filesDoors() {
    const page = this.page;
    this.stopFilesAdded?.();
    this.stopFilesAdded = page?.onFilesAdded?.(result => {
      if (!result.added) return;
      // Added from the Files tab: the file is selected and shown there, as
      // "View in Files" does for an upload from the Map.
      this.filesView?.refreshStored(this.viewMode === 'files' ? result.paths?.[0] || '' : '');
    });
    this.stopNotesLoaded?.();
    this.stopNotesLoaded = page?.onNotesLoaded?.(() => this.filesView?.refreshNotes());
    const selectNotes = ids => {
      if (page) page.selectedNoteIds = new Set(ids.map(String));
    };
    // The note editor is the page's Bootstrap modal; closing it gives focus
    // back to the control that opened it, or the row in its place.
    const returnFocus = trigger => {
      const editor =
        typeof document === 'undefined' ? null : document.getElementById('noteEditorModal');
      editor?.addEventListener(
        'hidden.bs.modal',
        () => {
          if (trigger?.isConnected) trigger.focus({ preventScroll: true });
          else if (this.filesView?.controller) this.filesView.focusRow(this.filesView.focusKey);
        },
        { once: true }
      );
    };
    return {
      newNote: trigger => {
        returnFocus(trigger);
        page?.showNoteModal?.();
      },
      editNote: (id, trigger) => {
        returnFocus(trigger);
        page?.editNote?.(id);
      },
      copyNotes: async ids => {
        selectNotes(ids);
        await page?.copySelectedNotesToClipboard?.();
      },
      // The page's own confirmation names how many notes ("Delete 2 notes?").
      deleteNotes: async ids => {
        selectNotes(ids);
        await page?.deleteSelectedNotes?.();
      },
      projectEntry: () => this.projectEntry(),
      runProjectAction: (kind, key, trigger) => this.runProjectEntryAction(kind, key, trigger),
      moveChanged: (owner, link) => {
        if (page?.workspaceId === owner) void page.linkedLooks?.downloads?.refresh(link);
      },
      openTicket: (owner, id) => this.openTicketFromFiles(owner, id),
      // Where Check protection leads for a workspace: the backup check's own door.
      protectionRoute: async owner => {
        const tickets = window.WorkspaceHubTickets;
        try {
          return { route: tickets.backupProtectionRoute(await tickets.api.protection(owner)) };
        } catch (error) {
          return { why: `Ori could not read this folder’s protection: ${error.message}` };
        }
      },
      // The counts beside Tickets and on the Goal card follow a move and its Undo.
      ticketChanged: owner => {
        const name = window.WorkspaceHubTickets?.CHANGED_EVENT;
        if (name) window.dispatchEvent(new CustomEvent(name, { detail: { studioId: owner } }));
      },
      isDownloads: (id, link) =>
        id === page?.workspaceId && page.directories?.some(dir => dir.id === link && dir.downloads),
      downloadsListing: (link, reading) => page.linkedLooks?.downloads?.fromFiles(link, reading),
      // A linked folder's look: its sign on the row and its one action.
      lookSign: dirId => this.folderLookSign(dirId),
      lookAction: dirId => this.linkedLookActionLabel(dirId),
      runLook: (dirId, trigger) => this.runLinkedLook(dirId, trigger),
      // A Base upload can have a storage prefix. Keep the actual path in
      // the breadcrumb and use the familiar title above the preview.
      storedFileTitle: (owner, path) => {
        if (!page?.interestBase || page.workspaceId !== owner || !path) return '';
        return page.files?.find(
          file =>
            !file.vault_reference &&
            !file.deleted_at &&
            file.workspace_id === owner &&
            file.file_meta?.relative_path === path
        )?.title;
      },
      addFiles: trigger => page?.showFileModal?.(trigger),
      linkFolder: (trigger, onLinked) => page?.showLinkFolderDialog?.({ onLinked }),
      unlinkFolder: id => page?.deleteDirectory?.(id, 'reference'),
      relinkFolder: async (id, trigger) => {
        await page?.promptRelinkDirectory?.(id, 'reference', trigger);
        this.filesView?.refreshLinks(this.workspaceId());
      }
    };
  }

  // The project folder's actions and protection note, for the Files tab's row
  // of that folder (FR-55). dirId is '' when the project folder is this
  // workspace's own folder or a project path without a link.
  projectEntry() {
    const html = this.projectEntryActionsHTML() + this.protectionFactHTML();
    if (!html) return null;
    const project = this.folderRowData().find(
      dir => this.folderRole(dir).className === 'is-project'
    );
    const dirId =
      project && !project.isProjectPathOnly && !project.internal ? String(project.id || '') : '';
    return { dirId, html };
  }

  // The agent in charge of this workspace, by name, or ''.
  commanderName() {
    const page = this.page || {};
    return (
      (page.buildAgentGroups?.() || []).find(group => this.isEntryAgentGroup(group))?.name ||
      page.workspace?.entry_agent_name ||
      page.workspace?.shared_data?.entry_agent_name ||
      ''
    );
  }

  /**
   * Show or hide the custom dashboard view.
   *
   * Like Tickets, the dashboard surface lives OUTSIDE the command container and
   * is only shown or hidden — never moved, never rebuilt. render() replaces the
   * command container's innerHTML on every workspace refresh; if the frame lived
   * in there it would be destroyed and reloaded each time, dropping the bridge
   * and whatever state the dashboard was holding (FR24).
   *
   * Mounting is idempotent in the host, so calling this on every render costs
   * nothing after the first: switching to Details and back keeps the same frame
   * and the same live session within a page visit (FR25).
   */
  syncDashboardView() {
    if (typeof document === 'undefined') return;
    const surface = document.getElementById('workspace-detail-dashboard-surface');
    if (!surface) return;

    const pluginTab = isPluginDashboardMode(this.viewMode);
    const active = this.viewMode === 'dashboard' || pluginTab;
    surface.hidden = !active;
    if (surface.style) surface.style.display = active ? '' : 'none';
    const host = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    // Every mounted dashboard frame is kept (switching tabs must not reload
    // one); only the one on screen is told it is visible.
    const visibleKey = !active
      ? ''
      : pluginTab
        ? this.pluginDashboardEntry(this.viewMode)?.surface?.key || ''
        : CUSTOM_DASHBOARD_SURFACE_KEY;
    host?.setInlineVisible?.(visibleKey);
    this.showDashboardFrameHost(surface, pluginTab ? visibleKey : '');
    if (!active) return;
    if (pluginTab) {
      this.syncPluginDashboardView(surface, host);
      return;
    }
    surface.setAttribute?.('aria-label', 'Workspace dashboard');

    const container = surface.querySelector('[data-cmd-dashboard-host]');
    const status = surface.querySelector('[data-cmd-dashboard-status]');
    const fail = message => {
      if (!status) return;
      status.textContent = message;
      status.hidden = false;
    };
    if (!host || typeof host.mountInline !== 'function' || !container) {
      fail('The dashboard host is unavailable on this page.');
      return;
    }

    // The server resolved the dashboard but refused it — an empty, oversized,
    // or unreadable file. Its description names the file and the reason, which
    // is the only debugging signal the user gets from an opaque frame.
    const entry = this.customDashboardSurface();
    if (entry && entry.available === false) {
      // Only this dashboard's frame: plugin dashboards keep theirs.
      void host.unmountInline(CUSTOM_DASHBOARD_SURFACE_KEY);
      if (container.replaceChildren) container.replaceChildren();
      fail(entry.description || 'Ori could not open this workspace dashboard.');
      return;
    }

    if (status) {
      status.textContent = '';
      status.hidden = true;
    }
    Promise.resolve(host.mountInline(CUSTOM_DASHBOARD_SURFACE_KEY, container))
      .then(mounted => {
        if (mounted) return;
        // The user authored this file; naming the path is the only debugging
        // signal they get from an opaque frame.
        fail(
          'Ori could not open this workspace dashboard. Check that ' +
            '.ori/dashboard/index.html exists in the workspace folder and is readable.'
        );
      })
      .catch(() => {
        fail('Ori could not open this workspace dashboard.');
      });
  }

  /**
   * Show exactly one dashboard frame host: the user's own when pluginKey is
   * empty, otherwise that plugin's. The others stay mounted, hidden.
   */
  showDashboardFrameHost(region, pluginKey) {
    const userHost = region.querySelector('[data-cmd-dashboard-host]');
    if (userHost) userHost.hidden = Boolean(pluginKey);
    for (const node of Array.from(
      region.querySelectorAll?.('[data-cmd-plugin-dashboard-host]') || []
    )) {
      node.hidden = !pluginKey || node.getAttribute('data-cmd-plugin-dashboard-host') !== pluginKey;
    }
    const userStatus = region.querySelector('[data-cmd-dashboard-status]');
    if (userStatus && pluginKey) userStatus.hidden = true;
    const pluginStatus = region.querySelector('[data-cmd-plugin-dashboard-status]');
    if (pluginStatus && !pluginKey) pluginStatus.hidden = true;
  }

  /** The frame host for one plugin dashboard, created on first use. */
  pluginDashboardFrameHost(region, key) {
    for (const node of Array.from(region.querySelectorAll('[data-cmd-plugin-dashboard-host]'))) {
      if (node.getAttribute('data-cmd-plugin-dashboard-host') === key) return node;
    }
    const node = document.createElement('div');
    node.className = 'ws-cmd-dashboard-frame-host';
    node.setAttribute('data-cmd-plugin-dashboard-host', key);
    region.appendChild(node);
    return node;
  }

  /** Ori's own message above a plugin dashboard that could not open. */
  pluginDashboardStatus(region) {
    const existing = region.querySelector('[data-cmd-plugin-dashboard-status]');
    if (existing) return existing;
    const node = document.createElement('div');
    node.className = 'ws-cmd-dashboard-status ws-cmd-plugin-dashboard-status';
    node.setAttribute('data-cmd-plugin-dashboard-status', '');
    node.setAttribute('role', 'alert');
    node.hidden = true;
    const message = document.createElement('p');
    message.className = 'ws-cmd-plugin-dashboard-message';
    message.setAttribute('data-cmd-plugin-dashboard-message', '');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'modern-btn modern-btn-secondary';
    retry.setAttribute('data-cmd-plugin-dashboard-retry', '');
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => void this.retryPluginDashboard());
    node.append(message, retry);
    region.insertBefore(node, region.firstChild);
    return node;
  }

  /** The failure memo key: a new plugin generation gets a fresh attempt. */
  pluginDashboardAttemptKey(entry) {
    return entry.surface.key + '@' + String(entry.surface?.plugin?.generation || '');
  }

  /**
   * Mount the plugin dashboard for the current `plugin:<id>` tab. A page that
   * cannot open never leaves a blank panel: Ori says which plugin's page
   * failed and offers Retry (plugin dashboards PRD 15). A failure is kept
   * until Retry or a new plugin generation, so a background re-render does not
   * hammer a broken page.
   */
  syncPluginDashboardView(region, host) {
    const entry = this.pluginDashboardEntry(this.viewMode);
    const status = this.pluginDashboardStatus(region);
    if (!entry) {
      // The catalog has not answered yet; normalizeCommandViewMode drops the
      // tab to Details if it answers without this dashboard.
      status.hidden = true;
      return;
    }
    region.setAttribute?.('aria-label', entry.label);
    const key = entry.surface.key;
    const container = this.pluginDashboardFrameHost(region, key);
    const show = message => {
      const text = status.querySelector('[data-cmd-plugin-dashboard-message]');
      if (text) text.textContent = message;
      status.hidden = false;
      container.hidden = true;
    };
    const failed = `Ori could not open “${entry.label}” from the ${entry.pluginId} plugin.`;
    this.pluginDashboardFailures ??= new Set();
    if (!host || typeof host.mountInline !== 'function') {
      show(failed);
      return;
    }
    if (entry.surface.available === false) {
      void host.unmountInline?.(key);
      show(`“${entry.label}” from the ${entry.pluginId} plugin is not available right now.`);
      return;
    }
    const attempt = this.pluginDashboardAttemptKey(entry);
    if (this.pluginDashboardFailures.has(attempt)) {
      show(failed);
      return;
    }
    status.hidden = true;
    container.hidden = false;
    const fail = () => {
      this.pluginDashboardFailures.add(attempt);
      if (this.viewMode === entry.mode) show(failed);
    };
    Promise.resolve(host.mountInline(key, container, { probe: true }))
      .then(mounted => {
        if (!mounted) fail();
      })
      .catch(fail);
  }

  /**
   * Move plugin dashboard tabs that do not fit into the "More" menu (plugin
   * dashboards PRD 7). The switcher wraps, so "does not fit" means a tab would
   * start a row below Ori's last own view. Tabs move from the end; Ori's own
   * views never move. With no layout to measure (hidden, or a test document)
   * every tab stays inline.
   */
  fitPluginTabs() {
    const nav = this.container?.querySelector?.('.ws-cmd-view-switch');
    if (!nav) return;
    const plugins = Array.from(nav.querySelectorAll('[data-cmd-plugin-dashboard]'));
    const wrap = nav.querySelector('[data-cmd-plugin-more-wrap]');
    if (!plugins.length || !wrap) return;
    const items = Array.from(nav.querySelectorAll('[data-cmd-plugin-more-item]'));
    const own = Array.from(nav.querySelectorAll('[data-cmd-view-mode]')).filter(
      button => !button.hasAttribute('data-cmd-plugin-dashboard')
    );
    const anchor = own[own.length - 1];
    const place = moved => {
      plugins.forEach((button, index) => {
        button.hidden = index >= plugins.length - moved;
        if (items[index]) items[index].hidden = !button.hidden;
      });
      wrap.hidden = moved === 0;
      const toggle = wrap.querySelector('[data-cmd-plugin-more]');
      const activeInMenu = plugins.some(
        button => button.hidden && button.classList?.contains('is-active')
      );
      toggle?.classList?.toggle('is-active', activeInMenu);
    };
    place(0);
    if (!anchor || typeof anchor.offsetTop !== 'number' || anchor.offsetParent === null) return;
    const row = anchor.offsetTop;
    const fits = element => element.hidden || element.offsetTop <= row + 2;
    for (let moved = 0; moved <= plugins.length; moved++) {
      place(moved);
      if (plugins.every(fits) && (moved === 0 || fits(wrap))) return;
    }
    // Even the "More" button alone is on a new row: everything stays in it.
    place(plugins.length);
  }

  /** Open or close the "More" tab menu; Escape and an outside click close it. */
  togglePluginMoreMenu(open) {
    const wrap = this.container?.querySelector?.('[data-cmd-plugin-more-wrap]');
    const toggle = wrap?.querySelector('[data-cmd-plugin-more]');
    const menu = wrap?.querySelector('[data-cmd-plugin-more-menu]');
    if (!toggle || !menu) return;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!open || typeof document === 'undefined') return;
    // The menu hangs from More's right edge. When More starts a row, that
    // would run it off the left of the window, so it hangs from the left edge
    // instead.
    menu.classList?.remove('is-start');
    const box = menu.getBoundingClientRect?.();
    if (box && box.left < 8) menu.classList?.add('is-start');
    menu.querySelector('[data-cmd-plugin-more-item]:not([hidden])')?.focus?.();
    if (this.boundPluginMoreDismiss) return;
    this.boundPluginMoreDismiss = event => {
      const current = this.container?.querySelector?.('[data-cmd-plugin-more-wrap]');
      const currentMenu = current?.querySelector('[data-cmd-plugin-more-menu]');
      if (!currentMenu || currentMenu.hidden) return;
      if (event.type === 'keydown') {
        if (event.key !== 'Escape') return;
        this.togglePluginMoreMenu(false);
        current.querySelector('[data-cmd-plugin-more]')?.focus?.();
        return;
      }
      if (!current.contains(event.target)) this.togglePluginMoreMenu(false);
    };
    document.addEventListener('click', this.boundPluginMoreDismiss, true);
    document.addEventListener('keydown', this.boundPluginMoreDismiss);
  }

  /** Re-fit the plugin tabs when the window changes width. */
  watchPluginTabFit() {
    if (this.boundPluginTabFit || typeof window === 'undefined') return;
    let frame = 0;
    this.boundPluginTabFit = () => {
      if (frame) return;
      const schedule = window.requestAnimationFrame || (callback => setTimeout(callback, 16));
      frame = schedule(() => {
        frame = 0;
        this.fitPluginTabs();
      });
    };
    window.addEventListener?.('resize', this.boundPluginTabFit);
  }

  /** Retry: re-read the catalog (the plugin may have changed), then remount. */
  async retryPluginDashboard() {
    this.pluginDashboardFailures?.clear();
    const host = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    if (host && typeof host.loadCatalog === 'function') {
      await Promise.resolve(host.loadCatalog()).catch(() => {});
    }
    this.settleDashboardViewMode();
    if (this.active) this.render();
  }

  // Mount the live Workspace config surface into the open MCP/Skills stat modal, showing
  // only the relevant manager pane. Mirrors syncBoardSurface. The single config node is
  // pulled from wherever it currently lives (hidden host or the Systems rail).
  syncConfigModalSurface() {
    const section = this.statModalSection;
    const open = this.statModalEl && !this.statModalEl.hidden;
    if (!this.sectionUsesConfigSurface(section) || !open) return;
    const host = this.statModalEl.querySelector('[data-cmd-config-host]');
    if (!host) return;
    const config = this.mountSharedSurface('config', '#workspace-detail-settings-panel', host);
    if (!config) {
      host.innerHTML =
        '<div class="ws-cmd-modal-empty">Workspace configuration is unavailable.</div>';
      return;
    }
    // is-command-modal hides the config header/tab strip so only the active pane shows.
    if (config.classList) config.classList.add('is-command-modal');
    const tabId = this.configTabIdFor(section);
    if (tabId) this.showConfigTab({ tabId });
    // The memory pane keeps live state (an inline edit, a promote form) and
    // loads once when its panel opens; a background repaint only re-mounts it.
    const visit = this.workspaceId() + ':' + section;
    if (this._configModalVisit !== visit) {
      this.refreshConfigData(section);
      this._configModalVisit = visit;
    }
    this.page?.memoryManager?.showObserve?.(section === MEMORY_STATION && this.isPersonalHQ());
    if (section === MEMORY_STATION) this._memoryPanelLoaded = true;
    // expandMountedConfig must run LAST: refreshConfigData re-collapses the config
    // content, so the rail (syncSystemsSurface) also expands last — mirror that order.
    this.expandMountedConfig(config);
  }

  // Hand the config surface back to its hidden home and, if the Systems rail is still
  // expanded on a config-host tab, re-mount it there so Triggers is not left blank
  // (single-node arbitration).
  releaseConfigModalSurface() {
    this.page?.memoryManager?.showObserve?.(false);
    const record = this.sharedSurfaceAnchors && this.sharedSurfaceAnchors.config;
    if (record && record.node && record.node.classList) {
      record.node.classList.remove('is-command-modal');
    }
    this.restoreSharedSurface('config');
    this.syncSystemsSurface();
  }

  // Mount the active Tools sub-tab into the Tools modal: MCP/Skills/Plugins mount the
  // config surface (showing that pane); Find Tools mounts the tools card. The two shared
  // surfaces ('config' and 'tools') are mutually exclusive inside the modal.
  syncToolsModalSurface() {
    if (this.statModalSection !== 'tools') return;
    const open = this.statModalEl && !this.statModalEl.hidden;
    if (!open) return;
    const host = this.statModalEl.querySelector('[data-cmd-tools-host]');
    if (!host) return;
    const tab = this.toolsTab(this.activeToolsTab);
    if (tab.host === 'capabilities') {
      this.restoreSharedSurface('config');
      this.restoreSharedSurface('tools');
      if (!this.mountCapabilitiesSurface(host, 'ws-cmd-modal-empty')) return;
      return;
    }
    if (tab.host === 'tools') {
      this.restoreSharedSurface('config');
      this.restoreSharedSurface('capabilities');
      const tools = this.mountSharedSurface('tools', '#workspace-detail-tools-card', host);
      if (!tools) {
        host.innerHTML = '<div class="ws-cmd-modal-empty">Find Tools is unavailable.</div>';
        return;
      }
      if (tools.style) tools.style.display = '';
      return;
    }
    this.restoreSharedSurface('tools');
    this.restoreSharedSurface('capabilities');
    const config = this.mountSharedSurface('config', '#workspace-detail-settings-panel', host);
    if (!config) {
      host.innerHTML =
        '<div class="ws-cmd-modal-empty">Workspace configuration is unavailable.</div>';
      return;
    }
    if (config.classList) config.classList.add('is-command-modal');
    const tabId = this.configTabIdFor(tab.key);
    if (tabId) this.showConfigTab({ tabId });
    this.refreshConfigData(tab.key);
    this.expandMountedConfig(config);
  }

  // Mount the one Capabilities catalog node into whichever surface asked for it
  // and make sure it has fresh data. Both the Tools modal and the Systems rail
  // call this, so there is exactly one catalog implementation (FR-17, FR-100).
  mountCapabilitiesSurface(host, emptyClass) {
    const node = this.mountSharedSurface(
      'capabilities',
      '#workspace-detail-capabilities-card',
      host
    );
    if (!node) {
      host.innerHTML = '<div class="' + emptyClass + '">Capabilities are unavailable.</div>';
      return null;
    }
    if (node.style) node.style.display = '';
    const catalog = typeof window === 'undefined' ? null : window.WorkspaceCapabilities;
    if (catalog) {
      const list = node.querySelector ? node.querySelector('#workspace-capabilities-list') : null;
      if (list && typeof catalog.bindHost === 'function') catalog.bindHost(list);
      if (typeof catalog.load === 'function') {
        void Promise.resolve(catalog.load()).then(() => {
          if (list && typeof catalog.renderInto === 'function') catalog.renderInto(list);
        });
      }
    }
    return node;
  }

  setToolsTab(key) {
    this.activeToolsTab = this.toolsTab(key).key;
    this.renderStatModalBody();
  }

  // Close-path for the Tools modal: hand both shared surfaces home and re-offer config to
  // the Systems rail if it is still expanded (single-node arbitration).
  releaseToolsModalSurface() {
    const record = this.sharedSurfaceAnchors && this.sharedSurfaceAnchors.config;
    if (record && record.node && record.node.classList) {
      record.node.classList.remove('is-command-modal');
    }
    this.restoreSharedSurface('config');
    this.restoreSharedSurface('tools');
    this.syncSystemsSurface();
  }

  // A config-surface or the Tools modal currently holds a shared surface on loan.
  statModalHoldsSharedSurface() {
    return (
      this.sectionUsesConfigSurface(this.statModalSection) || this.statModalSection === 'tools'
    );
  }

  ensureTaskFilterBar() {
    if (this.taskFilterBar) return this.taskFilterBar;
    const helper = this.tagFilterHelper();
    if (!helper || typeof helper.createTagFilterBar !== 'function') return null;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const holder = document.createElement('div');
    this.taskFilterBar = helper.createTagFilterBar({
      container: holder,
      label: 'Tags',
      onChange: () => this.renderStatModalBody()
    });
    return this.taskFilterBar;
  }

  mountTaskFilterBar() {
    if (this.statModalSection !== 'tasks' || this.taskModalBoardMode) return;
    const panel = this.statModalEl && this.statModalEl.querySelector('.ws-cmd-modal-panel');
    const host = panel && panel.querySelector('[data-cmd-task-filter]');
    if (!host) return;
    const bar = this.ensureTaskFilterBar();
    if (!bar || !bar.element) return;
    const page = this.page || {};
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    const helper = this.tagFilterHelper();
    if (
      helper &&
      typeof helper.collectTags === 'function' &&
      typeof bar.setAvailableTags === 'function'
    ) {
      bar.setAvailableTags(helper.collectTags(tasks));
    }
    host.innerHTML = '';
    host.appendChild(bar.element);
  }

  syncBoardSurface({ load = false } = {}) {
    const inBoard =
      this.statModalSection === 'tasks' &&
      this.taskModalBoardMode &&
      this.statModalEl &&
      !this.statModalEl.hidden;
    if (!inBoard) {
      this.restoreSharedSurface('board');
      return;
    }
    const host = this.statModalEl.querySelector('[data-cmd-board-host]');
    if (!host) return;
    const board = this.mountSharedSurface('board', '#workspace-detail-tasks-board', host);
    if (!board) {
      host.innerHTML = '<div class="ws-cmd-modal-empty">Board is unavailable.</div>';
      return;
    }
    if (board.style) board.style.display = '';
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (load && page && typeof page.setView === 'function') page.setView('board');
  }

  statModalHTML(section) {
    const meta = this.statSectionMeta(section);
    if (!meta) return '';
    if (section === 'watchtower') return this.watchtowerPanelHTML();
    if (section === 'calendar-ops') return this.calendarOpsPanelHTML();
    if (section === CONTACTS_STATION) return this.contactsPanelHTML();
    // The Tools modal groups every capability provider (MCP, Skills, Plugins) plus the
    // Find Tools discovery flow behind one tabbed surface.
    if (section === 'tools') {
      const tabs = this.toolsTabs();
      const active = this.toolsTab(this.activeToolsTab);
      const tabButtons = tabs
        .map(
          tab =>
            '<button type="button" class="ws-cmd-system-tab' +
            (tab.key === active.key ? ' is-active' : '') +
            '" data-cmd-tools-tab="' +
            escapeHtml(tab.key) +
            '" role="tab" aria-selected="' +
            (tab.key === active.key ? 'true' : 'false') +
            '">' +
            escapeHtml(tab.label) +
            '</button>'
        )
        .join('');
      return (
        '<header class="ws-cmd-modal-head">' +
        '<h3 class="ws-cmd-modal-title">' +
        escapeHtml(meta.title) +
        '</h3>' +
        '<span class="ws-cmd-modal-count">' +
        this.statModalCount('tools') +
        '</span>' +
        '<div class="ws-cmd-modal-head-actions">' +
        '<button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close manager">×</button>' +
        '</div>' +
        '</header>' +
        '<div class="ws-cmd-modal-body ws-cmd-modal-config-body">' +
        '<div class="ws-cmd-system-tabs" role="tablist" aria-label="Workspace tools">' +
        tabButtons +
        '</div>' +
        '<div class="ws-cmd-config-host" data-cmd-tools-host>' +
        '<div class="ws-cmd-modal-empty">Loading ' +
        escapeHtml(active.label) +
        '...</div>' +
        '</div></div>'
      );
    }
    // MCP/Skills mount the live Workspace config surface (full manager) instead of a
    // summary list. The mounted panel carries its own add/edit/delete controls, so the
    // modal header only needs title + count + close (no Add button, no footer link).
    if (this.sectionUsesConfigSurface(section)) {
      // Manager/Goal Settings have no list count; MCP/Skills show their binding count.
      const countChip = this.sectionHasNoCount(section)
        ? ''
        : '<span class="ws-cmd-modal-count">' + this.statModalCount(section) + '</span>';
      return (
        '<header class="ws-cmd-modal-head">' +
        '<h3 class="ws-cmd-modal-title">' +
        escapeHtml(meta.title) +
        '</h3>' +
        countChip +
        '<div class="ws-cmd-modal-head-actions">' +
        '<button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close manager">×</button>' +
        '</div>' +
        '</header>' +
        (section === MEMORY_STATION
          ? '<p class="ws-panel-one-liner" data-memory-one-liner>' +
            escapeHtml(memoryOneLiner({ personalHQ: this.isPersonalHQ() })) +
            '</p>'
          : '') +
        '<div class="ws-cmd-modal-body ws-cmd-modal-config-body">' +
        '<div class="ws-cmd-config-host" data-cmd-config-host>' +
        '<div class="ws-cmd-modal-empty">Loading ' +
        escapeHtml(meta.title) +
        '...</div>' +
        '</div></div>'
      );
    }
    const boardMode = section === 'tasks' && this.taskModalBoardMode;
    const taskFilterHost =
      section === 'tasks'
        ? '<div class="ws-cmd-modal-note-filter" data-cmd-task-filter></div>'
        : '';
    const body = boardMode
      ? '<div class="ws-cmd-modal-body ws-cmd-modal-board-body">' +
        '<div class="ws-cmd-board-host" data-cmd-board-host>' +
        '<div class="ws-cmd-modal-empty">Loading board...</div>' +
        '</div></div>'
      : '<div class="ws-cmd-modal-body">' + taskFilterHost + this.statModalRows(section) + '</div>';
    return (
      '<header class="ws-cmd-modal-head">' +
      '<h3 class="ws-cmd-modal-title">' +
      escapeHtml(meta.title) +
      '</h3>' +
      '<span class="ws-cmd-modal-count">' +
      this.statModalCount(section) +
      '</span>' +
      '<div class="ws-cmd-modal-head-actions">' +
      this.taskViewToggleHTML(section) +
      (boardMode ? '' : this.statModalFilterToggleHTML(section)) +
      '<button type="button" class="ws-cmd-modal-add" data-cmd-modal-action="add">' +
      escapeHtml(meta.addLabel) +
      '</button>' +
      '<button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close manager">×</button>' +
      '</div>' +
      '</header>' +
      body
    );
  }

  // These stat sections host the live Workspace config surface in the modal:
  // MCP and Skills (header stat boxes), Manager Settings (entry-agent card gear),
  // Goal Settings (the goal modal's "Advanced settings" button), and Memory
  // (the Memory station).
  sectionUsesConfigSurface(section) {
    const key = String(section || '');
    return (
      key === 'mcp' ||
      key === 'skills' ||
      key === 'settings' ||
      key === 'mission' ||
      key === 'triggers' ||
      key === 'intent' ||
      key === MEMORY_STATION
    );
  }

  // Config sections that carry no list count in the modal header.
  sectionHasNoCount(section) {
    const key = String(section || '');
    return key === 'settings' || key === 'mission' || key === 'intent' || key === 'triggers';
  }

  taskViewToggleHTML(section) {
    if (String(section || '') !== 'tasks') return '';
    const board = this.taskModalBoardMode;
    return (
      '<div class="ws-cmd-modal-viewtoggle" role="tablist" aria-label="Ticket view">' +
      '<button type="button" class="ws-cmd-modal-view' +
      (board ? '' : ' is-active') +
      '" data-cmd-modal-action="view-list" aria-pressed="' +
      (board ? 'false' : 'true') +
      '">List</button>' +
      '<button type="button" class="ws-cmd-modal-view' +
      (board ? ' is-active' : '') +
      '" data-cmd-modal-action="view-board" aria-pressed="' +
      (board ? 'true' : 'false') +
      '">Board</button>' +
      '</div>'
    );
  }

  statModalFilterToggleHTML(section) {
    if (String(section || '') !== 'tasks') return '';
    const label = this.taskModalShowAll ? 'Show open' : 'Show all';
    const pressed = this.taskModalShowAll ? 'true' : 'false';
    return (
      '<button type="button" class="ws-cmd-modal-filter" data-cmd-modal-action="toggle-task-filter" aria-pressed="' +
      pressed +
      '">' +
      escapeHtml(label) +
      '</button>'
    );
  }

  statModalCount(section) {
    switch (String(section || '')) {
      case 'agents':
        return this.agentRowData().length;
      case 'tasks':
        return this.taskRowData({ includeAll: this.taskModalShowAll }).length;
      case 'mcp':
        return this.mcpRowData().length;
      case 'skills':
        return this.skillRowData().length;
      case 'tools':
        return this.mcpRowData().length + this.skillRowData().length;
      case MEMORY_STATION: {
        const summary = this.memoryStationData().summary;
        return summary ? summary.count : '—';
      }
      default:
        return 0;
    }
  }

  statModalRows(section) {
    switch (String(section || '')) {
      case 'agents':
        return this.agentRowsHTML();
      case 'tasks':
        return this.taskRowsHTML();
      default:
        return '';
    }
  }

  modalEmptyHTML(text) {
    return '<div class="ws-cmd-modal-empty">' + escapeHtml(text) + '</div>';
  }

  agentRowData() {
    const page = this.page || {};
    let groups = [];
    try {
      groups = page.buildAgentGroups() || [];
    } catch (err) {
      groups = [];
    }
    return groups.filter(g => g && g.isWorkspaceAgent && !g.isUnassigned);
  }

  agentRowsHTML() {
    const page = this.page || {};
    const groups = this.agentRowData();
    if (!groups.length) {
      const offer = this.hireOffer();
      return (
        '<div class="ws-cmd-modal-empty"><p>' +
        escapeHtml(this.emptyRosterText()) +
        '</p>' +
        this.sharedAssistantOfferHTML('ws-cmd-agent-action is-primary') +
        '<button type="button" class="ws-cmd-agent-action is-primary" data-cmd-modal-action="hire" data-cmd-id="' +
        escapeHtml(offer.roleId) +
        '">' +
        escapeHtml(offer.label) +
        '</button></div>'
      );
    }
    return groups
      .map(group => {
        const name = String(group.name || 'Agent');
        const encoded = encodeURIComponent(name);
        const keeper = page.isWorkspaceEntryAgent ? page.isWorkspaceEntryAgent(name) : false;
        const avatar = page.getAgentAvatarPresentation
          ? page.getAgentAvatarPresentation(name)
          : { initials: name.slice(0, 2).toUpperCase() };
        const status = page.getAgentRosterStatus
          ? page.getAgentRosterStatus(name)
          : { key: 'idle', label: 'Idle' };
        const tone = this.statusTone(status.key, status.label);
        const profile = page.getAgentProfile ? page.getAgentProfile(name) : null;
        let modelLabel = '';
        if (profile && page.getAgentModelPresentation) {
          const m = page.getAgentModelPresentation(profile);
          modelLabel = m && !m.empty ? m.model : '';
        }
        const commanderLbl = keeper ? this.commanderLabel(profile && profile.role) : '';
        let skillCount = 0;
        if (page.getAgentSkillSummary) {
          const sk = page.getAgentSkillSummary(name);
          skillCount = (sk && sk.count) || 0;
        }
        const chips =
          (keeper
            ? '<span class="ws-cmd-mchip is-keeper">★ ' + escapeHtml(commanderLbl) + '</span>'
            : '') +
          '<span class="ws-cmd-mchip">' +
          escapeHtml(modelLabel || '—') +
          '</span>' +
          '<span class="ws-cmd-mchip">Skills · ' +
          skillCount +
          '</span>';
        const removeCtl = keeper
          ? '<span class="ws-cmd-lock" title="' +
            escapeHtml(commanderLbl) +
            ' — can\'t be removed">🔒</span>'
          : '<button type="button" class="ws-cmd-mrow-btn is-danger" data-cmd-modal-action="delete" data-cmd-id="' +
            escapeHtml(encoded) +
            '" title="Remove agent" aria-label="Remove ' +
            escapeHtml(name) +
            '">✕</button>';
        // Same resolved identity as the roster card behind this modal: the Map
        // stick figure for generated/default agents, or the explicit saved
        // appearance. Falls back to initials when neither renderer has loaded.
        const avatarHTML =
          (avatar.markup && avatar.markup('ws-cmd-mrow-av')) ||
          '<span class="ws-cmd-mrow-av is-initials">' +
            escapeHtml(avatar.initials || 'A') +
            '</span>';
        return (
          '<div class="ws-cmd-mrow">' +
          avatarHTML +
          '<div class="ws-cmd-mrow-main">' +
          '<div class="ws-cmd-mrow-name"><span class="ws-cmd-led ' +
          tone +
          '"></span>' +
          escapeHtml(name) +
          '</div>' +
          '<div class="ws-cmd-mrow-chips">' +
          chips +
          '</div>' +
          '</div>' +
          '<div class="ws-cmd-mrow-actions">' +
          '<button type="button" class="ws-cmd-mrow-btn" data-cmd-modal-action="edit" data-cmd-id="' +
          escapeHtml(encoded) +
          '" title="Edit model" aria-label="Edit model for ' +
          escapeHtml(name) +
          '">Model</button>' +
          removeCtl +
          '</div>' +
          '</div>'
        );
      })
      .join('');
  }

  isOpenTask(task) {
    const status = String((task && task.status) || '').toLowerCase();
    return status === 'pending' || status === 'in_progress';
  }

  taskFilterActiveTags() {
    const bar = this.taskFilterBar;
    return bar && typeof bar.getActiveTags === 'function' ? bar.getActiveTags() : [];
  }

  applyTaskTagFilter(tasks) {
    const all = Array.isArray(tasks) ? tasks : [];
    const active = this.taskFilterActiveTags();
    const helper = this.tagFilterHelper();
    if (!active.length || !helper || typeof helper.filterItems !== 'function') return all;
    return helper.filterItems(all, active);
  }

  taskRowData({ includeAll = false } = {}) {
    const page = this.page || {};
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    const base = includeAll ? tasks : tasks.filter(task => this.isOpenTask(task));
    return this.applyTaskTagFilter(base);
  }

  taskRowsHTML() {
    const tasks = this.taskRowData({ includeAll: this.taskModalShowAll });
    if (!tasks.length) {
      return this.modalEmptyHTML(
        this.taskModalShowAll
          ? 'No tickets yet. Add one to get started.'
          : 'No open tickets. Use Show all to view completed tickets.'
      );
    }
    return tasks
      .map(t => {
        const id = String(t.id || '');
        const label = String(t.description || t.name || t.title || 'Ticket');
        const assignee = String(t.to || t.agent_name || t.assigned_to || '');
        const tone = this.taskTone(t.status);
        const statusText = this.ticketStatusText(t);
        return (
          '<div class="ws-cmd-mrow">' +
          '<div class="ws-cmd-mrow-main">' +
          '<div class="ws-cmd-mrow-name">' +
          escapeHtml(label) +
          '</div>' +
          '<div class="ws-cmd-mrow-chips">' +
          '<span class="ws-cmd-mchip ws-cmd-q-status ' +
          tone +
          '">' +
          escapeHtml(statusText) +
          '</span>' +
          (assignee ? '<span class="ws-cmd-mchip">' + escapeHtml(assignee) + '</span>' : '') +
          '</div>' +
          '</div>' +
          '<div class="ws-cmd-mrow-actions">' +
          '<button type="button" class="ws-cmd-mrow-btn" data-cmd-modal-action="run" data-cmd-id="' +
          escapeHtml(id) +
          '" title="Run" aria-label="Run ticket ' +
          escapeHtml(label) +
          '">▶</button>' +
          '<button type="button" class="ws-cmd-mrow-btn" data-cmd-modal-action="open" data-cmd-id="' +
          escapeHtml(id) +
          '" title="Open" aria-label="Open ticket ' +
          escapeHtml(label) +
          '">↗</button>' +
          '<button type="button" class="ws-cmd-mrow-btn is-danger" data-cmd-modal-action="delete" data-cmd-id="' +
          escapeHtml(id) +
          '" title="Delete" aria-label="Delete ticket ' +
          escapeHtml(label) +
          '">✕</button>' +
          '</div>' +
          '</div>'
        );
      })
      .join('');
  }

  mcpRowData() {
    const page = this.page || {};
    if (typeof page.getWorkspaceMCPBindings === 'function') {
      try {
        return page.getWorkspaceMCPBindings({ includeDisabled: true }) || [];
      } catch (err) {
        /* fall through */
      }
    }
    const ws = page.workspace || {};
    return Array.isArray(ws.mcp_bindings) ? ws.mcp_bindings : [];
  }

  skillRowData() {
    const page = this.page || {};
    if (typeof page.getWorkspaceSkillBindings === 'function') {
      try {
        return page.getWorkspaceSkillBindings({ includeDisabled: true }) || [];
      } catch (err) {
        /* fall through */
      }
    }
    const ws = page.workspace || {};
    return Array.isArray(ws.skill_bindings) ? ws.skill_bindings : [];
  }

  handleStatModalAction(action, id) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null) || {};
    const section = this.statModalSection;
    const a = String(action || '');
    if (a === 'close') {
      this.closeStatModal();
      return;
    }
    if (a === 'refresh-watchtower' && section === 'watchtower') {
      this.requestWatchtowerData(true);
      this.renderStatModalBody();
      return;
    }
    if (a === 'open-watchtower-workspace' && section === 'watchtower') {
      const workspaceSlug = String(id || '').trim();
      if (!workspaceSlug) return;
      this.closeStatModal();
      const target = '/workspaces/' + encodeURIComponent(workspaceSlug);
      if (typeof window !== 'undefined' && window.location) {
        if (typeof window.location.assign === 'function') window.location.assign(target);
        else window.location.href = target;
      }
      return;
    }
    if (section === CONTACTS_STATION) {
      void this.contacts().act(a, id);
      return;
    }
    if (a === 'refresh-calendar-ops' && section === 'calendar-ops') {
      this.requestCalendarOpsPortalData(true);
      this.renderStatModalBody();
      return;
    }
    if (
      (a === 'calendar-ops-setup' || a === 'calendar-other-service') &&
      section === 'calendar-ops'
    ) {
      this.closeStatModal();
      this.openCalendarOpsConstruct();
      return;
    }
    if (section === 'calendar-ops' && a.startsWith('calendar-')) {
      switch (a) {
        case 'calendar-connect':
          this.startCalendarMacConnect();
          return;
        case 'calendar-reallow':
          this.startCalendarMacConnect({ reallow: true });
          return;
        case 'calendar-tick':
          this.toggleCalendarMacTick(id);
          return;
        case 'calendar-use-these':
          this.saveCalendarMacCard();
          return;
        case 'calendar-choose':
          // The person asked for the card: it is shown even when only
          // Birthdays or subscribed calendars are ticked.
          this.loadCalendarMacCard('change', { guide: false });
          return;
        case 'calendar-card-cancel':
          this.stopCalendarLooking();
          this.calendarMacFlow().step = '';
          this.calendarMacFlow().following = 0;
          this.renderStatModalBody();
          return;
        case 'calendar-guide-open':
          this.enterCalendarGuide();
          return;
        case 'calendar-guide-back':
          this.leaveCalendarGuide({ toCard: true });
          this.refreshCalendarOpsPortalSurface();
          return;
        case 'calendar-service':
          this.chooseCalendarService(id);
          return;
        case 'calendar-look-again':
          this.lookForCalendarsAgain();
          return;
        case 'calendar-disconnect':
          this.disconnectCalendarMac();
          return;
        default:
          break;
      }
    }
    if (a === 'calendar-ops-open' && section === 'calendar-ops') {
      const workspaceSlug = String(
        this.calendarOpsPortalState().calendarWorkspaceSlug || ''
      ).trim();
      if (!workspaceSlug) return;
      this.closeStatModal();
      const target = '/workspaces/' + encodeURIComponent(workspaceSlug) + '?panel=calendar';
      if (typeof window !== 'undefined' && window.location) {
        if (typeof window.location.assign === 'function') window.location.assign(target);
        else window.location.href = target;
      }
      return;
    }
    if (a === 'toggle-task-filter' && section === 'tasks') {
      this.taskModalShowAll = !this.taskModalShowAll;
      this.renderStatModalBody();
      return;
    }
    if ((a === 'view-board' || a === 'view-list') && section === 'tasks') {
      const nextBoard = a === 'view-board';
      if (this.taskModalBoardMode === nextBoard) return;
      this.taskModalBoardMode = nextBoard;
      if (!nextBoard) {
        this.restoreSharedSurface('board');
        if (typeof page.setView === 'function') page.setView('list');
        this.renderStatModalBody();
      } else {
        this.renderStatModalBody();
        this.syncBoardSurface({ load: true });
      }
      return;
    }
    // Add/Edit hand off to an existing modal, so close ours first (avoids stacked
    // overlays). Run/Delete stay in place; the page reload triggers refresh().
    // Note: mcp/skills mount the live manager surface (with its own controls), so their
    // add/edit/delete arrive through that panel's handlers, not this switch.
    switch (section) {
      case 'agents':
        if (a === 'add') {
          this.closeStatModal();
          if (typeof page.openAddAgentModal === 'function') page.openAddAgentModal();
        } else if (a === 'hire') {
          this.closeStatModal();
          this.requestHire(id);
        } else if (a === 'edit') {
          this.closeStatModal();
          if (typeof page.openAgentModelModal === 'function') page.openAgentModelModal(id);
        } else if (a === 'delete') {
          if (typeof page.removeAgentFromWorkspace === 'function')
            page.removeAgentFromWorkspace(id);
        }
        break;
      case 'tasks':
        if (a === 'add') {
          this.closeStatModal();
          if (typeof page.showAddTaskModal === 'function') page.showAddTaskModal();
        } else if (a === 'run') {
          if (typeof page.executeTask === 'function') page.executeTask(id);
        } else if (a === 'open') {
          if (typeof page.openTask === 'function') page.openTask(id);
        } else if (a === 'delete') {
          if (typeof page.deleteTask === 'function') page.deleteTask(id);
        }
        break;
      default:
        break;
    }
  }

  // `remember` is set only by a user's click on a row toggle. Opening a
  // section on the user's behalf (a row "+", openSystemTab, the Detachment
  // add path) and Escape leave the remembered section as it was.
  toggleRailManager(sectionKey, { remember = false } = {}) {
    const section = String(sectionKey || '').trim();
    if (!section) return;
    // On the HQ, opening a Setup row closes the one above it, whose body can be
    // tall: keep the clicked row where it was on screen rather than letting
    // the page jump under the pointer (PRD 766 demo 4.9).
    const anchor =
      this.viewMode === 'details' && this.isPersonalHQ() ? this.railRowTop(section) : null;
    this.activeRailSection = this.activeRailSection === section ? '' : section;
    this.railSectionSettled = true;
    if (remember) {
      writeRailSection(this.railStorage(), this.workspaceId(), this.activeRailSection);
    }
    this.render();
    if (anchor === null) return;
    const moved = this.railRowTop(section);
    if (moved !== null && moved !== anchor && typeof window !== 'undefined') {
      window.scrollBy?.(0, moved - anchor);
    }
  }

  // A rail row's toggle, its top in the viewport; null when it is not drawn.
  railRowTop(section) {
    const quoted = String(section || '').replace(/["\\]/g, '\\$&');
    const toggle = this.container?.querySelector?.(
      '.ws-cmd-rail [data-cmd-manage-section="' + quoted + '"]'
    );
    if (!toggle || typeof toggle.getBoundingClientRect !== 'function') return null;
    return toggle.getBoundingClientRect().top;
  }

  railStorage() {
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch (_error) {
      // A browser that blocks storage throws on the access itself.
      return null;
    }
  }

  // The rows this workspace's rail shows, in order, with their counts: the
  // same data and the same conditions as renderRail.
  presentRailSections() {
    const page = this.page || {};
    const count = list => (Array.isArray(list) ? list.length : 0);
    // The HQ's Details rail has its own rows (PRD 766 FR20): Team sits
    // outside them, and there is no Stations or Systems row.
    if (this.viewMode === 'details' && this.isPersonalHQ()) {
      return [
        { key: 'notes', count: count(page.notes) },
        { key: 'sessions', count: count(page.sessions) },
        { key: 'files', count: this.fileRowData().length },
        { key: 'backlog', count: this.backlogItems().length },
        { key: 'folders', count: this.folderRowData().length },
        { key: 'hq-capabilities', count: 0 },
        { key: 'hq-triggers', count: 0 },
        { key: 'schedules', count: count(page.schedules) }
      ];
    }
    const sections = [
      { key: 'backlog', count: this.backlogItems().length },
      { key: 'notes', count: count(page.notes) },
      { key: 'schedules', count: count(page.schedules) },
      { key: 'sessions', count: count(page.sessions) },
      { key: 'folders', count: this.folderRowData().length }
    ];
    if (this.isGroupWorkspace()) {
      sections.push({ key: 'members', count: this.detachmentMemberCount() });
    }
    sections.push(
      { key: 'files', count: this.fileRowData().length },
      { key: 'systems', count: this.systemTabs().length }
    );
    const stations = this.listedStationRegistry().length;
    if (stations) sections.push({ key: 'stations', count: stations });
    return sections;
  }

  // What the default section is chosen from: the rows as drawn, except that a
  // workspace's own project folder is not something the user linked. Every
  // workspace has one, so counting it would open Linked Folders on all of
  // them and leave "Stations on an empty HQ" and "nothing open" unreachable.
  // The row itself still shows the full count.
  railDefaultSections() {
    return this.presentRailSections().map(section =>
      section.key === 'folders' ? { ...section, count: this.linkedFolderCount() } : section
    );
  }

  linkedFolderCount() {
    return this.folderRowData().filter(dir => this.folderRole(dir).className !== 'is-project')
      .length;
  }

  // Chooses the section that is open when Details is shown, once per arrival.
  //
  // A remembered section that this workspace has is opened at once. Anything
  // else depends on the counts, and the page's lists arrive one at a time, so
  // the choice waits for page.initialListsLoaded rather than being made (and
  // visibly changed) once per list. A section that is already open, because
  // something opened it while this was waiting, is left alone.
  settleRailSection() {
    if (this.railSectionSettled) return;
    if (this.activeRailSection) {
      this.railSectionSettled = true;
      return;
    }
    const sections = this.railDefaultSections();
    const saved = readRailSection(this.railStorage(), this.workspaceId());
    const savedDecides = saved === '' || sections.some(section => section.key === saved);
    if (!savedDecides && this.isPersonalHQ() && this.firstVisit?.view().layout.guided) {
      this.activeRailSection = '';
      this.railSectionSettled = true;
      return;
    }
    if (!savedDecides && !(this.page && this.page.initialListsLoaded)) return;
    this.activeRailSection = resolveRailSection({
      saved,
      sections,
      isHQ: this.isPersonalHQ()
    });
    this.railSectionSettled = true;
  }

  // render() rebuilds the rail with innerHTML, which drops focus. Put it back
  // on the control that was just used, re-queried because the node is new.
  // Unless told otherwise the control is also brought back into view: closing
  // a tall section above the clicked row can move it off screen. That is done
  // with scrollIntoView rather than left to focus(), so the row's
  // scroll-margin keeps it clear of the fixed top bar.
  focusRailControl(attribute, value, { preventScroll = false } = {}) {
    const rail = this.container && this.container.querySelector('.ws-cmd-rail');
    if (!rail || typeof rail.querySelector !== 'function') return null;
    const quoted = String(value || '').replace(/["\\]/g, '\\$&');
    const control = rail.querySelector('[' + attribute + '="' + quoted + '"]');
    if (!control || typeof control.focus !== 'function') return control || null;
    control.focus({ preventScroll: true });
    if (!preventScroll && typeof control.scrollIntoView === 'function') {
      control.scrollIntoView({ block: 'nearest' });
    }
    return control;
  }

  // Whether the rail was last used with a pointer. Focus is put back on the
  // used control after every rebuild, and WebKit draws a focus ring for any
  // script-set focus, so a mouse click would leave a ring boxed around the row.
  // The is-pointer class holds the ring back until a key is pressed.
  setRailPointerFocus(usingPointer) {
    this.railPointerFocus = Boolean(usingPointer);
    const rail = this.container && this.container.querySelector('.ws-cmd-rail');
    if (rail && rail.classList) rail.classList.toggle('is-pointer', this.railPointerFocus);
  }

  // Any real key press, anywhere on the page, means the keyboard is in use:
  // the next control it reaches in the rail must show its ring. Modifier keys
  // and shortcuts are not navigation (a screenshot shortcut would otherwise
  // bring the ring back just in time to be photographed).
  noteRailKeyboard(event) {
    if (!this.railPointerFocus || !event) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (['Shift', 'Meta', 'Control', 'Alt'].includes(event.key)) return;
    this.setRailPointerFocus(false);
  }

  // Which rail control has focus, held as an attribute and value that survive
  // the rebuild. Not every render() follows a click here: a station's status
  // arriving or a data refresh rebuilds the rail too, and would otherwise take
  // a keyboard user's place with it.
  rememberRailFocus() {
    this._railFocus = null;
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    const rail = this.container && this.container.querySelector('.ws-cmd-rail');
    if (!active || !rail || typeof rail.contains !== 'function' || !rail.contains(active)) return;
    for (const attribute of RAIL_FOCUS_ATTRIBUTES) {
      const value = active.getAttribute(attribute);
      if (value) {
        this._railFocus = { attribute, value };
        return;
      }
    }
  }

  // A map building keeps focus through a repaint too: a station's badge re-reads
  // after its panel closes and returns focus to the building, and that answer
  // arrives after focus did, rebuilding the map under it.
  rememberMapStationFocus() {
    this._mapStationFocus = '';
    if (typeof document === 'undefined') return;
    const active = document.activeElement;
    if (!active || typeof active.closest !== 'function' || !this.container) return;
    const building = active.closest(
      '.ws-cmd-map-hq-station[data-cmd-hq-station], .ws-cmd-flow-node, .ws-cmd-flow-lead, [data-hq-tip-mark]'
    );
    if (building && this.container.contains(building)) {
      // A first-visit `?` is found again by its own attribute, like the node.
      this._mapStationFocusAttribute =
        ['data-hq-tip-mark', 'data-cmd-flow-node'].find(name => building.getAttribute(name)) ||
        'data-cmd-hq-station';
      this._mapStationFocus = building.getAttribute(this._mapStationFocusAttribute) || '';
    }
  }

  restoreMapStationFocus() {
    const key = this._mapStationFocus;
    this._mapStationFocus = '';
    if (!key || !this.container || typeof this.container.querySelectorAll !== 'function') return;
    const attribute = this._mapStationFocusAttribute || 'data-cmd-hq-station';
    const building = Array.from(
      this.container.querySelectorAll(
        '.ws-cmd-map-hq-station[data-cmd-hq-station], .ws-cmd-flow-node, .ws-cmd-flow-lead, [data-hq-tip-mark]'
      )
    ).find(node => node.getAttribute(attribute) === key);
    if (building && document.activeElement !== building && typeof building.focus === 'function') {
      building.focus({ preventScroll: true });
    }
  }

  // Nothing here was asked to move, so the page must not scroll to it.
  restoreRailFocus() {
    const focus = this._railFocus;
    this._railFocus = null;
    if (focus) this.focusRailControl(focus.attribute, focus.value, { preventScroll: true });
  }

  // A row "+" opens its section before acting, so whatever the action adds (a
  // note, an uploaded file) lands in a body that is on screen. The action is
  // handed the re-rendered button: a modal that returns focus to its trigger
  // must not be given a node that render() just detached.
  runRailRowAction(sectionKey, triggerButton) {
    const section = String(sectionKey || '').trim();
    if (!section) return;
    let trigger = triggerButton;
    if (this.activeRailSection !== section) {
      this.activeRailSection = section;
      this.render();
      trigger = this.focusRailControl('data-cmd-primary-section', section) || triggerButton;
    }
    this.runRailPrimaryAction(section, trigger);
  }

  handleNoteAction(action) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page) return;
    switch (String(action || '')) {
      case 'select-all':
        if (typeof page.toggleSelectAllNotes === 'function') page.toggleSelectAllNotes();
        this.render();
        break;
      case 'copy':
        if (typeof page.copySelectedNotesToClipboard === 'function')
          page.copySelectedNotesToClipboard();
        break;
      case 'delete':
        if (typeof page.deleteSelectedNotes === 'function') page.deleteSelectedNotes();
        break;
      default:
        break;
    }
  }

  runRailPrimaryAction(sectionKey, triggerButton) {
    const page = this.page || window.workspaceDetail;
    switch (String(sectionKey || '')) {
      case 'notes':
        if (page && typeof page.showNoteModal === 'function') page.showNoteModal();
        break;
      case 'schedules':
        if (page && typeof page.showSchedulesModal === 'function') page.showSchedulesModal();
        break;
      case 'sessions':
        if (page && typeof page.createNewSession === 'function') page.createNewSession();
        break;
      case 'folders':
        if (page && typeof page.showAddDirectoryModal === 'function')
          page.showAddDirectoryModal(triggerButton);
        break;
      case 'files':
        if (page && typeof page.showFileModal === 'function') page.showFileModal();
        break;
      case 'systems':
        this.openSystemTab(this.activeSystemTab || 'triggers');
        break;
      case 'members':
        if (this.activeRailSection !== 'members') {
          this.activeRailSection = 'members';
          this.render();
        }
        if (page && page.membersPanel && typeof page.membersPanel.openAddPicker === 'function') {
          page.membersPanel.openAddPicker();
        }
        break;
      default:
        break;
    }
  }

  openRailItem(sectionKey, id, source) {
    const page = this.page || window.workspaceDetail;
    if (!page || !id) return;

    switch (String(sectionKey || '')) {
      case 'notes': {
        const note = (Array.isArray(page.notes) ? page.notes : []).find(
          item => String(item.id || '') === id
        );
        if (note && typeof page.showNoteModal === 'function') page.showNoteModal(note);
        break;
      }
      case 'schedules':
        if (typeof page.openSchedule === 'function') page.openSchedule(id);
        break;
      case 'sessions':
        if (typeof page.openSession === 'function') page.openSession(id);
        break;
      case 'folders':
        if (typeof page.openDirectoryExplorer === 'function') {
          page.openDirectoryExplorer(id, source || 'reference');
        }
        break;
      case 'files':
        if (typeof page.openWorkspaceFilesExplorer === 'function') {
          page.openWorkspaceFilesExplorer();
        }
        break;
      default:
        break;
    }
  }

  // ---------- agent command deck ----------

  statusTone(statusKey, statusLabel) {
    const s = (String(statusKey || '') + ' ' + String(statusLabel || '')).toLowerCase();
    if (/error|fail|blocked/.test(s)) return 'alert';
    if (/needs?[-_\s]?(input|you)|choice|human/.test(s)) return 'needs-input';
    if (/work|run|busy|active|progress/.test(s)) return 'working';
    if (/wait|queue|pending|scheduled/.test(s)) return 'waiting';
    if (/complete|done|success/.test(s)) return 'done';
    return 'idle';
  }

  taskTone(status) {
    switch (String(status || '').toLowerCase()) {
      case 'in_progress':
        return 'working';
      case 'failed':
      case 'cancelled':
        return 'alert';
      case 'completed':
      case 'done':
        return 'done';
      default:
        return 'pending';
    }
  }

  normalizeAgentKey(name) {
    const page = this.page || {};
    if (typeof page.normalizeAgentName === 'function') {
      return String(page.normalizeAgentName(name) || '');
    }
    return String(name || '')
      .trim()
      .toLowerCase();
  }

  agentSelectionStorageKey() {
    const workspaceId = this.workspaceId();
    return workspaceId ? `ori-workspace-command-agent:${workspaceId}` : '';
  }

  readPersistedAgentKey() {
    const storageKey = this.agentSelectionStorageKey();
    if (!storageKey || typeof localStorage === 'undefined') return '';
    try {
      return this.normalizeAgentKey(localStorage.getItem(storageKey));
    } catch (_error) {
      return '';
    }
  }

  persistAgentKey(key) {
    const storageKey = this.agentSelectionStorageKey();
    const normalized = this.normalizeAgentKey(key);
    if (!storageKey || !normalized || typeof localStorage === 'undefined') return;
    try {
      localStorage.setItem(storageKey, normalized);
    } catch (_error) {
      // Storage is best effort; rendering and selection must continue without it.
    }
  }

  agentGroups() {
    const page = this.page || {};
    let rawGroups = [];
    try {
      rawGroups = typeof page.buildAgentGroups === 'function' ? page.buildAgentGroups() || [] : [];
    } catch (_error) {
      rawGroups = [];
    }

    const agents = [];
    const seen = new Set();
    let unassigned = null;
    rawGroups.forEach(group => {
      if (!group) return;
      if (group.isUnassigned) {
        if (!unassigned && Array.isArray(group.tasks) && group.tasks.length > 0) {
          unassigned = group;
        }
        return;
      }
      if (!group.isWorkspaceAgent) return;
      const key = this.normalizeAgentKey(group.key || group.name);
      if (!key || seen.has(key)) return;
      seen.add(key);
      agents.push(group);
    });

    agents.sort((left, right) => {
      const leftEntry = this.isEntryAgentGroup(left);
      const rightEntry = this.isEntryAgentGroup(right);
      if (leftEntry === rightEntry) return 0;
      return leftEntry ? -1 : 1;
    });
    return { agents, unassigned };
  }

  isEntryAgentGroup(group) {
    const page = this.page || {};
    return Boolean(
      group &&
      typeof page.isWorkspaceEntryAgent === 'function' &&
      page.isWorkspaceEntryAgent(group.name)
    );
  }

  // Commander-slot display label (PRD FR21/FR22): the agent holding the
  // entry-agent slot shows as "Commander" when its role is orchestrator, or
  // "Acting Commander" otherwise (e.g. a solo Specialist holding the slot).
  // Display only — entry-agent mechanics, storage keys (entry_agent_name),
  // and coordinator resolution are unchanged. The Personal HQ calls the slot
  // "Lead" wherever it is shown: map, Agents window, badges (PRD 767 FR18).
  commanderLabel(role) {
    if (this.isPersonalHQ()) return HQ_LABELS.lead;
    return String(role || '')
      .trim()
      .toLowerCase() === 'orchestrator'
      ? 'Commander'
      : 'Acting Commander';
  }

  reconcileAgentSelection(groups) {
    const agents = Array.isArray(groups) ? groups : [];
    const keys = new Set(agents.map(group => this.normalizeAgentKey(group.key || group.name)));
    let selected = this.normalizeAgentKey(this.selectedAgentKey);

    if (!this.agentSelectionInitialized) {
      const persisted = this.readPersistedAgentKey();
      if (persisted && keys.has(persisted)) selected = persisted;
      this.agentSelectionInitialized = true;
    }

    if (!selected || !keys.has(selected)) {
      const entry = agents.find(group => this.isEntryAgentGroup(group));
      selected = this.normalizeAgentKey(
        entry?.key || entry?.name || agents[0]?.key || agents[0]?.name
      );
    }

    this.selectedAgentKey = selected;
    if (selected) this.persistAgentKey(selected);
    return selected;
  }

  selectedAgentGroup(groups) {
    const agents = Array.isArray(groups) ? groups : [];
    const selected = this.reconcileAgentSelection(agents);
    return (
      agents.find(group => this.normalizeAgentKey(group.key || group.name) === selected) || null
    );
  }

  agentRolePresentation(group) {
    const page = this.page || {};
    if (typeof page.getAgentGroupRolePresentation === 'function') {
      try {
        return (
          page.getAgentGroupRolePresentation(group) || {
            label: 'Agent',
            detail: 'Agent',
            roles: []
          }
        );
      } catch (_error) {
        // Fall through to the group roles.
      }
    }
    const roles = Array.from(
      new Set(
        (Array.isArray(group?.roles) ? group.roles : [])
          .map(role => String(role || '').trim())
          .filter(Boolean)
      )
    );
    return {
      label: roles.length > 1 ? 'Multiple roles' : roles[0] || 'Agent',
      detail: roles.join(', ') || 'Agent',
      roles
    };
  }

  agentViewModel(group) {
    if (!group) return null;
    const page = this.page || {};
    const name = String(group.name || 'Agent');
    const key = this.normalizeAgentKey(group.key || name);
    const rosterStatus =
      typeof page.getAgentRosterStatus === 'function'
        ? page.getAgentRosterStatus(name)
        : { key: 'idle', label: 'Idle', detail: 'No active tickets' };
    const role = this.agentRolePresentation(group);
    const skills =
      typeof page.getAgentSkillSummary === 'function'
        ? page.getAgentSkillSummary(name)
        : { count: 0, names: [] };
    const mcpNames =
      typeof page.getEffectiveWorkspaceMCPServerNames === 'function'
        ? page.getEffectiveWorkspaceMCPServerNames(name)
        : [];
    const profile = typeof page.getAgentProfile === 'function' ? page.getAgentProfile(name) : null;
    const model =
      typeof page.getAgentModelPresentation === 'function'
        ? page.getAgentModelPresentation(profile)
        : { model: '', label: 'Model not set', empty: true };
    const tasks = Array.isArray(group.tasks) ? group.tasks : [];
    const status = this.mapAgentStatus({ tasks, status: rosterStatus, name });
    const currentTask =
      tasks.find(task => String(task?.status || '').toLowerCase() === 'in_progress') || null;

    return {
      group,
      key,
      name,
      encodedName: encodeURIComponent(name),
      entry: this.isEntryAgentGroup(group),
      instanceCount: Math.max(1, Number(group.instanceCount || 1)),
      role,
      status,
      tone: this.statusTone(status?.key, status?.label),
      skills,
      mcpNames: Array.isArray(mcpNames) ? mcpNames : [],
      profile,
      model,
      tasks,
      currentTask
    };
  }

  // An agent's face in Command view.
  //
  // WorkspaceDetailPage resolves generated/default agents to the name-derived
  // Workspace Map stick figure, while preserving explicit uploaded/character
  // appearances through AgentAvatar. Command view supplies only its geometry
  // and operational status frame (FR-96). Group-map units use AgentAvatar for
  // Generated mode too, so they do not substitute a resident for that identity.
  agentCharacterHTML(agent, variant = 'roster') {
    if (!agent) return '';
    const page = this.page || {};
    const variantClass = variant === 'stage' ? ' is-stage' : ' is-roster';
    const className = 'ws-cmd-character' + variantClass + ' ' + escapeHtml(agent.tone || 'idle');

    const avatar = page.getAgentAvatarPresentation
      ? page.getAgentAvatarPresentation(
          agent.name,
          variant === 'map' ? { useAgentAvatar: true } : undefined
        )
      : null;
    const html = avatar && avatar.markup ? avatar.markup(className) : '';
    if (html) return html;

    // The shared renderer is a deferred script. If it has not loaded, the
    // roster still needs a face rather than an empty slot.
    const initials =
      (avatar && avatar.initials) ||
      String(agent.name || 'A')
        .slice(0, 2)
        .toUpperCase();
    return (
      '<span class="' +
      className +
      ' is-initials" aria-hidden="true">' +
      escapeHtml(initials) +
      '</span>'
    );
  }

  rosterItemHTML(agent) {
    const selected = agent.key === this.selectedAgentKey;
    const count =
      agent.instanceCount > 1
        ? '<span class="ws-cmd-roster-count" aria-label="' +
          agent.instanceCount +
          ' instances">' +
          agent.instanceCount +
          '×</span>'
        : '';
    // Compact corner badge: fixed-width "CMD", full label in the title so
    // Acting-Commander distinction is still available on hover/AT.
    const entry = agent.entry
      ? '<span class="ws-cmd-roster-entry" title="' +
        escapeHtml(this.commanderLabel(agent.profile && agent.profile.role)) +
        '">' +
        (this.isPersonalHQ() ? escapeHtml(HQ_LABELS.lead) : 'CMD') +
        '</span>'
      : '';
    return (
      '<button type="button" class="ws-cmd-roster-item' +
      (selected ? ' is-selected' : '') +
      (agent.entry ? ' is-entry' : '') +
      '" data-cmd-select-agent="' +
      escapeHtml(agent.encodedName) +
      '" data-agent-key="' +
      escapeHtml(agent.key) +
      '" aria-pressed="' +
      (selected ? 'true' : 'false') +
      '" aria-label="Select ' +
      escapeHtml(agent.name) +
      ', ' +
      escapeHtml(agent.status?.label || 'Idle') +
      (agent.instanceCount > 1 ? ', ' + agent.instanceCount + ' instances' : '') +
      '">' +
      this.agentCharacterHTML(agent, 'roster') +
      '<span class="ws-cmd-roster-copy">' +
      '<span class="ws-cmd-roster-name">' +
      escapeHtml(agent.name) +
      '</span>' +
      '<span class="ws-cmd-roster-role">' +
      escapeHtml(agent.role?.label || 'Agent') +
      '</span>' +
      '<span class="ws-cmd-state"><span class="ws-cmd-led ' +
      escapeHtml(agent.tone) +
      '"></span>' +
      escapeHtml(agent.status?.label || 'Idle') +
      '</span>' +
      '</span>' +
      entry +
      count +
      '</button>'
    );
  }

  agentDetailTarget(agent) {
    const page = this.page || {};
    if (!agent || typeof page.getAgentDetailTarget !== 'function') return null;
    try {
      const target = page.getAgentDetailTarget(agent.name);
      return target && target.interactive && target.href ? target : null;
    } catch (_error) {
      return null;
    }
  }

  agentStageHTML(agent) {
    const target = this.agentDetailTarget(agent);
    const detailAction = target
      ? '<a class="ws-cmd-agent-action" href="' + escapeHtml(target.href) + '">Open Agent</a>'
      : '';
    const commanderLbl = agent.entry
      ? this.commanderLabel(agent.profile && agent.profile.role)
      : '';
    const entry = agent.entry
      ? '<span class="ws-cmd-badge is-keeper">★ ' + escapeHtml(commanderLbl) + '</span>'
      : '';
    const remove = agent.entry
      ? '<span class="ws-cmd-agent-lock" title="The ' +
        escapeHtml(commanderLbl.toLowerCase()) +
        ' cannot be removed">' +
        escapeHtml(commanderLbl) +
        ' locked</span>'
      : '<button type="button" class="ws-cmd-agent-action is-danger" data-cmd-remove-agent="' +
        escapeHtml(agent.encodedName) +
        '">Remove</button>';
    const instance =
      agent.instanceCount > 1
        ? '<span class="ws-cmd-badge">' + agent.instanceCount + ' instances</span>'
        : '';

    return (
      '<section class="ws-cmd-agent-stage ' +
      escapeHtml(agent.tone) +
      '" aria-labelledby="ws-cmd-selected-agent-name">' +
      '<div class="ws-cmd-stage-grid" aria-hidden="true"></div>' +
      '<div class="ws-cmd-stage-character">' +
      this.agentCharacterHTML(agent, 'stage') +
      '</div>' +
      '<div class="ws-cmd-stage-copy">' +
      '<span class="ws-cmd-stage-kicker">Selected Agent</span>' +
      '<h3 id="ws-cmd-selected-agent-name">' +
      escapeHtml(agent.name) +
      '</h3>' +
      '<div class="ws-cmd-stage-badges">' +
      entry +
      instance +
      '</div>' +
      '<p class="ws-cmd-stage-role">' +
      escapeHtml(agent.role?.detail || 'Agent') +
      '</p>' +
      '<p class="ws-cmd-stage-status"><span class="ws-cmd-led ' +
      escapeHtml(agent.tone) +
      '"></span><strong>' +
      escapeHtml(agent.status?.label || 'Idle') +
      '</strong><span>' +
      escapeHtml(agent.status?.detail || 'No active tickets') +
      '</span></p>' +
      '</div>' +
      '<div class="ws-cmd-stage-actions">' +
      '<button type="button" class="ws-cmd-agent-action' +
      this.secondaryActionClass() +
      '" data-cmd-add-task="' +
      escapeHtml(agent.encodedName) +
      '">Give work</button>' +
      detailAction +
      (agent.entry
        ? '<button type="button" class="ws-cmd-agent-action" data-cmd-manager-settings="1">Manager Settings</button>'
        : '') +
      remove +
      '</div>' +
      '</section>'
    );
  }

  questLogHTML(group, encoded) {
    const tasks = this.applyTaskTagFilter(Array.isArray(group.tasks) ? group.tasks : []);
    const add = group.isUnassigned
      ? ''
      : '<button type="button" class="ws-cmd-icon-btn sm" data-cmd-add-task="' +
        escapeHtml(encoded) +
        '" aria-label="Add ticket">＋</button>';
    const head =
      '<div class="ws-cmd-ql-head"><span class="ws-cmd-ql-t">Tickets · ' +
      tasks.length +
      '</span>' +
      add +
      '</div>';
    if (!tasks.length) {
      const emptyText = this.taskFilterActiveTags().length
        ? '— no tickets match the tag filter —'
        : '— no tickets yet —';
      return (
        '<div class="ws-cmd-questlog">' +
        head +
        '<div class="ws-cmd-ql-empty">' +
        emptyText +
        '</div></div>'
      );
    }
    const items = tasks
      .map(t => {
        const label = String(t.description || t.name || t.title || 'Ticket');
        const tone = this.taskTone(t.status);
        const statusText = this.ticketStatusText(t);
        const taskId = String(t.id || '');
        return (
          '<div class="ws-cmd-quest">' +
          '<span class="ws-cmd-q-glyph">&bull;</span>' +
          '<button type="button" class="ws-cmd-q-name" data-cmd-open-task="' +
          escapeHtml(taskId) +
          '" aria-label="Open ticket ' +
          escapeHtml(label) +
          '">' +
          escapeHtml(label) +
          '</button>' +
          '<span class="ws-cmd-q-status ' +
          tone +
          '">' +
          escapeHtml(statusText) +
          '</span>' +
          '<button type="button" class="ws-cmd-q-run" data-cmd-run-task="' +
          escapeHtml(taskId) +
          '" title="Run" aria-label="Run ticket ' +
          escapeHtml(label) +
          '">▶</button>' +
          '</div>'
        );
      })
      .join('');
    return '<div class="ws-cmd-questlog">' + head + items + '</div>';
  }

  overviewTabHTML(agent) {
    const currentTask = agent.currentTask
      ? escapeHtml(agent.currentTask.description || agent.currentTask.name || 'Current ticket')
      : 'No ticket in progress';
    const currentDetail = agent.currentTask
      ? 'This agent is actively executing assigned work.'
      : 'Ready for a new assignment.';
    return (
      '<div class="ws-cmd-overview-hero">' +
      '<div><span class="ws-cmd-overview-label">Current assignment</span>' +
      '<strong>' +
      currentTask +
      '</strong><p>' +
      currentDetail +
      '</p></div>' +
      '<span class="ws-cmd-overview-signal ' +
      escapeHtml(agent.tone) +
      '">' +
      escapeHtml(agent.status?.label || 'Idle') +
      '</span></div>' +
      '<div class="ws-cmd-overview-stats">' +
      '<div><span>Tickets</span><strong>' +
      agent.tasks.length +
      '</strong></div>' +
      '<div><span>Skills</span><strong>' +
      Number(agent.skills?.count || 0) +
      '</strong></div>' +
      '<div><span>MCP tools</span><strong>' +
      agent.mcpNames.length +
      '</strong></div>' +
      '<div><span>Instances</span><strong>' +
      agent.instanceCount +
      '</strong></div>' +
      '</div>' +
      '<div class="ws-cmd-overview-brief">' +
      '<span class="ws-cmd-overview-label">Role profile</span>' +
      '<p>' +
      escapeHtml(agent.role?.detail || 'Agent') +
      '</p>' +
      '<span class="ws-cmd-overview-label">Status detail</span>' +
      '<p>' +
      escapeHtml(agent.status?.detail || 'No active tickets') +
      '</p>' +
      '</div>'
    );
  }

  tasksTabHTML(agent) {
    const page = this.page || {};
    if (typeof page.renderAgentTasksContent === 'function') {
      try {
        return (
          '<div class="ws-cmd-agent-task-list">' +
          page.renderAgentTasksContent(agent.tasks) +
          '</div>'
        );
      } catch (_error) {
        // Fall back to the compact command task list.
      }
    }
    return this.questLogHTML(agent.group, agent.encodedName);
  }

  promptCacheEntry(agent) {
    const cache = this.page && this.page.agentPromptCache;
    if (!cache || typeof cache.get !== 'function' || !agent) return null;
    return cache.get(agent.key) || null;
  }

  promptLoadoutHTML(agent) {
    const page = this.page || {};
    const cached = this.promptCacheEntry(agent);
    const loading = this.agentPromptLoadingKey === agent.key;
    if (loading) {
      return (
        '<div class="ws-cmd-loadout-prompt is-loading" aria-live="polite">' +
        '<div><span class="ws-cmd-loadout-title">System prompt</span>' +
        '<p>Loading effective prompt…</p></div></div>'
      );
    }
    if (cached && cached.error) {
      return (
        '<div class="ws-cmd-loadout-prompt is-error">' +
        '<div><span class="ws-cmd-loadout-title">System prompt unavailable</span>' +
        '<p>The effective prompt could not be loaded.</p></div>' +
        '<button type="button" class="ws-cmd-agent-action" data-cmd-retry-prompt="' +
        escapeHtml(agent.encodedName) +
        '">Retry</button></div>'
      );
    }
    if (cached && !cached.error) {
      const preview =
        typeof page.buildAgentPromptPreview === 'function'
          ? page.buildAgentPromptPreview(cached)
          : String(cached.effective_prompt || cached.base_system_prompt || '');
      return (
        '<div class="ws-cmd-loadout-prompt">' +
        '<div><span class="ws-cmd-loadout-title">System prompt</span><p>' +
        escapeHtml(preview || 'No system prompt set for this agent.') +
        '</p></div>' +
        '<button type="button" class="ws-cmd-agent-action" data-cmd-view-prompt="' +
        escapeHtml(agent.encodedName) +
        '">View full</button></div>'
      );
    }
    return (
      '<div class="ws-cmd-loadout-prompt is-loading" aria-live="polite">' +
      '<div><span class="ws-cmd-loadout-title">System prompt</span>' +
      '<p>Preparing effective prompt…</p></div></div>'
    );
  }

  loadoutTabHTML(agent) {
    const page = this.page || {};
    const editable =
      typeof page.agentAllowsModelEditing === 'function'
        ? page.agentAllowsModelEditing(agent.profile)
        : false;
    const model =
      agent.model && !agent.model.empty ? agent.model.label || agent.model.model : 'Model not set';
    const modelAction = editable
      ? '<button type="button" class="ws-cmd-loadout-edit" data-cmd-edit-model="' +
        escapeHtml(agent.encodedName) +
        '">Change</button>'
      : '<span class="ws-cmd-loadout-readonly">Read only</span>';
    return (
      '<div class="ws-cmd-loadout-grid">' +
      // Model, provider, and prompt are shown here as read-only context and
      // edited through their own controls. A Toolbox never changes them
      // (PRD FR-53, FR-54).
      '<section class="ws-cmd-loadout-card"><header><span class="ws-cmd-loadout-kicker">Model</span>' +
      modelAction +
      '</header><strong>' +
      escapeHtml(model) +
      '</strong></section>' +
      '<section class="ws-cmd-loadout-card is-editor">' +
      this.renderLoadoutEditor(agent) +
      '</section>' +
      '</div>' +
      this.promptLoadoutHTML(agent)
    );
  }

  // The Workshop panel: named, versioned toolboxes for this agent instance.
  // workspace-toolbox.js owns everything inside the host; this only places it
  // and tells it which stable instance is selected (PRD FR-16, FR-37).
  toolboxWorkshopHTML(agent) {
    const instanceId = this.agentInstanceIdFor(agent);
    return (
      '<section class="ws-cmd-loadout-card is-workshop">' +
      '<header><span class="ws-cmd-loadout-kicker">Workshop</span></header>' +
      '<div id="workspace-toolbox-panel" class="ws-toolbox-panel" data-agent-instance-id="' +
      escapeHtml(instanceId) +
      '"></div>' +
      '</section>'
    );
  }

  // Resolve the stable AgentInstance.ID for the selected agent. Two instances of
  // one reusable agent share a name, so the node ID is what distinguishes them
  // — falling back to the first instance of that name only when the agent card
  // carries no node (PRD FR-16).
  agentInstanceIdFor(agent) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const instances = Array.isArray(page?.workspace?.agent_instances)
      ? page.workspace.agent_instances
      : [];
    if (!instances.length || !agent) return '';
    const nodeId = String(agent.nodeId || agent.node_id || '').trim();
    if (nodeId) {
      const byNode = instances.find(instance => String(instance?.node_id || '') === nodeId);
      if (byNode) return String(byNode.id || '');
    }
    const name = String(agent.name || '')
      .trim()
      .toLowerCase();
    const byName = instances.find(
      instance =>
        String(instance?.name || '')
          .trim()
          .toLowerCase() === name
    );
    return byName ? String(byName.id || '') : '';
  }

  // Mount the Workshop after the panel exists in the DOM. Called from the same
  // place that renders the agent tabs; a missing host or module is a no-op, so
  // the tab still works when the Workshop script has not loaded.
  mountToolboxWorkshop() {
    if (typeof document === 'undefined' || typeof window === 'undefined') return;
    const host = document.getElementById('workspace-toolbox-panel');
    const workshop = window.WorkspaceToolbox;
    if (!host || !workshop) return;
    const instanceId = host.getAttribute('data-agent-instance-id') || '';
    if (host.dataset && host.dataset.toolboxMountedFor === instanceId) return;
    if (host.dataset) host.dataset.toolboxMountedFor = instanceId;
    workshop.bindHost(host);
    void workshop.init({ agentInstanceId: instanceId });
  }

  recentActivityItems(agent) {
    if (!agent) return [];
    const page = this.page || {};
    const key = agent.key;
    const tasks = Array.isArray(page.tasks) ? page.tasks : agent.tasks;
    const sessions = Array.isArray(page.sessions) ? page.sessions : [];
    const items = [];

    tasks.forEach(task => {
      if (this.normalizeAgentKey(task?.to) !== key) return;
      const timestamp = task?.updated_at || task?.created_at;
      const time = Date.parse(timestamp || '');
      if (!Number.isFinite(time)) return;
      items.push({
        id: String(task.id || ''),
        kind: 'Ticket',
        title: String(task.description || task.name || task.title || 'Untitled ticket'),
        status: String(task.status || 'pending').replaceAll('_', ' '),
        timestamp: String(timestamp),
        time
      });
    });
    sessions.forEach(session => {
      if (this.normalizeAgentKey(session?.agent_name) !== key) return;
      const timestamp = session?.updated_at || session?.created_at;
      const time = Date.parse(timestamp || '');
      if (!Number.isFinite(time)) return;
      items.push({
        id: String(session.id || ''),
        kind: 'Session',
        title: String(session.title || session.name || 'Untitled session'),
        status: 'Workspace session',
        timestamp: String(timestamp),
        time
      });
    });

    return items.sort((left, right) => right.time - left.time);
  }

  formatActivityTimestamp(timestamp) {
    const date = new Date(timestamp);
    return Number.isNaN(date.getTime())
      ? ''
      : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  recentActivityTabHTML(agent) {
    const items = this.recentActivityItems(agent);
    if (!items.length) {
      return (
        '<div class="ws-cmd-tab-empty"><strong>No recent activity</strong>' +
        '<span>Tickets and sessions attributed to this agent will appear here.</span></div>'
      );
    }
    return (
      '<div class="ws-cmd-activity-list">' +
      items
        .map(
          item =>
            '<button type="button" class="ws-cmd-activity-item" data-cmd-' +
            (item.kind === 'Ticket' ? 'open-task' : 'open-session') +
            '="' +
            escapeHtml(item.id) +
            '">' +
            '<span class="ws-cmd-activity-kind">' +
            escapeHtml(item.kind) +
            '</span>' +
            '<span class="ws-cmd-activity-copy"><strong>' +
            escapeHtml(item.title) +
            '</strong>' +
            '<span>' +
            escapeHtml(item.status) +
            '</span></span>' +
            '<time datetime="' +
            escapeHtml(item.timestamp) +
            '">' +
            escapeHtml(this.formatActivityTimestamp(item.timestamp)) +
            '</time></button>'
        )
        .join('') +
      '</div>'
    );
  }

  unassignedQueueHTML(group) {
    const tasks = Array.isArray(group?.tasks) ? group.tasks : [];
    if (!tasks.length) return '';
    return (
      '<section class="ws-cmd-unassigned" aria-labelledby="ws-cmd-unassigned-title">' +
      '<div><span class="ws-cmd-unassigned-kicker">Dispatch queue</span>' +
      '<strong id="ws-cmd-unassigned-title">Unassigned tickets</strong></div>' +
      '<span class="ws-cmd-unassigned-count">' +
      tasks.length +
      '</span>' +
      '<button type="button" class="ws-cmd-agent-action" data-cmd-open-agent-manager="tasks">Review</button>' +
      '</section>'
    );
  }

  agentTabsHTML(agent) {
    const tabs = [
      { key: 'overview', label: 'Overview' },
      { key: 'tasks', label: 'Tickets' },
      // The tab KEY stays `loadout` — it is persisted in URL state and read by
      // the tab tests — while the visible label uses the cozy vocabulary
      // (PRD FR-168: Loadout → Toolbox).
      { key: 'loadout', label: 'Toolbox' },
      { key: 'recent', label: 'Recent Activity' }
    ];
    const safeKey = agent.key.replace(/[^a-z0-9_-]+/gi, '-');
    const tabList = tabs
      .map(tab => {
        const active = tab.key === this.activeAgentTab;
        return (
          '<button type="button" role="tab" class="ws-cmd-agent-tab' +
          (active ? ' is-active' : '') +
          '" id="ws-cmd-agent-tab-' +
          safeKey +
          '-' +
          tab.key +
          '" aria-selected="' +
          (active ? 'true' : 'false') +
          '" aria-controls="ws-cmd-agent-panel-' +
          safeKey +
          '-' +
          tab.key +
          '" tabindex="' +
          (active ? '0' : '-1') +
          '" data-cmd-agent-tab="' +
          tab.key +
          '">' +
          tab.label +
          '</button>'
        );
      })
      .join('');
    const content = {
      overview: this.overviewTabHTML(agent),
      tasks: this.tasksTabHTML(agent),
      loadout: this.toolboxWorkshopHTML(agent) + this.loadoutTabHTML(agent),
      recent: this.recentActivityTabHTML(agent)
    };
    const panels = tabs
      .map(tab => {
        const active = tab.key === this.activeAgentTab;
        return (
          '<section role="tabpanel" class="ws-cmd-agent-tabpanel' +
          (active ? ' is-active' : '') +
          '" id="ws-cmd-agent-panel-' +
          safeKey +
          '-' +
          tab.key +
          '" aria-labelledby="ws-cmd-agent-tab-' +
          safeKey +
          '-' +
          tab.key +
          '"' +
          (active ? '' : ' hidden') +
          '>' +
          content[tab.key] +
          '</section>'
        );
      })
      .join('');
    return (
      '<section class="ws-cmd-agent-overview" aria-label="' +
      escapeHtml(agent.name) +
      ' overview">' +
      '<div class="ws-cmd-agent-tabs" role="tablist" aria-label="Agent overview sections">' +
      tabList +
      '</div>' +
      '<div class="ws-cmd-agent-panel-body">' +
      panels +
      '</div>' +
      '</section>'
    );
  }

  // ---------- Role roster ----------
  //
  // The same component the Create Workspace Team step renders, driven by live
  // state: each action persists immediately through the per-role endpoints and
  // the server's answer — the roster as it now stands — replaces what is shown.
  // Nothing is rendered from an optimistic local guess, which is why an agent
  // deleted on /agents simply comes back as an empty role.

  async loadRoleRoster(force = false) {
    const workspaceId = this.workspaceId();
    if (!workspaceId) return null;
    if (!force && this.roleRosterFor === workspaceId && this.roleRoster) return this.roleRoster;
    // Concurrent callers share one request. The page's own load and the
    // entry-agent prompt's check both want the roster during boot, and without
    // this they raced into two identical fetches.
    if (this.roleRosterInFlight) return this.roleRosterInFlight;
    this.roleRosterInFlight = (async () => {
      try {
        const response = await fetch(
          '/api/workspaces/' + encodeURIComponent(workspaceId) + '/roles'
        );
        if (!response.ok) return null;
        const data = await response.json();
        this.roleRoster = data?.roles || null;
        this.roleRosterFor = workspaceId;
        if (this.active && this.roleRoster?.manager_setup_required) window.location.reload();
      } catch (err) {
        this.roleRoster = null;
      } finally {
        this.roleRosterInFlight = null;
      }
      return this.roleRoster;
    })();
    return this.roleRosterInFlight;
  }

  mountRoleRoster() {
    this.mapTeamDeck?.update();
    const host = this.container?.querySelector('[data-cmd-role-roster]');
    const component = typeof window === 'undefined' ? null : window.WorkspaceRoleRoster;
    if (!host || !component) return;
    const roster = this.roleRoster;
    if (!roster || !roster.total_count) {
      host.hidden = true;
      host.replaceChildren();
      return;
    }
    host.hidden = false;
    // Either the Base actions or the empty team can offer this role's Create.
    // The row keeps "Use an agent you have…" in both cases.
    const scope = host.closest?.('.ws-cmd-overview') || host.parentElement;
    const offered = scope?.querySelector?.('[data-cmd-roster-offer]');
    component.render(host, roster, {
      title: 'Roles',
      offeredRoleId: offered?.getAttribute('data-cmd-hire-role') || '',
      groupWorkspaceHref: roster.group_workspace_id
        ? '/workspaces/' + encodeURIComponent(roster.group_workspace_id)
        : '',
      agentHref: name => '/agents?agent=' + encodeURIComponent(name),
      onRequestCreate: (roleId, row) => this.openRoleCreateModal(roleId, row),
      onAssign: (roleId, row) => this.openRoleAssignPicker(roleId, row),
      onClear: (roleId, row) => this.clearRole(roleId, row)
    });
  }

  // Create opens the app's canonical Create Agent modal, prefilled for the
  // role. Nothing is nested here — the workspace page is not itself a modal —
  // so it simply shows, and the role is filled when it is submitted.
  openRoleCreateModal(roleId, row) {
    const formApi = typeof window === 'undefined' ? null : window.AgentCreateForm;
    const modalElement = document.getElementById('addAgentModal');
    const host = document.getElementById('agentCreateFormHost');
    if (!formApi || !modalElement || !host || typeof bootstrap === 'undefined') return;

    this.roleCreateRoleId = roleId;
    this.roleCreateOpener = this.page?.managerSetupOnly
      ? document.getElementById('managerSetupAction')
      : document.activeElement;
    modalElement.dataset.agentCreateMode = 'workspace-role-live';
    modalElement.classList.add('is-workspace-agent-draft');

    const title = document.getElementById('addAgentModalTitleText');
    const groupHire = this.page?.managerSetupOnly && roleId === 'group-manager';
    const baseHire = this.page?.interestBase && roleId === 'group-manager';
    if (title) {
      title.textContent = baseHire
        ? 'Hire a manager'
        : groupHire
          ? 'Hire a group manager'
          : 'Create an agent for ' + row.label;
    }
    const context = document.getElementById('agentCreateDraftContext');
    const contextTitle = document.getElementById('agentCreateDraftContextTitle');
    const contextText = document.getElementById('agentCreateDraftContextText');
    if (context) context.hidden = false;
    if (contextTitle) contextTitle.textContent = row.label + ' · ' + row.designation;
    if (contextText) {
      contextText.textContent = baseHire
        ? row.description + ' After hiring, your manager can guide you through setup.'
        : row.description
          ? row.description + ' It is created and attached to this workspace immediately.'
          : 'This agent is created and attached to this workspace immediately.';
    }
    // Where this hire gives the workspace its lead and a linked folder has
    // had no look, the manager looks around it first; the hire then asks for
    // that look. Otherwise the dialog reads as it always has (hire-starts-look
    // PRD 8, 9).
    this.roleCreateLook = showHireLookSentence(
      document.getElementById('agentCreateDraftLook'),
      groupHire ? null : this.page?.linkedLookOffer
    );
    const portrait = document.getElementById('agentCreateDraftPortrait');
    if (portrait) portrait.innerHTML = '';
    const summary = document.getElementById('agentCreateDraftSummary');
    if (summary) {
      summary.innerHTML =
        '<div><dt>Role</dt><dd>' +
        escapeHtml(row.label) +
        '</dd></div><div><dt>Scope</dt><dd>' +
        escapeHtml(row.scopeLine) +
        '</dd></div>';
    }
    const error = document.getElementById('agentCreateDraftError');
    if (error) {
      error.hidden = true;
      error.textContent = '';
    }

    // Seeded with what the blueprint proposes, so the form shows the
    // instructions this agent would actually get. An empty prompt box hid a
    // 250-character prompt the server was about to apply anyway.
    const proposed = row.proposed || {};
    // A program Home role has no proposal to show: its prompt is applied by
    // Ori from the template, so the form says so instead of offering an empty
    // box whose contents the server would ignore.
    const templateInstructions = this.roleUsesTemplateInstructions(row);
    // With no default model, Create asks for one and the choice becomes
    // Ori's default (hire-asks-for-model).
    const modelAsk = this.roleCreateModelAsk();
    this.roleCreateAsksModel = Boolean(modelAsk?.required);
    this.roleCreateForm = formApi.mount(host, {
      idPrefix: 'agent',
      profile: formApi.PROFILE_TEMPLATE,
      providers: modelAsk
        ? modelAsk.providers
        : Array.isArray(this.roleRosterProviders)
          ? this.roleRosterProviders
          : [],
      omitFields: templateInstructions ? ['systemPrompt'] : [],
      note: templateInstructions ? groupTemplateRolePromptNote(this.groupTemplateStatus) : '',
      modelPlaceholder: modelAsk?.placeholder || '',
      modelRequired: this.roleCreateAsksModel,
      modelNote: modelAsk?.note || '',
      values: {
        name: row.proposed?.name || row.label,
        model: proposed.model || '',
        provider: proposed.provider || '',
        systemPrompt: proposed.system_prompt || ''
      }
    });
    this.roleCreateAppearance?.destroy();
    this.roleCreateAppearance = formApi.mountStagedAppearance(this.roleCreateForm, {
      role: proposed.role || (row.primary ? 'orchestrator' : 'specialist'),
      appearance: proposed.appearance,
      suggestCharacter: roleId === 'manager' && !proposed.appearance
    });
    // A landing can open this form before the group's template status has
    // loaded; ensureGroupTemplateStatus names the provider once it arrives.
    this.roleCreateTemplateNote = templateInstructions;

    const createButton = document.getElementById('createAgentBtn');
    if (createButton) {
      if (!createButton.dataset.workspaceDraftOriginalHtml) {
        createButton.dataset.workspaceDraftOriginalHtml = createButton.innerHTML;
      }
      createButton.textContent = groupHire || baseHire ? 'Hire manager' : 'Create and fill role';
      createButton.disabled = false;
    }
    this.syncRoleCreateButton();
    this.roleCreateForm.get('model')?.addEventListener('change', () => this.syncRoleCreateButton());
    this.bindRoleCreateModal(modalElement);
    modalElement.addEventListener('shown.bs.modal', () => this.roleCreateForm?.focus('name'), {
      once: true
    });
    bootstrap.Modal.getOrCreateInstance(modalElement).show();
    return true;
  }

  // Bound once per view. The capture phase matters: it has to run before the
  // standalone agents.js handlers, or submitting would POST /api/agents and
  // create an agent bound to no role at all.
  bindRoleCreateModal(modalElement) {
    if (this.roleCreateModalBound) return;
    this.roleCreateModalBound = true;
    const submit = event => {
      if (modalElement.dataset.agentCreateMode !== 'workspace-role-live') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void this.submitRoleCreateModal();
    };
    document.getElementById('createAgentBtn')?.addEventListener('click', submit, true);
    document.getElementById('addAgentForm')?.addEventListener('submit', submit, true);
    modalElement.addEventListener('hide.bs.modal', event => {
      if (this.page?.managerSetupOnly && this.roleCreateSubmitting) event.preventDefault();
    });
    modalElement.addEventListener('hidden.bs.modal', () => {
      if (modalElement.dataset.agentCreateMode !== 'workspace-role-live') return;
      const leaveGroupSetup =
        this.page?.managerSetupOnly && this.roleCreateRoleId === 'group-manager';
      this.finishRoleCreateModal();
      if (leaveGroupSetup) window.location.replace('/?view=map');
    });
  }

  async submitRoleCreateModal(reviewModel = reviewHireModel) {
    const form = this.roleCreateForm;
    const roleId = this.roleCreateRoleId;
    if (!form || !roleId) return;
    const result = form.extract();
    if (!result.valid) {
      form.focus(Object.keys(result.errors)[0] || 'name');
      return;
    }
    const values = result.values;
    const error = document.getElementById('agentCreateDraftError');
    const body = {
      mode: 'create',
      name: String(values.name || '').trim(),
      provider: values.provider || '',
      model: values.model || ''
    };
    const appearance = this.roleCreateAppearance?.createRequest({ onlyIfChanged: true });
    if (appearance) body.appearance = appearance;
    // Sent so an edit actually reaches the created agent. It used to be
    // collected by the form and dropped on the way out. A form mounted
    // without a prompt (a program Home role) sends none at all.
    if (Object.prototype.hasOwnProperty.call(values, 'systemPrompt')) {
      body.system_prompt = values.systemPrompt || '';
    }
    // Present only for a model that takes a level (Codex, Claude Code).
    if (values.reasoningEffort) body.reasoning_effort = values.reasoningEffort;
    // Only where the dialog said the manager looks around first.
    if (this.roleCreateLook) body.look = true;
    // Only where the dialog asked for the model because Ori had no default:
    // the server saves it as the default before it hires (hire-asks-for-model).
    if (this.roleCreateAsksModel) body.save_default_model = true;
    if (this.roleCreateSubmitting) return;
    this.roleCreateSubmitting = true;
    let outcome;
    try {
      if (body.save_default_model && !(await reviewModel(body))) return;
      if (this.roleCreateForm !== form || this.roleCreateRoleId !== roleId) return;
      outcome = await this.fillRole(roleId, body);
    } finally {
      this.roleCreateSubmitting = false;
    }
    if (outcome && outcome.error) {
      // The server owns name collisions; surface its message on the form
      // rather than closing on a failure.
      if (error) {
        error.textContent = outcome.error;
        error.hidden = false;
      }
      form.focus(/model/.test(String(outcome.code || '')) ? 'model' : 'name');
      return;
    }
    // The model it asked for is Ori's default now: the next Create asks nothing.
    if (body.save_default_model) this.roleDefaultModelSet = true;
    // Setup reloads the gated route on success. Hiding the form here would
    // also trigger the group's cancel-and-return-to-map action.
    if (!this.page?.managerSetupOnly)
      bootstrap.Modal.getOrCreateInstance(document.getElementById('addAgentModal')).hide();
  }

  finishRoleCreateModal() {
    const modalElement = document.getElementById('addAgentModal');
    if (!modalElement) return;
    modalElement.classList.remove('is-workspace-agent-draft');
    delete modalElement.dataset.agentCreateMode;
    const title = document.getElementById('addAgentModalTitleText');
    if (title) title.textContent = 'Create New Agent';
    const context = document.getElementById('agentCreateDraftContext');
    if (context) context.hidden = true;
    showHireLookSentence(document.getElementById('agentCreateDraftLook'), null);
    this.roleCreateLook = false;
    this.roleCreateAsksModel = false;
    const createButton = document.getElementById('createAgentBtn');
    if (createButton?.dataset.workspaceDraftOriginalHtml) {
      createButton.innerHTML = createButton.dataset.workspaceDraftOriginalHtml;
      delete createButton.dataset.workspaceDraftOriginalHtml;
      createButton.disabled = false;
    }
    this.roleCreateAppearance?.destroy();
    this.roleCreateAppearance = null;
    window.resetStandaloneAgentCreateForm?.();
    const roleId = this.roleCreateRoleId;
    this.roleCreateRoleId = '';
    this.roleCreateForm = null;
    if (this.roleCreateOpener?.dataset?.homePress === 'hire-manager') {
      const hire = this.container?.querySelector('[data-home-press="hire-manager"]');
      if (hire) return hire.focus();
    }
    // The successful Base hire hands focus to the invitation in Overview.
    if (this.page?.interestBase && roleId === 'group-manager' && this.roleRoster?.filled_count)
      return;
    window.WorkspaceRoleRoster?.focusRole(
      this.container?.querySelector('[data-cmd-role-roster]'),
      roleId
    ) || this.roleCreateOpener?.focus?.();
  }

  async fillRole(roleId, body) {
    const workspaceId = this.workspaceId();
    if (!workspaceId) return;
    try {
      const response = await fetch(
        '/api/workspaces/' +
          encodeURIComponent(workspaceId) +
          '/roles/' +
          encodeURIComponent(roleId),
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        // Returned rather than only announced: the Create modal has to keep
        // the form open and show the reason on the field that caused it.
        // The API's error envelope is {code, message}; `error` is only used by
        // a few older handlers, so read both rather than falling back to a
        // generic line that throws away "you already have an agent named X".
        const message = data?.message || data?.error || 'That role could not be filled.';
        this.announceRole(message);
        // A refusal can mean another session already changed this role.
        void this.refreshCanonicalRoleState();
        return { error: message, code: String(data?.code || '') };
      }
      if (this.page?.managerSetupOnly) {
        const filled = data?.roles?.roles?.find(role => role.role_id === roleId);
        if (data?.roles?.workspace_id !== workspaceId || filled?.state !== 'filled') {
          return { error: 'Manager setup could not be confirmed. Reload to check the workspace.' };
        }
        window.location.reload();
        return { ok: true };
      }
      this.roleRoster = data?.roles || this.roleRoster;
      if (
        this.page?.interestBase &&
        roleId === 'group-manager' &&
        workspaceId === this.workspaceId()
      ) {
        this.baseGuide = null;
        this.focusBaseOffer = workspaceId;
      }
      this.mountRoleRoster();
      this.announceRoleChange(roleId, body.name + ' now fills');
      void this.ensureGroupTemplateStatus();
      // The workspace's own agent list changed, so re-read it rather than
      // letting the deck describe a team the roster has already moved past.
      // The agents live on the workspace record, so it is the record that is
      // re-read.
      await this.page?.loadWorkspace?.();
      // The face is drawn from the saved agent, never from what the dialog had
      // selected: with no appearance sent, the server chose the character.
      // The tile, the Commander balloon and the Map draw it without a reload.
      await this.page?.refreshAgentProfiles?.();
      // Which folders have had no look comes with the folders' own read: a
      // hire changes it (hire_look gives way to look_around), so it is read
      // again rather than left saying what a hire would do.
      void this.page?.loadDirectories?.();
      // The hire started the manager's look at linked folders: their
      // buildings and tickets say so without a visit to Files.
      if (Number(data?.looks_started) > 0) {
        await this.page?.linkedLooks?.refresh?.();
        void this.page?.loadTasks?.();
      }
      this.render();
      return { ok: true };
    } catch (err) {
      // A lost response may still have been applied; show the server's roster
      // rather than guessing either way.
      const message = 'That role could not be confirmed. Showing its current state.';
      this.announceRole(message);
      void this.refreshCanonicalRoleState();
      return { error: message };
    }
  }

  // After a refused or unconfirmed role write, replace every local view of the
  // roster and group status with the server's canonical answer.
  async refreshCanonicalRoleState() {
    await this.loadRoleRoster(true);
    if (this.active && this.page?.interestBase) this.render();
    else this.mountRoleRoster();
    await this.ensureGroupTemplateStatus();
  }

  async clearRole(roleId, row) {
    const workspaceId = this.workspaceId();
    if (!workspaceId) return;
    // Clearing the role that holds the entry agent leaves chat with nobody to
    // talk to, so it is confirmed and the consequence is named (FR41).
    const holdsEntry = row?.agent?.name && this.page?.isWorkspaceEntryAgent?.(row.agent.name);
    if (row?.source === 'equipped' && row?.agent?.name) {
      // The Base's own manager leads it on top of its own instructions: it
      // stays on the team as itself, so chat keeps its agent.
      const proceed = window.confirm(
        'Clear ' +
          row.label +
          '? ' +
          row.agent.name +
          ' stays on the team as itself, without this role’s instructions and skill. The Base will ask for a lead.'
      );
      if (!proceed) return;
    } else if (holdsEntry) {
      const proceed = window.confirm(
        (roleId === 'manager' ||
        (roleId === 'group-manager' &&
          !this.page?.interestBase &&
          this.page?.workspace?.shared_data?.optional_group_manager === true)
          ? 'You will need to set up a Manager before using this workspace again.'
          : 'Chat in this workspace will have no agent until you fill this role.') +
          '\n\n' +
          'Clear ' +
          row.label +
          '? ' +
          row.agent.name +
          ' stays in your agents and is not deleted.'
      );
      if (!proceed) return;
    }
    try {
      const response = await fetch(
        '/api/workspaces/' +
          encodeURIComponent(workspaceId) +
          '/roles/' +
          encodeURIComponent(roleId) +
          (this.page?.managerSetupOnly ? '?missing_manager=1' : ''),
        { method: 'DELETE' }
      );
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        this.announceRole(data?.message || data?.error || 'That role could not be cleared.');
        void this.refreshCanonicalRoleState();
        return;
      }
      this.roleRoster = data?.roles || this.roleRoster;
      this.mountRoleRoster();
      if (this.roleRoster?.manager_setup_required && !this.page?.managerSetupOnly) {
        window.location.reload();
        return;
      }
      this.announceRoleChange(roleId, 'Nobody fills');
      void this.ensureGroupTemplateStatus();
      await this.page?.loadWorkspace?.();
      this.render();
    } catch (err) {
      this.announceRole('That role change could not be confirmed. Showing its current state.');
      void this.refreshCanonicalRoleState();
    }
  }

  // Assigning from the workspace reuses the page's existing add-agent picker;
  // the chosen agent is bound to this role rather than attached loose.
  openRoleAssignPicker(roleId, row) {
    this.roleRosterAssigning = roleId;
    const page = this.page || {};
    if (typeof page.openAddAgentModal === 'function') {
      page.openAddAgentModal({ roleId, roleLabel: row?.label || '' });
      return;
    }
    this.announceRole('Assigning an agent needs the agent picker, which is unavailable here.');
  }

  announceRoleChange(roleId, phrase) {
    const role = (this.roleRoster?.roles || []).find(item => item.role_id === roleId);
    if (!role) return;
    this.announceRole(phrase + ' ' + role.label + '.');
  }

  // One announcement per change, never a re-read of the whole roster (FR68).
  announceRole(message) {
    const host = this.container?.querySelector('[data-cmd-role-live]');
    if (host) host.textContent = message;
  }

  // The blueprint's roles, mounted above the agent deck. This container is
  // rebuilt with innerHTML on every render and the roster is real DOM with
  // bound listeners, so only its EMPTY host is emitted here — mountRoleRoster()
  // fills it afterwards, the same reason the Board and config panels are
  // relocated rather than re-serialized.
  roleRosterHostHTML() {
    return (
      '<div class="ws-cmd-role-roster" data-cmd-role-roster hidden></div>' +
      '<div class="sr-only" data-cmd-role-live aria-live="polite" aria-atomic="true"></div>'
    );
  }

  // ---------- Hire offer ----------
  //
  // An empty roster says what the user is about to do, not what the workspace
  // lacks. A blueprint role nobody fills is named and opens that role's own
  // Create; without one, the offer opens the Add Agent modal. It is an
  // invitation: an empty blueprint workspace is a supported end state.

  // The roster's own order (required roles first), skipping a role the user
  // cannot fill from here — the same rows the roster offers Create on.
  openRoles() {
    const component = typeof window === 'undefined' ? null : window.WorkspaceRoleRoster;
    if (!component || !this.roleRoster) return [];
    return component
      .rowsFrom(this.roleRoster)
      .filter(row => row.state !== 'filled' && !row.readOnly && !row.needsClear && row.label);
  }

  firstOpenRole() {
    return this.openRoles()[0] || null;
  }

  // A Base stays usable solo. Offer only its own fillable manager role, even
  // when a roster reload or a workspace switch races the button press.
  baseManagerRole() {
    if (
      !this.page?.interestBase ||
      !this.isGroupWorkspace() ||
      this.roleRoster?.workspace_id !== this.workspaceId()
    )
      return null;
    return this.openRoles().find(row => row.roleId === 'group-manager') || null;
  }

  // Beside the roster, the empty team's one button is the hire of its only
  // open role, and that row then leaves out its own Create. Several open
  // roles are listed once, each row with its own two actions, so no button
  // there repeats one of them: null.
  rosterHireOffer() {
    if (this.baseManagerRole()) return null; // Already offered in the Base actions.
    return this.openRoles().length > 1 ? null : this.hireOffer();
  }

  hireOffer() {
    const role = this.firstOpenRole();
    if (!role) return { roleId: '', label: 'Hire an agent' };
    return {
      roleId: role.roleId,
      label: role.label === 'Manager' ? 'Hire a manager' : 'Hire for ' + role.label
    };
  }

  // A role that has been filled or removed since the offer was drawn falls
  // back to Add Agent rather than opening a Create the server would refuse.
  requestHire(roleId) {
    const id = String(roleId || '');
    const row = id
      ? (window.WorkspaceRoleRoster?.rowsFrom(this.roleRoster) || []).find(
          item => item.roleId === id && item.state !== 'filled'
        )
      : null;
    if (row) {
      this.openRoleCreateModal(row.roleId, row);
      return;
    }
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (page && typeof page.openAddAgentModal === 'function') page.openAddAgentModal();
  }

  // ---------- The Home's shared assistant (library projects) ----------

  // The roster's group_workspace_id names the Home that manages roles this
  // workspace cannot change itself; a Home's own roster names itself.
  linkedProjectWithEmptyRoster() {
    const roster = this.roleRoster;
    const home = String(roster?.group_workspace_id || '');
    return !!roster && !(roster.filled_count > 0) && home !== '' && home !== this.workspaceId();
  }

  async loadSharedAssistantOffer() {
    const workspaceId = this.workspaceId();
    const view = await loadProjectStaffing(workspaceId);
    // A late answer for another workspace is dropped.
    if (workspaceId !== this.workspaceId()) return;
    this.sharedAssistantView = view;
  }

  // The offer's markup, for any empty roster that draws it (this view, the
  // agents modal and the Details page). Empty when there is nothing to offer.
  sharedAssistantOfferHTML(buttonClass) {
    return sharedAssistantOfferHTML(projectStaffingOffer(this.sharedAssistantView), buttonClass);
  }

  // The explicit action: one POST, then the canonical roster and workspace
  // are read again. A refusal or an unknown answer shows its reason and the
  // offer is re-read; nothing is retried on its own.
  async addSharedAssistantFromOffer(button) {
    const workspaceId = this.workspaceId();
    const view = this.sharedAssistantView;
    if (!workspaceId || !view || this.sharedAssistantBusy) return;
    this.sharedAssistantBusy = true;
    const holder = button?.closest?.('[data-shared-assistant-offer]');
    const status = holder?.querySelector?.('[data-shared-assistant-status]');
    if (button) button.disabled = true;
    if (status) status.textContent = 'Adding the assistant…';
    // One id per workspace until it succeeds: a retry after a lost answer is
    // the same request.
    this.sharedAssistantRequestId =
      this.sharedAssistantRequestFor === workspaceId && this.sharedAssistantRequestId
        ? this.sharedAssistantRequestId
        : `library-staffing-${globalThis.crypto.randomUUID()}`;
    this.sharedAssistantRequestFor = workspaceId;
    const result = await addSharedAssistant(workspaceId, view, {
      requestId: this.sharedAssistantRequestId
    });
    this.sharedAssistantBusy = false;
    if (workspaceId !== this.workspaceId()) return;
    if (result.ok) {
      this.sharedAssistantRequestId = '';
      const name = result.staffing?.agent_name || view.role_label || 'The assistant';
      this.announceRole(`${name} now works here.`);
      await this.refreshCanonicalRoleState();
      await this.page?.loadWorkspace?.();
      this.sharedAssistantView = null;
      this.render();
      this.page?.renderAgentGroups?.();
      return;
    }
    await this.loadSharedAssistantOffer();
    this.render();
    this.page?.renderAgentGroups?.();
    const message = result.message || 'The assistant could not be added.';
    this.announceRole(message);
    const fresh = this.container?.querySelector?.('[data-shared-assistant-status]');
    if (fresh) fresh.textContent = message;
  }

  // Keeps data-cmd-add-agent so every existing click path still reaches it;
  // data-cmd-hire-role tells that path which role the offer named.
  // The heading and optional folder guidance, from the server's answer
  // (hire-starts-look PRD 1 to 4). The Details page asks for them here too.
  emptyRosterWords() {
    return emptyRosterWords(this.page?.linkedLookOffer);
  }

  emptyRosterText() {
    const { heading, line } = this.emptyRosterWords();
    return line ? `${heading} ${line}` : heading;
  }

  // `besideRoster` is the Team card and Manage team, where the roster is
  // drawn next to this offer: see rosterHireOffer. The button is marked so
  // the roster knows which row it stands for.
  emptyRosterHireHTML({ besideRoster = false } = {}) {
    const offer = besideRoster ? this.rosterHireOffer() : this.hireOffer();
    const words = this.emptyRosterWords();
    const shared = this.sharedAssistantOfferHTML('ws-cmd-agent-action is-primary');
    // Beside the roster it stands in for the row's own Create, so it keeps
    // that button's weight, unless the Home's assistant is the first offer.
    const tone = besideRoster ? (shared ? '' : ' is-primary') : this.secondaryActionClass();
    return (
      '<strong>' +
      escapeHtml(words.heading) +
      '</strong>' +
      (words.line ? '<span>' + escapeHtml(words.line) + '</span>' : '') +
      shared +
      (offer
        ? '<button type="button" class="ws-cmd-agent-action' +
          tone +
          '" data-cmd-add-agent' +
          (offer.roleId ? ' data-cmd-hire-role="' + escapeHtml(offer.roleId) + '"' : '') +
          (besideRoster && offer.roleId ? ' data-cmd-roster-offer' : '') +
          '>' +
          escapeHtml(offer.label) +
          '</button>'
        : '')
    );
  }

  renderGarrison() {
    if (!AGENT_TAB_KEYS.includes(this.activeAgentTab)) this.activeAgentTab = 'overview';
    const groups = this.agentGroups();
    const selectedGroup = this.selectedAgentGroup(groups.agents);
    if (!selectedGroup) {
      this.selectedAgentKey = '';
      return (
        this.roleRosterHostHTML() +
        '<div class="ws-cmd-deck-empty"><div class="ws-cmd-deck-empty-glyph">◇</div>' +
        this.emptyRosterHireHTML({ besideRoster: true }) +
        '</div>'
      );
    }
    const agents = groups.agents.map(group => this.agentViewModel(group)).filter(Boolean);
    const selected = agents.find(agent => agent.key === this.selectedAgentKey) || agents[0];
    const roster = agents.map(agent => this.rosterItemHTML(agent)).join('');
    const statusAnnouncement = selected.name + ' selected. ' + (selected.status?.label || 'Idle');
    const announce = statusAnnouncement === this.lastAnnouncedAgentStatus ? '' : statusAnnouncement;
    this.lastAnnouncedAgentStatus = statusAnnouncement;
    return (
      this.roleRosterHostHTML() +
      '<div class="ws-cmd-deck">' +
      '<aside class="ws-cmd-roster" aria-label="Workspace agents">' +
      '<header class="ws-cmd-roster-head"><div><span>Agent roster</span><strong>' +
      agents.length +
      '</strong></div><button type="button" class="ws-cmd-icon-btn" data-cmd-add-agent' +
      ' aria-label="Add agent">＋</button></header>' +
      '<div class="ws-cmd-roster-list">' +
      roster +
      '</div>' +
      this.unassignedQueueHTML(groups.unassigned) +
      '</aside>' +
      this.agentStageHTML(selected) +
      this.agentTabsHTML(selected) +
      '<div class="ws-cmd-agent-live sr-only" aria-live="polite" aria-atomic="true">' +
      escapeHtml(announce) +
      '</div>' +
      '</div>'
    );
  }

  // ---------- Operations Map mode ----------

  taskStatusLabel(status) {
    const normalized = String(status || 'pending')
      .trim()
      .replaceAll('_', ' ');
    return normalized ? normalized.charAt(0).toUpperCase() + normalized.slice(1) : 'Pending';
  }

  taskUpdatedTime(task) {
    const raw = task?.updated_at || task?.created_at || '';
    const time = Date.parse(raw);
    return Number.isFinite(time) ? time : 0;
  }

  taskHumanLoopState(task) {
    return String(task?.context?.human_loop?.state || '')
      .trim()
      .toLowerCase();
  }

  // These delegate to the shared task-presentation predicates so the Map no
  // longer maintains its own copy. Behaviour is byte-identical to the prior
  // inline logic (FR29, inert landing).
  isBlockedTask(task) {
    return sharedIsBlockedTask(task);
  }

  isNeedsInputTask(task) {
    return sharedIsNeedsInputTask(task);
  }

  isWorkingTask(task) {
    return sharedIsWorkingTask(task);
  }

  isQueuedTask(task) {
    return sharedIsQueuedTask(task);
  }

  taskPriority(task) {
    if (this.isBlockedTask(task)) return 0;
    if (this.isNeedsInputTask(task)) return 1;
    if (this.isWorkingTask(task)) return 2;
    if (this.isQueuedTask(task)) return 3;
    return 4;
  }

  mapAgentStatus(agent) {
    const tasks = Array.isArray(agent?.tasks) ? agent.tasks : [];
    if (tasks.some(task => this.isBlockedTask(task))) {
      return {
        key: 'blocked',
        label: 'Blocked',
        detail: 'Needs attention before work can continue'
      };
    }
    if (tasks.some(task => this.isNeedsInputTask(task))) {
      return { key: 'needs-input', label: 'Needs input', detail: 'Waiting for user input' };
    }
    if (tasks.some(task => ['failed', 'timed_out'].includes(resolveTaskPresentation(task).state))) {
      return { key: 'blocked', label: 'Needs attention', detail: 'Inspect the run result' };
    }
    // The folder's Commander waits on the person: its card says so, in the words
    // the balloon's folded line uses, instead of a status
    // taken from tickets ("Working", "Ready to help"). A ticket that itself needs
    // the person keeps its own status (above).
    const waiting = this.folderAgentWaitingFor(agent?.name);
    if (waiting) return { key: 'needs-you', label: waiting.status, detail: waiting.text };
    // A linked folder's look speaks in the same words on the card.
    const linked = linkedLookStatus(this.linkedLookViews(), agent?.name);
    if (linked) return linked;
    if (tasks.some(task => this.isWorkingTask(task))) {
      return { key: 'working', label: 'Working', detail: 'Ticket in progress' };
    }
    if (
      tasks.some(task =>
        ['ready', 'needs_assignment'].includes(resolveTaskPresentation(task).state)
      )
    ) {
      return { key: 'waiting', label: 'Waiting', detail: 'Ticket queued' };
    }
    if (tasks.some(task => resolveTaskPresentation(task).isUnknown)) {
      return { key: 'unknown', label: 'Check tickets', detail: 'Ticket state is unrecognized' };
    }
    if (this.page?.tasksLoading || this.page?.tasksLoadFailed) {
      return { key: 'unknown', label: 'Checking work', detail: 'Ticket status is not confirmed' };
    }
    if (agent?.status && agent.status.key !== 'idle') return agent.status;
    return { key: 'idle', label: 'Ready to help', detail: 'No queued or active tickets' };
  }

  mapAgentViewModels() {
    const groups = this.agentGroups();
    const selectedGroup = this.selectedAgentGroup(groups.agents);
    if (!selectedGroup) {
      this.selectedAgentKey = '';
      return { agents: [], unassigned: groups.unassigned, selected: null };
    }
    const agents = groups.agents
      .map(group => this.agentViewModel(group))
      .filter(Boolean)
      .map(agent => {
        const status = this.mapAgentStatus(agent);
        return {
          ...agent,
          status,
          tone: this.statusTone(status.key, status.label),
          destination: this.agentMapDestination(agent, status)
        };
      });
    const selected = agents.find(agent => agent.key === this.selectedAgentKey) || agents[0] || null;
    if (selected) this.selectedAgentKey = selected.key;
    return { agents, unassigned: groups.unassigned, selected };
  }

  priorityTaskForAgent(agent) {
    const tasks = Array.isArray(agent?.tasks) ? agent.tasks.slice() : [];
    if (!tasks.length) return null;
    return tasks.sort((left, right) => {
      const priorityDelta = this.taskPriority(left) - this.taskPriority(right);
      if (priorityDelta !== 0) return priorityDelta;
      return this.taskUpdatedTime(right) - this.taskUpdatedTime(left);
    })[0];
  }

  latestTaskActivity(task) {
    const taskId = String(task?.id || '');
    const map = this.page && this.page._taskActivity;
    if (!taskId || !map || typeof map.get !== 'function') return null;
    return map.get(taskId) || null;
  }

  formatRelativeTime(value) {
    const time = typeof value === 'number' ? value : Date.parse(value || '');
    if (!Number.isFinite(time) || time <= 0) return '';
    const diff = Date.now() - time;
    const abs = Math.abs(diff);
    const ahead = diff < 0;
    if (abs < 60000) return 'just now';
    const mins = Math.round(abs / 60000);
    if (mins < 60) return ahead ? 'in ' + mins + 'm' : mins + 'm ago';
    const hours = Math.round(abs / 3600000);
    if (hours < 24) return ahead ? 'in ' + hours + 'h' : hours + 'h ago';
    const days = Math.round(abs / 86400000);
    if (days < 7) return ahead ? 'in ' + days + 'd' : days + 'd ago';
    return new Date(time).toLocaleDateString();
  }

  agentActivitySummary(agent) {
    const task = this.priorityTaskForAgent(agent) || agent?.currentTask;
    if (!task) {
      const recent = this.recentActivityItems(agent)[0];
      if (!recent) return null;
      return {
        taskLabel: recent.title,
        statusLabel: recent.status,
        activityLabel: recent.kind + ' updated',
        whenLabel: this.formatRelativeTime(recent.time),
        timestamp: recent.timestamp
      };
    }
    const activity = this.latestTaskActivity(task);
    const timestamp = activity?.at || this.taskUpdatedTime(task);
    return {
      taskLabel: String(task.description || task.name || task.title || 'Untitled ticket'),
      statusLabel: this.ticketStatusText(task),
      activityLabel: activity?.label || '',
      whenLabel: this.formatRelativeTime(timestamp),
      timestamp: task.updated_at || task.created_at || ''
    };
  }

  agentMapDestination(agent, status = agent?.status) {
    const key = String(status?.key || '')
      .trim()
      .toLowerCase();
    if (key === 'blocked' || key === 'needs-input') return 'tasks';
    if (key === 'working') {
      const summary = this.agentActivitySummary(agent);
      return /tool|→/.test(String(summary?.activityLabel || '').toLowerCase()) ? 'tools' : 'tasks';
    }
    if (key === 'waiting') return 'hub';
    return 'hub';
  }

  openMapTasks() {
    const page = this.page || {};
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    const terminal = new Set(['completed', 'cancelled', 'timeout']);
    return tasks
      .filter(task => !task?.parent_task_id)
      .filter(task => !terminal.has(String(task?.status || '').toLowerCase()))
      .sort((left, right) => {
        const priorityDelta = this.taskPriority(left) - this.taskPriority(right);
        if (priorityDelta !== 0) return priorityDelta;
        return this.taskUpdatedTime(right) - this.taskUpdatedTime(left);
      });
  }

  mapZoneHeaderHTML(kicker, title, count = '') {
    return (
      '<header class="ws-cmd-map-zone-head"><div><span>' +
      escapeHtml(kicker) +
      '</span><strong>' +
      escapeHtml(title) +
      '</strong></div>' +
      (count !== '' ? '<span class="ws-cmd-map-zone-count">' + escapeHtml(count) + '</span>' : '') +
      '</header>'
    );
  }

  mapWindowOptions() {
    // Labels are presentation-only (FR3-5): the underlying panel keys
    // ('objective'/'objectives') are unchanged so activeMapWindow state and
    // every reference to them elsewhere keeps working. Every branch names
    // work items with WORK_LABELS (PRD one-vocabulary FR4): the item is a
    // ticket, and Backlog is where a ticket waits. The HQ map also uses the
    // plain names for its goal and rooms (PRD 767 FR18).
    if (this.isPersonalHQ()) {
      return [
        { key: 'objective', label: HQ_LABELS.workspaceGoal, icon: 'bi-bullseye' },
        { key: 'objectives', label: HQ_LABELS.tasks, icon: 'bi-list-check' },
        { key: 'backlog', label: HQ_LABELS.backlog, icon: 'bi-journal-bookmark' },
        { key: 'inventory', label: HQ_LABELS.inventory, icon: 'bi-box-seam' },
        { key: 'stations', label: HQ_LABELS.stations, icon: 'bi-cpu' }
      ];
    }
    return [
      { key: 'objective', label: 'Workspace Goal', icon: 'bi-bullseye' },
      { key: 'objectives', label: WORK_LABELS.tickets, icon: 'bi-list-check' },
      { key: 'backlog', label: WORK_LABELS.backlog, icon: 'bi-journal-bookmark' },
      { key: 'inventory', label: 'Inventory', icon: 'bi-box-seam' },
      { key: 'stations', label: 'Stations', icon: 'bi-cpu' }
    ];
  }

  renderMapToolTray() {
    return (
      '<nav class="ws-cmd-map-toolbar" aria-label="Map tools">' + addFilesButtonHTML() + '</nav>'
    );
  }

  openAddFiles(trigger) {
    if (!this.addFilesDialog) this.addFilesDialog = new AddFilesDialog(this);
    this.addFilesDialog.open(trigger);
  }

  // What the Add dialog did, said where it is heard and with the way to it.
  announceAdded(message, { viewFiles = false, path = '' } = {}) {
    const toast = typeof window === 'undefined' ? null : window.Toast;
    if (!toast?.success) return;
    toast.success(message, {
      duration: 8000,
      ...(viewFiles
        ? { action: { label: 'View in Files', onClick: () => this.openFilesAtStored(path) } }
        : {})
    });
  }

  // Files with what was just added in view: Stored in Ori and its Files open.
  openFilesAtStored(path = '') {
    this.setCommandViewMode('files');
    this.filesView?.refreshStored(path, { preview: true });
  }

  // A folder linked from the Add dialog: say so, and put focus on its
  // building (FR-16), or on "More folders" when it is one past four.
  folderLinked(directory, message) {
    this.announceAdded(message);
    const find = key =>
      Array.from(this.container?.querySelectorAll?.('[data-cmd-hq-station]') || []).find(
        node => node.getAttribute('data-cmd-hq-station') === key
      );
    const target =
      (directory?.id && find(folderStationKey(directory.id))) ||
      find(MORE_FOLDERS_KEY) ||
      this.container?.querySelector?.('[data-cmd-add-files]');
    target?.focus?.({ preventScroll: true });
  }

  renderMapMissionPanel() {
    return (
      '<div class="ws-cmd-map-window-section is-objective">' +
      '<div class="ws-cmd-map-quest-frame">' +
      '<div class="ws-cmd-map-quest-frame-head"><span>Main Quest</span><strong>Workspace Goal</strong></div>' +
      this.renderMissionPanel() +
      '</div></div>'
    );
  }

  renderMapTasksPanel() {
    const tasks = this.openMapTasks();
    const shown = tasks.slice(0, 4);
    const rows = shown.length
      ? shown
          .map((task, index) => {
            const id = String(task.id || '');
            const label = String(task.description || task.name || task.title || 'Untitled ticket');
            const status = String(task.status || 'pending')
              .trim()
              .toLowerCase();
            const questNumber = String(index + 1).padStart(2, '0');
            const startable = this.isQueuedTask(task);
            const openButton =
              '<button type="button" class="ws-cmd-map-task-row ' +
              escapeHtml(this.taskTone(status)) +
              '" data-cmd-open-task="' +
              escapeHtml(id) +
              '">' +
              '<span class="ws-cmd-map-task-marker">' +
              escapeHtml(WORK_LABELS.ticket + ' ' + questNumber) +
              '</span><span class="ws-cmd-map-task-name">' +
              escapeHtml(label) +
              '</span><span class="ws-cmd-map-task-status">' +
              escapeHtml(this.ticketStatusText(task)) +
              '</span></button>';
            const startButton = startable
              ? '<button type="button" class="ws-cmd-map-task-start" data-cmd-map-start-task="' +
                escapeHtml(id) +
                '" aria-label="Start ' +
                escapeHtml(label) +
                '"><i class="bi bi-play-fill" aria-hidden="true"></i><span>Start</span></button>'
              : '';
            return '<div class="ws-cmd-map-task-row-wrap">' + openButton + startButton + '</div>';
          })
          .join('')
      : '<div class="ws-cmd-map-empty is-quest-empty"><strong>' +
        escapeHtml(WORK_LABELS.noOpenTickets) +
        '</strong><span>' +
        escapeHtml(WORK_LABELS.nothingAssigned) +
        '</span></div>';
    return (
      '<div class="ws-cmd-map-window-section is-objectives">' +
      this.mapZoneHeaderHTML(WORK_LABELS.tickets, WORK_LABELS.activeTickets, tasks.length) +
      '<div class="ws-cmd-map-task-list">' +
      rows +
      '</div>' +
      '<button type="button" class="ws-cmd-map-zone-action" data-cmd-open-tickets>All tickets</button>' +
      '</div>'
    );
  }

  // Map Backlog window (FR50-57). Reuses the exact same backlogItems()/
  // backlogSync() state and shared drawer as the Details panel (group 4): no
  // separate list state, no duplicate records. Every branch, HQ or not, uses
  // the same words (PRD one-vocabulary FR5).
  renderMapBacklogPanel() {
    const page = this.page || {};
    const items = this.backlogItems();
    const count = items.length;
    const shown = items.slice(0, 4);
    const sync = this.backlogSync();
    let rows;
    if (page.backlogLoading && !count) {
      rows =
        '<div class="ws-cmd-map-empty is-quest-empty"><strong>Loading…</strong><span>Fetching the backlog.</span></div>';
    } else if (page.backlogLoadFailed) {
      rows =
        '<div class="ws-cmd-map-empty is-quest-empty is-error"><strong>Couldn’t load the backlog</strong><span>Try Sync Now or Open Backlog.</span></div>';
    } else if (count) {
      rows = shown
        .map((item, index) => {
          const task = (item && item.task) || item || {};
          const id = String(task.id || '');
          const label = String(task.description || 'Untitled idea');
          const questNumber = String(index + 1).padStart(2, '0');
          const busy = this.mapAcceptQuestBusyId === id;
          const openButton =
            '<button type="button" class="ws-cmd-map-task-row is-idea" data-cmd-map-open-backlog="' +
            escapeHtml(id) +
            '"><span class="ws-cmd-map-task-marker">Idea ' +
            escapeHtml(questNumber) +
            '</span><span class="ws-cmd-map-task-name">' +
            escapeHtml(label) +
            '</span></button>';
          // "Start" is the visible label; the accessible name spells out that
          // the ticket moves into work so the control never obscures the real
          // action (FR53). The data attribute keeps its historical name.
          const acceptButton =
            '<button type="button" class="ws-cmd-map-task-start" data-cmd-map-accept-quest="' +
            escapeHtml(id) +
            '" aria-label="' +
            escapeHtml(startFromBacklogLabel(label)) +
            '"' +
            (busy ? ' disabled' : '') +
            '><i class="bi bi-check2" aria-hidden="true"></i><span>' +
            escapeHtml(busy ? WORK_LABELS.starting : WORK_LABELS.start) +
            '</span></button>';
          return '<div class="ws-cmd-map-task-row-wrap">' + openButton + acceptButton + '</div>';
        })
        .join('');
    } else {
      rows =
        '<div class="ws-cmd-map-empty is-quest-empty"><strong>' +
        escapeHtml(WORK_LABELS.backlogEmpty) +
        '</strong><span>Nothing saved for later. Add an idea without committing it.</span></div>';
    }
    return (
      '<div class="ws-cmd-map-window-section is-backlog">' +
      this.mapZoneHeaderHTML(WORK_LABELS.backlog, WORK_LABELS.backlogSubtitle, count) +
      this.backlogSyncBadgeHTML(sync) +
      '<div class="ws-cmd-map-task-list">' +
      rows +
      '</div>' +
      '<div class="ws-cmd-map-zone-actions">' +
      '<button type="button" class="ws-cmd-map-zone-action" data-cmd-open-backlog-drawer>Open Backlog</button>' +
      '</div></div>'
    );
  }

  async runMapAcceptQuest(itemId) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(itemId || '').trim();
    if (!page || !id || typeof page.promoteBacklogItem !== 'function') return;
    this.mapAcceptQuestBusyId = id;
    this.render();
    const promotedTask = await page.promoteBacklogItem(id, this.backlogItemOwner(id));
    this.mapAcceptQuestBusyId = '';
    // page.promoteBacklogItem() reloads backlog+tasks and calls refresh(),
    // which repaints the Backlog window and Active tickets together (FR54).
    if (promotedTask) {
      this.activeMapWindow = '';
      this.render();
      this.openPromotedTaskModal(promotedTask);
    }
  }

  // After Promote to Ready (which never assigns or schedules on its own,
  // FR9-12), open the real Task modal on the now-Ready task so the user can
  // pick an agent/schedule right away if they want to. Cancelling the modal
  // leaves the task promoted-but-unassigned — the promotion already
  // happened and is not gated on this modal being saved. `item` is the
  // BacklogItemView shape promoteBacklogItem resolves with — {task, owning_workspace_id,
  // owning_workspace_name} — same convention as every other backlog item in this file.
  openPromotedTaskModal(item) {
    const task = (item && item.task) || item;
    if (!task) return;
    if (
      typeof window === 'undefined' ||
      !window.taskModalController ||
      typeof window.taskModalController.openForEdit !== 'function'
    ) {
      return;
    }
    const page = this.page || window.workspaceDetail || null;
    window.taskModalController.openForEdit(task, () => {
      if (page && typeof page.loadTasks === 'function') page.loadTasks();
    });
  }

  // ---------- Task drawer (group 3) ----------
  //
  // A persistent, NON-modal side panel that replaces the Objectives → Open Tasks
  // modal stack (the reported bug: the tasks modal opened underneath the Map
  // window that launched it). Opening the drawer closes the Objectives Map window
  // in the same transition so the two task surfaces never coexist (FR9-FR11). The
  // element lives inside .ws-cmd (inherits tactical tokens) and survives full
  // re-renders so selection and scroll are preserved on live refresh (FR25).

  // ---------- Backlog panel + drawer (PRD workspace-backlog) ----------
  //
  // Backlog is a dedicated, separate surface from executable Tasks (FR32-33):
  // a compact rail panel (count, top previews, Add to Backlog, Open Backlog,
  // compact sync status) plus a persistent non-modal drawer — the same
  // pattern as the Task drawer above — for the full list, editing, ordering,
  // promotion, and sync/conflict controls (FR34-37). The drawer is the single
  // shared interaction surface opened from both Details and the Map Backlog
  // window (group 5); there is exactly one drawer instance and one client
  // record cache (page.backlogItems), never a per-entry-point copy.

  backlogItems() {
    const page = this.page || {};
    return Array.isArray(page.backlogItems) ? page.backlogItems : [];
  }

  backlogSync() {
    const page = this.page || {};
    return page.backlogSync || null;
  }

  backlogIncludeDescendants() {
    const page = this.page || {};
    return Boolean(page.backlogIncludeDescendants);
  }

  // Toggling re-fetches from the server with/without the roll-up so ownership
  // badges and owning-workspace routing always reflect real data, never a
  // client-side guess (FR62-66).
  toggleBacklogDescendants() {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page) return;
    page.backlogIncludeDescendants = !page.backlogIncludeDescendants;
    if (typeof page.loadBacklog === 'function') page.loadBacklog();
  }

  renderBacklogPanel() {
    return this.railPanelHTML({
      key: 'backlog',
      title: 'Backlog',
      count: this.backlogItems().length,
      className: 'ws-cmd-panel-backlog',
      // The "+" goes straight to the Tickets create form; it does not open
      // this row (see bindRail).
      add: { label: 'Add to Backlog', attr: 'data-cmd-backlog-add' },
      // Shortcut into the canonical destination, filtered to Backlog
      // (tasks/prd-workspace-ticket-management.md FR-65, FR-80, FR-81).
      // This panel is a COUNT and a way in; the Tickets destination is where
      // backlog work is actually managed. Two editable backlog surfaces is
      // how the Backlog and Task views drifted apart in the first place.
      verb: { label: 'View in Tickets', attr: 'data-cmd-open-tickets="backlog"' },
      body: () => this.backlogPanelBodyHTML()
    });
  }

  backlogPanelBodyHTML() {
    const page = this.page || {};
    const items = this.backlogItems();
    // Distinct loading/error/empty states (FR38): none of these implies
    // Tasks is empty — they describe the Backlog panel's own fetch state.
    let rows;
    if (page.backlogLoading && !items.length) {
      rows = '<div class="ws-cmd-rail-empty">Loading backlog…</div>';
    } else if (page.backlogLoadFailed) {
      rows =
        '<div class="ws-cmd-rail-empty is-error">Couldn’t load the backlog. Try again shortly.</div>';
    } else if (items.length) {
      rows = items
        .map(item => {
          const task = (item && item.task) || item || {};
          const id = String(task.id || '');
          const title = String(task.description || 'Untitled idea');
          return (
            '<button type="button" class="ws-cmd-rail-item" data-cmd-open-backlog-drawer data-cmd-backlog-select="' +
            escapeHtml(id) +
            '"><span class="ws-cmd-rail-t">' +
            escapeHtml(title) +
            '</span></button>'
          );
        })
        .join('');
    } else {
      rows =
        '<div class="ws-cmd-rail-empty">Nothing saved for later. Add an idea without committing it to an agent.</div>';
    }
    return rows + this.backlogSyncBadgeHTML(this.backlogSync());
  }

  backlogSyncBadgeHTML(sync) {
    if (!sync) return '';
    const hasIssue = Boolean(sync.warning) || Boolean(sync.conflict);
    const label = hasIssue
      ? sync.conflict
        ? 'Sync conflict'
        : 'Sync warning'
      : sync.last_synced_at
        ? 'Synced'
        : 'Not yet synced';
    return (
      '<div class="ws-cmd-panel-sync' +
      (hasIssue ? ' is-warning' : '') +
      '" title="' +
      escapeHtml(sync.warning || '') +
      '">' +
      escapeHtml(label) +
      '</div>'
    );
  }

  // All Backlog items for this workspace (and, opt-in, its descendants),
  // ordered by persistent rank as returned by the server (FR43, 61, 76).
  backlogDrawerItems() {
    return this.backlogItems();
  }

  backlogDrawerSelectedItem() {
    const id = this.backlogDrawerSelectedId;
    return this.backlogDrawerItems().find(it => String((it.task || it).id || '') === id) || null;
  }

  /**
   * RETIRED: the Backlog drawer was the second editable Backlog surface, and
   * every way in now lands on the canonical Tickets destination instead
   * (tasks/prd-workspace-ticket-management.md FR-81, FR-82).
   *
   * The redirect lives here rather than at each call site on purpose: every
   * opener — the panel's ▸ button, a rail item, the Map's zone action, the
   * "+N more" link, quick capture — already funnels through this method, so
   * one change retires all of them and none can be missed.
   *
   * Its rendering and mutation methods below are now unreachable. They are
   * left in place rather than deleted because removing the legacy Backlog
   * surface wholesale is the separate breaking-change project the PRD
   * describes; this change removes it from the user's reach, which is what
   * FR-82 actually asks for.
   */
  openBacklogDrawer(trigger, opts) {
    const options = opts || {};
    // Selecting a specific item opens that ticket; otherwise open the Backlog
    // list. Either way the user ends up in the one place backlog work is
    // managed.
    const tickets = typeof window === 'undefined' ? null : window.WorkspaceHubTickets;
    if (tickets && typeof tickets.setFilterState === 'function') {
      this.setCommandViewMode('tickets', { focus: false });
      const selectId = options.selectId ? String(options.selectId) : '';
      void Promise.resolve(tickets.setFilterState('backlog'))
        .then(() => {
          if (selectId && typeof tickets.openDetail === 'function') {
            return tickets.openDetail(this.workspaceId(), selectId);
          }
          // An "Add to Backlog" affordance asked to CAPTURE, so open Give work
          // with nobody chosen, which is what makes a Backlog ticket.
          if (options.openCapture) this.page?.showAddTaskModal?.();
          return undefined;
        })
        .catch(() => {
          /* the tickets surface renders its own error state */
        });
      return;
    }

    // No canonical surface available (the module failed to load): fall through
    // to the legacy drawer rather than leaving the button dead.
    this.openLegacyBacklogDrawer(trigger, options);
  }

  /** The pre-Ticket Backlog drawer. Reachable only as a fallback; see above. */
  openLegacyBacklogDrawer(trigger, opts) {
    const options = opts || {};
    this.backlogDrawerTrigger = trigger || null;
    // Close the Map's Backlog window so the drawer never opens beneath it
    // (the same reason the Tickets window closes for other layers).
    if (this.activeMapWindow) this.activeMapWindow = '';
    this.backlogDrawerOpen = true;
    if (options.selectId) {
      this.backlogDrawerSelectedId = String(options.selectId);
    } else if (!this.backlogDrawerSelectedId) {
      const first = this.backlogDrawerItems()[0];
      this.backlogDrawerSelectedId = first ? String((first.task || first).id || '') : '';
    }
    if (options.openCapture) {
      this.backlogQuickCaptureOpen = true;
    }
    this.render();
    const el = this.ensureBacklogDrawer();
    if (el) {
      el.hidden = false;
      this.renderBacklogDrawerBody();
      const focusTarget = options.openCapture
        ? el.querySelector('[data-cmd-backlog-quick-input]')
        : el.querySelector('.ws-cmd-drawer-title');
      if (focusTarget && typeof focusTarget.focus === 'function') {
        try {
          focusTarget.focus({ preventScroll: true });
        } catch (_e) {
          focusTarget.focus();
        }
      }
    }
    this.syncURLState();
  }

  closeBacklogDrawer() {
    const trigger = this.backlogDrawerTrigger;
    this.backlogDrawerOpen = false;
    this.backlogDrawerTrigger = null;
    this.backlogQuickCaptureOpen = false;
    this.backlogQuickCaptureError = '';
    this.backlogPromoteConfirmId = '';
    if (this.backlogDrawerEl) this.backlogDrawerEl.hidden = true;
    let target = trigger && typeof trigger.focus === 'function' ? trigger : null;
    if (!target && this.container) {
      const fallback = this.container.querySelector('[data-cmd-open-backlog-drawer]');
      if (fallback && typeof fallback.focus === 'function') target = fallback;
    }
    if (target) target.focus();
    this.syncURLState();
  }

  selectBacklogDrawerItem(itemId) {
    const id = String(itemId || '').trim();
    if (!id) return;
    this.backlogDrawerSelectedId = id;
    this.backlogPromoteConfirmId = '';
    this.renderBacklogDrawerBody();
    this.syncURLState();
  }

  toggleBacklogQuickCapture(open) {
    this.backlogQuickCaptureOpen = open != null ? Boolean(open) : !this.backlogQuickCaptureOpen;
    if (!this.backlogQuickCaptureOpen) {
      this.backlogQuickCaptureDraft = '';
      this.backlogQuickCaptureDetailsDraft = '';
      this.backlogQuickCaptureError = '';
    }
    this.renderBacklogDrawerBody();
    if (this.backlogQuickCaptureOpen && this.backlogDrawerEl) {
      const input = this.backlogDrawerEl.querySelector('[data-cmd-backlog-quick-input]');
      if (input && typeof input.focus === 'function') input.focus();
    }
  }

  async submitBacklogQuickCapture() {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const title = String(this.backlogQuickCaptureDraft || '').trim();
    if (!title) {
      this.backlogQuickCaptureError = 'Title is required.';
      this.renderBacklogDrawerBody();
      return;
    }
    if (!page || typeof page.createBacklogItem !== 'function') return;
    this.backlogQuickCaptureSubmitting = true;
    this.backlogQuickCaptureError = '';
    this.renderBacklogDrawerBody();
    const created = await page.createBacklogItem({
      description: title,
      details: String(this.backlogQuickCaptureDetailsDraft || '').trim()
    });
    this.backlogQuickCaptureSubmitting = false;
    if (created) {
      this.backlogQuickCaptureOpen = false;
      this.backlogQuickCaptureDraft = '';
      this.backlogQuickCaptureDetailsDraft = '';
      this.backlogDrawerSelectedId = String(created.id || created.task?.id || '');
    } else {
      this.backlogQuickCaptureError = 'Failed to add to backlog.';
    }
    // page.createBacklogItem() already reloads and calls refresh(), but that
    // refresh fires while backlogQuickCaptureOpen was still true (it runs
    // inside the awaited call, before the flag flips above) — so its render
    // still shows the form open. Render again now that the flag is correct,
    // or the form visually never closes despite the item having saved.
    this.renderBacklogDrawerBody();
  }

  // Toggle the post-creation supported-field editor for a backlog item
  // (FR6, 20: title/details/tags/priority/reference URL, editable before or
  // after creation — quick capture only covers the title at creation time).
  openBacklogEdit(itemId) {
    const id = String(itemId || '').trim();
    if (!id) return;
    const item = this.backlogDrawerItems().find(it => String((it.task || it).id || '') === id);
    const task = item ? item.task || item : null;
    if (!task) return;
    this.backlogEditItemId = id;
    this.backlogEditDraft = {
      description: String(task.description || ''),
      details: String(task.details || ''),
      tags: Array.isArray(task.tags) ? task.tags.join(', ') : '',
      priority: Number.isFinite(Number(task.priority)) ? Number(task.priority) : 3,
      referenceUrl: String(task.reference_url || '')
    };
    this.backlogEditError = '';
    this.renderBacklogDrawerBody();
  }

  closeBacklogEdit() {
    this.backlogEditItemId = '';
    this.backlogEditDraft = null;
    this.backlogEditError = '';
    this.renderBacklogDrawerBody();
  }

  updateBacklogEditField(field, value) {
    if (!this.backlogEditDraft) return;
    this.backlogEditDraft[field] = value;
  }

  // The owning workspace ID for a Backlog item, from the roll-up view's own
  // record — never inferred from the current page (FR48-50, 60, 63-65). A
  // roll-up card always carries its own owning_workspace_id; mutations must
  // route there, not to whichever workspace happens to be open.
  backlogItemOwner(itemId) {
    const id = String(itemId || '').trim();
    const found = this.backlogDrawerItems().find(it => String((it.task || it).id || '') === id);
    return (found && found.owning_workspace_id) || this.workspaceId();
  }

  backlogItemIsLocal(itemId) {
    return this.backlogItemOwner(itemId) === this.workspaceId();
  }

  async submitBacklogEdit() {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = this.backlogEditItemId;
    const draft = this.backlogEditDraft;
    if (!page || !id || !draft) return;
    const description = String(draft.description || '').trim();
    if (!description) {
      this.backlogEditError = 'Title is required.';
      this.renderBacklogDrawerBody();
      return;
    }
    this.backlogEditSubmitting = true;
    this.renderBacklogDrawerBody();
    const ok = await page.updateBacklogItem(
      id,
      {
        description,
        details: String(draft.details || ''),
        tags: String(draft.tags || '')
          .split(',')
          .map(t => t.trim())
          .filter(Boolean),
        priority: Number(draft.priority) || 3,
        referenceUrl: String(draft.referenceUrl || '')
      },
      this.backlogItemOwner(id)
    );
    this.backlogEditSubmitting = false;
    if (ok) {
      this.closeBacklogEdit();
    } else {
      this.backlogEditError = 'Failed to save changes.';
      this.renderBacklogDrawerBody();
    }
  }

  confirmBacklogPromote(itemId) {
    this.backlogPromoteConfirmId = String(itemId || '');
    this.renderBacklogDrawerBody();
  }

  cancelBacklogPromote() {
    this.backlogPromoteConfirmId = '';
    this.renderBacklogDrawerBody();
  }

  async runBacklogPromote(itemId) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(itemId || '').trim();
    if (!page || !id || typeof page.promoteBacklogItem !== 'function') return;
    this.backlogPromoteBusy = true;
    this.renderBacklogDrawerBody();
    const promotedTask = await page.promoteBacklogItem(id, this.backlogItemOwner(id));
    this.backlogPromoteBusy = false;
    this.backlogPromoteConfirmId = '';
    // page.promoteBacklogItem() reloads backlog+tasks and calls refresh(),
    // which repaints the drawer body for us.
    if (promotedTask) {
      this.closeBacklogDrawer();
      this.openPromotedTaskModal(promotedTask);
    }
  }

  async runBacklogDelete(itemId) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(itemId || '').trim();
    if (!page || !id || typeof page.deleteBacklogItem !== 'function') return;
    await page.deleteBacklogItem(id, this.backlogItemOwner(id));
  }

  async runBacklogSyncNow() {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page || typeof page.syncBacklogNow !== 'function') return;
    await page.syncBacklogNow();
  }

  async runBacklogResolveConflict(itemId, useFile) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(itemId || '').trim();
    if (!page || !id || typeof page.resolveBacklogConflict !== 'function') return;
    await page.resolveBacklogConflict(id, useFile);
  }

  // Non-drag reordering (FR18, 20, 37, 57): move the selected item one slot
  // up/down within the current rank order and persist the full new order.
  // Restricted to this workspace's own items: BacklogRank is a per-workspace
  // rank space, and a descendant roll-up's combined list has no single
  // coherent order to reorder across workspaces (FR65 — roll-up must not
  // apply this workspace's structure to a child record). moveBacklogItem
  // reorders only among the local items, ignoring rolled-up rows entirely.
  async moveBacklogItem(itemId, direction) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(itemId || '').trim();
    if (!page || !id || typeof page.reorderBacklog !== 'function') return;
    if (!this.backlogItemIsLocal(id)) return;
    const ids = this.backlogDrawerItems()
      .filter(it => this.backlogItemIsLocal(String((it.task || it).id || '')))
      .map(it => String((it.task || it).id || ''));
    const idx = ids.indexOf(id);
    if (idx === -1) return;
    const swapWith = direction === 'up' ? idx - 1 : idx + 1;
    if (swapWith < 0 || swapWith >= ids.length) return;
    [ids[idx], ids[swapWith]] = [ids[swapWith], ids[idx]];
    await page.reorderBacklog(ids);
  }

  // If the selected item vanished on a live refresh (promoted/deleted), pick
  // the next item and announce it, mirroring reconcileDrawerSelection.
  reconcileBacklogDrawerSelection() {
    this._backlogDrawerAnnounce = '';
    if (!this.backlogDrawerSelectedId) return;
    const stillHere = this.backlogDrawerItems().some(
      it => String((it.task || it).id || '') === this.backlogDrawerSelectedId
    );
    if (stillHere) return;
    this._backlogDrawerAnnounce = 'The selected backlog item is no longer available.';
    const next = this.backlogDrawerItems()[0];
    this.backlogDrawerSelectedId = next ? String((next.task || next).id || '') : '';
  }

  ensureBacklogDrawer() {
    if (this.backlogDrawerEl) return this.backlogDrawerEl;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const el = document.createElement('aside');
    el.className = 'ws-cmd-drawer ws-cmd-drawer-backlog';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Backlog');
    el.hidden = true;
    el.style.zIndex = 'var(--wsx-layer-drawer)';
    el.addEventListener('click', event => {
      if (event.target.closest('[data-cmd-drawer-close]')) {
        this.closeBacklogDrawer();
        return;
      }
      if (event.target.closest('[data-cmd-backlog-quick-cancel]')) {
        this.toggleBacklogQuickCapture(false);
        return;
      }
      if (event.target.closest('[data-cmd-backlog-quick-open]')) {
        this.toggleBacklogQuickCapture(true);
        return;
      }
      if (event.target.closest('[data-cmd-backlog-descendants-toggle]')) {
        this.toggleBacklogDescendants();
        return;
      }
      if (event.target.closest('[data-cmd-backlog-sync-now]')) {
        this.runBacklogSyncNow();
        return;
      }
      const conflictBtn = event.target.closest('[data-cmd-backlog-resolve-conflict]');
      if (conflictBtn) {
        this.runBacklogResolveConflict(
          conflictBtn.getAttribute('data-cmd-backlog-item'),
          conflictBtn.getAttribute('data-cmd-backlog-resolve-conflict') === 'file'
        );
        return;
      }
      const moveBtn = event.target.closest('[data-cmd-backlog-move]');
      if (moveBtn) {
        this.moveBacklogItem(
          moveBtn.getAttribute('data-cmd-backlog-item'),
          moveBtn.getAttribute('data-cmd-backlog-move')
        );
        return;
      }
      const promoteBtn = event.target.closest('[data-cmd-backlog-promote]');
      if (promoteBtn) {
        this.confirmBacklogPromote(promoteBtn.getAttribute('data-cmd-backlog-item'));
        return;
      }
      if (event.target.closest('[data-cmd-backlog-promote-confirm]')) {
        this.runBacklogPromote(this.backlogPromoteConfirmId);
        return;
      }
      if (event.target.closest('[data-cmd-backlog-promote-cancel]')) {
        this.cancelBacklogPromote();
        return;
      }
      const deleteBtn = event.target.closest('[data-cmd-backlog-delete]');
      if (deleteBtn) {
        this.runBacklogDelete(deleteBtn.getAttribute('data-cmd-backlog-item'));
        return;
      }
      const notUsefulBtn = event.target.closest('[data-cmd-backlog-not-useful]');
      if (notUsefulBtn) {
        this.openBacklogNotUseful(notUsefulBtn.getAttribute('data-cmd-backlog-item'));
        return;
      }
      if (event.target.closest('[data-cmd-backlog-not-useful-cancel]')) {
        this.closeBacklogNotUseful();
        return;
      }
      const editBtn = event.target.closest('[data-cmd-backlog-edit]');
      if (editBtn) {
        this.openBacklogEdit(editBtn.getAttribute('data-cmd-backlog-item'));
        return;
      }
      if (event.target.closest('[data-cmd-backlog-edit-cancel]')) {
        this.closeBacklogEdit();
        return;
      }
      const row = event.target.closest('[data-cmd-backlog-select]');
      if (row) this.selectBacklogDrawerItem(row.getAttribute('data-cmd-backlog-select'));
    });
    el.addEventListener('submit', event => {
      if (event.target.closest('[data-cmd-backlog-quick-form]')) {
        event.preventDefault();
        this.submitBacklogQuickCapture();
        return;
      }
      if (event.target.closest('[data-cmd-backlog-edit-form]')) {
        event.preventDefault();
        this.submitBacklogEdit();
        return;
      }
      if (event.target.closest('[data-cmd-backlog-not-useful-form]')) {
        event.preventDefault();
        this.runBacklogNotUseful();
      }
    });
    const captureFieldInput = event => {
      const quickInput = event.target.closest('[data-cmd-backlog-quick-input]');
      if (quickInput) {
        this.backlogQuickCaptureDraft = quickInput.value;
        return;
      }
      const quickDetails = event.target.closest('[data-cmd-backlog-quick-details]');
      if (quickDetails) {
        this.backlogQuickCaptureDetailsDraft = quickDetails.value;
        return;
      }
      const notUsefulReason = event.target.closest('[data-cmd-backlog-not-useful-reason]');
      if (notUsefulReason) {
        this.backlogNotUsefulReason = notUsefulReason.value;
        return;
      }
      const editField = event.target.closest('[data-cmd-backlog-edit-field]');
      if (editField) {
        this.updateBacklogEditField(
          editField.getAttribute('data-cmd-backlog-edit-field'),
          editField.value
        );
      }
    };
    el.addEventListener('input', captureFieldInput);
    // <select> reliably fires 'change' across browsers; 'input' support for
    // select elements is inconsistent, so listen for both.
    el.addEventListener('change', captureFieldInput);
    this.backlogDrawerEl = el;
    if (this.container && this.container.appendChild) this.container.appendChild(el);
    return el;
  }

  renderBacklogDrawerBody() {
    const el = this.ensureBacklogDrawer();
    if (!el || el.hidden) return;
    this.reconcileBacklogDrawerSelection();
    const prevList = el.querySelector('.ws-cmd-drawer-list');
    const prevScroll = prevList ? prevList.scrollTop : 0;
    const activeInput = el.querySelector('[data-cmd-backlog-quick-input]');
    const hadFocus = activeInput === document.activeElement;
    el.innerHTML = this.backlogDrawerHTML();
    const nextList = el.querySelector('.ws-cmd-drawer-list');
    if (nextList) nextList.scrollTop = prevScroll;
    if (hadFocus) {
      const nextInput = el.querySelector('[data-cmd-backlog-quick-input]');
      if (nextInput && typeof nextInput.focus === 'function') nextInput.focus();
    }
  }

  backlogDrawerHTML() {
    const items = this.backlogDrawerItems();
    const includeDescendants = this.backlogIncludeDescendants();
    return (
      '<header class="ws-cmd-drawer-head">' +
      '<h2 class="ws-cmd-drawer-title" tabindex="-1">Backlog</h2>' +
      '<div class="ws-cmd-drawer-head-actions">' +
      '<button type="button" class="ws-cmd-drawer-add is-icon-only" data-cmd-backlog-quick-open aria-label="Add to backlog" title="Add to backlog">+</button>' +
      '<button type="button" class="ws-cmd-drawer-close" data-cmd-drawer-close aria-label="Close backlog">×</button>' +
      '</div>' +
      '</header>' +
      '<div class="ws-cmd-drawer-live sr-only" role="status" aria-live="polite" aria-atomic="true">' +
      escapeHtml(this._backlogDrawerAnnounce || '') +
      '</div>' +
      (this.goalRunInFlight()
        ? '<div class="ws-cmd-drawer-goal-run" role="status">Looking for things to work on…</div>'
        : '') +
      (this.backlogQuickCaptureOpen ? this.backlogQuickCaptureHTML() : '') +
      '<label class="ws-cmd-backlog-descendants">' +
      '<input type="checkbox" data-cmd-backlog-descendants-toggle' +
      (includeDescendants ? ' checked' : '') +
      ' /> Include descendant workspaces</label>' +
      '<div class="ws-cmd-drawer-list" role="list">' +
      this.backlogDrawerListHTML(items) +
      '</div>' +
      '<div class="ws-cmd-drawer-preview">' +
      this.backlogDrawerPreviewHTML() +
      '</div>' +
      this.backlogSyncPanelHTML()
    );
  }

  // A goal run is looking for work; its suggestions land in this drawer when
  // it ends (workspace-goal-suggestions FR27).
  goalRunInFlight() {
    const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
    return !!(mission && typeof mission.isRunning === 'function' && mission.isRunning());
  }

  backlogQuickCaptureHTML() {
    return (
      '<form class="ws-cmd-backlog-quick" data-cmd-backlog-quick-form>' +
      '<label class="sr-only" for="ws-cmd-backlog-quick-input">Backlog item title</label>' +
      '<input id="ws-cmd-backlog-quick-input" type="text" class="ws-cmd-backlog-quick-input" placeholder="Add an idea…" value="' +
      escapeHtml(this.backlogQuickCaptureDraft) +
      '" data-cmd-backlog-quick-input />' +
      '<label class="sr-only" for="ws-cmd-backlog-quick-details">Details (optional)</label>' +
      '<textarea id="ws-cmd-backlog-quick-details" class="ws-cmd-backlog-quick-details" placeholder="Details (optional)" rows="2" data-cmd-backlog-quick-details>' +
      escapeHtml(this.backlogQuickCaptureDetailsDraft) +
      '</textarea>' +
      '<button type="submit" class="ws-cmd-backlog-quick-submit"' +
      (this.backlogQuickCaptureSubmitting ? ' disabled' : '') +
      '>Add</button>' +
      '<button type="button" class="ws-cmd-backlog-quick-cancel" data-cmd-backlog-quick-cancel aria-label="Cancel">×</button>' +
      (this.backlogQuickCaptureError
        ? '<div class="ws-cmd-backlog-quick-error" role="alert">' +
          escapeHtml(this.backlogQuickCaptureError) +
          '</div>'
        : '') +
      '<p class="ws-cmd-backlog-quick-hint">Saved without an agent or schedule — promote it to Ready when you decide to do it.</p>' +
      '</form>'
    );
  }

  backlogDrawerListHTML(items) {
    if (!items.length) {
      return (
        '<div class="ws-cmd-drawer-empty"><strong>Nothing saved for later</strong>' +
        '<span>Add an idea without committing it to an agent.</span></div>'
      );
    }
    return items
      .map(item => {
        const task = (item && item.task) || item || {};
        const id = String(task.id || '');
        const title = String(task.description || 'Untitled idea');
        const selected = id === this.backlogDrawerSelectedId;
        const owner = item && item.owning_workspace_name;
        const ownerBadge =
          owner && this.backlogIncludeDescendants()
            ? '<span class="ws-cmd-drawer-row-owner">' + escapeHtml(owner) + '</span>'
            : '';
        // A goal-run suggestion says so, with its why as the second line (FR20).
        const suggestion = goalSuggestionOf(task);
        const suggestedBadge = suggestion
          ? '<span class="ws-cmd-drawer-row-suggested">Suggested</span>'
          : '';
        const whyLine =
          suggestion && suggestion.why
            ? '<span class="ws-cmd-drawer-row-why">' + escapeHtml(suggestion.why) + '</span>'
            : '';
        return (
          '<button type="button" role="listitem" class="ws-cmd-drawer-row' +
          (selected ? ' is-selected' : '') +
          (suggestion ? ' is-suggested' : '') +
          '" data-cmd-backlog-select="' +
          escapeHtml(id) +
          '" aria-current="' +
          (selected ? 'true' : 'false') +
          '">' +
          ownerBadge +
          '<span class="ws-cmd-drawer-row-main">' +
          '<span class="ws-cmd-drawer-row-title">' +
          escapeHtml(title) +
          '</span>' +
          suggestedBadge +
          whyLine +
          '</span></button>'
        );
      })
      .join('');
  }

  backlogDrawerPreviewHTML() {
    const item = this.backlogDrawerSelectedItem();
    if (!item) {
      return '<div class="ws-cmd-drawer-preview-empty">Select a backlog item to see details.</div>';
    }
    const task = item.task || item;
    const id = String(task.id || '');
    const title = String(task.description || 'Untitled idea');
    const details = String(task.details || '').trim();
    const isOwnedElsewhere =
      item.owning_workspace_id && item.owning_workspace_id !== this.workspaceId();
    const ownerSlug = String(item.owning_workspace_slug || '').trim();
    const ownerLink =
      isOwnedElsewhere && ownerSlug
        ? '<a class="ws-cmd-drawer-row-owner-link" href="/workspaces/' +
          encodeURIComponent(ownerSlug) +
          '">' +
          escapeHtml(item.owning_workspace_name || 'Owning workspace') +
          '</a>'
        : '';
    if (this.backlogEditItemId === id && this.backlogEditDraft) {
      return this.backlogEditFormHTML(id);
    }
    const confirming = this.backlogPromoteConfirmId === id;
    const promoteControl = confirming
      ? '<div class="ws-cmd-backlog-promote-confirm">' +
        '<p>Turn into a ticket? It becomes eligible for assignment and execution (promoted to Ready), but nothing runs automatically — you’ll get a chance to assign it next.</p>' +
        '<button type="button" class="ws-cmd-drawer-action" data-cmd-backlog-promote-confirm' +
        (this.backlogPromoteBusy ? ' disabled' : '') +
        '>Confirm — Turn into Ticket</button>' +
        '<button type="button" class="ws-cmd-backlog-quick-cancel" data-cmd-backlog-promote-cancel>Cancel</button>' +
        '</div>'
      : '<button type="button" class="ws-cmd-drawer-action" data-cmd-backlog-promote data-cmd-backlog-item="' +
        escapeHtml(id) +
        '">Turn into Ticket</button>';
    // Reordering only has a coherent meaning within this workspace's own
    // rank space (FR65) — a rolled-up descendant item hides the move
    // controls rather than reordering across unrelated workspaces.
    const moveControls = this.backlogItemIsLocal(id)
      ? '<button type="button" class="ws-cmd-backlog-move" data-cmd-backlog-move="up" data-cmd-backlog-item="' +
        escapeHtml(id) +
        '" aria-label="Move up">▲</button>' +
        '<button type="button" class="ws-cmd-backlog-move" data-cmd-backlog-move="down" data-cmd-backlog-item="' +
        escapeHtml(id) +
        '" aria-label="Move down">▼</button>'
      : '';
    const suggestion = goalSuggestionOf(task);
    // A suggestion shows its why and, behind one expander, its evidence and
    // first step; any other ticket keeps its details preview (FR20).
    const body = suggestion
      ? this.backlogSuggestionPreviewHTML(suggestion)
      : details
        ? '<p class="ws-cmd-drawer-preview-brief">' + escapeHtml(details.slice(0, 400)) + '</p>'
        : '';
    const notUsefulControl = suggestion
      ? this.backlogNotUsefulId === id
        ? this.backlogNotUsefulFormHTML(id)
        : '<button type="button" class="ws-cmd-drawer-action" data-cmd-backlog-not-useful data-cmd-backlog-item="' +
          escapeHtml(id) +
          '">Not useful</button>'
      : '';
    return (
      '<div class="ws-cmd-drawer-preview-head">' +
      '<span class="ws-cmd-drawer-preview-state tone-neutral">' +
      (suggestion ? 'Backlog · Suggested' : 'Backlog') +
      '</span>' +
      '<h3 class="ws-cmd-drawer-preview-title">' +
      escapeHtml(title) +
      '</h3>' +
      ownerLink +
      '</div>' +
      body +
      '<div class="ws-cmd-drawer-preview-actions">' +
      promoteControl +
      notUsefulControl +
      moveControls +
      '<button type="button" class="ws-cmd-backlog-move" data-cmd-backlog-edit data-cmd-backlog-item="' +
      escapeHtml(id) +
      '">Edit</button>' +
      '<button type="button" class="ws-cmd-drawer-action is-danger" data-cmd-backlog-delete data-cmd-backlog-item="' +
      escapeHtml(id) +
      '">Delete</button>' +
      '</div>'
    );
  }

  backlogSuggestionPreviewHTML(suggestion) {
    const facts = [];
    if (suggestion.suggestedAgent) facts.push('Suggested agent: ' + suggestion.suggestedAgent);
    if (suggestion.effort) facts.push('Effort: ' + suggestion.effort);
    if (suggestion.confidence) facts.push('Confidence: ' + suggestion.confidence);
    const evidenceParts = [];
    if (suggestion.evidence)
      evidenceParts.push(
        '<p class="ws-cmd-suggestion-evidence">' + escapeHtml(suggestion.evidence) + '</p>'
      );
    if (suggestion.firstStep)
      evidenceParts.push(
        '<p class="ws-cmd-suggestion-step"><strong>First step:</strong> ' +
          escapeHtml(suggestion.firstStep) +
          '</p>'
      );
    if (facts.length)
      evidenceParts.push(
        '<p class="ws-cmd-suggestion-facts">' + escapeHtml(facts.join(' · ')) + '</p>'
      );
    return (
      (suggestion.why
        ? '<p class="ws-cmd-drawer-preview-brief ws-cmd-suggestion-why">' +
          escapeHtml(suggestion.why) +
          '</p>'
        : '') +
      (evidenceParts.length
        ? '<details class="ws-cmd-suggestion-details"><summary>Evidence</summary>' +
          evidenceParts.join('') +
          '</details>'
        : '')
    );
  }

  // Not useful asks for an optional one-line reason, then removes the
  // suggestion and remembers it so goal runs never suggest it again (FR20).
  backlogNotUsefulFormHTML(id) {
    return (
      '<form class="ws-cmd-backlog-not-useful" data-cmd-backlog-not-useful-form data-cmd-backlog-item="' +
      escapeHtml(id) +
      '">' +
      '<label class="ws-cmd-backlog-not-useful-label" for="ws-cmd-backlog-not-useful-reason">Why isn’t it useful? (optional)</label>' +
      '<input id="ws-cmd-backlog-not-useful-reason" type="text" maxlength="200" class="ws-cmd-backlog-quick-input" data-cmd-backlog-not-useful-reason value="' +
      escapeHtml(this.backlogNotUsefulReason || '') +
      '" />' +
      '<button type="submit" class="ws-cmd-drawer-action"' +
      (this.backlogNotUsefulBusy ? ' disabled' : '') +
      '>Remove suggestion</button>' +
      '<button type="button" class="ws-cmd-backlog-quick-cancel" data-cmd-backlog-not-useful-cancel>Cancel</button>' +
      '</form>'
    );
  }

  openBacklogNotUseful(itemId) {
    this.backlogNotUsefulId = String(itemId || '');
    this.backlogNotUsefulReason = '';
    this.backlogNotUsefulBusy = false;
    this.renderBacklogDrawerBody();
  }

  closeBacklogNotUseful() {
    this.backlogNotUsefulId = '';
    this.backlogNotUsefulReason = '';
    this.backlogNotUsefulBusy = false;
    this.renderBacklogDrawerBody();
  }

  async runBacklogNotUseful() {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(this.backlogNotUsefulId || '').trim();
    if (!page || !id || typeof page.dismissBacklogSuggestion !== 'function') return;
    if (this.backlogNotUsefulBusy) return;
    this.backlogNotUsefulBusy = true;
    const removed = await page.dismissBacklogSuggestion(
      id,
      this.backlogItemOwner(id),
      String(this.backlogNotUsefulReason || '').trim()
    );
    this.backlogNotUsefulBusy = false;
    if (removed) {
      this.backlogNotUsefulId = '';
      this.backlogNotUsefulReason = '';
    }
    this.renderBacklogDrawerBody();
  }

  // Post-creation supported-field editor (FR6, 20): title, details, tags,
  // priority, reference URL — the same fields quick capture accepts, editable
  // any time afterward. No lifecycle/ownership/provenance/id field appears
  // here, matching the service's BacklogUpdateInput contract (FR6).
  backlogEditFormHTML(id) {
    const draft = this.backlogEditDraft || {};
    const priorityOptions = [
      { value: 1, label: 'High' },
      { value: 3, label: 'Medium' },
      { value: 5, label: 'Low' }
    ]
      .map(
        opt =>
          '<option value="' +
          opt.value +
          '"' +
          (Number(draft.priority) === opt.value ? ' selected' : '') +
          '>' +
          opt.label +
          '</option>'
      )
      .join('');
    return (
      '<form class="ws-cmd-backlog-edit" data-cmd-backlog-edit-form data-cmd-backlog-item="' +
      escapeHtml(id) +
      '">' +
      '<label class="ws-cmd-backlog-edit-label" for="ws-cmd-backlog-edit-title">Title</label>' +
      '<input id="ws-cmd-backlog-edit-title" type="text" class="ws-cmd-backlog-edit-input" data-cmd-backlog-edit-field="description" value="' +
      escapeHtml(draft.description || '') +
      '" />' +
      '<label class="ws-cmd-backlog-edit-label" for="ws-cmd-backlog-edit-details">Details</label>' +
      '<textarea id="ws-cmd-backlog-edit-details" class="ws-cmd-backlog-edit-textarea" data-cmd-backlog-edit-field="details">' +
      escapeHtml(draft.details || '') +
      '</textarea>' +
      '<label class="ws-cmd-backlog-edit-label" for="ws-cmd-backlog-edit-tags">Tags (comma-separated)</label>' +
      '<input id="ws-cmd-backlog-edit-tags" type="text" class="ws-cmd-backlog-edit-input" data-cmd-backlog-edit-field="tags" value="' +
      escapeHtml(draft.tags || '') +
      '" />' +
      '<label class="ws-cmd-backlog-edit-label" for="ws-cmd-backlog-edit-priority">Priority</label>' +
      '<select id="ws-cmd-backlog-edit-priority" class="ws-cmd-backlog-edit-input" data-cmd-backlog-edit-field="priority">' +
      priorityOptions +
      '</select>' +
      '<label class="ws-cmd-backlog-edit-label" for="ws-cmd-backlog-edit-url">Reference URL</label>' +
      '<input id="ws-cmd-backlog-edit-url" type="url" class="ws-cmd-backlog-edit-input" data-cmd-backlog-edit-field="referenceUrl" value="' +
      escapeHtml(draft.referenceUrl || '') +
      '" />' +
      (this.backlogEditError
        ? '<div class="ws-cmd-backlog-quick-error" role="alert">' +
          escapeHtml(this.backlogEditError) +
          '</div>'
        : '') +
      '<div class="ws-cmd-backlog-edit-actions">' +
      '<button type="submit" class="ws-cmd-drawer-action"' +
      (this.backlogEditSubmitting ? ' disabled' : '') +
      '>Save</button>' +
      '<button type="button" class="ws-cmd-backlog-quick-cancel" data-cmd-backlog-edit-cancel aria-label="Cancel edit">×</button>' +
      '</div>' +
      '</form>'
    );
  }

  // Conflict resolution (Use Ori / Use File) is deferred to a follow-up: the
  // backend (BacklogService.Conflicts/ResolveConflict, runBacklogResolveConflict
  // above) is already wired, but no UI yet lists individual conflicts here —
  // sync.conflict/sync.warning below still surface that one exists.
  backlogSyncPanelHTML() {
    const sync = this.backlogSync();
    const lastSynced =
      sync && sync.last_synced_at ? new Date(sync.last_synced_at).toLocaleString() : 'Never';
    const warning =
      sync && sync.warning
        ? '<div class="ws-cmd-backlog-sync-warning" role="alert">' +
          escapeHtml(sync.warning) +
          '</div>'
        : '';
    return (
      '<div class="ws-cmd-backlog-sync">' +
      '<span>Last synced: ' +
      escapeHtml(lastSynced) +
      '</span>' +
      '<button type="button" class="ws-cmd-backlog-sync-now" data-cmd-backlog-sync-now>Sync Now</button>' +
      warning +
      '</div>'
    );
  }

  // ---------- Sticky execution tray (group 4) ----------
  //
  // A collapsible mini-player rendered from the workspace-scoped execution
  // controller. Starting/retrying a task tracks it in the controller and opens
  // the tray; collapsing or navigating never stops monitoring, because the
  // monitor lives in the controller, not in any modal (FR46-FR52).

  ensureExecController() {
    if (this.execController) return this.execController;
    const wsId = typeof this.workspaceId === 'function' ? this.workspaceId() : '';
    const realtime =
      typeof window !== 'undefined' &&
      window.workspaceRealtime &&
      typeof window.workspaceRealtime.subscribeToWorkspace === 'function'
        ? (workspaceId, handler) =>
            window.workspaceRealtime.subscribeToWorkspace(workspaceId, handler)
        : null;
    this.execController = new WorkspaceExecutionController({
      workspaceId: wsId,
      fetchTask: async id => {
        const r = await fetch('/api/orchestration/tasks?id=' + encodeURIComponent(id));
        return r.ok ? await r.json() : null;
      },
      subscribeRealtime: realtime
    });
    // Repaint the tray on any controller state change (poll/realtime/terminal).
    this.execController.subscribe(() => this.renderTrayBody());
    return this.execController;
  }

  // Begin monitoring a task and surface it in the tray (FR46). Requires a real
  // DOM: without one (headless tests) there is nothing to render and no reason
  // to spin a polling monitor, so this is inert.
  trackAndShowTray(taskId) {
    const id = String(taskId || '').trim();
    if (!id) return;
    const el = this.ensureTray();
    if (!el) return;
    this.ensureExecController().track(id);
    this.trayOpen = true;
    this.trayCollapsed = false;
    this._trayCancelArmed = '';
    el.hidden = false;
    this.renderTrayBody();
    this.syncURLState();
  }

  closeTray() {
    // Closing the tray only hides the launcher — it never stops monitoring
    // (FR52). Runs keep running in the controller; reopening restores them.
    this.trayOpen = false;
    if (this.trayEl) this.trayEl.hidden = true;
    this.syncURLState();
  }

  // Collapsing/expanding is presentational (FR87): it never touches the URL,
  // but is still captured into the current history entry so Back/Forward can
  // restore it (FR88).
  toggleTrayCollapsed() {
    this.trayCollapsed = !this.trayCollapsed;
    this.renderTrayBody();
    this.captureHistoryPresentationState();
  }

  selectTrayRun(taskId) {
    if (this.execController) this.execController.select(taskId);
    this._trayCancelArmed = '';
    this.renderTrayBody();
    this.syncURLState();
  }

  ensureTray() {
    if (this.trayEl) return this.trayEl;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const el = document.createElement('section');
    el.className = 'ws-cmd-tray';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Active execution');
    el.hidden = true;
    el.style.zIndex = 'var(--wsx-layer-tray)';
    el.addEventListener('click', event => {
      if (event.target.closest('[data-cmd-tray-collapse]')) {
        this.toggleTrayCollapsed();
        return;
      }
      if (event.target.closest('[data-cmd-tray-close]')) {
        this.closeTray();
        return;
      }
      const runChip = event.target.closest('[data-cmd-tray-run]');
      if (runChip) {
        this.selectTrayRun(runChip.getAttribute('data-cmd-tray-run'));
        return;
      }
      const cancelBtn = event.target.closest('[data-cmd-tray-cancel]');
      if (cancelBtn) {
        this.trayCancel(cancelBtn.getAttribute('data-cmd-tray-cancel'));
        return;
      }
      const actionBtn = event.target.closest('[data-cmd-tray-action]');
      if (actionBtn) {
        this.runTrayAction(
          actionBtn.getAttribute('data-cmd-tray-action'),
          actionBtn.getAttribute('data-cmd-tray-task')
        );
        return;
      }
    });
    this.trayEl = el;
    if (this.container && this.container.appendChild) this.container.appendChild(el);
    return el;
  }

  runTrayAction(actionId, taskId) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const id = String(taskId || '').trim();
    if (!page || !id) return;
    switch (actionId) {
      case 'start':
      case 'assign_start':
      case 'retry':
        // skipModal: the sticky tray owns monitoring, so suppress the legacy
        // execution modal (FR46).
        if (typeof page.executeTask === 'function')
          page.executeTask(id, { skipConfirm: true, skipModal: true });
        this.trackAndShowTray(id);
        break;
      case 'view_result':
        if (typeof page.showTaskResult === 'function') page.showTaskResult(id);
        else if (typeof page.openTask === 'function') page.openTask(id, { fromCommand: true });
        break;
      default:
        if (typeof page.openTask === 'function') page.openTask(id, { fromCommand: true });
        break;
    }
  }

  renderTrayBody() {
    const el = this.trayEl;
    if (!el || !this.trayOpen) return;
    el.hidden = false;
    el.classList.toggle('is-collapsed', this.trayCollapsed);
    el.innerHTML = this.trayHTML();
  }

  trayElapsedLabel(run) {
    if (!run || !run.startedAt) return '';
    const end =
      run.phase === RUN_PHASE.SETTLED && run.lastActivityAt ? run.lastActivityAt : Date.now();
    const secs = Math.max(0, Math.round((end - run.startedAt) / 1000));
    if (secs < 60) return secs + 's';
    const mins = Math.floor(secs / 60);
    return mins + 'm ' + (secs % 60) + 's';
  }

  // Cancel from the tray requires an explicit, task-named confirmation and is
  // never triggered by dismissing the tray (FR63).
  trayCancel(taskId) {
    const id = String(taskId || '').trim();
    if (this._trayCancelArmed !== id) {
      this._trayCancelArmed = id;
      this.renderTrayBody();
      return;
    }
    this._trayCancelArmed = '';
    this.cancelRun(id);
    this.renderTrayBody();
  }

  // Cancel a running task: prefer a page-provided handler, else POST the
  // authoritative orchestration cancel endpoint. The controller's next poll
  // reconciles the resulting state.
  cancelRun(taskId) {
    const id = String(taskId || '').trim();
    if (!id) return;
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (page && typeof page.cancelTask === 'function') {
      page.cancelTask(id);
      return;
    }
    if (typeof fetch === 'function') {
      fetch('/api/orchestration/tasks/' + encodeURIComponent(id) + '/cancel', {
        method: 'POST'
      }).catch(() => {});
    }
  }

  // Announce only when the selected run's state actually changes (not on
  // every poll tick / activity-log line) — a concise polite live region,
  // distinct from the raw (non-live) activity log below (FR127).
  trayAnnounceText(run) {
    if (!run || !run.presentation) return this._trayAnnounceText || '';
    if (!this._trayAnnouncedStateByTask) this._trayAnnouncedStateByTask = {};
    const state = run.presentation.state;
    if (this._trayAnnouncedStateByTask[run.taskId] === state) return this._trayAnnounceText || '';
    this._trayAnnouncedStateByTask[run.taskId] = state;
    const title = String((run.task && (run.task.description || run.task.name)) || run.taskId);
    this._trayAnnounceText = title + ': ' + (run.presentation.label || state);
    return this._trayAnnounceText;
  }

  trayHTML() {
    const c = this.execController;
    const run = c ? c.getSelected() : null;
    if (!run) {
      return '<div class="ws-cmd-tray-empty">No active run.</div>';
    }
    const pres = run.presentation || {};
    const task = run.task || {};
    const title = String(task.description || task.name || task.title || run.taskId);
    const assignee = pres.assignee || 'Unassigned';
    const elapsed = this.trayElapsedLabel(run);
    const lastActivity =
      run.activity && run.activity.length ? run.activity[run.activity.length - 1] : null;
    const activityText = lastActivity ? String(lastActivity.label || lastActivity.state || '') : '';
    const others = c.getRuns().filter(r => r.taskId !== run.taskId);
    const attention = c.getAttentionRuns().length;

    const header =
      '<div class="ws-cmd-tray-head tone-' +
      escapeHtml(pres.tone || 'neutral') +
      '">' +
      '<span class="ws-cmd-tray-state">' +
      escapeHtml(pres.label || 'Starting') +
      '</span>' +
      '<span class="ws-cmd-tray-title">' +
      escapeHtml(title) +
      '</span>' +
      '<span class="ws-cmd-tray-meta">' +
      escapeHtml(assignee) +
      (elapsed ? ' · ' + escapeHtml(elapsed) : '') +
      '</span>' +
      '<div class="ws-cmd-tray-controls">' +
      '<button type="button" class="ws-cmd-tray-btn" data-cmd-tray-collapse aria-expanded="' +
      (this.trayCollapsed ? 'false' : 'true') +
      '" aria-label="' +
      (this.trayCollapsed ? 'Expand execution tray' : 'Collapse execution tray') +
      '">' +
      (this.trayCollapsed ? '▴' : '▾') +
      '</button>' +
      '<button type="button" class="ws-cmd-tray-btn" data-cmd-tray-close aria-label="Hide execution tray">×</button>' +
      '</div></div>' +
      '<div class="ws-cmd-tray-live sr-only" role="status" aria-live="polite" aria-atomic="true">' +
      escapeHtml(this.trayAnnounceText(run)) +
      '</div>';

    if (this.trayCollapsed) {
      return (
        header +
        (activityText
          ? '<div class="ws-cmd-tray-collapsed-activity">' + escapeHtml(activityText) + '</div>'
          : '') +
        (attention
          ? '<div class="ws-cmd-tray-attention">' +
            escapeHtml(String(attention)) +
            ' need attention</div>'
          : '')
      );
    }

    // Run switcher across concurrent runs (FR53).
    const switcher = others.length
      ? '<div class="ws-cmd-tray-switcher" role="group" aria-label="Active runs">' +
        c
          .getRuns()
          .map(r => {
            const rp = r.presentation || {};
            const rt = String((r.task && (r.task.description || r.task.name)) || r.taskId);
            const selected = r.taskId === run.taskId;
            return (
              '<button type="button" class="ws-cmd-tray-run tone-' +
              escapeHtml(rp.tone || 'neutral') +
              (selected ? ' is-selected' : '') +
              '" data-cmd-tray-run="' +
              escapeHtml(r.taskId) +
              '" aria-current="' +
              (selected ? 'true' : 'false') +
              '">' +
              escapeHtml(rt.slice(0, 24)) +
              '</button>'
            );
          })
          .join('') +
        '</div>'
      : '';

    // Not a live region (FR127): raw streaming activity must not be announced
    // line by line. State-transition announcements are handled separately by
    // the small polite region below, which updates only on a state change.
    const activityLog =
      '<div class="ws-cmd-tray-log" role="log">' +
      (run.activity && run.activity.length
        ? run.activity
            .slice(-8)
            .map(
              a =>
                '<div class="ws-cmd-tray-log-line">' +
                escapeHtml(String(a.label || a.state || '')) +
                '</div>'
            )
            .join('')
        : '<div class="ws-cmd-tray-log-line is-muted">Starting…</div>') +
      '</div>';

    // Actions: terminal/needs-input reuse the shared primary action; a running
    // task additionally offers a confirmed Cancel.
    const isRunning = pres.state === 'running';
    const primary = pres.primaryAction
      ? '<button type="button" class="ws-cmd-tray-action" data-cmd-tray-action="' +
        escapeHtml(pres.primaryAction.id) +
        '" data-cmd-tray-task="' +
        escapeHtml(run.taskId) +
        '">' +
        escapeHtml(pres.primaryAction.label) +
        '</button>'
      : '';
    const cancel = isRunning
      ? '<button type="button" class="ws-cmd-tray-cancel' +
        (this._trayCancelArmed === run.taskId ? ' is-armed' : '') +
        '" data-cmd-tray-cancel="' +
        escapeHtml(run.taskId) +
        '">' +
        (this._trayCancelArmed === run.taskId
          ? 'Confirm cancel “' + escapeHtml(title.slice(0, 20)) + '”'
          : 'Cancel') +
        '</button>'
      : '';

    return (
      header +
      switcher +
      activityLog +
      '<div class="ws-cmd-tray-actions">' +
      primary +
      cancel +
      '</div>'
    );
  }

  renderMapStationsPanel() {
    const stats = this.computeStats();
    const systemsCount = this.systemTabs().length;
    // HQ stations no longer live here: they render as structures on the map
    // world surface (renderMapHQStations). The panel is back to exactly its
    // base MCP + Skills / Systems entries — one home per surface (FR6).
    return (
      '<div class="ws-cmd-map-window-section is-stations">' +
      this.mapZoneHeaderHTML('Stations', 'Tools & Systems', stats.tools + systemsCount) +
      '<div class="ws-cmd-map-station-grid">' +
      '<button type="button" class="ws-cmd-map-station" data-cmd-map-open-modal="tools"><span>MCP + Skills</span><strong>' +
      escapeHtml(stats.tools) +
      '</strong></button>' +
      '<button type="button" class="ws-cmd-map-station" data-cmd-map-inventory-action="systems"><span>Systems</span><strong>' +
      escapeHtml(systemsCount) +
      '</strong></button>' +
      '</div>' +
      '</div>'
    );
  }

  // Data-driven HQ station registry (FR9): an ordered list of descriptors.
  // Adding a future station (Follow-ups, Journal) means adding one entry
  // here — no new rendering plumbing. Watchtower comes first so the HQ's
  // cross-workspace attention signal is the most visible station. Add new
  // stations at the END: default map slots follow this order, so inserting
  // one earlier would move every station the user never dragged.
  hqStationRegistry() {
    return [
      {
        key: 'watchtower',
        label: 'Watchtower',
        icon: 'bi-binoculars',
        visualVariant: 'tower',
        state: () => this.hqWatchtowerStationState(),
        action: trigger => this.openWatchtowerPanel(trigger)
      },
      {
        key: 'email',
        label: 'Email',
        icon: 'bi-envelope',
        visualVariant: 'mail',
        state: () => this.hqEmailStationState(),
        action: () => this.openHQEmailSetup()
      },
      {
        key: 'calendar-ops',
        // "Calendar" on the Mac path: a Mac connection is never called
        // Calendar Ops (FR29). Elsewhere the name it always had.
        label: calendarStationTitle(this.calendarOpsPortalState()),
        icon: 'bi-calendar-check',
        visualVariant: 'calendar',
        state: () => this.hqCalendarOpsStationState(),
        action: trigger => this.openCalendarOpsPanel(trigger),
        onPanelClosed: () => this.calendarPanelClosed()
      },
      {
        key: DAILY_BRIEF_STATION,
        label: 'Daily Brief',
        icon: 'bi-newspaper',
        visualVariant: 'briefing',
        state: () => this.hqDailyBriefStationState(),
        action: trigger => this.openDailyBriefPanel(trigger),
        onPanelClosed: () => {
          if (this._dailyBriefPanel) this._dailyBriefPanel.brief.setOnScreen(false);
          void this.firstVisit?.briefClosed();
        }
      }
    ];
  }

  // The Contacts station (contacts-station.js): one per page, for the HQ the
  // page shows.
  contacts() {
    const hq = this.workspaceId();
    if (!this._contacts || this._contacts.hq !== hq) {
      const station = new ContactsStation({
        isShown: () => this.isPersonalHQ() && this.workspaceId() === hq,
        redraw: () => {
          if (this.active) this.render();
          else if (this.statModalSection === CONTACTS_STATION) this.renderStatModalBody();
        },
        panel: () => this.statModalEl,
        leave: () => {
          if (this.statModalSection === CONTACTS_STATION) this.closeStatModal();
        }
      });
      this._contacts = { hq, station };
    }
    return this._contacts.station;
  }

  contactsStationEntry() {
    return {
      key: CONTACTS_STATION,
      label: 'Contacts',
      icon: 'bi-people',
      visualVariant: 'contacts',
      state: () => this.contacts().tile(),
      action: trigger => {
        this.openStatModal(CONTACTS_STATION, trigger);
        this.contacts().opened();
      },
      onPanelClosed: () => this.contacts().closed()
    };
  }

  contactsPanelHTML() {
    return (
      '<header class="ws-cmd-modal-head"><div><h3 class="ws-cmd-modal-title">Contacts</h3></div><div class="ws-cmd-modal-head-actions"><button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close Contacts">×</button></div></header><div class="ws-cmd-modal-body">' +
      this.contacts().panelHTML() +
      '</div>'
    );
  }

  // Email station is a portal (Mail spin-off FR15) with three states, decided at
  // render time (FR17):
  //   (c) legacy — this HQ has its own in-place email binding: keep the existing
  //       in-HQ setup behavior (existing HQs are never disturbed).
  //   (b) an Email Ops workspace exists: show its open follow-up count and
  //       navigate there on activation.
  //   (a) none: a "Set up Email Ops" CTA that deep-links the Construct wizard.
  hqEmailStationState() {
    if (this.hqHasInPlaceEmail()) {
      const hqEmail = window.OriHQEmailSetup;
      return {
        value: hqEmail.address || 'Connected',
        description: hqEmail.address || 'connected',
        tone: 'clear'
      };
    }
    const state = this.emailOpsState();
    if (state.status === 'idle' && this.active) this.requestEmailOpsData();
    switch (state.status) {
      case 'loading':
        return { value: '—', description: 'checking Email Ops', tone: 'loading' };
      case 'error':
        return { value: 'Email Ops', description: 'status unavailable', tone: 'degraded' };
      case 'ready':
        if (state.exists) {
          const count = state.openFollowupCount;
          return count
            ? {
                value: count + (count === 1 ? ' follow-up' : ' follow-ups'),
                description: state.workspaceName || 'open Email Ops',
                tone: 'attention'
              }
            : {
                value: state.workspaceName || 'Email Ops',
                description: 'open Email Ops',
                tone: 'clear'
              };
        }
        return { value: 'Set up Email Ops', description: 'no Email Ops workspace yet' };
      default:
        return { value: '—', description: 'checking Email Ops', tone: 'loading' };
    }
  }

  // hqHasInPlaceEmail reports whether this HQ itself has a connected email
  // binding (the pre-spin-off legacy setup). Only such an HQ keeps the in-HQ
  // email behavior; new HQs never do.
  hqHasInPlaceEmail() {
    const hqEmail = typeof window !== 'undefined' ? window.OriHQEmailSetup : null;
    return !!(hqEmail && hqEmail.connected);
  }

  // emailOpsState is the lazy per-HQ cache for the portal's Email Ops status.
  emailOpsState() {
    const hqWorkspaceID = this.watchtowerWorkspaceID();
    if (!this._emailOps || this._emailOps.hqWorkspaceID !== hqWorkspaceID) {
      this._emailOps = {
        hqWorkspaceID,
        status: 'idle',
        exists: false,
        workspaceID: '',
        workspaceSlug: '',
        workspaceName: '',
        openFollowupCount: 0,
        error: ''
      };
    }
    return this._emailOps;
  }

  // Fetch the user's Email Ops status once for the active HQ. A request token
  // ignores slow stale responses after a workspace switch. A failed fetch
  // degrades the badge but never breaks map rendering.
  requestEmailOpsData(force = false) {
    if (!this.isPersonalHQ()) return;
    const state = this.emailOpsState();
    if (state.status === 'loading') return;
    if (!force && state.status === 'ready') return;
    if (typeof fetch !== 'function') {
      state.status = 'error';
      state.error = 'Email Ops status is unavailable in this browser.';
      return;
    }
    state.status = 'loading';
    const requestID = (this._emailOpsRequestID || 0) + 1;
    this._emailOpsRequestID = requestID;

    Promise.resolve(fetch('/api/personal-hq/email-ops'))
      .then(async response => {
        if (!response || !response.ok) {
          throw new Error('Email Ops request failed' + (response ? ': ' + response.status : ''));
        }
        return response.json();
      })
      .then(payload => {
        if (this._emailOpsRequestID !== requestID) return;
        const st = (payload && payload.status) || {};
        const current = this.emailOpsState();
        if (current.hqWorkspaceID !== state.hqWorkspaceID) return;
        current.status = 'ready';
        current.exists = !!st.exists;
        current.workspaceID = String(st.workspace_id || '');
        current.workspaceSlug = String(st.workspace_slug || '');
        current.workspaceName = String(st.workspace_name || '');
        current.openFollowupCount = Number(st.open_followup_count || 0);
        current.error = '';
        this.refreshEmailStationSurface();
      })
      .catch(error => {
        if (this._emailOpsRequestID !== requestID) return;
        const current = this.emailOpsState();
        if (current.hqWorkspaceID !== state.hqWorkspaceID) return;
        current.status = 'error';
        current.error = (error && error.message) || 'Email Ops status unavailable';
        this.refreshEmailStationSurface();
      });
  }

  refreshEmailStationSurface() {
    if (this.active) this.render();
  }

  // --- Notes station (connect your second brain, FR33) ----------------------
  // The user's notes folder as an HQ building beside Email. It joins the
  // registry after Memory, so no station the user never dragged moves, and
  // stands by Email through its own default position. Its badge reads the
  // connection. On the map (a Free building or the Flow node) it opens the
  // note inventory over the map; every other door goes to the notebook.
  notesStation() {
    return {
      key: NOTES_STATION,
      label: 'Notes',
      icon: 'bi-journal-text',
      visualVariant: 'notebook',
      defaultX: 0.76,
      defaultY: 0.39,
      state: () => this.notesStationState(),
      action: trigger => this.openNotesStation(trigger),
      mapAction: trigger => this.openNotesStation(trigger, true),
      onPanelClosed: () => this._noteInventory?.close()
    };
  }

  // The inventory panel, built once and kept like the Daily Brief panel: it
  // holds live elements and its own state, so a map repaint behind it never
  // rebuilds it.
  ensureNoteInventory() {
    if (this._noteInventory) return this._noteInventory;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    // A Quick note saved in the inventory tells the page the way the HQ
    // Overview's capture does: the Notes badge and anything else showing the
    // Inbox read it again.
    this._noteInventory = new HQNoteInventory({
      doc: document,
      onSaved: () => this.notesChanged()
    });
    return this._noteInventory;
  }

  // Opens the inventory over this HQ's map. It does not touch the URL, the
  // history, the arrangement or the map's position; closing puts focus back on
  // the building (or Flow node) that opened it.
  openNoteInventory(trigger) {
    if (!this.isPersonalHQ()) return;
    const view = this.ensureNoteInventory();
    if (!view) {
      this.openNotesStation();
      return;
    }
    const notes = this.notesState();
    view.open({
      hqWorkspaceID: this.watchtowerWorkspaceID(),
      // The map's answer is reused only when it is settled; otherwise the
      // panel reads the connection itself.
      known: notes.status === 'ready' ? notes.secondBrain : null
    });
    this.openStatModal(NOTES_STATION, this.stationOpener(NOTES_STATION, trigger));
  }

  // Attaches the inventory into the stat modal; a repaint while it is already
  // there leaves it alone. An inventory opened for another HQ (the page moved
  // on) is closed rather than shown here.
  mountNoteInventory(panel) {
    const view = this._noteInventory;
    const root = view?.ensureRoot();
    if (!view || !root) {
      panel.innerHTML = this.modalEmptyHTML('The note inventory is unavailable on this page.');
      return;
    }
    if (!this.isPersonalHQ() || view.hqWorkspaceID !== this.watchtowerWorkspaceID()) {
      view.close();
      panel.innerHTML = '';
      if (!this._closingNoteInventory) {
        this._closingNoteInventory = true;
        try {
          this.closeStatModal({ coordinated: false });
        } finally {
          this._closingNoteInventory = false;
        }
      }
      return;
    }
    if (root.parentNode === panel) return;
    panel.innerHTML = '';
    panel.appendChild(root);
  }

  // Refresh the drawer and the capture/badge after a confirmed save.
  notesChanged() {
    const notes = typeof window !== 'undefined' ? window.PersonalAssistantSecondBrain : null;
    if (notes && typeof notes.changed === 'function') {
      void notes.changed();
      return;
    }
    if (typeof document !== 'undefined' && typeof document.dispatchEvent === 'function') {
      document.dispatchEvent(new CustomEvent('personal-assistant:second-brain'));
    }
  }

  notesState() {
    const hqWorkspaceID = this.watchtowerWorkspaceID();
    if (!this._notes || this._notes.hqWorkspaceID !== hqWorkspaceID) {
      this._notes = { hqWorkspaceID, status: 'idle', secondBrain: null };
    }
    return this._notes;
  }

  notesStationState() {
    const state = this.notesState();
    if (state.status === 'idle' && this.active) this.requestNotesData();
    if (state.status === 'error') {
      return { value: 'Notes', description: 'status unavailable', tone: 'degraded' };
    }
    if (state.status !== 'ready' || !state.secondBrain) {
      return { value: '—', description: 'checking notes', tone: 'loading' };
    }
    // Not set up is one target; the card it opens offers both Choose folder and
    // Set one up for me.
    return notesBadge(state.secondBrain);
  }

  // Fetch the notes connection once for the active HQ; a stale response after
  // a workspace switch is ignored, and a failure degrades only this badge.
  requestNotesData(force = false) {
    if (!this.isPersonalHQ()) return;
    // The drawer says when it connected, looked, or disconnected; the badge
    // then reads the connection again rather than waiting for a reload.
    if (
      !this.boundNotesChanged &&
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      this.boundNotesChanged = () => {
        this.requestNotesData(true);
        void this.firstVisit?.load({ force: true });
      };
      document.addEventListener('personal-assistant:second-brain', this.boundNotesChanged);
    }
    const state = this.notesState();
    // A pre-setup read can still be in flight when the wizard confirms the
    // connection. Supersede it; the request ID below rejects its late answer.
    if (!force && (state.status === 'loading' || state.status === 'ready')) return;
    if (typeof fetch !== 'function') {
      state.status = 'error';
      return;
    }
    state.status = 'loading';
    const requestID = (this._notesRequestID || 0) + 1;
    this._notesRequestID = requestID;
    Promise.resolve(fetch('/api/personal-assistant/second-brain'))
      .then(async response => {
        if (!response || !response.ok) throw new Error('notes status unavailable');
        return response.json();
      })
      .then(payload => {
        const current = this.notesState();
        if (this._notesRequestID !== requestID || current.hqWorkspaceID !== state.hqWorkspaceID)
          return;
        current.status = 'ready';
        current.secondBrain = (payload && payload.second_brain) || null;
        if (this.active) this.render();
      })
      .catch(() => {
        const current = this.notesState();
        if (this._notesRequestID !== requestID || current.hqWorkspaceID !== state.hqWorkspaceID)
          return;
        current.status = 'error';
        if (this.active) this.render();
      });
  }

  // A connected building keeps its map inventory or Details notebook door.
  async openNotesStation(trigger, fromMap = false) {
    const notes = this.notesState();
    let view = notes.secondBrain;
    if (!view && this.isPersonalHQ()) {
      try {
        const response = await fetch('/api/personal-assistant/second-brain');
        if (response.ok) view = (await response.json()).second_brain;
      } catch {
        /* My Notes can show the repair or retry. */
      }
      if (notes !== this.notesState()) return;
    }
    if (view?.status === 'not_connected') {
      openNotesSetup({
        known: view,
        trigger: this.stationOpener(NOTES_STATION, trigger),
        restoreFocus: () =>
          this.stationOpener(NOTES_STATION) ||
          this.hqQuickCapture?.host?.querySelector('[data-hq-capture-control]'),
        saveIdea: () => {
          if (this.viewMode !== 'details') this.setCommandViewMode('details', { focus: false });
          this.focusHQNoteCapture(trigger);
        }
      });
    } else if (fromMap) this.openNoteInventory(trigger);
    else this.navigateTo(MY_NOTES_URL);
  }

  // Returns the active HQ workspace id without trusting a stale page-level
  // workspaceId. The Watchtower API uses this id as a server-side HQ gate.
  watchtowerWorkspaceID() {
    const ws = (this.page && this.page.workspace) || {};
    return String(ws.id || (this.page && this.page.workspaceId) || '').trim();
  }

  // Normalized in-memory state for the Watchtower's one read-only endpoint.
  // It stays scoped to the current HQ id so a page reuse can never briefly
  // render another workspace's attention queue.
  watchtowerState() {
    const workspaceID = this.watchtowerWorkspaceID();
    if (!this._watchtower || this._watchtower.workspaceID !== workspaceID) {
      this._watchtower = {
        workspaceID,
        status: 'idle',
        items: [],
        gaps: [],
        error: ''
      };
    }
    return this._watchtower;
  }

  // The station's compact state is rendered on both the Map structure and the
  // Details Stations rail. Start the fetch only while the command view is
  // active; this keeps pure render helpers side-effect free in tests.
  hqWatchtowerStationState() {
    const state = this.watchtowerState();
    if (state.status === 'idle' && this.active) this.requestWatchtowerData();
    switch (state.status) {
      case 'loading':
        return { value: 'Scanning…', description: 'loading attention queue', tone: 'loading' };
      case 'error':
        return {
          value: 'Unavailable',
          description: 'attention queue unavailable',
          tone: 'degraded'
        };
      case 'ready': {
        const count = state.items.length;
        return count
          ? {
              value: count + (count === 1 ? ' signal' : ' signals'),
              description:
                count + (count === 1 ? ' item needs attention' : ' items need attention'),
              tone: 'attention'
            }
          : {
              value: 'All clear',
              description: 'no cross-workspace attention items',
              tone: 'clear'
            };
      }
      default:
        return { value: 'Scanning…', description: 'loading attention queue', tone: 'loading' };
    }
  }

  // Fetch the bounded Watchtower projection once for the active HQ. A request
  // token ignores slow stale responses after a workspace switch or retry.
  requestWatchtowerData(force = false) {
    if (!this.isPersonalHQ()) return;
    const state = this.watchtowerState();
    if (!state.workspaceID) return;
    if (state.status === 'loading') return;
    if (!force && state.status === 'ready') return;
    if (force) {
      state.items = [];
      state.gaps = [];
      state.error = '';
    }
    if (typeof fetch !== 'function') {
      state.status = 'error';
      state.error = 'Watchtower is unavailable in this browser.';
      return;
    }

    state.status = 'loading';
    const requestID = (this._watchtowerRequestID || 0) + 1;
    this._watchtowerRequestID = requestID;
    const endpoint =
      '/api/personal-hq/watchtower?workspace_id=' + encodeURIComponent(state.workspaceID);

    Promise.resolve(fetch(endpoint))
      .then(async response => {
        if (!response || !response.ok) {
          throw new Error('Watchtower request failed' + (response ? ': ' + response.status : ''));
        }
        return response.json();
      })
      .then(payload => {
        if (this._watchtowerRequestID !== requestID) return;
        const current = this.watchtowerState();
        if (current.workspaceID !== state.workspaceID) return;
        current.status = 'ready';
        current.items = Array.isArray(payload && payload.items) ? payload.items : [];
        current.gaps = Array.isArray(payload && payload.gaps) ? payload.gaps : [];
        current.error = '';
        this.refreshWatchtowerSurface();
      })
      .catch(error => {
        if (this._watchtowerRequestID !== requestID) return;
        const current = this.watchtowerState();
        if (current.workspaceID !== state.workspaceID) return;
        current.status = 'error';
        current.error = error && error.message ? error.message : 'Watchtower could not be loaded.';
        this.refreshWatchtowerSurface();
      });
  }

  refreshWatchtowerSurface() {
    if (this.active) {
      this.render();
    } else if (this.statModalSection === 'watchtower') {
      this.renderStatModalBody();
    }
  }

  openWatchtowerPanel(trigger) {
    const state = this.watchtowerState();
    this.requestWatchtowerData(state.status === 'error');
    this.openStatModal('watchtower', trigger);
  }

  // Calendar Ops station (task 7.4): same bounded-summary contract as the
  // Home portal (FR50/FR51), rendered here as an HQ Map station + Stations
  // rail entry. Scoped per-HQ like Watchtower so a workspace switch never
  // briefly shows another HQ's calendar summary.
  calendarOpsPortalState() {
    const workspaceID = this.watchtowerWorkspaceID();
    if (!this._calendarOpsPortal || this._calendarOpsPortal.workspaceID !== workspaceID) {
      this._calendarOpsPortal = {
        workspaceID,
        status: 'idle',
        hasWorkspace: false,
        calendarWorkspaceID: '',
        calendarWorkspaceSlug: '',
        // source: where the calendar comes from ('calendar_ops', 'mac', or
        // '' for nothing connected); macOffered: nothing is connected and
        // the calendars on this Mac can be connected here.
        source: '',
        macOffered: false,
        // macAccess: the macOS permission while nothing is connected
        // ('not_asked', 'denied', 'restricted', 'add_only', 'allowed',
        // 'unavailable').
        macAccess: '',
        state: '',
        nextMeeting: null,
        eventCount: 0,
        conflictCount: 0,
        dataGap: false,
        error: '',
        macFlow: null,
        disconnected: false
      };
    }
    return this._calendarOpsPortal;
  }

  // The station's own connect flow (calendar-station.js): '' (none),
  // 'asking' (the macOS dialog is up), 'card' (choosing calendars), 'guide'
  // (no calendar the person keeps: where do you keep yours?). Kept on the
  // per-HQ state, so closing and reopening the panel keeps its place.
  //
  // guide, while step is 'guide': the chosen answer (service, kept only while
  // the panel is open), whether it was opened from a card that has calendars
  // the person keeps (missing), the calendars there when it opened
  // (baseline: only one that was not there moves the station on), and
  // whether the looking gave up (stopped) or a look failed (failed).
  // following: the card arrived by itself and Ori keeps looking a little
  // longer, so an account whose calendars arrive one by one fills the card;
  // found: that card's lead is announced.
  calendarMacFlow() {
    const state = this.calendarOpsPortalState();
    if (!state.macFlow) {
      state.macFlow = {
        step: '',
        mode: 'connect',
        calendars: [],
        ticked: new Set(),
        saving: false,
        error: '',
        guide: null,
        following: 0,
        found: false
      };
    }
    return state.macFlow;
  }

  hqCalendarOpsStationState() {
    const state = this.calendarOpsPortalState();
    if (state.status === 'idle' && this.active) this.requestCalendarOpsPortalData();
    switch (state.status) {
      case 'loading':
        return { value: 'Loading…', description: 'loading calendar summary', tone: 'loading' };
      case 'error':
        return {
          value: 'Unavailable',
          description: 'calendar summary unavailable',
          tone: 'degraded'
        };
      case 'ready':
        return this.calendarOpsStationReadyState(state);
      default:
        return { value: 'Loading…', description: 'loading calendar summary', tone: 'loading' };
    }
  }

  calendarOpsStationReadyState(state) {
    if (isMacStation(state)) {
      const tile = macStationTile(state);
      if (tile) return tile;
    }
    if (!state.hasWorkspace && state.source !== 'mac') {
      return {
        value: 'Connect calendar',
        description: 'Calendar Ops is not set up yet',
        tone: 'attention'
      };
    }
    if (state.state !== 'ready') {
      return {
        value: 'Finish setup',
        description: 'calendar connector needs attention',
        tone: 'attention'
      };
    }
    if (state.nextMeeting && state.nextMeeting.title) {
      const conflictNote = state.conflictCount
        ? ', ' + state.conflictCount + (state.conflictCount === 1 ? ' conflict' : ' conflicts')
        : '';
      return {
        value: state.nextMeeting.title,
        description: calendarOpsMeetingTimeLabel(state.nextMeeting) + conflictNote,
        tone: state.dataGap || state.conflictCount ? 'attention' : 'clear'
      };
    }
    return {
      value: state.dataGap ? 'Degraded' : 'Clear',
      description: state.eventCount ? state.eventCount + ' events today' : 'no events today',
      tone: state.dataGap ? 'degraded' : 'clear'
    };
  }

  requestCalendarOpsPortalData(force = false) {
    if (!this.isPersonalHQ()) return;
    const state = this.calendarOpsPortalState();
    if (!state.workspaceID) return;
    if (state.status === 'loading') return;
    if (!force && state.status === 'ready') return;
    if (typeof fetch !== 'function') {
      state.status = 'error';
      state.error = 'Calendar Ops portal is unavailable in this browser.';
      return;
    }

    state.status = 'loading';
    const requestID = (this._calendarOpsPortalRequestID || 0) + 1;
    this._calendarOpsPortalRequestID = requestID;

    Promise.resolve(fetch('/api/calendar-ops/home-portal-summary'))
      .then(async response => {
        if (!response || !response.ok) {
          throw new Error(
            'Calendar Ops portal request failed' + (response ? ': ' + response.status : '')
          );
        }
        return response.json();
      })
      .then(payload => {
        if (this._calendarOpsPortalRequestID !== requestID) return;
        const current = this.calendarOpsPortalState();
        if (current.workspaceID !== state.workspaceID) return;
        current.status = 'ready';
        current.hasWorkspace = !!(payload && payload.has_workspace);
        current.calendarWorkspaceID = String((payload && payload.workspace_id) || '');
        current.calendarWorkspaceSlug = String((payload && payload.workspace_slug) || '');
        current.source = String((payload && payload.source) || '');
        current.macOffered = !!(payload && payload.mac_offered);
        current.macAccess = String((payload && payload.mac_access) || '');
        current.state = String((payload && payload.state) || '');
        current.nextMeeting = (payload && payload.next_meeting) || null;
        current.eventCount = Number((payload && payload.event_count) || 0);
        current.conflictCount = Number((payload && payload.conflict_count) || 0);
        current.dataGap = !!(payload && payload.data_gap);
        current.error = '';
        this.refreshCalendarOpsPortalSurface();
      })
      .catch(error => {
        if (this._calendarOpsPortalRequestID !== requestID) return;
        const current = this.calendarOpsPortalState();
        if (current.workspaceID !== state.workspaceID) return;
        current.status = 'error';
        current.error =
          error && error.message ? error.message : 'Calendar Ops portal could not be loaded.';
        this.refreshCalendarOpsPortalSurface();
      });
  }

  refreshCalendarOpsPortalSurface() {
    if (this.active) {
      this.render();
    } else if (this.statModalSection === 'calendar-ops') {
      this.renderStatModalBody();
    }
  }

  openCalendarOpsPanel(trigger) {
    const state = this.calendarOpsPortalState();
    // On the Mac path the panel reads the station again each time it opens:
    // access switched on (or off) in System Settings while Ori is open shows
    // on reopening, with the saved ticks and no reconnecting.
    const mac = state.status === 'ready' && isMacStation(state);
    this.requestCalendarOpsPortalData(state.status === 'error' || mac);
    this.openStatModal('calendar-ops', trigger);
    // The guidance was left open when the panel closed: it looks again from
    // the start (FR45), with no answer chosen.
    if (state.macFlow && state.macFlow.step === 'guide') this.startCalendarLooking();
  }

  // The panel closed: nothing looks for calendars while it is closed (FR45),
  // and the chosen answer is forgotten. The step stays, so the panel opens
  // where it was.
  calendarPanelClosed() {
    this.stopCalendarLooking();
    const flow = this.calendarOpsPortalState().macFlow;
    if (!flow) return;
    flow.following = 0;
    flow.found = false;
    if (flow.guide) {
      flow.guide.service = '';
      flow.guide.stopped = false;
      flow.guide.failed = false;
    }
  }

  // Daily Brief station: where the brief is read, refreshed and configured.
  // Its short status is cached per HQ like the other stations', so a workspace
  // switch never shows another HQ's brief state.
  dailyBriefStationData() {
    const workspaceID = this.watchtowerWorkspaceID();
    if (!this._dailyBriefStation || this._dailyBriefStation.workspaceID !== workspaceID) {
      this._dailyBriefStation = {
        workspaceID,
        status: 'idle',
        generation: '',
        revision: null,
        config: null,
        paused: false
      };
    }
    return this._dailyBriefStation;
  }

  hqDailyBriefStationState() {
    const data = this.dailyBriefStationData();
    if (data.status === 'idle' && this.active) this.requestDailyBriefStationData();
    switch (data.status) {
      case 'error':
        return {
          value: 'Unavailable',
          description: 'Daily Brief status unavailable',
          tone: 'degraded'
        };
      case 'ready':
        return dailyBriefStationState(dailyBriefStatus(data));
      default:
        return { value: 'Loading…', description: 'loading the Daily Brief', tone: 'loading' };
    }
  }

  // Reads what the station's short status needs: whether a brief is being
  // generated, the current brief, its schedule, and whether check-ins are
  // paused. A failed read degrades the badge and never breaks the map.
  requestDailyBriefStationData(force = false) {
    if (!this.isPersonalHQ()) return;
    const data = this.dailyBriefStationData();
    if (!data.workspaceID) return;
    if (data.status === 'loading') return;
    if (!force && data.status === 'ready') return;
    if (typeof fetch !== 'function') {
      data.status = 'error';
      return;
    }

    data.status = 'loading';
    const requestID = (this._dailyBriefStationRequestID || 0) + 1;
    this._dailyBriefStationRequestID = requestID;

    Promise.all([
      this.stationJSON('/api/personal-hq/brief/status'),
      this.stationJSON('/api/personal-hq/brief/current'),
      this.stationJSON('/api/personal-hq/brief/config'),
      // Only "check-ins paused" comes from here; the brief stands without it.
      this.stationJSON('/api/personal-assistant', true).catch(() => null)
    ])
      .then(([generation, current, config, assistant]) => {
        if (this._dailyBriefStationRequestID !== requestID) return;
        const latest = this.dailyBriefStationData();
        if (latest.workspaceID !== data.workspaceID) return;
        latest.status = 'ready';
        latest.generation = String((generation && generation.status) || '');
        latest.revision = (current && current.revision) || null;
        latest.config = (config && config.config) || null;
        latest.paused =
          String((assistant && assistant.personal_assistant?.state) || '') === 'paused';
        this.refreshDailyBriefStationSurface();
      })
      .catch(() => {
        if (this._dailyBriefStationRequestID !== requestID) return;
        const latest = this.dailyBriefStationData();
        if (latest.workspaceID !== data.workspaceID) return;
        latest.status = 'error';
        this.refreshDailyBriefStationSurface();
      });
  }

  // One JSON read for a station's badge. A response that is not OK rejects
  // with an Error carrying the HTTP status, or resolves null when the read is
  // optional; a response for another workspace is the caller's to drop.
  async stationJSON(url, optional = false) {
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response || !response.ok) {
      if (optional) return null;
      const error = new Error('station request failed' + (response ? ': ' + response.status : ''));
      error.status = response ? response.status : 0;
      throw error;
    }
    return response.json();
  }

  // A direct link has no opener; the station's own building stands in, so
  // closing the panel lands there rather than nowhere.
  stationOpener(key, trigger) {
    if (trigger) return trigger;
    return this.container && typeof this.container.querySelector === 'function'
      ? this.container.querySelector('[data-cmd-hq-station="' + key + '"]')
      : null;
  }

  refreshDailyBriefStationSurface() {
    if (this.active) this.render();
    if (this._dailyBriefPanel) this._dailyBriefPanel.repaintMeta();
  }

  // The open panel is the freshest source for the station's status: every
  // render of the brief (a refresh settling, a saved schedule) lands here.
  noteDailyBriefPanelChange({ revision, config, generation }) {
    const data = this.dailyBriefStationData();
    const before = data.status === 'ready' ? this.hqDailyBriefStationState().value : '';
    data.status = 'ready';
    data.revision = revision || null;
    data.config = config || data.config;
    data.generation = String(generation || '');
    if (this.active && this.hqDailyBriefStationState().value !== before) this.render();
  }

  // Opening the panel is what loads the brief, and what asks the server for
  // today's when there is none yet.
  openDailyBriefPanel(trigger) {
    const data = this.dailyBriefStationData();
    if (data.status === 'idle' || data.status === 'error') {
      this.requestDailyBriefStationData(true);
    }
    this.openStatModal(DAILY_BRIEF_STATION, this.stationOpener(DAILY_BRIEF_STATION, trigger));
    const view = this._dailyBriefPanel;
    if (!view) return;
    view.brief.setOnScreen(true);
    void view.brief.load();
  }

  // Builds the panel once and keeps it: the brief controller holds live
  // elements and listeners, so the panel is attached into the modal rather
  // than rebuilt from a string each time the map repaints.
  ensureDailyBriefPanel() {
    if (this._dailyBriefPanel) return this._dailyBriefPanel;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') {
      return null;
    }
    const root = document.createElement('div');
    root.className = 'daily-brief-station';
    root.innerHTML =
      '<header class="daily-brief-station__head">' +
      '<div class="daily-brief-station__ident">' +
      '<p class="daily-brief-station__eyebrow">My HQ station</p>' +
      '<h2 class="daily-brief-station__name">Daily Brief</h2>' +
      '</div>' +
      '<button type="button" class="daily-brief-station__refresh" data-brief="refresh">' +
      '<i class="bi bi-arrow-clockwise" aria-hidden="true"></i>Refresh</button>' +
      '<button type="button" class="daily-brief-station__icon" data-brief="settings" aria-label="Brief settings">' +
      '<i class="bi bi-sliders" aria-hidden="true"></i></button>' +
      '<button type="button" class="daily-brief-station__icon" data-cmd-modal-action="close" aria-label="Close Daily Brief">' +
      '<i class="bi bi-x-lg" aria-hidden="true"></i></button>' +
      '</header>' +
      '<div class="daily-brief-station__layout" data-brief-scroll>' +
      '<div class="daily-brief-station__main" data-brief-scroll>' +
      '<div class="daily-brief-station__heading">' +
      '<h3 class="daily-brief-station__title" data-brief="title">Today</h3>' +
      '<p class="daily-brief-station__meta" data-brief="meta"></p>' +
      '</div>' +
      '<div class="home-daily-brief-banner" data-brief="banner" role="status" aria-live="polite" hidden></div>' +
      '<div class="daily-brief-station__body" data-brief="body" aria-live="polite">' +
      '<div class="home-daily-brief-placeholder">Loading your Daily Brief…</div>' +
      '</div>' +
      '</div>' +
      '<aside class="daily-brief-station__earlier" data-brief="history-wrap" data-brief-scroll aria-labelledby="dailyBriefEarlierTitle" hidden>' +
      '<h3 class="daily-brief-station__earlier-title" id="dailyBriefEarlierTitle">Earlier briefs</h3>' +
      '<ul class="daily-brief-station__earlier-list" data-brief="history"></ul>' +
      '</aside>' +
      '</div>';
    const part = name => root.querySelector('[data-brief="' + name + '"]');
    const metaText = (revision, config, about = {}) =>
      briefPanelMeta({
        revision,
        config,
        earlier: about.earlier === true,
        paused: this.dailyBriefStationData().paused
      });
    let shown = { revision: null, config: null };
    let onToday = true;
    const brief = mountDailyBrief(
      {
        root,
        title: part('title'),
        meta: part('meta'),
        body: part('body'),
        banner: part('banner'),
        refreshBtn: part('refresh'),
        settingsBtn: part('settings'),
        history: part('history'),
        historyWrap: part('history-wrap')
      },
      {
        hq: { workspaceId: this.watchtowerWorkspaceID() },
        metaText: (revision, config, about = {}) => {
          onToday = about.earlier !== true;
          return metaText(revision, config, about);
        },
        onChange: change => {
          shown = change;
          this.noteDailyBriefPanelChange(change);
        },
        onSeen: (_revision, hqWorkspaceId) => this.noteDailyBriefSeen(hqWorkspaceId),
        leave: () => {
          if (this.statModalSection === DAILY_BRIEF_STATION) this.closeStatModal();
        }
      }
    );
    if (!brief) return null;
    this._dailyBriefPanel = {
      root,
      brief,
      // "Check-ins paused" can arrive after the brief has rendered. An earlier
      // brief's line says nothing about check-ins, so it is left alone.
      repaintMeta: () => {
        if (onToday) part('meta').textContent = metaText(shown.revision, shown.config);
      }
    };
    return this._dailyBriefPanel;
  }

  // The panel showing a brief is what counts as the user having seen it: the
  // map's Daily Brief result cards are cleared and the server is told, which
  // completes "Read your first Daily Brief". Both are fire-and-forget; reading
  // the brief never waits on them.
  noteDailyBriefSeen(hqWorkspaceId) {
    Promise.resolve(openParcelByRef({ kind: 'daily_brief', workspaceId: hqWorkspaceId }))
      .then(opened => {
        // The card this page was showing for the brief is now opened too.
        if (opened && this.mapActivity) void this.mapActivity.loadParcels();
      })
      .catch(() => {});
    if (typeof fetch !== 'function') return;
    Promise.resolve(fetch('/api/personal-hq/brief/seen', { method: 'POST' })).catch(() => {});
  }

  // Attaches the panel into the stat modal; a repaint while it is already
  // there leaves it alone.
  mountDailyBriefPanel(panel) {
    const view = this.ensureDailyBriefPanel();
    if (!view) {
      panel.innerHTML = this.modalEmptyHTML('The Daily Brief is unavailable on this page.');
      return;
    }
    if (view.root.parentNode === panel) return;
    panel.innerHTML = '';
    panel.appendChild(view.root);
  }

  // render() rebuilds the container, which detaches the stat modal for a
  // moment. Someone reading the brief would lose their place, so the scroll
  // positions are carried across; focus is carried for every stat modal by
  // captureStatModalFocus / restoreStatModalFocus.
  captureDailyBriefPanelView() {
    this._dailyBriefPanelView = null;
    const view = this._dailyBriefPanel;
    if (!view || this.statModalSection !== DAILY_BRIEF_STATION) return;
    this._dailyBriefPanelView = Array.from(view.root.querySelectorAll('[data-brief-scroll]')).map(
      el => [el, el.scrollTop]
    );
  }

  restoreDailyBriefPanelView() {
    const scrolled = this._dailyBriefPanelView;
    this._dailyBriefPanelView = null;
    if (!scrolled) return;
    scrolled.forEach(([el, top]) => {
      el.scrollTop = top;
    });
  }

  // Routes the "no Calendar Ops workspace yet" CTA into the existing
  // Construct wizard with the Calendar Ops blueprint preselected (FR52/task
  // 7.5) -- sessionManager.showAddWorkspaceModal is the one workspace-
  // creation entry point; this never creates a workspace inline.
  openCalendarOpsConstruct() {
    if (
      typeof window === 'undefined' ||
      !window.sessionManager ||
      typeof window.sessionManager.showAddWorkspaceModal !== 'function'
    ) {
      return;
    }
    window.sessionManager.showAddWorkspaceModal({
      entryPoint: 'calendar_ops_portal',
      blueprint: 'calendar-ops'
    });
  }

  // The station on the Mac path (calendar-station.js): a Mac connection, or
  // nothing connected where the calendars on this Mac can be connected.
  calendarMacPanelContent(state) {
    const flow = this.calendarMacFlow();
    const problem = macProblem(state);
    if (problem !== 'add_only') flow.addOnlyAsked = false;
    if (flow.step === 'asking') return macWaitingHTML();
    // Access lost, or the helper unavailable, while the guidance is open: the
    // station's own state takes over, and "could not look" never reads as "no
    // calendars".
    if (flow.step === 'guide' && CALENDAR_GUIDE_YIELDS_TO.has(problem)) {
      this.leaveCalendarGuide();
    }
    if (flow.step === 'guide') return this.calendarGuideHTML(state);
    if (flow.step === 'card') {
      return macCalendarCardHTML({
        calendars: flow.calendars,
        ticked: flow.ticked,
        mode: flow.mode,
        saving: flow.saving,
        error: flow.error,
        found: flow.found,
        // A card that arrived by itself has a calendar the summary has not
        // seen yet; "none of your calendars are here" would be stale on it.
        notice:
          problem === 'calendars_gone' && !flow.found
            ? MAC_PROBLEM_WORDS.calendars_gone.heading
            : ''
      });
    }
    // A saved connection with no calendar left on this Mac (FR35, now FR43):
    // where do you keep yours? Ori looks again while it is open.
    if (problem === 'no_calendars') {
      flow.calendars = [];
      flow.ticked = new Set();
      flow.mode = 'change';
      this.enterCalendarGuide({ fromRender: true });
      return this.calendarGuideHTML(state);
    }
    // None of the ticked calendars exists any more (FR36): say so and open
    // the card, once per summary that says it.
    if (problem === 'calendars_gone') {
      if (!flow.goneOpened) {
        flow.goneOpened = true;
        Promise.resolve().then(() => this.loadCalendarMacCard('change'));
      }
      return this.modalEmptyHTML(MAC_PROBLEM_WORDS.calendars_gone.heading);
    }
    flow.goneOpened = false;
    if (problem) {
      return macProblemHTML(problem, {
        connected: state.source === 'mac',
        addOnlyAsked: !!flow.addOnlyAsked,
        error: flow.error
      });
    }
    if (!state.source) {
      return macConnectHTML({
        unfinished: !!state.hasWorkspace,
        disconnected: !!state.disconnected,
        error: flow.error
      });
    }
    if (state.state === 'ready') {
      return macConnectedHTML({
        nextMeeting: state.nextMeeting,
        timeLabel: state.nextMeeting ? calendarOpsMeetingTimeLabel(state.nextMeeting) : '',
        eventCount: state.eventCount,
        conflictCount: state.conflictCount,
        dataGap: state.dataGap,
        error: flow.error
      });
    }
    return macUnavailableHTML();
  }

  calendarOpsPanelHTML() {
    const state = this.calendarOpsPortalState();
    const title = calendarStationTitle(state);
    let content = '';
    if (state.status === 'ready' && isMacStation(state)) {
      content = this.calendarMacPanelContent(state);
    } else if (state.status === 'loading' || state.status === 'idle') {
      content = this.modalEmptyHTML('Loading your calendar summary…');
    } else if (state.status === 'error') {
      content =
        '<div class="ws-cmd-watchtower-degraded" role="status"><i class="bi bi-exclamation-diamond" aria-hidden="true"></i><p>Calendar Ops summary could not refresh.</p><button type="button" data-cmd-modal-action="refresh-calendar-ops">Retry</button></div>';
    } else if (!state.hasWorkspace) {
      content =
        '<div class="ws-cmd-watchtower-all-clear"><i class="bi bi-calendar-plus" aria-hidden="true"></i><strong>Set up Calendar Ops</strong><span>Connect a calendar to see your day at a glance.</span><button type="button" data-cmd-modal-action="calendar-ops-setup">Connect calendar</button></div>';
    } else if (state.state !== 'ready') {
      content =
        '<div class="ws-cmd-watchtower-degraded" role="status"><i class="bi bi-exclamation-diamond" aria-hidden="true"></i><p>Calendar Ops setup needs attention.</p><button type="button" data-cmd-modal-action="calendar-ops-open">Finish setup</button></div>';
    } else {
      const meetingHTML =
        state.nextMeeting && state.nextMeeting.title
          ? '<div class="ws-cmd-calendar-ops-next"><strong>' +
            escapeHtml(state.nextMeeting.title) +
            '</strong><span>' +
            escapeHtml(calendarOpsMeetingTimeLabel(state.nextMeeting)) +
            '</span></div>'
          : '<div class="ws-cmd-calendar-ops-next"><strong>No more meetings today</strong></div>';
      const gapHTML = state.dataGap
        ? '<aside class="ws-cmd-watchtower-gaps" role="status"><strong>Partial signal</strong><span>Some calendars could not be read.</span></aside>'
        : '';
      content =
        meetingHTML +
        '<div class="ws-cmd-calendar-ops-stats"><span>' +
        state.eventCount +
        (state.eventCount === 1 ? ' event today' : ' events today') +
        '</span><span>' +
        state.conflictCount +
        (state.conflictCount === 1 ? ' conflict' : ' conflicts') +
        '</span></div>' +
        gapHTML +
        '<button type="button" data-cmd-modal-action="calendar-ops-open">Open Calendar Ops</button>';
    }
    return (
      '<header class="ws-cmd-modal-head"><div><h3 class="ws-cmd-modal-title">' +
      escapeHtml(title) +
      '</h3></div><div class="ws-cmd-modal-head-actions"><button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close ' +
      escapeHtml(title) +
      '">×</button></div></header><div class="ws-cmd-modal-body">' +
      content +
      '</div>'
    );
  }

  // --- the station's own connection to the calendars on this Mac -----------

  // Connect calendar (FR25): asks macOS through the server's existing
  // mac-access action, which shows the dialog only when macOS has not asked
  // yet and joins a request already waiting, so pressing twice asks once.
  // Allowed goes straight to the card; any other answer is the summary's to
  // say. reallow is "Allow access" on a saved connection (FR34): allowed then
  // reads the station again, with the saved ticks, and no card.
  startCalendarMacConnect({ reallow = false } = {}) {
    const flow = this.calendarMacFlow();
    if (flow.step === 'asking' || typeof fetch !== 'function') return;
    const state = this.calendarOpsPortalState();
    const fromAddOnly = macProblem(state) === 'add_only';
    state.disconnected = false;
    flow.step = 'asking';
    flow.error = '';
    this.refreshCalendarOpsPortalSurface();
    Promise.resolve(
      fetch('/api/calendar-ops/setup/mac-access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}'
      })
    )
      .then(async response => {
        const payload =
          response && typeof response.json === 'function' ? await response.json() : null;
        if (!response || !response.ok) throw new Error('mac-access failed');
        return payload;
      })
      .then(payload => {
        if (this.calendarOpsPortalState() !== state) return;
        const access = String((payload && payload.access) || '');
        if (access === 'allowed' && !reallow && state.source !== 'mac') {
          this.loadCalendarMacCard('connect');
          return;
        }
        // Asking from add-only was never measured; when macOS leaves it as
        // it was, the station says so and keeps only the settings link.
        flow.addOnlyAsked = fromAddOnly && access === 'add_only';
        flow.step = '';
        this.requestCalendarOpsPortalData(true);
        this.refreshCalendarOpsPortalSurface();
      })
      .catch(() => {
        if (this.calendarOpsPortalState() !== state) return;
        flow.step = '';
        flow.error = 'Ori could not ask macOS for access. Try again.';
        this.refreshCalendarOpsPortalSurface();
      });
  }

  // The card (FR26): the calendars on this Mac with their ticks, from the
  // server, which lists nothing until access is allowed and never asks. With
  // no calendar at all, or (guide) none the person keeps, the station asks
  // where the calendars are instead (FR43).
  loadCalendarMacCard(mode, { guide = true } = {}) {
    const flow = this.calendarMacFlow();
    const state = this.calendarOpsPortalState();
    if (typeof fetch !== 'function') return;
    Promise.resolve(fetch('/api/calendar-ops/mac-calendars'))
      .then(async response => {
        if (!response || !response.ok) throw new Error('mac-calendars failed');
        return response.json();
      })
      .then(payload => {
        if (this.calendarOpsPortalState() !== state) return;
        const calendars = Array.isArray(payload && payload.calendars) ? payload.calendars : [];
        if (String((payload && payload.access) || '') !== 'allowed') {
          flow.step = '';
          this.requestCalendarOpsPortalData(true);
          this.refreshCalendarOpsPortalSurface();
          return;
        }
        flow.calendars = calendars;
        flow.ticked = new Set(calendars.filter(c => c && c.ticked).map(c => String(c.id)));
        flow.mode = mode === 'change' ? 'change' : 'connect';
        flow.saving = false;
        flow.error = '';
        flow.found = false;
        if (!calendars.length || (guide && !hasUsableCalendar(calendars))) {
          this.enterCalendarGuide({ justRead: true });
          return;
        }
        flow.step = 'card';
        this.refreshCalendarOpsPortalSurface();
      })
      .catch(() => {
        if (this.calendarOpsPortalState() !== state) return;
        flow.step = '';
        flow.error = 'Ori could not read the calendars on this Mac. Try again.';
        this.refreshCalendarOpsPortalSurface();
      });
  }

  // A tick changes only the card's state and its Use these button, not the
  // whole panel, so keyboard focus stays on the tick box.
  toggleCalendarMacTick(id) {
    const flow = this.calendarMacFlow();
    const key = String(id || '');
    if (flow.step !== 'card' || !key) return;
    if (flow.ticked.has(key)) flow.ticked.delete(key);
    else flow.ticked.add(key);
    const count = tickedIDs(flow.calendars, flow.ticked).length;
    const el = this.statModalEl;
    if (!el || typeof el.querySelector !== 'function') return;
    const use = el.querySelector('[data-cmd-modal-action="calendar-use-these"]');
    if (use) use.disabled = !count || flow.saving;
    const hint = el.querySelector('[data-calendar-hint]');
    if (hint) {
      hint.classList?.toggle('is-hidden', count > 0);
      if (count > 0) hint.setAttribute?.('aria-hidden', 'true');
      else hint.removeAttribute?.('aria-hidden');
    }
  }

  // Use these (FR26): saves which calendars Ori reads. At least one stays
  // ticked; the server refuses anything else.
  saveCalendarMacCard() {
    const flow = this.calendarMacFlow();
    const state = this.calendarOpsPortalState();
    const ids = tickedIDs(flow.calendars, flow.ticked);
    if (flow.step !== 'card' || flow.saving || !ids.length || typeof fetch !== 'function') return;
    flow.saving = true;
    flow.error = '';
    this.refreshCalendarOpsPortalSurface();
    Promise.resolve(
      fetch('/api/calendar-ops/mac-connection', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ calendar_ids: ids })
      })
    )
      .then(response => {
        if (!response || !response.ok) throw new Error('save failed');
        if (this.calendarOpsPortalState() !== state) return;
        this.stopCalendarLooking();
        flow.step = '';
        flow.saving = false;
        flow.following = 0;
        flow.found = false;
        flow.calendars = [];
        this.requestCalendarOpsPortalData(true);
        this.refreshCalendarOpsPortalSurface();
      })
      .catch(() => {
        if (this.calendarOpsPortalState() !== state) return;
        flow.saving = false;
        flow.error = 'Ori could not save your calendars. Try again.';
        this.refreshCalendarOpsPortalSurface();
      });
  }

  // Disconnect (FR30): removes Ori's connection; the station then says what
  // macOS still keeps and offers Connect calendar again.
  disconnectCalendarMac() {
    const state = this.calendarOpsPortalState();
    const flow = this.calendarMacFlow();
    if (typeof fetch !== 'function') return;
    Promise.resolve(fetch('/api/calendar-ops/mac-connection', { method: 'DELETE' }))
      .then(response => {
        if (!response || !response.ok) throw new Error('disconnect failed');
        if (this.calendarOpsPortalState() !== state) return;
        this.stopCalendarLooking();
        state.disconnected = true;
        flow.guide = null;
        flow.following = 0;
        flow.step = '';
        flow.error = '';
        this.requestCalendarOpsPortalData(true);
        this.refreshCalendarOpsPortalSurface();
      })
      .catch(() => {
        if (this.calendarOpsPortalState() !== state) return;
        flow.error = 'Ori could not disconnect your calendar. Try again.';
        this.refreshCalendarOpsPortalSurface();
      });
  }

  // --- where do you keep your calendars? (FR43-FR47) ------------------------

  // enterCalendarGuide opens the guidance over the calendars the flow holds
  // (none, only Birthdays and subscribed ones, or, from the card's link, the
  // card's own) and starts looking. Only a calendar the person keeps that is
  // not among them moves the station on. fromRender: called while the panel
  // is being drawn, so it neither redraws nor looks until that is done.
  // justRead: the list (or the summary) was read a moment ago, so the first
  // look waits one interval rather than asking for the same list again.
  enterCalendarGuide({ fromRender = false, justRead = false } = {}) {
    const flow = this.calendarMacFlow();
    flow.guide = {
      service: '',
      missing: hasUsableCalendar(flow.calendars),
      baseline: new Set(flow.calendars.map(c => String((c && c.id) || '')).filter(Boolean)),
      stopped: false,
      failed: false
    };
    flow.step = 'guide';
    flow.following = 0;
    flow.found = false;
    flow.error = '';
    const afterInterval = fromRender || justRead;
    if (fromRender) {
      Promise.resolve().then(() => {
        if (this.calendarMacFlow() === flow && flow.step === 'guide') {
          this.startCalendarLooking({ afterInterval });
        }
      });
      return;
    }
    this.startCalendarLooking({ afterInterval });
    this.refreshCalendarOpsPortalSurface();
  }

  // leaveCalendarGuide closes the guidance: to the card ("Back to your
  // calendars"), or to whatever the station's state says.
  leaveCalendarGuide({ toCard = false } = {}) {
    const flow = this.calendarMacFlow();
    this.stopCalendarLooking();
    flow.guide = null;
    flow.step = toCard && flow.calendars.length ? 'card' : '';
  }

  calendarGuideHTML(state) {
    const flow = this.calendarMacFlow();
    const guide = flow.guide || {};
    // A look that failed is "temporarily unavailable", never "no calendars";
    // its Retry looks again.
    if (guide.failed) return macUnavailableHTML({ retryAction: 'calendar-look-again' });
    return macGuidanceHTML({
      service: guide.service,
      missing: !!guide.missing,
      hasCalendars: flow.calendars.length > 0,
      looking: !!(this._calendarLooker && this._calendarLooker.running),
      stopped: !!guide.stopped,
      connected: state.source === 'mac'
    });
  }

  chooseCalendarService(id) {
    const flow = this.calendarMacFlow();
    const service = calendarService(String(id || ''));
    if (flow.step !== 'guide' || !flow.guide || !service) return;
    flow.guide.service = service.id;
    this.refreshCalendarPanelKeepingFocus();
  }

  lookForCalendarsAgain() {
    const flow = this.calendarMacFlow();
    if (flow.step !== 'guide' || !flow.guide) return;
    flow.guide.stopped = false;
    flow.guide.failed = false;
    this.startCalendarLooking();
    this.refreshCalendarPanelKeepingFocus();
  }

  // The looking (calendar-station-looking.js): one per page, bound to the HQ
  // whose panel started it. calendarLookerOptions lets a test supply a clock.
  calendarLooker() {
    if (!this._calendarLooker) {
      this._calendarLooker = createCalendarLooker({
        look: () => this.lookForCalendars(),
        onAnswer: payload => this.calendarLookAnswered(payload),
        onFailure: () => this.calendarLookFailed(),
        onGiveUp: () => this.calendarLookGaveUp(),
        hidden: () =>
          typeof document !== 'undefined' && !!document && document.visibilityState === 'hidden',
        ...(this.calendarLookerOptions || {})
      });
    }
    return this._calendarLooker;
  }

  // startCalendarLooking looks only while the station's panel is open.
  startCalendarLooking({ afterInterval = false } = {}) {
    if (this.statModalSection !== 'calendar-ops' || typeof fetch !== 'function') return;
    this._calendarLookState = this.calendarOpsPortalState();
    this.listenForCalendarVisibility(true);
    this.calendarLooker().start({ afterInterval });
  }

  stopCalendarLooking() {
    if (this._calendarLooker) this._calendarLooker.stop();
    this.listenForCalendarVisibility(false);
  }

  // A hidden tab looks for nothing; shown again, it looks at once.
  listenForCalendarVisibility(on) {
    if (typeof document === 'undefined' || !document) return;
    if (typeof document.addEventListener !== 'function') return;
    if (!this._calendarVisibility) {
      this._calendarVisibility = () => {
        if (document.visibilityState !== 'hidden' && this._calendarLooker) {
          this._calendarLooker.resume();
        }
      };
    }
    if (on && !this._calendarVisibilityOn) {
      document.addEventListener('visibilitychange', this._calendarVisibility);
      this._calendarVisibilityOn = true;
    } else if (!on && this._calendarVisibilityOn) {
      document.removeEventListener('visibilitychange', this._calendarVisibility);
      this._calendarVisibilityOn = false;
    }
  }

  // One look: the same list the card reads. It never asks macOS, so it can
  // never cause a dialog; a helper that is missing, crashed or slow is a
  // failed look (the server answers it with an error), never an empty list.
  lookForCalendars() {
    return Promise.resolve(fetch('/api/calendar-ops/mac-calendars')).then(async response => {
      if (!response || !response.ok) throw new Error('mac-calendars failed');
      return response.json();
    });
  }

  // What a look found. true keeps looking.
  calendarLookAnswered(payload) {
    if (this.calendarOpsPortalState() !== this._calendarLookState) {
      // Another HQ's page now: this look belongs to none of it.
      this.stopCalendarLooking();
      return false;
    }
    const flow = this.calendarMacFlow();
    const following = flow.step === 'card' && flow.following > 0;
    if (flow.step !== 'guide' && !following) return false;
    const outcome = calendarLookOutcome(payload, flow.guide ? flow.guide.baseline : []);
    if (outcome === 'access') {
      // macOS no longer allows reading: the station says so (FR31-FR33).
      this.leaveCalendarGuide();
      flow.following = 0;
      this.requestCalendarOpsPortalData(true);
      this.refreshCalendarOpsPortalSurface();
      return false;
    }
    const calendars = Array.isArray(payload && payload.calendars) ? payload.calendars : [];
    const before = flow.calendars.map(c => String((c && c.id) || ''));
    const now = calendars.map(c => String((c && c.id) || ''));
    const changed = before.join('\n') !== now.join('\n');
    if (changed) {
      flow.ticked = mergeCalendarTicks(calendars, flow.ticked, new Set(before));
      flow.calendars = calendars;
    }
    if (following) {
      flow.following -= 1;
      if (changed) this.refreshCalendarPanelKeepingFocus();
      return flow.following > 0;
    }
    if (outcome === 'appeared') {
      // A calendar the person keeps is here: the card, by itself (FR45).
      // Ori keeps looking a little longer, so calendars that arrive one
      // after another join it.
      flow.guide = null;
      flow.step = 'card';
      flow.found = true;
      flow.saving = false;
      flow.error = '';
      flow.following = CALENDAR_FOLLOW_LOOKS;
      this.refreshCalendarPanelKeepingFocus();
      return true;
    }
    // Still nothing the person keeps (perhaps a Birthdays or subscribed
    // calendar arrived): keep looking; redraw only when the list changed.
    if (changed) this.refreshCalendarPanelKeepingFocus();
    return true;
  }

  calendarLookFailed() {
    const flow = this.calendarMacFlow();
    if (this.calendarOpsPortalState() !== this._calendarLookState) return false;
    if (flow.step === 'guide' && flow.guide) {
      flow.guide.failed = true;
      this.refreshCalendarPanelKeepingFocus();
    }
    // Following a card that is already there: it simply stops filling.
    flow.following = 0;
    return false;
  }

  calendarLookGaveUp() {
    const flow = this.calendarMacFlow();
    if (this.calendarOpsPortalState() !== this._calendarLookState) return;
    flow.following = 0;
    if (flow.step === 'guide' && flow.guide) {
      flow.guide.stopped = true;
      this.refreshCalendarPanelKeepingFocus();
    }
  }

  // Redraws the station and puts keyboard focus back on the control that had
  // it (the chosen answer, Look again), which the redraw rebuilt.
  refreshCalendarPanelKeepingFocus() {
    const el = this.statModalEl;
    let action = '';
    let id = '';
    if (el && typeof document !== 'undefined' && document && document.activeElement) {
      const active = document.activeElement;
      if (typeof el.contains === 'function' && el.contains(active)) {
        action = String(active.getAttribute?.('data-cmd-modal-action') || '');
        id = String(active.getAttribute?.('data-cmd-id') || '');
      }
    }
    this.refreshCalendarOpsPortalSurface();
    if (!action || !el || typeof el.querySelector !== 'function') return;
    if (!/^[a-z-]+$/.test(action) || (id && !/^[A-Za-z0-9_-]+$/.test(id))) return;
    const target = el.querySelector(
      '[data-cmd-modal-action="' + action + '"]' + (id ? '[data-cmd-id="' + id + '"]' : '')
    );
    if (target && typeof target.focus === 'function' && target !== document.activeElement) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        target.focus();
      }
    }
  }

  watchtowerRelativeTime(timestamp) {
    const when = Date.parse(String(timestamp || ''));
    if (!Number.isFinite(when)) return 'time unknown';
    const seconds = Math.max(0, Math.floor((Date.now() - when) / 1000));
    if (seconds < 60) return 'just now';
    if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
    if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
    if (seconds < 604800) return Math.floor(seconds / 86400) + 'd ago';
    return new Date(when).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  watchtowerSeverityIcon(severity) {
    switch (String(severity || '').toLowerCase()) {
      case 'failed':
      case 'timeout':
        return 'bi-x-octagon-fill';
      case 'critical':
        return 'bi-exclamation-triangle-fill';
      case 'waiting_for_choice':
        return 'bi-question-diamond-fill';
      case 'scheduled_failure':
        return 'bi-clock-history';
      case 'high':
        return 'bi-arrow-up-circle-fill';
      default:
        return 'bi-dot';
    }
  }

  watchtowerGroups(items) {
    const groups = [];
    const byWorkspace = new Map();
    (Array.isArray(items) ? items : []).forEach(item => {
      const workspaceID = String(item && item.workspace_id ? item.workspace_id : '').trim();
      const workspaceName =
        String((item && item.workspace_name) || 'Workspace').trim() || 'Workspace';
      const key = workspaceID || workspaceName;
      if (!byWorkspace.has(key)) {
        const group = { workspaceID, workspaceName, items: [] };
        byWorkspace.set(key, group);
        groups.push(group);
      }
      byWorkspace.get(key).items.push(item || {});
    });
    return groups;
  }

  watchtowerItemHTML(item) {
    const workspaceSlug = String(item.workspace_slug || '').trim();
    const severity = String(item.severity || 'attention').trim();
    const title = String(item.title || 'Attention item').trim() || 'Attention item';
    const description = String(item.description || '').trim();
    const descriptionHTML =
      description && description !== title
        ? '<span class="ws-cmd-watchtower-item-detail">' + escapeHtml(description) + '</span>'
        : '';
    return (
      '<button type="button" class="ws-cmd-watchtower-item is-' +
      escapeHtml(severity.toLowerCase()) +
      '" data-cmd-modal-action="open-watchtower-workspace" data-cmd-id="' +
      escapeHtml(workspaceSlug) +
      '" aria-label="Open ' +
      escapeHtml(title) +
      ' in ' +
      escapeHtml(String(item.workspace_name || 'workspace')) +
      '"><span class="ws-cmd-watchtower-item-icon"><i class="bi ' +
      escapeHtml(this.watchtowerSeverityIcon(severity)) +
      '" aria-hidden="true"></i></span><span class="ws-cmd-watchtower-item-main"><span class="ws-cmd-watchtower-item-title">' +
      escapeHtml(title) +
      '</span>' +
      descriptionHTML +
      '</span><time class="ws-cmd-watchtower-item-time" datetime="' +
      escapeHtml(String(item.timestamp || '')) +
      '">' +
      escapeHtml(this.watchtowerRelativeTime(item.timestamp)) +
      '</time></button>'
    );
  }

  watchtowerPanelHTML() {
    const state = this.watchtowerState();
    let content = '';
    if (state.status === 'loading' || state.status === 'idle') {
      content = this.modalEmptyHTML('Scanning workspaces for attention signals…');
    } else if (state.status === 'error') {
      content =
        '<div class="ws-cmd-watchtower-degraded" role="status"><i class="bi bi-exclamation-diamond" aria-hidden="true"></i><p>Watchtower could not refresh. The map remains available.</p><button type="button" data-cmd-modal-action="refresh-watchtower">Retry scan</button></div>';
    } else if (!state.items.length) {
      content =
        '<div class="ws-cmd-watchtower-all-clear"><i class="bi bi-shield-check" aria-hidden="true"></i><strong>All clear</strong><span>No waiting decisions, failed runs, or high-priority findings across your workspaces.</span></div>';
    } else {
      content = this.watchtowerGroups(state.items)
        .map(
          group =>
            '<section class="ws-cmd-watchtower-group"><header><span>' +
            escapeHtml(group.workspaceName) +
            '</span><strong>' +
            group.items.length +
            '</strong></header><div class="ws-cmd-watchtower-items">' +
            group.items.map(item => this.watchtowerItemHTML(item)).join('') +
            '</div></section>'
        )
        .join('');
    }
    const gaps = state.gaps.length
      ? '<aside class="ws-cmd-watchtower-gaps" role="status"><strong>Partial signal</strong><ul>' +
        state.gaps.map(gap => '<li>' + escapeHtml(gap) + '</li>').join('') +
        '</ul></aside>'
      : '';
    return (
      '<header class="ws-cmd-modal-head is-watchtower"><div><h3 class="ws-cmd-modal-title">Watchtower</h3><span class="ws-cmd-watchtower-kicker">Cross-workspace attention queue</span></div><span class="ws-cmd-modal-count">' +
      (state.status === 'ready' ? state.items.length : '—') +
      '</span><div class="ws-cmd-modal-head-actions"><button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close Watchtower">×</button></div></header><div class="ws-cmd-modal-body ws-cmd-watchtower-body">' +
      gaps +
      content +
      '</div>'
    );
  }

  // Default map slot for a station with no saved position (FR7): a
  // deterministic stack down the field's right edge, in registry order. Values
  // are fractional (0–1) so first render needs no persistence and survives any
  // viewport size; the structure is centered on the point in CSS
  // (translate(-50%,-50%)), so x≈0.9 keeps it clear of the right padding.
  hqStationDefaultPosition(index) {
    const slot = index < 0 ? 0 : index;
    return { x: 0.9, y: clampFraction(0.22 + slot * 0.17) };
  }

  // Resolved fractional position for a station (FR11): the saved position from
  // the workspace layout, clamped to [0,1] so a stale/corrupt value can never
  // render a station off-field, else the registry-order default slot. Unknown
  // or non-finite saved values fall back to the default (FR13).
  hqStationPosition(key, registry = this.mapStationRegistry()) {
    const index = registry.findIndex(entry => entry.key === key);
    const fallback = this.hqStationDefaultPosition(index);
    const preferredX = Number(registry[index]?.defaultX);
    if (Number.isFinite(preferredX)) fallback.x = clampFraction(preferredX);
    const preferredY = Number(registry[index]?.defaultY);
    if (Number.isFinite(preferredY)) fallback.y = clampFraction(preferredY);
    const layout = (this.page && this.page.workspace && this.page.workspace.layout) || null;
    const saved = layout && layout.station_positions ? layout.station_positions[key] : null;
    if (!saved) return fallback;
    if (!Number.isFinite(Number(saved.x)) || !Number.isFinite(Number(saved.y))) {
      return fallback;
    }
    return { x: clampFraction(saved.x), y: clampFraction(saved.y) };
  }

  // Renders HQ stations as freestanding structures on the command map's world
  // surface (FR6, FR8), replacing their old home inside the Stations panel.
  // Each is a real <button> (keyboard-focusable, state-bearing aria-label,
  // FR8) absolutely positioned from its fractional coordinate via the
  // --station-x/--station-y custom props. HQ stations render only in the
  // designated HQ (FR16); every workspace has its Memory station, plus any
  // capability station it earned.
  renderMapHQStations(registry = this.visibleStationRegistry(), positions) {
    return registry
      .map(station => {
        const state = station.state() || {};
        const pos = positions?.get(station.key) || this.hqStationPosition(station.key, registry);
        const buildingArt = typeof window === 'undefined' ? null : window.OriWorkspaceBuildingArt;
        let visualVariant = station.visualVariant || 'neutral';
        let visualMarkup = buildingArt?.svgForVariant(visualVariant, { context: 'station' });
        if (!visualMarkup && visualVariant !== 'neutral') {
          visualVariant = 'neutral';
          visualMarkup = buildingArt?.svgForVariant(visualVariant, { context: 'station' });
        }
        const icon = station.icon
          ? '<i class="bi ' + escapeHtml(station.icon) + '" aria-hidden="true"></i>'
          : '';
        const location = String(station.location || '').trim();
        const accessibleParts = [String(station.label || '') + ' station'];
        if (location) accessibleParts.push('managed folder ' + location);
        const value = String(state.value || '');
        const sign = stationGroundsSign(state);
        const description = String(state.description || '');
        // The value is read unless it says nothing ("—"), only repeats the
        // station's name, or the description already says it ("14 entries,
        // 2 watching"), so nothing is heard twice.
        const valueSaysSomething =
          /[\p{L}\p{N}]/u.test(value) &&
          value !== String(station.label || '') &&
          !description.includes(value);
        if (valueSaysSomething) accessibleParts.push(value);
        if (description) accessibleParts.push(description);
        return (
          '<button type="button" class="ws-cmd-map-hq-station' +
          (visualMarkup ? ' has-visual' : '') +
          (location ? ' has-location' : '') +
          (state.tone ? ' is-' + escapeHtml(state.tone) : '') +
          '" data-cmd-hq-station="' +
          escapeHtml(station.key) +
          (state.buildPart ? '" data-station-part="' + escapeHtml(state.buildPart) : '') +
          (visualMarkup ? '" data-station-visual="' + escapeHtml(visualVariant) : '') +
          '" style="--station-x:' +
          (pos.x * 100).toFixed(2) +
          '%;--station-y:' +
          (pos.y * 100).toFixed(2) +
          '%" aria-label="' +
          // A state whose press does something other than open the station
          // names that action itself (a folder's Look around).
          escapeHtml(state.accessibleName || accessibleParts.join(', ')) +
          '"' +
          (location ? ' title="' + escapeHtml(location) + '"' : '') +
          '>' +
          (visualMarkup
            ? '<span class="ws-cmd-map-hq-station-visual" aria-hidden="true">' +
              visualMarkup +
              '</span>'
            : '<span class="ws-cmd-map-hq-station-icon">' + icon + '</span>') +
          '<span class="ws-cmd-map-hq-station-label">' +
          escapeHtml(station.label) +
          '</span>' +
          (sign
            ? '<span class="ws-cmd-map-hq-station-state">' + escapeHtml(sign) + '</span>'
            : '') +
          '</button>'
        );
      })
      .join('');
  }

  // Presence comes from the persisted install record via the capability
  // catalog — never from the workspace's name, template, folder, or agents
  // (FR-93, FR-94). Status text comes from the catalog's derived health, so the
  // station and the catalog can never disagree.
  workspaceStationRegistry() {
    const stations = [];
    const context = { page: this.page, workspace: (this.page && this.page.workspace) || {} };
    const adapters =
      typeof window === 'undefined' || !Array.isArray(window.WorkspaceBuiltinStationAdapters)
        ? []
        : window.WorkspaceBuiltinStationAdapters;
    adapters.forEach(adapter => {
      if (!adapter || typeof adapter.station !== 'function') return;
      const station = adapter.station(context);
      if (station && typeof station.key === 'string') stations.push(station);
    });

    const surfaceHost = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    if (surfaceHost && typeof surfaceHost.stations === 'function') {
      const contributed = surfaceHost.stations();
      if (Array.isArray(contributed)) stations.push(...contributed);
    }
    return stations;
  }

  // Every station on this workspace's map, whatever its source. Keyed lookups
  // (position, dispatch) go through here so a workspace station behaves exactly
  // like an HQ one without duplicating the rendering plumbing. Memory is in
  // every workspace and comes last: default slots follow this order, so
  // appending it leaves every existing building where it was.
  mapStationRegistry() {
    const memory = this.memoryStation();
    const notes = this.workspaceNotesStation();
    return [
      ...(this.isPersonalHQ() ? this.hqStationRegistry() : []),
      ...this.workspaceStationRegistry(),
      ...(memory ? [memory] : []),
      // Appended after Memory for the same reason; it stands by Email through
      // its own default position.
      ...(this.isPersonalHQ() ? [this.notesStation()] : []),
      // The workspace's own notes and files, after Memory, so Memory keeps
      // its spot.
      ...(notes ? [notes, this.storedFilesStation()] : []),
      // Linked folders come last, so none of the buildings above moves.
      ...this.folderStations(),
      // Contacts is newer than all of them and stands in every older HQ
      // without being added, so it comes after even the folders.
      ...(this.isPersonalHQ() ? [this.contactsStationEntry()] : [])
    ];
  }

  // The stations the lists name: a linked folder is a building on the map,
  // but its list is the Files tab.
  listedStationRegistry() {
    return this.visibleStationRegistry().filter(entry => !isFolderStationKey(entry.key));
  }

  // Only the sign changed. Keep the actual map (its focus, scroll and any
  // in-progress drag) mounted. Never restart Files while a check finishes.
  updateDesktopStation(dir) {
    if (!this.active || !dir?.desktop || !['map', 'details'].includes(this.viewMode)) return;
    const key = folderStationKey(dir.id);
    const find = () =>
      Array.from(this.container.querySelectorAll('[data-cmd-hq-station]')).find(
        node => node.dataset.cmdHqStation === key && node.getClientRects().length
      );
    const building = find();
    const sign = building?.querySelector('.ws-cmd-map-hq-station-state');
    if (!sign) {
      // The station list and Flow use their own wording and layout.
      this.refresh();
      return find();
    }
    const state = folderStationState(dir);
    sign.textContent = state.sign;
    building.setAttribute('aria-label', state.accessibleName);
    building.classList.toggle('is-attention', state.tone === 'attention');
    return building;
  }

  // Each folder linked to this workspace as a building, the anchored folder
  // first, four at most, the rest behind "More folders" (PRD section C).
  // Drawn only from a successful read of the workspace's folders.
  folderStations() {
    const page = this.page || {};
    const anchorId = anchorFolder(page.workspace)?.id || '';
    const { shown, more } = folderBuildings({
      directories: page.directories,
      loaded: page.directoriesLoaded === true && !page.directoriesLoadFailed,
      anchorId
    });
    const stations = shown.map((dir, index) => {
      const anchored = dir.id === anchorId;
      const mailroom = dir.downloads && !dir.missing;
      const spot = folderStationPosition(index);
      return {
        key: folderStationKey(dir.id),
        label: dir.name || this.folderDisplayName(dir.path),
        icon: mailroom ? 'bi-mailbox' : 'bi-folder2',
        visualVariant: 'folder',
        defaultX: spot.x,
        defaultY: spot.y,
        // While its lead looks, or its report waits, the building says so
        // (link-folder-look PRD 16, 17). A folder nobody looked at, in a
        // workspace with a lead, is signed Look around (hire-starts-look).
        state: () =>
          mailroom
            ? mailroomStation(page.linkedLooks?.downloads?.get(dir.id), anchored)
            : folderStationState(dir, {
                anchored,
                look: this.folderLookSign(dir.id),
                lookAround: this.lookAroundOffered(dir.id),
                lookAroundError: this.lookAroundErrors?.[dir.id] || ''
              }),
        // A folder that is away offers Relink, the action it already has. It
        // disables its trigger while the picker is open, so focus is put back
        // on the building (found again: the map may have repainted). A report
        // that waits opens over the map; a folder signed Look around starts
        // the look; otherwise Files opens at the folder.
        action: trigger => {
          if (dir.missing) return void this.relinkFolderBuilding(dir.id, trigger);
          if (dir.desktop) {
            return openDesktopWorkbench({
              workspace: this.workspaceId(),
              dir,
              face: page
                .commanderFacePresentation?.(this.commanderName())
                ?.markup?.('desktop-manager'),
              files: () => this.openFilesAtFolder(dir.id),
              report: stationOpensLinkedReport(
                this.linkedLookFor(dir.id),
                page.linkedLooks?.downloads
              )
                ? () => page.openLinkedReport(dir.id, trigger)
                : null,
              back: (status, leave) => {
                const current = page.directories?.find(item => item.id === dir.id);
                if (!this.active) return;
                if (current?.desktop && status !== 'Checking…') current.desktopStatus = status;
                if (leave) return leave();
                (this.updateDesktopStation(current) || trigger)?.focus({ preventScroll: true });
              }
            });
          }
          if (mailroom) {
            const workspaceId = this.workspaceId();
            const opener = () =>
              trigger?.isConnected
                ? trigger
                : Array.from(
                    this.container?.querySelectorAll?.('[data-cmd-hq-station]') || []
                  ).find(
                    node => node.getAttribute('data-cmd-hq-station') === folderStationKey(dir.id)
                  );
            return openMailroom({
              workspaceId,
              link: dir.id,
              slug: page.workspaceSlug || page.workspace?.folder_slug,
              anchored,
              opener,
              answers: page.linkedLooks?.downloads,
              openFiles: () => this.openFilesAtFolder(dir.id),
              report: this.linkedLookFor(dir.id)
                ? button => page.openLinkedReport(dir.id, button)
                : null
            });
          }
          if (stationOpensLinkedReport(this.linkedLookFor(dir.id), page.linkedLooks?.downloads))
            return void this.page?.openLinkedReport?.(dir.id, trigger);
          if (this.lookAroundOffered(dir.id)) return void this.lookAroundFolder(dir.id, trigger);
          return this.openFilesAtFolder(dir.id);
        }
      };
    });
    if (more) {
      const spot = folderStationPosition(shown.length);
      const drawn = new Set(shown.map(dir => dir.id));
      // A report waiting on a folder behind "More folders" is signed here.
      const waiting = () =>
        this.linkedLookViews().some(
          view => !drawn.has(view.link) && linkedLookWords(view)?.waiting
        );
      stations.push({
        key: MORE_FOLDERS_KEY,
        label: 'More folders',
        icon: 'bi-folder2',
        visualVariant: 'folder',
        defaultX: spot.x,
        defaultY: spot.y,
        state: () =>
          waiting()
            ? {
                sign: 'Report ready',
                value: `${more} more linked folder${more === 1 ? '' : 's'} · Report ready`,
                tone: 'attention'
              }
            : {
                sign: `${more} more`,
                value: `${more} more linked folder${more === 1 ? '' : 's'}`
              },
        action: () => this.openFilesAtFolders()
      });
    }
    return stations;
  }

  async relinkFolderBuilding(dirId, trigger) {
    await this.page?.promptRelinkDirectory?.(dirId, 'reference', trigger);
    const key = folderStationKey(dirId);
    const building = Array.from(
      this.container?.querySelectorAll?.('[data-cmd-hq-station]') || []
    ).find(node => node.getAttribute('data-cmd-hq-station') === key);
    building?.focus?.({ preventScroll: true });
  }

  openFilesAtFolder(dirId, suggestIn) {
    this.setCommandViewMode('files');
    if (suggestIn === undefined) this.filesView?.revealLinked(dirId);
    else void this.filesView?.suggestAskingDownloads(dirId, suggestIn);
  }

  openCollectionFolder({ link, stamp, name }) {
    this.setCommandViewMode('files');
    this.filesView?.revealLinked(link, stamp, name);
  }

  openFilesAtFolders() {
    this.setCommandViewMode('files');
    this.filesView?.revealLinkedFolders();
  }

  visibleStationRegistry() {
    const registry = this.mapStationRegistry();
    return this.isPersonalHQ()
      ? visibleHQStations(registry, builtHQStations(this.page?.workspace))
      : registry;
  }

  // Dispatches a click on a station button to its registry action. A station
  // may answer the map itself differently (`mapAction`): only a Free building
  // or a Flow node passes `surface: 'map'`; the rail, cards, greeting and
  // links keep the station's ordinary action.
  runHQStationAction(stationKey, trigger, { surface = '' } = {}) {
    const station = this.mapStationRegistry().find(entry => entry.key === stationKey);
    if (!station) return;
    const action =
      surface === 'map' && typeof station.mapAction === 'function'
        ? station.mapAction
        : station.action;
    if (typeof action === 'function') action(trigger);
  }

  // Whether a clicked station element is one of the map's own buildings: a
  // Free station or a Flow node, never a row or link that happens to sit in
  // the map shell.
  isMapStationTrigger(element) {
    const classes = element && element.classList;
    if (!classes || typeof classes.contains !== 'function') return false;
    return classes.contains('ws-cmd-map-hq-station') || classes.contains('ws-cmd-flow-node');
  }

  // --- Memory station (PRD memory-station) ----------------------------------
  // Every workspace's MEMORY.md, as a building: its badge reads the memory's
  // state and its panel is the memory manager. It needs no capability,
  // template, folder or agent; only a workspace whose memory cannot be read at
  // all (the endpoint answers 404) has none (FR1).
  memoryStation() {
    const data = this.memoryStationData();
    if (!data.workspaceID || data.status === 'absent') return null;
    return {
      key: MEMORY_STATION,
      label: HQ_LABELS.memory,
      icon: 'bi-journal-bookmark',
      visualVariant: 'archive',
      state: () => this.memoryStationState(),
      action: trigger => this.openMemoryPanel(trigger),
      // The building behind the panel still says what it said before the
      // panel opened ("+3 new"): repaint it from what was just seen, then
      // re-read (FR6).
      onPanelClosed: () => {
        if (this.active) this.render();
        this.requestMemoryStationData(true);
        this.requestHQReviewQueue(true);
      }
    };
  }

  // --- Notes station (retire-workspace-resources) ----------------------------
  // This workspace's own notes as a building: its badge is their count and its
  // panel, over the map, is the Files tab's Notes row (New note, Edit, picking
  // several to copy or delete). Not in the Personal HQ, whose Notes station is
  // My Notes, nor on a group map, which draws its member workspaces.
  workspaceNotesStation() {
    if (this.isPersonalHQ() || this.isGroupWorkspace() || !this.workspaceId()) return null;
    return {
      key: WORKSPACE_NOTES_STATION,
      label: 'Notes',
      icon: 'bi-journal-text',
      visualVariant: 'notebook',
      state: () => notesStationState(this.workspaceNotesSnapshot()),
      action: trigger => this.openWorkspaceNotes(trigger)
    };
  }

  // Whether Files lists this Home's songs first (home-songs-first): its Files
  // view decides from the marks once read, and the page's own word holds
  // until then. Its other sections are then "Other folders" and "Home files
  // and notes", and every door to them names them so.
  filesSongsFirst() {
    const decided = this.filesView?.songsFirst?.();
    return typeof decided === 'boolean' ? decided : !!this.fileTreeHome;
  }

  // The files Ori keeps for this workspace, as a building beside Notes:
  // pressing it opens Files at Stored in Ori, where Add files is (on a Home
  // that lists its songs first, at Home files and notes).
  storedFilesStation() {
    const page = this.page || {};
    return {
      key: STORED_FILES_STATION,
      label: this.filesSongsFirst() ? HOME_FILES : 'Stored in Ori',
      icon: 'bi-archive',
      visualVariant: 'folder',
      state: () =>
        storedFilesState({
          loaded: page.filesLoaded === true,
          failed: page.filesLoadFailed === true,
          count: this.fileRowData().length
        }),
      action: () => {
        this.setCommandViewMode('files');
        this.filesView?.revealStoredFiles();
      }
    };
  }

  workspaceNotesSnapshot() {
    return notesSnapshot(this.page, String(this.page?.workspaceId || this.workspaceId()));
  }

  // Built once and kept, like the HQ's note inventory: live DOM whose picks
  // and focus survive a map repaint behind it.
  ensureWorkspaceNotes() {
    if (this._workspaceNotes) return this._workspaceNotes;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const page = () => this.page;
    const returnTo = trigger => {
      this._notesChildOpener = trigger || null;
    };
    this._workspaceNotes = new WorkspaceNotesPanel({
      doc: document,
      doors: {
        snapshot: () => this.workspaceNotesSnapshot(),
        newNote: trigger => {
          returnTo(trigger);
          page()?.showNoteModal?.();
        },
        editNote: (id, trigger) => {
          returnTo(trigger);
          page()?.editNote?.(id);
        },
        copyNotes: async ids => {
          if (page()) page().selectedNoteIds = new Set(ids.map(String));
          await page()?.copySelectedNotesToClipboard?.();
        },
        // The page's own confirmation names how many ("Delete 2 notes?").
        deleteNotes: async ids => {
          if (page()) page().selectedNoteIds = new Set(ids.map(String));
          await page()?.deleteSelectedNotes?.();
        },
        retry: () => void page()?.loadNotes?.(),
        openInFiles: () => {
          this.closeStatModal({ coordinated: false });
          this.setCommandViewMode('files');
          this.filesView?.revealNotes();
        }
      }
    });
    this.watchNotesChildren();
    // The editor saves while the panel waits hidden behind it, and a hidden
    // panel is not repainted with the Map: redraw whenever the page re-reads
    // its notes.
    this.page?.onNotesLoaded?.(() => this._workspaceNotes?.render());
    return this._workspaceNotes;
  }

  openWorkspaceNotes(trigger) {
    const view = this.ensureWorkspaceNotes();
    if (!view) return;
    view.open();
    this.openStatModal(
      WORKSPACE_NOTES_STATION,
      this.stationOpener(WORKSPACE_NOTES_STATION, trigger)
    );
  }

  mountWorkspaceNotes(panel) {
    const view = this._workspaceNotes;
    const root = view?.ensureRoot();
    if (!root) {
      panel.innerHTML = this.modalEmptyHTML('Notes are unavailable on this page.');
      return;
    }
    if (root.parentNode !== panel) {
      panel.innerHTML = '';
      panel.appendChild(root);
    }
    // The page re-read its notes (a save, a delete, a retry): draw them again.
    view.render();
  }

  // The note editor is the page's Bootstrap dialog, which does not register
  // with the overlay coordinator. One that opens over the Notes panel becomes
  // its child: the panel waits behind it, Escape stays with the editor, and
  // closing it gives focus back to the control that opened it.
  watchNotesChildren() {
    if (this._notesChildWatch || typeof document?.addEventListener !== 'function') return;
    this._notesChildWatch = true;
    const coordinator = workspaceOverlayCoordinator();
    const key = child => 'workspace-notes-child:' + (child?.id || 'dialog');
    document.addEventListener('show.bs.modal', event => {
      const child = event.target;
      if (this.statModalSection !== WORKSPACE_NOTES_STATION) return;
      if (!child?.classList?.contains('modal')) return;
      coordinator.open({
        id: key(child),
        kind: 'modal',
        container: child,
        canEscape: () => false,
        trigger: null,
        onClose: info => {
          child.style.visibility = info.reason === 'suspended' ? 'hidden' : '';
          child.inert = info.reason === 'suspended';
        },
        onResume: () => {
          child.style.visibility = '';
          child.inert = false;
        }
      });
    });
    document.addEventListener('hidden.bs.modal', event => {
      const id = key(event.target);
      if (!coordinator.openIds().includes(id)) return;
      coordinator.close(id);
      // What the editor saved, drawn before focus goes back into the list.
      this._workspaceNotes?.render();
      const opener = this._notesChildOpener;
      this._notesChildOpener = null;
      const again = opener?.getAttribute?.('data-note-edit')
        ? [...(this._workspaceNotes?.list?.querySelectorAll('[data-note-edit]') || [])].find(
            node => node.getAttribute('data-note-edit') === opener.getAttribute('data-note-edit')
          )
        : null;
      const target = again || (opener?.isConnected ? opener : this._workspaceNotes?.newButton);
      target?.focus?.({ preventScroll: true });
    });
  }

  // The badge's data, cached per workspace like the Daily Brief's so a
  // workspace switch never shows another workspace's memory. status is
  // 'idle' | 'loading' | 'ready' | 'error' | 'absent' (the endpoint answered
  // 404: this workspace has no Memory station).
  memoryStationData() {
    const workspaceID = this.workspaceId();
    if (!this._memoryStation || this._memoryStation.workspaceID !== workspaceID) {
      this._memoryStation = { workspaceID, status: 'idle', summary: null };
    }
    return this._memoryStation;
  }

  // The station's state function: the first render on an active view asks
  // for the data (the review queue only in the Personal HQ, and only once).
  memoryStationState() {
    const data = this.memoryStationData();
    if (data.status === 'idle' && this.active) this.requestMemoryStationData();
    if (this.active) this.requestHQReviewQueue();
    return this.memoryStationBadge();
  }

  memoryStationBadge() {
    const data = this.memoryStationData();
    const personalHQ = this.isPersonalHQ();
    return memoryBadgeState({
      status: data.status,
      summary: data.summary,
      baseline: readMemoryStationBaseline(this.railStorage(), data.workspaceID),
      reviewCount: personalHQ ? this.hqReviewQueueData().count : 0,
      personalHQ
    });
  }

  // In the Personal HQ, the Memory station also says when proposals from
  // other workspaces wait for review (FR29). The count is the Profile's own
  // review queue (groupReviewedKnowledge), so the two can never disagree.
  hqReviewQueueData() {
    const workspaceID = this.workspaceId();
    if (!this._hqReviewQueue || this._hqReviewQueue.workspaceID !== workspaceID) {
      this._hqReviewQueue = { workspaceID, status: 'idle', count: 0 };
    }
    return this._hqReviewQueue;
  }

  // Read once per activation and again when the Memory panel closes; only the
  // Personal HQ asks. No assistant or HQ (503) or a failed read means no
  // review state: the rest of the badge stands.
  requestHQReviewQueue(force = false) {
    if (!this.isPersonalHQ()) return;
    const data = this.hqReviewQueueData();
    if (!data.workspaceID) return;
    if (!force && data.status !== 'idle') return;
    if (typeof fetch !== 'function') return;
    if (data.status === 'idle') data.status = 'loading';
    const requestID = (this._hqReviewQueueRequestID || 0) + 1;
    this._hqReviewQueueRequestID = requestID;
    const workspaceID = data.workspaceID;
    const settle = count => {
      if (this._hqReviewQueueRequestID !== requestID) return;
      const latest = this.hqReviewQueueData();
      if (latest.workspaceID !== workspaceID) return;
      const before = this.memoryStationSignature();
      latest.status = 'ready';
      latest.count = count;
      this.shareReviewQueueWithPanel();
      if (this.memoryStationSignature() !== before) this.refreshMemoryStationSurface();
    };
    this.stationJSON('/api/personal-assistant/knowledge', true)
      .then(payload => settle(payload ? groupReviewedKnowledge(payload.items).queue.length : 0))
      .catch(() => settle(0));
  }

  // The panel links the waiting proposals above its sections.
  shareReviewQueueWithPanel() {
    const manager = this.page && this.page.memoryManager;
    if (!manager || typeof manager.setReviewQueue !== 'function') return;
    manager.setReviewQueue(this.isPersonalHQ() ? this.hqReviewQueueData().count : 0);
  }

  // One GET of the workspace's memory (FR6). It is asked for when the station
  // first renders on an active view, again when the panel closes and when a
  // task finishes, and never on a timer. A forced request supersedes one in
  // flight; a response for another workspace or an older request is dropped.
  // A failed read degrades the badge and never breaks the map.
  requestMemoryStationData(force = false) {
    const data = this.memoryStationData();
    if (!data.workspaceID || data.status === 'absent') return;
    if (!force && data.status !== 'idle' && data.status !== 'error') return;
    if (typeof fetch !== 'function') {
      data.status = 'error';
      return;
    }
    if (data.status !== 'ready') data.status = 'loading';
    const requestID = (this._memoryStationRequestID || 0) + 1;
    this._memoryStationRequestID = requestID;
    const workspaceID = data.workspaceID;
    const settle = apply => {
      if (this._memoryStationRequestID !== requestID) return;
      const latest = this.memoryStationData();
      if (latest.workspaceID !== workspaceID) return;
      const before = this.memoryStationSignature();
      apply(latest);
      if (this.memoryStationSignature() !== before) this.refreshMemoryStationSurface();
    };
    this.stationJSON('/api/workspaces/' + encodeURIComponent(workspaceID) + '/memory')
      .then(payload =>
        settle(latest => {
          latest.status = 'ready';
          latest.summary = memoryStationSummary(payload);
          this.paintRuleSuggestionCount(latest.summary.suggested);
        })
      )
      .catch(error =>
        settle(latest => {
          // A managed HQ keeps a building the user placed even if its resource
          // is missing. Ordinary and legacy workspaces retain their 404 policy.
          const managed = this.isPersonalHQ() && builtHQStations(this.page?.workspace) !== null;
          latest.status = !managed && error?.status === 404 ? 'absent' : 'error';
        })
      );
  }

  // What the station shows, so a settled request repaints only on a change.
  memoryStationSignature() {
    const data = this.memoryStationData();
    if (data.status === 'absent') return 'absent';
    const state = this.memoryStationBadge();
    return [state.value, state.description, state.tone].join('|');
  }

  refreshMemoryStationSurface() {
    // An open Memory panel owns the screen; the building repaints when it closes.
    if (this.memoryPanelOpen()) return;
    if (this.active) this.render();
  }

  memoryPanelOpen() {
    return (
      this.statModalSection === MEMORY_STATION &&
      Boolean(this.statModalEl) &&
      !this.statModalEl.hidden
    );
  }

  // A finished task may have written memory; the badge re-reads (FR6).
  noteMemoryStationActivity(event) {
    const type = String((event && event.type) || '');
    if (type === 'task.completed' || type === 'task.failed') this.requestMemoryStationData(true);
  }

  // The memory manager reports every authoritative payload it receives (a
  // load, an add, an edit, a delete). That is the freshest source for the
  // badge, and while the panel is open it is also what the user has seen.
  noteMemoryStationPayload(payload) {
    const data = this.memoryStationData();
    if (!data.workspaceID) return;
    const before = this.memoryStationSignature();
    data.status = 'ready';
    data.summary = memoryStationSummary(payload);
    this.paintRuleSuggestionCount(data.summary.suggested);
    if (this.memoryPanelOpen()) {
      writeMemoryStationBaseline(this.railStorage(), data.workspaceID, data.summary);
      this.paintMemoryPanelCount();
      return;
    }
    if (this.memoryStationSignature() !== before) this.refreshMemoryStationSurface();
  }

  paintRuleSuggestionCount(count) {
    const badge = document.getElementById('workspace-detail-rule-suggestion-count');
    if (badge) badge.textContent = count ? ` · ${count} suggested` : '';
  }

  // The open panel's count chip follows the payload without a repaint.
  paintMemoryPanelCount() {
    const chip = this.statModalEl && this.statModalEl.querySelector('.ws-cmd-modal-count');
    if (chip) chip.textContent = String(this.statModalCount(MEMORY_STATION));
  }

  // The manager belongs to the page; the station listens to it.
  ensureMemoryManagerHook() {
    const manager = this.page && this.page.memoryManager;
    if (!manager) return;
    if (!this._memoryPayloadHook) {
      this._memoryPayloadHook = payload => this.noteMemoryStationPayload(payload);
    }
    manager.onPayload = this._memoryPayloadHook;
  }

  // Opening the panel is "looking": the current count becomes the baseline
  // behind "+K new" (FR7).
  openMemoryPanel(trigger) {
    const data = this.memoryStationData();
    if (data.summary) {
      writeMemoryStationBaseline(this.railStorage(), data.workspaceID, data.summary);
    }
    this.ensureMemoryManagerHook();
    this.shareReviewQueueWithPanel();
    this.openStatModal(MEMORY_STATION, this.stationOpener(MEMORY_STATION, trigger));
  }

  // "Stations" rail panel for Details mode (FR14): one row per registry entry
  // (label + live state meta from the same state fn as the map structure).
  // Rows carry data-cmd-hq-station so the rail click delegation dispatches
  // through runHQStationAction — the same registry action() as the map
  // surface. Every loaded workspace has at least its Memory station; one with
  // no station at all renders nothing.
  renderStationsRailPanel() {
    const registry = this.listedStationRegistry();
    if (!registry.length) return '';
    return this.railPanelHTML({
      key: 'stations',
      title: 'Stations',
      count: registry.length,
      className: 'is-hq-stations',
      body: () =>
        registry
          .map(station => {
            const state = (station.state && station.state()) || {};
            return (
              '<button type="button" class="ws-cmd-rail-item" data-cmd-hq-station="' +
              escapeHtml(station.key) +
              '" aria-label="' +
              escapeHtml(station.label) +
              ' station, ' +
              escapeHtml(state.description || '') +
              '"><span class="ws-cmd-rail-t">' +
              escapeHtml(station.label) +
              '</span><span class="ws-cmd-rail-m">' +
              escapeHtml(state.value || '') +
              '</span></button>'
            );
          })
          .join('')
    });
  }

  // --- Station drag-to-place (group 3) --------------------------------------
  // Pure drag math, kept as methods so they are directly unit-testable.

  // Whether pointer travel (dx,dy) from the press origin is far enough to
  // count as a drag rather than a click (FR9).
  stationDragExceedsThreshold(dx, dy) {
    return Math.hypot(Number(dx) || 0, Number(dy) || 0) > STATION_DRAG_THRESHOLD_PX;
  }

  // Convert a client point to a fractional (0–1) coordinate inside a field
  // rect, clamped so a drop can never land a station off-field (FR10/FR11).
  stationPointToFraction(clientX, clientY, rect) {
    if (!rect || !rect.width || !rect.height) return { x: 0, y: 0 };
    return {
      x: clampFraction((clientX - rect.left) / rect.width),
      y: clampFraction((clientY - rect.top) / rect.height)
    };
  }

  // Pointer-event drag on the HQ station structures (FR9–FR11). Bound once per
  // map render on the map shell root; the per-gesture move/up listeners live
  // on window so a fast drag that outruns the element still tracks. No
  // render() runs during an active drag — the drop path persists then
  // re-renders (see persistStationPosition + the render() guard).
  bindStationDrag(root) {
    root.addEventListener('pointerdown', event => {
      if (event.button != null && event.button !== 0) return;
      const el = event.target.closest('[data-cmd-hq-station]');
      if (!el || !root.contains(el)) return;
      // On a narrow ordinary map the buildings stand in rows under the
      // commander's card (CSS); a dragged spot applies on wider screens, so
      // a press there is only a press.
      if (stationsStandInRows(el)) return;
      // Fresh interaction: clear any stale click-suppression from a prior drag.
      this._suppressStationClick = false;
      const drag = {
        key: el.getAttribute('data-cmd-hq-station'),
        el,
        startX: event.clientX,
        startY: event.clientY,
        pointerId: event.pointerId,
        moved: false,
        lastFraction: null
      };
      this._stationDrag = drag;

      const onMove = moveEvent => this.handleStationPointerMove(moveEvent);
      const onUp = upEvent => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
        this.handleStationPointerUp(upEvent);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  handleStationPointerMove(event) {
    const drag = this._stationDrag;
    if (!drag) return;
    if (!drag.moved) {
      if (
        !this.stationDragExceedsThreshold(event.clientX - drag.startX, event.clientY - drag.startY)
      ) {
        return;
      }
      // Cross the threshold once: enter drag mode. The .is-dragging class is a
      // static style swap (raised z-index, grabbing cursor, lift shadow) so it
      // is already prefers-reduced-motion safe.
      drag.moved = true;
      this._stationDragActive = true;
      drag.el.classList.add('is-dragging');
      try {
        drag.el.setPointerCapture(drag.pointerId);
      } catch (_err) {
        /* capture is best-effort */
      }
    }
    const world = this.container && this.container.querySelector('.ws-cmd-map-world');
    if (!world || typeof world.getBoundingClientRect !== 'function') return;
    const frac = this.stationPointToFraction(
      event.clientX,
      event.clientY,
      world.getBoundingClientRect()
    );
    drag.lastFraction = frac;
    // Move the structure directly via its custom props — no re-render.
    drag.el.style.setProperty('--station-x', (frac.x * 100).toFixed(2) + '%');
    drag.el.style.setProperty('--station-y', (frac.y * 100).toFixed(2) + '%');
  }

  handleStationPointerUp(event) {
    const drag = this._stationDrag;
    this._stationDrag = null;
    if (!drag) return;
    if (!drag.moved) {
      // Under-threshold press: not a drag — let the click handler open the
      // station's action (FR9).
      return;
    }
    this._stationDragActive = false;
    // Suppress the click the browser dispatches after this pointerup so the
    // gesture never fires the station action (FR9).
    this._suppressStationClick = true;
    drag.el.classList.remove('is-dragging');
    try {
      drag.el.releasePointerCapture(drag.pointerId);
    } catch (_err) {
      /* capture may already be gone */
    }
    if (event && event.type === 'pointercancel') {
      // Interrupted mid-drag: discard the in-progress move and restore the
      // committed position by re-rendering.
      this.render();
      return;
    }
    if (!drag.lastFraction) {
      this.render();
      return;
    }
    this.persistStationPosition(drag.key, drag.lastFraction);
  }

  // Optimistically commit a station's new position to the local model and
  // re-render, then persist it through the scoped station-layout endpoint. A
  // failed save keeps the session-local position and warns (FR10).
  async persistStationPosition(key, fraction) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const ws = (page && page.workspace) || null;
    if (!ws) {
      this.render();
      return;
    }
    const workspaceId = ws.id || (page && page.workspaceId) || '';
    if (!ws.layout) ws.layout = {};
    if (!ws.layout.station_positions) ws.layout.station_positions = {};
    ws.layout.station_positions[key] = { x: fraction.x, y: fraction.y };
    // Re-render now that the model carries the new position (this also clears
    // the drag-active guard's effect for subsequent renders).
    this.render();

    try {
      const resp = await fetch('/api/orchestration/workspace/station-layout', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workspace_id: workspaceId,
          station_positions: ws.layout.station_positions
        })
      });
      if (!resp || !resp.ok) {
        throw new Error('station-layout save failed: ' + (resp ? resp.status : 'no response'));
      }
    } catch (_err) {
      if (typeof window !== 'undefined' && window.Toast) {
        window.Toast.error('Could not save station position; it will reset on reload.');
      }
    }
  }

  // A single agent "unit" card. `commandNode` renders the entry agent as the
  // larger, role-framed command node (FR66-67, FR70); otherwise a standard
  // specialist card. Runtime tone classes (working/waiting/needs-input/done)
  // apply identically to both, so status color never depends on role (FR40).
  renderMapAgentUnit(agent, index, commandNode) {
    const selected = agent.key === this.selectedAgentKey;
    const destination = agent.destination || 'hub';
    const statusLabel = agent.status?.label || 'Idle';
    const commanderLbl = agent.entry
      ? this.commanderLabel(agent.profile && agent.profile.role)
      : '';
    // Station title (design consideration): pair role with the workspace it's
    // stationed in, e.g. "Commander · Production" — this is how
    // domain-specialized identity is displayed without existing in the catalog.
    const wsName = String(
      (this.page && this.page.workspace && this.page.workspace.name) || ''
    ).trim();
    const stationTitle = commanderLbl && wsName ? commanderLbl + ' · ' + wsName : commanderLbl;
    const entryBadge =
      agent.entry && !commandNode
        ? '<span class="ws-cmd-map-entry-badge" title="' +
          escapeHtml(stationTitle) +
          '"><i class="bi bi-star-fill" aria-hidden="true"></i><span>' +
          escapeHtml(commanderLbl) +
          '</span></span>'
        : '';
    const roleLine = commandNode
      ? '<span class="ws-cmd-map-command-role" title="' +
        escapeHtml(stationTitle) +
        '">' +
        escapeHtml(commanderLbl) +
        '</span>'
      : '';
    const orchestrationCopy =
      commandNode && this._commandNodeOrchestrationCopy
        ? '<span class="ws-cmd-map-command-copy">' +
          escapeHtml(this._commandNodeOrchestrationCopy) +
          '</span>'
        : '';
    const accessibleName =
      'Select ' +
      escapeHtml(agent.name) +
      ', ' +
      (agent.entry ? escapeHtml(stationTitle) + '. ' : '') +
      (commandNode && this._commandNodeOrchestrationCopy
        ? escapeHtml(this._commandNodeOrchestrationCopy) + '. '
        : '') +
      escapeHtml(statusLabel);
    return (
      '<button type="button" class="ws-cmd-map-agent ' +
      escapeHtml(agent.tone) +
      (selected ? ' is-selected' : '') +
      (commandNode ? ' is-command-node' : '') +
      ' toward-' +
      escapeHtml(destination) +
      '" data-cmd-map-select-agent="' +
      escapeHtml(agent.encodedName) +
      '" data-agent-key="' +
      escapeHtml(agent.key) +
      '" style="--agent-map-index:' +
      index +
      '" aria-pressed="' +
      (selected ? 'true' : 'false') +
      '" aria-label="' +
      accessibleName +
      '">' +
      '<span class="ws-cmd-map-agent-path" aria-hidden="true"></span>' +
      '<span class="ws-cmd-map-agent-status" aria-hidden="true" title="' +
      escapeHtml(statusLabel) +
      '"><span class="ws-cmd-led ' +
      escapeHtml(agent.tone) +
      '"></span></span>' +
      entryBadge +
      this.agentCharacterHTML(agent, 'roster') +
      roleLine +
      '<span class="ws-cmd-map-agent-copy"><strong>' +
      escapeHtml(agent.name) +
      '</strong><span>' +
      escapeHtml(agent.role?.label || 'Agent') +
      '</span><em>' +
      escapeHtml(statusLabel) +
      '</em></span>' +
      orchestrationCopy +
      '</button>'
    );
  }

  // Specialist count for the command node's orchestration copy: the current
  // roster excluding the entry agent, unassigned placeholders, and duplicate
  // records — agentGroups() already dedupes and drops unassigned (FR69).
  commandNodeOrchestrationCopy(specialistCount) {
    if (specialistCount <= 0) return 'Works directly on assigned tickets';
    return (
      'Routes work to ' + specialistCount + ' specialist agent' + (specialistCount === 1 ? '' : 's')
    );
  }

  // The repair card that stands in the Commander's place when there is none.
  renderMapCommandRepair() {
    // The HQ map names the slot "lead" (PRD 767 FR18).
    const role = this.isPersonalHQ() ? HQ_LABELS.lead.toLowerCase() : 'Commander';
    return (
      '<div class="ws-cmd-map-command-repair">' +
      '<strong>No ' +
      escapeHtml(role) +
      '</strong>' +
      '<span>Chats, routing, and ticket orchestration need a ' +
      escapeHtml(role) +
      '.</span>' +
      '<button type="button" class="ws-cmd-agent-action' +
      this.secondaryActionClass() +
      '" data-cmd-add-agent>Hire a ' +
      escapeHtml(role) +
      '</button>' +
      '</div>'
    );
  }

  renderMapAgentUnits(agents) {
    if (!agents.length) {
      return (
        '<div class="ws-cmd-map-empty is-agent-empty">' + this.emptyRosterHireHTML() + '</div>'
      );
    }

    const entry = agents.find(a => a.entry);
    const specialists = agents.filter(a => a !== entry);

    // No valid entry agent: show a repair state at the command position rather
    // than promoting an arbitrary specialist visually (FR77). Backend routing
    // and assignment rules are untouched (FR78) — this is presentation only.
    if (!entry) {
      return (
        this.renderMapCommandRepair() +
        '<div class="ws-cmd-map-agent-field">' +
        specialists.map((agent, index) => this.renderMapAgentUnit(agent, index, false)).join('') +
        '</div>'
      );
    }

    this._commandNodeOrchestrationCopy = this.commandNodeOrchestrationCopy(specialists.length);
    return (
      '<div class="ws-cmd-map-command-row">' +
      this.renderMapAgentUnit(entry, 0, true) +
      '</div>' +
      '<div class="ws-cmd-map-agent-field">' +
      specialists.map((agent, index) => this.renderMapAgentUnit(agent, index, false)).join('') +
      '</div>'
    );
  }

  renderMapGrounds(agents) {
    const stations = this.visibleStationRegistry();
    const { rows, below, positions } = groundsLayout(
      stations,
      this.page?.workspace?.layout?.station_positions,
      builtHQStations(this.page?.workspace)
    );
    const hq =
      typeof window === 'undefined'
        ? ''
        : window.OriWorkspaceBuildingArt?.svgForVariant('hq', { context: 'station' });
    const lead = agents.find(agent => agent.entry);
    const team = agents.filter(agent => agent !== lead);
    return (
      '<section class="ws-cmd-map-world ws-cmd-grounds" data-map-zone="agents" aria-label="HQ grounds" style="--grounds-rows:' +
      rows +
      (below ? ';--grounds-below:1' : '') +
      '">' +
      '<div class="ws-cmd-grounds-court">' +
      (hq || '') +
      '<strong>HQ</strong>' +
      (lead
        ? '<button type="button" class="ws-cmd-grounds-lead" data-cmd-map-select-agent="' +
          escapeHtml(lead.encodedName) +
          '" data-agent-key="' +
          escapeHtml(lead.key) +
          '" aria-pressed="' +
          (lead.key === this.selectedAgentKey) +
          '">' +
          this.agentCharacterHTML(lead, 'map') +
          '<span><small>Lead</small>' +
          escapeHtml(lead.name) +
          '</span></button>'
        : '<button type="button" class="ws-cmd-grounds-lead" data-cmd-add-agent>Hire a lead</button>') +
      '</div>' +
      this.renderMapHQStations(stations, positions) +
      '</section>' +
      (team.length
        ? '<div class="ws-cmd-map-agent-field ws-cmd-grounds-team">' +
          team.map((agent, i) => this.renderMapAgentUnit(agent, i, false)).join('') +
          '</div>'
        : '')
    );
  }

  renderMapAgentsZone(agents) {
    if (this.isPersonalHQ() && !this.isGroupWorkspace()) return this.renderMapGrounds(agents);
    return (
      '<section class="ws-cmd-map-world" data-map-zone="agents" aria-label="Agent units">' +
      '<div class="ws-cmd-map-floor" aria-hidden="true"></div>' +
      this.renderMapAgentUnits(agents) +
      this.renderMapHQStations() +
      '</section>'
    );
  }

  emptyCapabilityInspectorState() {
    return {
      open: false,
      kind: '',
      bindingId: '',
      name: '',
      agent: '',
      encodedAgent: '',
      activeTab: 'overview',
      status: 'idle',
      data: null,
      error: '',
      assigned: false,
      locked: false,
      originKey: ''
    };
  }

  capabilityOriginKey(kind, bindingId, encodedAgent) {
    return encodeURIComponent(
      [String(kind || ''), String(bindingId || ''), String(encodedAgent || '')].join(':')
    );
  }

  resetCapabilityInspector() {
    this.capabilityInspectorRequestId = Number(this.capabilityInspectorRequestId || 0) + 1;
    this.capabilityInspector = this.emptyCapabilityInspectorState();
    this.pendingCapabilityInspectorFocus = '';
  }

  capabilityInspectorMatches(kind, bindingId, encodedAgent) {
    const inspector = this.capabilityInspector || {};
    return (
      inspector.open === true &&
      inspector.kind === kind &&
      inspector.bindingId === String(bindingId || '') &&
      inspector.encodedAgent === String(encodedAgent || '')
    );
  }

  rememberCapabilityInspectorFocus() {
    if (this.pendingCapabilityInspectorFocus || !this.capabilityInspector?.open) return;
    const activeElement = typeof document === 'undefined' ? null : document.activeElement;
    if (!activeElement || typeof activeElement.closest !== 'function') return;
    const inspector = activeElement.closest('[data-cmd-capability-inspector]');
    if (!inspector) return;
    if (activeElement.closest('[data-cmd-capability-back]')) {
      this.pendingCapabilityInspectorFocus = 'back';
      return;
    }
    const tab = activeElement.closest('[data-cmd-capability-tab]');
    if (tab) {
      this.pendingCapabilityInspectorFocus =
        'tab:' + String(tab.getAttribute('data-cmd-capability-tab') || 'overview');
      return;
    }
    if (activeElement.closest('[data-cmd-capability-retry]')) {
      this.pendingCapabilityInspectorFocus = 'retry';
      return;
    }
    if (activeElement.closest('[data-cmd-capability-start]')) {
      this.pendingCapabilityInspectorFocus = 'start';
    }
  }

  restoreCapabilityInspectorFocus() {
    const targetKey = String(this.pendingCapabilityInspectorFocus || '');
    if (!targetKey || !this.container || typeof this.container.querySelector !== 'function') return;
    this.pendingCapabilityInspectorFocus = '';
    let selector = '';
    if (targetKey === 'back') selector = '[data-cmd-capability-back]';
    else if (targetKey === 'retry') selector = '[data-cmd-capability-retry]';
    else if (targetKey === 'start') selector = '[data-cmd-capability-start]';
    else if (targetKey.startsWith('tab:')) {
      selector = '[data-cmd-capability-tab="' + targetKey.slice(4) + '"]';
    } else if (targetKey.startsWith('origin:')) {
      selector = '[data-cmd-capability-origin="' + targetKey.slice(7) + '"]';
    } else if (targetKey.startsWith('remove:')) {
      selector = '[data-cmd-capability-remove="' + targetKey.slice(7) + '"]';
    } else if (targetKey.startsWith('add:')) {
      selector = '[data-cmd-loadout-add-origin="' + targetKey.slice(4) + '"]';
    }
    const target = selector ? this.container.querySelector(selector) : null;
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch (_error) {
        target.focus();
      }
    }
  }

  // The method name, the CSS class, and the tab key stay "loadout" — they are
  // internal identifiers, and renaming them would churn selectors and saved tab
  // state for no user-visible gain. Only the label a person reads changes
  // (FR-168).
  renderMapAgentLoadout(agent) {
    return (
      '<section class="ws-cmd-rpg-loadout is-editable"><span>Toolbox</span>' +
      this.renderLoadoutEditor(agent) +
      '</section>'
    );
  }

  renderMapAgentModelCard(agent) {
    const page = this.page || {};
    const modelLabel = agent?.model?.empty
      ? 'Model not set'
      : agent?.model?.label || agent?.model?.model || 'Model not set';
    const editable =
      typeof page.agentAllowsModelEditing === 'function' &&
      page.agentAllowsModelEditing(agent?.profile);
    const contents =
      '<span>Model</span><strong translate="no">' +
      escapeHtml(modelLabel) +
      '</strong>' +
      (editable
        ? '<small aria-hidden="true"><i class="bi bi-pencil" aria-hidden="true"></i>' +
          (agent?.model?.empty ? 'Set model' : 'Change') +
          '</small>'
        : '');

    if (!editable) {
      return '<div class="ws-cmd-rpg-class-card">' + contents + '</div>';
    }

    const actionLabel = agent?.model?.empty
      ? 'Set model for ' + agent.name
      : 'Change model for ' + agent.name + '. Current model: ' + modelLabel;
    return (
      '<button type="button" class="ws-cmd-rpg-class-card is-editable" data-cmd-edit-model="' +
      escapeHtml(agent.encodedName) +
      '" aria-label="' +
      escapeHtml(actionLabel) +
      '">' +
      contents +
      '</button>'
    );
  }

  // Interactive Skills + MCP editor shared by the map Unit Sheet and the
  // details-mode Loadout tab, so both surfaces agree on what is editable.
  renderLoadoutEditor(agent) {
    if (!agent) return '';
    const page = this.page || {};
    const enc = agent.encodedName;
    const skills =
      typeof page.getAgentWorkspaceSkillLoadout === 'function'
        ? page.getAgentWorkspaceSkillLoadout(agent.name)
        : [];
    const mcps =
      typeof page.getAgentWorkspaceMCPLoadout === 'function'
        ? page.getAgentWorkspaceMCPLoadout(agent.name)
        : [];
    return (
      '<div class="ws-cmd-loadout-editor">' +
      this.loadoutSectionHTML('skill', 'Skills', skills, enc) +
      this.loadoutSectionHTML('mcp', 'MCP Tools', mcps, enc) +
      (this.loadoutError && !this.loadoutAddOpen
        ? '<p class="ws-cmd-loadout-editor-error" role="alert">' +
          escapeHtml(this.loadoutError) +
          '</p>'
        : '') +
      '</div>'
    );
  }

  loadoutSectionHTML(kind, label, items, encodedAgent) {
    const list = (Array.isArray(items) ? items : []).filter(
      item => item?.locked === true || item?.enabled === true
    );
    const capabilityType = kind === 'mcp' ? 'MCP server' : 'skill';
    const rows = list.length
      ? list
          .map(item => {
            const bindingId = String(item?.bindingId || '');
            const name = String(item?.name || '').trim();
            const originKey = this.capabilityOriginKey(kind, bindingId, encodedAgent);
            const busy = this.loadoutBusyKey === kind + ':' + bindingId;
            const selected = this.capabilityInspectorMatches(kind, bindingId, encodedAgent);
            const inspectLabel = `Inspect ${capabilityType} ${name}`;
            const subtitle =
              kind === 'mcp'
                ? filesystemBindingSubtitle(item, this.page?.workspace) ||
                  (list.filter(other => other.name === name).length > 1 ? item.alias : '')
                : '';
            const assignment = item.locked
              ? '<span class="ws-cmd-loadout-lock" title="Always available in this workspace"><i class="bi bi-lock-fill" aria-hidden="true"></i> Locked</span>'
              : '<button type="button" class="ws-cmd-loadout-remove' +
                (busy ? ' is-busy' : '') +
                '" aria-label="' +
                escapeHtml(
                  `Remove ${capabilityType} ${name} from ${this.decodeAgentName(encodedAgent)}`
                ) +
                '" title="Remove from Toolbox" data-cmd-loadout-remove="' +
                escapeHtml(kind) +
                '" data-cmd-loadout-binding="' +
                escapeHtml(bindingId) +
                '" data-cmd-loadout-name="' +
                escapeHtml(name) +
                '" data-cmd-loadout-agent="' +
                escapeHtml(encodedAgent) +
                '" data-cmd-capability-remove="' +
                escapeHtml(originKey) +
                '"' +
                (busy ? ' disabled' : '') +
                '><i class="bi bi-x-lg" aria-hidden="true"></i></button>';
            return (
              '<div class="ws-cmd-loadout-row' +
              (selected ? ' is-selected' : '') +
              (item.locked ? ' is-locked' : '') +
              '">' +
              '<button type="button" class="ws-cmd-loadout-inspect" data-cmd-capability-inspect="' +
              escapeHtml(kind) +
              '" data-cmd-loadout-binding="' +
              escapeHtml(bindingId) +
              '" data-cmd-loadout-name="' +
              escapeHtml(name) +
              '" data-cmd-loadout-agent="' +
              escapeHtml(encodedAgent) +
              '" data-cmd-loadout-enabled="' +
              (item.enabled ? 'true' : 'false') +
              '" data-cmd-loadout-locked="' +
              (item.locked ? 'true' : 'false') +
              '" data-cmd-capability-origin="' +
              escapeHtml(originKey) +
              '" aria-label="' +
              escapeHtml(`${inspectLabel} for ${this.decodeAgentName(encodedAgent)}`) +
              '"><span class="ws-cmd-loadout-row-icon"><i class="bi ' +
              (kind === 'mcp' ? 'bi-hdd-network' : 'bi-stars') +
              '" aria-hidden="true"></i></span><span class="ws-cmd-loadout-row-copy"><strong>' +
              escapeHtml(name) +
              '</strong>' +
              (subtitle
                ? '<span class="ws-cmd-binding-scope">' + escapeHtml(subtitle) + '</span>'
                : '') +
              '<small>' +
              escapeHtml(capabilityType) +
              ' · View details</small></span></button>' +
              assignment +
              '</div>'
            );
          })
          .join('')
      : '<span class="ws-cmd-loadout-empty">None added to this Toolbox.</span>';
    const addOpen = this.loadoutAddOpen === kind && this.loadoutAddAgent === encodedAgent;
    const originKey = this.loadoutAddOriginKey(kind, encodedAgent);
    return (
      '<section class="ws-cmd-loadout-editor-section">' +
      '<header><span class="ws-cmd-loadout-kicker">' +
      escapeHtml(kind === 'mcp' ? 'MCP Servers' : label) +
      '</span><button type="button" class="ws-cmd-loadout-add-btn' +
      (addOpen ? ' is-open' : '') +
      '" data-cmd-loadout-add="' +
      escapeHtml(kind) +
      '" data-cmd-loadout-agent="' +
      escapeHtml(encodedAgent) +
      '" data-cmd-loadout-add-origin="' +
      escapeHtml(originKey) +
      '" aria-haspopup="dialog" aria-expanded="' +
      (addOpen ? 'true' : 'false') +
      '">' +
      (kind === 'mcp' ? 'Add Tool' : 'Add Skill') +
      '</button></header>' +
      '<div class="ws-cmd-loadout-rows">' +
      rows +
      '</div></section>'
    );
  }

  loadoutAddModalHTML(encodedAgent) {
    const kind = this.loadoutAddOpen;
    if (!['skill', 'mcp'].includes(kind) || this.loadoutAddAgent !== encodedAgent) return '';
    const isMCP = kind === 'mcp';
    const noun = isMCP ? 'Tool' : 'Skill';
    const agentName = this.decodeAgentName(encodedAgent);
    const titleId = 'ws-cmd-loadout-add-title';
    const descriptionId = 'ws-cmd-loadout-add-description';
    const previewOpen = Boolean(this.loadoutAddPreview?.name);
    let content = '';
    if (previewOpen) {
      content = this.renderLoadoutAddPreviewHTML(kind, encodedAgent);
    } else if (this.loadoutAddLoading) {
      content =
        '<div class="ws-cmd-loadout-picker-state" role="status" aria-live="polite"><span aria-hidden="true"></span>Loading available ' +
        (isMCP ? 'tools' : 'skills') +
        '…</div>';
    } else {
      const options = Array.isArray(this.loadoutAddOptions) ? this.loadoutAddOptions : [];
      content = options.length
        ? '<div class="ws-cmd-loadout-picker" role="list" aria-label="Available ' +
          (isMCP ? 'tools' : 'skills') +
          '">' +
          options
            .map(name => {
              return (
                '<button type="button" class="ws-cmd-loadout-picker-item" data-cmd-loadout-preview="' +
                escapeHtml(kind) +
                '" data-cmd-loadout-name="' +
                escapeHtml(name) +
                '" data-cmd-loadout-agent="' +
                escapeHtml(encodedAgent) +
                '" aria-label="View details for ' +
                escapeHtml(isMCP ? 'tool ' : 'skill ') +
                escapeHtml(name) +
                '"><span class="ws-cmd-loadout-picker-item-icon"><i class="bi ' +
                (isMCP ? 'bi-hdd-network' : 'bi-stars') +
                '" aria-hidden="true"></i></span><span><strong>' +
                escapeHtml(name) +
                '</strong><small>View details</small></span><i class="bi bi-chevron-right" aria-hidden="true"></i></button>'
              );
            })
            .join('') +
          '</div>'
        : '<div class="ws-cmd-loadout-picker-empty">Nothing new to add.</div>';
    }
    return (
      '<div class="ws-cmd-loadout-add-modal" data-cmd-loadout-add-modal>' +
      '<div class="ws-cmd-loadout-add-backdrop" data-cmd-loadout-add-close aria-hidden="true"></div><section class="ws-cmd-loadout-add-dialog' +
      (previewOpen ? ' is-preview' : '') +
      '" role="dialog" aria-modal="true" aria-labelledby="' +
      titleId +
      '" aria-describedby="' +
      descriptionId +
      '" tabindex="-1"><header><div><span class="ws-cmd-loadout-kicker">Toolbox</span><h3 id="' +
      titleId +
      '">Add ' +
      noun +
      '</h3></div><button type="button" class="ws-cmd-loadout-add-close" data-cmd-loadout-add-close aria-label="Close Add ' +
      noun +
      '">×</button></header><p id="' +
      descriptionId +
      '">' +
      (previewOpen ? 'Review this ' : 'Choose a workspace ') +
      (isMCP ? 'tool' : 'skill') +
      (previewOpen ? ' before assigning it to ' : ' to assign to ') +
      '<strong>' +
      escapeHtml(agentName) +
      '</strong>.</p>' +
      (this.loadoutError
        ? '<div class="ws-cmd-loadout-add-error" role="alert">' +
          escapeHtml(this.loadoutError) +
          '</div>'
        : '') +
      '<div class="ws-cmd-loadout-add-body">' +
      content +
      '</div></section></div>'
    );
  }

  emptyLoadoutAddPreviewState() {
    return {
      name: '',
      status: 'idle',
      activeTab: 'overview',
      data: null,
      error: ''
    };
  }

  renderLoadoutAddPreviewHTML(kind, encodedAgent) {
    const preview = this.loadoutAddPreview || this.emptyLoadoutAddPreviewState();
    const isMCP = kind === 'mcp';
    const noun = isMCP ? 'Tool' : 'Skill';
    const tabs = isMCP ? ['overview', 'tools', 'docs'] : ['overview', 'instructions'];
    const prefix = 'ws-cmd-loadout-preview';
    const inspector = {
      name: preview.name,
      activeTab: preview.activeTab,
      data: preview.data || {},
      allowStart: false
    };
    let body = '';
    if (preview.status === 'loading') {
      body =
        '<div class="ws-cmd-capability-loading" role="status" aria-live="polite"><span aria-hidden="true"></span><strong>Loading ' +
        (isMCP ? 'tool' : 'skill') +
        ' details…</strong><small>Nothing has been added yet.</small></div>';
    } else if (preview.status === 'error') {
      body =
        '<div class="ws-cmd-capability-error" role="alert"><strong>Details unavailable</strong><p>' +
        escapeHtml(preview.error || 'Details could not be loaded.') +
        '</p><button type="button" class="ws-cmd-capability-action" data-cmd-loadout-preview-retry>Retry</button></div>';
    } else {
      body = isMCP
        ? this.renderMCPCapabilityPane(inspector, prefix)
        : this.renderSkillCapabilityPane(inspector, prefix);
    }
    return (
      '<div class="ws-cmd-loadout-preview" data-cmd-loadout-preview-pane><header><button type="button" class="ws-cmd-capability-back" data-cmd-loadout-preview-back aria-label="Back to available ' +
      (isMCP ? 'tools' : 'skills') +
      '"><i class="bi bi-arrow-left" aria-hidden="true"></i> Back</button><div><span>' +
      (isMCP ? 'MCP Server' : 'Skill') +
      '</span><h4>' +
      escapeHtml(preview.name) +
      '</h4><small>Not added yet</small></div></header><div class="ws-cmd-capability-tabs" role="tablist" aria-label="' +
      escapeHtml(preview.name) +
      ' details">' +
      tabs
        .map(
          tab =>
            '<button type="button" role="tab" id="' +
            prefix +
            '-tab-' +
            tab +
            '" data-cmd-loadout-preview-tab="' +
            tab +
            '" aria-selected="' +
            (preview.activeTab === tab ? 'true' : 'false') +
            '" aria-controls="' +
            prefix +
            '-panel-' +
            tab +
            '" tabindex="' +
            (preview.activeTab === tab ? '0' : '-1') +
            '">' +
            escapeHtml(tab.charAt(0).toUpperCase() + tab.slice(1)) +
            '</button>'
        )
        .join('') +
      '</div><div class="ws-cmd-loadout-preview-body" aria-busy="' +
      (preview.status === 'loading' ? 'true' : 'false') +
      '">' +
      body +
      '</div><footer><span>Review before adding</span><button type="button" class="ws-cmd-capability-action is-primary" data-cmd-loadout-bind="' +
      escapeHtml(kind) +
      '" data-cmd-loadout-name="' +
      escapeHtml(preview.name) +
      '" data-cmd-loadout-agent="' +
      escapeHtml(encodedAgent) +
      '"' +
      (preview.status !== 'loaded' || this.loadoutBusyKey ? ' disabled' : '') +
      '>Add ' +
      noun +
      '</button></footer></div>'
    );
  }

  loadoutAddOriginKey(kind, encodedAgent) {
    return encodeURIComponent([String(kind || ''), String(encodedAgent || '')].join(':'));
  }

  resetLoadoutPicker({ restoreFocus = false } = {}) {
    const originKey = restoreFocus
      ? this.loadoutAddOriginKey(this.loadoutAddOpen, this.loadoutAddAgent)
      : '';
    this.loadoutAddRequestId = Number(this.loadoutAddRequestId || 0) + 1;
    this.loadoutAddPreviewRequestId = Number(this.loadoutAddPreviewRequestId || 0) + 1;
    this.loadoutAddOpen = '';
    this.loadoutAddAgent = '';
    this.loadoutAddOptions = [];
    this.loadoutAddLoading = false;
    this.loadoutAddPreview = this.emptyLoadoutAddPreviewState();
    this.loadoutError = '';
    this.pendingLoadoutAddFocus = originKey ? 'origin:' + originKey : '';
  }

  async openLoadoutAddPreview(kind, encodedAgent, name, options = {}) {
    const normalizedKind = String(kind || '').trim();
    const agent = String(encodedAgent || '').trim();
    const capabilityName = String(name || '').trim();
    if (
      !['skill', 'mcp'].includes(normalizedKind) ||
      normalizedKind !== this.loadoutAddOpen ||
      agent !== this.loadoutAddAgent ||
      !capabilityName
    ) {
      return;
    }

    const requestId = Number(this.loadoutAddPreviewRequestId || 0) + 1;
    this.loadoutAddPreviewRequestId = requestId;
    this.loadoutAddPreview = {
      name: capabilityName,
      status: 'loading',
      activeTab:
        this.loadoutAddPreview?.name === capabilityName
          ? this.loadoutAddPreview.activeTab || 'overview'
          : 'overview',
      data: null,
      error: ''
    };
    this.loadoutError = '';
    this.pendingLoadoutAddFocus = 'preview-back';
    this.render();

    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    try {
      let data;
      if (normalizedKind === 'skill') {
        if (!page || typeof page.loadWorkspaceSkillDetails !== 'function') {
          throw new Error('Skill details are unavailable');
        }
        data = await page.loadWorkspaceSkillDetails(this.decodeAgentName(agent), capabilityName, {
          force: options.force === true
        });
      } else {
        if (!page || typeof page.loadWorkspaceMCPDetails !== 'function') {
          throw new Error('MCP details are unavailable');
        }
        data = await page.loadWorkspaceMCPDetails('', capabilityName, {
          force: options.force === true,
          start: false
        });
      }
      if (
        requestId !== this.loadoutAddPreviewRequestId ||
        normalizedKind !== this.loadoutAddOpen ||
        agent !== this.loadoutAddAgent ||
        this.loadoutAddPreview?.name !== capabilityName
      ) {
        return;
      }
      this.loadoutAddPreview.status = 'loaded';
      this.loadoutAddPreview.data = data;
      this.loadoutAddPreview.error = '';
      this.render();
    } catch (error) {
      if (
        requestId !== this.loadoutAddPreviewRequestId ||
        normalizedKind !== this.loadoutAddOpen ||
        agent !== this.loadoutAddAgent ||
        this.loadoutAddPreview?.name !== capabilityName
      ) {
        return;
      }
      this.loadoutAddPreview.status = 'error';
      this.loadoutAddPreview.error = error?.message || 'Details could not be loaded';
      this.render();
    }
  }

  closeLoadoutAddPreview() {
    const name = String(this.loadoutAddPreview?.name || '');
    if (!name) return;
    this.loadoutAddPreviewRequestId = Number(this.loadoutAddPreviewRequestId || 0) + 1;
    this.loadoutAddPreview = this.emptyLoadoutAddPreviewState();
    this.loadoutError = '';
    this.pendingLoadoutAddFocus = 'candidate:' + name;
    this.render();
  }

  retryLoadoutAddPreview() {
    const preview = this.loadoutAddPreview || {};
    if (!preview.name) return;
    return this.openLoadoutAddPreview(this.loadoutAddOpen, this.loadoutAddAgent, preview.name, {
      force: true
    });
  }

  setLoadoutAddPreviewTab(tab) {
    const preview = this.loadoutAddPreview || {};
    if (!preview.name) return;
    const allowed =
      this.loadoutAddOpen === 'mcp' ? ['overview', 'tools', 'docs'] : ['overview', 'instructions'];
    const normalized = String(tab || '')
      .trim()
      .toLowerCase();
    if (!allowed.includes(normalized)) return;
    preview.activeTab = normalized;
    this.pendingLoadoutAddFocus = 'preview-tab:' + normalized;
    this.render();
  }

  closeLoadoutPicker() {
    if (!this.loadoutAddOpen) return;
    this.resetLoadoutPicker({ restoreFocus: true });
    this.render();
  }

  rememberLoadoutAddFocus() {
    if (this.pendingLoadoutAddFocus || !this.loadoutAddOpen) return;
    const activeElement = typeof document === 'undefined' ? null : document.activeElement;
    if (!activeElement || typeof activeElement.closest !== 'function') return;
    if (!activeElement.closest('[data-cmd-loadout-add-modal]')) return;
    const candidate = activeElement.closest('[data-cmd-loadout-preview]');
    if (candidate) {
      this.pendingLoadoutAddFocus =
        'candidate:' + String(candidate.getAttribute('data-cmd-loadout-name') || '');
      return;
    }
    if (activeElement.closest('[data-cmd-loadout-preview-back]')) {
      this.pendingLoadoutAddFocus = 'preview-back';
      return;
    }
    const previewTab = activeElement.closest('[data-cmd-loadout-preview-tab]');
    if (previewTab) {
      this.pendingLoadoutAddFocus =
        'preview-tab:' +
        String(previewTab.getAttribute('data-cmd-loadout-preview-tab') || 'overview');
      return;
    }
    if (activeElement.closest('[data-cmd-loadout-preview-retry]')) {
      this.pendingLoadoutAddFocus = 'preview-retry';
      return;
    }
    if (activeElement.closest('[data-cmd-loadout-bind]')) {
      this.pendingLoadoutAddFocus = 'preview-add';
      return;
    }
    if (activeElement.closest('.ws-cmd-loadout-add-close')) {
      this.pendingLoadoutAddFocus = 'close';
      return;
    }
    this.pendingLoadoutAddFocus = 'dialog';
  }

  restoreLoadoutAddFocus() {
    const targetKey = String(this.pendingLoadoutAddFocus || '');
    if (!targetKey || !this.container || typeof this.container.querySelector !== 'function') return;
    this.pendingLoadoutAddFocus = '';
    let selector = '';
    let target = null;
    if (targetKey === 'close') selector = '.ws-cmd-loadout-add-close';
    else if (targetKey === 'dialog') selector = '.ws-cmd-loadout-add-dialog';
    else if (targetKey === 'preview-back') selector = '[data-cmd-loadout-preview-back]';
    else if (targetKey === 'preview-retry') selector = '[data-cmd-loadout-preview-retry]';
    else if (targetKey === 'preview-add') selector = '[data-cmd-loadout-bind]';
    else if (targetKey.startsWith('preview-tab:')) {
      selector = '[data-cmd-loadout-preview-tab="' + targetKey.slice(12) + '"]';
    } else if (targetKey.startsWith('candidate:')) {
      const name = targetKey.slice(10);
      if (typeof this.container.querySelectorAll === 'function') {
        target = Array.from(this.container.querySelectorAll('[data-cmd-loadout-preview]')).find(
          option => String(option.getAttribute('data-cmd-loadout-name') || '') === name
        );
      }
    } else if (targetKey.startsWith('origin:')) {
      selector = '[data-cmd-loadout-add-origin="' + targetKey.slice(7) + '"]';
    }
    if (!target && selector) target = this.container.querySelector(selector);
    if (target && typeof target.focus === 'function') {
      try {
        target.focus({ preventScroll: true });
      } catch (_error) {
        target.focus();
      }
    }
  }

  handleLoadoutAddPreviewTabKeydown(event) {
    const current = event?.target?.closest?.('[data-cmd-loadout-preview-tab]');
    if (!current) return false;
    const tablist = current.closest?.('[role="tablist"]');
    const tabs =
      tablist && typeof tablist.querySelectorAll === 'function'
        ? Array.from(tablist.querySelectorAll('[data-cmd-loadout-preview-tab]'))
        : [];
    if (!tabs.length) return false;
    const index = tabs.indexOf(current);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return false;
    event.preventDefault();
    this.setLoadoutAddPreviewTab(tabs[next].getAttribute('data-cmd-loadout-preview-tab'));
    return true;
  }

  handleLoadoutAddKeydown(event) {
    if (!this.loadoutAddOpen) return false;
    const modal = event?.target?.closest?.('[data-cmd-loadout-add-modal]');
    if (!modal) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (typeof event.stopPropagation === 'function') event.stopPropagation();
      if (this.loadoutAddPreview?.name) this.closeLoadoutAddPreview();
      else this.closeLoadoutPicker();
      return true;
    }
    if (this.handleLoadoutAddPreviewTabKeydown(event)) return true;
    if (event.key !== 'Tab' || typeof modal.querySelectorAll !== 'function') return false;
    const focusable = Array.from(
      modal.querySelectorAll('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])')
    );
    if (!focusable.length) return false;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const activeElement = typeof document === 'undefined' ? null : document.activeElement;
    if (event.shiftKey && activeElement === first) {
      event.preventDefault();
      last.focus();
      return true;
    }
    if (!event.shiftKey && activeElement === last) {
      event.preventDefault();
      first.focus();
      return true;
    }
    return false;
  }

  decodeAgentName(encodedName) {
    try {
      return decodeURIComponent(String(encodedName || '')).trim();
    } catch (_error) {
      return String(encodedName || '').trim();
    }
  }

  async openCapabilityInspector(trigger) {
    if (!trigger || typeof trigger.getAttribute !== 'function') return;
    const kind = String(trigger.getAttribute('data-cmd-capability-inspect') || '').trim();
    const bindingId = String(trigger.getAttribute('data-cmd-loadout-binding') || '').trim();
    const name = String(trigger.getAttribute('data-cmd-loadout-name') || '').trim();
    const encodedAgent = String(trigger.getAttribute('data-cmd-loadout-agent') || '').trim();
    if (!['skill', 'mcp'].includes(kind) || !bindingId || !name || !encodedAgent) return;

    const agent = this.decodeAgentName(encodedAgent);
    const requestId = Number(this.capabilityInspectorRequestId || 0) + 1;
    this.capabilityInspectorRequestId = requestId;
    this.capabilityInspector = {
      open: true,
      kind,
      bindingId,
      name,
      agent,
      encodedAgent,
      activeTab: 'overview',
      status: 'loading',
      data: null,
      error: '',
      assigned: trigger.getAttribute('data-cmd-loadout-enabled') === 'true',
      locked: trigger.getAttribute('data-cmd-loadout-locked') === 'true',
      originKey:
        trigger.getAttribute('data-cmd-capability-origin') ||
        this.capabilityOriginKey(kind, bindingId, encodedAgent)
    };
    this.resetLoadoutPicker();
    if (this.viewMode !== 'map') {
      this.viewMode = 'map';
      this.persistCommandViewMode('map');
    }
    this.activeMapWindow = 'inspector';
    this.pendingCapabilityInspectorFocus = 'back';
    this.render();
    await this.loadCapabilityInspectorDetails({ requestId });
  }

  async loadCapabilityInspectorDetails(options = {}) {
    const inspector = this.capabilityInspector || {};
    if (!inspector.open) return;
    const requestId = options.requestId || Number(this.capabilityInspectorRequestId || 0) + 1;
    this.capabilityInspectorRequestId = requestId;
    const identity = [
      inspector.kind,
      inspector.bindingId,
      inspector.name,
      inspector.agent,
      inspector.encodedAgent
    ].join('\u0000');
    inspector.status = 'loading';
    inspector.error = '';
    this.pendingCapabilityInspectorFocus = this.pendingCapabilityInspectorFocus || 'back';
    this.render();

    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    try {
      let data;
      if (inspector.kind === 'skill') {
        if (!page || typeof page.loadWorkspaceSkillDetails !== 'function') {
          throw new Error('Skill details are unavailable');
        }
        data = await page.loadWorkspaceSkillDetails(inspector.agent, inspector.name, {
          force: options.force === true
        });
      } else {
        if (!page || typeof page.loadWorkspaceMCPDetails !== 'function') {
          throw new Error('MCP details are unavailable');
        }
        data = await page.loadWorkspaceMCPDetails(inspector.bindingId, inspector.name, {
          force: options.force === true,
          start: options.start === true
        });
      }

      const current = this.capabilityInspector || {};
      const currentIdentity = [
        current.kind,
        current.bindingId,
        current.name,
        current.agent,
        current.encodedAgent
      ].join('\u0000');
      if (
        requestId !== this.capabilityInspectorRequestId ||
        !current.open ||
        identity !== currentIdentity
      ) {
        return;
      }
      this.rememberCapabilityInspectorFocus();
      current.status = 'loaded';
      current.data = data;
      current.error = '';
      if (data?.workspace_binding?.locked === true) current.locked = true;
      this.render();
    } catch (error) {
      const current = this.capabilityInspector || {};
      const currentIdentity = [
        current.kind,
        current.bindingId,
        current.name,
        current.agent,
        current.encodedAgent
      ].join('\u0000');
      if (
        requestId !== this.capabilityInspectorRequestId ||
        !current.open ||
        identity !== currentIdentity
      ) {
        return;
      }
      this.rememberCapabilityInspectorFocus();
      current.status = 'error';
      current.error = error?.message || 'Details could not be loaded';
      this.render();
    }
  }

  closeCapabilityInspector() {
    const inspector = this.capabilityInspector || {};
    const originKey = String(inspector.originKey || '');
    const addOriginKey = this.loadoutAddOriginKey(inspector.kind, inspector.encodedAgent);
    const focusTarget =
      inspector.assigned || inspector.locked
        ? originKey
          ? 'origin:' + originKey
          : ''
        : addOriginKey
          ? 'add:' + addOriginKey
          : '';
    this.resetCapabilityInspector();
    this.pendingCapabilityInspectorFocus = focusTarget;
    this.render();
  }

  setCapabilityInspectorTab(tab) {
    const inspector = this.capabilityInspector || {};
    if (!inspector.open) return;
    const allowed =
      inspector.kind === 'mcp' ? ['overview', 'tools', 'docs'] : ['overview', 'instructions'];
    const normalized = String(tab || '')
      .trim()
      .toLowerCase();
    if (!allowed.includes(normalized)) return;
    inspector.activeTab = normalized;
    this.pendingCapabilityInspectorFocus = 'tab:' + normalized;
    this.render();
  }

  retryCapabilityInspector() {
    if (!this.capabilityInspector?.open) return;
    return this.loadCapabilityInspectorDetails({ force: true });
  }

  startCapabilityMCP() {
    if (!this.capabilityInspector?.open || this.capabilityInspector.kind !== 'mcp') return;
    return this.loadCapabilityInspectorDetails({ force: true, start: true });
  }

  handleCapabilityInspectorKeydown(event) {
    const current = event?.target?.closest?.('[data-cmd-capability-tab]');
    if (!current) return;
    const tablist = current.closest?.('[role="tablist"]');
    const tabs =
      tablist && typeof tablist.querySelectorAll === 'function'
        ? Array.from(tablist.querySelectorAll('[data-cmd-capability-tab]'))
        : [];
    if (!tabs.length) return;
    const index = tabs.indexOf(current);
    let nextIndex = index;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = tabs.length - 1;
    else return;
    event.preventDefault();
    this.setCapabilityInspectorTab(tabs[nextIndex].getAttribute('data-cmd-capability-tab'));
  }

  // Delegated handler for loadout capability rows, remove actions, Add buttons,
  // and picker items. Returns true when shared map/garrison listeners should stop.
  bindLoadoutAddModal() {
    const modal =
      this.container && this.container.querySelector
        ? this.container.querySelector('[data-cmd-loadout-add-modal]')
        : null;
    if (!modal) return;
    if (this.container.children) {
      Array.from(this.container.children).forEach(child => {
        if (child !== modal) child.inert = true;
      });
    }
    modal.addEventListener('click', event => this.handleLoadoutClick(event));
    modal.addEventListener('keydown', event => this.handleLoadoutAddKeydown(event));
  }

  handleLoadoutClick(event) {
    const closeAdd = event.target.closest('[data-cmd-loadout-add-close]');
    if (closeAdd) {
      this.closeLoadoutPicker();
      return true;
    }
    if (event.target.closest('[data-cmd-loadout-preview-back]')) {
      this.closeLoadoutAddPreview();
      return true;
    }
    if (event.target.closest('[data-cmd-loadout-preview-retry]')) {
      this.retryLoadoutAddPreview();
      return true;
    }
    const previewTab = event.target.closest('[data-cmd-loadout-preview-tab]');
    if (previewTab) {
      this.setLoadoutAddPreviewTab(previewTab.getAttribute('data-cmd-loadout-preview-tab'));
      return true;
    }
    const preview = event.target.closest('[data-cmd-loadout-preview]');
    if (preview) {
      this.openLoadoutAddPreview(
        preview.getAttribute('data-cmd-loadout-preview'),
        preview.getAttribute('data-cmd-loadout-agent'),
        preview.getAttribute('data-cmd-loadout-name')
      );
      return true;
    }
    const inspect = event.target.closest('[data-cmd-capability-inspect]');
    if (inspect) {
      this.openCapabilityInspector(inspect);
      return true;
    }
    const remove = event.target.closest('[data-cmd-loadout-remove]');
    if (remove) {
      this.removeLoadoutCapability(
        remove.getAttribute('data-cmd-loadout-remove'),
        remove.getAttribute('data-cmd-loadout-agent'),
        remove.getAttribute('data-cmd-loadout-binding')
      );
      return true;
    }
    const add = event.target.closest('[data-cmd-loadout-add]');
    if (add) {
      this.openLoadoutPicker(
        add.getAttribute('data-cmd-loadout-add'),
        add.getAttribute('data-cmd-loadout-agent')
      );
      return true;
    }
    const bind = event.target.closest('[data-cmd-loadout-bind]');
    if (bind) {
      this.bindLoadoutCapability(
        bind.getAttribute('data-cmd-loadout-bind'),
        bind.getAttribute('data-cmd-loadout-agent'),
        bind.getAttribute('data-cmd-loadout-name')
      );
      return true;
    }
    return false;
  }

  async removeLoadoutCapability(kind, encodedAgent, bindingId) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page || typeof page.setAgentWorkspaceCapabilityEnabled !== 'function') return;
    const agentName = this.decodeAgentName(encodedAgent);
    const originKey = this.capabilityOriginKey(kind, bindingId, encodedAgent);
    const addOriginKey = this.loadoutAddOriginKey(kind, encodedAgent);
    const noun = kind === 'mcp' ? 'Tool' : 'Skill';
    let removed = false;
    this.loadoutError = '';
    this.loadoutBusyKey = kind + ':' + bindingId;
    this.pendingCapabilityInspectorFocus = 'remove:' + originKey;
    this.render();
    try {
      const updated = await page.setAgentWorkspaceCapabilityEnabled(
        kind,
        agentName,
        bindingId,
        false
      );
      if (updated === false) throw new Error('The Toolbox assignment could not be updated');
      removed = true;
      if (this.capabilityInspectorMatches(kind, bindingId, encodedAgent)) {
        this.capabilityInspector.assigned = false;
      }
      if (typeof window !== 'undefined' && window.Toast) {
        window.Toast.success(noun + ' removed from ' + agentName);
      }
    } catch (error) {
      this.loadoutError = noun + ' removal failed: ' + (error?.message || 'error');
      if (typeof window !== 'undefined' && window.Toast) window.Toast.error(this.loadoutError);
    } finally {
      this.loadoutBusyKey = '';
      this.pendingCapabilityInspectorFocus = removed
        ? 'add:' + addOriginKey
        : 'remove:' + originKey;
      this.render();
    }
  }

  async openLoadoutPicker(kind, encodedAgent) {
    const normalizedKind = String(kind || '').trim();
    const agent = String(encodedAgent || '').trim();
    if (!['skill', 'mcp'].includes(normalizedKind) || !agent) return;
    if (this.loadoutAddOpen === normalizedKind && this.loadoutAddAgent === agent) {
      this.closeLoadoutPicker();
      return;
    }
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    const requestId = Number(this.loadoutAddRequestId || 0) + 1;
    this.loadoutAddRequestId = requestId;
    this.loadoutAddOpen = normalizedKind;
    this.loadoutAddAgent = agent;
    this.loadoutAddPreviewRequestId = Number(this.loadoutAddPreviewRequestId || 0) + 1;
    this.loadoutAddPreview = this.emptyLoadoutAddPreviewState();
    this.loadoutAddLoading = true;
    this.loadoutAddOptions = [];
    this.loadoutError = '';
    this.pendingLoadoutAddFocus = 'close';
    this.render();
    try {
      const options =
        page && typeof page.listAgentLoadoutAdditions === 'function'
          ? await page.listAgentLoadoutAdditions(normalizedKind, this.decodeAgentName(agent))
          : [];
      if (
        requestId !== this.loadoutAddRequestId ||
        this.loadoutAddOpen !== normalizedKind ||
        this.loadoutAddAgent !== agent
      ) {
        return;
      }
      this.loadoutAddOptions = options;
    } catch (error) {
      if (
        requestId !== this.loadoutAddRequestId ||
        this.loadoutAddOpen !== normalizedKind ||
        this.loadoutAddAgent !== agent
      ) {
        return;
      }
      this.loadoutAddOptions = [];
      this.loadoutError =
        'Could not load available ' +
        (normalizedKind === 'mcp' ? 'tools' : 'skills') +
        ': ' +
        (error?.message || 'error');
    } finally {
      if (
        requestId === this.loadoutAddRequestId &&
        this.loadoutAddOpen === normalizedKind &&
        this.loadoutAddAgent === agent
      ) {
        this.loadoutAddLoading = false;
        this.render();
      }
    }
  }

  async bindLoadoutCapability(kind, encodedAgent, name) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page || typeof page.addAgentWorkspaceCapability !== 'function') return;
    const agentName = this.decodeAgentName(encodedAgent);
    const capName = String(name || '').trim();
    this.loadoutError = '';
    this.loadoutBusyKey = kind + ':add:' + capName;
    this.pendingLoadoutAddFocus = 'preview-add';
    this.render();
    try {
      await page.addAgentWorkspaceCapability(kind, agentName, capName);
      const originKey = this.loadoutAddOriginKey(kind, encodedAgent);
      this.resetLoadoutPicker();
      this.pendingLoadoutAddFocus = 'origin:' + originKey;
      if (window.Toast) {
        window.Toast.success((kind === 'mcp' ? 'Tool' : 'Skill') + ' "' + capName + '" added');
      }
    } catch (error) {
      this.loadoutError = 'Could not add ' + capName + ': ' + (error?.message || 'error');
      this.pendingLoadoutAddFocus = 'preview-add';
      if (window.Toast) window.Toast.error(this.loadoutError);
    } finally {
      this.loadoutBusyKey = '';
      this.render();
    }
  }

  latestAgentSession(agent) {
    return this.recentActivityItems(agent).find(item => item.kind === 'Session') || null;
  }

  mapTaskCommandLabel(task) {
    if (!task) return '';
    const status = String(task?.status || '')
      .trim()
      .toLowerCase();
    if (this.isBlockedTask(task) || this.isNeedsInputTask(task)) return WORK_LABELS.resolve;
    if (this.isWorkingTask(task)) return WORK_LABELS.track;
    if (this.isQueuedTask(task)) return 'Open Queue';
    if (status === 'completed' || status === 'done') return 'Review Output';
    return WORK_LABELS.open;
  }

  // Dispatch a pending ticket in place. executeTask owns the live-execution
  // monitor and already guards against already-running tasks; we add a
  // deterministic raced-state check so a ticket that stopped being pending
  // (started elsewhere, deleted) reports cleanly and refreshes.
  async startMapQuest(taskId) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page || typeof page.executeTask !== 'function') return;
    const id = String(taskId || '').trim();
    if (!id) return;
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    const task = tasks.find(item => String(item?.id || '') === id);
    if (!task || !this.isQueuedTask(task)) {
      if (window.Toast) window.Toast.info(WORK_LABELS.noLongerPending);
      if (typeof page.loadTasks === 'function') await page.loadTasks();
      return;
    }
    try {
      await page.executeTask(id, { skipConfirm: true, skipModal: true });
      this.trackAndShowTray(id);
    } catch (_error) {
      if (window.Toast) window.Toast.error(WORK_LABELS.startFailed);
      if (typeof page.loadTasks === 'function') await page.loadTasks();
    }
  }

  capabilityValueListHTML(label, values, emptyText = 'None') {
    const list = Array.isArray(values)
      ? values.map(value => String(value || '').trim()).filter(Boolean)
      : [];
    return (
      '<div class="ws-cmd-capability-fact"><dt>' +
      escapeHtml(label) +
      '</dt><dd>' +
      (list.length
        ? '<span class="ws-cmd-capability-tags">' +
          list.map(value => '<code>' + escapeHtml(value) + '</code>').join('') +
          '</span>'
        : escapeHtml(emptyText)) +
      '</dd></div>'
    );
  }

  capabilityWarningsHTML(data) {
    const warnings = [];
    const validationErrors = Array.isArray(data?.validation_errors)
      ? data.validation_errors.map(value => String(value || '').trim()).filter(Boolean)
      : [];
    if (data?.has_scripts && !data?.trusted) {
      warnings.push('This skill contains scripts and is not trusted.');
    } else if (data?.has_scripts) {
      warnings.push('This skill contains scripts and is trusted.');
    }
    validationErrors.forEach(error => warnings.push(error));
    if (!warnings.length) return '';
    return (
      '<div class="ws-cmd-capability-warnings" role="note"><strong>Attention</strong><ul>' +
      warnings.map(warning => '<li>' + escapeHtml(warning) + '</li>').join('') +
      '</ul></div>'
    );
  }

  renderSkillCapabilityPane(inspector, prefix = 'ws-cmd-capability') {
    const data = inspector.data || {};
    if (inspector.activeTab === 'instructions') {
      return (
        '<section class="ws-cmd-capability-pane" role="tabpanel" id="' +
        prefix +
        '-panel-instructions" aria-labelledby="' +
        prefix +
        '-tab-instructions">' +
        '<h4>Prompt / Instructions</h4>' +
        (String(data.prompt || '').trim()
          ? '<pre class="ws-cmd-capability-prompt">' + escapeHtml(data.prompt) + '</pre>'
          : '<p class="ws-cmd-capability-empty">No prompt or instructions are available.</p>') +
        '</section>'
      );
    }

    return (
      '<section class="ws-cmd-capability-pane" role="tabpanel" id="' +
      prefix +
      '-panel-overview" aria-labelledby="' +
      prefix +
      '-tab-overview">' +
      '<p class="ws-cmd-capability-description">' +
      escapeHtml(data.description || 'No description is available for this skill.') +
      '</p>' +
      this.capabilityWarningsHTML(data) +
      '<dl class="ws-cmd-capability-facts">' +
      '<div class="ws-cmd-capability-fact"><dt>Source</dt><dd>' +
      escapeHtml(data.source || 'Unknown') +
      '</dd></div>' +
      (data.path
        ? '<div class="ws-cmd-capability-fact"><dt>Path</dt><dd><code>' +
          escapeHtml(data.path) +
          '</code></dd></div>'
        : '') +
      '<div class="ws-cmd-capability-fact"><dt>Model</dt><dd>' +
      escapeHtml(data.model || 'Agent default') +
      '</dd></div>' +
      '<div class="ws-cmd-capability-fact"><dt>Trust</dt><dd>' +
      escapeHtml(
        data.has_scripts ? (data.trusted ? 'Trusted scripts' : 'Untrusted scripts') : 'No scripts'
      ) +
      '</dd></div>' +
      this.capabilityValueListHTML('Required MCP servers', data.required_mcp_servers) +
      this.capabilityValueListHTML('Allowed tools', data.allowed_tools, 'Agent policy') +
      this.capabilityValueListHTML('Disallowed tools', data.disallowed_tools) +
      '</dl></section>'
    );
  }

  renderMCPToolSchemaHTML(tool) {
    const schema =
      tool?.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : {};
    const properties =
      schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    const required = new Set(Array.isArray(schema.required) ? schema.required : []);
    const names = Object.keys(properties);
    if (!names.length) {
      return '<p class="ws-cmd-capability-tool-empty">No parameters.</p>';
    }
    return (
      '<dl class="ws-cmd-capability-params">' +
      names
        .map(name => {
          const property = properties[name] || {};
          const rawType = property.type || (Array.isArray(property.enum) ? 'enum' : 'value');
          const type = Array.isArray(rawType) ? rawType.join(' | ') : String(rawType || 'value');
          return (
            '<div><dt><code>' +
            escapeHtml(name) +
            '</code><span>' +
            escapeHtml(type) +
            '</span><em>' +
            (required.has(name) ? 'Required' : 'Optional') +
            '</em></dt>' +
            (property.description ? '<dd>' + escapeHtml(property.description) + '</dd>' : '') +
            '</div>'
          );
        })
        .join('') +
      '</dl>'
    );
  }

  renderMCPStartActionHTML(data, inspector) {
    const tools = Array.isArray(data?.tools) ? data.tools : [];
    const status = String(data?.status || '')
      .trim()
      .toLowerCase();
    if (data?.synthesized || tools.length || status === 'running') return '';
    if (inspector?.allowStart === false) {
      return '<p class="ws-cmd-capability-empty">This server is not running. You can review its passive details now; starting it remains a separate action after it is added.</p>';
    }
    return (
      (data?.start_error
        ? '<p class="ws-cmd-capability-start-error" role="alert">Server start failed: ' +
          escapeHtml(data.start_error) +
          '</p>'
        : '<p class="ws-cmd-capability-empty">This server is not running. Passive inspection does not start it.</p>') +
      '<button type="button" class="ws-cmd-capability-action is-primary" data-cmd-capability-start aria-label="Start MCP server ' +
      escapeHtml(inspector.name) +
      ' and load tools">Start server &amp; load tools</button>'
    );
  }

  renderMCPOverviewHTML(data, inspector, prefix = 'ws-cmd-capability') {
    const binding = data?.workspace_binding || {};
    const scope = binding.scope && typeof binding.scope === 'object' ? binding.scope : {};
    const roots = Array.isArray(scope.roots)
      ? scope.roots.map(value => String(value || '').trim()).filter(Boolean)
      : [];
    const args = Array.isArray(data?.args) ? data.args : [];
    const info = data?.server_info && typeof data.server_info === 'object' ? data.server_info : {};
    return (
      '<section class="ws-cmd-capability-pane" role="tabpanel" id="' +
      prefix +
      '-panel-overview" aria-labelledby="' +
      prefix +
      '-tab-overview">' +
      (data?.synthesized
        ? '<div class="ws-cmd-capability-notice"><strong>Workspace-native capability</strong><p>This locked binding is synthesized from approved workspace directories. It does not use or start a global MCP server.</p></div>'
        : '') +
      '<dl class="ws-cmd-capability-facts">' +
      '<div class="ws-cmd-capability-fact"><dt>Status</dt><dd>' +
      escapeHtml(data?.status || 'Unknown') +
      '</dd></div>' +
      '<div class="ws-cmd-capability-fact"><dt>Workspace binding</dt><dd>' +
      escapeHtml(binding.source || (data?.synthesized ? 'Synthesized' : 'Explicit')) +
      (binding.alias ? ' · ' + escapeHtml(binding.alias) : '') +
      '</dd></div>' +
      (roots.length ? this.capabilityValueListHTML('Approved roots', roots) : '') +
      (Object.keys(scope).length && !roots.length
        ? '<div class="ws-cmd-capability-fact"><dt>Scope</dt><dd><pre>' +
          escapeHtml(JSON.stringify(scope, null, 2)) +
          '</pre></dd></div>'
        : '') +
      '<div class="ws-cmd-capability-fact"><dt>Transport</dt><dd>' +
      escapeHtml(data?.transport || 'stdio') +
      '</dd></div>' +
      (data?.command
        ? '<div class="ws-cmd-capability-fact"><dt>Command</dt><dd><code>' +
          escapeHtml([data.command, ...args].filter(Boolean).join(' ')) +
          '</code></dd></div>'
        : '') +
      (info.name || info.title
        ? '<div class="ws-cmd-capability-fact"><dt>Reported server</dt><dd>' +
          escapeHtml(info.title || info.name) +
          (info.version ? ' · ' + escapeHtml(info.version) : '') +
          '</dd></div>'
        : '') +
      this.capabilityValueListHTML('Environment keys', data?.env_keys, 'None reported') +
      '</dl>' +
      this.renderMCPStartActionHTML(data, inspector) +
      '</section>'
    );
  }

  renderMCPToolsHTML(data, inspector, prefix = 'ws-cmd-capability') {
    const tools = Array.isArray(data?.tools) ? data.tools : [];
    return (
      '<section class="ws-cmd-capability-pane" role="tabpanel" id="' +
      prefix +
      '-panel-tools" aria-labelledby="' +
      prefix +
      '-tab-tools">' +
      '<div class="ws-cmd-capability-pane-title"><h4>Callable tools</h4><span>' +
      escapeHtml(tools.length) +
      '</span></div>' +
      (tools.length
        ? '<div class="ws-cmd-capability-tools">' +
          tools
            .map(
              tool =>
                '<article class="ws-cmd-capability-tool"><header><code>' +
                escapeHtml(tool?.name || 'Unnamed tool') +
                '</code>' +
                (tool?.title && tool.title !== tool.name
                  ? '<span>' + escapeHtml(tool.title) + '</span>'
                  : '') +
                '</header>' +
                (tool?.description ? '<p>' + escapeHtml(tool.description) + '</p>' : '') +
                this.renderMCPToolSchemaHTML(tool) +
                '</article>'
            )
            .join('') +
          '</div>'
        : this.renderMCPStartActionHTML(data, inspector) ||
          '<p class="ws-cmd-capability-empty">This running server reported no tools.</p>') +
      '</section>'
    );
  }

  safeCapabilitySourceURL(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    try {
      const parsed = new URL(raw);
      return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : '';
    } catch (_error) {
      return '';
    }
  }

  renderMCPDocsHTML(data, prefix = 'ws-cmd-capability') {
    const instructions = String(data?.instructions || '').trim();
    const readme = data?.readme && typeof data.readme === 'object' ? data.readme : {};
    const markdown = String(readme.markdown || '').trim();
    const sourceURL = this.safeCapabilitySourceURL(readme.source_url);
    return (
      '<section class="ws-cmd-capability-pane" role="tabpanel" id="' +
      prefix +
      '-panel-docs" aria-labelledby="' +
      prefix +
      '-tab-docs">' +
      (instructions
        ? '<div class="ws-cmd-capability-doc"><h4>Server instructions</h4><div class="ws-cmd-capability-markdown">' +
          renderCapabilityMarkdown(instructions) +
          '</div></div>'
        : '') +
      (markdown
        ? '<div class="ws-cmd-capability-doc"><div class="ws-cmd-capability-pane-title"><h4>README</h4>' +
          (sourceURL
            ? '<a href="' +
              escapeHtml(sourceURL) +
              '" target="_blank" rel="noopener noreferrer">View source</a>'
            : '') +
          '</div><div class="ws-cmd-capability-markdown">' +
          renderCapabilityMarkdown(markdown) +
          '</div></div>'
        : '') +
      (!instructions && !markdown
        ? '<p class="ws-cmd-capability-empty">No README or server instructions are available.</p>'
        : '') +
      '</section>'
    );
  }

  renderMCPCapabilityPane(inspector, prefix = 'ws-cmd-capability') {
    const data = inspector.data || {};
    if (inspector.activeTab === 'tools') return this.renderMCPToolsHTML(data, inspector, prefix);
    if (inspector.activeTab === 'docs') return this.renderMCPDocsHTML(data, prefix);
    return this.renderMCPOverviewHTML(data, inspector, prefix);
  }

  renderCapabilityInspector(agent) {
    const inspector = this.capabilityInspector || {};
    if (
      !inspector.open ||
      this.normalizeAgentKey(inspector.agent) !== this.normalizeAgentKey(agent?.key || agent?.name)
    ) {
      return '';
    }
    const isMCP = inspector.kind === 'mcp';
    const tabs = isMCP ? ['overview', 'tools', 'docs'] : ['overview', 'instructions'];
    const assignmentLabel = inspector.locked
      ? 'Always available · Locked'
      : inspector.assigned
        ? 'Assigned to ' + inspector.agent
        : 'Not assigned to ' + inspector.agent;
    let content = '';
    if (inspector.status === 'loading') {
      content =
        '<div role="tabpanel" id="ws-cmd-capability-panel-' +
        inspector.activeTab +
        '" aria-labelledby="ws-cmd-capability-tab-' +
        inspector.activeTab +
        '"><div class="ws-cmd-capability-loading" role="status" aria-live="polite"><span aria-hidden="true"></span><strong>' +
        (isMCP ? 'Loading server details…' : 'Loading skill details…') +
        '</strong><small>Assignment remains unchanged.</small></div></div>';
    } else if (inspector.status === 'error') {
      content =
        '<div role="tabpanel" id="ws-cmd-capability-panel-' +
        inspector.activeTab +
        '" aria-labelledby="ws-cmd-capability-tab-' +
        inspector.activeTab +
        '"><div class="ws-cmd-capability-error" role="alert"><strong>Details unavailable</strong><p>' +
        escapeHtml(inspector.error || 'The capability could not be loaded.') +
        '</p><button type="button" class="ws-cmd-capability-action" data-cmd-capability-retry>Retry</button></div></div>';
    } else {
      content = isMCP
        ? this.renderMCPCapabilityPane(inspector)
        : this.renderSkillCapabilityPane(inspector);
    }
    return (
      '<section class="ws-cmd-capability-inspector" data-cmd-capability-inspector role="region" aria-labelledby="ws-cmd-capability-title" aria-busy="' +
      (inspector.status === 'loading' ? 'true' : 'false') +
      '">' +
      '<header class="ws-cmd-capability-head"><button type="button" class="ws-cmd-capability-back" data-cmd-capability-back aria-label="Back to Command Menu and ' +
      escapeHtml(inspector.name) +
      ' row"><i class="bi bi-arrow-left" aria-hidden="true"></i> Back</button><div><span>' +
      (isMCP ? 'MCP Server' : 'Skill') +
      '</span><h3 id="ws-cmd-capability-title" tabindex="-1">' +
      escapeHtml(inspector.name) +
      '</h3><small>' +
      escapeHtml(assignmentLabel) +
      '</small></div></header>' +
      '<div class="ws-cmd-capability-tabs" role="tablist" aria-label="' +
      escapeHtml(inspector.name) +
      ' details">' +
      tabs
        .map(
          tab =>
            '<button type="button" role="tab" id="ws-cmd-capability-tab-' +
            tab +
            '" data-cmd-capability-tab="' +
            tab +
            '" aria-selected="' +
            (inspector.activeTab === tab ? 'true' : 'false') +
            '" aria-controls="ws-cmd-capability-panel-' +
            tab +
            '" tabindex="' +
            (inspector.activeTab === tab ? '0' : '-1') +
            '">' +
            escapeHtml(tab.charAt(0).toUpperCase() + tab.slice(1)) +
            '</button>'
        )
        .join('') +
      '</div><div class="ws-cmd-capability-body">' +
      content +
      '</div><footer class="ws-cmd-capability-footer"><span>Read-only details</span><a href="' +
      (isMCP ? '/mcp' : '/skills?agent=' + encodeURIComponent(inspector.agent)) +
      '">Manage on the ' +
      (isMCP ? 'MCP' : 'Skills') +
      ' page <i class="bi bi-box-arrow-up-right" aria-hidden="true"></i></a></footer></section>'
    );
  }

  renderMapAgentCommandMenu(agent, detailTarget) {
    const task = this.priorityTaskForAgent(agent) || agent?.currentTask;
    const taskId = String(task?.id || '').trim();
    const taskLabel = taskId ? this.mapTaskCommandLabel(task) : '';
    const taskTone = task ? this.taskTone(task.status) : '';
    const taskDetail = task
      ? this.taskStatusLabel(task.status || agent?.status?.label || 'pending')
      : 'No ticket selected';
    const session = this.latestAgentSession(agent);
    const sessionId = String(session?.id || '').trim();
    const loadoutDetail =
      Number(agent?.skills?.count || 0) +
      ' skills / ' +
      Number(agent?.mcpNames?.length || 0) +
      ' tools';
    const action = ({ label, detail, icon, className = '', attrs = '', href = '' }) => {
      const content =
        '<i class="bi ' +
        escapeHtml(icon) +
        '" aria-hidden="true"></i><span><strong>' +
        escapeHtml(label) +
        '</strong><small>' +
        escapeHtml(detail) +
        '</small></span>';
      if (href) {
        return (
          '<a class="ws-cmd-rpg-command ' +
          escapeHtml(className) +
          '" href="' +
          escapeHtml(href) +
          '">' +
          content +
          '</a>'
        );
      }
      return (
        '<button type="button" class="ws-cmd-rpg-command ' +
        escapeHtml(className) +
        '" ' +
        attrs +
        '>' +
        content +
        '</button>'
      );
    };
    const actions = [];
    const manager = this.page?.documentsManager;
    if (manager && agent.name === manager.name) {
      if (!manager.libraryUnavailable)
        actions.push(
          action({
            label: 'Documents Library',
            detail: 'Search and browse collections',
            icon: 'bi-book',
            attrs: 'data-map-library aria-haspopup="dialog"'
          })
        );
      if (manager.savedAction)
        actions.push(
          action({
            label: manager.savedAction,
            detail: 'Saved first look',
            icon: 'bi-journal-text',
            attrs: 'data-map-documents-review'
          })
        );
      actions.push(
        action({
          label: agent.name,
          detail: 'Folder actions',
          icon: 'bi-folder2-open',
          attrs: 'data-map-documents-manager aria-haspopup="dialog"'
        })
      );
    }
    if (taskId) {
      const urgent = this.isBlockedTask(task) || this.isNeedsInputTask(task);
      const startable = this.isQueuedTask(task);
      if (startable) {
        // A pending ticket can be dispatched in place instead of only opened.
        actions.push(
          action({
            label: WORK_LABELS.start,
            detail: taskDetail,
            icon: 'bi-play-fill',
            className: 'is-primary is-' + taskTone,
            attrs: 'data-cmd-map-start-task="' + escapeHtml(taskId) + '"'
          })
        );
      } else {
        actions.push(
          action({
            label: taskLabel,
            detail: taskDetail,
            icon: urgent ? 'bi-exclamation-triangle' : 'bi-journal-check',
            className: urgent ? 'is-primary is-' + taskTone : 'is-' + taskTone,
            attrs: 'data-cmd-open-task="' + escapeHtml(taskId) + '"'
          })
        );
      }
    }
    actions.push(
      action({
        label: 'Give work',
        detail: taskId ? 'New assignment' : WORK_LABELS.assignFirstTicket,
        icon: 'bi-plus-lg',
        className: taskId ? '' : 'is-primary',
        attrs: 'data-cmd-add-task="' + escapeHtml(agent.encodedName) + '"'
      })
    );
    actions.push(
      sessionId
        ? action({
            label: 'Continue Session',
            detail: session.title || 'Open agent chat',
            icon: 'bi-chat-dots',
            attrs: 'data-cmd-open-session="' + escapeHtml(sessionId) + '"'
          })
        : action({
            label: 'Start Session',
            detail: 'Open agent chat',
            icon: 'bi-chat-dots',
            attrs: 'data-cmd-map-new-session="' + escapeHtml(agent.encodedName) + '"'
          })
    );
    actions.push(
      action({
        label: 'Open the Workshop',
        detail: loadoutDetail,
        icon: 'bi-sliders',
        // HQ Overview has no agent tab deck. Keep the Workshop reachable
        // from the same unit-sheet button without navigating to an empty tab.
        attrs: this.isPersonalHQ()
          ? 'data-cmd-map-window="workshop"'
          : 'data-cmd-map-agent-tab="loadout" data-cmd-agent-name="' +
            escapeHtml(agent.encodedName) +
            '"'
      })
    );
    if (detailTarget?.href) {
      actions.push(
        action({
          label: 'Open Agent',
          detail: 'Full profile',
          icon: 'bi-person-vcard',
          href: detailTarget.href
        })
      );
    }
    return (
      '<section class="ws-cmd-rpg-command-panel"><header><span>Command Menu</span><strong>' +
      escapeHtml(agent.status?.label || 'Ready') +
      '</strong></header><div class="ws-cmd-rpg-command-grid">' +
      actions.join('') +
      '</div></section>'
    );
  }

  renderMapInspector(agent) {
    if (!agent) {
      return '<div class="ws-cmd-map-empty">Select an agent to inspect assignment, activity, and loadout.</div>';
    }
    const summary = this.agentActivitySummary(agent);
    const tasks = Array.isArray(agent.tasks) ? agent.tasks : [];
    const openTaskCount = tasks.filter(task => {
      const status = String(task?.status || '').toLowerCase();
      return !['completed', 'cancelled', 'timeout'].includes(status);
    }).length;
    const detailTarget = this.agentDetailTarget(agent);
    const profileRole = String(agent.profile?.role || agent.role?.roles?.[0] || '').trim();
    const roleLabel = agent.entry
      ? this.commanderLabel(profileRole)
      : agent.role?.detail || agent.role?.label || 'Agent';
    const questStatusLabel = summary?.statusLabel || agent.status?.label || 'Idle';
    const questActivityLabel = String(summary?.activityLabel || '').trim();
    const questMeta = [
      questStatusLabel,
      questActivityLabel.toLowerCase() === String(questStatusLabel).trim().toLowerCase()
        ? ''
        : questActivityLabel,
      summary?.whenLabel || ''
    ]
      .filter(Boolean)
      .join(' · ');
    const recentActivityMeta = questActivityLabel
      ? [questActivityLabel, summary?.whenLabel || ''].filter(Boolean).join(' · ')
      : 'No recorded activity';
    const statCards = [
      { label: WORK_LABELS.tickets, value: openTaskCount },
      { label: 'Skills', value: Number(agent.skills?.count || 0) },
      { label: 'Tools', value: agent.mcpNames.length },
      { label: 'Units', value: agent.instanceCount }
    ];
    return (
      '<div class="ws-cmd-map-inspector-card ' +
      escapeHtml(agent.tone) +
      (this.capabilityInspector?.open ? ' is-capability-open' : '') +
      '" aria-label="' +
      escapeHtml(agent.name) +
      ' sheet">' +
      '<div class="ws-cmd-map-agent-sheet-head">' +
      this.agentCharacterHTML(agent, 'roster') +
      '<div class="ws-cmd-map-agent-sheet-title"><strong>' +
      escapeHtml(agent.name) +
      '</strong></div></div>' +
      '<div class="ws-cmd-rpg-sheet">' +
      '<div class="ws-cmd-rpg-class-grid">' +
      '<div class="ws-cmd-rpg-class-card"><span>Role</span><strong>' +
      escapeHtml(roleLabel) +
      '</strong></div>' +
      this.renderMapAgentModelCard(agent) +
      '</div>' +
      '<div class="ws-cmd-rpg-status-strip"><span class="ws-cmd-led ' +
      escapeHtml(agent.tone) +
      '"></span><strong>' +
      escapeHtml(agent.status?.label || 'Idle') +
      '</strong><span>' +
      escapeHtml(agent.status?.detail || 'No active tickets') +
      '</span></div>' +
      '<div class="ws-cmd-rpg-stat-grid">' +
      statCards
        .map(
          stat =>
            '<div class="ws-cmd-rpg-stat"><span>' +
            escapeHtml(stat.label) +
            '</span><strong>' +
            escapeHtml(stat.value) +
            '</strong></div>'
        )
        .join('') +
      '</div>' +
      '<section class="ws-cmd-rpg-quest-card"><span>' +
      escapeHtml(WORK_LABELS.currentTicket) +
      '</span><strong>' +
      escapeHtml(summary?.taskLabel || 'No ticket in progress') +
      '</strong><p>' +
      escapeHtml(questMeta) +
      '</p></section>' +
      this.renderMapAgentLoadout(agent) +
      '<div class="ws-cmd-rpg-sheet-row"><span>Recent Activity</span><strong>' +
      escapeHtml(recentActivityMeta) +
      '</strong></div></div>' +
      (this.renderCapabilityInspector(agent) ||
        this.renderMapAgentCommandMenu(agent, detailTarget)) +
      '</div>'
    );
  }

  mapInventoryGroups() {
    const page = this.page || {};
    const folders = this.folderRowData();
    const files = this.fileRowData();
    const groups = [
      {
        key: 'notes',
        label: this.isPersonalHQ() ? 'Workspace notes' : 'Notes',
        icon: 'bi-journal-text',
        count: Array.isArray(page.notes) ? page.notes.length : 0,
        action: 'New Note',
        slotLabel: 'Note',
        items: (Array.isArray(page.notes) ? page.notes : []).map(note => ({
          label: note.name || note.title || 'Untitled Note',
          meta: '',
          section: 'notes',
          id: String(note.id || '')
        }))
      },
      {
        key: 'schedules',
        label: 'Schedules',
        icon: 'bi-calendar2-week',
        count: Array.isArray(page.schedules) ? page.schedules.length : 0,
        action: 'Open Schedules',
        slotLabel: 'Schedule',
        items: (Array.isArray(page.schedules) ? page.schedules : []).map(schedule => ({
          label: schedule.name || schedule.task_description || 'Unnamed Schedule',
          meta: '',
          section: 'schedules',
          id: String(schedule.id || '')
        }))
      },
      {
        key: 'sessions',
        label: 'Sessions',
        icon: 'bi-chat-dots',
        count: Array.isArray(page.sessions) ? page.sessions.length : 0,
        action: 'New Session',
        slotLabel: 'Session',
        items: (Array.isArray(page.sessions) ? page.sessions : []).map(session => ({
          label: session.title || session.name || 'Untitled Session',
          meta: session.agent_name || '',
          section: 'sessions',
          id: String(session.id || '')
        }))
      },
      {
        key: 'folders',
        label: 'Linked Folders',
        icon: 'bi-folder2-open',
        count: folders.length,
        action: 'Link Folder',
        slotLabel: 'Folder',
        items: folders.map(folder => ({
          label: folder.title || folder.name || folder.path || 'Unnamed Directory',
          meta: folder.path || '',
          section: 'folders',
          id: String(folder.id || ''),
          source: String(folder.source || 'reference')
        }))
      },
      {
        key: 'files',
        label: 'Files',
        icon: 'bi-file-earmark-text',
        count: files.length,
        action: 'Upload',
        slotLabel: 'File',
        items: files.map(file => ({
          label: this.fileTitle(file),
          meta: this.fileMeta(file),
          section: 'files',
          id: String(file?.id || file?.file_meta?.name || this.fileTitle(file))
        }))
      },
      {
        key: 'systems',
        label: 'Systems',
        icon: 'bi-cpu',
        count: this.systemTabs().length,
        action: 'Open Systems',
        slotLabel: 'System',
        items: this.systemTabs().map(tab => ({
          label: tab.label,
          meta: 'Workspace system',
          section: 'systems',
          id: tab.key
        }))
      }
    ];
    return groups;
  }

  renderMapInventoryItems(group) {
    const items = Array.isArray(group?.items) ? group.items : [];
    const groupKey = String(group?.key || 'item')
      .trim()
      .toLowerCase();
    const slotType = String(group?.slotLabel || group?.label || 'Item').trim();
    const visibleItems = items.slice(0, 11);
    const slotCount = Math.max(
      8,
      Math.min(12, visibleItems.length + (visibleItems.length ? 1 : 0))
    );
    const slots = visibleItems.map(item => {
      const attrs =
        item.section === 'systems'
          ? 'data-cmd-map-system-tab="' + escapeHtml(item.id) + '"'
          : 'data-cmd-open-section="' +
            escapeHtml(item.section) +
            '" data-cmd-item-id="' +
            escapeHtml(item.id) +
            '" data-cmd-item-source="' +
            escapeHtml(item.source || '') +
            '"';
      return (
        '<button type="button" class="ws-cmd-map-inventory-slot is-' +
        escapeHtml(groupKey) +
        '" ' +
        attrs +
        ' aria-label="Open ' +
        escapeHtml(item.label) +
        '"><span class="ws-cmd-map-slot-type">' +
        escapeHtml(slotType) +
        '</span><span class="ws-cmd-map-slot-icon"><i class="bi ' +
        escapeHtml(group?.icon || 'bi-box') +
        '" aria-hidden="true"></i></span><span class="ws-cmd-map-slot-name">' +
        escapeHtml(item.label) +
        '</span>' +
        (item.meta
          ? '<em>' + escapeHtml(item.meta) + '</em>'
          : '<em>' + escapeHtml(group?.label || 'Item') + '</em>') +
        '</button>'
      );
    });
    while (slots.length < slotCount) {
      const emptyLabel = slots.length === 0 ? 'Open Slot' : 'Empty Slot';
      slots.push(
        '<div class="ws-cmd-map-inventory-slot is-empty is-' +
          escapeHtml(groupKey) +
          '"><span class="ws-cmd-map-slot-type">' +
          escapeHtml(slotType) +
          '</span><span class="ws-cmd-map-slot-icon"><i class="bi bi-plus-lg" aria-hidden="true"></i></span><span class="ws-cmd-map-slot-name">' +
          escapeHtml(emptyLabel) +
          '</span><em>' +
          escapeHtml(group?.label || 'Item') +
          '</em></div>'
      );
    }
    return '<div class="ws-cmd-map-inventory-grid">' + slots.join('') + '</div>';
  }

  renderMapInventory() {
    const groups = this.mapInventoryGroups();
    const total = groups.reduce((sum, group) => sum + Number(group.count || 0), 0);
    const activeKey = this.mapInventorySection || groups[0]?.key || '';
    if (!this.mapInventorySection) this.mapInventorySection = activeKey;
    return (
      '<div class="ws-cmd-map-inventory-box">' +
      '<div class="ws-cmd-map-inventory-summary">' +
      '<div class="ws-cmd-map-inventory-total"><span>Items</span><strong>' +
      escapeHtml(total) +
      '</strong></div>' +
      '<div class="ws-cmd-map-inventory-badges">' +
      groups
        .map(
          group =>
            '<button type="button" class="ws-cmd-map-inventory-badge' +
            (activeKey === group.key ? ' is-active' : '') +
            '" data-cmd-map-inventory-section="' +
            escapeHtml(group.key) +
            '"><i class="bi ' +
            escapeHtml(group.icon || 'bi-box') +
            '" aria-hidden="true"></i><span>' +
            escapeHtml(group.label) +
            '</span><strong>' +
            escapeHtml(group.count) +
            '</strong></button>'
        )
        .join('') +
      '</div></div>' +
      '<div class="ws-cmd-map-inventory-drawer">' +
      groups
        .map(
          group =>
            '<section class="ws-cmd-map-inventory-group' +
            (activeKey === group.key ? ' is-active' : '') +
            '">' +
            '<header><div><span>' +
            escapeHtml(group.label) +
            '</span><strong>' +
            escapeHtml(group.count) +
            '</strong></div>' +
            '<button type="button" data-cmd-map-inventory-action="' +
            escapeHtml(group.key) +
            '">' +
            escapeHtml(group.action) +
            '</button></header>' +
            '<div class="ws-cmd-map-inventory-list">' +
            this.renderMapInventoryItems(group) +
            '</div></section>'
        )
        .join('') +
      '</div></div>'
    );
  }

  renderMapWindow(selectedAgent) {
    const key = String(this.activeMapWindow || '').trim();
    if (!key) return '';
    const option =
      this.mapWindowOptions().find(item => item.key === key) ||
      (key === 'inspector'
        ? { key: 'inspector', label: 'Unit Sheet', icon: 'bi-person-vcard' }
        : key === 'workshop' && selectedAgent && this.isPersonalHQ()
          ? { key, label: 'Workshop', icon: 'bi-sliders' }
          : key === 'needs-you' && this.isPersonalHQ()
            ? { key: 'needs-you', label: HQ_LABELS.needsYou, icon: 'bi-bell' }
            : null);
    if (!option) return '';
    const body = {
      objective: () => this.renderMapMissionPanel(),
      objectives: () => this.renderMapTasksPanel(),
      backlog: () => this.renderMapBacklogPanel(),
      inventory: () => this.renderMapInventory(),
      stations: () => this.renderMapStationsPanel(),
      inspector: () => this.renderMapInspector(selectedAgent),
      workshop: () => this.toolboxWorkshopHTML(selectedAgent),
      // The Flow map's Needs you node opens the HQ's own Needs you panel
      // (PRD 767 FR14): the Details renderer, in the map's window frame.
      'needs-you': () =>
        '<section class="ws-hq-panel ws-hq-needs" data-cmd-hq-needs>' +
        this.hqNeedsYouInnerHTML() +
        '</section>'
    }[key];
    if (!body) return '';
    return (
      '<div class="ws-cmd-map-window-backdrop" data-cmd-map-window-backdrop>' +
      '<section class="ws-cmd-map-window ws-cmd-map-window-' +
      escapeHtml(key) +
      (key === 'inspector' && this.capabilityInspector?.open ? ' has-capability-inspector' : '') +
      '" role="dialog" aria-modal="true" aria-label="' +
      escapeHtml(option.label) +
      '">' +
      '<header class="ws-cmd-map-window-head"><div><i class="bi ' +
      escapeHtml(option.icon) +
      '" aria-hidden="true"></i><span>' +
      escapeHtml(option.label) +
      '</span></div>' +
      '<button type="button" class="ws-cmd-map-window-close" data-cmd-map-window-close aria-label="Close map window">×</button></header>' +
      '<div class="ws-cmd-map-window-body">' +
      body() +
      '</div></section></div>'
    );
  }

  renderOperationsMap() {
    const { agents, selected } = this.mapAgentViewModels();
    if (this.isGroupWorkspace()) return this.renderGroupOperationsMap(agents, selected);
    return this.renderOperationsMapShell(agents, selected);
  }

  // The map region and what floats over it. The HQ shows it in one of two
  // arrangements (PRD 767): Flow, three lanes from the sources through the
  // lead to what needs the user, or Free, the draggable field. Every other
  // workspace has only the field.
  renderOperationsMapShell(agents, selected) {
    const hq = this.isPersonalHQ();
    const flow = this.isHQFlowMap();
    // is-hq scopes the citadel gold accent to the Stations panel (FR15) —
    // no whole-frame tint, layout/density unchanged.
    return (
      '<div class="ws-cmd-map-shell' +
      (hq ? ' is-hq' : '') +
      (flow ? ' is-flow' : '') +
      '">' +
      (hq && this.hqReview && this.activeMapWindow !== 'needs-you'
        ? '<div data-hq-review-strip>' + this.hqReviewStrip() + '</div>'
        : '') +
      this.renderMapToolTray() +
      '<div class="ws-cmd-opmap" role="region" aria-label="Workspace operations map">' +
      (hq ? this.mapArrangementRowHTML(flow) : '') +
      (flow ? this.renderHQFlow(agents) : this.renderMapAgentsZone(agents)) +
      '</div>' +
      this.mapGiveWorkHTML() +
      this.renderMapWindow(selected) +
      '</div>'
    );
  }

  // ── HQ Map arrangement: Flow or Free (PRD 767) ──

  mapArrangementSlug() {
    return this.workspaceSlug() || this.workspaceId();
  }

  // The remembered arrangement for this workspace, read again whenever the
  // workspace changes under the same view.
  currentMapArrangement() {
    const slug = this.mapArrangementSlug();
    if (!this.mapArrangement || this.mapArrangementFor !== slug) {
      this.mapArrangement = readMapArrangement(this.railStorage(), slug);
      this.mapArrangementFor = slug;
    }
    return this.mapArrangement;
  }

  // Grounds retains the original 'free' storage key. Only an explicit Flow
  // choice opens Flow; groups always keep their combined member map.
  isHQFlowMap() {
    return (
      this.isPersonalHQ() && !this.isGroupWorkspace() && this.currentMapArrangement() === 'flow'
    );
  }

  mapArrangementRowHTML(flow) {
    const option = (value, label) =>
      '<button type="button" class="ws-cmd-map-arrangement-btn" data-cmd-map-arrangement="' +
      value +
      '" aria-pressed="' +
      ((value === 'flow') === flow ? 'true' : 'false') +
      '">' +
      escapeHtml(label) +
      '</button>';
    return (
      '<div class="ws-cmd-map-arrangement">' +
      '<div class="ws-cmd-map-seg" role="group" aria-label="' +
      escapeHtml(HQ_LABELS.mapArrangement) +
      '">' +
      option('free', HQ_LABELS.grounds) +
      option('flow', HQ_LABELS.flow) +
      '</div></div>'
    );
  }

  // Switches the HQ Map's arrangement, remembers it, and redraws the map
  // region alone: the header, the strip and the view switch stay as they are
  // (FR2, FR4). Focus lands on the first node (Flow) or building (Free).
  setMapArrangement(value) {
    if (!this.isPersonalHQ() || this.isGroupWorkspace()) return;
    const next = value === 'free' ? 'free' : 'flow';
    const slug = this.mapArrangementSlug();
    this.mapArrangement = next;
    this.mapArrangementFor = slug;
    writeMapArrangement(this.railStorage(), slug, next);
    const shell =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('.ws-cmd-map-shell')
        : null;
    if (shell && 'outerHTML' in shell) {
      // The tip's part is about to be replaced (or gone, in Free): close it first.
      this.hqTipLayer?.hide('arrangement');
      const { agents, selected } = this.mapAgentViewModels();
      shell.outerHTML = this.renderOperationsMapShell(agents, selected);
      this.bindOperationsMap();
      this.paintMapActivity();
      // No render() ran, so make the layer here if Flow just gave it a scope.
      this.syncHQTips();
    } else {
      this.render();
    }
    // querySelector with a selector list answers in document order, so each
    // choice is asked for in turn: the switch itself only when nothing else is.
    const find = selector => this.container?.querySelector?.(selector) || null;
    const target =
      next === 'flow'
        ? find('.ws-cmd-flow-node') || find('.ws-cmd-flow-lead')
        : find('.ws-cmd-map-hq-station') || find('[data-cmd-map-arrangement="free"]');
    target?.focus?.({ preventScroll: true });
  }

  // What the Flow lanes read: every station's own state, the counts the
  // Details header shows, the team and what the lead waits on.
  hqFlowModel(agents) {
    const stations = this.visibleStationRegistry().map(entry => {
      let state = {};
      try {
        state = (typeof entry.state === 'function' && entry.state()) || {};
      } catch (_error) {
        state = { value: 'Unavailable', tone: 'degraded' };
      }
      return { key: entry.key, label: entry.label, state };
    });
    const needs = this.hqNeedsYou({ all: true });
    const counts = this.currentTicketCounts();
    const known = TicketCounts.isKnown(counts);
    const leadWaiting = this.hqWaitingItems().find(item => item.isLead);
    const brief = this.dailyBriefStationData();
    return flowModel({
      stations,
      counts: {
        needsYou: needs.total,
        needsYouFrom: needs.rows.map(row => row.category),
        incomplete: this.hqReview?.partial,
        checking: this.hqReview?.loading,
        followUps: this.hqFollowUpsCount(),
        openTickets: known ? TicketCounts.openCount(counts) : null,
        ticketLine: known ? TicketCounts.format(counts) : ''
      },
      agents: (Array.isArray(agents) ? agents : []).map(agent => ({
        name: agent.name,
        encodedName: agent.encodedName,
        entry: Boolean(agent.entry),
        status: agent.status?.label || ''
      })),
      waiting: leadWaiting ? leadWaiting.title || 'a ticket needs your answer' : '',
      briefScopeHasOthers:
        builtHQStations(this.page?.workspace)?.includes('watchtower') ||
        briefScopeHasOthers(brief && brief.config, this.workspaceId())
    });
  }

  // `tips` is the first-visit view (hqTipView) while the Map's tips are running,
  // else null: then the node is exactly what it always was.
  flowNodeHTML(node, tips = null) {
    const attribute = node.station
      ? node.key === 'brief'
        ? 'data-cmd-flow-node="brief"'
        : 'data-cmd-hq-station="' + escapeHtml(node.station) + '"'
      : 'data-cmd-flow-node="' + escapeHtml(node.key) + '"';
    const tip = tips?.parts.find(part => part.key === partKeyForFlowNode(node));
    return (
      '<li class="ws-cmd-flow-cell">' +
      '<button type="button" class="ws-cmd-flow-node is-' +
      escapeHtml(node.tone) +
      (node.dashed ? ' is-dashed' : '') +
      (tip?.marked ? ' is-tip-marked' : '') +
      '" ' +
      attribute +
      ' aria-label="' +
      escapeHtml(node.accessibleName) +
      '"' +
      (tip ? ' data-hq-tip-part="' + escapeHtml(tip.key) + '"' : '') +
      '>' +
      '<span class="ws-cmd-flow-node-head">' +
      '<span class="ws-cmd-flow-node-name">' +
      escapeHtml(node.label) +
      '</span>' +
      (node.stateWord
        ? '<span class="ws-cmd-flow-node-state">' + escapeHtml(node.stateWord) + '</span>'
        : '') +
      '</span>' +
      (node.subtitle
        ? '<span class="ws-cmd-flow-node-sub">' + escapeHtml(node.subtitle) + '</span>'
        : '') +
      '</button>' +
      (tip?.marked ? this.hqTipMarkHTML(tip.key, node.label) : '') +
      '</li>'
    );
  }

  // The Map's one-line hint on the lead card: open the first time the Map shows
  // during a pending first visit (per browser, remembered like the tips), and
  // gone once closed. Page markup, not the tip box: it has a Close button, so it
  // cannot be a tooltip. It never takes focus.
  hqMapHintOpenNow() {
    if (this.hqTipScope() !== 'flow') return false;
    if (!this.hqMapHintDecided) {
      this.hqMapHintDecided = true;
      if (!this.hqTipLooked()[MAP_HINT_PART]) {
        this.hqMapHintOpen = true;
        writeTipLooked(this.railStorage(), this.workspaceId(), MAP_HINT_PART);
      }
    }
    return Boolean(this.hqMapHintOpen);
  }

  flowHintHTML() {
    if (!this.hqMapHintOpenNow()) return '';
    return (
      '<div class="ws-cmd-flow-hint" data-hq-flow-hint>' +
      '<span class="ws-cmd-flow-hint-text">' +
      escapeHtml(HQ_LABELS.tipMapHint) +
      '</span>' +
      '<button type="button" class="ws-cmd-flow-hint-close" data-hq-flow-hint-close aria-label="' +
      escapeHtml(HQ_LABELS.tipMapHintCloseName) +
      '">' +
      escapeHtml(HQ_LABELS.tipMapHintClose) +
      '</button></div>'
    );
  }

  // Closes the hint without a repaint. `focusLead` is for its own Close button:
  // the pressed button is removed, so focus goes to the lead card beside it.
  closeHQMapHint({ focusLead = false } = {}) {
    if (!this.hqMapHintOpen) return false;
    this.hqMapHintOpen = false;
    this.container?.querySelector?.('[data-hq-flow-hint]')?.remove?.();
    if (focusLead) {
      this.container
        ?.querySelector?.('[data-cmd-flow-node="lead"]')
        ?.focus?.({ preventScroll: true });
    }
    // Stacked, the page below the hint just moved up: a tip that is open follows its part.
    this.hqTipLayer?.refresh?.();
    return true;
  }

  flowLeadHTML(lead, agents) {
    if (!lead) {
      const line = this.emptyRosterWords().line || this.hireOffer().label;
      return (
        '<button type="button" class="ws-cmd-flow-lead is-empty" data-cmd-flow-node="lead" aria-label="' +
        escapeHtml('No lead yet. ' + line) +
        '">' +
        '<span class="ws-cmd-flow-lead-name">No lead yet</span>' +
        '<span class="ws-cmd-flow-node-sub">' +
        escapeHtml(line) +
        '</span></button>'
      );
    }
    const agent = (agents || []).find(item => item.entry) || null;
    return (
      '<button type="button" class="ws-cmd-flow-lead' +
      (lead.waiting ? ' is-waiting' : '') +
      '" data-cmd-flow-node="lead" aria-label="' +
      escapeHtml(lead.accessibleName) +
      '">' +
      '<span class="ws-cmd-flow-lead-head">' +
      this.agentCharacterHTML(agent, 'roster') +
      '<span class="ws-cmd-flow-lead-id">' +
      '<span class="ws-cmd-flow-lead-name">' +
      escapeHtml(lead.name) +
      ' <span class="ws-hq-chip is-lead">' +
      escapeHtml(HQ_LABELS.lead) +
      '</span></span>' +
      '<span class="ws-cmd-flow-node-sub">' +
      escapeHtml(lead.status) +
      '</span>' +
      '</span></span>' +
      (lead.waiting
        ? '<span class="ws-cmd-flow-lead-waiting"><span class="ws-cmd-flow-node-state">' +
          escapeHtml(HQ_LABELS.waitingOnYou) +
          '</span> ' +
          escapeHtml(lead.waiting) +
          '</span>'
        : '') +
      '<span class="ws-cmd-flow-node-sub">' +
      escapeHtml(lead.specialistsLine) +
      '</span>' +
      '</button>'
    );
  }

  // Decorative connectors (FR11, FR12): a stub per node, one spine, arrows.
  // Their geometry is CSS from the fixed node height, so nothing is measured.
  flowLinksHTML(direction, nodes) {
    const count = nodes.length;
    const stubs = nodes
      .map(
        (node, index) =>
          '<span class="ws-cmd-flow-stub' +
          (node.dashed ? ' is-dashed' : '') +
          '" style="--flow-row:' +
          index +
          '"></span>'
      )
      .join('');
    return (
      '<div class="ws-cmd-flow-links is-' +
      direction +
      '" aria-hidden="true" style="--flow-links:' +
      count +
      '">' +
      stubs +
      (count ? '<span class="ws-cmd-flow-spine"></span>' : '') +
      '<span class="ws-cmd-flow-trunk"></span>' +
      '</div>'
    );
  }

  renderHQFlow(agents) {
    const model = this.hqFlowModel(agents);
    const lane = (key, title, body) =>
      '<section class="ws-cmd-flow-lane is-' +
      key +
      '" aria-labelledby="ws-cmd-flow-' +
      key +
      '-title">' +
      '<h3 class="ws-cmd-flow-lane-title" id="ws-cmd-flow-' +
      key +
      '-title">' +
      escapeHtml(title) +
      '</h3>' +
      body +
      '</section>';
    const tips = this.hqTipScope() === 'flow' ? this.hqTipView(model) : null;
    const list = nodes =>
      '<ul class="ws-cmd-flow-nodes">' +
      nodes.map(node => this.flowNodeHTML(node, tips)).join('') +
      '</ul>';
    return (
      '<div class="ws-cmd-flow" data-cmd-flow style="--flow-rows:' +
      Math.max(model.sources.length, model.needs.length, 1) +
      '">' +
      lane('sources', HQ_LABELS.whatOriReads, list(model.sources)) +
      this.flowLinksHTML('in', model.sources) +
      lane(
        'lead',
        HQ_LABELS.yourLeadAgent,
        '<div class="ws-cmd-flow-lead-slot">' +
          this.flowHintHTML() +
          this.flowLeadHTML(model.lead, agents) +
          '</div>'
      ) +
      this.flowLinksHTML('out', model.needs) +
      lane('needs', HQ_LABELS.whatNeedsYou, list(model.needs)) +
      '</div>'
    );
  }

  // A right-lane node or the lead opens the surface the Details page already
  // has for it, over the map (FR14). Source nodes go through
  // runHQStationAction like the Free buildings. Stat modals hand focus back
  // to their trigger themselves; the Needs you window does it through
  // restoreFlowOpenerFocus.
  runFlowNode(key, trigger) {
    switch (key) {
      case 'needs-you':
        this.flowOpener = 'needs-you';
        this.activeMapWindow = 'needs-you';
        this.render();
        this.container
          ?.querySelector?.(
            '.ws-cmd-map-window [data-cmd-hq-needs-action], .ws-cmd-map-window-close'
          )
          ?.focus?.({ preventScroll: true });
        return;
      case 'follow-ups': {
        // The follow-ups panel sits right under the map in Map mode. With
        // nothing in it the panel is hidden, so say so rather than do nothing.
        const host = this.container?.querySelector?.('[data-cmd-followups-host]');
        const panel = host?.querySelector?.('.workspace-followups');
        if (!panel && this.hqFollowUpsCount() === 0) {
          if (typeof window !== 'undefined' && window.Toast?.info) {
            window.Toast.info('Nothing to follow up right now.');
          }
          return;
        }
        this.runHQJump('followups');
        return;
      }
      case 'brief':
        this.openDailyBriefPanel(trigger);
        return;
      case 'tasks':
        this.openStatModal('tasks', trigger);
        return;
      case 'lead':
        this.openStatModal('agents', trigger);
        return;
      default:
    }
  }

  // After a map window a Flow node opened has closed, focus goes back to it.
  restoreFlowOpenerFocus(root) {
    const key = this.flowOpener;
    if (!key || this.activeMapWindow || typeof root?.querySelector !== 'function') return;
    this.flowOpener = '';
    root.querySelector('[data-cmd-flow-node="' + key + '"]')?.focus?.({ preventScroll: true });
  }

  /**
   * A group's Map mode is one surface (group-map-build PRD §10).
   *
   * The scoped Workspace Map fills the operations map, and the group's agents
   * stand on its ground as units beside the member buildings (see
   * detachmentUnits). Only a state that needs an action — no agents, or no
   * Commander — docks as a command post card. Stations keep their saved
   * fractional spots in the same overlay layer the station drag measures
   * against. The toolbar occupies its own row, never covering saved stations.
   * The overlay layer passes pointer events through to the map except on
   * its own controls.
   */
  renderGroupOperationsMap(agents, selected) {
    const entry = agents.find(agent => agent.entry);
    const post = !agents.length
      ? this.renderMapAgentUnits(agents)
      : entry
        ? ''
        : this.renderMapCommandRepair();
    return (
      '<div class="ws-cmd-map-shell is-group' +
      (this.isPersonalHQ() ? ' is-hq' : '') +
      '">' +
      this.renderDetachmentToolbar() +
      (this.isMusicHomeMap()
        ? `<p role="status" data-music-map-notice>${escapeHtml(this.musicMapNotice || '')}</p>`
        : '') +
      '<div class="ws-cmd-opmap is-combined" role="region" aria-label="Group map">' +
      '<div class="ws-cmd-detachment-slot" data-cmd-detachment-slot></div>' +
      '<section class="ws-cmd-map-world is-overlay" data-map-zone="agents" aria-label="Agent units">' +
      (post ? '<div class="ws-cmd-map-command-post">' + post + '</div>' : '') +
      this.renderMapHQStations() +
      '</section>' +
      '<div class="ws-cmd-map-corner"><div class="map-team-dock"></div>' +
      this.mapGiveWorkHTML() +
      '</div></div>' +
      this.renderMapWindow(selected) +
      '</div>'
    );
  }

  // The Map's door into Give work.
  mapGiveWorkHTML() {
    return (
      '<div class="ws-cmd-map-quest-dock">' +
      (this.isGroupWorkspace()
        ? '<div class="ws-cmd-map-member-folders" data-cmd-member-folders hidden></div>'
        : '') +
      // A managed Home's selected linked song shows its card here (song-card
      // PRD FR9); song-card.js fills it. No other map gets the slot.
      (this.groupTemplateStatus?.kind === 'managed_home'
        ? '<div class="song-card-mount ws-cmd-map-song-card" data-cmd-song-card-slot hidden></div>'
        : '') +
      '</div>'
    );
  }

  runMapInventoryAction(sectionKey, triggerButton) {
    const section = String(sectionKey || '').trim();
    if (section === 'systems') {
      this.setCommandViewMode('details', { focus: false });
      this.openSystemTab(this.activeSystemTab || 'triggers');
      return;
    }
    this.runRailPrimaryAction(section, triggerButton);
  }

  // Activating the email station routes by portal state (Mail spin-off FR15):
  //   (c) legacy in-HQ email → open the in-HQ email modal.
  //   (b) an Email Ops workspace exists → navigate to it.
  //   (a) none → deep-link the Construct wizard with the email-ops blueprint
  //       preselected (one creation path; the CTA never creates directly).
  openHQEmailSetup() {
    if (this.hqHasInPlaceEmail()) {
      const hqEmail = window.OriHQEmailSetup;
      if (hqEmail && typeof hqEmail.open === 'function') hqEmail.open();
      return;
    }
    const state = this.emailOpsState();
    if (state.status === 'ready' && state.exists && state.workspaceSlug) {
      this.navigateTo('/workspaces/' + encodeURIComponent(state.workspaceSlug));
      return;
    }
    this.navigateTo('/workspaces?create=1&blueprint=email-ops');
  }

  // navigateTo performs a full navigation, tolerant of environments (tests)
  // without window.location.assign.
  navigateTo(target) {
    if (typeof window === 'undefined' || !window.location) return;
    if (typeof window.location.assign === 'function') window.location.assign(target);
    else window.location.href = target;
  }

  bindOperationsMap() {
    const root = this.container && this.container.querySelector('.ws-cmd-map-shell');
    if (!root) return;
    // The Detachment map lives in real DOM this view owns, so it is re-attached
    // rather than re-rendered (group-map-build FR-5).
    this.syncDetachmentMap();
    if (this.isMusicHomeMap()) void restoreMapSong(this);
    void deliverFindArrival(this);
    // Flow has no positions to drag (PRD 767 FR16).
    const flow = Boolean(root.classList && root.classList.contains('is-flow'));
    if (!flow) this.bindStationDrag(root);
    if (flow) this.restoreFlowOpenerFocus(root);
    root.addEventListener('click', event => {
      const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
      if (event.target.closest('[data-cmd-song-card-hide]')) {
        this.hideDetachmentSongCard();
        return;
      }
      const arrangement = event.target.closest('[data-cmd-map-arrangement]');
      if (arrangement) {
        const value = arrangement.getAttribute('data-cmd-map-arrangement');
        if (value !== this.currentMapArrangement()) this.setMapArrangement(value);
        return;
      }
      if (event.target.closest('[data-hq-flow-hint-close]')) {
        this.closeHQMapHint({ focusLead: true });
        return;
      }
      const flowNode = event.target.closest('[data-cmd-flow-node]');
      if (flowNode) {
        this.runFlowNode(flowNode.getAttribute('data-cmd-flow-node'), flowNode);
        return;
      }
      const needsAction = event.target.closest('[data-cmd-hq-needs-action]');
      if (needsAction) {
        this.runHQNeedsYouAction(needsAction.getAttribute('data-cmd-hq-needs-action'), needsAction);
        return;
      }
      if (event.target.closest('[data-cmd-hq-needs-all]')) {
        this.hqNeedsYouExpanded = true;
        this.render();
        this.container
          ?.querySelector?.('.ws-cmd-map-window [data-cmd-hq-needs-action]')
          ?.focus?.({ preventScroll: true });
        return;
      }
      const folderRoot = event.target.closest('[data-cmd-folder-root]');
      if (folderRoot) {
        const menu = folderRoot.closest('details');
        if (menu) menu.open = false;
        this.openLibrarySetupSheet(
          menu?.querySelector('summary') || folderRoot,
          folderRoot.closest('[data-map-zone="detachment"]'),
          folderRoot.dataset.cmdFolderRoot
        );
        return;
      }
      const frame = event.target.closest('[data-cmd-frame-folder]');
      if (frame) {
        const menu = frame.closest('details');
        if (menu) {
          menu.open = false;
          menu.querySelector('summary')?.focus();
        }
        this.closeMusicFolders();
        if (
          !window.OriWorkspaceMap?.reveal(frame.dataset.cmdFrameFolder, {
            frameFolder: true,
            onSelect: (id, row) => this.selectDetachmentMember(id, row)
          })
        )
          this.announceDetachment('This folder is not visible on the map yet.');
        return;
      }
      const feed = event.target.closest('[data-cmd-home-feed]');
      if (feed) {
        const menu = feed.closest('[data-cmd-add-workspace]');
        if (menu) menu.open = false;
        this.openHomeMapFeed(feed.dataset.cmdHomeFeed);
        return;
      }
      const addFiles = event.target.closest('[data-cmd-add-files]');
      if (addFiles) {
        this.openAddFiles(addFiles);
        return;
      }
      if (event.target.closest('[data-pin-home]')) {
        openHomePin(this);
        return;
      }
      if (event.target.closest('[data-cmd-by-folder]')) {
        void this.toggleMusicFolders();
        return;
      }
      // The active songs with no workspace, together, without choosing them
      // again: the Map's own review, on exactly those songs.
      const setupActive = event.target.closest('[data-cmd-setup-active]');
      if (setupActive) {
        this.openActiveSongsOnMap(
          setupActive,
          setupActive.closest('[data-map-zone="detachment"]') || null
        );
        return;
      }
      const setupProjects = event.target.closest('[data-cmd-setup-projects]');
      if (setupProjects) {
        const menu = setupProjects.closest('details');
        if (menu) menu.open = false;
        // The sheet sits beside the toolbar row, which a run leaves in place;
        // focus returns to the control that opened it.
        this.openLibrarySetupSheet(
          menu?.querySelector('summary') || setupProjects,
          setupProjects.closest('[data-map-zone="detachment"]') || null
        );
        return;
      }
      const groupCreate = event.target.closest('[data-cmd-group-create]');
      const groupLink = event.target.closest('[data-cmd-group-link]');
      if (groupCreate || groupLink) {
        const menu = (groupCreate || groupLink).closest('details');
        const opener = menu.querySelector('summary');
        menu.open = false;
        if (groupCreate) this.openDetachmentBuild(opener);
        else this.openDetachmentPicker();
        return;
      }
      if (event.target.closest('[data-cmd-member-retry]')) {
        const owner = this.page?.membersPanel;
        if (owner?.reload)
          void owner.reload().then(() => {
            if (this.active) this.render();
          });
        return;
      }
      const detachmentBuild = event.target.closest('[data-cmd-detachment-build]');
      if (detachmentBuild) {
        this.openDetachmentBuild(detachmentBuild);
        return;
      }
      const detachmentAdd = event.target.closest('[data-cmd-detachment-add]');
      if (detachmentAdd) {
        if (this.detachmentPickerOpen) this.closeDetachmentPicker();
        else this.openDetachmentPicker();
        return;
      }
      if (this.handleLoadoutClick(event)) return;
      if (event.target.closest('[data-cmd-capability-back]')) {
        this.closeCapabilityInspector();
        return;
      }
      const capabilityTab = event.target.closest('[data-cmd-capability-tab]');
      if (capabilityTab) {
        this.setCapabilityInspectorTab(capabilityTab.getAttribute('data-cmd-capability-tab'));
        return;
      }
      if (event.target.closest('[data-cmd-capability-retry]')) {
        this.retryCapabilityInspector();
        return;
      }
      if (event.target.closest('[data-cmd-capability-start]')) {
        this.startCapabilityMCP();
        return;
      }
      const modelBtn = event.target.closest('[data-cmd-edit-model]');
      if (modelBtn && page && typeof page.openAgentModelModal === 'function') {
        page.openAgentModelModal(modelBtn.getAttribute('data-cmd-edit-model'));
        return;
      }
      if (event.target.closest('[data-cmd-map-give-work]')) {
        page?.showAddTaskModal?.();
        return;
      }
      const closeWindow = event.target.closest('[data-cmd-map-window-close]');
      if (closeWindow) {
        this.activeMapWindow = '';
        this.resetCapabilityInspector();
        this.resetLoadoutPicker();
        this.render();
        return;
      }
      const backdrop = event.target.closest('[data-cmd-map-window-backdrop]');
      if (backdrop && event.target === backdrop) {
        this.activeMapWindow = '';
        this.resetCapabilityInspector();
        this.resetLoadoutPicker();
        this.render();
        return;
      }
      const windowBtn = event.target.closest('[data-cmd-map-window]');
      if (windowBtn) {
        const nextWindow = windowBtn.getAttribute('data-cmd-map-window');
        this.activeMapWindow = this.activeMapWindow === nextWindow ? '' : nextWindow;
        if (this.activeMapWindow !== 'inspector') this.resetCapabilityInspector();
        if (this.activeMapWindow === 'inventory' && !this.mapInventorySection) {
          this.mapInventorySection = 'notes';
        }
        this.render();
        return;
      }
      const parcelBtn = event.target.closest('[data-cmd-map-parcel]');
      if (parcelBtn) {
        void this.mapActivityLayer().openParcel(parcelBtn.getAttribute('data-cmd-map-parcel'));
        return;
      }
      // Checked before the unit's own click: the bubble sits inside the unit.
      const blockedBubble = event.target.closest('[data-cmd-activity-open-task]');
      if (blockedBubble && page && typeof page.openTaskAssistModal === 'function') {
        page.openTaskAssistModal(blockedBubble.getAttribute('data-cmd-activity-open-task'));
        return;
      }
      const library = event.target.closest('[data-map-library]');
      if (library) {
        openDocumentsLibrary(this.page, library);
        return;
      }
      const managerAction = event.target.closest(
        '[data-map-documents-review], [data-map-documents-manager]'
      );
      if (managerAction && this.page?.documentsManager) {
        // Hand off the unit sheet before opening a dialog or the conversation:
        // its backdrop otherwise covers the report the manager just opened.
        this.activeMapWindow = '';
        this.render();
        const marker = this.container.querySelector('.ws-cmd-map-agent.is-command-node');
        marker?.focus({ preventScroll: true });
        if (managerAction.hasAttribute('data-map-documents-review'))
          this.page.documentsManager.review(marker);
        else this.page.documentsManager.open();
        return;
      }
      const selectBtn = event.target.closest('[data-cmd-map-select-agent]');
      if (selectBtn) {
        this.activeMapWindow = 'inspector';
        this.selectAgent(selectBtn.getAttribute('data-cmd-map-select-agent'), { focus: false });
        return;
      }
      const sharedAssistantBtn = event.target.closest('[data-shared-assistant-add]');
      if (sharedAssistantBtn) {
        void this.addSharedAssistantFromOffer(sharedAssistantBtn);
        return;
      }
      const addAgentBtn = event.target.closest('[data-cmd-add-agent]');
      if (addAgentBtn) {
        this.requestHire(addAgentBtn.getAttribute('data-cmd-hire-role'));
        return;
      }
      const addTaskBtn = event.target.closest('[data-cmd-add-task]');
      if (addTaskBtn && page && typeof page.showAddTaskModalForAgent === 'function') {
        page.showAddTaskModalForAgent(addTaskBtn.getAttribute('data-cmd-add-task'));
        return;
      }
      const newSessionBtn = event.target.closest('[data-cmd-map-new-session]');
      if (newSessionBtn && page) {
        if (typeof page.createNewSessionForAgent === 'function') {
          page.createNewSessionForAgent(newSessionBtn.getAttribute('data-cmd-map-new-session'));
        } else if (typeof page.createNewSession === 'function') {
          page.createNewSession();
        }
        return;
      }
      const startTaskBtn = event.target.closest('[data-cmd-map-start-task]');
      if (startTaskBtn) {
        this.startMapQuest(startTaskBtn.getAttribute('data-cmd-map-start-task'));
        return;
      }
      const openTaskBtn = event.target.closest('[data-cmd-open-task]');
      if (openTaskBtn && page && typeof page.openTask === 'function') {
        page.openTask(openTaskBtn.getAttribute('data-cmd-open-task'));
        return;
      }
      const openSessionBtn = event.target.closest('[data-cmd-open-session]');
      if (openSessionBtn && page && typeof page.openSession === 'function') {
        page.openSession(openSessionBtn.getAttribute('data-cmd-open-session'));
        return;
      }
      const agentTabBtn = event.target.closest('[data-cmd-map-agent-tab]');
      if (agentTabBtn) {
        const encodedName = agentTabBtn.getAttribute('data-cmd-agent-name');
        if (encodedName) this.selectAgent(encodedName, { focus: false });
        this.teamExpanded = true;
        this.setCommandViewMode('details', { focus: false });
        this.setActiveAgentTab(agentTabBtn.getAttribute('data-cmd-map-agent-tab'));
        return;
      }
      if (event.target.closest('[data-cmd-open-tickets]')) {
        this.openTicketsView();
        return;
      }
      // Quest Board → shared Backlog drawer handoff (FR52): the drawer opener
      // itself closes this Map window before opening, so the two layers never
      // compete.
      const backlogAddBtn = event.target.closest('[data-cmd-backlog-add]');
      if (backlogAddBtn) {
        this.openBacklogDrawer(backlogAddBtn, { openCapture: true });
        return;
      }
      // Map-window count shortcuts into the Tickets destination. The Details
      // rail has its own handler in bindRail; both route through the same
      // openTicketsFiltered so the two entry points cannot diverge.
      const mapOpenTickets = event.target.closest('[data-cmd-open-tickets]');
      if (mapOpenTickets) {
        this.openTicketsFiltered(mapOpenTickets.getAttribute('data-cmd-open-tickets'));
        return;
      }
      const backlogDrawerBtn = event.target.closest('[data-cmd-open-backlog-drawer]');
      if (backlogDrawerBtn) {
        this.openBacklogDrawer(backlogDrawerBtn);
        return;
      }
      const mapOpenBacklogBtn = event.target.closest('[data-cmd-map-open-backlog]');
      if (mapOpenBacklogBtn) {
        this.openBacklogDrawer(mapOpenBacklogBtn, {
          selectId: mapOpenBacklogBtn.getAttribute('data-cmd-map-open-backlog')
        });
        return;
      }
      const acceptQuestBtn = event.target.closest('[data-cmd-map-accept-quest]');
      if (acceptQuestBtn) {
        this.runMapAcceptQuest(acceptQuestBtn.getAttribute('data-cmd-map-accept-quest'));
        return;
      }
      const modalBtn = event.target.closest('[data-cmd-map-open-modal]');
      if (modalBtn) {
        this.openStatModal(modalBtn.getAttribute('data-cmd-map-open-modal'), modalBtn);
        return;
      }
      const inventoryToggle = event.target.closest('[data-cmd-map-inventory-toggle]');
      if (inventoryToggle) {
        this.activeMapWindow = this.activeMapWindow === 'inventory' ? '' : 'inventory';
        this.mapInventoryOpen = this.activeMapWindow === 'inventory';
        if (!this.mapInventorySection) this.mapInventorySection = 'notes';
        this.render();
        return;
      }
      const inventorySection = event.target.closest('[data-cmd-map-inventory-section]');
      if (inventorySection) {
        this.activeMapWindow = 'inventory';
        this.mapInventoryOpen = true;
        this.mapInventorySection = inventorySection.getAttribute('data-cmd-map-inventory-section');
        this.render();
        return;
      }
      const inventoryAction = event.target.closest('[data-cmd-map-inventory-action]');
      if (inventoryAction) {
        this.runMapInventoryAction(
          inventoryAction.getAttribute('data-cmd-map-inventory-action'),
          inventoryAction
        );
        return;
      }
      const hqStation = event.target.closest('[data-cmd-hq-station]');
      if (hqStation) {
        // A completed drag synthesizes a trailing click on the (now detached)
        // station element; swallow it so dragging never fires the action
        // (FR9). An under-threshold press leaves the flag clear and opens it.
        if (this._suppressStationClick && event.detail !== 0) {
          this._suppressStationClick = false;
          return;
        }
        this.runHQStationAction(hqStation.getAttribute('data-cmd-hq-station'), hqStation, {
          surface: this.isMapStationTrigger(hqStation) ? 'map' : ''
        });
        return;
      }
      const systemTab = event.target.closest('[data-cmd-map-system-tab]');
      if (systemTab) {
        this.setCommandViewMode('details', { focus: false });
        this.openSystemTab(systemTab.getAttribute('data-cmd-map-system-tab'));
        return;
      }
      const itemBtn = event.target.closest('[data-cmd-open-section][data-cmd-item-id]');
      if (itemBtn) {
        this.openRailItem(
          itemBtn.getAttribute('data-cmd-open-section'),
          itemBtn.getAttribute('data-cmd-item-id'),
          itemBtn.getAttribute('data-cmd-item-source')
        );
      }
    });
    if (this.overviewFocus?.menu)
      root.querySelector('[data-cmd-add-workspace] summary')?.focus?.({ preventScroll: true });
    else if (
      [
        'data-cmd-group-create',
        'data-cmd-group-link',
        'data-cmd-home-feed',
        'data-cmd-setup-projects'
      ].includes(this.overviewFocus?.attribute)
    )
      root
        .querySelector('[' + this.overviewFocus.attribute + ']')
        ?.focus?.({ preventScroll: true });
    root.addEventListener('keydown', event => {
      const menu = event.target.closest?.('[data-cmd-add-workspace]');
      if (event.key === 'Escape' && menu?.open) {
        event.preventDefault();
        event.stopPropagation();
        menu.open = false;
        menu.querySelector('summary').focus();
        return;
      }
      if (
        event.key === 'Escape' &&
        this.detachmentPickerOpen &&
        event.target.closest?.('[data-cmd-detachment-picker]')
      ) {
        event.preventDefault();
        event.stopPropagation();
        this.closeDetachmentPicker();
        return;
      }
      if (this.handleLoadoutAddKeydown(event)) return;
      this.handleCapabilityInspectorKeydown(event);
    });
  }

  captureAgentDeckViewState() {
    if (!this.container || typeof this.container.querySelector !== 'function') return;
    const roster = this.container.querySelector('.ws-cmd-roster-list');
    const overview = this.container.querySelector('.ws-cmd-agent-panel-body');
    if (roster) {
      this.agentRosterScroll = {
        top: Number(roster.scrollTop || 0),
        left: Number(roster.scrollLeft || 0)
      };
    }
    if (overview) this.agentOverviewScroll = Number(overview.scrollTop || 0);
  }

  restoreAgentDeckViewState() {
    if (!this.container || typeof this.container.querySelector !== 'function') return;
    const roster = this.container.querySelector('.ws-cmd-roster-list');
    const overview = this.container.querySelector('.ws-cmd-agent-panel-body');
    if (roster) {
      roster.scrollTop = Number(this.agentRosterScroll?.top || 0);
      roster.scrollLeft = Number(this.agentRosterScroll?.left || 0);
    }
    if (overview) overview.scrollTop = this.agentOverviewScroll || 0;

    if (this.pendingAgentFocusKey) {
      const target = this.container.querySelector(
        '[data-agent-key="' + this.pendingAgentFocusKey + '"]'
      );
      if (target && typeof target.focus === 'function') target.focus();
      this.pendingAgentFocusKey = '';
    }
    if (this.pendingAgentTabFocus) {
      const target = this.container.querySelector(
        '[data-cmd-agent-tab="' + this.pendingAgentTabFocus + '"]'
      );
      if (target && typeof target.focus === 'function') target.focus();
      this.pendingAgentTabFocus = '';
    }
  }

  selectAgent(encodedName, { focus = true } = {}) {
    let name = '';
    try {
      name = decodeURIComponent(String(encodedName || ''));
    } catch (_error) {
      name = String(encodedName || '');
    }
    const key = this.normalizeAgentKey(name);
    if (!key) return;
    if (this.selectedAgentKey && this.selectedAgentKey !== key) {
      if (this.capabilityInspector?.open) this.resetCapabilityInspector();
      if (this.loadoutAddOpen) this.resetLoadoutPicker();
    }
    this.selectedAgentKey = key;
    this.agentSelectionInitialized = true;
    this.persistAgentKey(key);
    this.agentOverviewScroll = 0;
    if (focus) this.pendingAgentFocusKey = key;
    this.render();
    this.syncURLState();
  }

  setActiveAgentTab(key, { focus = true } = {}) {
    const normalized = String(key || '').toLowerCase();
    if (!AGENT_TAB_KEYS.includes(normalized)) return;
    this.activeAgentTab = normalized;
    this.agentOverviewScroll = 0;
    if (focus) this.pendingAgentTabFocus = normalized;
    this.render();
  }

  hydrateActiveAgentPrompt({ force = false } = {}) {
    if (this.activeAgentTab !== 'loadout') return;
    const page = this.page || {};
    if (typeof page.ensureAgentPromptData !== 'function') return;
    const groups = this.agentGroups();
    const group = groups.agents.find(
      item => this.normalizeAgentKey(item.key || item.name) === this.selectedAgentKey
    );
    const agent = this.agentViewModel(group);
    if (!agent) return;
    const cached = this.promptCacheEntry(agent);
    if (!force && cached) return;
    if (this.agentPromptLoadingKey === agent.key) return;

    this.agentPromptLoadingKey = agent.key;
    Promise.resolve(page.ensureAgentPromptData(agent.name, force ? { force: true } : {}))
      .catch(() => ({ error: true }))
      .finally(() => {
        if (this.agentPromptLoadingKey === agent.key) this.agentPromptLoadingKey = '';
        if (
          this.active &&
          this.selectedAgentKey === agent.key &&
          this.activeAgentTab === 'loadout'
        ) {
          this.render();
        }
      });
  }

  handleAgentTabKeydown(event) {
    const current = event?.target?.closest?.('[data-cmd-agent-tab]');
    if (!current) return;
    const root = this.container?.querySelector?.('.ws-cmd-agent-tabs');
    const tabs =
      root && typeof root.querySelectorAll === 'function'
        ? Array.from(root.querySelectorAll('[data-cmd-agent-tab]'))
        : [];
    if (!tabs.length) return;
    const index = tabs.indexOf(current);
    let next = index;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    this.setActiveAgentTab(tabs[next].getAttribute('data-cmd-agent-tab'));
  }

  bindGarrison() {
    const root = this.container && this.container.querySelector('.ws-cmd-garrison');
    if (!root) return;
    root.addEventListener('keydown', event => {
      if (this.handleLoadoutAddKeydown(event)) return;
      this.handleAgentTabKeydown(event);
    });
    root.addEventListener('click', event => {
      const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
      if (this.handleLoadoutClick(event)) return;
      const selectBtn = event.target.closest('[data-cmd-select-agent]');
      if (selectBtn) {
        this.selectAgent(selectBtn.getAttribute('data-cmd-select-agent'));
        return;
      }
      const tabBtn = event.target.closest('[data-cmd-agent-tab]');
      if (tabBtn) {
        this.setActiveAgentTab(tabBtn.getAttribute('data-cmd-agent-tab'), { focus: false });
        return;
      }
      const settingsBtn = event.target.closest('[data-cmd-manager-settings]');
      if (settingsBtn) {
        this.openStatModal('settings', settingsBtn);
        return;
      }
      const sharedAssistantBtn = event.target.closest('[data-shared-assistant-add]');
      if (sharedAssistantBtn) {
        void this.addSharedAssistantFromOffer(sharedAssistantBtn);
        return;
      }
      const addAgentBtn = event.target.closest('[data-cmd-add-agent]');
      if (addAgentBtn) {
        this.requestHire(addAgentBtn.getAttribute('data-cmd-hire-role'));
        return;
      }
      const promptBtn = event.target.closest('[data-cmd-view-prompt]');
      if (promptBtn && page && typeof page.openAgentPromptModal === 'function') {
        page.openAgentPromptModal(promptBtn.getAttribute('data-cmd-view-prompt'));
        return;
      }
      const retryBtn = event.target.closest('[data-cmd-retry-prompt]');
      if (retryBtn) {
        this.hydrateActiveAgentPrompt({ force: true });
        return;
      }
      const modelBtn = event.target.closest('[data-cmd-edit-model]');
      if (modelBtn && page && typeof page.openAgentModelModal === 'function') {
        page.openAgentModelModal(modelBtn.getAttribute('data-cmd-edit-model'));
        return;
      }
      const removeBtn = event.target.closest('[data-cmd-remove-agent]');
      if (removeBtn && page && typeof page.removeAgentFromWorkspace === 'function') {
        page.removeAgentFromWorkspace(removeBtn.getAttribute('data-cmd-remove-agent'));
        return;
      }
      const addBtn = event.target.closest('[data-cmd-add-task]');
      if (addBtn && page && page.showAddTaskModalForAgent) {
        page.showAddTaskModalForAgent(addBtn.getAttribute('data-cmd-add-task'));
        return;
      }
      const runBtn = event.target.closest('[data-cmd-run-task]');
      if (runBtn && page && page.executeTask) {
        page.executeTask(runBtn.getAttribute('data-cmd-run-task'));
        return;
      }
      const openBtn = event.target.closest('[data-cmd-open-task]');
      if (openBtn && page && page.openTask) {
        page.openTask(openBtn.getAttribute('data-cmd-open-task'));
        return;
      }
      const sessionBtn = event.target.closest('[data-cmd-open-session]');
      if (sessionBtn && page && page.openSession) {
        page.openSession(sessionBtn.getAttribute('data-cmd-open-session'));
        return;
      }
      const managerBtn = event.target.closest('[data-cmd-open-agent-manager]');
      if (managerBtn)
        this.openStatModal(managerBtn.getAttribute('data-cmd-open-agent-manager'), managerBtn);
    });
  }

  // ---------- right rail ----------
  //
  // The rail is an index: one row per section, and at most one section open
  // (activeRailSection). A row is a toggle spanning the title, count and
  // chevron, plus a "+" where the section can create something. The open
  // section's body sits under its row and starts with the full-verb action.
  //
  // A closed section has no body element at all. On narrow screens the rows
  // and the one body are laid out as grid items of the rail, and a hidden
  // child would still take a cell there.

  /**
   * One rail section in the shared row contract.
   *
   * @param {object} spec
   * @param {string} spec.key - the value of activeRailSection while open
   * @param {string} spec.title
   * @param {number} spec.count
   * @param {string} [spec.className] - the section's own class; CSS and specs select on it
   * @param {{label: string, attr?: string}} [spec.add] - the row "+"; `attr` replaces
   *   the default data-cmd-primary-section
   * @param {{label: string, attr?: string}} [spec.verb] - the body's full-verb action;
   *   `attr` replaces the default data-cmd-section-verb. Never the row's
   *   attribute: a locator that matches the row's one button must keep
   *   matching one.
   * @param {string} [spec.bodyClassName]
   * @param {() => string} spec.body - called only while the section is open
   */
  railPanelHTML(spec) {
    const key = escapeHtml(spec.key);
    const open = this.activeRailSection === spec.key;
    const count = Number(spec.count) || 0;
    const titleId = 'ws-cmd-rail-title-' + key;
    const bodyId = 'ws-cmd-rail-body-' + key;
    const add = spec.add
      ? '<button type="button" class="ws-cmd-panel-action is-icon-only" ' +
        (spec.add.attr || 'data-cmd-primary-section="' + key + '"') +
        ' aria-label="' +
        escapeHtml(spec.add.label) +
        '" title="' +
        escapeHtml(spec.add.label) +
        '">+</button>'
      : '';
    const verb = spec.verb
      ? '<div class="ws-cmd-panel-toolbar">' +
        '<button type="button" class="ws-cmd-panel-action" ' +
        (spec.verb.attr || 'data-cmd-section-verb="' + key + '"') +
        '>' +
        escapeHtml(spec.verb.label) +
        '</button>' +
        '</div>'
      : '';
    return (
      '<section class="ws-cmd-panel' +
      (spec.className ? ' ' + spec.className : '') +
      (open ? ' is-managing' : '') +
      (count ? '' : ' is-empty') +
      '">' +
      '<div class="ws-cmd-panel-head' +
      (add ? '' : ' is-toggle-only') +
      '">' +
      // The heading wraps the button, not the other way round: a button's
      // children lose their roles, and the section names should stay headings.
      '<h4 class="ws-cmd-panel-title">' +
      '<button type="button" class="ws-cmd-panel-toggle" data-cmd-manage-section="' +
      key +
      '" aria-expanded="' +
      (open ? 'true' : 'false') +
      '" aria-controls="' +
      bodyId +
      '">' +
      '<span class="ws-cmd-panel-chevron" aria-hidden="true">▸</span>' +
      '<span class="ws-cmd-panel-name" id="' +
      titleId +
      '">' +
      escapeHtml(spec.title) +
      '</span>' +
      (count || !(this.viewMode === 'details' && this.isPersonalHQ())
        ? '<span class="ws-cmd-panel-count">' + count + '</span>'
        : '') +
      '</button>' +
      '</h4>' +
      add +
      '</div>' +
      (open
        ? '<div class="ws-cmd-panel-body' +
          (spec.bodyClassName ? ' ' + spec.bodyClassName : '') +
          '" id="' +
          bodyId +
          '" role="region" aria-labelledby="' +
          titleId +
          '">' +
          verb +
          spec.body() +
          '</div>'
        : '') +
      '</section>'
    );
  }

  railEmptyHTML(text) {
    return '<div class="ws-cmd-rail-empty">' + escapeHtml(text) + '</div>';
  }

  railItems(list, labelOf, opts) {
    const arr = Array.isArray(list) ? list : [];
    const attr = opts || {};
    return arr.map(it => {
      const label = escapeHtml(labelOf(it));
      const meta = attr.metaOf ? escapeHtml(attr.metaOf(it)) : '';
      const inner =
        '<span class="ws-cmd-rail-t">' +
        label +
        '</span>' +
        (meta ? '<span class="ws-cmd-rail-m">' + meta + '</span>' : '');
      if (attr.href) {
        return (
          '<a class="ws-cmd-rail-item" href="' + escapeHtml(attr.href(it)) + '">' + inner + '</a>'
        );
      }
      if (attr.action) {
        return (
          '<button type="button" class="ws-cmd-rail-item" ' +
          attr.action(it) +
          '>' +
          inner +
          '</button>'
        );
      }
      return '<div class="ws-cmd-rail-item is-static">' + inner + '</div>';
    });
  }

  getWorkspaceProjectPath() {
    const page = this.page || {};
    if (typeof page.getWorkspaceProjectPath === 'function') {
      try {
        return String(page.getWorkspaceProjectPath() || '').trim();
      } catch (err) {
        return '';
      }
    }
    return String((page.workspace && page.workspace.project_path) || '').trim();
  }

  folderDisplayName(path) {
    const normalized = String(path || '').replace(/[\\/]+$/, '');
    const parts = normalized.split(/[\\/]/).filter(Boolean);
    return parts[parts.length - 1] || normalized || 'Project Folder';
  }

  folderRowData() {
    const page = this.page || {};
    const dirs = Array.isArray(page.directories) ? page.directories : [];
    if (dirs.length) return dirs;
    const projectPath = this.getWorkspaceProjectPath();
    if (!projectPath) return [];
    return [
      {
        id: '__project_path__',
        name: this.folderDisplayName(projectPath),
        path: projectPath,
        source: 'project_path',
        isProjectPathOnly: true
      }
    ];
  }

  folderRole(dir) {
    const page = this.page || {};
    if (dir?.id && dir.id === anchorFolder(page.workspace)?.id)
      return { label: 'Anchored folder', className: 'is-project' };
    if (dir && dir.isProjectPathOnly) return { label: 'Project Folder', className: 'is-project' };
    let primaryDirectoryId = '';
    try {
      primaryDirectoryId =
        typeof page.getPrimaryDirectoryId === 'function'
          ? String(page.getPrimaryDirectoryId() || '')
          : '';
    } catch (err) {
      primaryDirectoryId = '';
    }
    let isProject = false;
    try {
      isProject =
        typeof page.isProjectDirectory === 'function'
          ? Boolean(page.isProjectDirectory(dir))
          : false;
    } catch (err) {
      isProject = false;
    }
    if (isProject || (dir && primaryDirectoryId && String(dir.id || '') === primaryDirectoryId)) {
      return { label: 'Project Folder', className: 'is-project' };
    }
    return { label: 'Reference', className: 'is-reference' };
  }

  projectEntryActions() {
    const host = typeof window === 'undefined' ? null : window.WorkspaceSurfaceHost;
    if (!host || typeof host.projectEntryActions !== 'function') return [];
    try {
      return host.projectEntryActions();
    } catch (_error) {
      return [];
    }
  }

  projectEntryActionsHTML() {
    const actions = this.projectEntryActions();
    if (!actions.length) return '';
    return (
      '<div class="ws-cmd-project-actions" role="group" aria-label="Project actions">' +
      actions
        .map(action => {
          const key = escapeHtml(action.key);
          const label = escapeHtml(action.label || 'Project action');
          const reason = escapeHtml(action.disabledReason || action.description || '');
          const badge = action.badge
            ? '<span class="ws-cmd-project-action-badge">' + escapeHtml(action.badge) + '</span>'
            : '';
          const primary =
            '<button type="button" class="ws-cmd-project-action" data-cmd-project-action="' +
            key +
            '" aria-label="' +
            label +
            '" title="' +
            (action.enabled ? escapeHtml(action.description || action.label) : reason) +
            '"' +
            (action.enabled ? '' : ' disabled aria-disabled="true"') +
            '>' +
            label +
            badge +
            '</button>';
          const review = action.badge
            ? '<button type="button" class="ws-cmd-project-action-link" data-cmd-project-surface="' +
              key +
              '" aria-label="Review ' +
              label +
              '">Review</button>'
            : '';
          const setup =
            !action.enabled && action.setupAvailable
              ? '<button type="button" class="ws-cmd-project-action-link" data-cmd-project-setup="' +
                key +
                '" aria-label="Set up ' +
                label +
                '">Set up</button>'
              : '';
          return primary + review + setup;
        })
        .join('') +
      '</div>'
    );
  }

  runProjectEntryAction(kind, key, trigger) {
    const action = this.projectEntryActions().find(item => item.key === key);
    if (!action) return;
    if (kind === 'run' && typeof action.run === 'function') void action.run(trigger);
    if (kind === 'open' && typeof action.open === 'function') void action.open(trigger);
    if (kind === 'setup' && typeof action.setup === 'function') void action.setup(trigger);
  }

  folderRailItems(rows) {
    const arr = Array.isArray(rows) ? rows : [];
    return arr.map(dir => {
      const id = String(dir.id || '');
      const role = this.folderRole(dir);
      const name = dir.title || dir.name || dir.path || 'Unnamed Directory';
      const path = String(dir.path || '');
      const source = String(dir.source || 'reference');
      const inner =
        '<span class="ws-cmd-rail-line"><span class="ws-cmd-rail-t">' +
        escapeHtml(name) +
        '</span>' +
        '<span class="ws-cmd-rail-role ' +
        escapeHtml(role.className) +
        '">' +
        escapeHtml(role.label) +
        '</span></span>' +
        (path ? '<span class="ws-cmd-rail-m">' + escapeHtml(path) + '</span>' : '');
      const missingAnchor = dir.missing && dir.id === anchorFolder(this.page?.workspace)?.id;
      const relink = missingAnchor
        ? '<div class="workspace-anchor-missing" role="status">Folder not found ' +
          '<button type="button" class="ws-cmd-mini-btn" data-cmd-relink-anchor="' +
          escapeHtml(id) +
          '">Relink</button></div>'
        : '';
      const isProject = role.className === 'is-project';
      const projectActions = isProject ? this.projectEntryActionsHTML() : '';
      const protection = isProject ? this.protectionFactHTML() : '';
      let folderRow;
      if (dir.isProjectPathOnly) {
        folderRow = '<div class="ws-cmd-rail-item is-static">' + inner + '</div>';
      } else {
        folderRow =
          '<button type="button" class="ws-cmd-rail-item" data-cmd-open-section="folders" data-cmd-item-id="' +
          escapeHtml(id) +
          '" data-cmd-item-source="' +
          escapeHtml(source) +
          '">' +
          inner +
          '</button>';
      }
      folderRow += relink;
      return projectActions || protection
        ? '<div class="ws-cmd-project-entry-row">' +
            folderRow +
            protection +
            projectActions +
            '</div>'
        : folderRow;
    });
  }

  fileRowData() {
    const page = this.page || {};
    return Array.isArray(page.files) ? page.files : [];
  }

  fileTitle(file) {
    return String(file?.title || file?.file_meta?.name || file?.name || 'Untitled File');
  }

  formatFileDate(value) {
    const raw = String(value || '').trim();
    if (!raw) return '';
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  }

  fileMeta(file) {
    const page = this.page || {};
    const parts = [];
    const size = Number(file?.file_meta?.size || file?.size || 0);
    if (size > 0 && typeof page.formatFileSize === 'function') {
      try {
        parts.push(page.formatFileSize(size));
      } catch (err) {
        /* keep going */
      }
    }
    const folder = String(file?.file_meta?.relative_path || file?.relative_path || '').trim();
    if (folder) parts.push(folder);
    const when = this.formatFileDate(file?.created_at || file?.updated_at);
    if (when) parts.push(when);
    if (file?.file_meta?.status === 'missing') parts.unshift('Missing');
    return parts.join(' · ');
  }

  fileRailItems(files) {
    const arr = Array.isArray(files) ? files : [];
    return arr.map(file => {
      const id = String(file?.id || file?.file_meta?.name || this.fileTitle(file));
      const title = this.fileTitle(file);
      const meta = this.fileMeta(file);
      const missingClass = file?.file_meta?.status === 'missing' ? ' is-missing' : '';
      return (
        '<button type="button" class="ws-cmd-rail-item' +
        missingClass +
        '" data-cmd-open-section="files" data-cmd-item-id="' +
        escapeHtml(id) +
        '">' +
        '<span class="ws-cmd-rail-t">' +
        escapeHtml(title) +
        '</span>' +
        (meta ? '<span class="ws-cmd-rail-m">' + escapeHtml(meta) + '</span>' : '') +
        '</button>'
      );
    });
  }

  renderFilesPanel() {
    const files = this.fileRowData();
    return this.railPanelHTML({
      key: 'files',
      title: 'Files',
      count: files.length,
      className: 'ws-cmd-files-panel',
      add: { label: 'Upload file' },
      verb: { label: 'Upload' },
      body: () =>
        '<button type="button" class="ws-cmd-files-drop" data-cmd-file-drop>Drop files here or click Upload</button>' +
        '<button type="button" class="ws-cmd-files-browse" data-cmd-open-section="files" data-cmd-item-id="__workspace_files__">Browse workspace files</button>' +
        (this.fileRailItems(files).join('') || this.railEmptyHTML('No files yet.'))
    });
  }

  systemTabs() {
    // Capability providers (MCP/Skills/Plugins) + Find Tools now live in the header Tools
    // stat-box manager; Manager Settings → entry-agent modal; Goal Settings → "Set Goal";
    // Intent & Setup → header description edit; Memory → the Memory station. Systems
    // keeps only workspace automation.
    return [
      {
        key: 'triggers',
        label: 'Triggers',
        tabId: 'workspace-detail-config-triggers-tab',
        host: 'config'
      },
      // Same catalog node the Tools modal mounts — one implementation reached
      // from both entry points (FR-17, FR-100).
      { key: 'capabilities', label: 'Capabilities', tabId: '', host: 'capabilities' }
    ];
  }

  // Sub-tabs of the header Tools stat-box modal: the three capability providers plus the
  // Find Tools discovery surface. MCP/Skills/Plugins mount the config panel; Find Tools
  // mounts the tools card.
  toolsTabs() {
    return [
      { key: 'mcp', label: 'MCP', tabId: 'workspace-detail-config-mcp-tab', host: 'config' },
      {
        key: 'skills',
        label: 'Skills',
        tabId: 'workspace-detail-config-skills-tab',
        host: 'config'
      },
      {
        key: 'plugins',
        label: 'Plugins',
        tabId: 'workspace-detail-config-plugins-tab',
        host: 'config'
      },
      { key: 'find', label: 'Find Tools', tabId: '', host: 'tools' },
      // Built-in capabilities are listed separately from MCP/Skills/Plugins on
      // purpose (FR-16): they are part of Ori rather than something the user
      // connects, and they carry an install lifecycle those providers do not.
      { key: 'capabilities', label: 'Capabilities', tabId: '', host: 'capabilities' },
      {
        key: 'calendar',
        label: 'Calendar',
        tabId: 'workspace-detail-config-calendar-tab',
        host: 'config'
      }
    ];
  }

  toolsTab(key) {
    const normalized = String(key || '').trim();
    return this.toolsTabs().find(tab => tab.key === normalized) || this.toolsTabs()[0];
  }

  // Config-pane tab ids for surfaces that are reached from outside the Systems rail
  // (header stat-box MCP/Skills managers, the entry-agent Manager Settings modal, and
  // the header intent editor). Kept separate from systemTabs() on purpose.
  configTabIdFor(key) {
    switch (String(key || '')) {
      case 'mcp':
        return 'workspace-detail-config-mcp-tab';
      case 'skills':
        return 'workspace-detail-config-skills-tab';
      case 'plugins':
        return 'workspace-detail-config-plugins-tab';
      case 'settings':
        return 'workspace-detail-config-settings-tab';
      case 'mission':
        return 'workspace-detail-config-mission-tab';
      case 'triggers':
        return 'workspace-detail-config-triggers-tab';
      case 'intent':
        return 'workspace-detail-config-intent-tab';
      case 'calendar':
        return 'workspace-detail-config-calendar-tab';
      case MEMORY_STATION:
        return 'workspace-detail-config-memory-tab';
      default:
        return '';
    }
  }

  systemTab(key) {
    const normalized = String(key || '').trim();
    return this.systemTabs().find(tab => tab.key === normalized) || this.systemTabs()[0];
  }

  // No "+" and no body verb: there is nothing to create, and the old header
  // "Open" only opened this section, which the row toggle now does.
  renderSystemsPanel() {
    const tabs = this.systemTabs();
    return this.railPanelHTML({
      key: 'systems',
      title: 'Systems',
      count: tabs.length,
      className: 'ws-cmd-systems-panel',
      bodyClassName: 'ws-cmd-systems-body',
      body: () => {
        const active = this.systemTab(this.activeSystemTab);
        const tabButtons = tabs
          .map(
            tab =>
              '<button type="button" class="ws-cmd-system-tab' +
              (tab.key === active.key ? ' is-active' : '') +
              '" data-cmd-system-tab="' +
              escapeHtml(tab.key) +
              '" aria-selected="' +
              (tab.key === active.key ? 'true' : 'false') +
              '">' +
              escapeHtml(tab.label) +
              '</button>'
          )
          .join('');
        return (
          '<div class="ws-cmd-system-tabs" role="tablist" aria-label="Workspace systems">' +
          tabButtons +
          '</div>' +
          '<div class="ws-cmd-system-host" data-cmd-system-host>' +
          '<div class="ws-cmd-rail-empty">Loading ' +
          escapeHtml(active.label) +
          '...</div>' +
          '</div>'
        );
      }
    });
  }

  async loadHomeMapFolders() {
    const id = this.workspaceId();
    const token = (this.homeMapFolderToken || 0) + 1;
    this.homeMapFolderToken = token;
    let data = null;
    if (this.groupTemplateStatus?.kind === 'managed_home' && id) {
      try {
        const response = await fetch(
          `/api/workspaces/${encodeURIComponent(id)}/assistant-program/map-folders`,
          { cache: 'no-store' }
        );
        if (response.ok) data = await response.json();
      } catch {
        /* Failed reads offer no controls. */
      }
    }
    if (id !== this.workspaceId() || token !== this.homeMapFolderToken) return;
    this.homeMapFolders = data && { ...data, homeID: id };
    this.syncHomeFeedControls();
    this.syncSetupProjectsChip();
  }

  canFeedHome() {
    return (
      this.groupTemplateStatus?.kind === 'managed_home' &&
      this.homeMapFolders?.can_add_folder === true &&
      this.homeMapFolders.homeID === this.workspaceId()
    );
  }

  homeFeedControlsHTML() {
    if (!this.canFeedHome()) return '';
    return '<button type="button" class="ws-cmd-view-btn" data-cmd-home-feed="">From a folder…</button>';
  }

  syncHomeFeedControls() {
    const slot = this.container?.querySelector?.('[data-cmd-home-feed-slot]');
    const html = this.homeFeedControlsHTML();
    if (slot && slot.innerHTML !== html) slot.innerHTML = html;
    const names = this.container?.querySelector?.('[data-cmd-folder-names]');
    if (names) {
      const markup = this.mapFolderNamesHTML();
      if (names._folderMarkup !== markup) {
        const wasOpen = names.querySelector('details')?.open;
        names.innerHTML = markup;
        names._folderMarkup = markup;
        const more = names.querySelector('details');
        if (more && wasOpen) more.open = true;
      }
    }
  }

  mapFolderNamesHTML() {
    const owner = this.page?.membersPanel;
    const count = owner?.group && !owner.readFailed ? this.detachmentMemberCount() : null;
    const base = count !== null && isBase(owner.group);
    const projects = base
      ? flattenWorkspaceTree(owner.group.children).filter(row => !isGroupRow(row)).length
      : count;
    const songs =
      base && owner.group.navigation_kind === 'music'
        ? ' · ' +
          (this.mapSongCount === undefined
            ? 'Loading songs…'
            : this.mapSongCount || 'Song count unavailable')
        : '';
    const summary = base
      ? `<span class="ws-cmd-base-count">${projects} ${projects === 1 ? 'workspace' : 'workspaces'}${escapeHtml(songs)}</span>`
      : '';
    if (
      count !== null &&
      this.homeMapFolders?.homeID === this.workspaceId() &&
      this.groupTemplateStatus?.kind === 'managed_home'
    ) {
      const pending = this.canFeedHome()
        ? pendingHomeFeeds(this.pendingHomeFeeds || [], this.workspaceId())
        : [];
      const chips = homeFolderChips(
        this.homeMapFolders,
        pending,
        this.currentMemberFolderAgents().views
      );
      if (chips) return summary + chips;
    }
    if (base) {
      return summary;
    }
    return (
      '<span class="ws-cmd-map-group-bar-label">Linked workspaces</span>' +
      `<span class="ws-cmd-map-zone-count" title="Members" aria-label="${count === null ? 'Workspace count unavailable' : count + (count === 1 ? ' member' : ' members')}">${count ?? '—'}</span>`
    );
  }

  openHomeMapFeed(runID) {
    if (!this.canFeedHome() || this.homeFeedDialog?.open) return;
    const homeID = this.workspaceId();
    const mode = this.viewMode;
    const current = () =>
      this.active &&
      this.viewMode === mode &&
      !this.page?._destroyed &&
      this.workspaceId() === homeID;
    this.homeFeedDialog = openHomeFeed({
      homeID,
      runID,
      current,
      navigate: route => this.navigateTo(route),
      onStarted: () => {
        if (current()) void this.handleWorkspacesChanged({});
      },
      onClose: () => {
        this.homeFeedDialog = null;
        if (current()) this.handleFolderAgentChanged();
      },
      restoreFocus: () =>
        this.container?.querySelector?.('[data-cmd-add-workspace] > summary')?.focus()
    });
  }

  detachmentMemberCount() {
    const panel = this.page && this.page.membersPanel;
    const group = panel && panel.group;
    if (!group || !Array.isArray(group.children)) return 0;
    return group.children.length;
  }

  // Reload the group's members and repaint. The scoped map re-mounts by itself
  // when the member snapshot actually changed (see syncDetachmentMap), so a
  // signal about an unrelated workspace costs one tree fetch and no re-mount.
  async handleWorkspacesChanged(event) {
    if (!this.isGroupWorkspace()) return this.page?.loadChildren?.();
    const panel = this.page && this.page.membersPanel;
    if (!panel || typeof panel.reload !== 'function') return;
    const created = String((event && event.detail && event.detail.workspaceId) || '');
    if (created) this.pendingDetachmentSelectionId = created;
    await panel.reload();
    void this.loadHomeMapFolders();
    void this.detachmentFolderSelection?.refresh();
    this.render();
  }

  // ---------- Detachment map (group-map-build FR-1 – FR-6, PRD §10) ----------

  /**
   * The Detachment toolbar that rides on a group's combined map.
   *
   * It draws no tiles: the scoped Workspace Map is mounted into a host that is
   * moved into the combined surface's slot after every render (see
   * syncDetachmentMap). Non-group workspaces never render it, so they get no
   * map and no layout request (FR-2).
   */
  renderDetachmentToolbar() {
    if (!this.isGroupWorkspace()) return '';
    const owner = this.page?.membersPanel;
    const count = owner?.group && !owner.readFailed ? this.detachmentMemberCount() : null;
    return (
      '<div class="ws-cmd-map-group-bar' +
      (count === 0 ? ' is-empty' : '') +
      (baseKind(this) ? ' has-base-landmarks' : '') +
      '" data-map-zone="detachment" role="toolbar" aria-label="Group map controls">' +
      addFilesButtonHTML() +
      '<button type="button" class="ws-cmd-nav-btn" data-find-on-map aria-haspopup="dialog">Find on map</button>' +
      (owner?.group?.home_pins_unavailable && !owner.readFailed
        ? '<span role="status">Home pins unavailable. Refresh this map to try again.</span>'
        : owner?.group?.home_pins && isBase(owner.group) && !owner.readFailed
          ? '<button type="button" class="ws-cmd-nav-btn" data-pin-home aria-haspopup="dialog" disabled>Pin to Home</button>'
          : '') +
      '<span class="ws-map-folder-names" data-cmd-folder-names>' +
      this.mapFolderNamesHTML() +
      '</span>' +
      '<span data-cmd-folder-toggle-slot' +
      (this.canBrowseMusicFolders() ? '' : ' hidden') +
      '>' +
      this.musicFolderToggleHTML() +
      '</span>' +
      // Projects on the Home's shelf not on the map yet: set up from here.
      // Its own slot, refreshed in place when the count arrives.
      '<span class="ws-cmd-map-setup-slot" data-cmd-setup-projects-slot>' +
      setupProjectsChipHTML(this.homeWideSetupState(), count, baseKind(this) === 'studio') +
      '</span>' +
      addWorkspaceMenuHTML(this) +
      (count === null
        ? '<p class="ws-cmd-member-read-state" role="status"><span>Workspace map is loading or unavailable.</span> <button type="button" class="ws-cmd-agent-action" data-cmd-member-retry>Retry membership</button></p>'
        : '') +
      '<div class="ws-cmd-detachment-picker" data-cmd-detachment-picker' +
      (this.detachmentPickerOpen ? '' : ' hidden') +
      '></div>' +
      '</div>'
    );
  }

  // Build and Add existing are always offered and never disabled: neither
  // touches the map layout until the workspace exists, so a read-only layout
  // does not stop either of them (FR-4, FR-11).
  detachmentZoneActionsHTML() {
    return (
      '<button type="button" class="ws-cmd-map-zone-action is-primary" data-cmd-detachment-build>' +
      'Build</button>' +
      '<button type="button" class="ws-cmd-map-zone-action" data-cmd-detachment-add aria-expanded="' +
      (this.detachmentPickerOpen ? 'true' : 'false') +
      '">Add existing…</button>'
    );
  }

  syncDetachmentAddExpanded() {
    const button =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('[data-cmd-detachment-add]')
        : null;
    if (button && typeof button.setAttribute === 'function') {
      button.setAttribute('aria-expanded', this.detachmentPickerOpen ? 'true' : 'false');
    }
  }

  // Open the shared creator with this group locked as the destination. No
  // coordinate is held: a header Build takes the automatic placement the map
  // already gives a new member (FR-13).
  openDetachmentBuild(invoker) {
    const map = typeof window === 'undefined' ? null : window.OriWorkspaceMap;
    if (map && typeof map.cancelBuild === 'function') map.cancelBuild();
    this.openGroupCreator({ entryPoint: 'group_command_build', invoker });
  }

  openGroupCreator({ entryPoint, invoker } = {}) {
    const manager = typeof window === 'undefined' ? null : window.sessionManager;
    if (!manager || typeof manager.showAddWorkspaceModal !== 'function') return false;
    const ws = (this.page && this.page.workspace) || {};
    this.bindGroupCreatorReturn();
    manager.showAddWorkspaceModal({
      parentId: this.workspaceId(),
      parentName: String(ws.name || ''),
      parentLocked: true,
      entryPoint: entryPoint || 'group_command_build',
      // The user is arranging this group's map; a successful create returns
      // here rather than opening the new workspace (FR-18).
      mapOrigin: true,
      invoker: invoker || null
    });
    return true;
  }

  bindGroupCreatorReturn() {
    if (typeof document === 'undefined') return;
    const modal = document.getElementById?.('addFolderModal');
    if (!modal?.addEventListener) return;
    this.groupCreatorFocusCleanup?.();
    const id = this.workspaceId();
    const cleanup = () => {
      modal.removeEventListener('hidden.bs.modal', closed);
      this.groupCreatorFocusCleanup = null;
    };
    const closed = () => {
      // Child agent setup and map placement are suspension, not cancellation.
      if (modal.dataset?.suspendedForAgentSetup || modal.dataset?.suspendedForMapPlacement) return;
      cleanup();
      if (
        !this.active ||
        this.page?._destroyed ||
        this.workspaceId() !== id ||
        document.querySelector('.modal.show, dialog[open]') ||
        workspaceOverlayCoordinator().activeModal?.()
      )
        return;
      this.container
        ?.querySelector('[data-cmd-add-workspace] > summary')
        ?.focus?.({ preventScroll: true });
    };
    this.groupCreatorFocusCleanup = cleanup;
    modal.addEventListener('hidden.bs.modal', closed);
  }

  // Add existing: the members panel owns the eligible-target rule and the
  // membership PATCH, so the zone borrows its picker rather than writing a
  // second one (FR-24, FR-25).
  openDetachmentPicker({ focus = true } = {}) {
    const panel = this.page && this.page.membersPanel;
    const host =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('[data-cmd-detachment-picker]')
        : null;
    if (!panel || !host || typeof panel.renderAddPickerInto !== 'function') return false;
    const choice = host.querySelector?.('[data-member-add-select]');
    const draft =
      choice && typeof choice.value === 'string'
        ? {
            value: choice.value,
            focused: typeof document !== 'undefined' && document.activeElement === choice
          }
        : this.detachmentPickerDraft;
    if (focus) this.detachmentPickerEpoch = (this.detachmentPickerEpoch || 0) + 1;
    const epoch = this.detachmentPickerEpoch;
    const workspaceId = this.workspaceId();
    const current = () =>
      this.detachmentPickerOpen &&
      epoch === this.detachmentPickerEpoch &&
      workspaceId === this.workspaceId() &&
      !this.page?._destroyed;
    this.detachmentPickerOpen = true;
    host.hidden = false;
    this.syncDetachmentAddExpanded();
    panel.renderAddPickerInto(host, {
      focus,
      onAdded: id => {
        if (!current()) return;
        this.closeDetachmentPicker({ restoreFocus: true });
        this.pendingDetachmentSelectionId = String(id || '');
        void this.handleWorkspacesChanged({ detail: { workspaceId: id } });
      },
      onCancel: () => {
        if (current()) this.closeDetachmentPicker({ restoreFocus: true });
      }
    });
    const restored = host.querySelector?.('[data-member-add-select]');
    if (draft && restored) {
      restored.value = draft.value;
      const confirm = host.querySelector('[data-member-add-confirm]');
      if (!restored.value && confirm) {
        confirm.disabled = true;
        const notice = document.createElement('p');
        notice.setAttribute('role', 'status');
        notice.textContent = 'That workspace is no longer available. Choose another workspace.';
        host.appendChild(notice);
        restored.addEventListener('change', () => {
          confirm.disabled = !restored.value;
          if (restored.value) notice.remove();
        });
      }
      if (!focus && draft.focused) restored.focus?.({ preventScroll: true });
    }
    return true;
  }

  /**
   * The screen space the combined map's overlays occupy, measured after render.
   *
   * Top: the lowest of New Quest, the Detachment toolbar, and the tool belt.
   * Left: the command post card, when one is docked (no agents yet, or no
   * Commander), so no building opens hidden under it. Agents themselves stand
   * on the map and need no inset. It is skipped only if the card somehow covers
   * most of the map, where framing around it would leave nothing to frame into.
   */
  detachmentFrameInsets() {
    const none = { top: 0, left: 0 };
    const root =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('.ws-cmd-opmap.is-combined')
        : null;
    if (!root || typeof root.getBoundingClientRect !== 'function') return none;
    const base = root.getBoundingClientRect();
    if (!base || !base.width || !base.height) return none;
    const rectOf = selector => {
      const el = this.container.querySelector(selector);
      if (!el || typeof el.getBoundingClientRect !== 'function') return null;
      const rect = el.getBoundingClientRect();
      return rect && rect.width && rect.height ? rect : null;
    };
    const gap = 12;
    const stations = Array.from(root.querySelectorAll?.('.ws-cmd-map-hq-station') || [])
      .map(node => node.getBoundingClientRect())
      .filter(rect => rect.height && rect.bottom - base.top <= base.height * 0.6);
    // On a Base, frame between the two side controls on desktop. On a
    // phone the vacant manager card sits above the landmarks instead of
    // taking half the available width as well as the upper band.
    const room = baseKind(this);
    const narrow = room && base.width < 560;
    let right = 0;
    const above = stations.filter(rect => {
      if (!room || narrow || rect.left < base.left + 0.7 * base.width) return true;
      right = Math.max(right, base.left + base.width - rect.left + gap);
      return false;
    });
    const post = rectOf('.ws-cmd-map-command-post');
    if (narrow && post) above.push(post);
    const top = ['.ws-cmd-map-group-bar', '.ws-cmd-map-toolbar']
      .map(rectOf)
      .filter(Boolean)
      .concat(above)
      .reduce((lowest, rect) => Math.max(lowest, rect.bottom - base.top + gap), 0);
    const postRight = post && !narrow ? post.right - base.left + gap : 0;
    return {
      ...(right ? { right: Math.round(right) } : {}),
      top: Math.round(top),
      left: postRight > 0 && postRight < base.width * 0.6 ? Math.round(postRight) : 0
    };
  }

  // The toolbar button toggles, which is also the way out of the "No eligible
  // workspaces to add." message, which has no Cancel of its own.
  closeDetachmentPicker({ restoreFocus = false } = {}) {
    this.detachmentPickerOpen = false;
    this.detachmentPickerEpoch = (this.detachmentPickerEpoch || 0) + 1;
    this.detachmentPickerDraft = null;
    this.syncDetachmentAddExpanded();
    const host =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('[data-cmd-detachment-picker]')
        : null;
    if (!host) return;
    const hadFocus = typeof document !== 'undefined' && host.contains?.(document.activeElement);
    host.hidden = true;
    host.innerHTML = '';
    if (restoreFocus || hadFocus) {
      const opener =
        this.container.querySelector('[data-cmd-add-workspace] > summary') ||
        this.container.querySelector('[data-cmd-detachment-add]');
      opener?.focus?.({ preventScroll: true });
    }
  }

  // The rows the scoped map draws from: the members panel's tree, shaped the
  // way Home shapes it, so both surfaces hand the map the same thing.
  detachmentSnapshot() {
    const panel = this.page && this.page.membersPanel;
    const tree = (panel && !panel.readFailed && Array.isArray(panel.tree) && panel.tree) || [];
    const workspaces = flattenWorkspaceTree(tree);
    return { tree, workspaces, metadata: buildMapMetadata(workspaces, tree) };
  }

  // What the mounted map is currently showing. A re-mount costs the camera and
  // the selection, so it happens only when membership actually changed.
  detachmentMountKey(workspaces, units = [], landmarks = []) {
    const groupId = this.workspaceId();
    const map = typeof window === 'undefined' ? null : window.OriWorkspaceMap;
    const scoped =
      map && typeof map.scopeWorkspacesToGroup === 'function'
        ? map.scopeWorkspacesToGroup(workspaces, groupId)
        : workspaces;
    return (
      groupId +
      '::' +
      JSON.stringify(
        scoped.map(row => [
          row.id,
          row.parent_id,
          row.name,
          row.folder_slug,
          row.navigation_kind,
          row.home_pins,
          row.home_pins_unavailable
        ])
      ) +
      // Who stands on the ground is structure too: a hired or removed agent, or
      // a new Commander, needs a place to stand.
      '::' +
      units.map(unit => unit.id + (unit.commander ? '*' : '')).join('|') +
      '::' +
      JSON.stringify(landmarks) +
      // The empty lot's library count is drawn by the mount, so a changed
      // count is a reason to re-mount too.
      '::' +
      JSON.stringify(this.detachmentMemberCount() ? null : this.libraryEmptyState || null) +
      // A linked song's facts are drawn on its tile's meta line by the mount.
      '::' +
      JSON.stringify(this.detachmentSongFacts || {}) +
      // So are its agents' faces, which arrive after the tree.
      '::' +
      this.detachmentFacesSignature(scoped)
    );
  }

  /**
   * A member building wears its agents' faces, as on Home's map. The face is
   * the agent's saved appearance from the page's agent catalog, drawn by the
   * renderer Home uses; until the catalog answers the slot stays empty rather
   * than showing a face that is not the agent's. Never a link: the agents are
   * the member's own.
   */
  memberAgentPortraitHTML(name, isCommander, options = {}) {
    const page = this.page || {};
    const record = typeof page.getAgentProfile === 'function' ? page.getAgentProfile(name) : null;
    return homeAgentPortraitHTML(
      name,
      record || undefined,
      !page.agentCatalogLoaded,
      isCommander,
      globalThis.window,
      { className: options.className }
    );
  }

  /**
   * What decides those faces, as text: a change re-mounts the map once (the
   * faces are drawn by the mount). Built from the saved appearances, never
   * from markup, which need not be the same twice.
   */
  detachmentFacesSignature(rows) {
    const page = this.page || {};
    const win = globalThis.window;
    const names = new Set();
    (Array.isArray(rows) ? rows : []).forEach(row =>
      nodeAgentNames(row).forEach(name => names.add(name))
    );
    if (!names.size) return '';
    const profile = name =>
      typeof page.getAgentProfile === 'function' ? page.getAgentProfile(name) : null;
    return (
      (page.agentCatalogLoaded ? 'c' : '') +
      (win?.RoleCatalog?.isLoaded?.() ? 'r' : '') +
      '|' +
      [...names]
        .sort()
        .map(name => {
          const appearance = profile(name)?.appearance || null;
          const character = String(appearance?.character?.catalog_id || '');
          return (
            name +
            ':' +
            JSON.stringify(appearance) +
            (character && win?.CharacterCatalog?.get?.(character) ? ':k' : '')
          );
        })
        .join('|')
    );
  }

  /**
   * A managed Home's linked songs' facts for their tiles (song-card PRD FR10),
   * from the Home's roster: the same text Home's own map shows. Anything else,
   * or an unreadable roster, leaves the tiles as they were.
   */
  async loadDetachmentSongFacts() {
    const workspaceId = this.workspaceId();
    const status = this.groupTemplateStatus;
    let next = {};
    if (workspaceId && status && status.kind === 'managed_home') {
      try {
        const response = await fetch(rosterURL(workspaceId), {
          headers: { Accept: 'application/json' },
          cache: 'no-store'
        });
        if (!response.ok) return;
        const body = await response.json();
        next = songFactsSnapshot(
          { [workspaceId]: Array.isArray(body?.rows) ? body.rows : [] },
          { [workspaceId]: body?.words }
        );
      } catch (err) {
        return;
      }
    }
    if (this.workspaceId() !== workspaceId) return;
    if (JSON.stringify(next) === JSON.stringify(this.detachmentSongFacts || {})) return;
    this.detachmentSongFacts = next;
    if (this.active) this.syncDetachmentMap();
  }

  isMusicHomeMap() {
    const status = this.groupTemplateStatus;
    return (
      status?.kind === 'managed_home' &&
      status.program_id === 'music-producer-assistant' &&
      status.provider?.plugin_id === 'music-project-management' &&
      status.workspace_id === this.workspaceId()
    );
  }

  focusMapMember(tile) {
    tile?.focus?.({ preventScroll: true });
    // On narrow screens the toolbar and folder card can fill the page.
    // Scroll the page to the canvas, leaving its world coordinates alone.
    const rect = tile?.getBoundingClientRect?.();
    if (rect && (rect.top < 0 || rect.bottom > window.innerHeight)) {
      this.detachmentMapEl?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
    }
  }

  revealFindMember(id) {
    const map = window.OriWorkspaceMap;
    if (map?.getScopeGroupId() !== this.workspaceId()) return null;
    const grouped = this.musicFolders;
    const tile = Array.from(
      (grouped || this.detachmentMapEl)?.querySelectorAll(
        grouped
          ? '[data-folder-workspace]'
          : '.ws-map-tile[data-ws-id], .ws-map-district-tag[data-ws-id]'
      ) || []
    ).find(el => (el.dataset.folderWorkspace || el.dataset.wsId) === id);
    if (!tile || !map.reveal(id, { frameFolder: true })) return null;
    paintHomePin(this);
    if (grouped && tile.closest('details')) tile.closest('details').open = true;
    return () => (grouped ? tile.focus() : this.focusMapMember(tile));
  }

  revealMusicProject(row, view) {
    if (!this.isMusicHomeMap() || view.homeID !== this.workspaceId() || view.entryID !== row.id)
      return null;
    const id = row.workspace_id;
    const focus = this.revealFindMember(id);
    if (!focus) return null;
    this.detachmentFolderRow = null;
    void this.memberFolderSelection().select('');
    this.detachmentSongRead = Symbol();
    this.detachmentSongCardHidden = '';
    this.detachmentSongCardId = id;
    this.musicMapNotice = '';
    const notice = this.container.querySelector('[data-music-map-notice]');
    if (notice) notice.textContent = '';
    (this.detachmentSongCards ??= new Map()).set(id, view);
    this.paintDetachmentSongCard();
    return focus;
  }

  /**
   * The map's selection changed. A workspace directly under a managed Home is
   * a song candidate; the server decides, and `linked:false` shows nothing.
   */
  selectDetachmentMember(id, row, { fromMount = false } = {}) {
    paintHomePin(this);
    if (!fromMount) this.musicResumeTurn = Symbol();
    const homeId = this.workspaceId();
    const folders = this.memberFolderSelection();
    if (!fromMount) this.detachmentFoldersHidden = '';
    const rows = this.detachmentSnapshot().workspaces;
    let parent = row?.parent_id;
    const seen = new Set();
    while (parent && parent !== homeId && !seen.has(parent)) {
      seen.add(parent);
      parent = rows.find(item => item.id === parent)?.parent_id;
    }
    this.detachmentFolderRow = row && !isGroupRow(row) && parent === homeId ? row : null;
    void folders.select(this.detachmentFolderRow && id !== this.detachmentFoldersHidden ? id : '');
    this.paintDetachmentFolders();
    const candidate =
      Boolean(id && row && homeId) &&
      (row.parent_id === homeId || (parent === homeId && this.isMusicHomeMap())) &&
      !isGroupRow(row) &&
      this.groupTemplateStatus?.kind === 'managed_home';
    // A click on a tile (even the same one) brings a hidden card back.
    if (!fromMount) this.detachmentSongCardHidden = '';
    this.detachmentSongCardError = '';
    if (candidate && this.isMusicHomeMap()) this.detachmentSongCards?.delete(id);
    this.detachmentSongCardId = candidate ? id : '';
    this.paintDetachmentSongCard();
    if (candidate) void this.loadDetachmentSongCard(id);
  }

  memberFolderSelection() {
    if (!this.detachmentFolderSelection) {
      this.detachmentFolderSelection = createMapFolderSelection({
        onChange: () => this.paintDetachmentFolders()
      });
    }
    if (this.detachmentFolderOwner !== this.workspaceId()) {
      this.detachmentFolderOwner = this.workspaceId();
      this.detachmentFolderRow = null;
      this.detachmentFoldersHidden = '';
      void this.detachmentFolderSelection.select('');
    }
    return this.detachmentFolderSelection;
  }

  paintDetachmentFolders() {
    const slot = this.container?.querySelector?.('[data-cmd-member-folders]');
    if (!slot) return;
    const state = this.detachmentFolderSelection?.read();
    const row = this.detachmentFolderRow;
    const show =
      state?.id && row?.id === state.id && this.detachmentFolderOwner === this.workspaceId();
    slot.hidden = !show;
    if (!show) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML =
      '<header><strong>' +
      escapeHtml(row.name || 'Workspace') +
      '</strong>' +
      '<button type="button" class="ws-cmd-nav-btn" data-hide-member-folders>Hide folder details</button></header>' +
      renderMapFolderDetails(state) +
      '<a class="ws-cmd-nav-btn" data-map-member="' +
      escapeHtml(row.id) +
      '" href="' +
      escapeHtml(workspacePageURL(row.folder_slug || row.id)) +
      '">Open Workspace</a>';
    slot.querySelector('[data-hide-member-folders]')?.addEventListener('click', () => {
      this.detachmentFoldersHidden = state.id;
      void this.detachmentFolderSelection.select('');
      const tile = Array.from(this.detachmentMapEl?.querySelectorAll?.('[data-ws-id]') || []).find(
        node => node.getAttribute('data-ws-id') === state.id
      );
      this.focusMapMember(tile);
    });
  }

  /**
   * "Hide <noun> card":  the card can cover the songs on a small screen, so it
   * goes away until the next tile is chosen. The selection is left alone.
   */
  hideDetachmentSongCard() {
    this.detachmentSongCardHidden = this.detachmentSongCardId || '';
    this.detachmentSongCardId = '';
    this.paintDetachmentSongCard();
    const tile = Array.from(
      this.container?.querySelectorAll?.('.ws-cmd-detachment-host [data-ws-id]') || []
    ).find(node => node.getAttribute('data-ws-id') === this.detachmentSongCardHidden);
    (tile || this.container?.querySelector?.('[data-cmd-add-files]'))?.focus?.({
      preventScroll: true
    });
  }

  async loadDetachmentSongCard(id) {
    if (!this.detachmentSongCards) this.detachmentSongCards = new Map();
    const home = this.workspaceId();
    const token = (this.detachmentSongRead = Symbol());
    let view = null,
      failed = false;
    try {
      const response = await fetch(songCardURL(id), {
        headers: { Accept: 'application/json' },
        cache: 'no-store'
      });
      if (!response.ok) throw new Error(`song card ${response.status}`);
      view = songCardView(await response.json());
    } catch (err) {
      failed = true;
      console.warn('workspace-command: song card unavailable', err);
    }
    if (token !== this.detachmentSongRead || home !== this.workspaceId()) return;
    if (failed && !this.isMusicHomeMap() && this.detachmentSongCards.has(id)) return;
    this.detachmentSongCardError = failed ? id : '';
    this.detachmentSongCards.set(id, this.isMusicHomeMap() && view?.homeID !== home ? null : view);
    // The selection may have moved on meanwhile; paint shows whatever is current.
    if (this.detachmentSongCardId === id) this.paintDetachmentSongCard();
  }

  /** Fill the dock's slot from the last card read for the selected song. */
  paintDetachmentSongCard() {
    const slot =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('[data-cmd-song-card-slot]')
        : null;
    if (!slot) return;
    const id = this.detachmentSongCardId || '';
    const cards = this.detachmentSongCards;
    const view = id && cards && cards.has(id) ? cards.get(id) : null;
    // Accept and Dismiss answer on the card's Home, then the card reads again
    // (PRD #792 FR24, FR33).
    const card = renderInteractiveSongCard(slot, view, {
      onResume:
        this.isMusicHomeMap() && view?.entryID
          ? action => resumeMapSong(this, id, view.entryID, action)
          : null,
      reload: () => (id ? this.loadDetachmentSongCard(id) : undefined),
      onError: err => console.warn('workspace-command: suggestion answer failed', err)
    });
    if (!card) {
      if (id && this.detachmentSongCardError === id && this.isMusicHomeMap()) {
        slot.hidden = false;
        slot.textContent = 'Song card unavailable. Select the project again to retry.';
      }
      return;
    }
    const doc = slot.ownerDocument || globalThis.document;
    const hide = doc.createElement('button');
    hide.type = 'button';
    hide.className = 'ws-cmd-map-song-card-hide';
    hide.setAttribute('data-cmd-song-card-hide', '');
    hide.setAttribute('aria-label', `Hide ${(view?.noun || 'Project').toLowerCase()} card`);
    hide.textContent = '×';
    slot.append(hide);
  }

  /**
   * Read how many projects this Home's last scan found and how many are not
   * on the map yet (folder-to-map-handoff FR-6, FR-9). Only a managed Home
   * is asked; anything else, or an unreadable summary, draws the plain lot.
   * Re-mounts the scoped map when the answer changed.
   */
  async loadLibraryEmptyState() {
    // The same moments re-read the songs' tile facts.
    void this.loadDetachmentSongFacts();
    const folders = this.loadHomeMapFolders();
    const token = Symbol();
    this.librarySummaryToken = token;
    const workspaceId = this.workspaceId();
    let offer = null;
    let songs = '';
    const status = this.groupTemplateStatus;
    let next = null;
    if (workspaceId && status && status.kind === 'managed_home') {
      try {
        const response = await fetch(
          `/api/workspaces/${encodeURIComponent(workspaceId)}/assistant-program/library/summary`,
          { headers: { Accept: 'application/json' }, cache: 'no-store' }
        );
        if (response.ok) {
          const summary = await response.json();
          songs = songCountLabel(summary);
          if (summary.initialized && summary.shared_assistant_offer?.label) {
            offer = { ...summary.shared_assistant_offer, workspaceId };
          }
          // The outer map's badge reads the same count (home-library-badges.js).
          const toSetUp = libraryToSetUp(summary);
          if (summary.overview === true) {
            // A Base whose Overview asks which songs the owner works on: no
            // shelf count, a quiet lot, and its active songs with no
            // workspace offered together (music-base-active-songs).
            // Unreadable: no "Add N active songs" this time, never a guess.
            next = quietMapState(summary, toSetUp, (await activeUnmapped(workspaceId)) || []);
          } else if (toSetUp > 0) {
            next = { shelf: Number(summary.digest?.projects) || toSetUp, toSetUp };
          }
        }
      } catch (err) {
        next = null;
      }
    }
    await folders;
    if (this.workspaceId() !== workspaceId || this.librarySummaryToken !== token) return;
    this.sharedAssistantOffer = offer;
    this.mapSongCount = songs;
    this.syncHomeFeedControls();
    this.mapTeamDeck?.update();
    const arrival = this._setupArrival;
    this._setupArrival = null;
    if (JSON.stringify(next) !== JSON.stringify(this.libraryEmptyState || null)) {
      this.libraryEmptyState = next;
      this.syncSetupProjectsChip();
      if (this.active) this.syncDetachmentMap();
    }
    // A Base whose Overview asks which songs the owner works on opens no
    // sheet on arrival: the owner chooses there (music-base-active-songs).
    if (!next?.quiet && setupArrivalShouldOpen({ arrival, toSetUp: next?.toSetUp }))
      this.openSetupArrival(arrival);
  }

  /**
   * Opens the projects sheet a landing asked for, once: beside the folder's
   * tile when the Home's map shows it, else beside the "N to set up" chip, with
   * focus returning to the chip (as when the chip opens it). The map may still
   * be re-mounting from the summary that was just read, so it waits a beat and
   * retries briefly for the map and the chip to be drawn.
   */
  openSetupArrival(arrival, { delayMs = 300, retries = 20 } = {}) {
    if (typeof window === 'undefined') return;
    const attempt = left => {
      const chip = this.container?.querySelector?.('[data-cmd-setup-projects]') || null;
      const zone = this.container?.querySelector?.('[data-map-zone="detachment"]') || null;
      const tile = setupArrivalTile(this.detachmentMapEl, arrival?.beside);
      const ready = this.active && this.viewMode === 'map' && (tile || chip);
      if (!ready) {
        if (left > 0) window.setTimeout(() => attempt(left - 1), 200);
        return;
      }
      if (tile) this.openLibrarySetupSheet(chip || tile, tile, arrival.root);
      else this.openLibrarySetupSheet(chip, zone, arrival.root);
    };
    window.setTimeout(() => attempt(retries), delayMs);
  }

  // The toolbar's "N to set up" follows the shelf count in place, so an open
  // picker or menu beside it is left as it is.
  homeWideSetupState() {
    // A quiet Base counts no songs per folder either.
    if (this.libraryEmptyState?.quiet) return this.libraryEmptyState;
    const data = this.homeMapFolders;
    if (
      data?.homeID &&
      data.homeID === this.workspaceId() &&
      data.folders?.length &&
      Number.isInteger(data.remainder)
    )
      return { toSetUp: data.remainder };
    return this.libraryEmptyState;
  }

  syncSetupProjectsChip() {
    const slot = this.container?.querySelector?.('[data-cmd-setup-projects-slot]');
    if (!slot) return;
    const owner = this.page?.membersPanel;
    const count = owner?.group && !owner.readFailed ? this.detachmentMemberCount() : 0;
    const state = this.homeWideSetupState();
    const html = setupProjectsChipHTML(state, count, baseKind(this) === 'studio');
    // A button already there keeps its element (and so its focus, and a sheet
    // placed beside it): only its number changes.
    const number = html && !state?.quiet && slot.querySelector?.('[data-cmd-setup-projects] b');
    if (number) number.textContent = String(state.toSetUp);
    else if (slot.innerHTML !== html) slot.innerHTML = html;
  }

  // The toolbar's members count follows the members in place after a run
  // added some (a re-render would drop an open picker or sheet beside it).
  syncDetachmentToolbarCount() {
    const bar = this.container?.querySelector?.('[data-map-zone="detachment"]');
    const badge = bar?.querySelector?.('.ws-cmd-map-zone-count');
    const owner = this.page?.membersPanel;
    if (isBase(owner?.group)) this.syncHomeFeedControls();
    if (!badge || !owner?.group || owner.readFailed) return;
    const count = this.detachmentMemberCount();
    badge.textContent = String(count);
    badge.setAttribute?.('aria-label', count + (count === 1 ? ' member' : ' members'));
    if (count > 0) bar.classList?.remove?.('is-empty');
  }

  /**
   * The empty lot's "Set up projects…" opens the library setup sheet beside
   * it, the same sheet the Home map's badge opens (folder-to-map-handoff
   * FR-6). After a run the members reload, the lot gives way to the new
   * tiles, and the camera frames them.
   */
  // "Add N active songs": the active songs that have no workspace, read again
  // at the press so a song added meanwhile is not offered twice.
  async openActiveSongsOnMap(element, beside = null) {
    const homeID = this.workspaceId();
    const ids = homeID ? await activeUnmapped(homeID) : [];
    if (this.workspaceId() !== homeID) return false;
    if (ids === null) {
      this.announceDetachment(
        `Your active ${this.libraryEmptyState?.nouns || 'songs'} could not be read. Try again.`
      );
      return false;
    }
    if (!ids.length) {
      await this.loadLibraryEmptyState();
      this.announceDetachment(
        `Your active ${this.libraryEmptyState?.nouns || 'songs'} are already on the Map.`
      );
      return false;
    }
    return this.openLibrarySetupSheet(element, beside, '', '', ids);
  }

  openLibrarySetupSheet(element, beside = null, intakeRootID = '', entryID = '', takeIDs = null) {
    const homeID = this.workspaceId();
    if (!homeID) return false;
    const host = this.ensureDetachmentHost();
    const slug = this.workspaceSlug();
    const songSetup = Boolean(globalThis.document?.body?.dataset?.songSetupHome);
    const sheet = openLibrarySheet({
      homeID,
      intakeRootID,
      entryID,
      ...(Array.isArray(takeIDs) && takeIDs.length ? { take: { ids: takeIDs } } : {}),
      // A Base whose Overview asks: the sheet speaks of songs and the Map,
      // never a shelf (music-base-active-songs).
      ...(this.libraryEmptyState?.quiet
        ? {
            quiet: true,
            // "Add song": the list with nothing ticked, never every song.
            choose: !(Array.isArray(takeIDs) && takeIDs.length) && !entryID && !intakeRootID,
            noun: { one: this.libraryEmptyState.noun, many: this.libraryEmptyState.nouns }
          }
        : {}),
      homeName: String(this.page?.workspace?.name || '').trim() || 'this Base',
      songSetup,
      anchor: element || null,
      beside: beside || element || null,
      tokensFrom: (host && (host.querySelector('.ws-map') || host)) || null,
      shelfRoute: slug
        ? `/workspaces/${encodeURIComponent(slug)}/assistant#projectLibraryProposals`
        : '',
      onDone: ({ workspaceIds }) => void this.landSetUpProjects(workspaceIds)
    });
    return Boolean(sheet);
  }

  async landSetUpProjects(workspaceIds) {
    const ids = (Array.isArray(workspaceIds) ? workspaceIds : []).filter(Boolean);
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (page && page.membersPanel && typeof page.membersPanel.syncWorkspace === 'function') {
      try {
        await page.membersPanel.syncWorkspace(page.workspace, { force: true });
      } catch (err) {
        /* the map below still re-syncs from whatever the panel holds */
      }
    }
    if (this.filesView?.controller) void this.filesView.readLayout();
    this.syncDetachmentToolbarCount();
    await this.loadLibraryEmptyState();
    this.syncSetupProjectsChip();
    this.syncDetachmentMap();
    const map = typeof window === 'undefined' ? null : window.OriWorkspaceMap;
    if (ids.length && map && typeof map.framePlaced === 'function') {
      map.framePlaced(ids, this.workspaceId());
    }
  }

  /**
   * The group's agents as the map's units.
   *
   * The anchor id is "agent:<group id>:<agent key>", which the layout service
   * authorizes through the group. The key is the agent's normalized name, so a
   * unit keeps its spot through a change of case; a name too long for a node id
   * falls back to a stable hash of it.
   */
  detachmentUnits() {
    const groupId = this.workspaceId();
    if (!groupId) return [];
    const { agents } = this.mapAgentViewModels();
    const prefix = 'agent:' + groupId + ':';
    return agents.map(agent => {
      let key = encodeURIComponent(agent.key || agent.name || '');
      if (!key || prefix.length + key.length > 256) key = 'h' + stableHash(agent.key || agent.name);
      return {
        id: prefix + key,
        selectKey: agent.encodedName,
        name: agent.name,
        role: agent.entry
          ? this.commanderLabel(agent.profile && agent.profile.role)
          : agent.role?.label || 'Agent',
        status: agent.status?.label || 'Idle',
        tone: agent.tone,
        working: agent.tone === 'working',
        commander: !!agent.entry,
        selected: agent.key === this.selectedAgentKey,
        portraitHTML: this.agentCharacterHTML(agent, 'map')
      };
    });
  }

  ensureDetachmentHost() {
    if (this.detachmentMapEl) return this.detachmentMapEl;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const host = document.createElement('div');
    host.className = 'ws-cmd-detachment-host';
    // A pointer gesture inside the map owns the DOM the map drew. A background
    // re-render would rebuild this container and move the host mid-drag, which
    // cancels the gesture — so the same guard the station drag uses applies
    // here (PRD §9 Q1).
    host.addEventListener('pointerdown', () => {
      this._detachmentDragActive = true;
    });
    const release = () => {
      this._detachmentDragActive = false;
      // Let the map finish processing pointerup before consuming deferred state.
      queueMicrotask(() => {
        if (
          this.active &&
          this._renderDeferredByDrag &&
          !this._detachmentDragActive &&
          !this._stationDragActive
        )
          this.render();
      });
    };
    host.addEventListener('pointerup', release);
    host.addEventListener('pointercancel', release);
    // A member's mark was activated by a person (waiting-agents-on-parent-map):
    // its agent speaks from that place. Taking the event stops the map's own
    // fallback, which would open the member's page. Nothing else raises it, so
    // nothing here ever opens by itself.
    host.addEventListener('ori:map-wait-show', event => {
      const took = this.memberCommanderSet().show(event?.detail, this.currentMemberFolderAgents());
      if (took) event?.preventDefault?.();
    });
    // A mount draws its marks afresh and without aria-expanded.
    host.addEventListener('ori:map-mounted', () => {
      this.memberCommanders?.syncMarks();
      this.mapTeamDeck?.update();
      if (this.isMusicHomeMap()) void restoreMapSong(this);
      void deliverFindArrival(this);
    });
    this.detachmentMapEl = host;
    return host;
  }

  // The balloon set for this group's members, created on first use. Built here
  // (not in the constructor) so a view made without it still works.
  memberCommanderSet() {
    if (!this.memberCommanders) {
      const doc = typeof document === 'undefined' ? null : document;
      this.memberCommanders = memberCommanders({
        host: () => this.detachmentMapEl,
        doc,
        win: typeof window === 'undefined' ? null : window,
        reportView: folderAgentReportView,
        renderCard: (view, options) => renderFolderAgentReport(view, doc, options),
        // postFolderAgentAction announces the change itself.
        act: (view, action, extra) => postFolderAgentAction(view, action, globalThis.fetch, extra),
        open: id => this.openDetachmentMember(id),
        // The balloon speaks with the member's own face, as its tile does.
        face: name =>
          this.memberAgentPortraitHTML(name, true, { className: 'commander-balloon-avatar' })
      });
    }
    return this.memberCommanders;
  }

  syncSourceFolders(owner) {
    if (!owner || owner !== this.page?.membersPanel || owner.workspaceId !== this.workspaceId())
      return;
    // Don't keep disclosures drawn from a superseded membership snapshot.
    if (this.musicFolders && !owner.sourceFoldersRead) this.closeMusicFolders();
    // Update only the toggle slot, not the whole toolbar: a late read must
    // not detach a focused tile or re-render the camera and selection.
    const slot = this.container?.querySelector('[data-cmd-folder-toggle-slot]');
    if (slot) {
      const enabled = this.canBrowseMusicFolders();
      if (slot.hidden === enabled) {
        slot.innerHTML = this.musicFolderToggleHTML();
        slot.hidden = !enabled;
      }
    }
    window.OriWorkspaceMap?.updateSourceFolders?.(
      this.detachmentMapEl,
      owner.workspaceId,
      owner.sourceFolders
    );
  }

  // Reattach the owned map host after a command render. Re-mount only when
  // the member snapshot changes, preserving the camera and selection.
  syncDetachmentMap() {
    const slot =
      this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('[data-cmd-detachment-slot]')
        : null;
    if (!slot) {
      this.unmountDetachmentMap();
      return;
    }
    const host = this.ensureDetachmentHost();
    if (!host) return;
    if (host.parentNode !== slot) slot.appendChild(host);
    const dock = this.container.querySelector('.map-team-dock');
    if (dock) {
      this.mapTeamDeck ??= mountMapTeamDeck(this);
      this.mapTeamDeck.attach(dock);
    }
    this.attachMusicFolders(slot);
    paintHomePin(this);
    // The dock was rebuilt with the rest of the view; the selected song's card
    // comes back from the last read, without a fetch.
    this.paintDetachmentSongCard();
    this.memberFolderSelection();
    this.paintDetachmentFolders();
    // The toolbar was rebuilt with the rest of the view; an Add existing picker
    // the user had open comes back, without pulling focus from wherever they are.
    if (this.detachmentPickerOpen) this.openDetachmentPicker({ focus: false });

    const map = typeof window === 'undefined' ? null : window.OriWorkspaceMap;
    if (!map || typeof map.mount !== 'function') return;
    const { tree, workspaces, metadata } = this.detachmentSnapshot();
    const folderId = this.detachmentFolderSelection?.read().id;
    const members = map.scopeWorkspacesToGroup?.(workspaces, this.workspaceId()) || workspaces;
    if (folderId && !members.some(row => row.id === folderId)) {
      this.selectDetachmentMember('', null, { fromMount: true });
    }
    if (!workspaces.some(row => row.id === this.workspaceId())) {
      // An unreadable tree is not a known empty group. Do not draw the empty lot.
      if (this.detachmentMountedKey) map.unmount?.(host, { preservePresentation: true });
      this.detachmentMountedKey = '';
      // The toolbar keeps this notice and Retry together, above the roster.
      host.innerHTML = this.container?.querySelector?.('[data-cmd-member-retry]')
        ? ''
        : '<p class="ws-cmd-member-read-state" role="status">Workspace map is loading or unavailable.</p>';
      return;
    }
    const units = this.detachmentUnits();
    if (baseKind(this) === 'study') loadBaseRoom(this);
    const landmarks = baseLandmarks(this);
    const key = this.detachmentMountKey(workspaces, units, landmarks);
    const saved =
      this.baseMapReturnAllowed && !this.pendingDetachmentSelectionId
        ? restoreBaseMap(this.page?.baseVisit, this.page?.membersPanel?.group, members)
        : null;
    this.baseMapReturnAllowed = false;
    const selectedId = this.pendingDetachmentSelectionId || saved?.selected || '';
    const unitsSignature = JSON.stringify(units);
    if (key === this.detachmentMountedKey && !selectedId) {
      // Shape is presentation, not part of the mount key. Keep live labels and
      // the outline current without losing focus, selection or camera.
      map.updateFolderShapes?.(host, workspaces);
      // Same buildings and the same agents: only what the agents show may have
      // changed, and that is patched in place rather than rebuilding the ground.
      if (unitsSignature === this.detachmentUnitsSignature) return;
      if (typeof map.updateUnits === 'function' && map.updateUnits(host, units)) {
        this.detachmentUnitsSignature = unitsSignature;
        return;
      }
    }
    this.detachmentMountedKey = key;
    this.detachmentUnitsSignature = unitsSignature;
    this.pendingDetachmentSelectionId = '';
    map.mount(host, {
      workspaces,
      tree,
      metadata,
      selectedId,
      baseCamera: saved?.camera,
      baseChild: saved && this.page?.baseVisit?.child,
      units,
      scopeGroupId: this.workspaceId(),
      onMapReady: () => paintHomePin(this),
      landmarks,
      onLandmark: key => {
        if (this.viewMode !== 'map' || !baseLandmarks(this).some(site => site.key === key)) return;
        this.roomDestination = { id: this.workspaceId(), key };
        this.setCommandViewMode('details', { focus: false });
      },
      sourceFolders:
        this.page?.membersPanel?.workspaceId === this.workspaceId()
          ? this.page.membersPanel.sourceFolders
          : null,
      // A Home with projects on its shelf says so on its empty lot
      // (folder-to-map-handoff FR-6).
      libraryEmptyState: this.libraryEmptyState || null,
      // A linked song's tempo · length on its tile, as on Home's map (song-card
      // PRD FR10), and its card in the dock when selected (FR9).
      songFacts: this.detachmentSongFacts || {},
      // A member whose agent waits on the owner wears a quiet mark, and one that
      // is working shows its line on its tile. Both change in place through
      // refreshMemberFolderAgents, never through detachmentMountKey, so a wait
      // appearing never re-mounts the map and costs its camera and selection.
      folderAgentWaits: this.currentMemberFolderAgents().waits,
      folderAgentLines: this.currentMemberFolderAgents().lines,
      // Each member building wears its agents' faces, as on Home's map.
      agentPortraitHTML: (name, isCommander, options) =>
        this.memberAgentPortraitHTML(name, isCommander, options),
      onSelect: (id, row) => this.selectDetachmentMember(id, row),
      onSetupProjects: (groupId, { element } = {}) => this.openLibrarySetupSheet(element),
      onSetupActive: (groupId, { element } = {}) => void this.openActiveSongsOnMap(element),
      // The combined surface's overlays cover the top band and the left
      // column; the district opens framed in what they leave clear.
      frameInsets: this.detachmentFrameInsets(),
      // Cockpit semantics without Home's chrome, and no economy: a group's map
      // draws buildings, never Farm badges (PRD §5).
      selectOnly: true,
      hideChrome: true,
      noAutoSelect: true,
      onOpen: id => this.openDetachmentMember(id),
      // Empty-ground Build holds the clicked coordinate; the creator it opens
      // is the same one the zone header opens (FR-13, FR-24).
      onBuild: () => this.openGroupCreator({ entryPoint: 'group_command_build' }),
      onAddExisting: () => this.openDetachmentPicker(),
      // Multi-select, as on Home: the map hands checked ids back and these run
      // the same workspace-bulk-actions.js code Home's Map and Tree run, so a
      // group page deletes and groups its members through the same confirms.
      onDeleteWorkspace: id => void deleteWorkspaceAction(id, this.detachmentBulkContext()),
      onDeleteWorkspaces: ids => void deleteWorkspacesAction(ids, this.detachmentBulkContext()),
      onGroupWorkspaces: ids => this.groupDetachmentSelection(ids),
      // A unit on the ground opens the same Unit Sheet its roster card did.
      onSelectUnit: unit => {
        if (!unit || !unit.selectKey) return;
        map.setSelectedId?.(host, workspaces, '');
        this.selectDetachmentMember('', null);
        this.activeMapWindow = 'inspector';
        this.selectAgent(unit.selectKey, { focus: false });
      }
    });
    // The map was just drawn from what the page last knew of its members'
    // agents; read the listing now so the marks and lines are current.
    void this.refreshMemberFolderAgents();
    // mount keeps an existing selection when one is still valid, so a
    // just-built or just-moved member is selected explicitly (FR-18, FR-25).
    if (selectedId && typeof map.setSelectedId === 'function') {
      map.setSelectedId(host, workspaces, selectedId);
    }
    // The card follows the selection the mount kept: a song still selected
    // after a Details round trip gets its card back (unless it was hidden),
    // and a member that is gone takes its card with it.
    const kept = typeof map.getSelectedId === 'function' ? map.getSelectedId() || '' : '';
    const hiddenByUser = Boolean(kept) && kept === this.detachmentSongCardHidden;
    if (kept !== (this.detachmentSongCardId || '') && !hiddenByUser) {
      this.selectDetachmentMember(kept, workspaces.find(row => row && row.id === kept) || null, {
        fromMount: true
      });
    }
  }

  musicFolderToggleHTML() {
    return this.canBrowseMusicFolders()
      ? `<button type="button" class="ws-cmd-nav-btn" data-cmd-by-folder aria-pressed="${!!this.musicFolders}">${this.musicFolders ? 'Saved layout' : 'Group projects by folder'}</button>`
      : '';
  }

  canBrowseMusicFolders() {
    const owner = this.page?.membersPanel;
    return (
      !!this.musicFolders ||
      this.groupTemplateStatus?.provider?.plugin_id === 'music-project-management' ||
      (owner?.workspaceId === this.workspaceId() && !!owner?.sourceFolders)
    );
  }

  async toggleMusicFolders() {
    const host = this.detachmentMapEl,
      slot = host?.parentElement;
    if (!slot || !this.canBrowseMusicFolders()) return;
    const button = this.container.querySelector('[data-cmd-by-folder]');
    if (!button) return;
    if (this.musicFolders) {
      this.closeMusicFolders();
      button?.focus();
      return;
    }
    const panel = document.createElement('div');
    panel.className = 'music-folder-view';
    panel.textContent = 'Loading folder sections…';
    this.musicFolders = panel;
    button?.setAttribute('aria-pressed', 'true');
    button.textContent = 'Saved layout';
    this.attachMusicFolders(slot);
    await this.drawMusicFolders(panel);
  }

  async drawMusicFolders(panel) {
    const group = this.workspaceId();
    const owner = this.page?.membersPanel;
    const currentTree = owner?.tree;
    const current = () =>
      this.musicFolders === panel && group === this.workspaceId() && owner?.tree === currentTree;
    try {
      // Opening is an explicit read: a revoked grant or moved project may
      // postdate the map's captions. Retry on every opening after failure.
      const labels = await readWorkspaceSourceFolders(group);
      if (!current()) return;
      if (!labels || owner?.readFailed) throw new Error('Folder view unavailable');
      const { workspaces } = this.detachmentSnapshot();
      if (!workspaces.some(row => row.id === group)) throw new Error('Membership unavailable');
      const tree = folderMapTree(group, workspaces, labels);
      if (!tree.sections.length && !tree.children.length) {
        panel.textContent = 'No workspaces to display by folder. Return to the saved layout.';
        return;
      }
      panel.replaceChildren(drawFolderMap(document, tree, id => this.openDetachmentMember(id)));
    } catch {
      if (current())
        panel.textContent =
          'Folder sections could not be loaded. Return to the saved layout and try again.';
    }
  }

  attachMusicFolders(slot) {
    const panel = this.musicFolders;
    if (!panel) return;
    if (panel.parentElement !== slot) slot.append(panel);
    this.detachmentMapEl.inert = true;
    const overlay = slot.parentElement?.querySelector('[data-map-zone="agents"]');
    if (overlay) overlay.inert = true;
    const button = this.container.querySelector('[data-cmd-by-folder]');
    if (button) {
      button.textContent = 'Saved layout';
      button.setAttribute('aria-pressed', 'true');
    }
  }

  closeMusicFolders() {
    if (!this.musicFolders) return;
    const overlay = this.musicFolders.parentElement?.parentElement?.querySelector(
      '[data-map-zone="agents"]'
    );
    if (overlay) overlay.inert = false;
    this.musicFolders.remove();
    this.musicFolders = null;
    if (this.detachmentMapEl) this.detachmentMapEl.inert = false;
    const button = this.container?.querySelector('[data-cmd-by-folder]');
    if (button) {
      button.textContent = 'Group projects by folder';
      button.setAttribute('aria-pressed', 'false');
    }
  }

  openDetachmentMember(id) {
    const rows = this.detachmentSnapshot().workspaces;
    const members =
      window.OriWorkspaceMap?.scopeWorkspacesToGroup?.(rows, this.workspaceId()) || rows;
    const member = members.find(row => row && row.id === id);
    if (!member?.folder_slug) return;
    prepareVisit(id);
    this.navigateTo(workspacePageURL(member.folder_slug));
  }

  // ---------- Detachment bulk actions (multi-select, as on Home) ----------

  /**
   * Host context for workspace-bulk-actions.js, the group page's counterpart
   * of Home's bulkContext(). The rows are the whole tree the members panel
   * already holds, so a nested member or the group itself resolves too, and
   * every change comes back through the same reload the Add picker uses.
   */
  detachmentBulkContext() {
    const rows = () => this.detachmentSnapshot().workspaces;
    return {
      rows: rows(),
      announce: message => this.announceDetachment(message),
      onTrashed: (id, name) => this.offerDetachmentUndo(id, name),
      onChanged: async () => {
        await this.handleWorkspacesChanged({});
      },
      verifyMembership: ({ groupId, memberIds }) =>
        new Set(
          (memberIds || []).filter(
            id => rows().find(row => row && row.id === id)?.parent_id === groupId
          )
        )
    };
  }

  // The map's own live region speaks for the group page, as it does for Home,
  // so a bulk outcome is announced where the selection was made.
  announceDetachment(message) {
    const host = this.detachmentMapEl;
    const live =
      host && typeof host.querySelector === 'function'
        ? host.querySelector('[data-map-live]')
        : null;
    if (live) live.textContent = String(message || '');
  }

  // Home keeps a trashed item restorable from its Tree toolbar; a group page
  // has no Tree, so the Undo rides on the toast instead.
  offerDetachmentUndo(id, name) {
    const toast = typeof window === 'undefined' ? null : window.Toast;
    if (!toast || typeof toast.info !== 'function') return;
    toast.info(`"${name}" moved to the Trash.`, {
      title: 'Deleted',
      duration: 9000,
      action: { label: 'Undo', onClick: () => void this.restoreDetachmentMember(id, name) }
    });
  }

  async restoreDetachmentMember(id, name) {
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}/restore`, {
        method: 'POST'
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const result = await readRestoreResult(res);
      this.announceDetachment(
        result.managerMessage ? `Restored ${name}. ${result.managerMessage}` : `Restored ${name}.`
      );
      showRestoreManagerNote(name, result);
    } catch (err) {
      this.announceDetachment(`Could not restore ${name}.`);
      if (typeof window !== 'undefined') window.Toast?.error?.(`Could not restore "${name}".`);
      console.error('workspace-command: restore failed', err);
    }
    await this.handleWorkspacesChanged({ detail: { workspaceId: id } });
  }

  /**
   * Group selected, on a group page: the shared creator opens with this group
   * locked as the parent, so the checked members become a nested group inside
   * it. Members are snapshotted at open and moved only after the durable group
   * POST, exactly as Home's groupFromMap does, and the map then adopts the new
   * district with the members' coordinates pinned.
   */
  groupDetachmentSelection(ids) {
    const manager = typeof window === 'undefined' ? null : window.sessionManager;
    if (!manager || typeof manager.showAddWorkspaceModal !== 'function') {
      const message = 'Create Group is unavailable. Refresh the page and try again.';
      this.announceDetachment(message);
      if (typeof window !== 'undefined') window.Toast?.error?.(message);
      return false;
    }
    const rows = this.detachmentSnapshot().workspaces;
    const memberIDs = topLevelIds(ids, rows);
    if (!memberIDs.length) return false;
    const selection = {
      ids: [...ids],
      names: ids.map(id => rows.find(row => row && row.id === id)?.name || 'Workspace')
    };
    const map = window.OriWorkspaceMap || null;
    const anchors =
      map && typeof map.captureGroupingAnchors === 'function'
        ? map.captureGroupingAnchors(memberIDs)
        : {};
    const ws = (this.page && this.page.workspace) || {};
    manager.showAddWorkspaceModal({
      kind: 'group',
      fixedKind: 'group',
      selection,
      parentId: this.workspaceId(),
      parentName: String(ws.name || ''),
      parentLocked: true,
      entryPoint: 'group_command_group_selected',
      invoker: typeof document === 'undefined' ? null : document.activeElement,
      onCreated: async created => {
        // The new district is what the page should land on once the members
        // have moved into it.
        this.pendingDetachmentSelectionId = String(created.groupId || '');
        const outcome = await moveMembersIntoGroup(
          { id: created.groupId, name: created.folder?.name },
          memberIDs,
          this.detachmentBulkContext()
        );
        if (map && typeof map.adoptNewGroup === 'function') {
          const pinned = {};
          outcome.placed.forEach(id => {
            if (anchors[id]) pinned[id] = anchors[id];
          });
          await map.adoptNewGroup(outcome.groupId, pinned);
        } else if (map && typeof map.clearMultiSelection === 'function') {
          map.clearMultiSelection();
        }
        return outcome;
      }
    });
    return true;
  }

  unmountDetachmentMap() {
    this.mapTeamDeck?.destroy();
    this.mapTeamDeck = null;
    this.homeFeedDialog?.close();
    this.closeMusicFolders();
    const map = typeof window === 'undefined' ? null : window.OriWorkspaceMap;
    if (this.detachmentMapEl && map && typeof map.unmount === 'function') {
      map.unmount(this.detachmentMapEl, { preservePresentation: true });
    }
    this.detachmentMountedKey = '';
    this.detachmentUnitsSignature = '';
    this._detachmentDragActive = false;
    // The map is gone: so are its timer and any read still in flight.
    this.stopMemberFolderAgents();
    // The card and the facts stay: the next mount reconciles the card with
    // whatever selection the map kept.
  }

  // ---------- Members' folder agents on the map (waiting-agents-on-parent-map) ----------

  // The listing of every folder agent the user has. A method of its own so a
  // test hands the page views without a network.
  async readFolderAgentListing() {
    const { views, teamLooking } = await readFolderAgents();
    // Between two of the team's looks no agent works, and the next is coming.
    this.teamLooking = teamLooking;
    return views;
  }

  // What the mounted map was last told about its members' agents; nothing until
  // the first read (and for a view built without the constructor, as tests do).
  currentMemberFolderAgents() {
    return this.memberFolderAgents || { waits: {}, lines: {}, views: [] };
  }

  stopMemberFolderAgents() {
    if (this.memberFolderAgentTimer) clearTimeout(this.memberFolderAgentTimer);
    this.memberFolderAgentTimer = 0;
    // Any read still in flight is now stale and drops its answer.
    this.memberFolderAgentToken = (this.memberFolderAgentToken || 0) + 1;
    this.memberFolderAgentEmpties = 0;
    this.memberFolderAgentSetups = null;
    // No balloon outlives the map it spoke from.
    this.memberCommanders?.closeAll();
    this.memberFolderAgents = { waits: {}, lines: {}, views: [] };
  }

  handleFolderAgentChanged() {
    if (this.detachmentMapEl && this.detachmentMountedKey) void this.refreshMemberFolderAgents();
  }

  /**
   * Read the folder-agent listing and tell the mounted map what its members'
   * agents show: a quiet mark where one waits on the owner, and a status line on
   * the tile of one that is working. Both go through the map's in-place
   * updates, never through detachmentMountKey, so an agent that starts waiting
   * or finishes never re-mounts the map and costs its camera and selection.
   *
   * It runs when the map mounts and when a folder agent changed
   * (ori:folder-agent-changed), and again every MEMBER_POLL_FAST_MS only while a
   * member is looking, setting up or learning the songs; a wait is answered by
   * the owner, so it needs no timer. Nothing here opens a card or moves focus.
   */
  async refreshMemberFolderAgents() {
    if (this.memberFolderAgentTimer) clearTimeout(this.memberFolderAgentTimer);
    this.memberFolderAgentTimer = 0;
    const host = this.detachmentMapEl;
    if (!host || !this.detachmentMountedKey || !this.isGroupWorkspace()) return;
    const groupId = this.workspaceId();
    this.memberFolderAgentToken = (this.memberFolderAgentToken || 0) + 1;
    const token = this.memberFolderAgentToken;
    const views = await this.readFolderAgentListing();
    // A newer read, an unmount, or another group makes this answer stale.
    if (
      token !== this.memberFolderAgentToken ||
      host !== this.detachmentMapEl ||
      !this.detachmentMountedKey ||
      groupId !== this.workspaceId()
    ) {
      return;
    }
    const retry = () => {
      this.memberFolderAgentTimer = setTimeout(
        () => void this.refreshMemberFolderAgents(),
        MEMBER_POLL_FAST_MS
      );
    };
    // The listing reads as empty both when the user has no folder agents and
    // when the read failed. After members were seen, an empty answer is not
    // believed at once: a failed read must not wipe a mark or end a live line
    // (and with it the polling). It is read again, and believed after three.
    if (!views.length && this.currentMemberFolderAgents().views.length) {
      this.memberFolderAgentEmpties = (this.memberFolderAgentEmpties || 0) + 1;
      if (this.memberFolderAgentEmpties <= 3) {
        retry();
        return;
      }
    }
    this.memberFolderAgentEmpties = 0;
    const pending = pendingHomeFeeds(views, groupId);
    if (
      this.pendingHomeFeeds?.some(
        v => v.state === 'setting_up' && !pending.some(next => next.workspace_id === v.workspace_id)
      )
    )
      void this.handleWorkspacesChanged({});
    this.pendingHomeFeeds = pending;
    const { workspaces } = this.detachmentSnapshot();
    const state = memberFolderAgentState(views, workspaces, groupId);
    this.memberFolderAgents = { waits: state.waits, lines: state.lines, views: state.views };
    this.mapTeamDeck?.update();
    this.syncHomeFeedControls();
    const map = typeof window === 'undefined' ? null : window.OriWorkspaceMap;
    if (map && map.folderAgentWaits && typeof map.folderAgentWaits.update === 'function') {
      map.folderAgentWaits.update(host, state.waits);
    }
    if (map && map.folderAgentLines && typeof map.folderAgentLines.update === 'function') {
      map.folderAgentLines.update(host, state.lines);
    }
    // A shown balloon is drawn from the fresh view, or closed once its member no
    // longer waits; the marks carry aria-expanded to match. This never opens one.
    this.memberCommanderSet().sync({ views: state.views, waits: state.waits });
    // A member's setup run finished: it may have added workspaces, so the
    // members tree is read again. The page never navigates away by itself.
    const setups = memberSetupsFinished(this.memberFolderAgentSetups ?? null, state.views);
    this.memberFolderAgentSetups = setups.next;
    if (setups.finished) void this.handleWorkspacesChanged({});
    if (
      this.teamLooking ||
      state.fast ||
      this.pendingHomeFeeds.some(v => ['looking', 'setting_up'].includes(v.state))
    )
      retry();
  }

  renderDetachmentPanel() {
    if (!this.isGroupWorkspace()) return '';
    return this.railPanelHTML({
      key: 'members',
      title: 'Detachment',
      count: this.detachmentMemberCount(),
      className: 'ws-cmd-detachment-panel',
      add: { label: 'Add member' },
      verb: { label: 'Add Member' },
      bodyClassName: 'ws-cmd-detachment-body',
      body: () =>
        '<div class="ws-cmd-members-host" data-cmd-members-host>' +
        '<div class="ws-cmd-rail-empty">Loading detachment...</div>' +
        '</div>'
    });
  }

  // ---------- notes panel (tag filter + multi-select) ----------

  tagFilterHelper() {
    return (typeof window !== 'undefined' && window.OriTagFilterBar) || null;
  }

  noteFilterActiveTags() {
    const bar = this.noteFilterBar;
    return bar && typeof bar.getActiveTags === 'function' ? bar.getActiveTags() : [];
  }

  visibleNotes(notes) {
    const all = Array.isArray(notes) ? notes : [];
    const active = this.noteFilterActiveTags();
    const helper = this.tagFilterHelper();
    if (!active.length || !helper || typeof helper.filterItems !== 'function') return all;
    return helper.filterItems(all, active);
  }

  isNoteSelected(id) {
    const set = this.page && this.page.selectedNoteIds;
    return set && typeof set.has === 'function' ? set.has(String(id)) : false;
  }

  // `total` is the unfiltered count: an empty `list` with notes behind it means
  // the tag filter hid them all, which reads differently from having none.
  noteRowsHTML(list, total) {
    const arr = Array.isArray(list) ? list : [];
    if (!arr.length) {
      return [
        this.railEmptyHTML(total ? 'No notes match the active tag filter.' : 'No notes yet.')
      ];
    }
    return arr.map(note => {
      const id = String(note.id || '');
      const label = escapeHtml(note.name || note.title || 'Untitled Note');
      return (
        '<div class="ws-cmd-rail-item ws-cmd-note-row">' +
        '<input type="checkbox" class="ws-cmd-note-check" data-cmd-note-select="' +
        escapeHtml(id) +
        '"' +
        (this.isNoteSelected(id) ? ' checked' : '') +
        ' aria-label="Select ' +
        label +
        '">' +
        '<button type="button" class="ws-cmd-note-open" data-cmd-open-section="notes" data-cmd-item-id="' +
        escapeHtml(id) +
        '"><span class="ws-cmd-rail-t">' +
        label +
        '</span></button>' +
        '</div>'
      );
    });
  }

  noteMultiSelectToolbarHTML() {
    return (
      '<div class="ws-cmd-note-tools" role="group" aria-label="Note bulk actions">' +
      '<button type="button" class="ws-cmd-note-tool" data-cmd-note-action="select-all">Select all</button>' +
      '<button type="button" class="ws-cmd-note-tool" data-cmd-note-action="copy">Copy</button>' +
      '<button type="button" class="ws-cmd-note-tool is-danger" data-cmd-note-action="delete">Delete</button>' +
      '<a class="ws-cmd-note-tool" href="' +
      escapeHtml(this.workspaceRoute('/notes')) +
      '">View all</a>' +
      '</div>'
    );
  }

  renderNotesPanel() {
    const page = this.page || {};
    const all = Array.isArray(page.notes) ? page.notes : [];
    return this.railPanelHTML({
      key: 'notes',
      // "Workspace notes" on every workspace (PRD 766 FR25): the HQ's Notes
      // panel is the user's own notes folder, so this row says whose notes.
      title: HQ_LABELS.workspaceNotes,
      count: all.length,
      className: 'ws-cmd-notes-panel',
      add: { label: 'New note' },
      verb: { label: 'New Note' },
      body: () =>
        '<div class="ws-cmd-note-filter" data-cmd-note-filter></div>' +
        this.noteMultiSelectToolbarHTML() +
        this.noteRowsHTML(this.visibleNotes(all), all.length).join('')
    });
  }

  ensureNoteFilterBar() {
    if (this.noteFilterBar) return this.noteFilterBar;
    const helper = this.tagFilterHelper();
    if (!helper || typeof helper.createTagFilterBar !== 'function') return null;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function')
      return null;
    const holder = document.createElement('div');
    this.noteFilterBar = helper.createTagFilterBar({
      container: holder,
      label: 'Tags',
      onChange: () => this.render()
    });
    return this.noteFilterBar;
  }

  mountNoteFilterBar() {
    if (!this.container) return;
    const host = this.container.querySelector('[data-cmd-note-filter]');
    if (!host) return;
    const bar = this.ensureNoteFilterBar();
    if (!bar || !bar.element) return;
    const notes = Array.isArray(this.page && this.page.notes) ? this.page.notes : [];
    const helper = this.tagFilterHelper();
    if (
      helper &&
      typeof helper.collectTags === 'function' &&
      typeof bar.setAvailableTags === 'function'
    ) {
      bar.setAvailableTags(helper.collectTags(notes));
    }
    host.innerHTML = '';
    host.appendChild(bar.element);
  }

  renderSchedulesPanel() {
    const page = this.page || {};
    const schedules = Array.isArray(page.schedules) ? page.schedules : [];
    return this.railPanelHTML({
      key: 'schedules',
      title: 'Schedules',
      count: schedules.length,
      add: { label: 'New schedule' },
      verb: { label: 'Open Schedules' },
      body: () =>
        this.railItems(schedules, s => s.name || s.task_description || 'Unnamed Schedule', {
          action: s =>
            'data-cmd-open-section="schedules" data-cmd-item-id="' +
            escapeHtml(String(s.id || '')) +
            '"'
        }).join('') || this.railEmptyHTML('No schedules yet.')
    });
  }

  renderSessionsPanel() {
    const page = this.page || {};
    const sessions = Array.isArray(page.sessions) ? page.sessions : [];
    return this.railPanelHTML({
      key: 'sessions',
      title: 'Sessions',
      count: sessions.length,
      add: { label: 'New session' },
      verb: { label: 'New Session' },
      body: () =>
        this.railItems(sessions, s => s.title || s.name || 'Untitled Session', {
          action: s =>
            'data-cmd-open-section="sessions" data-cmd-item-id="' +
            escapeHtml(String(s.id || '')) +
            '"',
          metaOf: s => s.agent_name || ''
        }).join('') || this.railEmptyHTML('No sessions yet.')
    });
  }

  renderFoldersPanel({ title = 'Linked Folders' } = {}) {
    const dirs = this.folderRowData();
    return this.railPanelHTML({
      key: 'folders',
      title,
      count: dirs.length,
      add: { label: 'Link folder' },
      verb: { label: 'Link Folder' },
      body: () =>
        this.folderRailItems(dirs).join('') || this.railEmptyHTML('No linked folders yet.')
    });
  }

  // Fixed order. Detachment renders only for a group and Stations only where
  // the workspace has stations; the rest are always rows, empty or not.
  renderRail() {
    return (
      this.renderBacklogPanel() +
      this.renderNotesPanel() +
      this.renderSchedulesPanel() +
      this.renderSessionsPanel() +
      this.renderFoldersPanel() +
      this.renderDetachmentPanel() +
      this.renderFilesPanel() +
      this.renderSystemsPanel() +
      this.renderStationsRailPanel()
    );
  }

  normalizeSystemTab(key) {
    return this.systemTab(key).key;
  }

  openSystemTab(key = 'triggers') {
    this.activeRailSection = 'systems';
    this.activeSystemTab = this.normalizeSystemTab(key);
    this.render();
  }

  ensureSharedSurfaceAnchor(key, selector) {
    if (!this.sharedSurfaceAnchors) this.sharedSurfaceAnchors = {};
    const existing = this.sharedSurfaceAnchors[key];
    if (existing && existing.node) return existing;
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function')
      return null;
    const node = document.querySelector ? document.querySelector(selector) : null;
    if (!node || !node.parentNode) return null;
    const anchor =
      typeof document.createComment === 'function'
        ? document.createComment('workspace-command-' + key + '-anchor')
        : null;
    if (anchor && node.parentNode) {
      node.parentNode.insertBefore(anchor, node);
    }
    const record = { node, anchor, parent: node.parentNode };
    this.sharedSurfaceAnchors[key] = record;
    return record;
  }

  mountSharedSurface(key, selector, host) {
    const record = this.ensureSharedSurfaceAnchor(key, selector);
    if (!record || !record.node || !host || typeof host.appendChild !== 'function') return null;
    host.innerHTML = '';
    host.appendChild(record.node);
    record.node.hidden = false;
    return record.node;
  }

  restoreSharedSurface(key) {
    const record = this.sharedSurfaceAnchors && this.sharedSurfaceAnchors[key];
    if (!record || !record.node) return;
    const parent =
      record.anchor && record.anchor.parentNode ? record.anchor.parentNode : record.parent;
    if (!parent || typeof parent.insertBefore !== 'function') return;
    if (record.node.parentNode === parent) return;
    parent.insertBefore(record.node, record.anchor ? record.anchor.nextSibling : null);
  }

  restoreSharedSurfaces() {
    this.restoreSharedSurface('config');
    this.restoreSharedSurface('tools');
    this.restoreSharedSurface('members');
    this.restoreSharedSurface('board');
    this.parkFollowUpsSurface();
    this.parkHQPanels();
  }

  // ── Follow-ups panel (#workspaceFollowupMount) ──────────────────────────
  // Live DOM owned by workspace-followups.js, with its own listeners, focus and
  // collapse state. It lives in #workspace-detail-shared-hosts at rest; Details
  // shows it below the Goal panel and Map below the map shell (PRD
  // hq-details-landing FR1-FR3). Tickets and Dashboard leave it at home.

  renderFollowUpsHost() {
    return '<div class="ws-cmd-followups-host" data-cmd-followups-host></div>';
  }

  // Before a rebuild or a mode switch: remember a focused control inside the
  // panel, then put the panel back at home so the innerHTML write cannot detach
  // it. A mode switch parks it before render() parks it again, so a capture is
  // kept until the next syncFollowUpsSurface() uses or drops it.
  parkFollowUpsSurface() {
    const record = this.sharedSurfaceAnchors && this.sharedSurfaceAnchors.followups;
    if (!record || !record.node) return;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (
      active &&
      active !== record.node &&
      typeof record.node.contains === 'function' &&
      record.node.contains(active)
    ) {
      this.followUpsFocus = active;
    }
    this.restoreSharedSurface('followups');
  }

  syncFollowUpsSurface() {
    const focus = this.followUpsFocus || null;
    this.followUpsFocus = null;
    const host =
      this.active && this.container && typeof this.container.querySelector === 'function'
        ? this.container.querySelector('[data-cmd-followups-host]')
        : null;
    if (!host) {
      this.restoreSharedSurface('followups');
      return;
    }
    const node = this.mountSharedSurface('followups', '#workspaceFollowupMount', host);
    if (!node) return;
    // mountSharedSurface unhides the node; the panel itself decides whether it
    // has anything to show, so a workspace without follow-ups shows nothing (FR5).
    const rendered =
      typeof node.querySelector === 'function' &&
      Boolean(node.querySelector('.workspace-followups'));
    node.hidden = !rendered;
    if (focus && typeof focus.focus === 'function' && node.contains(focus)) {
      focus.focus({ preventScroll: true });
    }
    // A deep-linked card rendered while the panel was parked is scrolled into
    // view now that it has a place; the module does this once (FR4).
    const api = typeof window !== 'undefined' ? window.WorkspaceFollowUps : null;
    if (rendered && api && typeof api.refocus === 'function') api.refocus();
  }

  // ── Personal HQ Details (PRD 766) ──────────────────────────────────────
  // The HQ's Details mode opens in the office, followed by a main column of
  // panels (Needs you, Notes, Follow-ups, stations) and a regrouped rail. It
  // never draws the agent deck, the work-first strip or the admin block. Every
  // other workspace keeps the composition in render().
  //
  // Stateful panels are live nodes placed into hosts after the innerHTML write
  // and parked at #workspace-detail-shared-hosts before the next one, the way
  // follow-ups are, so a background refresh never rebuilds them.

  renderHQDetails() {
    if (this.hqReview) this.hqOffice ||= new HQOffice(this, this.hqReview.hq);
    return (
      (this.hqOffice
        ? '<section class="hq-office" data-hq-office aria-label="Personal HQ office"></section>'
        : '') +
      this.renderHQGitHubHost() +
      '<div class="ws-cmd-layout is-hq">' +
      '<main class="ws-cmd-main ws-hq-main">' +
      this.hqNeedsYouHTML() +
      (this.firstVisit?.receiptHTML?.() || '') +
      (this.firstVisit?.view().layout.notes === false || this.hqOffice?.showCapture() === false
        ? ''
        : this.renderHQNotesHost()) +
      this.renderFollowUpsHost() +
      this.hqStationsGridHTML() +
      '</main>' +
      '<aside class="ws-cmd-rail ws-hq-rail' +
      (this.railPointerFocus ? ' is-pointer' : '') +
      '">' +
      this.renderHQRail() +
      '</aside>' +
      '</div>'
    );
  }

  // Team stays first. Empty rows keep their existing renderers and accordion
  // under More; a guided visit folds every row, including Portability.
  renderHQRail() {
    const counts = new Map(this.presentRailSections().map(row => [row.key, row.count]));
    const goal = String(this.missionSummary().mission || '').trim();
    const tools = this.computeStats().tools;
    const row = (key, label, group, html, empty = !counts.get(key)) => ({
      key,
      label,
      group,
      html,
      empty
    });
    const rows = [
      row('notes', HQ_LABELS.workspaceNotes, 'workspace', this.renderNotesPanel()),
      row('sessions', HQ_LABELS.sessions, 'workspace', this.renderSessionsPanel()),
      row('files', HQ_LABELS.files, 'workspace', this.renderFilesPanel()),
      row('backlog', HQ_LABELS.backlog, 'workspace', this.renderBacklogPanel()),
      row(
        'folders',
        HQ_LABELS.linkedFolders,
        'setup',
        this.renderFoldersPanel({ title: HQ_LABELS.linkedFolders })
      ),
      row(
        'tools',
        HQ_LABELS.tools,
        'setup',
        this.hqRailLinkRow({
          key: 'tools',
          label: HQ_LABELS.tools,
          count: tools,
          aria: 'Open tools: MCP, skills, plugins, and find tools'
        }),
        !tools
      ),
      row(
        'hq-capabilities',
        HQ_LABELS.capabilities,
        'setup',
        this.hqSystemsRowHTML('hq-capabilities', HQ_LABELS.capabilities, 'capabilities'),
        true
      ),
      row(
        'hq-triggers',
        HQ_LABELS.triggers,
        'setup',
        this.hqSystemsRowHTML('hq-triggers', HQ_LABELS.triggers, 'triggers'),
        true
      ),
      row('schedules', HQ_LABELS.schedules, 'setup', this.renderSchedulesPanel()),
      row(
        'goal',
        HQ_LABELS.goal,
        'setup',
        this.hqRailLinkRow({
          key: 'goal',
          label: HQ_LABELS.goal,
          detail: goal || 'Not set',
          aria: 'Open the goal'
        }),
        !goal
      ),
      // The live portability mount is never empty, even when not ready to move.
      row(
        'portability',
        HQ_LABELS.portability,
        'setup',
        '<section class="ws-cmd-panel ws-hq-link-row ws-hq-portability">' +
          '<div class="ws-cmd-panel-head is-toggle-only">' +
          '<h4 class="ws-cmd-panel-title"><span class="ws-hq-link-label">' +
          escapeHtml(HQ_LABELS.portability) +
          '</span></h4>' +
          '<span class="ws-cmd-continuity-mount" data-cmd-continuity-mount></span>' +
          '</div></section>',
        false
      )
    ];
    const guided = this.firstVisit?.view().layout.railAllUnderMore;
    const folded = rows.filter(row => guided || row.empty);
    const visible = rows.filter(row => !guided && !row.empty);
    this._hqFoldedRailKeys = new Set(folded.map(row => row.key));
    // A remembered or explicitly opened section may be under More. Its
    // accordion body must be reachable; no additional storage key is needed.
    if (this._hqFoldedRailKeys.has(this.activeRailSection)) this.hqRailMoreOpen = true;
    const groups = (list, suffix = '') =>
      ['workspace', 'setup']
        .map(group => {
          const members = list.filter(row => row.group === group);
          if (!members.length) return '';
          const titleID = 'ws-hq-setup-title' + suffix;
          return group === 'workspace'
            ? '<div class="ws-hq-rail-group" role="group" aria-label="Workspace">' +
                members.map(row => row.html).join('') +
                '</div>'
            : '<div class="ws-hq-rail-group ws-hq-setup" role="group" aria-labelledby="' +
                titleID +
                '">' +
                '<h3 class="ws-hq-rail-group-title" id="' +
                titleID +
                '">' +
                escapeHtml(HQ_LABELS.setup) +
                '</h3>' +
                members.map(row => row.html).join('') +
                '</div>';
        })
        .join('');
    const names =
      folded
        .slice(0, 3)
        .map(row => row.label)
        .join(', ') +
      (folded.length > 3 ? ' ' + HQ_LABELS.moreCount.replace('{count}', folded.length - 3) : '');
    return (
      this.hqTeamHTML() +
      groups(visible) +
      (folded.length
        ? '<section class="ws-hq-rail-more"><button type="button" class="ws-cmd-panel-toggle" data-cmd-hq-rail-more aria-expanded="' +
          Boolean(this.hqRailMoreOpen) +
          '" aria-controls="hq-rail-more-rows">' +
          '<span class="ws-hq-rail-more-label"><span class="ws-cmd-panel-chevron" aria-hidden="true">▸</span>' +
          escapeHtml(HQ_LABELS.more) +
          '</span><small>' +
          escapeHtml(names) +
          '</small></button>' +
          '<div id="hq-rail-more-rows"' +
          (this.hqRailMoreOpen ? '' : ' hidden') +
          '>' +
          groups(folded, '-more') +
          '</div></section>'
        : '')
    );
  }

  hqTeamHTML() {
    const page = this.page || {};
    let groups = [];
    try {
      groups = typeof page.buildAgentGroups === 'function' ? page.buildAgentGroups() || [] : [];
    } catch (_error) {
      groups = [];
    }
    const agents = groups
      .filter(group => group && !group.isUnassigned && String(group.name || '').trim())
      .map(group => this.agentViewModel(group))
      .filter(Boolean)
      .sort((a, b) => (a.entry === b.entry ? 0 : a.entry ? -1 : 1));
    const rows = agents
      .map(
        agent =>
          '<li class="ws-hq-team-row' +
          (agent.entry ? ' is-lead' : '') +
          '">' +
          this.agentCharacterHTML(agent, 'roster') +
          '<span class="ws-hq-team-copy">' +
          '<button type="button" class="ws-hq-team-name" data-cmd-hq-rail="agents" aria-label="' +
          escapeHtml('Open ' + agent.name) +
          '">' +
          escapeHtml(agent.name) +
          '</button>' +
          '<span class="ws-hq-team-role">' +
          (agent.entry
            ? '<span class="ws-hq-chip is-lead">' + escapeHtml(HQ_LABELS.lead) + '</span> '
            : '') +
          escapeHtml(agent.role?.label || 'Agent') +
          '</span>' +
          '</span>' +
          '<span class="ws-hq-team-status">' +
          escapeHtml(agent.status?.label || 'Idle') +
          '</span>' +
          '<button type="button" class="ws-cmd-agent-action" data-cmd-add-task="' +
          escapeHtml(agent.encodedName) +
          '" aria-label="' +
          escapeHtml(HQ_LABELS.giveTask + ' to ' + agent.name) +
          '">' +
          escapeHtml(HQ_LABELS.giveTask) +
          '</button>' +
          '</li>'
      )
      .join('');
    return (
      '<section class="ws-hq-team" aria-labelledby="ws-hq-team-title">' +
      '<h3 class="ws-hq-rail-group-title" id="ws-hq-team-title">' +
      escapeHtml(HQ_LABELS.team) +
      (agents.length ? ' <span class="ws-hq-panel-count">' + agents.length + '</span>' : '') +
      '</h3>' +
      (rows
        ? '<ul class="ws-hq-team-list">' + rows + '</ul>'
        : '<p class="ws-hq-empty">' +
          escapeHtml(this.emptyRosterText()) +
          '</p>' +
          '<button type="button" class="ws-cmd-agent-action" data-cmd-hq-rail="agents">Hire</button>') +
      '</section>'
    );
  }

  // A Setup row that opens somewhere else (a modal, the goal) rather than
  // expanding in the rail.
  hqRailLinkRow({ key, label, count, detail, aria }) {
    return (
      '<section class="ws-cmd-panel ws-hq-link-row">' +
      '<div class="ws-cmd-panel-head is-toggle-only">' +
      '<h4 class="ws-cmd-panel-title">' +
      '<button type="button" class="ws-cmd-panel-toggle" data-cmd-hq-rail="' +
      escapeHtml(key) +
      '" aria-label="' +
      escapeHtml(aria || label) +
      '">' +
      '<span class="ws-cmd-panel-name">' +
      escapeHtml(label) +
      '</span>' +
      (Number(count) > 0
        ? '<span class="ws-cmd-panel-count">' + escapeHtml(String(count)) + '</span>'
        : '') +
      (detail ? '<span class="ws-hq-link-detail">' + escapeHtml(detail) + '</span>' : '') +
      '</button>' +
      '</h4>' +
      '</div>' +
      '</section>'
    );
  }

  // Capabilities and Triggers are the two Systems tabs, each its own Setup
  // row here; both mount the same Systems surface (syncSystemsSurface).
  hqSystemsRowHTML(key, title, tab) {
    return this.railPanelHTML({
      key,
      title,
      count: 0,
      // Not ws-cmd-systems-panel: that class widens the rail when open, and an
      // HQ Setup row must leave the column widths alone (FR20).
      className: 'ws-hq-setup-panel',
      bodyClassName: 'ws-cmd-systems-body',
      body: () =>
        '<div class="ws-cmd-system-host" data-cmd-system-host>' +
        '<div class="ws-cmd-rail-empty">Loading ' +
        escapeHtml(this.systemTab(tab).label) +
        '...</div>' +
        '</div>'
    });
  }

  // Which Systems tab the rail shows open: the Systems row's own tab, or the
  // tab an HQ Setup row stands for. Null when no Systems surface is open.
  systemsRailTab() {
    switch (this.activeRailSection) {
      case 'systems':
        return this.activeSystemTab;
      case 'hq-triggers':
        return 'triggers';
      case 'hq-capabilities':
        return 'capabilities';
      default:
        return null;
    }
  }

  runHQRailAction(key, trigger) {
    if (key === 'tools') {
      this.openStatModal('tools', trigger);
      return;
    }
    if (key === 'agents') {
      this.openStatModal('agents', trigger);
      return;
    }
    if (key === 'goal') {
      const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
      if (mission && typeof mission.openGoalModal === 'function') mission.openGoalModal();
    }
  }

  renderHQNotesHost() {
    const tip =
      this.hqTipScope() === 'overview'
        ? this.hqTipView().parts.find(part => part.key === NOTES_PART)
        : null;
    if (!tip) return '<div class="ws-hq-panel-host" data-cmd-hq-host="notes"></div>';
    // Keep the first-visit tip beside the quick capture, never over its input.
    return (
      '<div class="ws-hq-tip-cell">' +
      '<div class="ws-hq-panel-host' +
      (tip.marked ? ' is-tip-marked' : '') +
      '" data-cmd-hq-host="notes" data-hq-tip-part="' +
      NOTES_PART +
      '" data-hq-tip-trigger="mark"></div>' +
      (tip.marked ? this.hqTipMarkHTML(NOTES_PART, HQ_LABELS.notes) : '') +
      '</div>'
    );
  }

  // ── HQ header (FR5–FR9) ──
  // Name, "Your HQ" and the workflow chip, the description, and one line of
  // facts: the lead, the goal and a portability word with no timestamp. The
  // name, description and goal edit exactly as they do in Map mode. The view
  // switch keeps Details / Map / Tickets / Plans; the rarer destinations sit
  // behind "More views".

  hqCommandBarHTML(ws, name, mode, stats) {
    const description = String((ws && ws.description) || '').trim();
    const isLongDescription = Array.from(description).length > 150;
    const descriptionClass =
      'ws-cmd-description' +
      (!description ? ' is-empty' : '') +
      (isLongDescription && !this.identityExpanded ? ' is-collapsed' : '');
    return (
      '<header class="ws-cmd-topbar ws-hq-header" aria-labelledby="ws-hq-title">' +
      '<div class="ws-cmd-nav">' +
      '<a class="ws-cmd-nav-btn" data-cmd-nav-home href="' +
      this.homeNavURL() +
      '" aria-label="Back to the workspace map on Home">Home</a>' +
      this.parentGroupLinkHTML() +
      this.projectOpenActionHTML() +
      this.commandViewSwitchHTML() +
      this.hqMoreViewsHTML() +
      '</div>' +
      '<div class="ws-cmd-title ws-hq-title">' +
      '<div class="ws-cmd-title-row">' +
      '<h2 id="ws-hq-title">' +
      escapeHtml(name) +
      '</h2>' +
      '<span class="ws-hq-chip is-hq">' +
      escapeHtml(HQ_LABELS.yourHQ) +
      '</span>' +
      (mode ? '<span class="ws-hq-chip">Workflow · ' + escapeHtml(mode) + '</span>' : '') +
      '<button type="button" class="ws-cmd-mini-btn" data-cmd-edit-identity="name" aria-label="Edit workspace name">Edit</button>' +
      '</div>' +
      '<div class="ws-cmd-description-row">' +
      '<p class="' +
      descriptionClass +
      '">' +
      escapeHtml(description || 'No description') +
      '</p>' +
      '<button type="button" class="ws-cmd-mini-btn" data-cmd-edit-identity="description" aria-label="Edit workspace description and intent">Edit</button>' +
      (isLongDescription
        ? '<button type="button" class="ws-cmd-mini-btn" data-cmd-toggle-description aria-expanded="' +
          (this.identityExpanded ? 'true' : 'false') +
          '">' +
          (this.identityExpanded ? 'Less' : 'More') +
          '</button>'
        : '') +
      '</div>' +
      '<p class="ws-hq-facts" data-cmd-hq-facts>' +
      this.hqFactsHTML() +
      '</p>' +
      this.identityEditorHTML(name, description) +
      '</div>' +
      '<div class="ws-cmd-readout ws-hq-tiles" role="group" aria-label="At a glance">' +
      this.hqTilesHTML(stats) +
      '</div>' +
      '</header>'
    );
  }

  // The lead holds the entry-agent slot; first in the team either way.
  hqTeam() {
    const page = this.page || {};
    let groups = [];
    try {
      groups = typeof page.buildAgentGroups === 'function' ? page.buildAgentGroups() || [] : [];
    } catch (_error) {
      groups = [];
    }
    return groups
      .filter(group => group && !group.isUnassigned && String(group.name || '').trim())
      .map(group => ({
        name: String(group.name),
        isLead: this.isEntryAgentGroup(group),
        tasks: Array.isArray(group.tasks) ? group.tasks : []
      }))
      .sort((a, b) => (a.isLead === b.isLead ? 0 : a.isLead ? -1 : 1));
  }

  hqFactsHTML() {
    const lead = this.hqTeam().find(agent => agent.isLead);
    const mission = this.missionSummary();
    const goal = String(mission.mission || '').trim();
    const goalLoaded = typeof mission.mission === 'string';
    const portability = portabilityWord(
      typeof window !== 'undefined' ? window.WorkspaceContinuityStatus?.view : null
    );
    const fact = (label, value, extra = '') =>
      '<span class="ws-hq-fact"><span class="ws-hq-fact-label">' +
      escapeHtml(label) +
      '</span> ' +
      '<span class="ws-hq-fact-value">' +
      escapeHtml(value) +
      '</span>' +
      extra +
      '</span>';
    return (
      fact(HQ_LABELS.lead, lead ? lead.name : 'No lead yet') +
      fact(
        HQ_LABELS.goal,
        goal || (goalLoaded ? 'Not set' : '…'),
        '<button type="button" class="ws-cmd-mini-btn" data-cmd-hq-goal-edit aria-label="' +
          (goal ? 'Edit goal' : 'Set goal') +
          '">' +
          (goal ? 'Edit' : 'Set') +
          '</button>'
      ) +
      (portability ? fact(HQ_LABELS.portability, portability) : '')
    );
  }

  hqFollowUpsCount() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function')
      return null;
    const mount = document.getElementById('workspaceFollowupMount');
    const raw = mount && mount.dataset ? mount.dataset.followupCount : undefined;
    return raw === undefined || raw === '' ? null : Number(raw) || 0;
  }

  // What the Needs you tile counts: the Needs you panel's rows.
  hqNeedsYouCount() {
    return this.hqNeedsYou().total;
  }

  // ── Main column: Needs you and the stations grid (FR14, FR17) ──

  // Every station the HQ has, as a card, in grid order. Each station's own
  // state() decides its words; Notes is its own panel and is left out.
  hqCards() {
    return hqStationCards(
      this.listedStationRegistry().map(entry => {
        let state = {};
        try {
          state = (typeof entry.state === 'function' && entry.state()) || {};
        } catch (_error) {
          state = { value: 'Unavailable', tone: 'degraded' };
        }
        return { key: entry.key, label: entry.label, state };
      })
    );
  }

  // The rows the inbox's own Needs you list shows (not its FYI or ignorable
  // groups), read from its live mount above the header.
  hqMailRows() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return [];
    const mount = document.getElementById('workspaceNeedsYouMount');
    if (!mount || mount.hidden || typeof mount.querySelectorAll !== 'function') return [];
    return Array.from(mount.querySelectorAll('.needs-you__row'))
      .filter(row => !(typeof row.closest === 'function' && row.closest('.needs-you__group')))
      .map((row, index) => {
        const text = selector =>
          String(row.querySelector?.(selector)?.textContent || '')
            .replace(/\s+/g, ' ')
            .trim();
        const action = row.querySelector?.(
          '.needs-you__actions button, .needs-you__actions a[href]'
        );
        return {
          index,
          from: text('.needs-you__from'),
          subject: text('.needs-you__subject'),
          why: text('.needs-you__why'),
          action: String(action?.textContent || '').trim() || 'Open'
        };
      });
  }

  hqReviewStrip() {
    const review = this.hqReview;
    return review && (review.rows.length || review.partial)
      ? reviewPanel(review, false, escapeHtml)
      : '';
  }

  hqNeedsYou({ all = false } = {}) {
    const review = this.hqReview;
    const state = review || this.viewMode !== 'map' ? this.hqAttentionState() : {};
    // Local setup and station shortcuts stay accessible but are not extra
    // decisions. In particular Watchtower and Brief aren't queue entries.
    const local = hqNeedsYouRows({
      ...(review ? { setup: state.setup, goal: state.goal, github: state.github } : state),
      mail: this.hqMailRows(),
      stations: stationsNeedingYou(this.hqCards()).filter(
        card => !review || !['watchtower', 'daily-brief'].includes(card.key)
      ),
      notes: notesNudge(this.notesState().secondBrain),
      ...(all ? { limit: Infinity } : {})
    });
    if (!review) return local;
    const rows = all ? [...reviewRows(review), ...local.rows] : local.rows;
    return { rows, total: review.rows.length, more: 0 };
  }

  hqNeedsYouHTML() {
    const hidden =
      this.firstVisit?.view().layout.hideEmptyNeeds &&
      !this.hqNeedsYou().total &&
      !this.hqReview?.partial;
    return (
      '<section class="ws-hq-panel ws-hq-needs" data-cmd-hq-needs aria-labelledby="ws-hq-needs-title"' +
      (hidden ? ' hidden' : '') +
      '>' +
      this.hqNeedsYouInnerHTML() +
      '</section>' +
      // After "Show all", the inbox's own full list (its FYI and ignorable
      // groups too) sits right under the panel.
      (this.hqNeedsYouExpanded && this.hqMailRows().length
        ? '<div class="ws-hq-panel-host" data-cmd-hq-host="needs-you"></div>'
        : '')
    );
  }

  hqNeedsYouInnerHTML() {
    const needs = this.hqNeedsYou({ all: this.hqNeedsYouExpanded === true });
    const rows = needs.rows;
    this._hqNeedsYouRows = rows;
    const head = this.hqReview
      ? reviewPanel(this.hqReview, this.hqNeedsYouExpanded, escapeHtml)
      : '<header class="ws-hq-panel-head">' +
        '<h3 class="ws-hq-panel-title" id="ws-hq-needs-title">' +
        escapeHtml(HQ_LABELS.needsYou) +
        '</h3>' +
        '<span class="ws-hq-panel-count">' +
        needs.total +
        '</span>' +
        (needs.more && !this.hqNeedsYouExpanded
          ? '<button type="button" class="ws-cmd-mini-btn" data-cmd-hq-needs-all>' +
            escapeHtml(HQ_LABELS.showAll) +
            ' (' +
            needs.total +
            ')</button>'
          : '') +
        '</header>';
    if (!rows.length) {
      if (this.hqReview) return head;
      return head + '<p class="ws-hq-empty">' + escapeHtml(HQ_LABELS.nothingNeedsYou) + '</p>';
    }
    return (
      head +
      '<ul class="ws-hq-needs-list">' +
      rows
        .map(
          row =>
            '<li class="ws-hq-needs-row">' +
            '<span class="ws-hq-chip is-' +
            escapeHtml(String(row.category).toLowerCase()) +
            '">' +
            escapeHtml(row.category) +
            '</span>' +
            '<span class="ws-hq-needs-text">' +
            escapeHtml(row.sentence) +
            '</span>' +
            '<span class="ws-hq-needs-actions">' +
            row.actions
              .map(
                (action, index) =>
                  '<button type="button" class="ws-cmd-agent-action" data-cmd-hq-needs-action="' +
                  escapeHtml(row.key + '#' + index) +
                  '">' +
                  escapeHtml(action.label) +
                  '</button>'
              )
              .join('') +
            '</span>' +
            '</li>'
        )
        .join('') +
      '</ul>'
    );
  }

  runHQNeedsYouAction(key, trigger) {
    const [rowKey, indexText = '0'] = String(key || '').split('#');
    if (rowKey.startsWith('review:')) return this.hqReview?.run(rowKey.slice(7), trigger);
    const row = (this._hqNeedsYouRows || []).find(item => item.key === rowKey);
    const action = row && row.actions[Number(indexText)];
    if (!action) return;
    if (action.kind === 'station') {
      this.runHQStationAction(action.key, trigger);
      return;
    }
    if (action.kind === 'notes') {
      this.navigateTo(MY_NOTES_URL + '?view=loops');
      return;
    }
    if (action.kind === 'mail') {
      const mount =
        typeof document !== 'undefined' ? document.getElementById('workspaceNeedsYouMount') : null;
      const rows = mount
        ? Array.from(mount.querySelectorAll('.needs-you__row')).filter(
            item => !(typeof item.closest === 'function' && item.closest('.needs-you__group'))
          )
        : [];
      const control = rows[action.index]?.querySelector?.(
        '.needs-you__actions button, .needs-you__actions a[href]'
      );
      control?.click?.();
      return;
    }
    this.runHQAttentionAction(key, trigger);
  }

  // The inbox's own Needs you surface, under the panel after "Show all".
  syncHQNeedsYouSurface() {
    const host = this.container?.querySelector?.('[data-cmd-hq-host="needs-you"]');
    if (!host) {
      this.restoreSharedSurface('hq-needs-you');
      return;
    }
    this.mountSharedSurface('hq-needs-you', '#workspaceNeedsYouMount', host);
  }

  // The cards and folded setup buttons the grid draws. One place, so the
  // first-visit tips explain exactly what is on the page.
  hqStationLayout() {
    if (builtHQStations(this.page?.workspace) !== null)
      return { cards: this.hqCards(), folded: [] };
    const layout = this.firstVisit?.view().layout;
    const revealed = layout?.stationKeys;
    const all = this.hqCards().filter(card => !revealed || revealed.includes(card.key));
    const { active, unused } = hqStationGroups(all);
    return {
      cards: revealed ? all : active,
      folded: layout?.foldedStations === false ? [] : unused
    };
  }

  hqStationsGridHTML() {
    const { cards, folded } = this.hqStationLayout();
    const tips = this.hqTipScope() === 'overview' ? this.hqTipView(cards) : null;
    const tipFor = card => tips?.parts.find(part => part.key === partKeyForCard(card.key));
    if (!cards.length && !folded.length) return '';
    return (
      '<section class="ws-hq-panel ws-hq-stations" aria-labelledby="ws-hq-stations-title">' +
      '<header class="ws-hq-panel-head">' +
      '<h3 class="ws-hq-panel-title" id="ws-hq-stations-title">' +
      escapeHtml(HQ_LABELS.stations) +
      '</h3>' +
      '<span class="ws-hq-panel-count">' +
      (cards.length + folded.length) +
      '</span>' +
      '</header>' +
      (cards.length
        ? '<ul class="ws-hq-station-grid">' +
          cards
            .map(card => {
              const stateClass = card.stateWord.toLowerCase().replace(/\s+/g, '-');
              const tip = tipFor(card);
              return (
                '<li class="ws-hq-station-cell">' +
                '<button type="button" class="ws-hq-station is-' +
                escapeHtml(stateClass) +
                (card.configured ? '' : ' is-unset') +
                (tip?.marked ? ' is-tip-marked' : '') +
                '" data-cmd-hq-card="' +
                escapeHtml(card.key) +
                '" aria-label="' +
                escapeHtml(
                  [card.label + ': ' + card.stateWord, ...card.summary, card.action].join('. ')
                ) +
                '"' +
                (tip ? ' data-hq-tip-part="' + escapeHtml(tip.key) + '"' : '') +
                '>' +
                '<span class="ws-hq-station-head">' +
                '<span class="ws-hq-station-name">' +
                escapeHtml(card.label) +
                '</span>' +
                '<span class="ws-hq-station-state">' +
                escapeHtml(card.stateWord) +
                '</span>' +
                '</span>' +
                card.summary
                  .map(
                    line => '<span class="ws-hq-station-summary">' + escapeHtml(line) + '</span>'
                  )
                  .join('') +
                '<span class="ws-hq-station-action" aria-hidden="true">' +
                escapeHtml(card.action) +
                '</span>' +
                '</button>' +
                (tip?.marked ? this.hqTipMarkHTML(tip.key, card.label) : '') +
                '</li>'
              );
            })
            .join('') +
          '</ul>'
        : '') +
      (folded.length
        ? '<p class="ws-hq-unused"><span>' +
          escapeHtml(HQ_LABELS.stationsUnused) +
          '</span> ' +
          folded
            .map(
              card =>
                '<button type="button" class="ws-hq-unused-action" data-cmd-hq-card="' +
                escapeHtml(card.key) +
                '" aria-label="' +
                escapeHtml(card.action + ' ' + card.label) +
                '">' +
                escapeHtml(card.label) +
                '</button>'
            )
            .join(' ') +
          ' <span>' +
          escapeHtml(HQ_LABELS.stationsUnusedHint) +
          '</span></p>'
        : '') +
      '</section>'
    );
  }

  // ── First-visit tips (hq-part-tips.js, hq-tip-layer.js) ─────────────────
  // Where the tips run right now: 'overview' on the HQ's Details view and 'flow'
  // on its Map in the Flow arrangement, while the first visit is pending; ''
  // everywhere else (the Free arrangement, Tickets, Plans). A finished or
  // never-offered visit, and every HQ built before it existed, sees nothing.
  hqTipScope() {
    if (this.firstVisit?.state !== 'pending') return '';
    if (!this.active || !this.isPersonalHQ()) return '';
    if (this.viewMode === 'details') return 'overview';
    return this.viewMode === 'map' && this.isHQFlowMap() ? 'flow' : '';
  }

  // What this browser has already looked at in this HQ. It only decides whether
  // a part still has its mark; it is never read to decide the visit is pending.
  hqTipLooked() {
    return readTipsLooked(this.railStorage(), this.workspaceId());
  }

  // Keys whose mark stays drawn through a repaint: the tip showing now for a
  // part whose mark was drawn when it appeared (a part looked at earlier has
  // none to keep, and must not get one back), and a `?` that holds focus.
  // Dropping the node under the person's finger or focus ring would drop their
  // place; the mark goes once both end.
  hqTipHeldKeys() {
    const held = new Set();
    const open = this.hqTipLayer?.currentKey?.();
    if (open && this.hqTipKeep?.has(open)) held.add(open);
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    const root = this.container;
    if (active && typeof root?.contains === 'function' && root.contains(active)) {
      const key = active.getAttribute?.('data-hq-tip-mark');
      if (key) held.add(key);
    }
    return held;
  }

  // Which parts are explained. On the Map: the Flow's nodes (`source` is the Flow
  // model, or it is read now). On the Overview: the cards the grid draws
  // (`source` is those cards, or they are read now), plus the Notes panel, which
  // is drawn in the main column and never as a card. Both views use the same
  // part keys, so what has been looked at is shared between them.
  hqTipView(source) {
    const state = this.firstVisit?.state || '';
    const pending = state === 'pending';
    const notes = pending ? this.notesState().secondBrain : null;
    let parts;
    if (this.hqTipScope() === 'flow') {
      const model = source || this.hqFlowModel(this.mapAgentViewModels().agents);
      parts = [...model.sources, ...model.needs]
        .map(node => ({ key: partKeyForFlowNode(node), configured: !node.dashed }))
        .filter(part => part.key);
      // The Notes sentence depends on which Notes there are, so it waits until
      // they have been read rather than say "off" for a moment and then change.
      if (!notes) parts = parts.filter(part => part.key !== NOTES_PART);
    } else {
      const cards = source || this.hqStationLayout().cards;
      parts = cards
        .map(card => ({ key: partKeyForCard(card.key), configured: card.configured }))
        .filter(part => part.key);
      if (notes && this.firstVisit?.view().layout.notes !== false) parts.push({ key: NOTES_PART });
    }
    let looked = null;
    if (pending) {
      looked = this.hqTipLooked();
      for (const key of this.hqTipHeldKeys()) delete looked[key];
    }
    return partTipsView({ state, parts, notes, looked });
  }

  // The tip just became visible: that part has now been looked at. If this is the
  // first look its mark is on the page right now, so it stays until the tip closes.
  hqTipShown(key) {
    const storage = this.railStorage();
    const id = this.workspaceId();
    if (!readTipsLooked(storage, id)[key]) (this.hqTipKeep ||= new Set()).add(key);
    writeTipLooked(storage, id, key);
    // A tip on the Map has taken over from the hint that told the person to
    // point at things. Stacked, the hint is a line in the flow of the page:
    // taking it away now would move the part the person is pointing at, so it
    // stays until its own Close or Escape.
    if (this.hqTipScope() === 'flow' && !this.hqMapIsStacked()) this.closeHQMapHint();
  }

  // The Map stacks its three lanes into one column below this width (the same
  // breakpoint as workspace-command.css).
  hqMapIsStacked() {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 900px)').matches
    );
  }

  // A tip just closed, or focus left a `?` that was kept: a part that has been
  // looked at loses its mark now, without waiting for the next render, unless a
  // tip is still open on it or its `?` still holds focus.
  settleHQTipMarks() {
    const root = this.container;
    if (!root || typeof root.querySelectorAll !== 'function') return;
    const looked = this.hqTipLooked();
    const held = this.hqTipHeldKeys();
    for (const key of [...(this.hqTipKeep || [])]) if (!held.has(key)) this.hqTipKeep.delete(key);
    const watching = (this.hqTipFocusWatch ||= new WeakSet());
    root.querySelectorAll('[data-hq-tip-mark]').forEach(mark => {
      const key = mark.getAttribute('data-hq-tip-mark');
      if (!looked[key]) return;
      if (held.has(key)) {
        // Kept for now: settle again once focus has moved on.
        if (!watching.has(mark) && typeof mark.addEventListener === 'function') {
          watching.add(mark);
          mark.addEventListener(
            'focusout',
            () => {
              watching.delete(mark);
              setTimeout(() => this.settleHQTipMarks(), 0);
            },
            { once: true }
          );
        }
        return;
      }
      const part = root.querySelector('[data-hq-tip-part="' + key + '"]');
      part?.classList?.remove('is-tip-marked');
      mark.remove();
    });
  }

  // The `?` beside a part. A sibling of the part's own button, never inside it,
  // and never carrying an attribute the delegated station click handlers read.
  hqTipMarkHTML(key, name) {
    return (
      '<button type="button" class="ws-hq-tip-mark" data-hq-tip-mark="' +
      escapeHtml(key) +
      '" aria-label="' +
      escapeHtml(whatIsLabel(name)) +
      '" aria-expanded="false" aria-controls="' +
      TIP_ID +
      '"><span aria-hidden="true">?</span></button>'
    );
  }

  // The tip's header: the lead agent's name and face. The face is drawn with an
  // idle tone so it does not borrow a status ring.
  hqTipLead() {
    const group = this.agentGroups().agents.find(item => this.isEntryAgentGroup(item));
    if (!group) return { name: '', faceHTML: '' };
    return {
      name: String(group.name || ''),
      faceHTML: this.agentCharacterHTML({ name: group.name, tone: 'idle' }, 'roster')
    };
  }

  hqTipContent(key) {
    const part = this.hqTipView().parts.find(item => item.key === key);
    if (!part) return null;
    return { sentence: part.sentence, ...this.hqTipLead() };
  }

  // Called by render() after the page is rebuilt and focus restored. The layer
  // finds its anchors again by attribute, so nothing is bound per render.
  syncHQTips() {
    if (!this.hqTipLayer && this.hqTipScope()) {
      this.hqTipLayer = createHqTipLayer({
        root: () => this.container,
        scope: () => (this.firstVisit?.node ? '' : this.hqTipScope()),
        content: key => this.hqTipContent(key),
        onShown: key => this.hqTipShown(key),
        onHidden: () => this.settleHQTipMarks()
      });
    }
    if (!this.hqTipLayer) return;
    this.hqTipLayer.refresh();
    if (this.firstVisit?.state !== 'pending') {
      // The visit is over: the tips and what was remembered about them go.
      clearTipsLooked(this.railStorage(), this.workspaceId());
      this.hqTipLayer.destroy();
      this.hqTipLayer = null;
    }
  }

  // ── The assistant's greeting in the drawer ──────────────────────────────
  // The drawer (personal-assistant-hq-greeting.js) asks the page what to say, so
  // it never reads station state itself. null: not known yet; { show: false }:
  // nothing to greet; { show: true, running, off, steps }: greet.
  hqGreetingView() {
    if (!this.page?.workspace) return null;
    if (!this.isPersonalHQ()) return { show: false };
    const visit = this.firstVisit;
    if (!visit) return { show: false };
    const { cards, folded } = this.hqStationLayout();
    return buildHQGreetingView({
      state: visit.state,
      missions: visit.missions,
      notes: this.notesState().secondBrain,
      resolvedOnLoad: visit.resolvedOnLoad === true && !visit.error,
      failed: visit.error === HQ_LABELS.firstVisitLoadError && !Array.isArray(visit.missions),
      cards,
      folded
    });
  }

  // A choice in the greeting hands off to the owner the suggestions already use.
  // The greeting completes and skips nothing itself. The folder choices are links
  // the browser follows, so they have nothing to run here.
  runHQGreetingChoice(action, trigger) {
    const view = this.hqGreetingView();
    const step = view?.show ? view.steps.find(item => item.action === action) : null;
    if (!step || step.disabled) return false;
    if (action === 'brief') {
      this.openDailyBriefPanel(trigger);
      return true;
    }
    if (action === 'notes') {
      this.openNotesStation(trigger);
      return true;
    }
    if (action === 'note') {
      // The Inbox capture lives on Details; the greeting shows on every HQ view.
      if (this.viewMode !== 'details') this.setCommandViewMode('details', { focus: false });
      this.focusHQNoteCapture(trigger);
      return true;
    }
    return false;
  }

  // Tells the drawer the greeting may have changed, only when it has: a live
  // repaint that changes nothing must not redraw the drawer.
  notifyHQGreeting() {
    if (typeof document === 'undefined' || typeof document.dispatchEvent !== 'function') return;
    if (typeof CustomEvent !== 'function') return;
    // A page that never had a pending visit has nothing to say, and says nothing.
    if (this.firstVisit?.state !== 'pending' && this._hqGreetingSignature === undefined) return;
    let signature;
    try {
      signature = JSON.stringify(this.hqGreetingView());
    } catch (_error) {
      return;
    }
    if (signature === this._hqGreetingSignature) return;
    this._hqGreetingSignature = signature;
    document.dispatchEvent(new CustomEvent('ori:hq-first-visit'));
  }

  hqTilesHTML(stats) {
    const jump = (value, label, key, aria) =>
      '<button type="button" class="ws-cmd-stat" data-cmd-hq-jump="' +
      escapeHtml(key) +
      '" aria-label="' +
      escapeHtml(aria) +
      '"><div class="ws-v">' +
      escapeHtml(value) +
      '</div><div class="ws-l">' +
      escapeHtml(label) +
      '</div></button>';
    const needs = this.hqNeedsYouCount();
    const followUps = this.hqFollowUpsCount();
    const counts = this.currentTicketCounts();
    const open = TicketCounts.isKnown(counts) ? TicketCounts.openCount(counts) : null;
    const team = Number(stats && stats.agents) || 0;
    return (
      jump(needs, HQ_LABELS.needsYou, 'needs-you', HQ_LABELS.needsYou + ': ' + needs) +
      jump(
        followUps === null ? '—' : followUps,
        HQ_LABELS.followUps,
        'followups',
        HQ_LABELS.followUps + (followUps === null ? '' : ': ' + followUps)
      ) +
      this.statBoxHTML(
        open === null ? '—' : open,
        HQ_LABELS.openTasks,
        'tickets',
        HQ_LABELS.openTasks + (open === null ? '' : ': ' + open)
      ) +
      jump(team, HQ_LABELS.team, 'team', HQ_LABELS.team + ': ' + team)
    );
  }

  hqMoreViewsHTML() {
    const open = this.hqMoreViewsOpen === true;
    const item = (href, label) =>
      '<a role="menuitem" class="ws-hq-menu-item" href="' +
      escapeHtml(href) +
      '">' +
      escapeHtml(label) +
      '</a>';
    return (
      '<div class="ws-hq-more" data-cmd-hq-more>' +
      '<button type="button" class="ws-cmd-view-btn ws-hq-more-btn" data-cmd-hq-more-toggle ' +
      'aria-haspopup="menu" aria-expanded="' +
      (open ? 'true' : 'false') +
      '" aria-controls="ws-hq-more-menu">' +
      escapeHtml(HQ_LABELS.moreViews) +
      '</button>' +
      '<div class="ws-hq-menu" id="ws-hq-more-menu" role="menu" aria-label="' +
      escapeHtml(HQ_LABELS.moreViews) +
      '"' +
      (open ? '' : ' hidden') +
      '>' +
      item(this.workspaceRoute('/diagnostics'), 'Diagnostics') +
      item(this.workflowHref(), 'Orchestration Skills') +
      '</div>' +
      '</div>'
    );
  }

  // Extra Overview inputs for the single Needs you builder, read from the
  // page's existing sources. The Map keeps these in its own lane nodes.
  hqAttentionState() {
    const waiting = this.hqWaitingItems();
    const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
    let goalState = null;
    try {
      goalState = mission && typeof mission.getState === 'function' ? mission.getState() : null;
    } catch (_error) {
      goalState = null;
    }
    const briefData = this.dailyBriefStationData();
    const brief = briefData.status === 'ready' ? dailyBriefStatus(briefData) : null;
    return {
      waiting,
      review: (Array.isArray(this.page?.tasks) ? this.page.tasks : [])
        .filter(task => String(task.ticket_state || '').toLowerCase() === 'review')
        .map(task => ({
          taskId: String(task.id || ''),
          title: String(task.description || task.title || '').trim()
        })),
      setup: this.hqMountSignals(),
      goal: { reason: String((goalState && goalState.needs_attention) || '').trim() },
      brief:
        brief && brief.kind === 'ready'
          ? { readyToday: brief.today === true, time: brief.time }
          : null,
      github: this.hqGitHubSignal()
    };
  }

  // The tickets waiting on the user's answer, and whose they are: Needs you
  // and the Flow map's lead card read the same list.
  hqWaitingItems() {
    const page = this.page || {};
    const tasks = Array.isArray(page.tasks) ? page.tasks : [];
    return tasks
      .filter(task => sharedIsNeedsInputTask(task))
      .map(task => {
        const agent = String(task.to || task.agent_name || task.assigned_to || '').trim();
        return {
          agent,
          isLead: Boolean(
            agent &&
            typeof page.isWorkspaceEntryAgent === 'function' &&
            page.isWorkspaceEntryAgent(agent)
          ),
          title: String(task.description || task.name || task.title || '').trim(),
          taskId: String(task.id || '')
        };
      });
  }

  // The visible controls of a top mount, in document order.
  hqMountControls(el) {
    if (!el || typeof el.querySelectorAll !== 'function') return [];
    return Array.from(el.querySelectorAll('button, a[href]')).filter(
      control =>
        !control.hidden &&
        !control.disabled &&
        String(control.textContent || '').trim() &&
        !(typeof control.closest === 'function' && control.closest('[hidden]'))
    );
  }

  // What a mount says, without its buttons' words.
  hqMountText(node, controls) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1 || node.hidden || controls.includes(node)) return '';
    const tag = String(node.tagName || '').toLowerCase();
    if (tag === 'style' || tag === 'script' || tag === 'dialog') return '';
    return Array.from(node.childNodes || [])
      .map(child => this.hqMountText(child, controls))
      .join(' ');
  }

  hqMountSignals() {
    if (typeof document === 'undefined' || typeof document.getElementById !== 'function') return [];
    return HQ_SETUP_MOUNTS.map(source => {
      const el = document.getElementById(source.id);
      if (!el || el.hidden) return null;
      const controls = this.hqMountControls(el);
      return {
        key: source.key,
        category: source.category || 'Setup',
        sentence: this.hqMountText(el, controls),
        actions: controls.map((control, index) => ({
          label: String(control.textContent || '')
            .replace(/\s+/g, ' ')
            .trim(),
          kind: 'mount',
          key: source.key,
          index
        }))
      };
    }).filter(Boolean);
  }

  hqGitHubSignal() {
    if (typeof window === 'undefined' || !window.GitHubProposalsPanel) return null;
    const mount =
      typeof document !== 'undefined' && typeof document.getElementById === 'function'
        ? document.getElementById('githubProposalsMount')
        : null;
    if (!mount || mount.hidden || typeof mount.querySelectorAll !== 'function') {
      return { installed: true, count: 0 };
    }
    const pending = Array.from(mount.querySelectorAll('.ghp-proposal')).filter(
      card => !(card.classList && card.classList.contains('ghp-applied'))
    );
    return { installed: true, count: pending.length };
  }

  // Repaints the parts of the HQ header and Needs you that other modules change
  // (setup mounts, the goal, follow-ups, portability) without a full render,
  // so nothing else on the page moves. Focus stays on the same action.
  paintHQLive() {
    if (!this.active || !['details', 'map'].includes(this.viewMode) || !this.isPersonalHQ()) return;
    const root = this.container;
    if (!root || typeof root.querySelector !== 'function') return;
    this.hqOffice?.paint();
    const strip = root.querySelector('[data-hq-review-strip]');
    if (strip && strip.innerHTML !== this.hqReviewStrip()) {
      this.rememberHQFocus();
      strip.innerHTML = this.hqReviewStrip();
      this.restoreHQFocus();
    }
    const flow = root.querySelector('[data-cmd-flow-node="needs-you"]');
    if (flow && this.hqReview) {
      const node = this.hqFlowModel([]).needs.find(item => item.key === 'needs-you');
      const fresh = document.createElement('template');
      fresh.innerHTML = this.flowNodeHTML(node);
      const button = fresh.content.querySelector('button');
      flow.innerHTML = button.innerHTML;
      flow.className = button.className;
      flow.setAttribute('aria-label', node.accessibleName);
    }
    const needsPanel = root.querySelector('[data-cmd-hq-needs]');
    if (needsPanel) {
      needsPanel.hidden = Boolean(
        this.firstVisit?.view().layout.hideEmptyNeeds &&
        !this.hqNeedsYou().total &&
        !this.hqReview?.partial
      );
      const html = this.hqNeedsYouInnerHTML();
      if (needsPanel.innerHTML !== html) {
        this.rememberHQFocus();
        needsPanel.innerHTML = html;
        this.restoreHQFocus();
      }
    }
    const tiles = root.querySelector('.ws-hq-tiles');
    if (tiles && typeof tiles.querySelectorAll === 'function') {
      const fresh = this.hqTilesValues();
      tiles.querySelectorAll('.ws-cmd-stat').forEach(tile => {
        const key = tile.getAttribute('data-cmd-hq-jump') || tile.getAttribute('data-cmd-section');
        if (!(key in fresh)) return;
        const value = tile.querySelector('.ws-v');
        if (value && value.textContent !== String(fresh[key].value)) {
          value.textContent = String(fresh[key].value);
        }
        tile.setAttribute('aria-label', fresh[key].aria);
      });
    }
    // A layout shift above the tip moves its part; follow it.
    this.hqTipLayer?.refresh();
    this.notifyHQGreeting();
  }

  hqTilesValues() {
    const needs = this.hqNeedsYouCount();
    const followUps = this.hqFollowUpsCount();
    const counts = this.currentTicketCounts();
    const open = TicketCounts.isKnown(counts) ? TicketCounts.openCount(counts) : null;
    return {
      'needs-you': { value: needs, aria: HQ_LABELS.needsYou + ': ' + needs },
      followups: {
        value: followUps === null ? '—' : followUps,
        aria: HQ_LABELS.followUps + (followUps === null ? '' : ': ' + followUps)
      },
      tickets: {
        value: open === null ? '—' : open,
        aria: HQ_LABELS.openTasks + (open === null ? '' : ': ' + open)
      }
    };
  }

  scheduleHQLivePaint() {
    if (this._hqLivePaintTimer) return;
    this._hqLivePaintTimer = setTimeout(() => {
      this._hqLivePaintTimer = null;
      this.paintHQLive();
    }, 60);
  }

  // Once per page: the events and mount changes that feed the header live.
  watchHQSources() {
    if (this._hqSourcesWatched || typeof document === 'undefined') return;
    if (typeof document.addEventListener !== 'function') return;
    this._hqSourcesWatched = true;
    const repaint = () => this.scheduleHQLivePaint();
    document.addEventListener('ori:followups-changed', () => this.settleFollowUpsVisibility());
    const refresh = () => {
      if (this.active) void this.hqReview?.refresh();
    };
    document.addEventListener('ori:followups-changed', refresh);
    if (typeof window !== 'undefined') {
      window.addEventListener?.('ori:tickets-changed', refresh);
      window.addEventListener?.('focus', refresh);
      const reports = () => this.hqOffice?.refresh();
      window.addEventListener?.('focus', () => {
        reports();
        if (this.active && this.isPersonalHQ()) void window.WorkspaceFollowUps?.refresh?.();
      });
      window.addEventListener?.('ori:folder-agent-changed', reports);
      window.addEventListener?.('ori:team-report-seen', reports);
    }
    [
      'personal-assistant:status',
      'ori:workspace-goal-state',
      'ori:followups-changed',
      'ori:workspace-continuity-changed',
      'ori:email-setup-connected'
    ].forEach(type => document.addEventListener(type, repaint));
    const mounts =
      typeof document.getElementById === 'function'
        ? document.getElementById('workspaceTopMounts')
        : null;
    if (mounts && typeof MutationObserver === 'function') {
      new MutationObserver(repaint).observe(mounts, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['hidden', 'disabled']
      });
    }
  }

  // The follow-ups panel reloaded in place (another surface made follow-ups):
  // whether its host shows it is decided again without moving the node, so
  // the first follow-ups appear at once and the last one gone hides it.
  settleFollowUpsVisibility() {
    const record = this.sharedSurfaceAnchors && this.sharedSurfaceAnchors.followups;
    const node = record && record.node;
    const host = node && node.parentNode;
    if (!host || typeof host.hasAttribute !== 'function') return;
    if (!host.hasAttribute('data-cmd-followups-host')) return;
    node.hidden = !(
      typeof node.querySelector === 'function' && node.querySelector('.workspace-followups')
    );
  }

  // GitHub proposals live in their own mount, hidden above the header on the
  // HQ; "Review" brings that live panel into the Overview until it is empty.
  renderHQGitHubHost() {
    return this.hqGitHubShown
      ? '<div class="ws-hq-panel-host ws-hq-github-host" data-cmd-hq-host="github"></div>'
      : '';
  }

  runHQAttentionAction(key, trigger) {
    const [lineKey, indexText = '0'] = String(key || '').split('#');
    const entry = (this._hqNeedsYouRows || []).find(item => item.key === lineKey);
    const action = entry && entry.actions[Number(indexText)];
    if (!action) return;
    const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
    switch (action.kind) {
      case 'ticket':
        this.runWorkAction('open', action.id, trigger);
        return;
      case 'tickets-waiting':
        this.setCommandViewMode('tickets', { focus: false });
        return;
      case 'mount': {
        const source = HQ_SETUP_MOUNTS.find(item => item.key === action.key);
        const el = source && document.getElementById(source.id);
        const control = this.hqMountControls(el)[action.index];
        if (control && typeof control.click === 'function') control.click();
        return;
      }
      case 'model':
        if (typeof window !== 'undefined' && window.location)
          window.location.assign(MODEL_SETTINGS_URL);
        return;
      case 'goal':
        if (mission && typeof mission.openGoalModal === 'function') mission.openGoalModal();
        return;
      case 'brief':
        this.openDailyBriefPanel(trigger);
        return;
      case 'github':
        this.hqGitHubShown = true;
        this.render();
        this.container?.querySelector?.('[data-cmd-hq-host="github"]')?.scrollIntoView?.({
          block: 'nearest'
        });
        return;
      default:
    }
  }

  setHQMoreViewsOpen(open, { focus = '' } = {}) {
    this.hqMoreViewsOpen = open;
    const root = this.container?.querySelector?.('[data-cmd-hq-more]');
    if (!root) return;
    const toggle = root.querySelector('[data-cmd-hq-more-toggle]');
    const menu = root.querySelector('[role="menu"]');
    if (toggle) toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (menu) menu.hidden = !open;
    if (focus === 'first') menu?.querySelector('[role="menuitem"]')?.focus?.();
    if (focus === 'toggle') toggle?.focus?.();
  }

  bindHQDetails() {
    this.watchHQSources();
    const root = this.container;
    if (!root || typeof root.querySelector !== 'function') return;
    const header = root.querySelector('.ws-hq-header');
    header?.addEventListener?.('click', event => {
      const goal = event.target.closest?.('[data-cmd-hq-goal-edit]');
      if (goal) {
        const mission = typeof window !== 'undefined' ? window.workspaceMission : null;
        if (mission && typeof mission.openGoalModal === 'function') mission.openGoalModal();
        return;
      }
      const toggle = event.target.closest?.('[data-cmd-hq-more-toggle]');
      if (toggle) {
        this.setHQMoreViewsOpen(!this.hqMoreViewsOpen, {
          focus: this.hqMoreViewsOpen ? '' : 'first'
        });
        return;
      }
      const jump = event.target.closest?.('[data-cmd-hq-jump]');
      if (jump) this.runHQJump(jump.getAttribute('data-cmd-hq-jump'), jump);
    });
    const more = root.querySelector('[data-cmd-hq-more]');
    more?.addEventListener?.('keydown', event => {
      const items = Array.from(more.querySelectorAll('[role="menuitem"]'));
      if (event.key === 'Escape' && this.hqMoreViewsOpen) {
        event.preventDefault();
        event.stopPropagation();
        this.setHQMoreViewsOpen(false, { focus: 'toggle' });
        return;
      }
      if (event.key === 'ArrowDown' && event.target.matches?.('[data-cmd-hq-more-toggle]')) {
        event.preventDefault();
        this.setHQMoreViewsOpen(true, { focus: 'first' });
        return;
      }
      const at = items.indexOf(event.target);
      if (at < 0) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        items[(at + step + items.length) % items.length].focus();
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        items[event.key === 'Home' ? 0 : items.length - 1].focus();
      } else if (event.key === 'Tab') {
        this.setHQMoreViewsOpen(false);
      }
    });
    more?.addEventListener?.('focusout', event => {
      if (this.hqMoreViewsOpen && event.relatedTarget && !more.contains(event.relatedTarget)) {
        this.setHQMoreViewsOpen(false);
      }
    });
    const rail = root.querySelector('.ws-hq-rail');
    rail?.addEventListener?.('click', event => {
      if (event.target.closest?.('[data-cmd-hq-rail-more]')) {
        this.hqRailMoreOpen = !this.hqRailMoreOpen;
        if (!this.hqRailMoreOpen && this._hqFoldedRailKeys?.has(this.activeRailSection)) {
          // Closing the parent folds its open child, without overwriting the
          // user's remembered section. A later explicit open reveals More.
          this.activeRailSection = '';
        }
        this.render();
        return;
      }
      const give = event.target.closest?.('[data-cmd-add-task]');
      if (give) {
        const page = this.page || {};
        if (typeof page.showAddTaskModalForAgent === 'function') {
          page.showAddTaskModalForAgent(give.getAttribute('data-cmd-add-task'));
        }
        return;
      }
      const link = event.target.closest?.('[data-cmd-hq-rail]');
      if (link) this.runHQRailAction(link.getAttribute('data-cmd-hq-rail'), link);
    });
    const main = root.querySelector('.ws-hq-main');
    main?.addEventListener?.('click', event => {
      const card = event.target.closest?.('[data-cmd-hq-card]');
      if (card) {
        this.runHQStationAction(card.getAttribute('data-cmd-hq-card'), card);
        return;
      }
      const needs = event.target.closest?.('[data-cmd-hq-needs-action]');
      if (needs) {
        this.runHQNeedsYouAction(needs.getAttribute('data-cmd-hq-needs-action'), needs);
        return;
      }
      if (event.target.closest?.('[data-cmd-hq-needs-all]')) {
        this.hqNeedsYouExpanded = true;
        this.render();
        this.container
          ?.querySelector?.('[data-cmd-hq-needs] [data-cmd-hq-needs-action]')
          ?.focus?.({ preventScroll: true });
      }
    });
    this.syncHQGitHubSurface();
  }

  // Where a header tile leads: the panel or rail row behind its number.
  runHQJump(key) {
    const selector =
      key === 'team'
        ? '.ws-hq-team'
        : key === 'followups'
          ? '[data-cmd-followups-host]'
          : '[data-cmd-hq-needs]';
    const target = this.container?.querySelector?.(selector);
    if (!target) return;
    // Stop below the fixed top bar, measured now: it is much taller on a
    // phone, where its navigation wraps (demo 4.9).
    const navbar = typeof document !== 'undefined' ? document.querySelector?.('nav.navbar') : null;
    const clear = Math.max(0, Number(navbar?.getBoundingClientRect?.().bottom) || 0) + 12;
    const top = target.getBoundingClientRect?.().top;
    if (
      typeof window !== 'undefined' &&
      typeof window.scrollTo === 'function' &&
      Number.isFinite(top)
    ) {
      window.scrollTo({ top: Math.max(0, (window.scrollY || 0) + top - clear) });
    } else {
      target.scrollIntoView?.({ block: 'start' });
    }
    const control = target.querySelector?.('button, a[href], [tabindex="0"]');
    control?.focus?.({ preventScroll: true });
  }

  syncHQGitHubSurface() {
    const host = this.container?.querySelector?.('[data-cmd-hq-host="github"]');
    if (!host) {
      this.restoreSharedSurface('hq-github');
      return;
    }
    const node = this.mountSharedSurface('hq-github', '#githubProposalsMount', host);
    // Nothing left to review: the host goes away on the next render.
    if (!node || !this.hqGitHubSignal()?.count) this.hqGitHubShown = false;
  }

  hqNotesHost() {
    return this.active && this.container && typeof this.container.querySelector === 'function'
      ? this.container.querySelector('[data-cmd-hq-host="notes"]')
      : null;
  }

  // Before a rebuild or a mode switch, remember the focused control and caret.
  parkHQPanels() {
    this.rememberHQFocus();
    this.restoreSharedSurface('hq-github');
    this.restoreSharedSurface('hq-needs-you');
    this.hqQuickCapture?.mount(null);
  }

  // The HQ's string-rendered controls (tiles, strip and Needs you actions,
  // station cards, More views) are rebuilt by every render: focus follows the
  // control to its replacement, found by the same attribute and value.
  rememberHQFocus() {
    this.hqControlFocus = null;
    const active = typeof document !== 'undefined' ? document.activeElement : null;
    if (!active || typeof active.getAttribute !== 'function') return;
    if (!this.container || typeof this.container.contains !== 'function') return;
    if (!this.container.contains(active)) return;
    const attr = HQ_FOCUS_ATTRS.find(name => active.hasAttribute?.(name));
    if (attr)
      this.hqControlFocus = {
        attr,
        value: active.getAttribute(attr) || '',
        start: active.selectionStart,
        end: active.selectionEnd
      };
  }

  restoreHQFocus() {
    const focus = this.hqControlFocus;
    this.hqControlFocus = null;
    if (!focus || !this.container || typeof this.container.querySelectorAll !== 'function') return;
    const target = Array.from(this.container.querySelectorAll('[' + focus.attr + ']')).find(
      el => (el.getAttribute(focus.attr) || '') === focus.value
    );
    if (target && typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
      if (focus.value === 'draft' && typeof focus.start === 'number') {
        target.setSelectionRange?.(focus.start, focus.end);
      }
    }
  }

  syncHQPanels() {
    this.syncHQNeedsYouSurface();
    const host = this.hqNotesHost();
    if (host) {
      host.classList?.add('ws-hq-capture');
      this.hqQuickCapture ||= new HQQuickCapture(
        () => this.notesChanged(),
        trigger => this.openNotesStation(trigger)
      );
      const state = this.notesState();
      if (state.status === 'idle') this.requestNotesData();
      this.hqQuickCapture.mount(host, state.status === 'error' ? null : state.secondBrain);
    }
    this.restoreHQFocus();
  }

  // Suggestions point at the quick capture, never create a second editor.
  focusHQNoteCapture(trigger) {
    if (this.hqOffice && !this.hqNotesHost()) {
      this.hqOffice.captureRequested = true;
      this.render();
    }
    if (!this.hqQuickCapture?.focus()) this.openNotesStation(trigger);
  }

  showConfigTab(tab) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (page && typeof page.setWorkspaceConfigExpanded === 'function') {
      page.setWorkspaceConfigExpanded(true);
    }
    if (!tab || !tab.tabId) return;
    const tabBtn = typeof document !== 'undefined' ? document.getElementById(tab.tabId) : null;
    if (!tabBtn) return;

    let usedBootstrap = false;
    if (
      typeof window !== 'undefined' &&
      window.bootstrap &&
      window.bootstrap.Tab &&
      typeof window.bootstrap.Tab.getOrCreateInstance === 'function'
    ) {
      window.bootstrap.Tab.getOrCreateInstance(tabBtn).show();
      usedBootstrap = true;
    } else if (page && typeof page.activateWorkspaceConfigTab === 'function') {
      page.activateWorkspaceConfigTab(tab.tabId);
      usedBootstrap = true;
    } else if (typeof tabBtn.click === 'function') {
      tabBtn.click();
    }

    if (
      !usedBootstrap &&
      typeof Event === 'function' &&
      typeof tabBtn.dispatchEvent === 'function'
    ) {
      tabBtn.dispatchEvent(new Event('shown.bs.tab', { bubbles: true }));
    }
  }

  expandMountedConfig(configNode) {
    if (!configNode || typeof configNode.querySelector !== 'function') return;
    configNode.classList?.remove('is-collapsed');
    const content = configNode.querySelector('#workspace-detail-config-content');
    if (content) {
      content.hidden = false;
      if (typeof content.removeAttribute === 'function') content.removeAttribute('hidden');
    }
    const toggle = configNode.querySelector('#workspace-detail-config-toggle');
    if (toggle && typeof toggle.setAttribute === 'function') {
      toggle.setAttribute('aria-expanded', 'true');
    }
    const label = configNode.querySelector('#workspace-detail-config-toggle-label');
    if (label) label.textContent = 'Hide Configuration';
  }

  refreshSystemTabData(tab) {
    if (!tab) return;
    this.refreshConfigData(tab.key);
  }

  // Re-run a config pane's data load. Shared by the Systems rail (Triggers) and by the
  // relocated surfaces that mount the same config node into a modal (mcp/skills stat
  // boxes, entry-agent settings, the Memory station), so there is one source of truth.
  refreshConfigData(key) {
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page) return;
    switch (String(key || '')) {
      case 'mcp':
        if (typeof page.renderWorkspaceMCPBindings === 'function')
          page.renderWorkspaceMCPBindings();
        if (page.nativeMCPManager && typeof page.nativeMCPManager.load === 'function') {
          page.nativeMCPManager.load();
        }
        break;
      case 'skills':
        if (typeof page.renderWorkspaceSkillBindings === 'function')
          page.renderWorkspaceSkillBindings();
        break;
      case 'plugins':
        if (typeof page.renderWorkspacePluginBindings === 'function')
          page.renderWorkspacePluginBindings();
        break;
      case 'memory':
        if (page.memoryManager && typeof page.memoryManager.load === 'function')
          page.memoryManager.load();
        break;
      case 'settings':
        if (typeof page.renderWorkspaceSettings === 'function')
          page.renderWorkspaceSettings({ preserveDraft: true });
        break;
      case 'intent':
        if (typeof page.renderWorkspaceIntent === 'function')
          page.renderWorkspaceIntent({ preserveDraft: true });
        break;
      default:
        break;
    }
  }

  syncSharedSurfaces() {
    this.syncFollowUpsSurface();
    this.syncHQPanels();
    this.syncSystemsSurface();
    this.syncDetachmentSurface();
  }

  syncSystemsSurface() {
    // The config/tools nodes may be on loan to an open stat modal (MCP/Skills/Manager
    // Settings or the Tools modal) — don't steal them back mid-view on a background
    // re-render (single-node arbitration, PRD FR6.26).
    const modalHoldsSurface =
      this.statModalHoldsSharedSurface() && this.statModalEl && !this.statModalEl.hidden;
    if (modalHoldsSurface) return;

    const host = this.container && this.container.querySelector('[data-cmd-system-host]');
    const railTab = this.systemsRailTab();
    if (!this.active || !railTab || !host) {
      this.restoreSharedSurface('config');
      this.restoreSharedSurface('tools');
      return;
    }

    const tab = this.systemTab(railTab);
    if (tab.host === 'capabilities') {
      this.restoreSharedSurface('config');
      this.restoreSharedSurface('tools');
      this.mountCapabilitiesSurface(host, 'ws-cmd-rail-empty');
      return;
    }
    if (tab.host === 'tools') {
      this.restoreSharedSurface('config');
      this.restoreSharedSurface('capabilities');
      const tools = this.mountSharedSurface('tools', '#workspace-detail-tools-card', host);
      if (!tools)
        host.innerHTML = '<div class="ws-cmd-rail-empty">Find Tools is unavailable.</div>';
      return;
    }

    this.restoreSharedSurface('tools');
    this.restoreSharedSurface('capabilities');
    const config = this.mountSharedSurface('config', '#workspace-detail-settings-panel', host);
    if (!config) {
      host.innerHTML =
        '<div class="ws-cmd-rail-empty">Workspace configuration is unavailable.</div>';
      return;
    }
    // Shed any modal-only chrome hiding if this node was last used inside a stat modal.
    if (config.classList) config.classList.remove('is-command-modal');
    this.showConfigTab(tab);
    this.refreshSystemTabData(tab);
    this.expandMountedConfig(config);
  }

  async syncDetachmentSurface() {
    const overview = this.viewMode === 'details' && this.isGroupWorkspace() && !this.isPersonalHQ();
    if (!this.active || (!overview && this.activeRailSection !== 'members')) {
      this.restoreSharedSurface('members');
      return;
    }
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    // The page owns Overview's canonical tree load. Painting must not fetch it
    // again (and must not trigger rollup reads just because the list is visible).
    if (
      !overview &&
      page &&
      page.membersPanel &&
      typeof page.membersPanel.syncWorkspace === 'function'
    ) {
      try {
        await page.membersPanel.syncWorkspace(page.workspace);
      } catch (err) {
        /* keep going */
      }
    }
    // Re-query after the await: a later render may have replaced the host.
    const host = this.container && this.container.querySelector('[data-cmd-members-host]');
    if (!host) return;
    const members = this.mountSharedSurface('members', '#workspace-detail-members-panel', host);
    if (!members) {
      host.innerHTML = '<div class="ws-cmd-rail-empty">Members are unavailable.</div>';
      return;
    }
    if (overview) {
      for (const attribute of ['role', 'tabindex', 'aria-haspopup', 'aria-expanded'])
        members.removeAttribute?.(attribute);
    }
    if (this.membersFocus && members.contains?.(this.membersFocus)) {
      this.membersFocus.focus?.({ preventScroll: true });
      this.membersFocus = null;
    }
    // Legacy rail expansion requests rollups explicitly. The Overview's compact
    // list reuses the page's already loaded members without starting new reads.
    if (
      !overview &&
      page &&
      page.membersPanel &&
      typeof page.membersPanel.loadRollups === 'function'
    ) {
      try {
        page.membersPanel.rollupsLoaded = true;
        void page.membersPanel.loadRollups();
      } catch (err) {
        /* keep going */
      }
    }
  }

  setFileDropActive(dropZone, isActive) {
    if (!dropZone || !dropZone.classList) return;
    dropZone.classList.toggle('is-active', Boolean(isActive));
  }

  async uploadDroppedFiles(event) {
    if (!event || !event.dataTransfer || !event.dataTransfer.files) return;
    const files = event.dataTransfer.files;
    if (!files.length) return;
    const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
    if (!page || typeof page.uploadFiles !== 'function') return;
    await page.uploadFiles(files);
  }

  bindRail() {
    const root = this.container && this.container.querySelector('.ws-cmd-rail');
    if (!root) return;
    root.addEventListener('pointerdown', () => this.setRailPointerFocus(true));
    root.addEventListener('click', event => {
      // Count shortcuts into the canonical Tickets destination, filtered to
      // one state (FR-65, FR-80, FR-81). Checked before the Backlog handlers
      // below so a shortcut inside the Backlog panel is not swallowed by them.
      const openTickets = event.target.closest('[data-cmd-open-tickets]');
      if (openTickets) {
        this.openTicketsFiltered(openTickets.getAttribute('data-cmd-open-tickets'));
        return;
      }
      const backlogAdd = event.target.closest('[data-cmd-backlog-add]');
      if (backlogAdd) {
        this.openBacklogDrawer(backlogAdd, { openCapture: true });
        return;
      }
      const openBacklogDrawer = event.target.closest('[data-cmd-open-backlog-drawer]');
      if (openBacklogDrawer) {
        const selectId = openBacklogDrawer.getAttribute('data-cmd-backlog-select') || '';
        this.openBacklogDrawer(openBacklogDrawer, selectId ? { selectId } : {});
        return;
      }
      // HQ station rows + the panel's primary action dispatch through the same
      // registry action as the map structures (FR14). Checked before the
      // generic section buttons since these carry no data-cmd-*-section attr.
      const hqStation = event.target.closest('[data-cmd-hq-station]');
      if (hqStation) {
        this.runHQStationAction(hqStation.getAttribute('data-cmd-hq-station'), hqStation);
        return;
      }
      const projectAction = event.target.closest('[data-cmd-project-action]');
      if (projectAction) {
        this.runProjectEntryAction(
          'run',
          projectAction.getAttribute('data-cmd-project-action'),
          projectAction
        );
        return;
      }
      const projectSurface = event.target.closest('[data-cmd-project-surface]');
      if (projectSurface) {
        this.runProjectEntryAction(
          'open',
          projectSurface.getAttribute('data-cmd-project-surface'),
          projectSurface
        );
        return;
      }
      const projectSetup = event.target.closest('[data-cmd-project-setup]');
      if (projectSetup) {
        this.runProjectEntryAction(
          'setup',
          projectSetup.getAttribute('data-cmd-project-setup'),
          projectSetup
        );
        return;
      }
      const systemTab = event.target.closest('[data-cmd-system-tab]');
      if (systemTab) {
        this.openSystemTab(systemTab.getAttribute('data-cmd-system-tab'));
        return;
      }
      const fileDrop = event.target.closest('[data-cmd-file-drop]');
      if (fileDrop) {
        this.runRailPrimaryAction('files', fileDrop);
        return;
      }
      // The open body's full-verb action: same action as the row "+", under
      // its own attribute so the row's button stays the only match for its.
      const sectionVerb = event.target.closest('[data-cmd-section-verb]');
      if (sectionVerb) {
        this.runRailPrimaryAction(sectionVerb.getAttribute('data-cmd-section-verb'), sectionVerb);
        return;
      }
      const primaryBtn = event.target.closest('[data-cmd-primary-section]');
      if (primaryBtn) {
        this.runRailRowAction(primaryBtn.getAttribute('data-cmd-primary-section'), primaryBtn);
        return;
      }
      const manageBtn = event.target.closest('[data-cmd-manage-section]');
      if (manageBtn) {
        const section = manageBtn.getAttribute('data-cmd-manage-section');
        this.toggleRailManager(section, { remember: true });
        this.focusRailControl('data-cmd-manage-section', section);
        return;
      }
      const noteAction = event.target.closest('[data-cmd-note-action]');
      if (noteAction) {
        this.handleNoteAction(noteAction.getAttribute('data-cmd-note-action'));
        return;
      }
      const itemBtn = event.target.closest('[data-cmd-open-section][data-cmd-item-id]');
      if (itemBtn) {
        this.openRailItem(
          itemBtn.getAttribute('data-cmd-open-section'),
          itemBtn.getAttribute('data-cmd-item-id'),
          itemBtn.getAttribute('data-cmd-item-source')
        );
      }
    });
    root.addEventListener('change', event => {
      const cb = event.target.closest('[data-cmd-note-select]');
      if (!cb) return;
      const page = this.page || (typeof window !== 'undefined' ? window.workspaceDetail : null);
      if (page && typeof page.toggleNoteSelection === 'function') {
        page.toggleNoteSelection(cb.getAttribute('data-cmd-note-select'), cb.checked);
      }
    });
    root.addEventListener('dragover', event => {
      const dropZone = event.target.closest('[data-cmd-file-drop]');
      if (!dropZone) return;
      event.preventDefault();
      this.setFileDropActive(dropZone, true);
    });
    root.addEventListener('dragleave', event => {
      const dropZone = event.target.closest('[data-cmd-file-drop]');
      if (!dropZone) return;
      this.setFileDropActive(dropZone, false);
    });
    root.addEventListener('drop', event => {
      const dropZone = event.target.closest('[data-cmd-file-drop]');
      if (!dropZone) return;
      event.preventDefault();
      event.stopPropagation();
      this.setFileDropActive(dropZone, false);
      this.uploadDroppedFiles(event);
    });
  }
}
