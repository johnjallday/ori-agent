// contacts-changes.js — the Contacts station's changes to your Mac's Contacts
// app: the line under the list, and Review, which shows one change at a time.
//
// Which changes there are and what became of a press are the server's answers
// (/api/contacts/changes). A press sends the key of a change and nothing else.

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function button(action, label, { id = '', quiet = false, disabled = false, about = '' } = {}) {
  return (
    `<button type="button" class="${quiet ? 'ws-cmd-calendar-quiet' : 'ws-cmd-calendar-primary'}"` +
    ` data-cmd-modal-action="${action}"` +
    (id ? ` data-cmd-id="${escapeHtml(id)}"` : '') +
    (about ? ` aria-label="${escapeHtml(about)}"` : '') +
    `${disabled ? ' disabled' : ''}>${escapeHtml(label)}</button>`
  );
}

// Where Ori stands with the address book, when that is not a count.
const STANDS = Object.freeze({
  no_helper: 'Contacts access needs the Ori app.',
  ask: 'Ori can look in your Mac’s Contacts app for numbers you talk to often that have no contact there.',
  asking: 'macOS is asking whether Ori may use your contacts. Answer there.',
  denied: 'Ori may not look in your Mac’s Contacts app. You can allow it in Privacy Settings.',
  restricted: 'This Mac’s administrator does not let Ori look in the Contacts app.',
  failed: 'Ori could not look in your Mac’s Contacts app.',
  numbers: 'Ori could not read phone numbers in Beeper.',
  unreadable: 'Ori could not open the vault it keeps contact changes in.'
});

const countWords = count =>
  count === 1
    ? '1 number you talk to often has no contact.'
    : `${count} numbers you talk to often have no contact.`;

/**
 * The line under the list, or nothing.
 *
 * @param {object|null} line the server's answer: a state and a count
 * @param {object} [view] what only this page knows
 * @param {boolean} [view.allowing] Allow access was pressed and is not answered
 * @param {boolean} [view.looking] Ori is looking again
 * @param {boolean} [view.connected] Beeper answers; when not, the panel says so
 */
export function changesLineHTML(
  line,
  { allowing = false, looking = false, connected = true } = {}
) {
  const state = allowing ? 'asking' : line?.state;
  const again = button('contacts-look', looking ? 'Looking…' : 'Try again', {
    quiet: true,
    disabled: looking
  });
  let words = STANDS[state] || '';
  let actions = '';
  switch (state) {
    case 'ask':
      actions = button('contacts-allow', 'Allow access');
      break;
    case 'asking':
      actions = allowing ? '' : again;
      break;
    case 'denied':
      actions = button('contacts-privacy', 'Privacy Settings') + again;
      break;
    case 'numbers':
      if (!connected) return '';
      actions = again;
      break;
    case 'failed':
    case 'unreadable':
      actions = again;
      break;
    case 'ready':
      if (line.count > 0) {
        words = countWords(line.count);
        actions = button('contacts-review', 'Review');
      } else if (line.undoable > 0) {
        words = `Ori added ${line.undoable === 1 ? '1 number' : `${line.undoable} numbers`} to your Mac’s Contacts app.`;
        actions = button('contacts-review', 'Show', { quiet: true });
      }
      break;
    default:
  }
  if (!words) return '';
  return (
    '<div class="ws-cmd-contacts-stale ws-cmd-contacts-changes" role="status" data-contacts-changes>' +
    `<span>${escapeHtml(words)}</span>` +
    (actions ? `<span class="ws-cmd-calendar-actions">${actions}</span>` : '') +
    '</div>'
  );
}

/** A number in the groups a person reads. It adds and drops no digit. */
export function readableNumber(number) {
  const parts = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(number);
  return parts ? `+1 ${parts.slice(1).join(' ')}` : String(number ?? '');
}

// What a press came to, when the card does not show it by itself.
const ADD_ENDED = Object.freeze({
  added: 'Added.',
  found:
    'The number is in your Mac’s Contacts app. Ori got no answer about adding it, so it can’t take it back for you.',
  changed: 'Your Mac’s Contacts app is not as it was, so Ori added nothing.',
  refused: 'Not added. The Contacts app did not take it.',
  unclear: 'Ori could not tell whether it was added. Look in the Contacts app.',
  no_access: 'Not added.'
});
const UNDO_ENDED = Object.freeze({
  removed: 'Taken back.',
  changed: 'Ori can’t tell that this is still just as it added it, so it removed nothing.',
  refused: 'Not removed. The Contacts app did not take it.',
  unclear: 'Ori could not tell whether it was removed. Look in the Contacts app.',
  no_access: 'Not removed.'
});

/** How a press ended, in words. */
export function endedWords(press, done) {
  const words = (press === 'undo' ? UNDO_ENDED : ADD_ENDED)[done?.outcome] || '';
  const why = done?.outcome === 'no_access' ? STANDS[done.state] || '' : '';
  return [words, why].filter(Boolean).join(' ');
}

/**
 * Review as it opens.
 *
 * review.passed are the keys that were decided on or left, review.card is the
 * change shown, and review.made is true once it was added.
 */
export function openReview(answer) {
  return nextChange({ passed: [], ...takeIn(answer) });
}

const takeIn = answer => ({
  state: answer.state,
  changes: Array.isArray(answer.changes) ? answer.changes : [],
  added: Array.isArray(answer.added) ? answer.added : []
});

/** The first change that was not passed yet, or none. */
export function nextChange(review) {
  const card = review.changes.find(change => !review.passed.includes(change.key)) || null;
  return { ...review, card, made: false, over: false, notice: '', error: '', said: '' };
}

