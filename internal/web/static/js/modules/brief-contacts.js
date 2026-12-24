// brief-contacts.js — the Contacts section of today's brief: who has a birthday
// in the coming days, and who in Keep close has gone quiet.
//
// The brief itself names nobody. It says only that there are rows, and this
// asks the server who they are now (GET /api/contacts/brief). Without an answer,
// or with nobody left in it, there is no section and no word about why.

import { lastWords } from './contacts-people.js';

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

/** The section, or nothing when nobody is left in it. */
export function briefContactsHTML(answer) {
  const rows = Array.isArray(answer?.rows) ? answer.rows : [];
  if (!rows.length) return '';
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
          '</div></li>'
      )
      .join('') +
    '</ul></section>'
  );
}

/** The place in a brief that the section goes to, when the brief has rows. */
export function briefContactsSlot(content) {
  return Array.isArray(content?.contacts) && content.contacts.length
    ? '<div data-brief-contacts></div>'
    : '';
}

/** The section of the brief on one surface. */
export class BriefContacts {
  constructor() {
    this.slot = null;
    this.answer = null;
    this.reads = 0;
    // A card in the drawer ended Sent, so someone reads "You wrote today" now.
    globalThis.document?.addEventListener?.('ori:message-sent', () => void this.read());
  }

  // show takes the place in a brief that was just drawn, or null when the brief
  // on screen has none.
  show(slot) {
    this.slot = slot || null;
    this.answer = null;
    return this.read();
  }

  draw() {
    if (this.slot) this.slot.innerHTML = briefContactsHTML(this.answer);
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
