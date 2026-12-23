// contacts-station.js — the HQ's Contacts station: what its building and its
// panel say about Beeper Desktop on this Mac, and what their buttons do.
//
// The words are pure functions of the server's answer (GET
// /api/contacts/status). ContactsStation holds that answer, reads it again and
// sends the person's presses. workspace-command.js only draws it.

import {
  afterPress,
  changesLineHTML,
  nextChange,
  openReview,
  reviewHTML
} from './contacts-changes.js';
import { contactsPeopleHTML } from './contacts-people.js';

export const CONTACTS_STATION = 'contacts';

// The station looks again by itself: often while Beeper's page waits for the
// person's press, or while the open panel says that Beeper does not answer, and
// now and then otherwise, so the building does not go on saying what was true
// when the page loaded. A page nobody sees asks nothing until it is seen.
const LOOK_AGAIN_MS = 4000;
const WAITING_MS = 2000;
const RESTING_MS = 30000;

const NOT_SET_UP = 'Contacts is not set up yet';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Beeper does not answer as it should: one line each.
const AWAY = Object.freeze({
  closed: 'Beeper isn’t open.',
  slow: 'Beeper isn’t answering.',
  unexpected: 'Beeper answered in a way Ori doesn’t understand.'
});
const AWAY_SIGN = Object.freeze({
  closed: AWAY.closed,
  slow: 'Not answering',
  unexpected: 'Unavailable'
});

// Why the last request to connect did not connect.
const NOTICES = Object.freeze({
  refused: 'You said no in Beeper, so Ori has no access.',
  timed_out: 'Nobody approved Ori in Beeper in time.',
  too_much: 'Beeper gave Ori more than reading, so Ori did not keep it. Connect again.',
  not_kept: 'Ori could not open the vault it keeps sign-ins in, so it kept nothing. Connect again.',
  incomplete: 'Beeper did not finish connecting. Connect again.'
});

// A token Ori let go of, but Beeper did not say it ended.
const UNREVOKED =
  'Beeper did not confirm the end of an approval that Ori let go of. It may still list Ori until you remove it there or it runs out.';

// What Ori may do in Beeper, said wherever the accounts are.
const accessOf = status =>
  status?.can_send
    ? 'Ori can read, and it sends only a message you press Send on.'
    : 'Ori can only read. It cannot send.';

const accountsOf = status => (Array.isArray(status?.accounts) ? status.accounts : []);
const chosenNames = status =>
  accountsOf(status)
    .filter(account => account.chosen)
    .map(account => account.name)
    .join(', ');

// How it stands with Keep close. Nothing until a list was read once.
function keepCloseTile(list, tile) {
  if (!list) return null;
  if (!list.close) return tile('Nobody in Keep close', 'open Contacts to pick people', 'clear');
  return list.quiet
    ? tile(`${list.quiet} gone quiet`, 'nothing for 30 days in Keep close', 'attention')
    : tile('All caught up', 'nobody in Keep close has gone quiet', 'clear');
}

// contactsTile is the building's state: the words under it, and what the
// stations list and Flow make of it. "not set up" files it with the stations
// that are not set up yet (hq-stations-grid.js).
export function contactsTile(status) {
  const state = status?.state || '';
  const chosen = chosenNames(status);
  const held = status?.connected === true;
  const tile = (value, description, tone, sign = value) => ({ value, description, tone, sign });
  if (!state) return tile('Loading…', 'checking Beeper', 'loading');
  if (AWAY[state]) {
    return held
      ? tile(
          AWAY[state],
          chosen ? `${chosen} stay chosen` : 'the connection is kept',
          'degraded',
          AWAY_SIGN[state]
        )
      : tile(AWAY[state], NOT_SET_UP, 'attention', AWAY_SIGN[state]);
  }
  switch (state) {
    case 'connect':
      return tile('Connect Beeper', NOT_SET_UP, 'attention');
    case 'waiting':
      return tile('Waiting for Beeper', 'approve Ori on Beeper’s page', 'loading', 'Waiting…');
    case 'choose':
      return tile('Choose accounts', 'pick the accounts Ori may read', 'attention');
    case 'connected':
      return keepCloseTile(status.list, tile) || tile(chosen, 'connected to Beeper', 'clear');
    case 'reconnect':
      return tile('Reconnect Beeper', 'Ori can no longer read from Beeper', 'attention');
    case 'locked':
      return tile('Vault locked', 'the vault with your Beeper connection is locked', 'attention');
    default:
      return tile('Unavailable', 'Ori could not check Beeper', 'degraded');
  }
}

