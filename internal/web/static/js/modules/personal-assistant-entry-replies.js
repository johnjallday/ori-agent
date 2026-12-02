// What the drawer adds under a workspace entry agent's stored reply
// (PRD keep-reply-as-note):
//
//   Keep as a note (FR14–FR29). The latest reply gets a "Keep as a note"
//   button, earlier ones an icon-only one. Pressing it opens one line in
//   place: a name the host filled in (no model), Save note and Cancel. Saving
//   asks the server to keep the stored reply, by id, as a workspace note; the
//   browser never sends the text. A saved reply shows "Kept as a note:" and
//   the note's current name as a link, and keeps showing it after a reload.
//
// Only rows the server stored for the entry agent's conversation qualify: they
// carry the stored message id and session id (data-lead-message-id,
// data-lead-session-id). The owner's messages, host cards, error rows, JSON
// replies and the reply still being written never do (FR15).

import { messageTextOf } from './reply-markdown.js';
import {
  dismissOffer,
  offerView,
  showOffer,
  withdrawOffers
} from './personal-assistant-reply-offer.js';

export const KEEP_LABEL = 'Keep as a note';
export const NAME_REQUIRED = 'Give the note a name.';
export const SAVE_FAILED = 'The note could not be saved. Nothing was saved.';
// No answer came back, so whether it was saved is not known. Trying again is
// safe: the same save never makes a second note.
export const SAVE_UNCONFIRMED =
  'The note could not be saved. Try again: it will not be saved twice.';
export const DEFAULT_NAME_CHARS = 60;

const KEEP_ATTR = 'data-reply-keep';
let problemIDs = 0;
const HOST_CARD_SELECTOR = '[data-folder-agent-chat-card]';

function text(value) {
  return String(value ?? '').trim();
}

/** A JSON object or array keeps today's monospaced treatment (FR10). */
export function isStructuredReply(value) {
  const trimmed = text(value);
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch (_) {
    return false;
  }
}

