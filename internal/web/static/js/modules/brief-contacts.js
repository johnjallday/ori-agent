// brief-contacts.js — the Contacts section of today's brief: who has a birthday
// in the coming days, and who in Keep close has gone quiet.
//
// The brief itself names nobody. It says only that there are rows, and this
// asks the server who they are now (GET /api/contacts/brief). Without an answer,
// or with nobody left in it, there is no section and no word about why.

import { lastWords } from './contacts-people.js';
import { openInDrawer } from './contacts-station.js';

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const dayOf = text => {
  const [, y, m, d] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '')) || [];
  return y ? new Date(Date.UTC(Number(y), Number(m) - 1, Number(d))) : null;
};

/** When a birthday is, seen from the brief's own day. */
export function birthdayWords(day, today) {
  const at = dayOf(day);
  const from = dayOf(today);
  if (!at || !from) return 'Birthday soon';
  const days = Math.round((at - from) / 86400000);
  if (days === 0) return 'Birthday today';
  if (days === 1) return 'Birthday tomorrow';
  const say = options => at.toLocaleDateString(undefined, { ...options, timeZone: 'UTC' });
  // A week away has today's weekday, which would read as today.
  if (days > 1 && days < 7) return `Birthday ${say({ weekday: 'long' })}`;
  return `Birthday ${say({ month: 'short', day: 'numeric' })}`;
}

function reasonOf(row, today) {
  if (row.wrote_today) return 'You wrote today';
  if (row.kind === 'birthday') return birthdayWords(row.day, today);
  return lastWords({ ...row, quiet: true });
}

function buttonHTML(row, { canWrite, busy }) {
  if (!canWrite || row.wrote_today) return '';
  const label = row.kind === 'birthday' ? 'Draft a note' : 'Say hi';
  return (
    '<button type="button" class="home-daily-brief-contact-draft"' +
    ` data-brief-contact="${escapeHtml(row.key)}" data-kind="${escapeHtml(row.kind)}"` +
    ` aria-label="${label} to ${escapeHtml(row.name)}"${busy ? ' disabled' : ''}>${label}</button>`
  );
}

/**
 * The section, or nothing when nobody is left in it.
 *
 * @param {object|null} answer the server's answer
 * @param {object} [view] what only this page knows
 * @param {boolean} [view.busy] a press is on its way
 * @param {{key: string, line: string}|null} [view.problem] why the last press
 *   made no card, and on which row
 */
export function briefContactsHTML(answer, view = {}) {
  const rows = Array.isArray(answer?.rows) ? answer.rows : [];
  if (!rows.length) return '';
  const { problem = null, busy = false } = view;
  const hire = answer.say_hi || {};
  const options = { canWrite: hire.ready === true, busy };
  return (
    '<section class="home-daily-brief-section home-daily-brief-contacts" aria-label="Contacts">' +
    '<h3 class="home-daily-brief-section-title">Contacts</h3>' +
    '<ul class="home-daily-brief-list">' +
    rows
      .map(
        row =>
          '<li class="home-daily-brief-item home-daily-brief-contact">' +
          '<div class="home-daily-brief-contact-who">' +
          `<strong class="home-daily-brief-item-title">${escapeHtml(row.name)}</strong>` +
          `<span class="home-daily-brief-item-ws">${escapeHtml(row.app)}</span>` +
          `<p class="home-daily-brief-item-fact">${escapeHtml(reasonOf(row, answer.today))}</p>` +
          (problem?.key === row.key
            ? `<p class="home-daily-brief-contact-problem" role="alert">${escapeHtml(problem.line)}</p>`
            : '') +
          `</div>${buttonHTML(row, options)}</li>`
      )
      .join('') +
    '</ul>' +
    (hire.line && rows.some(row => !row.wrote_today)
      ? `<p class="home-daily-brief-contact-line">${escapeHtml(hire.line)}${
          hire.href ? ` <a href="${escapeHtml(hire.href)}">${escapeHtml(hire.label)}</a>` : ''
        }</p>`
      : '') +
    '</section>'
  );
}

/** The place in a brief that the section goes to, when the brief has rows. */
export function briefContactsSlot(content) {
  return Array.isArray(content?.contacts) && content.contacts.length
    ? '<div data-brief-contacts></div>'
    : '';
}

/**
 * The section of the brief on one surface.
 *
 * @param {object} [page]
 * @param {() => void} [page.leave] close the surface
 * @param {(id: string) => Promise<boolean>} [page.converse] show a conversation
 */
export class BriefContacts {
  constructor({ leave = () => {}, converse = openInDrawer } = {}) {
    this.leave = leave;
    this.converse = converse;
    this.slot = null;
    this.answer = null;
    this.busy = false;
    this.problem = null;
    this.reads = 0;
    // A card in the drawer ended Sent, so someone reads "You wrote today" now.
    globalThis.document?.addEventListener?.('ori:message-sent', () => void this.read());
  }

  // show takes the place in a brief that was just drawn, or null when the brief
  // on screen has none.
  show(slot) {
    this.slot = slot || null;
    this.answer = null;
    this.problem = null;
    this.slot?.addEventListener?.('click', event => {
      const button = event.target?.closest?.('[data-brief-contact]');
      if (button) void this.draft(button.dataset.briefContact, button.dataset.kind);
    });
    return this.read();
  }

  // clear takes the rows off the page before the brief is read again: since they
  // were drawn he may have written to somebody, or disconnected Beeper.
  clear() {
    if (this.slot) this.slot.innerHTML = '';
    void this.show(null);
  }

  // Drawing replaces the buttons, so the keyboard goes back to the one it was on.
  draw() {
    if (!this.slot) return;
    const on = this.slot.contains?.(document.activeElement)
      ? document.activeElement.dataset?.briefContact
      : '';
    this.slot.innerHTML = briefContactsHTML(this.answer, this);
    if (on) this.focus(on);
  }

  focus(key) {
    const buttons = [...(this.slot?.querySelectorAll?.('[data-brief-contact]') || [])];
    buttons.find(button => button.dataset.briefContact === key)?.focus();
  }

  // draft asks for a message card about one row and opens the assistant's
  // conversation on it. It names the row and the kind, never a person or words.
  // The card sends, not this press. Without a card the row says why, and stays.
  async draft(key, kind) {
    if (this.busy) return;
    const { slot } = this;
    let line = '';
    let conversation = '';
    if (window.OriAskRouting?.getState?.().busy) {
      line = 'Your assistant is writing a reply. Try again when it is done.';
    } else {
      this.busy = true;
      this.problem = null;
      this.draw();
      try {
        const response = await fetch(`/api/contacts/brief/${encodeURIComponent(key)}/draft`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ kind })
        });
        const said = await response.json().catch(() => ({}));
        if (response.ok) conversation = String(said.conversation_id || '');
        if (!conversation) line = String(said.message || 'Ori could not do that. Try again.');
      } catch {
        line = 'Ori did not answer. Try again.';
      }
      this.busy = false;
    }
    if (conversation) {
      this.draw();
      this.leave();
      await this.converse(conversation);
      return;
    }
    const here = slot === this.slot; // else another brief is on screen by now
    if (here) this.problem = { key, line };
    this.draw();
    if (here) this.focus(key);
  }

  async read() {
    const read = ++this.reads;
    if (!this.slot) return;
    let answer = null;
    try {
      const response = await fetch('/api/contacts/brief');
      if (response?.ok) answer = await response.json();
    } catch {
      answer = null;
    }
    if (read !== this.reads) return; // another brief, or a newer answer
    this.answer = answer;
    this.draw();
  }
}