function button(action, label, { quiet = false, disabled = false } = {}) {
  return (
    '<button type="button" class="' +
    (quiet ? 'ws-cmd-calendar-quiet' : 'ws-cmd-calendar-primary') +
    '" data-cmd-modal-action="' +
    action +
    '"' +
    (disabled ? ' disabled' : '') +
    '>' +
    escapeHtml(label) +
    '</button>'
  );
}

const errorHTML = error =>
  error ? '<p class="ws-cmd-calendar-error" role="alert">' + escapeHtml(error) + '</p>' : '';

const disconnect = busy =>
  button('contacts-disconnect', 'Disconnect', { quiet: true, disabled: busy });

// What the state does not say: how the last request ended, which chosen
// accounts were gone after a reconnect, and what Beeper may still list.
function noteOf(status) {
  const names = Array.isArray(status?.dropped) ? status.dropped.join(', ') : '';
  return [
    NOTICES[status?.notice],
    names && `No longer in Beeper, so no longer chosen: ${names}.`,
    status?.unrevoked && UNREVOKED
  ]
    .filter(Boolean)
    .join(' ');
}

const noteHTML = note =>
  note ? '<p class="ws-cmd-calendar-privacy" role="status">' + escapeHtml(note) + '</p>' : '';

// The station's one-message layout: an icon, a heading, lines and buttons.
function messageHTML({ icon, heading, notice = '', lines = [], error = '', actions = [] }) {
  return (
    '<div class="ws-cmd-watchtower-all-clear ws-cmd-calendar-connect ws-cmd-contacts">' +
    '<i class="bi bi-' +
    icon +
    '" aria-hidden="true"></i>' +
    '<strong>' +
    escapeHtml(heading) +
    '</strong>' +
    (notice
      ? '<span class="ws-cmd-calendar-note" role="status">' + escapeHtml(notice) + '</span>'
      : '') +
    lines.map(line => '<span>' + escapeHtml(line) + '</span>').join('') +
    errorHTML(error) +
    actions.join('') +
    '</div>'
  );
}

// isTicked: the person's own tick on the open card, else what is saved, else
// (nothing saved yet) every account whose link works.
function isTicked(account, state, ticks) {
  if (ticks.has(account.key)) return ticks.get(account.key);
  return state === 'choose' ? !account.problem : account.chosen;
}

const problemHTML = account =>
  account.problem
    ? '<span class="ws-cmd-calendar-tag">' + escapeHtml(account.problem) + '</span>'
    : '';

// The card of accounts Beeper lists, with a tick each.
function chooseHTML(status, { ticks, error, busy }) {
  const accounts = accountsOf(status);
  const first = status.state === 'choose';
  if (!accounts.length) {
    return messageHTML({
      icon: 'people',
      heading: 'No apps are linked in Beeper yet.',
      notice: noteOf(status),
      lines: ['Link an app in Beeper, then check again.'],
      error,
      actions: [button('contacts-refresh', 'Check again'), disconnect(busy)]
    });
  }
  const ticked = accounts.some(account => isTicked(account, status.state, ticks));
  return (
    '<section class="ws-cmd-calendar-card" aria-label="Accounts in Beeper">' +
    '<p class="ws-cmd-calendar-card-lead">' +
    (first ? 'Ori found these accounts in Beeper.' : 'Choose the accounts Ori may read.') +
    '</p>' +
    noteHTML(noteOf(status)) +
    '<ul class="ws-cmd-calendar-list">' +
    accounts
      .map(
        account =>
          '<li class="ws-cmd-calendar-row"><label class="ws-cmd-calendar-choice ws-cmd-contacts-choice">' +
          '<input type="checkbox" data-cmd-modal-action="contacts-tick" data-cmd-id="' +
          escapeHtml(account.key) +
          '"' +
          (isTicked(account, status.state, ticks) ? ' checked' : '') +
          '><span class="ws-cmd-calendar-name">' +
          escapeHtml(account.name) +
          '</span>' +
          problemHTML(account) +
          '</label></li>'
      )
      .join('') +
    '</ul>' +
    '<p class="ws-cmd-calendar-privacy">' +
    accessOf(status) +
    '</p>' +
    errorHTML(error) +
    '<p class="ws-cmd-calendar-hint' +
    (ticked ? ' is-hidden" aria-hidden="true"' : '"') +
    ' data-contacts-hint>Tick at least one account.</p>' +
    '<div class="ws-cmd-calendar-actions">' +
    button('contacts-use-these', busy ? 'Saving…' : 'Use these', { disabled: busy || !ticked }) +
    (first ? disconnect(busy) : button('contacts-keep', 'Cancel', { quiet: true })) +
    '</div></section>'
  );
}