// Markdown marks removed from one line: links and images keep their words,
// emphasis, code and quote/list/heading/table marks go.
export function plainLine(line) {
  return String(line || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:>\s?|(?:#{1,6}|[-*+]|\d+[.)])\s+)+/, '')
    .replace(/\s#+\s*$/, '')
    .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(\S(?:.*?\S)?)\*(?![\w*])/g, '$1$2')
    .replace(/(^|\W)_(\S(?:.*?\S)?)_(?!\w)/g, '$1$2')
    .replace(/`+/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function withoutTrailingPunctuation(value) {
  return value.replace(/[\s.,;:!?…\-–—]+$/u, '');
}

function cutAtWord(value, limit) {
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  const head = chars.slice(0, limit).join('');
  const space = head.lastIndexOf(' ');
  return space > 0 ? head.slice(0, space) : head;
}

/**
 * The name the field starts with (FR18), made by the host: the first heading,
 * else the first line without Markdown marks cut at a word boundary to 60
 * characters without trailing punctuation, else "Note from <agent>".
 */
export function defaultNoteName(reply, agentName) {
  const lines = String(reply ?? '').split(/\r?\n/);
  const heading = lines.find(line => /^\s{0,3}#{1,6}\s+\S/.test(line));
  const fromHeading = heading ? withoutTrailingPunctuation(plainLine(heading)) : '';
  if (fromHeading) return fromHeading;
  for (const line of lines) {
    if (/^\s*\|?\s*:?-{3,}/.test(line)) continue; // a table's |---| rule
    const plain = plainLine(line);
    if (!plain) continue;
    const name = withoutTrailingPunctuation(cutAtWord(plain, DEFAULT_NAME_CHARS));
    if (name) return name;
  }
  const agent = text(agentName);
  return agent ? `Note from ${agent}` : 'Note';
}

/** Whether a drawn row is a stored entry-agent reply that can be kept. */
export function keepableRow(row) {
  if (!row?.dataset || row.dataset.messageRole !== 'assistant') return false;
  if (!text(row.dataset.leadMessageId) || !text(row.dataset.leadSessionId)) return false;
  if (row.dataset.pendingReply !== undefined) return false;
  const bubble = row.firstElementChild;
  if (!bubble || bubble.querySelector?.(HOST_CARD_SELECTOR)) return false;
  // The folder report's card sits after its row and names the message.
  const id = text(row.dataset.leadMessageId);
  const cards = Array.from(row.parentElement?.querySelectorAll?.(HOST_CARD_SELECTOR) || []);
  if (cards.some(card => card.dataset?.messageId === id)) return false;
  const stored = messageTextOf(row);
  return Boolean(text(stored)) && !isStructuredReply(stored);
}

/** The outcome of a save response, as the line shows it. */
export function keepOutcome(status, body) {
  const receipt = body?.receipt;
  if (status >= 200 && status < 300 && text(receipt?.note_id)) {
    return { kind: 'kept', receipt };
  }
  const message = text(body?.message);
  if (body?.error === 'note_name_required') return { kind: 'name', message: NAME_REQUIRED };
  // A reply that is gone cannot be kept by trying again.
  if (
    body?.error === 'reply_missing' ||
    body?.error === 'reply_not_keepable' ||
    body?.error === 'workspace_unavailable'
  ) {
    return { kind: 'refused', message: message || SAVE_FAILED, retry: false };
  }
  if (status === 0) return { kind: 'failed', message: SAVE_UNCONFIRMED, retry: true };
  return { kind: 'failed', message: message || SAVE_FAILED, retry: true };
}

function newOperationID(win) {
  try {
    if (typeof win?.crypto?.randomUUID === 'function') return win.crypto.randomUUID();
  } catch (_) {
    // Fall through to a local id.
  }
  return `keep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Opens a note the way notes open elsewhere (search-palette.js): the note
// page's tabs, else the notes manager (modal, page or new tab as the owner
// chose), else the note page.
function openNote(event, noteID, win) {
  if (event.defaultPrevented || event.button !== 0) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (typeof win?.NotePage?.openNoteInTab === 'function') {
    event.preventDefault();
    win.NotePage.openNoteInTab(noteID);
  } else if (typeof win?.sessionManager?.openNote === 'function') {
    event.preventDefault();
    win.sessionManager.openNote(noteID);
  }
}

function element(doc, tag, className, words) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (words !== undefined) node.textContent = words;
  return node;
}

function button(doc, label, className) {
  const node = element(
    doc,
    'button',
    `personal-assistant-message__action ${className || ''}`.trim()
  );
  node.type = 'button';
  node.textContent = label;
  return node;
}

/**
 * The Keep line of one reply row. It holds one of three states: the control,
 * the name field, or the receipt.
 */
function keepLine(row, { doc, win, fetchImpl }) {
  const bubble = row.firstElementChild;
  let line = bubble.querySelector(`[${KEEP_ATTR}]`);
  if (line?.oriKeep) return line.oriKeep;
  line = element(doc, 'div', 'personal-assistant-message__keep');
  line.setAttribute(KEEP_ATTR, '');
  bubble.append(line);

  const state = { latest: false, receipt: null, operationID: '', saving: false, typed: '' };

  function messageID() {
    return text(row.dataset.leadMessageId);
  }

  function showControl({ focus = false } = {}) {
    const control = button(doc, '', 'personal-assistant-message__keep-open');
    control.dataset.replyKeepOpen = '';
    const icon = element(doc, 'i', 'bi bi-journal-plus');
    icon.setAttribute('aria-hidden', 'true');
    const label = element(doc, 'span', state.latest ? '' : 'visually-hidden', KEEP_LABEL);
    control.append(icon, label);
    if (!state.latest) {
      control.setAttribute('aria-label', KEEP_LABEL);
      control.title = KEEP_LABEL;
      control.classList.add('personal-assistant-message__keep-open--icon');
    }
    control.addEventListener('click', () => showNameField());
    line.replaceChildren(control);
    line.dataset.replyKeepState = 'control';
    if (focus) control.focus();
  }

  function showNameField() {
    // One operation per opened field: every retry of this save sends it again.
    state.operationID = newOperationID(win);
    const form = element(doc, 'form', 'personal-assistant-message__keep-form');
    form.noValidate = true;
    const input = element(
      doc,
      'input',
      'personal-assistant-message__keep-name form-control form-control-sm'
    );
    input.type = 'text';
    input.setAttribute('aria-label', 'Note name');
    input.autocomplete = 'off';
    input.value = state.typed || defaultNoteName(messageTextOf(row), row.dataset.messageAuthor);
    const save = button(doc, 'Save note', 'personal-assistant-message__keep-save');
    save.type = 'submit';
    const cancel = button(doc, 'Cancel', 'personal-assistant-message__keep-cancel');
    const problem = element(doc, 'p', 'personal-assistant-message__keep-problem');
    problem.setAttribute('role', 'status');
    problem.setAttribute('aria-live', 'polite');
    // The field names its problem, so a screen reader hears why it was refused.
    problem.id = `reply-keep-problem-${++problemIDs}`;
    input.setAttribute('aria-describedby', problem.id);
    form.append(input, save, cancel, problem);
    form.addEventListener('submit', event => {
      event.preventDefault();
      void submit();
    });
    form.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      // Escape closes this line, never the drawer around it.
      event.preventDefault();
      event.stopPropagation();
      close();
    });
    input.addEventListener('input', () => {
      state.typed = input.value;
      if (problem.dataset.kind === 'name' && text(input.value)) showProblem('');
    });
    cancel.addEventListener('click', () => close());
    line.replaceChildren(form);
    line.dataset.replyKeepState = 'naming';
    input.focus();
    input.select?.();

    function close() {
      if (state.saving) return;
      state.typed = '';
      showControl({ focus: true });
    }

    function showProblem(message, { kind = '', retry = false } = {}) {
      problem.replaceChildren();
      problem.dataset.kind = kind;
      if (kind === 'name') input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute?.('aria-invalid');
      if (!message) return;
      problem.append(doc.createTextNode(message));
      if (retry) {
        const again = button(doc, 'Try again', 'personal-assistant-message__keep-retry');
        again.addEventListener('click', () => void submit());
        problem.append(' ', again);
      }
    }

    function busy(on) {
      state.saving = on;
      save.disabled = on;
      cancel.disabled = on;
      input.readOnly = on;
      form.setAttribute('aria-busy', on ? 'true' : 'false');
    }

    async function submit() {
      if (state.saving) return;
      const name = text(input.value);
      if (!name) {
        showProblem(NAME_REQUIRED, { kind: 'name' });
        input.focus();
        return;
      }
      busy(true);
      showProblem('');
      let outcome;
      try {
        const response = await fetchImpl(
          `/api/sessions/${encodeURIComponent(row.dataset.leadSessionId)}/reply-notes`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({ message_id: messageID(), name, operation_id: state.operationID })
          }
        );
        let body = null;
        try {
          body = await response.json();
        } catch (_) {
          body = null;
        }
        outcome = keepOutcome(response.status, body);
      } catch (_) {
        outcome = keepOutcome(0, null);
      } finally {
        busy(false);
      }
      if (outcome.kind === 'kept') {
        state.typed = '';
        showReceipt(outcome.receipt, { focus: true });
        return;
      }
      showProblem(outcome.message, { kind: outcome.kind, retry: outcome.retry === true });
      input.focus();
    }
  }

  function showReceipt(receipt, { focus = false } = {}) {
    state.receipt = receipt;
    const words = element(doc, 'p', 'personal-assistant-message__keep-receipt');
    const link = element(doc, 'a', 'personal-assistant-message__keep-link', text(receipt.name));
    link.href = text(receipt.href) || `/notes/${encodeURIComponent(receipt.note_id)}`;
    link.addEventListener('click', event => openNote(event, text(receipt.note_id), win));
    words.append(doc.createTextNode('Kept as a note: '), link);
    line.replaceChildren(words);
    line.dataset.replyKeepState = 'kept';
    if (focus) link.focus();
  }

  const api = {
    line,
    setLatest(latest) {
      const changed = state.latest !== latest;
      state.latest = latest;
      if (line.dataset.replyKeepState === 'control' && changed) showControl();
    },
    setReceipt(receipt) {
      if (receipt) {
        // The note's current name after a rename elsewhere (FR26).
        if (line.dataset.replyKeepState !== 'naming') showReceipt(receipt);
      } else if (line.dataset.replyKeepState === 'kept' || !line.dataset.replyKeepState) {
        // Deleted elsewhere: the reply is keepable again.
        state.receipt = null;
        showControl();
      }
    }
  };
  line.oriKeep = api;
  return api;
}

