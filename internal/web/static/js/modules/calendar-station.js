// calendar-station.js — the HQ Calendar station's own connection to the
// calendars on this Mac: what its panel and its map tile say in each state.
// Pure helpers only (no DOM, no network): workspace-command.js owns the
// requests and the panel, and calendar-station.test.js exercises this under
// plain Node.
//
// The flow (PRD FR23-FR30): "Connect calendar" asks macOS (the server's
// existing mac-access action), a card lists the calendars found under their
// account names, and "Use these" saves which ones Ori reads. No workspace and
// no agent is involved, so nothing here ever says "Calendar Ops".

import { stationLink } from './workspace-station-link.js';

export const CALENDAR_STATION = 'calendar-ops';

// The workspace creator with Calendar Ops preselected: "Use another calendar
// service", and every door where the Mac connection cannot work (FR24).
export const CALENDAR_CREATOR_URL = '/?create=1&blueprint=calendar-ops';

// calendarStationLink opens the Personal HQ with the Calendar station's panel
// open; '' for an unusable slug.
export function calendarStationLink(slug) {
  return stationLink(slug, CALENDAR_STATION);
}

// The one sentence on the card about where the information goes (FR27). The
// Daily Brief gives its model, per meeting, only the title, place, times and a
// few flags (internal/dailybrief/calendar_ops_boundary_test.go pins that);
// notes and attendees never leave Ori.
export const CALENDAR_PRIVACY_SENTENCE =
  'Ori reads the calendars you tick on this Mac. Today’s meeting titles, times and places appear in Today and your Daily Brief, so the AI model that writes the brief sees them. Notes and guest lists stay on this Mac.';

// What Disconnect leaves behind (FR30): Ori cannot switch off a macOS
// permission, only the person can.
export const CALENDAR_DISCONNECTED_NOTE =
  'Ori no longer reads your calendars. macOS still lists Ori under Privacy & Security › Calendars; only you can switch that off there.';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// A colour goes into a style attribute only in the #RRGGBB form.
function safeColor(value) {
  const color = String(value || '').trim();
  return /^#[0-9A-Fa-f]{6}$/.test(color) ? color : '';
}

// isMacStation reports whether the station is on the Mac path: a Mac
// connection, or nothing connected where the calendars on this Mac can be
// connected. Elsewhere (a Calendar Ops workspace, another platform, macOS 13)
// the station is exactly what it was before (FR24, D7).
export function isMacStation(state) {
  if (!state) return false;
  if (state.source === 'mac') return true;
  return !state.source && !!state.macOffered;
}

// calendarStationTitle is the station's name: "Calendar" on the Mac path,
// "Calendar Ops" otherwise, as before.
export function calendarStationTitle(state) {
  return isMacStation(state) ? 'Calendar' : 'Calendar Ops';
}

// groupCalendars puts the calendars under their account names, keeping the
// order the server listed them in (account, then name). One list, account
// headings: not a card per account.
export function groupCalendars(calendars) {
  const groups = [];
  const byAccount = new Map();
  for (const calendar of Array.isArray(calendars) ? calendars : []) {
    if (!calendar || !calendar.id) continue;
    const account = String(calendar.account_name || '').trim() || 'Other';
    let group = byAccount.get(account);
    if (!group) {
      group = { account, calendars: [] };
      byAccount.set(account, group);
      groups.push(group);
    }
    group.calendars.push(calendar);
  }
  return groups;
}

// tickedIDs are the ticked calendars in the order the card lists them, which
// is what "Use these" saves.
export function tickedIDs(calendars, ticked) {
  const set = ticked instanceof Set ? ticked : new Set(ticked || []);
  return (Array.isArray(calendars) ? calendars : [])
    .map(calendar => String(calendar?.id || ''))
    .filter(id => id && set.has(id));
}