// The accounts under the list: which they are, what Ori may do there and until
// when, and how to change that.
function accountsHTML(status, { busy }) {
  const connected = status.state === 'connected';
  const ends = status.ends_at ? new Date(status.ends_at) : null;
  const chosen = accountsOf(status).filter(account => account.chosen);
  return (
    '<section class="ws-cmd-contacts-accounts" aria-label="Accounts Ori can read">' +
    (connected
      ? '<p class="ws-cmd-calendar-privacy">Ori can read these accounts in Beeper.</p><ul>' +
        chosen
          .map(
            account =>
              '<li class="ws-cmd-contacts-account"><span class="ws-cmd-calendar-name">' +
              escapeHtml(account.name) +
              '</span>' +
              problemHTML(account) +
              '</li>'
          )
          .join('') +
        '</ul><p class="ws-cmd-calendar-privacy">' +
        accessOf(status) +
        (ends && !Number.isNaN(ends.getTime())
          ? ' Beeper’s approval runs until ' +
            escapeHtml(
              ends.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
            ) +
            '.'
          : '') +
        '</p>'
      : `<p class="ws-cmd-calendar-privacy">${escapeHtml(chosenNames(status))} stay chosen.</p>`) +
    '<div class="ws-cmd-calendar-actions">' +
    (connected ? button('contacts-change', 'Change accounts', { quiet: true }) : '') +
    disconnect(busy) +
    '</div></section>'
  );
}

// Why the list is not as it is now, over the list as last read.
function staleHTML(status, { problem, busy, people }) {
  const { state } = status;
  const why =
    state === 'connected' ? AWAY[problem] || (problem && 'Ori could not read the list.') : '';
  const [line, ...actions] =
    state === 'reconnect'
      ? [
          'Beeper’s approval ran out or was removed.',
          button('contacts-connect', 'Reconnect Beeper', { disabled: busy })
        ]
      : [
          AWAY[state] || why,
          state === 'closed' ? button('contacts-open-beeper', 'Open Beeper') : '',
          AWAY[state] ? button('contacts-refresh', 'Check again', { quiet: true }) : ''
        ];
  if (!line) return '';
  return (
    '<div class="ws-cmd-contacts-stale" role="status"><span>' +
    `<strong>${escapeHtml(line)}</strong>` +
    (people?.read_at ? ' This is the list as Ori last read it.' : '') +
    '</span>' +
    (actions.some(Boolean)
      ? `<span class="ws-cmd-calendar-actions">${actions.join('')}</span>`
      : '') +
    '</div>'
  );
}

// The list, and under it what the panel said before there was one.
function listHTML(status, view) {
  const { people, reading, error } = view;
  const connected = status.state === 'connected';
  if (view.review && people?.read_at) return reviewHTML(view.review, view);
  return (
    '<div class="ws-cmd-contacts-people">' +
    staleHTML(status, view) +
    noteHTML(noteOf(status)) +
    errorHTML(error) +
    (status.state === 'connected'
      ? '<div class="ws-cmd-calendar-actions ws-cmd-contacts-refresh">' +
        button('contacts-read', reading ? 'Reading…' : 'Refresh', {
          quiet: true,
          disabled: reading
        }) +
        '</div>'
      : '') +
    contactsPeopleHTML(people, view) +
    (people?.read_at ? changesLineHTML(view.changes, { ...view, connected }) : '') +
    accountsHTML(status, view) +
    '</div>'
  );
}

