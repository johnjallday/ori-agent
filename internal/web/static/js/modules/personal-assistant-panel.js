import {
  collectCurrentWorkspaceContext,
  workspaceContextLabel
} from './personal-assistant-workspace-context.js';
import {
  RECIPIENT_PERSONAL,
  RECIPIENT_WORKSPACE_ENTRY,
  NEW_CONVERSATION_MARK,
  readEntrySession,
  createRecipientMenu,
  entryAgentPlaceholder,
  entrySessionRows,
  menuKeyIntent,
  nextMenuIndex,
  recipientButtonLabel,
  recipientMenuRows,
  switchLockMessage,
  composerLabel
} from './personal-assistant-recipient.js';
import {
  BANNER_MODEL_DOWN_TEXT,
  BANNER_TEXT,
  openChooseModelDialog
} from './choose-model-dialog.js';
import { fileQuestion } from './file-filters.js';
import { recordScope, routeDesignTurn, routeRecordTurn } from './workspace-app-conversation.js';
import { reviewFileQuestion } from './file-agent-search.js';
import { firstQuestionPresentation } from './commander-question-memory.js';
import {
  FACE_AWAKE,
  currentFace,
  dropHop,
  holdFace,
  hopWaiting,
  modelFace,
  setFace
} from './assistant-face.js';
import { createLeadWelcome } from './personal-assistant-lead-welcome.js';
import { workspaceUpdates, exposedWelcomeMessages } from './workspace-updates.js';
import {
  matchesWorkspaceUpdateIntent,
  parseWorkspaceUpdateIntent
} from './workspace-update-signals.js';

import {
  createCreationStatusSurface,
  createCreationTransition
} from './workspace-creation-transition.js';
import { mountFirstLookReports } from './first-look-report.js';
import {
  attachFolderAgentChatCard,
  chatRefOf,
  folderAgentChat,
  folderAgentChatUnread,
  FOLDER_AGENT_CHAT_EVENT,
  markFolderAgentChatSeen,
  postFolderAgentChatSeen,
  syncFolderReport
} from './folder-agent-chat.js';
import { attachFolderProposalCards } from './folder-proposal-chat.js';
import {
  FOLDER_PROPOSAL_EVENT,
  getProposal,
  loadSessionProposals,
  publishProposal
} from './folder-proposal-store.js';
import { briefModeView, briefSend } from './personal-assistant-brief-mode.js';
import { decorateEntryReplies } from './personal-assistant-entry-replies.js';
import { organizationDirections } from './organization-directions.js';

// Capture before Command consumes its one-shot update intent. Drawer restoration
// must not race that consumption and open chat on a Review-only arrival.
const panelArrivalSearch = typeof window !== 'undefined' ? window.location?.search || '' : '';

const PANEL_DRAFT_KEY = 'ori.personalAssistant.panelDraft';
import { chooserOwnsArrival } from './hq-guided-entry.js';
import { exposeTeamReport, placeTeamReport, teamReport } from './team-report.js';

const PANEL_OPEN_KEY = 'ori.personalAssistant.panelOpen';
const HQ_PLAN_SEEN_KEY = 'ori.personalAssistant.hqPlanSeen';
export const LEGACY_ASSISTANT_HANDOFF_KEY = 'ori-guide-handoff';

function tabValue(key) {
  try {
    return window.sessionStorage.getItem(key) || '';
  } catch (_) {
    return '';
  }
}
function saveTabValue(key, value) {
  try {
    // A private question can start with any prefix. Don't persist even
    // partial workspace turns on input, drawer close, suspension or unload.
    if (
      key === PANEL_DRAFT_KEY &&
      (WORKSPACE_PAGE_PATH.test(window.location.pathname) || fileQuestion(value))
    ) {
      window.sessionStorage.removeItem(key);
      return;
    }
    window.sessionStorage.setItem(key, String(value || ''));
  } catch (_) {
    /* Storage may be disabled. */
  }
}

const STATUS_ENDPOINT = '/api/personal-assistant';
const TODAY_ENDPOINT = '/api/personal-assistant/today';
const HANDOFF_LIMIT = 400;

export function personalAssistantPanelView(personalAssistant) {
  const state =
    typeof personalAssistant?.state === 'string' ? personalAssistant.state : 'unavailable';
  const known = [
    'needs_hire',
    'hiring',
    'needs_hq',
    'provisioning_hq',
    'active',
    'paused',
    'repair_needed'
  ].includes(state);
  const available = state === 'active' || state === 'paused';
  const named = known && !['needs_hire', 'hiring'].includes(state);
  const name =
    (named && typeof personalAssistant?.display_name === 'string'
      ? personalAssistant.display_name.trim()
      : '') || 'Personal assistant';
  return {
    state,
    known,
    available,
    helpOnly: known,
    name,
    role: 'Personal Assistant',
    paused: state === 'paused',
    repair: state === 'repair_needed',
    needsHire: state === 'needs_hire' || state === 'hiring',
    // A real hire with no home base yet. The launcher may show this identity —
    // unlike needsHire, where no name is trustworthy yet — but normal
    // submission stays closed until HQ exists.
    needsHQ: state === 'needs_hq' || state === 'provisioning_hq',
    // Launcher visibility: shown once there is a real identity to show, even
    // before HQ exists or while its durable records need repair; submission
    // itself is gated by `available` alone.
    visible:
      available || state === 'needs_hq' || state === 'provisioning_hq' || state === 'repair_needed',
    placeholder: available
      ? 'Ask or describe what you want help with'
      : state === 'needs_hq' || state === 'provisioning_hq'
        ? `Build ${name}’s Personal HQ before sending work`
        : 'Finish personal assistant setup before sending work'
  };
}

/**
 * What the launcher, header and composer say for the drawer's current
 * recipient. `view` is the hired assistant's (personalAssistantPanelView);
 * `resolution` is the recipient resolver's answer for this page. The launcher
 * stays visible while the workspace's entry agent can be addressed, even when
 * the hired assistant is not set up.
 */
export function recipientIdentityView(view, resolution) {
  const recipient = resolution?.current;
  const entryOption = (resolution?.options || []).find(
    option => option.kind === RECIPIENT_WORKSPACE_ENTRY
  );
  const entryReachable = Boolean(entryOption && !entryOption.disabled && !entryOption.pending);
  // The hired assistant's status has not answered yet, so this page may be its
  // Personal HQ: nobody is named or offered, as before the status was known.
  if (recipient?.kind === RECIPIENT_WORKSPACE_ENTRY && recipient.pending) {
    return {
      personal: true,
      kind: 'personal',
      name: view.name,
      role: 'Personal Assistant',
      subline: '',
      placeholder: view.placeholder,
      available: false,
      launcherVisible: false,
      openable: false,
      appearance: null
    };
  }
  if (recipient?.kind === RECIPIENT_WORKSPACE_ENTRY) {
    return {
      personal: false,
      kind: RECIPIENT_WORKSPACE_ENTRY,
      name: recipient.name || 'Commander',
      role: recipient.subline,
      subline: recipient.subline,
      placeholder: entryAgentPlaceholder(recipient),
      available: recipient.available === true,
      // The launcher appears once it can name the agent; the drawer itself may
      // already open (a reload of an open drawer) and says it is still looking.
      launcherVisible: recipient.loading !== true,
      openable: true,
      appearance: recipient.appearance || null
    };
  }
  return {
    personal: true,
    kind: 'personal',
    name: view.name,
    role: 'Personal Assistant',
    subline: '',
    placeholder: view.placeholder,
    available: view.available,
    launcherVisible: view.visible || entryReachable,
    openable: view.visible || entryReachable,
    appearance: null
  };
}

/** The strip above the entry agent's conversation: its session, and New. */
export function entrySessionStripView({ recipient, session, hasMessages } = {}) {
  const id = String(session?.id || '');
  return {
    visible: recipient?.kind === RECIPIENT_WORKSPACE_ENTRY && recipient.pending !== true,
    title: id ? String(session?.title || '').trim() || 'Conversation' : 'New conversation',
    // A new conversation that has nothing in it yet has nothing to leave.
    newDisabled: !id && hasMessages !== true
  };
}

export const ENTRY_HYDRATION_FAILED =
  'Could not load this conversation. Your next message starts where the server left off.';

// What /clear says after leaving the hired assistant's conversation. Opening a
// conversation again retires it.
const CLEARED_STATUS = 'Cleared. Continue… reopens the earlier conversation.';

export function clearedConversationStatus(folder) {
  const blocker = folder?.preview && !folder.authority ? folder.blocker : null;
  if (
    !blocker?.blocks ||
    !blocker.subject ||
    !['pending', 'awaiting_outcome'].includes(blocker.status)
  )
    return CLEARED_STATUS;
  let where = '';
  if (
    ['conversation', 'arranged'].includes(blocker.kind) &&
    blocker.conversation_id &&
    blocker.offer_id
  )
    where = 'in its own conversation';
  else if (blocker.kind === 'home' && blocker.offer_id) where = 'in Home’s Needs you';
  else if (blocker.kind === 'build') where = 'in Create Workspace';
  return where ? `${CLEARED_STATUS} ${blocker.subject} is still waiting ${where}.` : CLEARED_STATUS;
}

export function boundedAssistantHandoff(value) {
  return Array.from(String(value || '').trim())
    .slice(0, HANDOFF_LIMIT)
    .join('');
}

export function readLegacyAssistantHandoff(storage) {
  try {
    const original = storage.getItem(LEGACY_ASSISTANT_HANDOFF_KEY);
    const text = boundedAssistantHandoff(original);
    return text ? { original, text } : null;
  } catch (_) {
    return null;
  }
}

export function clearLegacyAssistantHandoff(storage, original) {
  try {
    // Do not delete a different request another consumer published meanwhile.
    const current = storage.getItem(LEGACY_ASSISTANT_HANDOFF_KEY);
    if (current !== null && current !== original) return false;
    storage.removeItem(LEGACY_ASSISTANT_HANDOFF_KEY);
    return true;
  } catch (_) {
    return false;
  }
}

export function canSubmitAssistantWork({ available, pending, busy, text }) {
  return (
    available === true && pending !== true && busy !== true && String(text || '').trim().length > 0
  );
}

/**
 * The composer command a typed message is, or ''. A command runs in the drawer
 * and is never sent to a model; any other text, "/clear this" included, is an
 * ordinary message.
 */
export function composerCommand(text) {
  return /^\/clear$/i.test(String(text || '').trim()) ? 'clear' : '';
}

/**
 * The composer's placeholder. With a folder attached it says what an empty Send
 * asks for; an assistant that cannot take work says why instead.
 */
export function composerPlaceholder(view, folderPlaceholder = '') {
  return (view?.available && String(folderPlaceholder || '')) || view?.placeholder || '';
}

// An explicit empty folder default retires attachment-only Send after verified
// completion. Missing defaults retain legacy exploration; non-personal turns
// never inherit personal folder/link attachments.
export function assistantSendText({ draft, personal, hasFolder, folderDefault, linkDefault }) {
  const typed = String(draft || '').trim();
  if (typed) return typed;
  if (!personal) return '';
  if (hasFolder) return folderDefault ?? 'Explore this folder';
  return linkDefault || '';
}

/**
 * The composer text after an unsent message comes back. Text typed since the
 * failed send is never overwritten.
 */
export function restoredDraft(current, unsent) {
  const typed = String(current || '');
  return typed.trim() ? typed : String(unsent || '');
}

/**
 * Where keyboard focus goes when the drawer opens. The composer is the point of
 * the drawer, so it gets focus whenever the assistant can accept work. When it
 * cannot (not hired, HQ not built, repair needed) the composer is disabled, and
 * focus goes to the first control in the drawer instead.
 */
export function assistantOpenFocusTarget(view) {
  return view?.available === true ? 'composer' : 'first-control';
}

export function assistantPanelShouldCloseOnKey(key, open, topmostOverlayOpen = false) {
  return key === 'Escape' && open === true && topmostOverlayOpen !== true;
}

export function restoreAssistantPanelFocus(trigger, ownerDocument) {
  if (!trigger || !ownerDocument?.contains?.(trigger) || typeof trigger.focus !== 'function') {
    return false;
  }
  trigger.focus();
  return true;
}