/**
 * Draws the reply's offer (FR35) under its Keep line. Pressing sends through
 * the drawer's own Send; "Not now" is recorded for the reply's conversation.
 */
function drawOffer(conversation, offer, { doc, win, fetchImpl }) {
  const view = offerView(offer);
  if (!view?.messageID) return null;
  const row = Array.from(conversation.children || []).find(
    node => text(node?.dataset?.leadMessageId) === view.messageID
  );
  const sessionID = text(row?.dataset?.leadSessionId);
  if (!row || !sessionID) return null;
  return showOffer(conversation, row, offer, {
    doc,
    send: value => win?.PersonalAssistantPanel?.sendPrepared?.(value) ?? false,
    dismiss: () => dismissOffer(sessionID, view.messageID, { fetchImpl }),
    // Focus returns to the message box rather than falling to the page.
    afterClose: () => {
      const input = doc.getElementById?.('personalAssistantInput');
      if (input && !input.disabled) input.focus();
    }
  });
}

/**
 * Draws Keep on every keepable reply in the drawer's thread, and the latest
 * reply's offer. `notes` are the session read's reply_notes (pass undefined to
 * leave receipts as they are, as after a new reply); `offer` is the session
 * read's reply_offer, or a new reply's. Returns the rows decorated.
 */