/**
 * The body of the station's panel.
 *
 * @param {object|null} status the server's answer
 * @param {object} [view] what only this page knows
 * @param {Map<string, boolean>} [view.ticks] ticks changed on the open card
 * @param {boolean} [view.changing] the card is open over saved accounts
 * @param {boolean} [view.busy] a press is on its way
 * @param {string} [view.error] why the last press did not work
 * @param {string} [view.approvalURL] Beeper's page for the waiting request
 * @param {object} [view.people] the list as last read (contacts-people.js)
 * @param {object} [view.changes] the line about contacts (contacts-changes.js)
 * @param {object} [view.review] the open Review, in place of the list
 */
export function contactsPanelHTML(status, view = {}) {
  const { ticks = new Map(), changing = false, busy = false, error = '', approvalURL = '' } = view;
  const state = status?.state || '';
  const notice = noteOf(status);
  const chosen = chosenNames(status);
  const held = status?.connected === true;
  if (!state) return '<div class="ws-cmd-modal-empty">Checking Beeper…</div>';
  if (held && view.people?.read_at && (AWAY[state] || state === 'reconnect')) {
    return listHTML(status, view);
  }
  if (AWAY[state]) {
    return messageHTML({
      icon: 'chat-square-dots',
      heading: AWAY[state],
      notice,
      lines: chosen ? [`${chosen} stay chosen.`] : [],
      error,
      actions: [
        ...(state === 'closed' ? [button('contacts-open-beeper', 'Open Beeper')] : []),
        button('contacts-refresh', 'Check again', { quiet: state === 'closed' }),
        ...(held ? [disconnect(busy)] : [])
      ]
    });
  }
  switch (state) {
    case 'connect':
      return messageHTML({
        icon: 'people',
        heading: 'Keep in touch with the people you talk to.',
        notice,
        lines: ['Connect Beeper to name the apps you use there. Ori asks to read only.'],
        error,
        actions: [button('contacts-connect', 'Connect Beeper', { disabled: busy })]
      });
    case 'waiting':
      return messageHTML({
        icon: 'hourglass-split',
        heading: 'Waiting for Beeper',
        lines: ['Approve Ori on Beeper’s page. Ori moves on when Beeper answers.'],
        error,
        actions: [
          approvalURL
            ? '<a class="ws-cmd-calendar-settings is-quiet" target="_blank" rel="noopener noreferrer" href="' +
              escapeHtml(approvalURL) +
              '">Show Beeper’s page</a>'
            : '',
          button('contacts-cancel', 'Cancel', { quiet: true })
        ]
      });
    case 'choose':
      return chooseHTML(status, { ticks, error, busy });
    case 'connected':
      return changing ? chooseHTML(status, { ticks, error, busy }) : listHTML(status, view);
    case 'reconnect':
      return messageHTML({
        icon: 'people',
        heading: 'Reconnect Beeper',
        notice,
        lines: [
          'Beeper’s approval ran out or was removed.' + (chosen ? ` ${chosen} stay chosen.` : '')
        ],
        error,
        actions: [
          button('contacts-connect', 'Reconnect Beeper', { disabled: busy }),
          disconnect(busy)
        ]
      });
    case 'locked':
      return messageHTML({
        icon: 'lock',
        heading: 'The vault with your Beeper connection is locked.',
        lines: ['Your connection is kept. Ori opens this vault with your Mac’s keychain.'],
        error,
        actions: [button('contacts-unlock', 'Unlock', { disabled: busy }), disconnect(busy)]
      });
    default:
      return messageHTML({
        icon: 'exclamation-diamond',
        heading: 'Ori could not check Beeper.',
        error,
        actions: [button('contacts-refresh', 'Check again'), ...(held ? [disconnect(busy)] : [])]
      });
  }
}

// Beeper sends its answer to a loopback address only, so an Ori opened under
// any other name cannot get it.
export function cannotConnectFrom({ protocol, hostname, port }) {
  if (protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)) return '';
  return `Ori can’t connect to Beeper from here. Open http://localhost${port ? `:${port}` : ''} on this Mac and connect there.`;
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Opens the assistant's drawer on one of its conversations, with the waiting
 * card's words ready to change. False when the drawer does not show it.
 */