/** A link the drawer may render: a same-origin path with no tricks in it. */
export function safeTodayRoute(value) {
  const route = String(value || '');
  if (!route.startsWith('/') || route.startsWith('//') || route.includes('://')) return false;
  try {
    const rawPath = route.split(/[?#]/, 1)[0];
    const decodedPath = decodeURIComponent(rawPath);
    if (
      decodedPath.includes('\\') ||
      [...decodedPath].some(character => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      }) ||
      decodedPath.split('/').some(segment => segment === '.' || segment === '..')
    ) {
      return false;
    }
    const parsed = new URL(route, 'http://ori.local');
    return parsed.origin === 'http://ori.local';
  } catch (_) {
    return false;
  }
}

/**
 * The line under the assistant's name: when the next check-in is. `time` is an
 * ISO instant to render after `text`. Until Today is known, or when it cannot
 * say (not hired, no HQ, repair, unavailable), the line is the plain role.
 */
export function assistantCheckInLine(today) {
  const state = String(today?.state || '');
  if (!['active', 'paused', 'partial', 'model_unavailable', 'healthy_empty'].includes(state)) {
    return { text: 'Personal Assistant', time: '' };
  }
  if (state === 'paused') return { text: 'Check-ins paused', time: '' };
  if (!today.next_check_in) return { text: 'No check-in scheduled', time: '' };
  if (Number.isNaN(new Date(today.next_check_in).getTime())) {
    return { text: 'Next check-in unavailable', time: '' };
  }
  return { text: 'Next check-in · ', time: String(today.next_check_in) };
}

/** Which of the More menu's links to show, from Today's validated routes. */
export function assistantMoreLinks(today) {
  const links = today?.links || {};
  const route = key => (safeTodayRoute(links[key]) ? String(links[key]) : '');
  return {
    personal_hq: route('personal_hq'),
    working_agreement: route('working_agreement'),
    memory: route('memory'),
    advanced: route('advanced'),
    interview: ['available', 'offered', 'deferred'].includes(today?.interview_status)
  };
}

/** Where what needs the user is listed: Home, with the drawer open. */
export const NEEDS_YOU_URL = '/?panel=today';

// A workspace's own page, where the drawer talks to the workspace's entry agent.
const WORKSPACE_PAGE_PATH = /^\/workspaces\/[^/?#]+(?:\/|$)/;

// A console deep link owns its panel/focus. Restoring this drawer must neither
// consume the other owner's query nor hide the requested backup console.
// `consumes` is the `panel` value this drawer takes from the URL once it opens,
// so Back and refresh do not ask again.
export function assistantPanelOpenIntent(search, hasToday, pathname = '') {
  const params = new URLSearchParams(search);
  const panel = params.get('panel');
  const today = Boolean(hasToday) && panel === 'today';
  // `?panel=assistant` on a workspace page opens the drawer on its entry agent
  // (a song's hand-off lands on its Home this way).
  const assistant = panel === 'assistant' && WORKSPACE_PAGE_PATH.test(String(pathname || ''));
  // `/?panel=team-report` is My HQ's Read new message: what the team found.
  const team = Boolean(hasToday) && panel === 'team-report';
  const updateArrival = parseWorkspaceUpdateIntent(search) !== null;
  return {
    requestedOpen: !updateArrival && (today || assistant || team),
    restoreAllowed:
      !updateArrival &&
      panel !== 'backup-recovery' &&
      panel !== 'project-review' &&
      pathname !== '/my-notes',
    // `/?panel=today` is the way to what needs the user (the "N need you"
    // line, the HQ card, a locked mission), so it opens Today's strip too.
    // `&folder=show` is the way to the folder flow in the conversation.
    revealToday: !updateArrival && today && !params.has('folder'),
    consumes: !updateArrival && (today || assistant || team) ? panel : ''
  };
}

/**
 * The one line a page other than Home shows for what needs the user: how many
 * things, linking to Home, where they are listed. Nothing is shown when nothing
 * needs them. When the number cannot be read the line still points at Home,
 * because a missing line would read as "nothing needs you".
 */
export function assistantNeedsLine(today, { failed = false } = {}) {
  const unknown = { visible: true, text: 'Open Home to see what needs you' };
  if (failed || !today || String(today.state || '') === 'unavailable') return unknown;
  const needs = today.needs_you;
  if (String(needs?.health?.status || '') === 'unavailable') return unknown;
  const count = Array.isArray(needs?.items) ? needs.items.length : 0;
  if (!count && needs?.health?.status === 'partial') return unknown;
  if (!count) return { visible: false, text: '' };
  return { visible: true, text: count === 1 ? '1 needs you' : `${count} need you` };
}

/** Where "Explore a folder" goes from a page that is not Home. */
export const EXPLORE_FOLDER_URL = '/?panel=today&folder=explore';
// An explicit shortcut to the existing Documents pre-hire card, never Start.
export const DOCUMENTS_FOLDER_URL = '/?panel=today&folder=show&suggest=documents';

/**
 * The one suggestion above the composer, "Explore a folder". It is offered when
 * the assistant can accept work, which already means a Personal HQ exists, and
 * is disabled while a folder is being chosen or explored.
 */
export function assistantChipView({ available, folderBusy } = {}) {
  return { visible: available === true, disabled: folderBusy === true };
}

// The desktop sheet's width belongs to the user (FR2–FR5). It is kept in this
// browser, not on the server, and every number here is in CSS pixels of the
// zoom-corrected viewport that syncPanelViewport measures.
export const DRAWER_WIDTH_KEY = 'ori.assistant.drawer.width';
export const DRAWER_EXPANDED_KEY = 'ori.assistant.drawer.expanded';
export const DRAWER_DEFAULT_WIDTH = 640;
const DRAWER_MIN_WIDTH = 560;
const DRAWER_MAX_WIDTH = 960;
const DRAWER_EXPANDED_MAX_WIDTH = 1180;
// At or below this viewport width the drawer is the phone bottom sheet.
export const DRAWER_SHEET_BREAKPOINT = 760;

/** How far right of the page edge the sheet may reach: the page keeps this. */
function drawerRoom(viewportWidth) {
  const width = Number(viewportWidth) || 0;
  return Math.floor(width - Math.min(180, 0.2 * width) - 20);
}

/**
 * The widths the handle can reach on this viewport. The page keeps at least
 * min(180px, 20% of the viewport) on the left, so on a narrow desktop the top
 * of the range can fall below 560; the bottom then follows it down.
 */
export function drawerWidthBounds(viewportWidth) {
  const max = Math.max(0, Math.min(DRAWER_MAX_WIDTH, drawerRoom(viewportWidth)));
  return { min: Math.min(DRAWER_MIN_WIDTH, max), max };
}

/** A remembered width fitted to this viewport. It is clamped, never dropped. */
export function clampDrawerWidth(width, viewportWidth) {
  const { min, max } = drawerWidthBounds(viewportWidth);
  const value = Number.isFinite(width) ? Math.round(width) : DRAWER_DEFAULT_WIDTH;
  return Math.min(max, Math.max(min, value));
}

/** Expand, and Tree + Chat: the widest sheet the page allows. */
export function expandedDrawerWidth(viewportWidth) {
  return Math.max(0, Math.min(DRAWER_EXPANDED_MAX_WIDTH, drawerRoom(viewportWidth)));
}

/**
 * The saved width and Expand choice. Storage may be missing, may throw, or may
 * hold something else under the key; each of those reads as the default.
 */
export function readDrawerPrefs(storage) {
  const prefs = { width: DRAWER_DEFAULT_WIDTH, expanded: false };
  try {
    const width = String(storage?.getItem?.(DRAWER_WIDTH_KEY) ?? '').trim();
    if (/^\d{1,5}$/.test(width) && Number(width) > 0) prefs.width = Number(width);
    prefs.expanded = storage?.getItem?.(DRAWER_EXPANDED_KEY) === '1';
  } catch (_) {
    /* Storage may be disabled. */
  }
  return prefs;
}

/** Saves the width as a whole number and Expand as "1" or "0". */
export function writeDrawerPrefs(storage, prefs = {}) {
  try {
    if (Number.isFinite(prefs.width) && prefs.width > 0)
      storage.setItem(DRAWER_WIDTH_KEY, String(Math.round(prefs.width)));
    if (typeof prefs.expanded === 'boolean')
      storage.setItem(DRAWER_EXPANDED_KEY, prefs.expanded ? '1' : '0');
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * The handle's next width for a key, or null when the key is not one it uses.
 * The handle sits on the sheet's left edge, so Left moves it outwards and
 * widens the sheet.
 */
export function drawerWidthForKey(key, { width, min, max, shift = false }) {
  const step = shift ? 64 : 16;
  const next = {
    ArrowLeft: width + step,
    ArrowRight: width - step,
    Home: min,
    End: max
  }[key];
  return next === undefined ? null : Math.min(max, Math.max(min, next));
}

/**
 * The "narrow for this hire" state (visual-hire FR15, FR22, FR23). After Hire &
 * start on Home the chat box is narrowed so the map and the new tile show, then
 * brought back once when the agent's look ends, unless the person has changed
 * the width since. The state is `null` or `{ workspaceID, touched }`, held in
 * memory only: it is never written to storage and a reload forgets it.
 *
 * This is the whole rulebook, as a pure function. The event is one of:
 *   request{workspaceID, applicable, moves}  a hire was started: applicable is
 *       "the desktop sheet is open", moves is "narrowing would change the width"
 *   touch   the person dragged or keyed the handle
 *   expand  the person pressed Expand while narrowed
 *   closed  the box was closed
 *   restore{workspaceID}  that hire's look ended
 * It answers the next state and a result: request is 'narrowed', 'already' or
 * 'skipped'; restore is 'restored', 'kept' (the person's width stays) or 'none'.
 */
export function hireNarrowNext(current, event = {}) {
  switch (event.type) {
    case 'request':
      if (!event.applicable) return { next: current, result: 'skipped' };
      // A second hire retargets the one already narrowed and keeps the person's say.
      if (current)
        return {
          next: { workspaceID: event.workspaceID, touched: current.touched },
          result: 'already'
        };
      if (!event.moves) return { next: null, result: 'already' };
      return { next: { workspaceID: event.workspaceID, touched: false }, result: 'narrowed' };
    case 'touch':
      return { next: current ? { ...current, touched: true } : current, result: '' };
    case 'expand':
    case 'closed':
      return { next: null, result: '' };
    case 'restore':
      if (!current || !event.workspaceID || current.workspaceID !== event.workspaceID)
        return { next: current, result: 'none' };
      // The person's width wins; the restore is spent either way (once per hire).
      if (current.touched) return { next: { ...current, workspaceID: '' }, result: 'kept' };
      return { next: null, result: 'restored' };
    default:
      return { next: current, result: '' };
  }
}

/**
 * What the sheet looks like now. `exploring` is Tree + Chat, which takes the
 * expanded width while it is open without changing the saved choice (FR6);
 * Expand steps aside meanwhile, since there is nothing for it to change.
 * `hireNarrow` is the transient narrow width after a hire (see hireNarrowNext):
 * on the desktop sheet it outranks both Expand and Tree + Chat, shows the
 * person's own handle width, and reads "Expand" so pressing it asks for the wide
 * box. Off the desktop sheet there is no handle and no Expand (FR9), and
 * `hireNarrow` changes nothing.
 */
export function drawerLayoutView({ viewportWidth, prefs, exploring = false, hireNarrow = false }) {
  const sheet = Number(viewportWidth) > DRAWER_SHEET_BREAKPOINT;
  const narrowed = sheet && hireNarrow === true;
  const expanded = prefs?.expanded === true;
  const wide = !narrowed && (expanded || exploring === true);
  const handleWidth = clampDrawerWidth(prefs?.width, viewportWidth);
  return {
    sheet,
    narrowed,
    bounds: drawerWidthBounds(viewportWidth),
    width: wide ? expandedDrawerWidth(viewportWidth) : handleWidth,
    // The handle's own value: the remembered width, fitted to this viewport.
    handleWidth,
    handleVisible: sheet,
    handleInert: wide,
    expandVisible: sheet && exploring !== true,
    expanded: expanded && !narrowed,
    expandLabel: expanded && !narrowed ? 'Shrink' : 'Expand'
  };
}

/**
 * The header's conversation menu (FR21). The hired assistant's has New,
 * Continue… and the check-in row; the entry agent's has New only, for its
 * workspace session. The button shows while there is a conversation to name.
 */
export function conversationMenuView({ personal = true, available = false, entry = null } = {}) {
  if (personal !== false) {
    const shown = available === true;
    return {
      visible: shown,
      personalTitle: shown,
      personalItems: shown,
      entryTitle: false,
      entryNew: false,
      checkIn: shown
    };
  }
  const shown = entry?.visible === true;
  return {
    visible: shown,
    personalTitle: false,
    personalItems: false,
    entryTitle: shown,
    entryNew: shown,
    checkIn: false
  };
}

// The text box starts two rows tall and grows with what is typed (FR23).
export const COMPOSER_MIN_HEIGHT = 56;
export const COMPOSER_MAX_HEIGHT = 160;

/** The text box's height for its content, where the browser cannot size it. */
export function composerHeight(scrollHeight) {
  const height = Math.ceil(Number(scrollHeight) || 0);
  return Math.min(COMPOSER_MAX_HEIGHT, Math.max(COMPOSER_MIN_HEIGHT, height));
}

/** The items a menu's arrow keys move through: shown, and not disabled. */
export function menuItemsIn(menu) {
  return Array.from(menu?.querySelectorAll?.('[role="menuitem"]') || []).filter(
    item => !item.hidden && !item.disabled && item.getClientRects().length > 0
  );
}

/**
 * A button that opens a menu of existing controls: the attach "+" and the
 * header's conversation menu (FR24). It follows the recipient menu's keys:
 * arrows move, Enter or Space chooses, Escape closes only the menu and
 * returns focus to the button, Tab and a click outside close it. `items` are
 * the controls it holds; they keep their own ids, handlers and hidden and
 * disabled rules. Each is a menu item only while it is inside the menu (a
 * module may move one out and back), and a module that returns focus to one
 * while the menu is closed reaches the button instead.
 */
export function createActionMenu({ button, menu, doc, items = [] }) {
  if (!button || !menu || !doc) return null;
  let open = false;

  function syncRoles() {
    for (const item of items) {
      if (menu.contains(item)) {
        item.setAttribute('role', 'menuitem');
        item.tabIndex = -1;
      } else {
        item.removeAttribute('role');
        item.removeAttribute('tabindex');
      }
    }
  }

  for (const item of items) {
    const focus = item.focus;
    item.focus = function (options) {
      if (!open && menu.contains(item)) button.focus(options);
      else focus.call(item, options);
    };
  }

  function show(at = 'first') {
    syncRoles();
    open = true;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    const list = menuItemsIn(menu);
    const usable = list.filter(item => item.getAttribute('aria-disabled') !== 'true');
    (at === 'last' ? list.at(-1) : usable[0] || list[0])?.focus();
  }

  function close({ focus = false } = {}) {
    if (!open) return;
    const inside = menu.contains(doc.activeElement);
    open = false;
    menu.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focus || inside) button.focus();
  }

  button.addEventListener('click', event => {
    event.preventDefault();
    if (open) close({ focus: true });
    else show();
  });
  button.addEventListener('keydown', event => {
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      close({ focus: true });
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      show(event.key === 'ArrowUp' ? 'last' : 'first');
    }
  });
  menu.addEventListener('keydown', event => {
    const intent = menuKeyIntent(event.key);
    if (!intent) return;
    if (intent === 'close') {
      // Escape closes this menu, never the drawer around it.
      event.preventDefault();
      event.stopPropagation();
      close({ focus: true });
      return;
    }
    if (intent === 'tab') {
      close();
      return;
    }
    const list = menuItemsIn(menu);
    const index = list.indexOf(doc.activeElement);
    if (intent === 'choose') {
      event.preventDefault();
      if (list[index]?.getAttribute('aria-disabled') !== 'true') list[index]?.click();
      return;
    }
    event.preventDefault();
    list[nextMenuIndex(index, list.length, intent)]?.focus();
  });
  // After an item's own handler has run: the menu closes, and focus that the
  // handler left on the item goes back to the button.
  menu.addEventListener('click', event => {
    const item = event.target?.closest?.('[role="menuitem"]');
    if (item && item.getAttribute('aria-disabled') !== 'true') close();
  });
  doc.addEventListener('click', event => {
    if (open && !menu.contains(event.target) && !button.contains(event.target)) close();
  });
  if (typeof MutationObserver !== 'undefined')
    new MutationObserver(syncRoles).observe(menu, { childList: true, subtree: true });
  syncRoles();

  return { isOpen: () => open, show, close };
}

const state = {
  view: personalAssistantPanelView(null),
  localTalk: null,
  personalAssistant: null,
  today: null,
  pending: false,
  open: false,
  draft: '',
  workspaceSequence: 0,
  legacyHandoff: null,
  suggestionNotice: '',
  workActivityOnly: false,
  hqBuilding: false,
  relationshipSequence: 0,
  lastTrigger: null,
  // True while Home's folder flow is waiting for a folder or exploring one.
  folderBusy: false,
  // The recipient picker's menu, once the drawer is mounted.
  recipientMenu: null,
  // The header's conversation menu and the composer's attach menu.
  conversationMenu: null,
  attachMenu: null,
  // This opening came from `/?panel=today` (see todayRequested).
  todayRequested: false,
  // The last "N need you" line read for this page, shown only with the hired
  // assistant selected.
  needsLine: { visible: false, text: '' },
  // The desktop sheet: the saved width and Expand choice, the layout last
  // applied, and the drag in progress, if any.
  drawer: { width: DRAWER_DEFAULT_WIDTH, expanded: false },
  drawerLayout: null,
  // The transient narrow width after a hire (hireNarrowNext). Memory only.
  hireNarrow: null,
  drag: null,
  viewport: { width: 0, scale: 1 },
  els: null
};

function setStatus(message) {
  if (state.els?.status) state.els.status.textContent = String(message || '');
}

function browserStorage() {
  try {
    return window.localStorage;
  } catch (_) {
    return null;
  }
}

/** Applies the sheet width, the handle's range and the Expand toggle's state. */
function applyDrawerLayout() {
  const { panel, resize, expand } = state.els || {};
  if (!panel) return;
  const view = drawerLayoutView({
    viewportWidth: state.viewport.width,
    prefs: state.drawer,
    exploring: panel.classList.contains('personal-assistant-panel--exploring'),
    hireNarrow: state.hireNarrow !== null
  });
  state.drawerLayout = view;
  const width = `${view.width}px`;
  if (panel.style.getPropertyValue('--pa-drawer-width') !== width)
    panel.style.setProperty('--pa-drawer-width', width);
  if (resize) {
    resize.hidden = !view.handleVisible;
    resize.inert = view.handleInert;
    resize.setAttribute('aria-valuemin', String(view.bounds.min));
    resize.setAttribute('aria-valuemax', String(view.bounds.max));
    resize.setAttribute('aria-valuenow', String(view.handleWidth));
  }
  if (expand) {
    expand.hidden = !view.expandVisible;
    expand.setAttribute('aria-pressed', String(view.expanded));
    expand.setAttribute('aria-label', view.expandLabel);
    expand.title = view.expandLabel;
    const icon = expand.querySelector('i');
    if (icon)
      icon.className = view.expanded ? 'bi bi-arrows-angle-contract' : 'bi bi-arrows-angle-expand';
  }
}

function startDrawerResize(event) {
  const view = state.drawerLayout;
  if (event.button !== 0 || !view?.sheet || view.handleInert) return;
  event.preventDefault();
  // The width is the person's now: a restore after a hire leaves it alone (FR23).
  state.hireNarrow = hireNarrowNext(state.hireNarrow, { type: 'touch' }).next;
  state.drag = {
    pointerId: event.pointerId,
    x: event.clientX,
    width: view.handleWidth,
    scale: state.viewport.scale
  };
  state.els.resize.setPointerCapture?.(event.pointerId);
  document.documentElement.classList.add('personal-assistant-resizing');
}

function moveDrawerResize(event) {
  const drag = state.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  // The handle is the left edge: moving it left widens the sheet.
  state.drawer.width = clampDrawerWidth(
    drag.width + (drag.x - event.clientX) / drag.scale,
    state.viewport.width
  );
  applyDrawerLayout();
}

function endDrawerResize(event) {
  const drag = state.drag;
  if (!drag || event.pointerId !== drag.pointerId) return;
  state.drag = null;
  if (state.els.resize.hasPointerCapture?.(event.pointerId))
    state.els.resize.releasePointerCapture(event.pointerId);
  document.documentElement.classList.remove('personal-assistant-resizing');
  writeDrawerPrefs(browserStorage(), { width: state.drawer.width });
}

function keyDrawerResize(event) {
  const view = state.drawerLayout;
  if (!view?.sheet || view.handleInert) return;
  const next = drawerWidthForKey(event.key, {
    width: view.handleWidth,
    ...view.bounds,
    shift: event.shiftKey
  });
  if (next === null) return;
  event.preventDefault();
  state.hireNarrow = hireNarrowNext(state.hireNarrow, { type: 'touch' }).next;
  state.drawer.width = next;
  applyDrawerLayout();
  writeDrawerPrefs(browserStorage(), { width: next });
}

function toggleDrawerExpanded() {
  if (!state.drawerLayout?.expandVisible) return;
  if (state.hireNarrow) {
    // Narrowed after a hire the button reads "Expand": the person asks for the
    // wide box, whatever the saved choice was, and the narrowing steps aside.
    state.hireNarrow = hireNarrowNext(state.hireNarrow, { type: 'expand' }).next;
    state.drawer.expanded = true;
  } else {
    state.drawer.expanded = !state.drawer.expanded;
  }
  writeDrawerPrefs(browserStorage(), { expanded: state.drawer.expanded });
  applyDrawerLayout();
}

/**
 * After Hire & build on Home, narrow the box so the map and the new tile show
 * (FR15). The caller has already checked that Home's map is on screen and that
 * the hire was accepted. Answers 'narrowed' (the width moved), 'already' (it was
 * narrow, or an earlier hire's narrowing now follows this one) or 'skipped' (the
 * box is closed, stepped aside, or on the phone sheet: nothing to do, and no
 * tile work). Nothing is written to storage.
 */
function narrowForHire(workspaceID) {
  const id = String(workspaceID || '').trim();
  if (!id || !state.els?.panel) return 'skipped';
  const view = input =>
    drawerLayoutView({
      viewportWidth: state.viewport.width,
      prefs: state.drawer,
      exploring: state.els.panel.classList.contains('personal-assistant-panel--exploring'),
      ...input
    });
  const applicable = Boolean(state.open && !state.suspended && state.drawerLayout?.sheet);
  const moves =
    applicable &&
    view({ hireNarrow: true }).width !== view({ hireNarrow: state.hireNarrow !== null }).width;
  const { next, result } = hireNarrowNext(state.hireNarrow, {
    type: 'request',
    workspaceID: id,
    applicable,
    moves
  });
  state.hireNarrow = next;
  if (result === 'narrowed') applyDrawerLayout();
  return result;
}

/**
 * Bring the box back to the width it had before narrowForHire, once, when that
 * hire's look ends with something for the person (FR22, FR23). Answers
 * 'restored' (the width moved), 'kept' (the person changed the width since, so it
 * stays) or 'none' (not narrowed for this hire: never narrowed, already restored,
 * superseded, closed, expanded, or a reload forgot it).
 */
function restoreHireWidth(workspaceID) {
  const { next, result } = hireNarrowNext(state.hireNarrow, {
    type: 'restore',
    workspaceID: String(workspaceID || '').trim()
  });
  state.hireNarrow = next;
  if (result === 'restored') applyDrawerLayout();
  return result;
}

function syncPanelViewport() {
  if (!state.els?.root) return;
  const panel = state.els.panel;
  const scale = panel?.offsetWidth
    ? Math.max(1, Math.round((panel.getBoundingClientRect().width / panel.offsetWidth) * 100) / 100)
    : 1;
  state.viewport = { width: window.innerWidth / scale, scale };
  state.els.root.style.setProperty('--pa-viewport-width', `${window.innerWidth / scale}px`);
  state.els.root.style.setProperty('--pa-viewport-height', `${window.innerHeight / scale}px`);
  applyDrawerLayout();
  panel?.classList.toggle(
    'personal-assistant-panel--explorer-narrow',
    window.innerWidth / scale <= 760
  );
  const navbar = document.querySelector?.('nav.navbar');
  const bottom = navbar?.getBoundingClientRect?.().bottom;
  const inlineToolbar =
    window.innerWidth / scale >= 600 && (window.innerHeight - (bottom || 0)) / scale <= 520;
  panel?.classList.toggle('personal-assistant-panel--inline-toolbar', inlineToolbar);
  if (Number.isFinite(bottom)) {
    state.els.root.style.setProperty(
      '--ori-navbar-bottom',
      `${Math.max(0, Math.ceil(bottom / scale))}px`
    );
  }
}

export function assistantAvatarMarkup(name, appearance, win = window, size = 40) {
  if (win.AgentAvatar?.markup) {
    const characterId = appearance?.character?.catalog_id;
    return win.AgentAvatar.markup(
      { name, appearance: appearance || {}, character: win.CharacterCatalog?.get?.(characterId) },
      { size }
    );
  }
  return '<span class="agent-avatar agent-avatar--generated">P</span>';
}

/**
 * The face of a workspace's Commander as its card draws it. The drawer's header
 * and launcher and the line above each of its messages use this, so the card,
 * the balloon and the chat show one face (FR24 to FR27).
 *
 * The workspace page draws it when it can (pageCommanderFace): a group's map
 * draws a generated agent as the shared renderer's initials portrait, any other
 * workspace page as the name-derived figure, and the page knows which one it is
 * showing. Until it can (Home, or before the page has the agent's record), the
 * rule below applies: a chosen character or upload through the shared renderer
 * with the catalog character resolved, and for an agent with no saved face the
 * workspace card's fallback, the figure.
 */
export function commanderAvatarMarkup(name, appearance, win = window, size = 40) {
  const hosted = pageCommanderFace(name, size, win);
  if (hosted) return hosted;
  const mode = String(appearance?.mode || '')
    .trim()
    .toLowerCase();
  const portrait = win.OriWorkspaceAgentPortrait;
  if ((!mode || mode === 'generated') && typeof portrait?.markup === 'function') {
    const figure = portrait.markup(name, { className: 'ori-commander-figure', isKeeper: true });
    if (figure) return figure;
  }
  return assistantAvatarMarkup(name, appearance, win, size);
}

// pageCommanderFace is the face the workspace page's own card draws for this
// agent (WorkspaceDetailPage.commanderChatFaceMarkup), or '' when there is no
// such page or it cannot draw it yet.
function pageCommanderFace(name, size, win) {
  try {
    const markup = win?.workspaceDetail?.commanderChatFaceMarkup?.(name, size);
    return typeof markup === 'string' ? markup : '';
  } catch (_) {
    return '';
  }
}

function recipients() {
  return window.PersonalAssistantRecipient || null;
}

function currentWelcome() {
  const current = recipients()?.current?.();
  const view = state.welcomeView;
  if (
    current?.kind !== RECIPIENT_WORKSPACE_ENTRY ||
    !current.available ||
    view?.data?.workspace_id !== current.workspaceId ||
    view.data.welcome?.agent_name !== current.name
  )
    return null;
  return { ...view.data.welcome, stale: view.stale || view.data.welcome.stale };
}

// The folder agent's report waiting unseen in the Commander's thread on this
// workspace page (workspace chat sync): its place, or null.
function waitingFolderReport() {
  const current = recipients()?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY || !current.available) return null;
  if (!folderAgentChatUnread(current.workspaceId)) return null;
  const ref = chatRefOf(folderAgentChat(current.workspaceId)?.raw);
  return ref ? { ...ref, workspaceId: current.workspaceId, agent: current.name } : null;
}

// The server owns whether a plan exists. Remember only whether this browser
// has opened it for this assistant, independently of the card/Map greeting.
let seenHQPlan = '';
function hqPlanIdentity() {
  return state.view.state === 'needs_hq' && !state.hqBuilding && identity().personal
    ? state.personalAssistant?.assistant_id || state.view.name
    : '';
}

function planAlreadySeen(id) {
  if (!id || seenHQPlan === id) return true;
  try {
    return browserStorage()?.getItem(HQ_PLAN_SEEN_KEY) === id;
  } catch (_) {
    return false;
  }
}

function markPlanSeen() {
  const id = hqPlanIdentity();
  if (!id || planAlreadySeen(id)) return;
  seenHQPlan = id;
  try {
    browserStorage()?.setItem(HQ_PLAN_SEEN_KEY, id);
  } catch (_) {
    // Still acknowledged on this page if storage is disabled.
  }
}

function renderWelcomeIndicator(view = state.welcomeView) {
  state.welcomeView = view;
  const els = state.els;
  if (!els?.unread) return;
  const source = currentWelcome();
  const report = waitingFolderReport();
  const unread = source?.unread_count > 0 || Boolean(report);
  const label = report
    ? `New message from ${report.agent}`
    : unread
      ? `${source.stale ? 'Last known: new' : 'New'} message from ${source.agent_name}`
      : '';
  const plan = hqPlanIdentity();
  els.launcherPlan.hidden = !plan;
  const dotLabel = label || (!planAlreadySeen(plan) ? 'Unread HQ plan' : '');
  const accessible = els.unread.querySelector('span');
  if (accessible && accessible.textContent !== dotLabel) accessible.textContent = dotLabel;
  els.unread.hidden = !dotLabel;
  els.unread.title = dotLabel;
  if (els.welcome) {
    // Do not remove a focused control as an acknowledgement response arrives.
    els.welcome.hidden = !unread && document.activeElement !== els.openWelcome;
    const text = label || 'Message opened';
    if (els.welcomeLabel.textContent !== text) els.welcomeLabel.textContent = text;
  }
  scheduleWelcomeExposure();
}

function welcomeBlockedByModal() {
  return Array.from(
    document.querySelectorAll('.modal.show, dialog[open], [aria-modal="true"]')
  ).some(
    element => element.getClientRects().length > 0 && element.getAttribute('aria-hidden') !== 'true'
  );
}

// readingNow says the person can be reading what the drawer shows.
function readingNow() {
  return (
    state.open &&
    !state.suspended &&
    state.els.panel.hidden === false &&
    document.visibilityState === 'visible' &&
    document.hasFocus() &&
    window.PersonalAssistantTranscript?.isSettled?.() !== false &&
    !switchLock() &&
    !welcomeBlockedByModal()
  );
}

// openTeamReport opens the assistant's message about what the team found, and
// brings its card into view. The server writes the message first when a restart
// kept it from writing one. No turn is sent and no draft is discarded.
async function openTeamReport(trigger) {
  const report = await teamReport('report_make').catch(() => null);
  if (creationTransition.blocksReveal()) return false;
  if (!report) {
    open(trigger, { preserveConversation: true });
    setStatus('That message can’t be opened now. Each report is in its manager’s chat.');
    return false;
  }
  const conversation = window.PersonalAssistantConversation;
  const changing = conversation?.currentId?.() !== report.session_id;
  const lock = switchLock();
  if (lock || (changing && (state.draft || state.els?.input?.value))) {
    open(trigger, { preserveConversation: true });
    setStatus(
      lock || 'Finish or clear your draft before opening this message. Your draft has been kept.'
    );
    return false;
  }
  if (!choosePersonal()) {
    open(trigger, { preserveConversation: true });
    return false;
  }
  open(trigger, { preserveConversation: true });
  if (!placeTeamReport(report)) await conversation?.resume?.(report.session_id);
  const card = placeTeamReport(report);
  if (!card) return false;
  setStatus('');
  // From its top: the transcript follows its end after a load, and the card is
  // taller than the drawer.
  window.PersonalAssistantTranscript?.revealControl?.(card, true);
  card.querySelector('h3')?.focus({ preventScroll: true });
  scheduleWelcomeExposure();
  return true;
}

// exposeFolderReport marks the report seen once its message has been in view
// in the open, focused drawer, like a welcome message (workspace chat sync).
function exposeFolderReport(pane, transcript) {
  const report = waitingFolderReport();
  if (!report || !readingNow()) return;
  const row = Array.from(transcript.querySelectorAll('[data-lead-message-id]')).find(
    node => node.dataset.leadMessageId === report.messageID
  );
  if (!row) return;
  const bounds = row.getBoundingClientRect();
  const viewport = pane.getBoundingClientRect();
  if (bounds.bottom <= viewport.top || bounds.top >= viewport.bottom) return;
  markFolderAgentChatSeen(report.workspaceId, report.messageID);
  renderWelcomeIndicator();
  void postFolderAgentChatSeen(report.workspaceId, report.messageID);
}

let welcomeExposureFrame = null;
const welcomeAcknowledging = new Set();
function scheduleWelcomeExposure() {
  if (welcomeExposureFrame !== null || !state.open) return;
  welcomeExposureFrame = requestAnimationFrame(() => {
    welcomeExposureFrame = null;
    const source = currentWelcome();
    const pane = document.getElementById('personalAssistantScroll');
    const transcript = document.getElementById('homeAssistantConversation');
    const current = recipients()?.current?.();
    if (pane && transcript) exposeFolderReport(pane, transcript);
    if (pane && readingNow()) exposeTeamReport(pane.getBoundingClientRect());
    if (!pane || !transcript || !source || state.welcomeView?.state !== 'ready' || source.stale)
      return;
    const messages = exposedWelcomeMessages({
      source,
      sessionId: recipients()?.sessionId?.(),
      open: state.open && !state.suspended && state.els.panel.hidden === false,
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      settled: window.PersonalAssistantTranscript?.isSettled?.() === true,
      blocked: Boolean(
        switchLock() || creationTransition.blocksReveal() || welcomeBlockedByModal()
      ),
      viewport: pane.getBoundingClientRect(),
      rows: Array.from(transcript.querySelectorAll('[data-lead-message-id]')).map(row => ({
        messageId: row.dataset.leadMessageId,
        sessionId: row.dataset.leadSessionId,
        bounds: row.getBoundingClientRect()
      }))
    });
    for (const message of messages) {
      const key = `${current.workspaceId}\n${message.message_id}\n${message.revision}`;
      if (welcomeAcknowledging.has(key)) continue;
      welcomeAcknowledging.add(key);
      void workspaceUpdates
        .acknowledge(current.workspaceId, {
          session_id: source.session_id,
          message_id: message.message_id,
          revision: message.revision
        })
        .finally(() => welcomeAcknowledging.delete(key));
    }
  });
}

// Explicit navigation only. Re-read authority before selecting the exact saved
// thread. No synthetic turn, scan or work action, and no unsent draft discarded.
async function openWelcome(trigger, expected = null) {
  const before = recipients()?.current?.();
  if (before?.kind !== RECIPIENT_WORKSPACE_ENTRY || !before.available) return false;
  const view = await workspaceUpdates.refresh(before.workspaceId);
  const current = recipients()?.current?.();
  if (
    current?.workspaceId !== before.workspaceId ||
    current?.name !== before.name ||
    current?.kind !== before.kind
  )
    return false;
  if (
    expected &&
    (view.state !== 'ready' || view.stale || !matchesWorkspaceUpdateIntent(expected, view.data))
  ) {
    setStatus('This saved message is unavailable. Its conversation may have changed.');
    return false;
  }
  renderWelcomeIndicator(view);
  const source = currentWelcome();
  if (view.state !== 'ready' || source?.state !== 'ready' || !source.session_id) {
    open(trigger, { preserveConversation: true });
    setStatus('This message is unavailable. Refresh updates to try again.');
    return false;
  }
  if (creationTransition.blocksReveal()) {
    setStatus('Finish workspace creation before opening this message.');
    return false;
  }
  const lock = switchLock();
  const changing = recipients()?.sessionId?.() !== source.session_id;
  if (lock || (changing && (state.draft || state.els?.input?.value))) {
    open(trigger, { preserveConversation: true });
    setStatus(
      lock || 'Finish or clear your draft before opening this message. Your draft has been kept.'
    );
    return false;
  }
  recipients().rememberSession(current.workspaceId, {
    id: source.session_id,
    title: 'Getting started'
  });
  const hydrated = await hydrateEntryConversation({ force: true, exact: true });
  const now = recipients()?.current?.();
  if (
    now?.workspaceId !== current.workspaceId ||
    now?.name !== current.name ||
    now?.kind !== current.kind
  )
    return false;
  if (hydrated && expected) {
    const verified = await workspaceUpdates.refresh(current.workspaceId);
    const recipient = recipients()?.current?.();
    if (
      verified.state !== 'ready' ||
      verified.stale ||
      !matchesWorkspaceUpdateIntent(expected, verified.data) ||
      recipient?.workspaceId !== current.workspaceId ||
      recipient?.name !== current.name ||
      recipient?.kind !== current.kind
    ) {
      setStatus('This saved message changed while opening. Refresh updates to try again.');
      return false;
    }
  }
  open(trigger, { preserveConversation: true });
  if (!hydrated) {
    setStatus('This saved conversation is unavailable. Refresh updates to try again.');
    return false;
  }
  scheduleWelcomeExposure();
  return true;
}

async function openWorkspaceWelcome(workspaceId, trigger, expected = null) {
  if (
    routeContext().workspace_id !== workspaceId ||
    creationTransition.blocksReveal() ||
    (expected && expected.workspaceId !== workspaceId)
  )
    return false;
  if (!state.els) init();
  // A URL arrival can beat the initial relationship request. The resolver must
  // first know the Personal HQ identity; a pending Commander is not a failed
  // destination, and must not consume the user's one-shot action prematurely.
  await refresh();
  if (routeContext().workspace_id !== workspaceId || creationTransition.blocksReveal())
    return false;
  await recipients()?.refresh?.();
  if (routeContext().workspace_id !== workspaceId || creationTransition.blocksReveal())
    return false;
  if (recipients()?.current?.()?.kind !== RECIPIENT_WORKSPACE_ENTRY) {
    const lock = switchLock();
    if (lock || state.draft || state.els?.input?.value) {
      open(trigger, { preserveConversation: true });
      setStatus(
        lock ||
          'Finish or clear your draft before changing conversations. Your draft has been kept.'
      );
      return false;
    }
    if (!chooseRecipient(RECIPIENT_WORKSPACE_ENTRY)) return false;
  }
  return openWelcome(trigger, expected);
}

// openFolderReport opens the Commander's thread that holds the folder agent's
// report and brings the report into view (workspace chat sync): the page's
// "Open in chat", the launcher and the drawer's "New message" control while the
// report waits unseen. No turn is sent and no draft is discarded.
async function openFolderReport(workspaceId, ref, trigger) {
  const target = ref || waitingFolderReport();
  if (!target?.sessionID || !target?.messageID) return false;
  if (routeContext().workspace_id !== workspaceId || creationTransition.blocksReveal())
    return false;
  if (!state.els) init();
  if (recipients()?.current?.()?.kind !== RECIPIENT_WORKSPACE_ENTRY) {
    await refresh();
    await recipients()?.refresh?.();
    if (routeContext().workspace_id !== workspaceId) return false;
  }
  const lock = switchLock();
  const changing = recipients()?.sessionId?.() !== target.sessionID;
  if (lock || (changing && (state.draft || state.els?.input?.value))) {
    open(trigger, { preserveConversation: true });
    setStatus(
      lock || 'Finish or clear your draft before opening this message. Your draft has been kept.'
    );
    return false;
  }
  if (recipients()?.current?.()?.kind !== RECIPIENT_WORKSPACE_ENTRY) {
    if (!chooseRecipient(RECIPIENT_WORKSPACE_ENTRY)) return false;
  }
  const current = recipients()?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY || current.workspaceId !== workspaceId)
    return false;
  if (changing) {
    recipients().rememberSession(workspaceId, { id: target.sessionID, title: '' });
  }
  // The thread was loaded before the report's message arrived (the drawer was
  // closed, or the load held only the welcome): the message is loaded now,
  // whichever control opened the chat. Same thread, so a typed draft stays.
  const hydrated = changing
    ? await hydrateEntryConversation({ force: true, exact: true })
    : await syncFolderReportThread(workspaceId, target);
  const shown = recipients()?.current?.();
  if (
    routeContext().workspace_id !== workspaceId ||
    shown?.workspaceId !== workspaceId ||
    shown.kind !== RECIPIENT_WORKSPACE_ENTRY
  )
    return false;
  open(trigger, { preserveConversation: true });
  if (!hydrated && changing) {
    setStatus('This saved conversation is unavailable. Try again from the map.');
    return false;
  }
  const transcript = document.getElementById('homeAssistantConversation');
  if (target.chatWork) return hydrated;
  const row = attachFolderAgentChatCard(transcript, workspaceId);
  // A row that now carries the report's card offers no Keep (FR15).
  decorateEntryReplies(transcript);
  row?.scrollIntoView?.({ block: 'start' });
  scheduleWelcomeExposure();
  return true;
}