function calendarRowHTML(calendar, ticked) {
  const id = String(calendar.id);
  const name = String(calendar.name || '').trim();
  const color = safeColor(calendar.color);
  const tag = calendar.birthdays ? 'Birthdays' : calendar.subscribed ? 'Subscribed' : '';
  return (
    '<li class="ws-cmd-calendar-row">' +
    '<label class="ws-cmd-calendar-choice">' +
    '<input type="checkbox" data-cmd-modal-action="calendar-tick" data-cmd-id="' +
    escapeHtml(id) +
    '"' +
    (ticked.has(id) ? ' checked' : '') +
    '>' +
    '<span class="ws-cmd-calendar-dot" aria-hidden="true"' +
    (color ? ' style="--calendar-color:' + color + '"' : '') +
    '></span>' +
    '<span class="ws-cmd-calendar-name' +
    (name ? '' : ' is-untitled') +
    '">' +
    escapeHtml(name || 'Untitled calendar') +
    '</span>' +
    (tag ? '<span class="ws-cmd-calendar-tag">' + tag + '</span>' : '') +
    '</label>' +
    '</li>'
  );
}

// macCalendarCardHTML is the card of calendars found (FR26, FR27): one list
// under account headings, each with its colour and a tick box, and one "Use
// these". mode 'change' is the same card reopened from "Calendars".
// "Don't see a calendar?" opens the guidance (FR47).
export function macCalendarCardHTML({
  calendars,
  ticked,
  mode = 'connect',
  saving = false,
  error = '',
  notice = '',
  found = false
} = {}) {
  const set = ticked instanceof Set ? ticked : new Set(ticked || []);
  const groups = groupCalendars(calendars);
  const count = tickedIDs(calendars, set).length;
  const heading =
    mode === 'change'
      ? 'Choose the calendars Ori reads.'
      : 'Ori found these calendars on this Mac.';
  const list = groups
    .map(
      group =>
        '<li class="ws-cmd-calendar-account"><h4>' +
        escapeHtml(group.account) +
        '</h4><ul>' +
        group.calendars.map(calendar => calendarRowHTML(calendar, set)).join('') +
        '</ul></li>'
    )
    .join('');
  return (
    '<section class="ws-cmd-calendar-card" aria-label="Calendars on this Mac">' +
    (notice
      ? '<p class="ws-cmd-calendar-error" role="status">' + escapeHtml(notice) + '</p>'
      : '') +
    // found: the card arrived by itself from the guidance (FR45), so the
    // lead is announced.
    '<p class="ws-cmd-calendar-card-lead"' +
    (found ? ' role="status"' : '') +
    '>' +
    heading +
    '</p>' +
    '<ul class="ws-cmd-calendar-list">' +
    list +
    '</ul>' +
    '<p class="ws-cmd-calendar-privacy">' +
    escapeHtml(CALENDAR_PRIVACY_SENTENCE) +
    '</p>' +
    (error ? '<p class="ws-cmd-calendar-error" role="alert">' + escapeHtml(error) + '</p>' : '') +
    // The hint keeps its line while hidden, so the card does not move under
    // the pointer when the last tick goes or comes back.
    '<p class="ws-cmd-calendar-hint' +
    (count ? ' is-hidden' : '') +
    '" data-calendar-hint' +
    (count ? ' aria-hidden="true"' : '') +
    '>Tick at least one calendar.</p>' +
    '<div class="ws-cmd-calendar-actions">' +
    '<button type="button" class="ws-cmd-calendar-primary" data-cmd-modal-action="calendar-use-these"' +
    (count && !saving ? '' : ' disabled') +
    '>' +
    (saving ? 'Saving…' : 'Use these') +
    '</button>' +
    (mode === 'change'
      ? '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-card-cancel">Cancel</button>'
      : '') +
    // FR47: the way to the guidance from a card that has calendars.
    '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-guide-open">Don’t see a calendar?</button>' +
    '</div>' +
    '</section>'
  );
}

// --- where do you keep your calendars? (PRD FR43-FR47) ---------------------
//
// Ori reads calendars only through this Mac, so when it finds none it can do
// one thing: show the person how to add the account to the Mac. It signs in to
// nothing and asks for no address or password. The steps were checked against
// System Settings on macOS 26.3.1 (its own strings: "Add Account…", the
// "Calendars" switch, iCloud under the Apple account); where macOS 14 and 15
// may name a control differently, the words stay general.