export async function openInDrawer(id) {
  const drawer = window.PersonalAssistantPanel;
  const conversation = window.PersonalAssistantConversation;
  window.PersonalAssistantRecipient?.pick?.('personal');
  const launcher = document.getElementById('personalAssistantLauncher');
  if (!conversation || !drawer?.open?.(launcher, { focus: false })) return false;
  // Opening can load the conversation the drawer was on; that ends first.
  for (let tries = 0; conversation.isLoading?.() && tries < 50; tries++) await pause(100);
  if (!(await conversation.resume(id))) return false;
  const boxes = document.querySelectorAll('#homeAssistantConversation textarea');
  const box = boxes[boxes.length - 1];
  box?.focus();
  box?.setSelectionRange?.(box.value.length, box.value.length);
  box?.scrollIntoView?.({ block: 'nearest' });
  return true;
}

/**
 * The station on one page.
 *
 * @param {object} page
 * @param {() => void} [page.leave] close the panel
 * @param {(id: string) => Promise<boolean>} [page.converse] show a conversation
 * @param {() => boolean} page.isShown is the HQ this page shows still there?
 * @param {() => void} page.redraw draw the building and the open panel again
 * @param {() => (Element|null)} page.panel the panel's element
 */
export class ContactsStation {
  constructor({ isShown, redraw, panel, leave = () => {}, converse = openInDrawer }) {
    this.leave = leave;
    this.converse = converse;
    this.isShown = isShown;
    this.redraw = redraw;
    this.panel = panel;
    this.status = null;
    this.view = {
      ticks: new Map(),
      changing: false,
      busy: false,
      error: '',
      approvalURL: '',
      people: null, // the list as the server last told it
      reading: false,
      counting: false,
      notCounted: false,
      problem: '', // why the last read of the list did not work
      everyone: false,
      changes: null, // where Ori stands with your Mac's Contacts app
      looking: false,
      allowing: false,
      review: null, // the open Review
      pressing: '' // the press on a change that is on its way, and its key
    };
    this.lines = 0; // requests about the changes; only the newest one counts
    this.open = false;
    this.stale = false; // read Beeper's chat list once the station is connected
    this.asked = 0; // requests for the list, and the newest one answered
    this.answered = 0;
    this.reads = 0;
    this.timer = null;
    globalThis.document?.addEventListener?.('visibilitychange', () => {
      if (!document.hidden && this.status && this.isShown()) void this.read();
    });
    // A card in the drawer ended Sent, so someone reads "Today" now.
    globalThis.document?.addEventListener?.('ori:message-sent', () => {
      if (this.status && this.isShown()) void this.read();
    });
  }

  // The map asks for the state while it draws, so the first read starts here
  // and never holds the drawing up.
  tile() {
    if (!this.status && !this.reads) void this.read();
    else if (this.status && !this.timer) this.schedule();
    return contactsTile(this.status);
  }

  panelHTML() {
    return contactsPanelHTML(this.status, this.view);
  }

  opened() {
    this.open = true;
    this.stale = true;
    this.view.everyone = false;
    this.view.review = null;
    this.leaveCard();
    void this.read();
  }

  closed() {
    this.open = false;
    this.view.review = null;
    this.leaveCard();
    this.schedule();
  }

  leaveCard() {
    this.view.ticks.clear();
    this.view.changing = false;
    this.view.error = '';
  }

  act(action, id) {
    switch (action) {
      case 'contacts-open-beeper':
        return this.press('/api/contacts/open-beeper', 'POST');
      case 'contacts-refresh':
        this.view.error = '';
        return this.read();
      case 'contacts-connect':
        return this.connect();
      case 'contacts-cancel':
        return this.press('/api/contacts/connect', 'DELETE');
      case 'contacts-tick':
        return this.tick(id);
      case 'contacts-read':
        this.view.error = '';
        this.stale = true;
        return this.read();
      case 'contacts-everyone':
        this.view.everyone = !this.view.everyone;
        return this.draw();
      case 'contacts-keep-close':
        return this.keepClose(id);
      case 'contacts-say-hi':
        return this.sayHi(id);
      case 'contacts-look':
        return this.look();
      case 'contacts-allow':
        return this.allow();
      case 'contacts-privacy':
        return this.press('/api/contacts/changes/privacy-settings', 'POST');
      case 'contacts-review':
        return this.startReview();
      case 'contacts-review-close':
        this.view.review = null;
        return this.draw();
      case 'contacts-change-next':
        if (this.view.review) this.view.review = nextChange(this.view.review);
        return this.draw();
      case 'contacts-change-not-now':
        return this.pressChange('not-now', id);
      case 'contacts-change-add':
        return this.pressChange('add', id);
      case 'contacts-change-undo':
        return this.pressChange('undo', id);
      case 'contacts-use-these':
        this.stale = true;
        return this.press('/api/contacts/accounts', 'PUT', { accounts: this.ticked() });
      case 'contacts-unlock':
        return this.press('/api/contacts/unlock', 'POST');
      case 'contacts-disconnect':
        return this.press('/api/contacts/connection', 'DELETE');
      case 'contacts-change':
        this.leaveCard();
        this.view.changing = true;
        return this.draw();
      case 'contacts-keep':
        this.leaveCard();
        return this.draw();
      default:
        return undefined;
    }
  }

