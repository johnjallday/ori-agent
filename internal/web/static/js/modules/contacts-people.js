// contacts-people.js — the Contacts station's list: Keep close, and Everyone
// else folded under it.
//
// Who is on it, in what order and who has gone quiet are the server's answer
// (GET /api/contacts/people). This only puts it into words.

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const midnight = date => new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** When a person and he last talked, in the words of a row. */
export function lastWords(person, now = new Date()) {
  const at = person?.last_talked ? new Date(person.last_talked) : null;
  if (!at || Number.isNaN(at.getTime())) return 'Beeper names no date';
  const days = Math.round((midnight(now) - midnight(at)) / 86400000);
  const year = at.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' };
  const date = () => at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...year });
  if (person.quiet) return `Nothing since ${date()}`;
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 14) return '1 week ago';
  if (days <= 31) return `${Math.floor(days / 7)} weeks ago`;
  return date();
}

function rowHTML(person, close, { canSayHi, busy }) {
  const key = escapeHtml(person.key);
  const name = escapeHtml(person.name);
  return (
    `<li class="ws-cmd-contacts-person${person.quiet ? ' is-quiet' : ''}">` +
    '<label class="ws-cmd-contacts-pick">' +
    `<input type="checkbox" data-cmd-modal-action="contacts-keep-close" data-cmd-id="${key}"` +
    `${close ? ' checked' : ''} aria-label="Keep ${name} on ${escapeHtml(person.app)} close">` +
    `<span class="ws-cmd-contacts-who"><strong>${name}</strong><span>${escapeHtml(person.app)}</span></span>` +
    '</label>' +
    `<span class="ws-cmd-contacts-last">${escapeHtml(lastWords(person))}</span>` +
    (person.quiet && canSayHi
      ? `<span class="ws-cmd-calendar-actions"><button type="button" class="ws-cmd-calendar-primary" data-cmd-modal-action="contacts-say-hi" data-cmd-id="${key}" aria-label="Say hi to ${name}"${busy ? ' disabled' : ''}>Say hi</button></span>`
      : '') +
    '</li>'
  );
}

// What Keep close says when it holds nobody.
function nobodyClose(list, { counting, notCounted }) {
  if (counting) return 'Looking for the people you talk to most…';
  if (notCounted) {
    return 'Ori could not count who you talk to most. Tick the people you want to keep close.';
  }
  if (!list.others.length) return '';
  return 'Nobody here yet. Tick the people you want to keep close.';
}

/**
 * The two parts of the list.
 *
 * @param {object|null} list the server's answer
 * @param {object} view what only this page knows
 * @param {boolean} [view.reading] Beeper's chat list is being read
 * @param {boolean} [view.counting] the suggestion is being made
 * @param {boolean} [view.notCounted] it could not be made
 * @param {boolean} [view.everyone] Everyone else is open
 * @param {boolean} [view.busy] a Say hi is on its way
 */
export function contactsPeopleHTML(list, view = {}) {
  if (!list?.read_at) {
    return view.reading
      ? '<p class="ws-cmd-contacts-line" role="status">Reading who you talk to in Beeper…</p>'
      : '';
  }
  const { close = [], others = [] } = list;
  if (!close.length && !others.length) {
    return '<p class="ws-cmd-contacts-line" role="status">Nobody to show yet. The people of your one-to-one chats will be here.</p>';
  }
  const hire = list.say_hi || {};
  const options = { canSayHi: hire.ready === true, busy: view.busy };
  const about = [
    String(close.length),
    'quietest first',
    ...(list.picks === 'suggested' ? ['Ori’s suggestion, from who you write to most'] : [])
  ].join(' · ');
  const line = nobodyClose(list, view);
  return (
    '<section class="ws-cmd-contacts-part" aria-label="Keep close">' +
    `<h4>Keep close${close.length ? ` <em>${about}</em>` : ''}</h4>` +
    (close.length
      ? `<ul class="ws-cmd-contacts-list">${close.map(person => rowHTML(person, true, options)).join('')}</ul>`
      : '') +
    (!close.length && line
      ? `<p class="ws-cmd-contacts-line" role="status">${escapeHtml(line)}</p>`
      : '') +
    (hire.line && close.some(person => person.quiet)
      ? `<p class="ws-cmd-contacts-line">${escapeHtml(hire.line)}${
          hire.href ? ` <a href="${escapeHtml(hire.href)}">${escapeHtml(hire.label)}</a>` : ''
        }</p>`
      : '') +
    '</section>' +
    '<section class="ws-cmd-contacts-part" aria-label="Everyone else">' +
    `<button type="button" class="ws-cmd-contacts-fold" data-cmd-modal-action="contacts-everyone" aria-expanded="${Boolean(view.everyone)}">` +
    `<span>Everyone else</span><span>${others.length} <span aria-hidden="true">${view.everyone ? 'Hide ▴' : 'Show ▾'}</span></span></button>` +
    (view.everyone && others.length
      ? `<ul class="ws-cmd-contacts-list is-everyone" data-contacts-scroll>${others.map(person => rowHTML(person, false, options)).join('')}</ul>`
      : '') +
    (list.partial
      ? '<p class="ws-cmd-contacts-line">You have more chats than Ori looks at, so the oldest ones are missing.</p>'
      : '') +
    '</section>'
  );
}