// usable: a calendar the person keeps, not Birthdays (made from contacts) and
// not a subscribed calendar (holidays and the like). With only those, the
// station still asks where the calendars are (FR43).
export function isUsableCalendar(calendar) {
  return !!calendar && !!calendar.id && !calendar.birthdays && !calendar.subscribed;
}

export function hasUsableCalendar(calendars) {
  return (Array.isArray(calendars) ? calendars : []).some(isUsableCalendar);
}

// System Settings › Internet Accounts, where Google and Exchange accounts are
// added, and the Apple account pane, where iCloud's calendar is switched on (on
// macOS 13 and later it is not under Internet Accounts). Plain links the
// person follows, like MAC_PRIVACY_CALENDARS_URL; Ori opens nothing itself.
export const MAC_INTERNET_ACCOUNTS_URL =
  'x-apple.systempreferences:com.apple.Internet-Accounts-Settings.extension';
export const MAC_APPLE_ACCOUNT_URL =
  'x-apple.systempreferences:com.apple.systempreferences.AppleIDSettings';

// The four answers to "Where do you keep yours?": one list, not a card per
// service. The first three show two steps and one System Settings link.
export const CALENDAR_SERVICES = Object.freeze([
  Object.freeze({
    id: 'google',
    label: 'Google',
    settingsURL: MAC_INTERNET_ACCOUNTS_URL,
    steps: Object.freeze([
      'In Internet Accounts, choose Add Account…, then Google, and sign in.',
      'Make sure Calendars is switched on for that account.'
    ])
  }),
  Object.freeze({
    id: 'icloud',
    label: 'iCloud',
    settingsURL: MAC_APPLE_ACCOUNT_URL,
    steps: Object.freeze([
      'Sign in with the Apple account you use on your iPhone, if this Mac isn’t signed in yet.',
      'Open iCloud there and make sure the calendar is switched on.'
    ])
  }),
  Object.freeze({
    id: 'exchange',
    label: 'Outlook or Exchange',
    settingsURL: MAC_INTERNET_ACCOUNTS_URL,
    steps: Object.freeze([
      'In Internet Accounts, choose Add Account…, then Exchange, and sign in with your Outlook or work account.',
      'Make sure Calendars is switched on for that account.'
    ])
  }),
  Object.freeze({
    id: 'elsewhere',
    label: 'Somewhere else',
    settingsURL: '',
    steps: Object.freeze([])
  })
]);

export function calendarService(id) {
  return CALENDAR_SERVICES.find(service => service.id === id) || null;
}

// The question (FR43). With no calendar the person keeps, it says so; opened
// from a card that has calendars (FR47) it asks about the one that is missing.
export const CALENDAR_GUIDE_QUESTION =
  'I don’t see any calendars on this Mac. Where do you keep yours?';
export const CALENDAR_GUIDE_MISSING_QUESTION = 'Where do you keep the calendar you don’t see?';

// "Somewhere else" (FR46): why Ori cannot simply be told about it.
export const CALENDAR_ELSEWHERE_LINE =
  'Ori reads calendars through this Mac, so a calendar shows up here once this Mac’s Calendar app has it. If yours can’t be added to this Mac, connect it another way.';

export const CALENDAR_LOOKING_LINE =
  'Ori looks again every few seconds and moves on when a calendar appears.';
export const CALENDAR_STOPPED_LINE = 'Ori stopped looking for new calendars.';

// calendarLookOutcome is what one look found while the guidance is open:
// 'access' (macOS no longer allows reading: the station's own state takes
// over), 'appeared' (a calendar the person keeps that was not there when the
// guidance opened), or 'waiting'. A look that failed never gets here: "could
// not look" is never "no calendars".
export function calendarLookOutcome(payload, baseline) {
  if (String((payload && payload.access) || '') !== 'allowed') return 'access';
  const seen = baseline instanceof Set ? baseline : new Set(baseline || []);
  const calendars = Array.isArray(payload && payload.calendars) ? payload.calendars : [];
  return calendars.some(c => isUsableCalendar(c) && !seen.has(String(c.id)))
    ? 'appeared'
    : 'waiting';
}