  // Only the newest read counts, so a slow old answer never replaces a newer
  // one, or the answer to a press.
  async read() {
    if (typeof fetch !== 'function') return;
    const read = ++this.reads;
    let status;
    try {
      const response = await fetch('/api/contacts/status');
      if (!response?.ok) throw new Error('status');
      status = await response.json();
    } catch {
      status = { state: 'unknown' };
    }
    if (read === this.reads) this.show(status);
  }

  show(status) {
    const changed = JSON.stringify(status) !== JSON.stringify(this.status);
    this.status = status;
    if (status.state !== 'waiting') this.view.approvalURL = '';
    if (!status.connected) this.view.people = null;
    // One status that could not be read ends nothing.
    if (!status.connected && status.state !== 'unknown') {
      this.view.changes = null;
      this.view.review = null;
      this.lines++;
    }
    if (changed) this.draw();
    this.schedule();
    this.follow(status);
  }

  // The list is on the open panel only. Beeper is read when the panel opens
  // (or once it is connected), and on Refresh. A regular look at the status only
  // tells that the kept list changed, by a card that was sent for one.
  follow(status) {
    if (!this.open || !status.connected) return;
    if (status.state === 'connected' && this.stale) void this.readPeople();
    else if (status.list && status.list.revision !== this.view.people?.revision) {
      void this.askPeople('/api/contacts/people', 'GET');
      if (this.view.changes) void this.askLine('/api/contacts/changes', 'GET');
    }
  }

  // ask sends one request about the changes. It returns the answer, or why
  // there is none.
  async ask(path, method) {
    try {
      const response = await fetch(path, { method });
      const said = await response.json().catch(() => ({}));
      if (response.ok) return said;
      return { failed: String(said.message || 'Ori could not do that. Try again.') };
    } catch {
      return { failed: 'Ori did not answer. Try again.' };
    }
  }

  // askLine takes an answer about the line, unless something newer was asked.
  // A look that is on its way is not pushed aside: the line is asked for after
  // it.
  async askLine(path, method) {
    if (this.view.looking && method === 'GET') {
      this.askAfterLook = true;
      return;
    }
    const asked = ++this.lines;
    const answer = await this.ask(path, method);
    if (asked !== this.lines || !this.status?.connected) return;
    this.view.changes = answer.failed ? { state: 'failed', count: 0 } : answer;
    this.draw();
  }

  // look reads the numbers and your Mac's Contacts app: when the panel opens,
  // on Refresh and on Try again. It never makes macOS ask, and the list does not
  // wait for it.
  async look() {
    this.view.looking = true;
    this.draw();
    const looks = (this.looks = (this.looks || 0) + 1);
    await this.askLine('/api/contacts/changes/look', 'POST');
    if (looks !== this.looks) return;
    this.view.looking = false;
    this.draw();
    if (!this.askAfterLook) return;
    this.askAfterLook = false;
    if (this.status?.connected) await this.askLine('/api/contacts/changes', 'GET');
  }

  // Allow access: this press, and nothing else, makes macOS ask. The answer
  // comes when the person gave theirs.
  async allow() {
    if (this.view.allowing) return;
    this.view.allowing = true;
    this.draw();
    const answer = await this.ask('/api/contacts/changes/allow', 'POST');
    this.view.allowing = false;
    if (answer.state === 'ready') {
      this.view.changes = null; // it does not ask again while Ori looks
      return this.look();
    }
    if (this.status?.connected) {
      this.lines++;
      this.view.changes = answer.failed ? { state: 'failed', count: 0 } : answer;
    }
    return this.draw();
  }