// What the thread was last loaded again for, and the workspace whose reload had
// to wait (a reply was in flight, or a pending confirmation or plan would have
// been dropped). A message reloaded for once is not reloaded for again.
const reportReload = { attempted: '', deferred: '' };

// syncFolderReportThread makes sure the open or about-to-open thread holds the
// folder agent's report message, loading it again when it does not. It is the
// one rule for every way into the chat (the launcher, the "New message" bar,
// the page's "Open in chat", a report landing while the drawer is open):
// reload when the thread shown is the report's (or none is) and no row holds
// the message. It never changes thread (a draft only blocks that), never
// interrupts a reply in flight, and never drops a pending confirmation or plan;
// those wait, and a reply ending retries (see the busy listener). Resolves
// true when the thread holds the message, false when the load had to wait or
// failed.
async function syncFolderReportThread(workspaceId, ref = null) {
  const current = recipients()?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY || current.workspaceId !== workspaceId)
    return false;
  const transcript = document.getElementById('homeAssistantConversation');
  const result = await syncFolderReport({
    ref: ref || chatRefOf(folderAgentChat(workspaceId)?.raw),
    shownSessionID: recipients()?.sessionId?.() || '',
    rowIDs: Array.from(transcript?.querySelectorAll?.('[data-lead-message-id]') || []).map(
      node => node.dataset.leadMessageId
    ),
    busy: window.OriAskRouting?.getState?.().busy === true,
    locked: Boolean(switchLock()) || creationTransition.blocksReveal(),
    attempted: reportReload.attempted,
    hydrate: options => hydrateEntryConversation(options)
  });
  reportReload.attempted = result.attempted;
  if (result.deferred) reportReload.deferred = workspaceId;
  else if (result.loaded) reportReload.deferred = '';
  if (result.reloaded) scheduleWelcomeExposure();
  return result.loaded;
}

