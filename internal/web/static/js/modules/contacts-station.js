// contacts-station.js — the HQ's Contacts station: what its building and its
// panel say about Beeper Desktop on this Mac, and what their buttons do.
//
// The words are pure functions of the server's answer (GET
// /api/contacts/status). ContactsStation holds that answer, reads it again and
// sends the person's presses. workspace-command.js only draws it.

export const CONTACTS_STATION = 'contacts';

// While the panel is open and Beeper does not answer, the station looks again,
// so opening Beeper is enough.
const LOOK_AGAIN_MS = 4000;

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

// contactsTile is the building's state: the words under it, and what the
// stations list and Flow make of it. "not set up" files it with the stations
// that are not set up yet (hq-stations-grid.js).
export function contactsTile(status) {
  const state = status?.state || '';
  if (!state) return { value: 'Loading…', description: 'checking Beeper', tone: 'loading' };
  if (AWAY[state]) {
    return {
      value: AWAY[state],
      description: NOT_SET_UP,
      tone: 'attention',
      sign: AWAY_SIGN[state]
    };
  }
  if (state === 'connect') {
    return {
      value: 'Connect Beeper',
      description: NOT_SET_UP,
      tone: 'attention',
      sign: 'Connect Beeper'
    };
  }
  return {
    value: 'Unavailable',
    description: 'Ori could not check Beeper',
    tone: 'degraded',
    sign: 'Unavailable'
  };
}

function button(action, label, { quiet = false } = {}) {
  return (
    '<button type="button" class="' +
    (quiet ? 'ws-cmd-calendar-quiet' : 'ws-cmd-calendar-primary') +
    '" data-cmd-modal-action="' +
    action +
    '">' +
    escapeHtml(label) +
    '</button>'
  );
}

// The station's one-message layout: an icon, a heading, lines and buttons.
function messageHTML({ icon, heading, lines = [], error = '', actions = [] }) {
  return (
    '<div class="ws-cmd-watchtower-all-clear ws-cmd-calendar-connect ws-cmd-contacts">' +
    '<i class="bi bi-' +
    icon +
    '" aria-hidden="true"></i>' +
    '<strong>' +
    escapeHtml(heading) +
    '</strong>' +
    lines.map(line => '<span>' + escapeHtml(line) + '</span>').join('') +
    (error
      ? '<span class="ws-cmd-calendar-error" role="alert">' + escapeHtml(error) + '</span>'
      : '') +
    actions.join('') +
    '</div>'
  );
}

// contactsPanelHTML is the body of the station's panel.
export function contactsPanelHTML(status, { error = '' } = {}) {
  const state = status?.state || '';
  if (!state) return '<div class="ws-cmd-modal-empty">Checking Beeper…</div>';
  if (AWAY[state]) {
    return messageHTML({
      icon: 'chat-square-dots',
      heading: AWAY[state],
      error,
      actions: [
        ...(state === 'closed' ? [button('contacts-open-beeper', 'Open Beeper')] : []),
        button('contacts-refresh', 'Check again', { quiet: state === 'closed' })
      ]
    });
  }
  if (state === 'connect') {
    return messageHTML({
      icon: 'people',
      heading: 'Connect Beeper',
      lines: ['Connect Beeper to see who you talk to and keep in touch.'],
      error
    });
  }
  return messageHTML({
    icon: 'exclamation-diamond',
    heading: 'Ori could not check Beeper.',
    error,
    actions: [button('contacts-refresh', 'Check again')]
  });
}

/**
 * The station on one page.
 *
 * @param {object} page
 * @param {() => boolean} page.isShown is the HQ this page shows still there?
 * @param {() => void} page.redraw draw the building and the open panel again
 * @param {() => (Element|null)} page.panel the panel's element
 */
export class ContactsStation {
  constructor({ isShown, redraw, panel }) {
    this.isShown = isShown;
    this.redraw = redraw;
    this.panel = panel;
    this.status = null;
    this.error = '';
    this.open = false;
    this.reads = 0;
    this.timer = null;
  }

  // The map asks for the state while it draws, so the first read starts here
  // and never holds the drawing up.
  tile() {
    if (!this.status && !this.reads) void this.read();
    return contactsTile(this.status);
  }

  panelHTML() {
    return contactsPanelHTML(this.status, { error: this.error });
  }

  opened() {
    this.open = true;
    this.error = '';
    void this.read();
  }

  closed() {
    this.open = false;
    this.error = '';
    this.schedule();
  }

  act(action) {
    switch (action) {
      case 'contacts-open-beeper':
        return this.openBeeper();
      case 'contacts-refresh':
        this.error = '';
        return this.read();
      default:
        return undefined;
    }
  }

  // Only the newest read counts, so a slow old answer never replaces a newer
  // one.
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
    if (changed) this.draw();
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.isShown() || !this.open || !AWAY[this.status?.state]) return;
    this.timer = setTimeout(() => {
      if (this.isShown()) void this.read();
    }, LOOK_AGAIN_MS);
    this.timer.unref?.();
  }

  async openBeeper() {
    this.error = '';
    const error = await this.send('/api/contacts/open-beeper', 'POST');
    this.error = error;
    this.draw();
    this.schedule();
  }

  // send returns '' when the server did what was asked, else why not.
  async send(path, method, body) {
    try {
      const response = await fetch(path, {
        method,
        ...(body
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : {})
      });
      const answer = await response.json().catch(() => ({}));
      return response.ok ? '' : String(answer.error || 'Ori could not do that. Try again.');
    } catch {
      return 'Ori did not answer. Try again.';
    }
  }

  // Drawing replaces the panel's controls; keyboard focus goes back to the
  // same control, or to the panel when that control is gone.
  draw() {
    if (!this.isShown()) return;
    const panel = this.open ? this.panel() : null;
    const focused = panel?.contains?.(document.activeElement) ? document.activeElement : null;
    const action = focused?.getAttribute('data-cmd-modal-action') || '';
    const id = focused?.getAttribute('data-cmd-id') || '';
    this.redraw();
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