  async startReview() {
    const answer = await this.ask('/api/contacts/changes/review', 'GET');
    if (answer.failed) this.view.error = answer.failed;
    else if (this.status?.connected && this.open) this.view.review = openReview(answer);
    this.draw();
  }

  // One press on a change: its key, and what was pressed.
  async pressChange(press, key) {
    if (this.view.pressing || !this.view.review) return;
    const { card, added } = this.view.review;
    const name = [card, ...added].find(one => one?.key === key)?.name || '';
    this.view.pressing = `${press} ${key}`;
    this.draw();
    const answer = await this.ask(
      `/api/contacts/changes/${encodeURIComponent(key)}/${press}`,
      'POST'
    );
    this.view.pressing = '';
    if (!answer.failed) {
      this.lines++; // what was asked before the press is out of date
      this.view.changes = { state: answer.state, count: answer.count, undoable: answer.undoable };
      if (this.view.review) {
        this.view.review = afterPress(this.view.review, press, key, answer, name);
      }
      this.draw();
      // Ori was started again since the last look, so it has no count.
      return answer.state === 'none' && this.status?.connected ? this.look() : undefined;
    }
    // The change may be another one by now: show what is true.
    const now = await this.ask('/api/contacts/changes/review', 'GET');
    if (this.view.review) {
      this.view.review = {
        ...(now.failed ? this.view.review : openReview(now)),
        error: answer.failed
      };
    }
    return this.askLine('/api/contacts/changes', 'GET');
  }

  // askPeople takes an answer about the list, unless a newer one is there.
  async askPeople(path, method, body) {
    const asked = ++this.asked;
    let answer;
    let said = {};
    try {
      const response = await fetch(path, {
        method,
        ...(body
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {})
      });
      said = await response.json().catch(() => ({}));
      if (response.ok) answer = said;
    } catch {
      said = { message: 'Ori did not answer. Try again.' };
    }
    if (answer && asked > this.answered && this.status?.connected) {
      this.answered = asked;
      this.view.people = answer;
      this.draw();
    }
    return answer || { failed: String(said.message || 'Ori could not do that. Try again.') };
  }

  async readPeople() {
    if (this.view.reading) return; // stays stale, so this one is followed by another
    this.stale = false;
    this.view.reading = true;
    this.draw();
    const answer = await this.askPeople('/api/contacts/people/read', 'POST');
    this.view.reading = false;
    this.view.problem = answer.failed ? 'unknown' : answer.problem || '';
    this.draw();
    // Ori's one suggestion: the list shows first, for counting takes a while. It
    // waits for a list of the accounts as they are ticked now.
    if (!this.stale && !this.view.problem && !answer.picks && answer.others?.length) {
      this.view.counting = true;
      this.draw();
      const suggested = await this.askPeople('/api/contacts/people/suggest', 'POST');
      this.view.counting = false;
      this.view.notCounted = Boolean(suggested.failed || suggested.problem);
      this.draw();
    }
    // Once it is known who is in Keep close.
    if (!this.stale && this.status?.connected) void this.look();
    await this.read(); // for the building, and for a Beeper that closed meanwhile
  }

  // One pick: a row's key, and yes or no. The row moves when it is saved.
  async keepClose(key) {
    const close = !this.view.people?.close.some(person => person.key === key);
    this.view.error = '';
    const answer = await this.askPeople(`/api/contacts/people/${encodeURIComponent(key)}`, 'PUT', {
      close
    });
    if (answer.failed) {
      await this.askPeople('/api/contacts/people', 'GET');
      this.view.error = answer.failed;
      this.draw();
    }
    // Someone who is not in Keep close any more has no change. Someone new is
    // looked up at the next opening or Refresh.
    if (this.view.changes) void this.askLine('/api/contacts/changes', 'GET');
    await this.read();
  }