// The report changed on the workspace page (a new message, an answer, a run's
// step): redraw its card in the thread, or load the thread again when the
// report's message arrived after the thread was loaded.
function onFolderAgentChat(event) {
  const workspaceId = String(event?.detail?.workspaceID || '');
  const current = recipients()?.current?.();
  if (current?.kind === RECIPIENT_WORKSPACE_ENTRY && current.workspaceId === workspaceId) {
    const transcript = document.getElementById('homeAssistantConversation');
    const row = attachFolderAgentChatCard(transcript, workspaceId);
    decorateEntryReplies(transcript);
    if (!row && state.open) void syncFolderReportThread(workspaceId);
  }
  renderWelcomeIndicator();
}

// --- Files folder proposals (folder-proposal-chat.js) ----------------------
// A proposal's card hangs under its newest message in its own conversation.
// The drawer never asks the lead for one: Files did, once.

const proposalReload = { attempted: '', deferred: '' };

function attachProposalCards(focusID = '') {
  const current = recipients()?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY) return null;
  return attachFolderProposalCards(
    document.getElementById('homeAssistantConversation'),
    current.workspaceId,
    recipients()?.sessionId?.() || '',
    { focusID }
  );
}

// syncProposalThread loads the shown thread again when the proposal's newest
// message (its answer, the person's reply, the outcome) is not in it yet, by
// the same rule as a folder report's: never another thread, never over a reply
// in flight or a pending confirmation.
async function syncProposalThread(proposal) {
  if (!proposal?.session_id || !proposal.message_id) return false;
  const current = recipients()?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY || current.workspaceId !== proposal.workspace_id)
    return false;
  const transcript = document.getElementById('homeAssistantConversation');
  const result = await syncFolderReport({
    ref: { sessionID: proposal.session_id, messageID: proposal.message_id },
    shownSessionID: recipients()?.sessionId?.() || '',
    rowIDs: Array.from(transcript?.querySelectorAll?.('[data-lead-message-id]') || []).map(
      node => node.dataset.leadMessageId
    ),
    busy: window.OriAskRouting?.getState?.().busy === true,
    locked: Boolean(switchLock()) || creationTransition.blocksReveal(),
    attempted: proposalReload.attempted,
    hydrate: options => hydrateEntryConversation(options)
  });
  proposalReload.attempted = result.attempted;
  proposalReload.deferred = result.deferred ? proposal.id : '';
  if (result.loaded) {
    const row = attachProposalCards(proposal.id);
    // A new answer or outcome: the whole card, not just its message, in view.
    if (result.reloaded) row?.nextElementSibling?.scrollIntoView?.({ block: 'nearest' });
  }
  return result.loaded;
}

function onFolderProposal(event) {
  const proposal = getProposal(event?.detail?.id);
  const current = recipients()?.current?.();
  if (
    !proposal ||
    current?.kind !== RECIPIENT_WORKSPACE_ENTRY ||
    current.workspaceId !== proposal.workspace_id
  )
    return;
  attachProposalCards();
  const transcript = document.getElementById('homeAssistantConversation');
  const shown = transcript?.querySelector?.(
    `[data-lead-message-id="${globalThis.CSS?.escape ? CSS.escape(proposal.message_id) : proposal.message_id}"]`
  );
  if (state.open && !shown && recipients()?.sessionId?.() === proposal.session_id)
    void syncProposalThread(proposal);
}

// openFolderProposal opens the lead's conversation that holds a Files folder
// proposal and brings its card into view, beside Files. Files' own Split view
// keeps focus unless the caller asks for it. No turn is sent; a typed draft in
// another conversation is never dropped.
async function openFolderProposal(workspaceId, proposal, trigger, options = {}) {
  if (!proposal?.session_id || !proposal.message_id) return false;
  publishProposal(proposal);
  if (routeContext().workspace_id !== workspaceId || creationTransition.blocksReveal())
    return false;
  if (!state.els) init();
  if (recipients()?.current?.()?.kind !== RECIPIENT_WORKSPACE_ENTRY) {
    await refresh();
    await recipients()?.refresh?.();
    if (routeContext().workspace_id !== workspaceId) return false;
  }
  const focus = options.focus !== false;
  const lock = switchLock();
  const changing = recipients()?.sessionId?.() !== proposal.session_id;
  if (lock || (changing && (state.draft || state.els?.input?.value))) {
    open(trigger, { preserveConversation: true, focus });
    setStatus(
      lock ||
        'Finish or clear your draft to see the folder proposal in its conversation. Your draft has been kept.'
    );
    return false;
  }
  if (recipients()?.current?.()?.kind !== RECIPIENT_WORKSPACE_ENTRY) {
    if (!chooseRecipient(RECIPIENT_WORKSPACE_ENTRY)) return false;
  }
  const current = recipients()?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY || current.workspaceId !== workspaceId)
    return false;
  if (changing) recipients().rememberSession(workspaceId, { id: proposal.session_id, title: '' });
  // The request was just posted, so the thread is loaded again either way.
  await hydrateEntryConversation({ force: true, exact: true });
  if (routeContext().workspace_id !== workspaceId) return false;
  open(trigger, { preserveConversation: true, focus });
  const row = attachProposalCards(proposal.id);
  row?.nextElementSibling?.scrollIntoView?.({ block: 'nearest' });
  return true;
}

// openUnread: the launcher and "New message" open what waits, the report first.
function openUnread(trigger) {
  const report = waitingFolderReport();
  if (report) return void openFolderReport(report.workspaceId, report, trigger);
  return void openWelcome(trigger);
}

function renderEntrySessionBar() {
  const els = state.els;
  if (!els) return;
  const view = entrySessionStripView({
    recipient: recipients()?.current?.(),
    session: recipients()?.session?.(),
    hasMessages: window.OriAskRouting?.getState?.().hasConversation === true
  });
  if (els.entrySessionTitle) els.entrySessionTitle.textContent = view.title;
  if (els.entrySessionNew) els.entrySessionNew.disabled = view.newDisabled;
  renderConversationMenu(view);
}

/**
 * Which conversation the header names, and what its menu holds, for the
 * current recipient. personal-assistant-conversation.js keeps the hired
 * assistant's title and New's disabled state; this decides what shows.
 */
function renderConversationMenu(entry) {
  const els = state.els;
  if (!els?.conversationMenu) return;
  const who = identity();
  const view = conversationMenuView({
    personal: who.personal,
    available: who.personal && state.view.available === true,
    entry
  });
  els.conversationMenu.hidden = !view.visible;
  const show = (el, shown) => {
    if (el) el.hidden = !shown;
  };
  show(els.conversationTitle, view.personalTitle);
  show(els.conversationNew, view.personalItems);
  show(els.conversationContinue, view.personalItems);
  show(els.entrySessionTitle, view.entryTitle);
  show(els.entrySessionNew, view.entryNew);
  show(els.checkIn, view.checkIn);
  if (!view.visible) state.conversationMenu?.close();
}

/** Grows the text box with its content where CSS field-sizing cannot. */
function syncComposerHeight() {
  const input = state.els?.input;
  if (!input || globalThis.CSS?.supports?.('field-sizing', 'content') === true) return;
  input.style.height = 'auto';
  input.style.height = `${composerHeight(input.scrollHeight)}px`;
}

// Which entry agent the thread was last loaded for, and a ticket so a slow
// load never lands after the user switched recipient or workspace.
const entryHydration = { sequence: 0, target: '' };

function entryTarget(recipient) {
  return `${recipient?.workspaceId || ''}\n${recipient?.name || ''}`;
}

/**
 * Loads the entry agent's current session into the drawer (FR21): user and
 * assistant rows, oldest first, scrolled to the latest. Once per entry agent,
 * unless `force` (opening the drawer, switching to it). A failure leaves one
 * status line and never blocks sending.
 */
async function hydrateEntryConversation({ force = false, exact = false } = {}) {
  const ctl = recipients();
  const current = ctl?.current?.();
  if (current?.kind !== RECIPIENT_WORKSPACE_ENTRY || !current.available) {
    entryHydration.target = '';
    return false;
  }
  const target = entryTarget(current);
  if (!force && target === entryHydration.target) return false;
  // A reply in flight owns the thread; its own rows are already the latest.
  if (window.OriAskRouting?.getState?.().busy === true) return false;
  entryHydration.target = target;
  const ticket = ++entryHydration.sequence;
  let loaded;
  try {
    loaded = await ctl.loadSession({ exact });
  } catch (_) {
    loaded = { session: null, error: true };
  }
  const now = ctl.current?.();
  if (
    ticket !== entryHydration.sequence ||
    loaded.stale ||
    now?.kind !== RECIPIENT_WORKSPACE_ENTRY ||
    entryTarget(now) !== target
  )
    return false;
  if (loaded.error) {
    setStatus(ENTRY_HYDRATION_FAILED);
    renderEntrySessionBar();
    return false;
  }
  if (!window.OriAskRouting?.resetConversation?.()) return false;
  const transcript = window.PersonalAssistantTranscript;
  transcript?.beginHydration?.();
  try {
    for (const row of entrySessionRows(loaded.session)) {
      if (row.writeCard && window.OriWriteCard) {
        window.OriWriteCard.mount(
          document.getElementById('homeAssistantConversation'),
          row.writeCard
        );
        continue;
      }
      const element = window.OriAskRouting.appendMessage(
        row.role,
        row.content,
        row.role === 'assistant'
          ? { author: { name: now.name, appearance: now.appearance } }
          : undefined
      );
      if (element && row.id) {
        element.dataset.leadMessageId = row.id;
        element.dataset.leadSessionId = loaded.session.id;
        window.OriChatDelegation?.restoreOffer(element);
      }
    }
    if (loaded.session?.id) window.OriChatScan?.restore(loaded.session.id);
    // The folder agent's report, when this thread holds it, carries its card.
    attachFolderAgentChatCard(
      document.getElementById('homeAssistantConversation'),
      now.workspaceId
    );
    // So do Files folder proposals of this conversation: those already read,
    // now, and any the server still holds once it answers.
    attachProposalCards();
    if (loaded.session?.id)
      void loadSessionProposals(now.workspaceId, loaded.session.id).catch(() => {});
    // Turn into a note on each stored reply, the receipts of replies kept
    // before, and an unanswered offer on the latest reply, all from the
    // session read just made (no second request).
    decorateEntryReplies(document.getElementById('homeAssistantConversation'), {
      notes: Array.isArray(loaded.session?.reply_notes) ? loaded.session.reply_notes : [],
      // "Add to <note>" names the conversation's note (conversation-note FR21).
      conversationNote: loaded.session?.conversation_note || null,
      offer: loaded.session?.reply_offer || null,
      guideUpdate: loaded.session?.guide_update || null
    });
    localTalk()?.draw();
  } finally {
    transcript?.endHydration?.();
  }
  if (state.els?.status?.textContent === ENTRY_HYDRATION_FAILED) setStatus('');
  renderEntrySessionBar();
  return true;
}

/**
 * With two recipients on offer the name becomes the menu button (FR8). The
 * one name element moves into the button and back, so the heading's text is
 * always just the name.
 */
function renderPicker(who) {
  const els = state.els;
  if (!els?.recipientButton || !els.name) return;
  const resolution = recipients()?.resolution?.();
  const visible = resolution?.pickerVisible === true && resolution.current?.pending !== true;
  if (visible && els.name.parentElement !== els.recipientButton)
    els.recipientButton.prepend(els.name);
  if (!visible && els.name.parentElement !== els.title) els.title.prepend(els.name);
  els.recipientButton.hidden = !visible;
  els.recipientButton.setAttribute(
    'aria-label',
    recipientButtonLabel(recipients()?.current?.() || { name: who.name, role: who.role })
  );
  if (!visible) state.recipientMenu?.close?.();
  state.recipientMenu?.refresh?.();
}

/** Why switching recipient is refused right now (FR14, FR15), or ''. */
function switchLock() {
  const work = window.OriAskRouting?.getState?.() || {};
  return switchLockMessage(recipients()?.current?.(), {
    busy: work.busy === true || state.pending,
    hasPendingConfirmation: work.hasPendingConfirmation === true,
    hasPlanning: work.hasPlanning === true,
    loading: window.PersonalAssistantConversation?.isLoading?.() === true
  });
}

/** Where a vacant Commander is filled: the workspace's Roles, in Details. */
function rolesHref() {
  const slug = routeContext().workspace_slug;
  return slug ? `/workspaces/${encodeURIComponent(slug)}?mode=details` : '';
}

function menuRows() {
  return recipientMenuRows(recipients()?.resolution?.(), {
    locked: Boolean(switchLock()),
    fillHref: rolesHref()
  });
}

function refuseRecipient(row) {
  const lock = switchLock();
  if (lock) setStatus(lock);
  else if (row.fillHref)
    setStatus('This workspace has no Commander yet. Fill the role to talk to one.');
  else if (row.kind === RECIPIENT_WORKSPACE_ENTRY)
    setStatus('This workspace’s Commander could not be loaded. Reload the page to try again.');
}

/**
 * Switches who the drawer talks to (FR13, FR16): clears the thread, loads the
 * other recipient's conversation, and leaves the composer exactly as it is.
 * Nothing is sent and no session is created by the switch itself.
 */