// mergeCalendarTicks: the card's ticks once the list of calendars changes. The
// person's own ticks stay on the calendars still listed; a calendar the
// person keeps that was not listed before arrives ticked, as on a new card;
// Birthdays and subscribed calendars arrive unticked.
export function mergeCalendarTicks(calendars, ticked, listedBefore) {
  const kept = ticked instanceof Set ? ticked : new Set(ticked || []);
  const before = listedBefore instanceof Set ? listedBefore : new Set(listedBefore || []);
  const out = new Set();
  for (const calendar of Array.isArray(calendars) ? calendars : []) {
    const id = String((calendar && calendar.id) || '');
    if (!id) continue;
    if (kept.has(id) || (!before.has(id) && isUsableCalendar(calendar))) out.add(id);
  }
  return out;
}

function serviceChoiceHTML(service, chosen) {
  const pressed = service.id === chosen;
  let help = '';
  if (pressed && service.id === 'elsewhere') {
    help =
      '<div class="ws-cmd-calendar-service-help" data-calendar-service="elsewhere">' +
      '<p>' +
      escapeHtml(CALENDAR_ELSEWHERE_LINE) +
      '</p>' +
      '<div class="ws-cmd-calendar-actions">' +
      '<button type="button" data-cmd-modal-action="calendar-other-service">Use another calendar service</button>' +
      '</div>' +
      '</div>';
  } else if (pressed) {
    help =
      '<div class="ws-cmd-calendar-service-help" data-calendar-service="' +
      service.id +
      '">' +
      '<ol class="ws-cmd-calendar-steps">' +
      service.steps.map(step => '<li>' + escapeHtml(step) + '</li>').join('') +
      '</ol>' +
      '<a class="ws-cmd-calendar-settings" href="' +
      service.settingsURL +
      '" rel="noopener">Open System Settings</a>' +
      '</div>';
  }
  return (
    '<li class="ws-cmd-calendar-service' +
    (pressed ? ' is-chosen' : '') +
    '">' +
    '<button type="button" data-cmd-modal-action="calendar-service" data-cmd-id="' +
    service.id +
    '" aria-pressed="' +
    (pressed ? 'true' : 'false') +
    '">' +
    escapeHtml(service.label) +
    '</button>' +
    help +
    '</li>'
  );
}

// macGuidanceHTML is the station when this Mac shows no calendar the person
// keeps (FR43-FR47): the question, the four answers as one list, the chosen
// answer's steps, whether Ori is still looking, and the way back to the card
// when there are calendars to tick (Birthdays and subscribed ones included:
// the guidance is never a dead end).
//
//   service:      the chosen answer's id, or '' (kept only while the panel is open)
//   missing:      opened from a card that has calendars the person keeps
//   hasCalendars: there are calendars to go back to
//   looking:      Ori is looking again; stopped: it gave up (Look again)
//   connected:    a saved connection (adds Disconnect)
export function macGuidanceHTML({
  service = '',
  missing = false,
  hasCalendars = false,
  looking = false,
  stopped = false,
  connected = false
} = {}) {
  const chosen = calendarService(service) ? service : '';
  const actions = [];
  if (stopped) {
    actions.push(
      '<button type="button" class="ws-cmd-calendar-primary" data-cmd-modal-action="calendar-look-again">Look again</button>'
    );
  }
  if (hasCalendars) {
    actions.push(
      '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-guide-back">' +
        (missing ? 'Back to your calendars' : 'See the calendars Ori found') +
        '</button>'
    );
  }
  if (connected) {
    actions.push(
      '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-disconnect">Disconnect</button>'
    );
  }
  return (
    '<section class="ws-cmd-calendar-card ws-cmd-calendar-guide" aria-label="Add your calendar to this Mac">' +
    '<p class="ws-cmd-calendar-card-lead">' +
    escapeHtml(missing ? CALENDAR_GUIDE_MISSING_QUESTION : CALENDAR_GUIDE_QUESTION) +
    '</p>' +
    '<ul class="ws-cmd-calendar-services">' +
    CALENDAR_SERVICES.map(item => serviceChoiceHTML(item, chosen)).join('') +
    '</ul>' +
    (looking || stopped
      ? '<p class="ws-cmd-calendar-looking" role="status">' +
        escapeHtml(looking ? CALENDAR_LOOKING_LINE : CALENDAR_STOPPED_LINE) +
        '</p>'
      : '') +
    (actions.length ? '<div class="ws-cmd-calendar-actions">' + actions.join('') + '</div>' : '') +
    '</section>'
  );
}