  // Say hi puts a card in the assistant's conversation and shows it there. The
  // card sends, not this press. When there is no card, the list is read again:
  // the person's chat may be gone, or Beeper closed.
  async sayHi(key) {
    if (this.view.busy) return;
    if (window.OriAskRouting?.getState?.().busy) {
      this.view.error = 'Your assistant is writing a reply. Say hi when it is done.';
      this.draw();
      return;
    }
    const path = `/api/contacts/people/${encodeURIComponent(key)}/say-hi`;
    const answer = await this.press(path, 'POST');
    if (!answer?.conversation_id) {
      this.stale = true;
      await this.read();
      return;
    }
    this.leave();
    await this.converse(answer.conversation_id);
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    const state = this.status?.state;
    const delay =
      state === 'waiting' ? WAITING_MS : this.open && AWAY[state] ? LOOK_AGAIN_MS : RESTING_MS;
    if (!this.isShown()) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (!this.isShown()) return;
      if (globalThis.document?.hidden) this.schedule();
      else void this.read();
    }, delay);
    this.timer.unref?.();
  }

  // Connect opens Beeper's own page in a new tab. The tab opens with the press
  // itself, or the browser would block it, and gets its address once Ori has
  // one. Nothing else in Ori opens that page.
  async connect() {
    if (this.view.busy) return;
    this.view.error = cannotConnectFrom(window.location);
    if (this.view.error) return this.draw();
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    const answer = await this.press('/api/contacts/connect', 'POST');
    if (!answer?.approval_url) {
      tab?.close();
      return;
    }
    if (tab) tab.location.replace(answer.approval_url);
    this.view.approvalURL = answer.approval_url;
    this.reads++;
    this.show({ state: 'waiting' });
  }

  ticked() {
    return accountsOf(this.status)
      .filter(account => isTicked(account, this.status.state, this.view.ticks))
      .map(account => account.key);
  }

  // A tick changes the card in place: drawing it again would move it under the
  // pointer.
  tick(key) {
    const account = accountsOf(this.status).find(item => item.key === key);
    if (!account) return;
    this.view.ticks.set(key, !isTicked(account, this.status.state, this.view.ticks));
    const any = this.ticked().length > 0;
    const panel = this.panel();
    const use = panel?.querySelector('[data-cmd-modal-action="contacts-use-these"]');
    if (use) use.disabled = !any;
    const hint = panel?.querySelector('[data-contacts-hint]');
    hint?.classList.toggle('is-hidden', any);
    if (any) hint?.setAttribute('aria-hidden', 'true');
    else hint?.removeAttribute('aria-hidden');
  }

  // press sends one request and shows how it went: the station's new state
  // when the answer is one, or why it did not work. It returns the answer.
  async press(path, method, body) {
    if (this.view.busy) return null;
    this.view.busy = true;
    this.view.error = '';
    this.draw();
    let answer = null;
    let refused = false;
    try {
      const response = await fetch(path, {
        method,
        ...(body
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {})
      });
      const said = await response.json().catch(() => ({}));
      if (response.ok) answer = said;
      else {
        refused = true;
        this.view.error = String(said.message || 'Ori could not do that. Try again.');
      }
    } catch {
      this.view.error = 'Ori did not answer. Try again.';
    }
    this.view.busy = false;
    if (answer?.state) {
      this.leaveCard();
      this.reads++; // a read from before the press is out of date
      this.show(answer);
    }
    this.draw();
    this.schedule();
    // A refusal can mean that the state is another one by now.
    if (refused) await this.read();
    return answer;
  }

  // Drawing replaces the panel's controls; keyboard focus goes back to the
  // same control, or to the panel when that control is gone.
  draw() {
    if (!this.isShown()) return;
    const panel = this.open ? this.panel() : null;
    const focused = panel?.contains?.(document.activeElement) ? document.activeElement : null;
    const action = focused?.getAttribute('data-cmd-modal-action') || '';
    const id = focused?.getAttribute('data-cmd-id') || '';
    const scrolled = ['.ws-cmd-modal-body', '[data-contacts-scroll]'].map(part => [
      part,
      panel?.querySelector?.(part)?.scrollTop || 0
    ]);
    this.redraw();
    for (const [part, top] of scrolled) {
      const again = top && panel.querySelector(part);
      if (again) again.scrollTop = top;
    }
    if (!focused || focused.isConnected) return;
    const same = [...panel.querySelectorAll('[data-cmd-modal-action]')].find(
      control =>
        !control.disabled &&
        control.getAttribute('data-cmd-modal-action') === action &&
        (control.getAttribute('data-cmd-id') || '') === id
    );
    (same || panel.querySelector('.ws-cmd-modal-panel') || panel).focus?.({ preventScroll: true });
  }
}