function chooseRecipient(kind) {
  const ctl = recipients();
  const resolution = ctl?.resolution?.();
  if (!resolution || resolution.current?.kind === kind) return false;
  const target = (resolution.options || []).find(option => option.kind === kind);
  if (!target || target.disabled) return false;
  const lock = switchLock();
  if (lock || !window.OriAskRouting?.resetConversation?.()) {
    setStatus(lock || switchLockMessage(resolution.current, { busy: true }));
    return false;
  }
  // A review belongs to the conversation it was opened in.
  window.PersonalAssistantDrafts?.close?.();
  window.PersonalAssistantMemory?.close?.();
  window.PersonalAssistantFolderContext?.close?.();
  setStatus('');
  entryHydration.target = '';
  // The new recipient's conversation loads from the recipient event: the
  // hired assistant's through its own module, the entry agent's here.
  ctl.pick(kind);
  return true;
}

/**
 * Hands the drawer to the hired assistant for a surface of its own (Notes),
 * through the same guarded switch as the header menu. Already the assistant:
 * nothing to do. Refused (a reply in flight, a review waiting, the
 * conversation loading): nothing changes and the status line says why, plus
 * `retry`, so the user knows how to come back. Never picks unguarded.
 */
export function personalHandoffStatus(lock, retry = '') {
  const reason = String(lock || '').trim();
  const again = String(retry || '').trim();
  return again ? `${reason} ${again}`.trim() : reason;
}

function choosePersonal({ retry = '' } = {}) {
  const resolution = recipients()?.resolution?.();
  if (!resolution || resolution.current?.kind === RECIPIENT_PERSONAL) return true;
  const personal = (resolution.options || []).find(option => option.kind === RECIPIENT_PERSONAL);
  if (!personal || personal.disabled || personal.available === false) {
    setStatus(personalHandoffStatus('The assistant is not available right now.', retry));
    return false;
  }
  if (chooseRecipient(RECIPIENT_PERSONAL)) return true;
  const lock = switchLock() || switchLockMessage(resolution.current, { busy: true });
  setStatus(personalHandoffStatus(lock, retry));
  return false;
}

/** New, with the entry agent selected: forget this tab's session (FR22). */
function startNewEntryConversation() {
  const who = identity();
  if (who.personal) return false;
  if (!window.OriAskRouting?.resetConversation?.()) {
    setStatus(`Wait for ${who.name} to reply before starting a new conversation.`);
    return false;
  }
  localTalk()?.clear();
  recipients()?.forgetSession?.();
  setStatus('');
  renderEntrySessionBar();
  state.els?.input?.focus();
  return true;
}

/**
 * What the workspace page asks in its manager's thread without a model. It draws
 * its own rows whenever the thread is drawn, and takes the words typed while it
 * waits for an answer.
 */
function localTalk() {
  const talk = state.localTalk;
  const current = talk && recipients()?.current?.();
  return current?.kind === RECIPIENT_WORKSPACE_ENTRY &&
    current.available &&
    current.workspaceId === talk.workspaceId &&
    current.name === talk.manager
    ? talk
    : null;
}

/** Who the drawer is addressed to now, as the launcher and header show it. */
function identity() {
  return recipientIdentityView(state.view, recipients()?.resolution?.() || null);
}

function launcherQuestion() {
  const recipient = recipients()?.current?.();
  if (recipient?.kind !== RECIPIENT_WORKSPACE_ENTRY || !recipient.available) return null;
  if (recipient.workspaceId !== routeContext().workspace_id) return null;
  return window.workspaceCommand?.folderAgentQuestion?.(recipient.workspaceId, recipient.name);
}

let launcherInView = false;
function refreshQuestionCue() {
  const els = state.els;
  if (!els?.launcherRole) return;
  const question = launcherQuestion();
  els.launcherAvatar.toggleAttribute('data-question', Boolean(question));
  const text = question?.status || identity().role;
  if (els.launcherRole.textContent !== text) els.launcherRole.textContent = text;
  if (!question) els.launcherAvatar.classList.remove('question-bob');
  if (!question?.key || !launcherInView || document.hidden || state.open || els.launcher.hidden)
    return;
  if (!firstQuestionPresentation(question.key, () => window.sessionStorage)) return;
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    els.launcherAvatar.classList.add('question-bob');
  }
}

// The line that offers a model above the composer. Home's banner offers it too,
// but not while it says something else (paused), so it is said exactly once.
function renderModelSetup(who = identity()) {
  const { els, view, personalAssistant } = state;
  if (!els?.modelSetup) return;
  const model = personalAssistant?.availability?.model;
  els.modelSetup.hidden = !(
    who.personal &&
    view.available &&
    model?.available === false &&
    !els.todayBanner?.querySelector?.('#paChooseModelBtn')
  );
  if (els.modelSetupText)
    els.modelSetupText.textContent =
      model?.status === 'not_configured' ? BANNER_TEXT : BANNER_MODEL_DOWN_TEXT;
}

/**
 * The look around the drawer's two faces (assistant-face.js): the hired
 * assistant's own, from the model availability that also drives the words about
 * it. '' is the still face: nobody hired, a status not read yet or not readable,
 * or a workspace's own agent.
 */
export function drawerFace(who, view, personalAssistant) {
  if (!who?.personal || !view?.visible) return '';
  return modelFace(personalAssistant?.availability?.model);
}

function renderFace(who) {
  const { els, view, personalAssistant } = state;
  const face = drawerFace(who, view, personalAssistant);
  setFace(els.panelAvatar, face);
  // The launcher is on every page; the look is on Home's only.
  setFace(els.launcherAvatar, els.todayBanner ? face : '');
}

// The hop a hire leaves for the Home it lands on. It waits, up to a minute of
// this page being looked at, while something covers the launcher: Ori's
// walkthrough, a dialog, the open drawer. After that the moment has passed.
// The stored signal is taken as the page loads, so a reload never plays it late.
const HOP_RETRY_MS = 500;
const HOP_TRIES = 120;
const hop = { owed: false, ready: false, timer: 0, tries: 0 };

function tabStorage() {
  try {
    return window.sessionStorage;
  } catch (_) {
    return null;
  }
}

function launcherUncovered() {
  const box = state.els.launcherAvatar.getBoundingClientRect();
  const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return Boolean(top && state.els.launcher.contains(top));
}

function playHop() {
  clearTimeout(hop.timer);
  const face = state.els.launcherAvatar;
  if (!hop.owed || !hop.ready || document.hidden) return;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const seen =
    launcherInView && !state.open && currentFace(face) === FACE_AWAKE && launcherUncovered();
  if (!reduced && !seen && ++hop.tries < HOP_TRIES) {
    hop.timer = setTimeout(playHop, HOP_RETRY_MS);
    return;
  }
  hop.owed = false;
  if (seen && !reduced) face.classList.add('assistant-face-hop');
}

// The status answers whether there is a hop at all: only an awake face hops,
// and one that lands asleep, or unread, does not save it for later.
function settleHop() {
  const { els, view, personalAssistant } = state;
  if (!els?.todayBanner) return;
  hop.ready = view.visible && modelFace(personalAssistant?.availability?.model) === FACE_AWAKE;
  if (hop.ready) playHop();
  else hop.owed = false;
}

function renderIdentity() {
  const { els, view, personalAssistant } = state;
  if (!els) return;
  const who = identity();
  // Before the question's cue: the two never run on one face.
  renderFace(who);
  renderWelcomeIndicator();
  els.launcher.hidden = !who.launcherVisible;
  els.launcherName.textContent = who.name;
  refreshQuestionCue();
  const title = state.workActivityOnly && !who.openable ? 'Work activity' : who.name;
  if (els.name) els.name.textContent = title;
  else els.title.textContent = title;
  renderPicker(who);
  // An attached folder belongs to the hired assistant's conversation only.
  const brief = currentBriefMode();
  els.input.placeholder = who.personal
    ? composerPlaceholder(who, state.folderPlaceholder)
    : brief.on
      ? brief.placeholder
      : localTalk()?.placeholder() || who.placeholder;
  if (els.inputLabel) els.inputLabel.textContent = composerLabel(who);
  els.send.textContent = brief.on ? brief.sendLabel : 'Send';
  els.form?.toggleAttribute?.('data-brief-mode', brief.on);
  els.input.disabled = !who.available;
  els.send.disabled = !who.available || state.pending;
  renderModelSetup(who);
  const avatar = who.personal
    ? assistantAvatarMarkup(view.name, personalAssistant?.appearance)
    : commanderAvatarMarkup(who.name, who.appearance);
  els.launcherAvatar.innerHTML = avatar;
  els.panelAvatar.innerHTML = avatar;
  els.panelAvatar.hidden = !who.openable;
  els.panel.dataset.relationshipState = view.state;
  els.panel.dataset.recipient = who.kind;
  renderChip();
  renderCheckIn();
  renderEntrySessionBar();
  renderNeedsLine();
  // The hired assistant's setup notices describe it, not a workspace agent.
  if (!who.personal) return;
  // Home says these in the banner under the header. A page without that banner
  // says them here, above the composer, so they are never said twice.
  if (els.todayBanner) return;
  if (view.paused) {
    setStatus('Paused proactively. Direct questions still use the same confirmation gates.');
  } else if (view.needsHQ && els.status) {
    els.status.replaceChildren(`${view.name} needs a home base before you can work together. `);
    const link = document.createElement('a');
    link.href = '/?quest=build-hq';
    link.textContent = 'Build Personal HQ';
    els.status.append(link);
  }
}

function renderChip() {
  const els = state.els;
  if (!els?.chips || !els.folderChip) return;
  const chip = assistantChipView({
    // Folder context belongs to the hired assistant's conversation only.
    available: state.view.available && recipientChromeView(identity()).attachments,
    folderBusy: state.folderBusy
  });
  els.chips.hidden = !chip.visible;
  els.folderChip.disabled = chip.disabled;
}

/** Home's folder flow says when a folder is being chosen or explored. */
function setFolderBusy(busy, source = 'legacy') {
  // The old Home offer chooser can remain open for an unrelated setup. Its
  // visibility is not an in-flight composer selection and must not lock Add.
  if (source === 'legacy' && window.PersonalAssistantFolderContext) return;
  state.folderBusy = busy === true;
  renderChip();
}

/**
 * "Explore a folder". Home runs the flow in this drawer's conversation; every
 * other page has no folder flow of its own, so it goes to Home's.
 */
function exploreFolder() {
  // The folder controller owns the review and any separate assisted choice.
  // Attaching remains only where the folder module is missing.
  const folder = window.PersonalAssistantFolder;
  if (folder && typeof folder.openFromAttach === 'function') {
    folder.openFromAttach();
    return;
  }
  if (window.PersonalAssistantFolderContext?.open) {
    window.PersonalAssistantFolderContext.open();
    return;
  }
  window.location.assign(EXPLORE_FOLDER_URL);
}

function setMenuLink(link, route) {
  if (!link) return;
  link.hidden = !route;
  if (route) link.href = route;
}

/**
 * The line under the name: the entry agent's "Commander · workspace", or the
 * hired assistant's next check-in.
 */
function renderCheckIn() {
  const els = state.els;
  if (!els?.checkIn) return;
  const who = identity();
  if (!who.personal) {
    els.checkIn.replaceChildren(who.subline);
    return;
  }
  const line = assistantCheckInLine(state.today);
  els.checkIn.replaceChildren(line.text);
  if (line.time) {
    const date = new Date(line.time);
    const time = document.createElement('time');
    time.dateTime = line.time;
    time.textContent = new Intl.DateTimeFormat(undefined, {
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit'
    }).format(date);
    time.title = date.toLocaleString();
    els.checkIn.append(time);
  }
}

/** The header's check-in line and More links, from the Today the drawer has. */
function renderHeader() {
  const els = state.els;
  if (!els) return;
  renderCheckIn();
  const links = assistantMoreLinks(state.today);
  setMenuLink(els.links.personal_hq, links.personal_hq);
  setMenuLink(els.links.working_agreement, links.working_agreement);
  setMenuLink(els.links.memory, links.memory);
  // Manage agents is always offered; Today may only move where it points.
  if (els.links.advanced && links.advanced) els.links.advanced.href = links.advanced;
  if (els.links.interview) els.links.interview.hidden = !links.interview;
}

/**
 * Gives the drawer the Today it should describe in its header. Home passes the
 * projection it already loaded; null means "not known yet".
 */
function setToday(today) {
  state.today = today || null;
  renderHeader();
  renderModelSetup();
}

/**
 * The hired assistant's own chrome — the "N need you" line, Add folder, Add
 * link, Watch Ori and its New/Continue strip — shows only while it is the
 * recipient; the entry agent has its session strip instead (FR17). The
 * page's "Context · …" line describes the page and stays for both (FR18).
 */
export function recipientChromeView(who, needsLine = { visible: false }) {
  const personal = who?.personal !== false;
  return {
    needsLine: personal && needsLine.visible === true,
    attachments: personal,
    personalConversation: personal,
    entrySession: !personal,
    context: true
  };
}

function renderNeedsLine(line) {
  const els = state.els;
  if (line) state.needsLine = line;
  if (!els?.needsLine) return;
  els.needsLine.hidden = !recipientChromeView(identity(), state.needsLine).needsLine;
  if (els.needsLineText) els.needsLineText.textContent = state.needsLine.text;
  // A hired agent's report is drawn in full under the line, with its actions,
  // while the hired assistant is the one the drawer speaks for.
  const reports = document.getElementById('personalAssistantNeedsReports');
  if (reports) {
    const personal = recipientChromeView(identity(), { visible: true }).needsLine;
    mountFirstLookReports(reports, personal ? state.today?.needs_you?.items : [], {
      onDone: () => void readTodayForThisPage()
    });
  }
}

let todayRead = 0;

/**
 * A page other than Home has no Today of its own, so the drawer reads it when
 * it opens: for the header's check-in line and More links, and for the one
 * line that says how much needs the user. Home gives the drawer its Today
 * through setToday and never comes here.
 */
async function readTodayForThisPage() {
  if (!state.els?.needsLine) return;
  const read = ++todayRead;
  try {
    const response = await fetch(TODAY_ENDPOINT, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`today ${response.status}`);
    const today = (await response.json())?.today || null;
    if (read !== todayRead) return;
    setToday(today);
    renderNeedsLine(assistantNeedsLine(today));
  } catch (_) {
    if (read !== todayRead) return;
    setToday(null);
    renderNeedsLine(assistantNeedsLine(null, { failed: true }));
  }
}

function moveSharedWorkActivity() {
  // Compatibility name: markup permanently owns this node from initial render.
  // Never reparent on relationship refresh or put confirmations in Help.
  const activity = document.getElementById('homeAssistantThinkingModal');
  if (activity && state.els?.activityMount) activity.hidden = false;
}

function applyPersonalAssistant(personalAssistant) {
  state.relationshipSequence += 1;
  state.personalAssistant = personalAssistant || null;
  state.view = personalAssistantPanelView(personalAssistant);
  // The recipient resolver needs the hired assistant's identity and its
  // Personal HQ id (FR5 is decided by that id, never by a name).
  recipients()?.setPersonal?.({
    name: state.view.name,
    available: state.view.available,
    state: state.view.state,
    appearance: personalAssistant?.appearance || null,
    // Unknown when the status could not be read: the last known HQ stands.
    hqWorkspaceId: personalAssistant ? personalAssistant.hq_workspace_id || '' : undefined
  });
  if (window.OriGuide?.setHelpOnly) {
    window.OriGuide.setHelpOnly({
      available: state.view.available,
      assistantName: state.view.name,
      needsHQ: state.view.needsHQ,
      state: state.view.known ? state.view.state : 'unavailable'
    });
  }
  renderIdentity();
  settleHop();
  moveSharedWorkActivity();
  if (state.view.available && window.OriAskRouting?.setPersonalAssistantIdentity) {
    window.OriAskRouting.setPersonalAssistantIdentity(state.view.name);
  }
  try {
    document.dispatchEvent(
      new CustomEvent('personal-assistant:status', {
        detail: { personalAssistant: state.personalAssistant, view: state.view }
      })
    );
  } catch (_) {
    // Status events are a local coordination seam, never a requirement to render.
  }
  return state.view;
}

// Choose a model without leaving the page. Once one is saved, this drawer and
// Home's banner read it again; the header's model follows systemModel:changed.
function chooseModel() {
  return openChooseModelDialog({ assistantName: state.view.name, onSaved: rereadModel });
}

function rereadModel() {
  return Promise.all([refresh(), window.PersonalAssistantToday?.refresh?.()]);
}