export function decorateEntryReplies(
  conversation,
  {
    notes,
    offer,
    doc = globalThis.document,
    win = globalThis.window,
    fetchImpl = typeof fetch === 'function' ? (url, init) => fetch(url, init) : null
  } = {}
) {
  if (!conversation || !doc || !fetchImpl) return [];
  const children = Array.from(conversation.children || []);
  const rows = children.filter(keepableRow);
  // A row that stopped qualifying (a host card attached to it) loses its line.
  for (const row of children) {
    if (rows.includes(row)) continue;
    const stale = row.firstElementChild?.querySelector?.(`[${KEEP_ATTR}]`);
    if (stale && stale.dataset.replyKeepState !== 'naming') stale.remove();
  }
  const byMessage = new Map();
  if (Array.isArray(notes)) {
    for (const note of notes)
      if (text(note?.message_id)) byMessage.set(text(note.message_id), note);
  }
  rows.forEach((row, index) => {
    const keep = keepLine(row, { doc, win, fetchImpl });
    keep.setLatest(index === rows.length - 1);
    if (Array.isArray(notes))
      keep.setReceipt(byMessage.get(text(row.dataset.leadMessageId)) || null);
    else if (!keep.line.dataset.replyKeepState) keep.setReceipt(null);
  });
  if (offer) drawOffer(conversation, offer, { doc, win, fetchImpl });
  return rows;
}

// The drawer's classic work controller (dashboard.js) reaches this through
// one global: when a new reply arrives, and when the owner sends anything
// (which withdraws an offer, FR39).
if (typeof window !== 'undefined') {
  window.PersonalAssistantEntryReplies = Object.freeze({
    decorate: (conversation, options) => decorateEntryReplies(conversation, options),
    withdrawOffers: conversation => withdrawOffers(conversation)
  });
}