// macConnectHTML is the station with nothing connected where the calendars on
// this Mac can be connected (FR23): one Connect calendar and a smaller way to
// today's creator; with a Calendar Ops workspace that was never finished, a
// smaller way back to it (FR22).
export function macConnectHTML({ unfinished = false, disconnected = false, error = '' } = {}) {
  return (
    '<div class="ws-cmd-watchtower-all-clear ws-cmd-calendar-connect">' +
    '<i class="bi bi-calendar-plus" aria-hidden="true"></i>' +
    '<strong>See what’s coming up.</strong>' +
    (disconnected
      ? '<span class="ws-cmd-calendar-note" role="status">' +
        escapeHtml(CALENDAR_DISCONNECTED_NOTE) +
        '</span>'
      : '') +
    (error
      ? '<span class="ws-cmd-calendar-error" role="alert">' + escapeHtml(error) + '</span>'
      : '') +
    '<button type="button" class="ws-cmd-calendar-primary" data-cmd-modal-action="calendar-connect">Connect calendar</button>' +
    '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-other-service">Use another calendar service</button>' +
    (unfinished
      ? '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-ops-open">Finish Calendar Ops setup</button>'
      : '') +
    '</div>'
  );
}

// macWaitingHTML is the station while macOS shows its dialog (FR25).
export function macWaitingHTML() {
  return (
    '<div class="ws-cmd-watchtower-all-clear ws-cmd-calendar-waiting" role="status">' +
    '<i class="bi bi-hourglass-split" aria-hidden="true"></i>' +
    '<strong>Waiting for your answer in the macOS dialog.</strong>' +
    '</div>'
  );
}

// macConnectedHTML is the station once connected (FR28, FR29): what it shows
// for a ready calendar, plus "Calendars" and "Disconnect". No "Open Calendar
// Ops": there is no workspace.
export function macConnectedHTML({
  nextMeeting,
  timeLabel = '',
  eventCount = 0,
  conflictCount = 0,
  dataGap = false,
  error = ''
} = {}) {
  const meeting =
    nextMeeting && nextMeeting.title
      ? '<div class="ws-cmd-calendar-ops-next"><strong>' +
        escapeHtml(nextMeeting.title) +
        '</strong><span>' +
        escapeHtml(timeLabel) +
        '</span></div>'
      : '<div class="ws-cmd-calendar-ops-next"><strong>No more meetings today</strong></div>';
  return (
    meeting +
    '<div class="ws-cmd-calendar-ops-stats"><span>' +
    eventCount +
    (eventCount === 1 ? ' event today' : ' events today') +
    '</span><span>' +
    conflictCount +
    (conflictCount === 1 ? ' conflict' : ' conflicts') +
    '</span></div>' +
    (dataGap
      ? '<aside class="ws-cmd-watchtower-gaps" role="status"><strong>Partial signal</strong><span>Some calendars could not be read.</span></aside>'
      : '') +
    (error ? '<p class="ws-cmd-calendar-error" role="alert">' + escapeHtml(error) + '</p>' : '') +
    '<div class="ws-cmd-calendar-actions">' +
    '<button type="button" data-cmd-modal-action="calendar-choose">Calendars</button>' +
    '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-disconnect">Disconnect</button>' +
    '</div>'
  );
}