async function refresh() {
  const sequence = ++state.relationshipSequence;
  try {
    const response = await fetch(STATUS_ENDPOINT, { headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(`status ${response.status}`);
    const payload = await response.json();
    if (sequence !== state.relationshipSequence) return state.view;
    return applyPersonalAssistant(payload?.personal_assistant || null);
  } catch (_) {
    if (sequence !== state.relationshipSequence) return state.view;
    // A failed refresh is not authority to keep accepting work as a cached identity.
    // Drafts and submitted activity remain owned by this host.
    applyPersonalAssistant(null);
    setStatus(
      'Personal assistant status is unavailable. Retry assistant status from Help. Nothing was sent.'
    );
    return state.view;
  }
}

function closeMoreMenu() {
  if (state.els?.more?.open) state.els.more.open = false;
}

// The drawer steps aside for one Map placement and comes back as it was. This is
// not close(): the open preference, recipient, conversation and live review stay,
// and nothing that listens for a real close (or a real open) is told.
function suspend() {
  if (!state.open || !state.els || state.suspended) return false;
  const scroll = document.getElementById('personalAssistantScroll');
  state.suspended = {
    scrollTop: scroll?.scrollTop || 0,
    focus: state.els.panel.contains(document.activeElement) ? document.activeElement : null
  };
  state.open = false;
  state.draft = state.els.input.value;
  saveTabValue(PANEL_DRAFT_KEY, state.draft);
  closeMoreMenu();
  state.recipientMenu?.close?.();
  state.conversationMenu?.close?.();
  state.attachMenu?.close?.();
  window.PersonalAssistantFolderContext?.close?.();
  window.PersonalAssistantTranscript?.closed?.();
  state.els.panel.hidden = true;
  state.els.launcher.setAttribute('aria-expanded', 'false');
  return true;
}

/**
 * Ends a suspension. `reveal` shows the same drawer again; otherwise it becomes
 * an ordinary closed drawer, for work that finished while the user was on the Map.
 */
function resume({ reveal = true, restoreFocus = false } = {}) {
  const held = state.suspended;
  if (!held || !state.els) return false;
  state.suspended = null;
  if (!reveal) {
    state.lastTrigger = null;
    try {
      document.dispatchEvent(new CustomEvent('personal-assistant:closed'));
    } catch (_) {
      // Listeners only act on what the drawer no longer covers; none is required.
    }
    return true;
  }
  state.open = true;
  renderIdentity();
  syncPanelViewport();
  state.els.panel.hidden = false;
  state.els.launcher.setAttribute('aria-expanded', 'true');
  state.els.input.value = state.draft;
  syncComposerHeight();
  window.PersonalAssistantTranscript?.resumed?.();
  const scroll = document.getElementById('personalAssistantScroll');
  if (scroll) scroll.scrollTop = held.scrollTop;
  if (restoreFocus) {
    if (held.focus?.isConnected && held.focus.getClientRects().length > 0)
      held.focus.focus({ preventScroll: true });
    else focusOnOpen();
  }
  return true;
}

let creationStatus = null;
export const creationTransition = createCreationTransition({
  panel: () => ({ suspend, resume }),
  status: () => {
    if (!creationStatus && typeof document !== 'undefined')
      creationStatus = createCreationStatusSurface(document);
    return creationStatus;
  }
});
if (typeof window !== 'undefined') window.OriCreationTransition = creationTransition;

function close(options = {}) {
  if (state.suspended && state.els) {
    // Someone is leaving for good while the drawer is stepped aside (a
    // navigation that asked for it closed). Honour that as a real close.
    state.suspended = null;
    state.draft = state.els.input.value;
    state.lastTrigger = null;
    saveTabValue(PANEL_OPEN_KEY, '');
    saveTabValue(PANEL_DRAFT_KEY, state.draft);
    try {
      document.dispatchEvent(new CustomEvent('personal-assistant:closed'));
    } catch (_) {
      // Listeners only act on what the drawer no longer covers; none is required.
    }
    return;
  }
  if (!state.open || !state.els) return;
  state.open = false;
  state.todayRequested = false;
  state.draft = state.els.input.value;
  saveTabValue(PANEL_OPEN_KEY, '');
  saveTabValue(PANEL_DRAFT_KEY, state.draft);
  closeMoreMenu();
  window.PersonalAssistantFolderContext?.close?.();
  window.PersonalAssistantTranscript?.closed?.();
  state.els.panel.hidden = true;
  state.els.launcher.setAttribute('aria-expanded', 'false');
  // A one-time action such as Quick setup can disappear while the drawer is open.
  const trigger = state.lastTrigger?.hidden ? state.els.launcher : state.lastTrigger;
  state.lastTrigger = null;
  if (options?.restoreFocus !== false) restoreAssistantPanelFocus(trigger, document);
  try {
    document.dispatchEvent(new CustomEvent('personal-assistant:closed'));
  } catch (_) {
    // Listeners only act on what the drawer no longer covers; none is required.
  }
}

/** The first control in the drawer, in reading order, that can take focus. */
function firstControl() {
  const candidates = state.els.panel.querySelectorAll(
    'a[href], button:not([disabled]), summary, input:not([disabled]), textarea:not([disabled]), select:not([disabled])'
  );
  return Array.from(candidates).find(el => el.getClientRects().length > 0) || null;
}

function focusOnOpen() {
  if (assistantOpenFocusTarget({ available: identity().available }) === 'composer')
    state.els.input.focus();
  else firstControl()?.focus();
}

/**
 * Opens the drawer. There is one view, so there is nothing to select; a caller
 * that is about to put focus somewhere of its own passes `{ focus: false }`.
 */
function open(trigger, options = {}) {
  if (!state.els || (!identity().openable && options.workActivity !== true)) return false;
  // Nothing opens itself over a placement or its result. A person asking for the
  // conversation is honoured, and leaves placement through its owner first.
  if (options.unsolicited === true && creationTransition.blocksReveal()) return false;
  if (!creationTransition.isReopening() && (state.suspended || creationTransition.blocksReveal())) {
    creationTransition.requestOpen();
    if (state.open) {
      saveTabValue(PANEL_OPEN_KEY, '1');
      if (options.focus !== false) focusOnOpen();
      return true;
    }
  }
  state.workActivityOnly = options.workActivity === true;
  if (window.OriGuide?.close) window.OriGuide.close({ restoreFocus: false });
  renderIdentity();
  moveSharedWorkActivity();
  syncPanelViewport();
  // A caller may open a drawer that is already open; that is not an opening.
  const reopened = state.open;
  state.open = true;
  markPlanSeen();
  renderWelcomeIndicator();
  saveTabValue(PANEL_OPEN_KEY, '1');
  state.lastTrigger = trigger || document.activeElement;
  state.els.panel.hidden = false;
  state.els.launcher.setAttribute('aria-expanded', 'true');
  state.els.input.value = state.draft;
  syncComposerHeight();
  if (options.focus !== false) focusOnOpen();
  // Rename/pause/repair changes are server-owned. Refresh on every open rather
  // than trusting the hire-time name or local storage. The workspace's
  // Commander can change on the Roles view, so it is read again too.
  void refresh();
  void recipients()?.refresh?.();
  // A source-owned review returning from Map already retains its exact live
  // conversation. Rehydrating the entry here would replace that editor.
  if (options.preserveConversation !== true) void hydrateEntryConversation({ force: true });
  void refreshWorkspaceContext();
  void readTodayForThisPage();
  try {
    document.dispatchEvent(new CustomEvent('personal-assistant:opened', { detail: { reopened } }));
  } catch (_) {
    // Listeners only tidy their own surface; none is required to open.
  }
  return true;
}

export function suggestedReplyDraft({
  current = '',
  text = '',
  maxLength = 2000,
  available,
  pending,
  busy,
  loading,
  folderPending
} = {}) {
  const draft = String(current);
  const suggestion = String(text);
  if (!available)
    return {
      draft,
      accepted: false,
      notice: 'The assistant is unavailable. Your draft is unchanged.'
    };
  if (pending || busy || loading || folderPending)
    return {
      draft,
      accepted: false,
      notice:
        'Wait for the current reply, folder selection or conversation to finish. Your draft is unchanged.'
    };
  if (draft !== '')
    return {
      draft,
      accepted: false,
      notice: 'Send or clear your draft before using a suggestion. Your text is unchanged.'
    };
  if (!suggestion.trim() || suggestion.length > maxLength)
    return {
      draft,
      accepted: false,
      notice:
        'This suggestion does not fit the composer. Write your question directly; nothing was inserted.'
    };
  return {
    draft: suggestion,
    accepted: true,
    notice: 'Review, then Send. Nothing has been transmitted.'
  };
}

// A contextual shortcut never appends or sends. Ideas may replace only
// the exact draft the person explicitly agreed to replace.
function suggestReply(text, confirmedDraft) {
  if (!state.els?.input || !state.open) return false;
  const result = suggestedReplyDraft({
    current: state.els.input.value === confirmedDraft ? '' : state.els.input.value,
    text,
    maxLength: state.els.input.maxLength > 0 ? state.els.input.maxLength : 2000,
    available: identity().available,
    pending: state.pending,
    busy: window.OriAskRouting?.getState?.().busy === true,
    loading: window.PersonalAssistantConversation?.isLoading?.() === true,
    folderPending: window.PersonalAssistantFolderContext?.isPending?.() === true
  });
  if (result.accepted) {
    state.draft = result.draft;
    state.els.input.value = result.draft;
    state.els.input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  state.els.input.focus();
  state.suggestionNotice = result.notice;
  setStatus(result.notice);
  return result.accepted;
}

function renderLegacyHandoff() {
  const els = state.els;
  if (!els?.legacyHandoff) return;
  els.legacyHandoff.hidden = !state.legacyHandoff;
  if (els.legacyText) els.legacyText.textContent = state.legacyHandoff?.text || '';
}

function dismissLegacyHandoff() {
  if (!state.legacyHandoff) return false;
  let cleared = false;
  try {
    cleared = clearLegacyAssistantHandoff(window.sessionStorage, state.legacyHandoff.original);
  } catch (_) {
    /* Disabled storage. */
  }
  if (!cleared) {
    setStatus(
      'The saved request could not be cleared from this tab. It is kept for recovery; nothing was sent.'
    );
    return false;
  }
  state.legacyHandoff = null;
  renderLegacyHandoff();
  return true;
}

function recoverLegacyHandoff() {
  if (!state.legacyHandoff || !suggestReply(state.legacyHandoff.text)) return false;
  // Safe acceptance is an editable, unsent draft, never execution approval.
  return dismissLegacyHandoff();
}

function prefill(text) {
  if (!identity().available) return false;
  if (!open(state.els?.launcher)) return false;
  const bounded = boundedAssistantHandoff(text);
  state.draft = bounded;
  state.els.input.value = bounded;
  state.els.input.dispatchEvent(new Event('input', { bubbles: true }));
  state.els.input.focus();
  setStatus(`Review this request, then press Send to confirm it goes to ${identity().name}.`);
  return true;
}

let replyWatch = null;

/**
 * Replaces the "still replying" status once the reply is in, so the line does
 * not keep describing a wait that is over.
 */
function announceWhenReplyArrives() {
  if (replyWatch) return;
  replyWatch = window.setInterval(() => {
    if (window.OriAskRouting?.getState?.().busy === true) return;
    window.clearInterval(replyWatch);
    replyWatch = null;
    if (String(state.els?.input?.value || '').trim()) {
      setStatus('The reply is in. Send your message when you are ready.');
    }
  }, 400);
}

/** The attached folder's own placeholder, or '' for the assistant's default. */
function setComposerPlaceholder(text) {
  const next = String(text || '');
  if (state.folderPlaceholder === next) return;
  state.folderPlaceholder = next;
  renderIdentity();
}

/**
 * Takes a restored message back out of the composer when it is sent again
 * (Retry). Text the user typed or changed since is never cleared.
 */
function takeDraft(text) {
  if (!state.els?.input || state.els.input.value.trim() !== String(text || '').trim()) return false;
  state.draft = '';
  state.els.input.value = '';
  state.els.input.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
}

/** Puts a message that was not sent back in the composer. */
function restoreDraft(text) {
  if (!state.els?.input) return false;
  const next = restoredDraft(state.els.input.value, text);
  state.draft = next;
  state.els.input.value = next;
  state.els.input.dispatchEvent(new Event('input', { bubbles: true }));
  return next === String(text || '');
}

async function refreshWorkspaceContext() {
  if (!state.els?.workspaceContext || !state.open) return;
  const sequence = ++state.workspaceSequence;
  // One line at the start of the attach row: a long label is cut short there,
  // and its tooltip holds the whole of it.
  const say = text => {
    state.els.workspaceContext.textContent = text;
    state.els.workspaceContext.title = text;
  };
  const recipient = recipients()?.current?.();
  if (recipient?.kind === RECIPIENT_WORKSPACE_ENTRY && recipient.available) {
    // Lead chat is scoped by its workspace/session, not by whether a personal
    // assistant has been hired. Do not show that other recipient's context error.
    say('Context · ' + (recipient.workspaceName || 'This workspace'));
    return;
  }
  say('Checking workspace context…');
  try {
    const response = await fetch('/api/home-assistant/context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ context: routeContext() })
    });
    if (!response.ok) throw new Error('Context unavailable');
    const data = await response.json();
    if (sequence !== state.workspaceSequence) return;
    say('Context · ' + workspaceContextLabel(data));
  } catch (_) {
    if (sequence === state.workspaceSequence)
      say('Workspace context unavailable · refresh or choose an app-wide page');
  }
}

function routeContext() {
  return collectCurrentWorkspaceContext();
}

/**
 * What a send addressed to the workspace's entry agent carries to the work
 * controller: who it is, and the session the drawer is already in with it.
 * The hired assistant's sends carry no recipient and keep their own path.
 */
export function entryAgentSendRecipient(recipient, sessionId) {
  if (recipient?.kind !== RECIPIENT_WORKSPACE_ENTRY || !recipient.available) return null;
  return {
    kind: RECIPIENT_WORKSPACE_ENTRY,
    name: recipient.name,
    workspaceId: recipient.workspaceId,
    workspaceName: recipient.workspaceName,
    appearance: recipient.appearance || null,
    sessionId: String(sessionId || '')
  };
}

/** Brief mode for this tab now: the Home manager's one offered song, or off. */
function currentBriefMode() {
  return briefModeView({
    recipient: recipients()?.current?.(),
    offers: window.PersonalAssistantHomeOffer?.state?.()
  });
}

/**
 * Send in brief mode: the text becomes the card's brief and the user's message
 * in the thread. Nothing is routed, created or run.
 */
function useAsBrief(brief) {
  if (brief.action === 'none') return false;
  if (brief.action === 'tooLong') {
    setStatus(brief.message);
    return false;
  }
  const offer = window.PersonalAssistantHomeOffer;
  if (!offer?.setBrief) return false;
  offer.setBrief(brief.offerID, brief.brief);
  window.OriAskRouting?.appendMessage?.('user', brief.brief);
  clearComposer();
  setStatus('');
  offer.announce?.(`Brief saved: ${brief.brief}`);
  return true;
}

/** Empties the composer after it was used for something other than a turn. */
function clearComposer() {
  state.draft = '';
  state.els.input.value = '';
  syncComposerHeight();
  saveTabValue(PANEL_DRAFT_KEY, '');
}

/**
 * /clear: New conversation, typed. The thread, its folder and its link leave
 * the drawer and nothing is sent. The conversation itself is kept: Continue…
 * reopens the hired assistant's, and an entry agent's stays in Sessions.
 */
function clearConversation(who) {
  if (window.OriAskRouting?.getState?.().busy === true) {
    setStatus(`${who.name} is still replying. Clear when the reply arrives.`);
    return false;
  }
  // New is disabled when there is nothing to leave; read it fresh.
  let fresh;
  if (who.personal) {
    window.PersonalAssistantConversation?.refresh?.();
    fresh = state.els.conversationNew;
  } else {
    renderEntrySessionBar();
    fresh = state.els.entrySessionNew;
  }
  if (fresh?.disabled) {
    clearComposer();
    setStatus(localTalk()?.clear() ? '' : 'Nothing to clear.');
    return true;
  }
  // Capture the verified notice before New retires the local attachment and
  // return slot. It does not close the setup in the other owner.
  const clearedStatus = clearedConversationStatus(
    window.PersonalAssistantFolderContext?.current?.()
  );
  const cleared = who.personal
    ? window.PersonalAssistantConversation?.startNew?.() === true
    : startNewEntryConversation();
  if (!cleared) return false;
  clearComposer();
  setStatus(who.personal ? clearedStatus : 'Cleared. The earlier session is still in Sessions.');
  return true;
}

// A misplaced Bridge setup token must not become a tab draft or a chat turn.
function rejectBridgeSecret(text) {
  if (
    !/aHR0cHM6Ly9(?:icmlkZ2Uuc2ltcGxlZmluLm9yZy9|iZXRhLWJyaWRnZS5zaW1wbGVmaW4ub3JnL)|(?:beta-)?bridge\.simplefin\.org\/simplefin(?:\/claim\/|\b)/i.test(
      text.replace(/\s/g, '')
    )
  )
    return false;
  clearComposer();
  setStatus('Nothing sent. Use the private SimpleFIN setup in Overview → Sources & privacy.');
  return true;
}

async function submit(event) {
  event?.preventDefault();
  moveSharedWorkActivity();
  const who = identity();
  const entry = entryAgentSendRecipient(recipients()?.current?.(), recipients()?.sessionId?.());
  const composerDraft = String(state.els?.input?.value || '');
  const typed = composerDraft.trim();
  if (rejectBridgeSecret(typed)) return false;
  if (composerCommand(typed) === 'clear') return clearConversation(who);
  // An answer to a question asked on this device stays on it.
  const kept = Boolean(typed) && localTalk()?.take(typed);
  if (kept) {
    setStatus(kept === true ? '' : kept);
    if (kept === true) clearComposer();
    return kept === true;
  }
  if (typed && WORKSPACE_PAGE_PATH.test(window.location.pathname)) {
    const unavailable = () =>
      setStatus(
        'Nothing sent. Open Overview and check your manager, design and unlocked Vault to ask privately.'
      );
    const choose = ask => {
      const scope = recordScope();
      setStatus('Is this about private records? Nothing sent. ');
      const option = (label, fn) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.recordChoice = '';
        button.className = 'modern-btn modern-btn-secondary';
        button.textContent = label;
        button.onclick = () => {
          if (!button.isConnected) return;
          setStatus('');
          if (recordScope() !== scope || state.els.input.value) return unavailable();
          fn();
        };
        state.els.status.append(button);
      };
      option('Ask privately', ask);
      option('Send as ordinary chat', () => {
        void deliver({ who, entry, text: typed, composerDraft, typed, chatOnly: true });
      });
    };
    if (routeRecordTurn(typed, routeContext(), entry, choose, unavailable)) {
      clearComposer();
      return true;
    }
  }
  // A reply to a Home's manager offering one song is that song's brief: it is
  // never routed, so no session is created and no turn runs.
  const brief = briefSend(currentBriefMode(), composerDraft);
  if (brief.action !== 'turn') return useAsBrief(brief);
  // An empty Send explores an attached folder or link only in the hired
  // assistant's conversation; neither is attached to a workspace agent's turn.
  const text = assistantSendText({
    draft: composerDraft,
    personal: who.personal,
    hasFolder: window.PersonalAssistantFolderContext?.hasFolder?.(),
    folderDefault: window.PersonalAssistantFolderContext?.emptySend?.()?.text,
    linkDefault: window.PersonalAssistantLink?.hasLink?.()
      ? window.PersonalAssistantLink.sendText()
      : ''
  });
  if (who.personal && window.PersonalAssistantConversation?.isLoading?.()) {
    setStatus('Wait for the conversation to open before sending. Your draft is kept.');
    return false;
  }
  if (who.personal && window.PersonalAssistantLink?.isPending?.()) {
    setStatus('Wait for the link to be checked before sending. Your message is kept here.');
    return false;
  }
  if (who.personal && window.PersonalAssistantFolderContext?.isPending?.()) {
    setStatus('Wait for the local folder preview before sending. Your message is kept here.');
    return false;
  }
  return deliver({ who, entry, text, composerDraft, typed });
}

/**
 * An entry agent's offer, pressed: its prepared message goes out as the
 * owner's next message through the same path as Send (keep-reply-as-note
 * FR36). The message box keeps whatever the owner typed there (FR37).
 * Resolves true once the message was handed to the work controller.
 */
async function sendPrepared(text) {
  const message = String(text || '').trim();
  const who = identity();
  const entry = entryAgentSendRecipient(recipients()?.current?.(), recipients()?.sessionId?.());
  if (!message || who.personal || !entry) return false;
  moveSharedWorkActivity();
  return deliver({
    who,
    entry,
    text: message,
    composerDraft: message,
    typed: message,
    prepared: true
  });
}

// The owner's own words from a question card, sent as if from the message box:
// the same checks for private records apply.
function sendTyped(text) {
  const { input } = state.els || {};
  if (!input || !identity().available) return false;
  if (input.value.trim() && input.value.trim() !== text) {
    setStatus('Send or clear the message you are writing first.');
    return false;
  }
  input.value = text;
  return submit();
}

async function deliver({
  who,
  entry,
  text,
  composerDraft,
  typed,
  prepared = false,
  chatOnly = false
}) {
  // While a reply is in flight the text stays in the box: sending it now would
  // start a second turn before the first one has a conversation to join.
  const busy = window.OriAskRouting?.getState?.().busy === true;
  if (busy && text) {
    setStatus(
      prepared
        ? `${who.name} is still replying. Press it again when the reply arrives.`
        : `${who.name} is still replying. Your message is kept here; send it when the reply arrives.`
    );
    if (!prepared) announceWhenReplyArrives();
    return false;
  }
  if (!canSubmitAssistantWork({ available: who.available, pending: state.pending, busy, text })) {
    return false;
  }
  if (!who.personal && !entry) return false;
  // A starter is a local request for a review. It never calls a model,
  // borrows an attachment or runs from another agent's prepared turn.
  const idea = who.personal && !prepared && !chatOnly && window.OriAssistantIdeas?.request(typed);
  if (idea) {
    if (idea.notice) {
      state.suggestionNotice = idea.notice;
      setStatus(idea.notice);
      return false;
    }
    clearComposer();
    setStatus('');
    idea.present();
    window.PersonalAssistantConversation?.refresh?.();
    return true;
  }
  const search = !prepared && fileQuestion(typed);
  if (search && document.getElementById('searchPaletteFiles')) {
    if (
      who.personal &&
      (window.PersonalAssistantFolderContext?.hasFolder?.() ||
        window.PersonalAssistantLink?.hasLink?.())
    ) {
      setStatus('Remove the attachment to search filenames. Nothing was sent.');
      return false;
    }
    const target = who.personal
      ? { kind: 'hq', session: window.PersonalAssistantConversation?.currentId?.() || '' }
      : {
          kind: 'manager',
          workspace: entry.workspaceId,
          agent: entry.name,
          session: entry.sessionId
        };
    reviewFileQuestion(target, search);
    clearComposer();
    return true;
  }
  if (!window.OriAskRouting || typeof window.OriAskRouting.submit !== 'function') {
    setStatus('The work controller is unavailable on this page. Nothing was submitted.');
    return false;
  }
  const directions = !prepared && who.personal && organizationDirections(typed);
  if (directions) {
    window.PersonalAssistantTranscript?.send?.();
    window.OriAskRouting.appendMessage('user', typed);
    window.OriAskRouting.appendMessage('assistant', directions);
    clearComposer();
    return true;
  }
  if (
    !prepared &&
    !chatOnly &&
    !window.PersonalAssistantFolderContext?.hasFolder?.() &&
    !window.PersonalAssistantLink?.hasLink?.()
  ) {
    const session = window.PersonalAssistantConversation?.currentId?.();
    const design = routeDesignTurn(typed, routeContext(), entry, who, () => {
      const current = entryAgentSendRecipient(
        recipients()?.current?.(),
        recipients()?.sessionId?.()
      );
      if (
        current?.sessionId !== entry?.sessionId ||
        current?.name !== entry?.name ||
        current?.workspaceId !== entry?.workspaceId ||
        session !== window.PersonalAssistantConversation?.currentId?.() ||
        window.PersonalAssistantFolderContext?.hasFolder?.() ||
        window.PersonalAssistantLink?.hasLink?.()
      ) {
        setStatus('The conversation changed. Send your message again to keep chatting.');
        return false;
      }
      return deliver({
        who: identity(),
        entry: current,
        text,
        composerDraft,
        typed,
        chatOnly: true
      });
    });
    if (design === 'pending') {
      setStatus('Wait for the current design choice. Your message is still here.');
      return false;
    }
    if (design) {
      clearComposer();
      return true;
    }
  }
  // Inspect the next-message choice before routing, without changing the
  // draft or allowing a second Send/recipient switch during this bounded read.
  state.pending = true;
  state.els.send.disabled = true;
  await window.PersonalAssistantModel?.beforeSend?.();
  // Attribution is per turn: a workspace agent's turn never carries the hired
  // assistant's name, and the hired assistant's never carries the agent's.
  window.OriAskRouting.setRecipient?.(entry || { kind: 'personal' });
  if (who.personal && window.OriAskRouting.setPersonalAssistantIdentity) {
    window.OriAskRouting.setPersonalAssistantIdentity(state.view.name);
  }
  window.PersonalAssistantTranscript?.send?.();
  state.pending = true;
  // Disabling a focused button drops focus to the page at once, even when it is
  // enabled again a moment later. Remember it, so Send from the keyboard does
  // not lose the user's place in the drawer.
  const sendHadFocus = document.activeElement === state.els.send;
  state.els.send.disabled = true;
  const sentStatus = `Sent to ${who.name}.`;
  setStatus(sentStatus);
  const operation = Promise.resolve(
    window.OriAskRouting.submit(text, {
      composerDraft,
      routeContext: routeContext(),
      openThinkingModal: false,
      ...(entry ? { recipient: entry } : {})
    })
  );
  if (!prepared && !chatOnly) clearComposer();
  // Planning can intentionally remain pending while the user reviews a choice;
  // the existing work controller owns that lifecycle. Release only this
  // composer's duplicate-submit guard after delegation has been accepted.
  state.pending = false;
  state.els.send.disabled = false;
  if (sendHadFocus && state.els.panel?.hidden !== true) state.els.send.focus();
  operation.then(
    () => {
      window.PersonalAssistantModel?.afterSend?.();
      // Keep recovery/busy notices produced since Send; only clear our receipt.
      if (state.els?.status?.textContent === sentStatus) setStatus('');
    },
    () => {
      window.PersonalAssistantModel?.afterSend?.();
      setStatus('The request could not be routed. Nothing ran without confirmation.');
    }
  );
  try {
    document.dispatchEvent(new CustomEvent('personal-assistant:sent'));
  } catch (_) {
    // Listeners only tidy their own surface; none is required to send.
  }
  return true;
}

// The named recipient can wrap beyond the one-line launcher's 88px budget.
// Measure only the fixed launcher, never the open conversation panel.
export function launcherBottomClearance(viewportHeight, rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return 88;
  return Math.max(88, Math.ceil(viewportHeight - rect.top + 12));
}

function syncLauncherClearance() {
  const launcher = state.els?.launcher;
  if (!launcher) return;
  const clearance = launcherBottomClearance(window.innerHeight, launcher.getBoundingClientRect());
  const value = `${clearance}px`;
  if (document.documentElement.style.getPropertyValue('--ori-launcher-clearance-y') !== value) {
    document.documentElement.style.setProperty('--ori-launcher-clearance-y', value);
  }
}

export function assistantFocusNeedsScroll(viewport, target) {
  return Boolean(
    viewport && target && (target.top < viewport.top || target.bottom > viewport.bottom)
  );
}

function revealFocusedControl() {
  const scroll = document.getElementById('personalAssistantScroll');
  const active = document.activeElement;
  if (
    !state.open ||
    !active ||
    !scroll?.contains(active) ||
    !active.closest(
      '[data-folder-discussion], [data-folder-event-id], #personalAssistantFolderOffer, #personalAssistantFolderDiscussionChooser, #personalAssistantFolderSetupChoices, .personal-assistant-message__setup, #personalAssistantSecondBrain'
    )
  )
    return;
  if (window.PersonalAssistantTranscript) {
    // Resize recovery must not replace the owner's pre-mutation reading anchor.
    if (!window.PersonalAssistantTranscript.isSettled()) {
      requestAnimationFrame(revealFocusedControl);
      return;
    }
    window.PersonalAssistantTranscript.revealControl(active);
    return;
  }
  const viewport = scroll.getBoundingClientRect();
  const target = active.getBoundingClientRect();
  if (!assistantFocusNeedsScroll(viewport, target)) return;
  // Move only our scroll container. Native scrollIntoView may leave a few
  // clipped pixels under the pinned footer, or scroll outer page ancestors.
  const scale = viewport.height / scroll.offsetHeight || 1;
  const offset =
    target.top < viewport.top ? target.top - viewport.top - 1 : target.bottom - viewport.bottom + 1;
  scroll.scrollTop += offset / scale;
}

function init() {
  const panel = document.getElementById('personalAssistantPanel');
  const launcher = document.getElementById('personalAssistantLauncher');
  if (!panel || !launcher) return;
  // Appearance already reaches the recipient; the shared renderer also needs
  // the catalog entry. Repaint chrome only, without touching conversation/focus.
  window.CharacterCatalog?.onChange?.(() => renderIdentity());
  window.CharacterCatalog?.load?.();
  state.els = {
    root: document.getElementById('oriGuideRoot'),
    panel,
    launcher,
    launcherName: document.getElementById('personalAssistantLauncherName'),
    launcherRole: document.getElementById('personalAssistantLauncherRole'),
    launcherPlan: document.getElementById('personalAssistantLauncherPlan'),
    name: document.getElementById('personalAssistantPanelName'),
    recipientButton: document.getElementById('personalAssistantRecipientButton'),
    recipientMenu: document.getElementById('personalAssistantRecipientMenu'),
    conversationMenu: document.getElementById('personalAssistantConversationMenu'),
    conversationItems: document.getElementById('personalAssistantConversationItems'),
    conversationTitle: document.getElementById('personalAssistantConversationTitle'),
    conversationNew: document.getElementById('personalAssistantConversationNew'),
    conversationContinue: document.getElementById('personalAssistantConversationContinue'),
    entrySessionTitle: document.getElementById('personalAssistantEntrySessionTitle'),
    entrySessionNew: document.getElementById('personalAssistantEntrySessionNew'),
    attachMenu: document.getElementById('personalAssistantAttachMenu'),
    attachItems: document.getElementById('personalAssistantAttachItems'),
    launcherAvatar: document.getElementById('personalAssistantLauncherAvatar'),
    panelAvatar: document.getElementById('personalAssistantPanelAvatar'),
    title: document.getElementById('personalAssistantPanelTitle'),
    checkIn: document.getElementById('personalAssistantCheckIn'),
    more: document.getElementById('personalAssistantMore'),
    close: document.getElementById('personalAssistantClose'),
    resize: document.getElementById('personalAssistantResize'),
    expand: document.getElementById('personalAssistantExpand'),
    form: document.getElementById('personalAssistantForm'),
    input: document.getElementById('personalAssistantInput'),
    inputLabel: document.querySelector('label[for="personalAssistantInput"]'),
    send: document.getElementById('personalAssistantSend'),
    status: document.getElementById('personalAssistantPanelStatus'),
    unread: document.getElementById('personalAssistantUnread'),
    welcome: document.getElementById('personalAssistantWelcome'),
    welcomeLabel: document.getElementById('personalAssistantWelcomeLabel'),
    openWelcome: document.getElementById('personalAssistantOpenWelcome'),
    modelSetup: document.getElementById('personalAssistantModelSetup'),
    modelSetupText: document.getElementById('personalAssistantModelSetupText'),
    workspaceContext: document.getElementById('personalAssistantWorkspaceContext'),
    legacyHandoff: document.getElementById('personalAssistantRecoveredHandoff'),
    legacyText: document.getElementById('personalAssistantRecoveredHandoffText'),
    chips: document.getElementById('personalAssistantChips'),
    folderChip: document.getElementById('personalAssistantFolderChip'),
    activityMount: document.getElementById('personalAssistantActivityMount'),
    // Present on Home only, where it carries the paused and Build HQ messages.
    todayBanner: document.getElementById('personalAssistantTodayBanner'),
    // Present on every other page: how much needs the user, linking to Home.
    needsLine: document.getElementById('personalAssistantNeedsLine'),
    needsLineText: document.getElementById('personalAssistantNeedsLineText'),
    links: {
      personal_hq: document.getElementById('personalAssistantTodayHQ'),
      working_agreement: document.getElementById('personalAssistantTodayAgreement'),
      memory: document.getElementById('personalAssistantTodayMemory'),
      advanced: document.getElementById('personalAssistantTodayAdvanced'),
      interview: document.getElementById('personalAssistantTodayInterview')
    }
  };
  // Only consume a presentation when the fixed launcher is on screen (not
  // while the drawer is open or another workspace is publishing a report).
  if (typeof IntersectionObserver !== 'undefined') {
    new IntersectionObserver(([entry]) => {
      launcherInView = entry.isIntersecting && entry.intersectionRatio > 0;
      refreshQuestionCue();
    }).observe(launcher);
  }
  document.addEventListener('visibilitychange', refreshQuestionCue);
  document.addEventListener('visibilitychange', playHop);
  // A hire lands on Home. Any other page, or a reload, is a later visit.
  hop.owed = Boolean(state.els.todayBanner) && hopWaiting(tabStorage());
  dropHop(tabStorage());
  // Each one-time motion ends by its own name: the assistant face's bob ends
  // here too, sometimes as the question's starts.
  const stopBob = event => {
    const once = {
      'commander-question-bob': 'question-bob',
      'assistant-face-hop': 'assistant-face-hop'
    }[event.animationName];
    if (once) state.els.launcherAvatar.classList.remove(once);
  };
  state.els.launcherAvatar.addEventListener('animationend', stopBob);
  state.els.launcherAvatar.addEventListener('animationcancel', stopBob);
  launcher.addEventListener('click', () => {
    if (state.open) close();
    else if (launcherQuestion()) window.workspaceCommand.openFolderAgent(launcher);
    else if (waitingFolderReport() || currentWelcome()?.unread_count > 0) openUnread(launcher);
    else if (hqPlanIdentity() && !state.els.todayBanner) window.location.assign(NEEDS_YOU_URL);
    else open(launcher);
  });
  state.els.openWelcome?.addEventListener('click', event => openUnread(event.currentTarget));
  window.addEventListener(FOLDER_AGENT_CHAT_EVENT, onFolderAgentChat);
  window.addEventListener(FOLDER_PROPOSAL_EVENT, onFolderProposal);
  // A reload that had to wait for a reply in flight runs when the reply ends,
  // after the turn's own cleanup (the turn's rows are stored by then).
  document.addEventListener('personal-assistant:busy', event => {
    if (event?.detail?.busy !== false || !reportReload.deferred || !state.open) return;
    const workspaceId = reportReload.deferred;
    setTimeout(() => void syncFolderReportThread(workspaceId), 0);
  });
  // The same for a folder proposal's newest message.
  document.addEventListener('personal-assistant:busy', event => {
    if (event?.detail?.busy !== false || !proposalReload.deferred || !state.open) return;
    const id = proposalReload.deferred;
    setTimeout(() => void syncProposalThread(getProposal(id)), 0);
  });
  state.els.openWelcome?.addEventListener('blur', () => renderWelcomeIndicator());
  document.addEventListener('personal-assistant:exposure', scheduleWelcomeExposure);
  document.addEventListener('personal-assistant:opened', scheduleWelcomeExposure);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void state.leadWelcome?.refresh();
      scheduleWelcomeExposure();
      // The missing model may have been chosen in another tab meanwhile.
      if (state.personalAssistant?.availability?.model?.available === false) void rereadModel();
    }
  });
  window.addEventListener('focus', () => {
    void state.leadWelcome?.refresh();
    scheduleWelcomeExposure();
  });
  state.els.close?.addEventListener('click', close);
  document
    .getElementById('personalAssistantModelSetupButton')
    ?.addEventListener('click', () => void chooseModel());
  state.drawer = readDrawerPrefs(browserStorage());
  const resize = state.els.resize;
  resize?.addEventListener('pointerdown', startDrawerResize);
  resize?.addEventListener('pointermove', moveDrawerResize);
  resize?.addEventListener('pointerup', endDrawerResize);
  resize?.addEventListener('pointercancel', endDrawerResize);
  resize?.addEventListener('lostpointercapture', endDrawerResize);
  resize?.addEventListener('keydown', keyDrawerResize);
  state.els.expand?.addEventListener('click', toggleDrawerExpanded);
  // Closing the box ends the narrowing for good: a later plan never reopens it
  // or moves it (FR23). The event is dispatched by every real close, including
  // closing while the drawer is stepped aside.
  document.addEventListener('personal-assistant:closed', () => {
    state.hireNarrow = hireNarrowNext(state.hireNarrow, { type: 'closed' }).next;
  });
  state.els.form?.addEventListener('submit', submit);
  // A legacy work handoff is an explicit recovery offer, not a Help search.
  try {
    state.legacyHandoff = readLegacyAssistantHandoff(window.sessionStorage);
  } catch (_) {
    /* Storage access itself may throw. */
  }
  renderLegacyHandoff();
  document
    .getElementById('personalAssistantRecoverHandoff')
    ?.addEventListener('click', recoverLegacyHandoff);
  document
    .getElementById('personalAssistantDismissHandoff')
    ?.addEventListener('click', dismissLegacyHandoff);
  if (WORKSPACE_PAGE_PATH.test(window.location.pathname)) {
    state.els.input.autocomplete = 'off';
    state.els.input.spellcheck = false;
  }
  state.draft = tabValue(PANEL_DRAFT_KEY);
  if (state.draft) state.els.input.value = state.draft;
  const dismissRecordChoice = () => {
    if (state.els.status?.querySelector('[data-record-choice]')) setStatus('');
  };
  for (const event of [
    'personal-assistant:closed',
    'personal-assistant:conversation',
    'personal-assistant:entry-session',
    'personal-assistant:conversation-loading'
  ])
    document.addEventListener(event, dismissRecordChoice);
  state.els.input?.addEventListener('input', () => {
    holdFace(state.els.panelAvatar);
    dismissRecordChoice();
    if (rejectBridgeSecret(state.els.input.value)) return;
    state.draft = state.els.input.value;
    if (
      !state.draft &&
      state.suggestionNotice &&
      state.els.status?.textContent === state.suggestionNotice
    )
      setStatus('');
    saveTabValue(PANEL_DRAFT_KEY, state.draft);
    syncComposerHeight();
  });
  const pageChanged = () => {
    void refreshWorkspaceContext();
  };
  document.addEventListener('ori:workspace-context', pageChanged);
  window.addEventListener('popstate', pageChanged);
  // The recipient follows the page: the workspace's entry agent on a workspace
  // page, the hired assistant elsewhere.
  state.leadWelcome = createLeadWelcome({
    target: () => {
      const recipient = recipients()?.current?.();
      if (recipient?.kind !== RECIPIENT_WORKSPACE_ENTRY || !recipient.available) return null;
      const context = routeContext();
      if (context.surface !== 'workspace_detail') return null;
      return {
        workspaceId: recipient.workspaceId,
        name: recipient.name,
        sessionId: recipients()?.sessionId?.() || '',
        fresh: readEntrySession(recipient.workspaceId) === NEW_CONVERSATION_MARK
      };
    },
    ready: () => {
      const setup = window.SetupWizard?.getStatus?.();
      return (
        window.workspaceDetail?.initialListsLoaded === true &&
        (!window.SetupWizard || (setup && (!setup.applicable || setup.state === 'ready'))) &&
        !welcomeBlockedByModal() &&
        !creationTransition.blocksReveal()
      );
    },
    busy: () =>
      Boolean(
        switchLock() ||
        state.draft ||
        state.els?.input?.value ||
        document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]')
      ),
    changed: renderWelcomeIndicator
  });
  document.addEventListener('ori:setup-status', () => void state.leadWelcome.refresh());
  document.addEventListener('ori:workspace-goal-state', () => void state.leadWelcome.refresh());
  window.addEventListener('pagehide', event => {
    if (!event.persisted) state.leadWelcome.destroy();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) void state.leadWelcome.refresh();
  });
  document.addEventListener('personal-assistant:recipient', event => {
    const recipient = event.detail?.recipient;
    window.OriAskRouting?.setRecipient?.(recipient);
    renderIdentity();
    void refreshWorkspaceContext();
    void hydrateEntryConversation().then(() => state.leadWelcome.refresh());
  });
  document.addEventListener('personal-assistant:entry-session', renderEntrySessionBar);
  document.addEventListener('personal-assistant:conversation', event => {
    if (event.detail?.id && state.els?.status?.textContent?.startsWith(CLEARED_STATUS))
      setStatus('');
  });
  state.els.entrySessionNew?.addEventListener('click', startNewEntryConversation);
  state.recipientMenu = createRecipientMenu({
    button: state.els.recipientButton,
    menu: state.els.recipientMenu,
    doc: document,
    rows: menuRows,
    choose: chooseRecipient,
    refuse: refuseRecipient,
    avatar: row =>
      row.kind === RECIPIENT_WORKSPACE_ENTRY
        ? assistantAvatarMarkup(row.name, row.appearance)
        : assistantAvatarMarkup(state.view.name, state.personalAssistant?.appearance)
  });
  state.conversationMenu = createActionMenu({
    button: state.els.conversationMenu,
    menu: state.els.conversationItems,
    doc: document,
    items: [
      state.els.conversationNew,
      state.els.conversationContinue,
      state.els.entrySessionNew,
      state.els.checkIn
    ].filter(Boolean)
  });
  state.attachMenu = createActionMenu({
    button: state.els.attachMenu,
    menu: state.els.attachItems,
    doc: document,
    items: [
      state.els.folderChip,
      document.getElementById('personalAssistantLinkChip'),
      document.getElementById('personalAssistantExploreAttachedFolder'),
      document.getElementById('personalAssistantReviewFolderSetup')
    ].filter(Boolean)
  });
  document.addEventListener('ori:workspace-context', () => void recipients()?.refresh?.());
  window.addEventListener('popstate', () => void recipients()?.refresh?.());
  void recipients()?.refresh?.();
  window.addEventListener('beforeunload', () => {
    saveTabValue(PANEL_DRAFT_KEY, state.els.input.value);
    saveTabValue(PANEL_OPEN_KEY, state.open || state.suspended ? '1' : '');
  });
  state.els.folderChip?.addEventListener('click', exploreFolder);

  const more = state.els.more;
  more?.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !more.open) return;
    event.preventDefault();
    event.stopPropagation(); // Escape closes this menu, not the assistant drawer.
    more.open = false;
    more.querySelector('summary')?.focus();
  });
  document.addEventListener('click', event => {
    if (more?.open && !more.contains(event.target)) more.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    // Bootstrap removes `.show` before this bubbling listener runs, so the
    // event target is also part of the topmost-modal check.
    const modalOpen = Boolean(
      event.target?.closest?.('.modal, .dropdown-menu, .offcanvas') ||
      document.querySelector?.('.modal.show, .dropdown-menu.show, .offcanvas.show, dialog[open]') ||
      Array.from(document.querySelectorAll?.('[role="dialog"][aria-modal="true"]') || []).some(
        overlay =>
          overlay.getClientRects?.().length > 0 && overlay.getAttribute('aria-hidden') !== 'true'
      ) ||
      window.OriSpotlight?.isOpen?.()
    );
    if (assistantPanelShouldCloseOnKey(event.key, state.open, modalOpen)) {
      // Tab may have moved outside an open message disclosure. Escape still
      // dismisses that surface first, rather than closing the entire drawer.
      const menu = state.els.panel.querySelector('.personal-assistant-message__menu[open]');
      if (menu) {
        event.preventDefault();
        menu.open = false;
        menu.querySelector('summary')?.focus();
        return;
      }
      close();
    }
  });
  window.addEventListener('personal-assistant:status', event => {
    if (event.detail?.personalAssistant) applyPersonalAssistant(event.detail.personalAssistant);
  });
  window.addEventListener('resize', syncPanelViewport);
  window.addEventListener('resize', syncLauncherClearance);
  // Resize/reflow can leave an already-focused folder control outside the one
  // scroll viewport. Recover only this feature's keyboard position; do not
  // interfere with existing message, saved-draft or memory focus lifecycles.
  const scroll = document.getElementById('personalAssistantScroll');
  // Native Tab scrolling can race an in-flight transcript anchor. Reveal the
  // explicitly focused setup control after that anchor settles, not just on
  // resize. This never moves focus or follows background receipt updates.
  scroll?.addEventListener('focusin', () => requestAnimationFrame(revealFocusedControl));
  if (scroll && typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => requestAnimationFrame(revealFocusedControl)).observe(scroll);
  }
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(syncPanelViewport).observe(panel);
    new ResizeObserver(syncLauncherClearance).observe(launcher);
  }
  syncLauncherClearance();
  // CSS zoom changes rendered geometry without a content-box resize. Native
  // zoom uses the resize listener; this also covers app/style reflow honestly.
  if (typeof MutationObserver !== 'undefined') {
    const observer = new MutationObserver(syncPanelViewport);
    for (const root of [document.documentElement, document.body]) {
      if (root) observer.observe(root, { attributes: true, attributeFilter: ['style', 'class'] });
    }
  }
  syncPanelViewport();
  renderHeader();
  // `/?panel=today` opens the drawer on Home, `?panel=assistant` on a
  // workspace's page. Wait for the server-owned identity first; a query string
  // must not make an unhired assistant appear hired.
  const intent = assistantPanelOpenIntent(
    panelArrivalSearch,
    Boolean(state.els.todayBanner),
    window.location.pathname
  );
  // Kept after the param leaves the address bar: a module that loads later
  // (the Home manager's offer) still knows this page was arrived at this way.
  state.arrival = intent.consumes;
  const leaveWelcomeToHQ =
    !intent.requestedOpen &&
    chooserOwnsArrival(document.body?.dataset, {
      search: panelArrivalSearch,
      hash: window.location.hash
    });
  void refresh().then(() => {
    if (leaveWelcomeToHQ) return;
    if (!intent.restoreAllowed) return;
    // The unbuilt HQ is an invitation, never a reason to restore an open
    // drawer over this page. Explicit destinations still open as requested.
    if (!intent.requestedOpen && (state.view.needsHQ || tabValue(PANEL_OPEN_KEY) !== '1')) return;
    // The link asked for Today's strip, unlike an ordinary opening, which folds
    // it. Home's Today may load after this, so it reads the request from here.
    state.todayRequested = intent.revealToday;
    // A destination such as the folder guide may already have opened this
    // drawer and focused its control while identity was loading.
    if (!state.open && !open(launcher)) {
      state.todayRequested = false;
      return;
    }
    const url = new URL(window.location.href);
    if (intent.consumes && url.searchParams.get('panel') === intent.consumes) {
      url.searchParams.delete('panel');
      window.history.replaceState(null, '', url.pathname + url.search + url.hash);
    }
    if (intent.consumes === 'team-report') void openTeamReport(launcher);
  });
}