/**
 * Review after the server answered a press.
 *
 * The press can have been on another change than the card shows by now: Undo in
 * the list below it, or a Review that was opened again meanwhile. Then the
 * answer is said over the card, with `name`, and the card stays its own.
 */
export function afterPress(review, press, key, answer, name = '') {
  const next = { ...review, ...takeIn(answer), error: '', said: '' };
  const notice = endedWords(press, answer);
  if (review.card?.key !== key) {
    const passed = press === 'undo' ? review.passed.filter(one => one !== key) : review.passed;
    const stands =
      review.made || review.over || next.changes.some(change => change.key === review.card?.key);
    const shown = { ...next, passed };
    return { ...(stands ? shown : nextChange(shown)), said: notice && `${name}: ${notice}` };
  }
  const same = next.changes.find(
    change => change.name === review.card?.name && change.number === review.card?.number
  );
  if (press === 'not-now') return nextChange({ ...next, passed: [...review.passed, key] });
  if (answer.outcome === 'added') {
    return { ...next, passed: [...review.passed, key], made: true, over: false, notice };
  }
  if (press === 'undo' && answer.outcome === 'removed') {
    const passed = review.passed.filter(one => one !== key);
    return { ...next, passed, card: same || null, made: false, over: false, notice };
  }
  if (press === 'undo') {
    return { ...next, made: next.added.some(card => card.key === key), over: true, notice };
  }
  // The same number is offered in another way by now.
  if (answer.outcome === 'changed' && same) return { ...next, card: same, notice };
  return { ...next, passed: [...review.passed, key], over: true, notice };
}

const whereWords = card =>
  `Saved to: your Mac’s Contacts app${card.account ? ` (${card.account})` : ''}.`;

function cardHTML(review, busy, adding) {
  const { card, made, over, notice, passed, changes } = review;
  const left = changes.filter(change => !passed.includes(change.key));
  const decided = passed.includes(card.key);
  const of = passed.length + left.length;
  const place = decided ? passed.length : passed.length + 1;
  const name = escapeHtml(card.name);
  const heading =
    card.kind === 'contact' ? `Add ${name} as a new contact?` : `Add a number to ${name}?`;
  const actions = made
    ? [button('contacts-change-undo', 'Undo', { id: card.key, quiet: true, disabled: busy })]
    : over
      ? []
      : [
          button('contacts-change-not-now', 'Not now', {
            id: card.key,
            quiet: true,
            disabled: busy
          }),
          button('contacts-change-add', adding ? 'Adding…' : 'Add', {
            id: card.key,
            disabled: busy
          })
        ];
  if ((made || over) && left.length) {
    actions.push(button('contacts-change-next', 'Next change', { disabled: busy }));
  }
  return (
    `<h4>Contact change <em>${place} of ${of}</em></h4>` +
    '<div class="ws-cmd-contacts-change">' +
    `<strong>${made || over ? name : heading}</strong>` +
    `<p class="ws-cmd-contacts-adds"><span aria-hidden="true">+</span> mobile <b>${escapeHtml(readableNumber(card.number))}</b></p>` +
    `<p class="ws-cmd-contacts-line">The number you two talk on in ${escapeHtml(card.app)}.</p>` +
    `<p class="ws-cmd-contacts-line">${escapeHtml(whereWords(card))}</p>` +
    (notice ? `<p class="ws-cmd-contacts-ended" role="status">${escapeHtml(notice)}</p>` : '') +
    `<div class="ws-cmd-calendar-actions">${actions.join('')}</div>` +
    '</div>' +
    '<p class="ws-cmd-contacts-line">Ori proposes. Nothing changes until you press Add.</p>'
  );
}

// What Ori added before, each with its Undo.
function addedHTML(review, busy) {
  const added = review.added.filter(card => !(review.made && card.key === review.card?.key));
  if (!added.length) return '';
  return (
    '<section class="ws-cmd-contacts-part" aria-label="Added by Ori"><h4>Added by Ori</h4>' +
    '<ul class="ws-cmd-contacts-list">' +
    added
      .map(
        card =>
          '<li class="ws-cmd-contacts-person"><span class="ws-cmd-contacts-who ws-cmd-contacts-added">' +
          `<strong>${escapeHtml(card.name)}</strong><span>${escapeHtml(readableNumber(card.number))}</span></span>` +
          '<span class="ws-cmd-calendar-actions">' +
          button('contacts-change-undo', 'Undo', {
            id: card.key,
            quiet: true,
            disabled: busy,
            about: `Undo ${card.name}, ${readableNumber(card.number)}`
          }) +
          '</span></li>'
      )
      .join('') +
    '</ul></section>'
  );
}

/** The panel while Review is open. */
export function reviewHTML(review, { pressing = '' } = {}) {
  const busy = Boolean(pressing);
  const nothing =
    (STANDS[review.state] && review.state !== 'ready' && STANDS[review.state]) ||
    'Nothing to decide on.';
  return (
    '<div class="ws-cmd-contacts-people">' +
    '<div class="ws-cmd-calendar-actions ws-cmd-contacts-back">' +
    button('contacts-review-close', '← Back to Contacts', { quiet: true }) +
    '</div>' +
    (review.error
      ? `<p class="ws-cmd-calendar-error" role="alert">${escapeHtml(review.error)}</p>`
      : '') +
    (review.said
      ? `<p class="ws-cmd-contacts-ended ws-cmd-contacts-said" role="status">${escapeHtml(review.said)}</p>`
      : '') +
    '<section class="ws-cmd-contacts-part" aria-label="Contact change">' +
    (review.card
      ? cardHTML(review, busy, pressing === `add ${review.card.key}`)
      : `<p class="ws-cmd-contacts-line" role="status">${escapeHtml(review.notice || nothing)}</p>`) +
    '</section>' +
    addedHTML(review, busy) +
    '</div>'
  );
}