// macUnavailableHTML: the helper is missing, crashed or too slow (FR19):
// temporarily unavailable with a retry, never an empty day. retryAction: what
// Retry does (reading the station again, or, from the guidance, looking again).
export function macUnavailableHTML({ retryAction = 'refresh-calendar-ops' } = {}) {
  const action = retryAction === 'calendar-look-again' ? retryAction : 'refresh-calendar-ops';
  return (
    '<div class="ws-cmd-watchtower-degraded" role="status"><i class="bi bi-exclamation-diamond" aria-hidden="true"></i>' +
    '<p>Your calendar is temporarily unavailable.</p>' +
    '<button type="button" data-cmd-modal-action="' +
    action +
    '">Retry</button></div>'
  );
}

// System Settings › Privacy & Security › Calendars: the only place a refused
// permission can be switched back on. A plain link the person follows, as the
// backup console links Full Disk Access; Ori opens nothing itself.
export const MAC_PRIVACY_CALENDARS_URL =
  'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_Calendars';

// macProblem names what stands between the station and the calendar, from the
// summary (FR31-FR36): with nothing connected the macOS permission
// (mac_access), with a Mac connection its state. '' when there is none, and on
// any other path.
export function macProblem(state) {
  if (!isMacStation(state)) return '';
  if (state.source === 'mac') {
    switch (state.state) {
      case 'access_denied':
        return 'denied';
      case 'access_restricted':
        return 'restricted';
      case 'access_add_only':
        return 'add_only';
      case 'access_not_asked':
        return 'not_asked_again';
      case 'no_calendars':
        return 'no_calendars';
      case 'calendars_gone':
        return 'calendars_gone';
      case 'ready':
        return '';
      default:
        return 'unavailable';
    }
  }
  switch (state.macAccess) {
    case 'denied':
      return 'denied';
    case 'restricted':
      return 'restricted';
    case 'add_only':
      return 'add_only';
    case 'unavailable':
      return 'unavailable';
    default:
      return '';
  }
}

// Each problem's words: the panel's heading and line, the map tile, and Today's
// and the Home portal's short label. One table, so every surface says the same
// (success metric 6).
export const MAC_PROBLEM_WORDS = Object.freeze({
  denied: {
    heading: 'Calendar access is off for Ori.',
    line: 'macOS asks only once. Switch Ori on under Privacy & Security › Calendars, then come back here.',
    short: 'Calendar access is off for Ori',
    sign: 'Access off'
  },
  restricted: {
    heading: 'Calendar access is not allowed on this Mac.',
    line: 'Its administrator does not let apps read calendars.',
    short: 'Calendar access is not allowed on this Mac',
    sign: 'Not allowed'
  },
  add_only: {
    heading: 'Ori can add to your calendars but not read them.',
    line: 'Ori needs full calendar access to show what’s coming up.',
    short: 'Ori needs full calendar access',
    sign: 'Needs access'
  },
  not_asked_again: {
    heading: 'Ori needs calendar access again.',
    line: 'Your calendars stay chosen.',
    short: 'Ori needs calendar access again',
    sign: 'Needs access'
  },
  no_calendars: {
    heading: 'No calendars were found on this Mac.',
    line: '',
    short: 'No calendars found on this Mac',
    sign: 'No calendars'
  },
  calendars_gone: {
    heading: 'None of the calendars you chose are on this Mac any more.',
    line: 'Choose the calendars Ori reads.',
    short: 'Choose your calendars again',
    sign: 'Choose again'
  },
  unavailable: {
    heading: 'Your calendar is temporarily unavailable.',
    line: '',
    short: 'Calendar temporarily unavailable',
    sign: 'Unavailable'
  }
});

// The settings link is the main way forward unless a button already is; then
// it is the smaller second way (add-only, before asking).
function settingsLinkHTML(quiet = false) {
  return (
    '<a class="ws-cmd-calendar-settings' +
    (quiet ? ' is-quiet' : '') +
    '" href="' +
    MAC_PRIVACY_CALENDARS_URL +
    '" rel="noopener">Open Privacy settings</a>'
  );
}