// Select through the usual switch lock before revealing the drawer. A
// pending review or a failed selection must never open someone else's chat.
export function managerHandoff(workspaceId, name, resolve, choose, show) {
  const matches = entry =>
    entry?.kind === RECIPIENT_WORKSPACE_ENTRY &&
    entry.available &&
    !entry.disabled &&
    entry.workspaceId === workspaceId &&
    entry.name === name;
  const before = resolve();
  if (!before?.options?.some(matches)) return false;
  if (!matches(before.current) && !choose(RECIPIENT_WORKSPACE_ENTRY)) return false;
  return matches(resolve()?.current) && show();
}

const api = {
  openTeamReport,
  init,
  open,
  refreshQuestionCue,
  openWelcome,
  openWorkspaceWelcome,
  // The folder agent's report in the Commander's thread (workspace chat sync).
  openFolderReport,
  // A Files folder proposal's card in the lead's thread, beside Files.
  openFolderProposal,
  openActivity: (trigger, options = {}) => {
    if (state.open) {
      if (options.focus === true) focusOnOpen();
      return true;
    }
    return open(trigger, {
      workActivity: true,
      focus: options.focus === true,
      // Only a request that also takes focus is someone asking to see it.
      unsolicited: options.focus !== true
    });
  },
  isOpen: () => state.open,
  isSuspended: () => Boolean(state.suspended),
  // HQ alone commits a folded completion preference. Shared creation callers
  // still retain their prior open preference through ordinary suspension.
  commitHQFolded: () => {
    if (!state.open) {
      resume({ reveal: false });
      saveTabValue(PANEL_OPEN_KEY, '');
    }
  },
  // The `panel` value this page load arrived with ('today', 'assistant' or '').
  arrival: () => state.arrival || '',
  arrivalSearch: () => panelArrivalSearch,
  conversationLocked: () => Boolean(switchLock()),
  // Whether this opening came from a link to what needs the user
  // (`/?panel=today`), so Home's Today opens its strip.
  todayRequested: () => state.open && state.todayRequested === true,
  hasLauncher: () => identity().launcherVisible,
  close,
  prefill,
  suggestReply,
  suggestionNotice: () => state.suggestionNotice,
  restoreDraft,
  // An entry agent's offer, pressed: sent like Send, the message box untouched.
  sendPrepared,
  takeDraft,
  setComposerPlaceholder,
  refresh,
  chooseModel,
  applyPersonalAssistant,
  setToday,
  setFolderBusy,
  setHQBuilding: building => {
    state.hqBuilding = building;
    renderWelcomeIndicator();
  },
  syncViewport: syncPanelViewport,
  // The transient narrow width after a hire, and its one restore (FR15, FR22).
  narrowForHire,
  restoreHireWidth,
  refreshWorkspaceContext,
  // The Home manager's offer changed (Not now, the press, a new read): brief
  // mode follows it.
  syncBriefMode: () => renderIdentity(),
  // Notes and workspace rooms use the same guarded switch as the drawer menu.
  choosePersonal,
  recipientName: () => identity().name,
  // Overview belongs to this workspace's existing manager. Use the normal
  // guarded handoff rather than silently starting a personal HQ thread.
  openWorkspaceConversation(trigger, workspaceId) {
    if (!open(trigger, { preserveConversation: true })) return false;
    const resolution = recipients()?.resolution?.();
    const entry = resolution?.options?.find(
      option =>
        option.kind === RECIPIENT_WORKSPACE_ENTRY &&
        option.workspaceId === workspaceId &&
        option.available &&
        !option.disabled
    );
    if (!entry) return choosePersonal();
    return (
      resolution.current?.kind === RECIPIENT_WORKSPACE_ENTRY ||
      chooseRecipient(RECIPIENT_WORKSPACE_ENTRY)
    );
  },
  openManager(trigger, workspaceId, name, options) {
    return managerHandoff(
      workspaceId,
      name,
      () => recipients()?.resolution?.(),
      chooseRecipient,
      () => open(trigger, options)
    );
  },
  setLocalTalk(talk) {
    state.localTalk = talk;
    renderIdentity();
  },
  showsLocalTalk: talk => localTalk() === talk,
  sendTyped,
  focusComposer: () => state.els?.input?.focus(),
  // The face the drawer's header draws for a workspace's Commander (see
  // commanderAvatarMarkup), at any size: the line above a message in the thread
  // draws the same one. '' when no renderer is loaded.
  avatarMarkup: (name, appearance, size) =>
    window.AgentAvatar?.markup || window.OriWorkspaceAgentPortrait?.markup
      ? commanderAvatarMarkup(name, appearance, window, size)
      : '',
  // The workspace page has what decides the Commander's face (the agent's
  // record, the character catalog): the header and launcher draw it again.
  repaintFace: () => renderIdentity(),
  _state: state
};
if (typeof window !== 'undefined') window.PersonalAssistantPanel = api;
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