// macProblemHTML is the station for one problem, with its one way forward.
// After "Don't Allow" macOS never shows its dialog again, so the denied and
// restricted states offer no button that would pretend to ask. connected adds
// Disconnect. addOnlyAsked: Allow full access was pressed and macOS left
// add-only access as it was.
export function macProblemHTML(
  problem,
  { connected = false, addOnlyAsked = false, error = '' } = {}
) {
  const words = MAC_PROBLEM_WORDS[problem];
  if (!words) return '';
  if (problem === 'unavailable') return macUnavailableHTML();
  const actions = [];
  switch (problem) {
    case 'denied':
      actions.push(settingsLinkHTML());
      break;
    case 'add_only':
      if (!addOnlyAsked) {
        actions.push(
          '<button type="button" class="ws-cmd-calendar-primary" data-cmd-modal-action="' +
            (connected ? 'calendar-reallow' : 'calendar-connect') +
            '">Allow full access</button>'
        );
      }
      actions.push(settingsLinkHTML(!addOnlyAsked));
      break;
    case 'not_asked_again':
      actions.push(
        '<button type="button" class="ws-cmd-calendar-primary" data-cmd-modal-action="calendar-reallow">Allow access</button>'
      );
      break;
    default:
      break;
  }
  if (!connected || problem === 'restricted' || problem === 'no_calendars') {
    actions.push(
      '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-other-service">Use another calendar service</button>'
    );
  }
  if (connected) {
    actions.push(
      '<button type="button" class="ws-cmd-calendar-quiet" data-cmd-modal-action="calendar-disconnect">Disconnect</button>'
    );
  }
  return (
    '<div class="ws-cmd-watchtower-all-clear ws-cmd-calendar-connect ws-cmd-calendar-problem" data-calendar-problem="' +
    problem +
    '">' +
    '<i class="bi bi-calendar-x" aria-hidden="true"></i>' +
    '<strong>' +
    escapeHtml(words.heading) +
    '</strong>' +
    (words.line ? '<span>' + escapeHtml(words.line) + '</span>' : '') +
    (addOnlyAsked
      ? '<span class="ws-cmd-calendar-note" role="status">macOS left it as it was. Choose Full Access for Ori under Privacy &amp; Security › Calendars.</span>'
      : '') +
    (error
      ? '<span class="ws-cmd-calendar-error" role="alert">' + escapeHtml(error) + '</span>'
      : '') +
    actions.join('') +
    '</div>'
  );
}

// macStationTile is the map tile's state on the Mac path. ready is computed by
// the caller from the summary, as for a Calendar Ops calendar. sign is the
// short word under the building on the map, which has room for about a dozen
// letters.
export function macStationTile(state) {
  const flow = (state && state.macFlow) || {};
  if (flow.step === 'asking') {
    return {
      value: 'Waiting for macOS',
      description: 'answer the macOS dialog',
      tone: 'loading',
      sign: 'Waiting…'
    };
  }
  if (flow.step === 'card' && state.source !== 'mac') {
    return {
      value: 'Choose calendars',
      description: 'pick the calendars Ori reads',
      tone: 'attention',
      sign: 'Setup needed'
    };
  }
  const problem = macProblem(state);
  if (problem === 'unavailable') {
    return {
      value: 'Unavailable',
      description: 'calendar temporarily unavailable',
      tone: 'degraded'
    };
  }
  if (problem) {
    const words = MAC_PROBLEM_WORDS[problem];
    return {
      value: words.sign,
      // Nothing connected stays "not set up" on the stations grid; a
      // connection that stopped working needs the person.
      description: state.source ? words.short : 'calendar is not set up: ' + words.short,
      tone: 'attention',
      sign: words.sign
    };
  }
  if (!state.source) {
    // "not set up" files the station with the others not set up yet
    // (hq-stations-grid.js), as before; it does not need the person.
    return {
      value: 'Connect calendar',
      description: 'calendar is not set up yet',
      tone: 'attention',
      sign: 'Setup needed'
    };
  }
  return null;
}
