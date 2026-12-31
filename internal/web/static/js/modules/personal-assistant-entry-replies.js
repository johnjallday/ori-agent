// What the drawer adds under a workspace entry agent's stored reply
// (PRD keep-reply-as-note):
//
//   Turn into a note (FR14–FR29). The latest reply gets a "Turn into a note"
//   button, earlier ones an icon-only one. Pressing it asks the agent to
//   organize the reply into a note (one model call, "Organizing the note…",
//   Cancel). Then one line opens in place: the name field holding the agent's
//   title, Save note and Cancel. Saving sends the organized note with the
//   reply's id, and the server makes one workspace note. If the agent cannot
//   organize it, the owner can try again or save the reply as written. A saved
//   reply shows "Turned into a note:" and the note's current name as a link,
//   and keeps showing it after a reload.
//
//   Receipts for saves (conversation-note FR1–FR10). A reply whose turn
//   created or changed a note shows "Saved as a note:" or "Updated:" and the
//   note's link in place of the button, one line per note in the order saved.
//   A typed "save that as a note" or "add it to the note" puts "Turned into a
//   note:" or "Added to:" on the reply it saved. The records come from the
//   chat reply (newNotes) and from the session read (notes).
//
//   Undo (FR11–FR19). A receipt for a changed note carries "Undo" while that
//   change is still the note's latest; the server checks again on press.
//
//   Add to the conversation's note (FR20–FR34). Once the conversation has a
//   note, a reply's button reads "Add to <note>" with "New note instead"
//   (#946's flow) beside it; earlier replies get "Add to a note" as an icon
//   that opens the pair. Adding is one model call, then the receipt "Added
//   to:" with Undo.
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

export const TURN_LABEL = 'Turn into a note';
export const ORGANIZING = 'Organizing the note…';
export const ORGANIZE_FAILED = 'The reply could not be organized. Nothing was saved.';
export const RECEIPT_WORDS = 'Turned into a note: ';
// What each reply record says happened (conversation-note FR3, FR9): the
// owner turned the reply into a note, the reply's turn created or changed a
// note, or the owner added the reply to the note.
export const RECEIPT_WORDS_BY_KIND = Object.freeze({
  turned: RECEIPT_WORDS,
  saved: 'Saved as a note: ',
  updated: 'Updated: ',
  added: 'Added to: '
});
// Undo, once, from the reply that changed the note (conversation-note FR12–FR17).
export const UNDO_LABEL = 'Undo';
export const UNDO_CHANGED = 'This note has changed since, so it was not undone.';
export const UNDO_FAILED = 'The note could not be undone. Nothing was changed.';
export const NOTE_GONE = 'That note no longer exists. Nothing was changed.';
export const undoneWords = name => `Undone. ${text(name) || 'The note'} is as it was before.`;
// Add to the conversation's note (conversation-note FR20–FR34).
export const ADD_A_NOTE = 'Add to a note';
export const NEW_NOTE_LABEL = 'New note instead';
export const ADDING = 'Adding to the note…';
export const ADD_FAILED = 'The reply could not be added. Nothing was changed.';
export const ADD_CHANGED = 'The note changed while the reply was being added. Nothing was changed.';
export const ADD_NAME_CHARS = 40;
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

/**
 * The outcome of asking the agent to organize a reply. Anything but a reply
 * that is gone can be tried again or saved as written.
 */
export function draftOutcome(status, body) {
  const draft = body?.draft;
  if (status >= 200 && status < 300 && text(draft?.content)) {
    return { kind: 'draft', draft: { title: text(draft.title), content: text(draft.content) } };
  }
  const message = text(body?.message);
  if (
    body?.error === 'reply_missing' ||
    body?.error === 'reply_not_keepable' ||
    body?.error === 'workspace_unavailable'
  ) {
    return { kind: 'refused', message: message || ORGANIZE_FAILED, retry: false, asWritten: false };
  }
  return {
    kind: 'failed',
    message: (status !== 0 && message) || ORGANIZE_FAILED,
    retry: true,
    asWritten: true
  };
}

function newAbortController(win) {
  const Controller = win?.AbortController || globalThis.AbortController;
  return typeof Controller === 'function' ? new Controller() : null;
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

/** The outcome of pressing Undo, as the line shows it. */
export function undoOutcome(status, body) {
  if (status >= 200 && status < 300 && text(body?.undone?.note_id)) {
    return {
      kind: 'undone',
      name: text(body.undone.name),
      records: Array.isArray(body.reply_notes) ? body.reply_notes : [],
      conversationNote: body.conversation_note || null
    };
  }
  if (body?.error === 'note_changed') return { kind: 'changed', message: UNDO_CHANGED };
  if (body?.error === 'note_missing') return { kind: 'missing', message: NOTE_GONE };
  return { kind: 'failed', message: UNDO_FAILED };
}

/** "Add to <note name>", the name cut at 40 characters with "…" (FR22). */
export function addLabel(name) {
  const chars = Array.from(text(name));
  const shown =
    chars.length > ADD_NAME_CHARS
      ? `${chars.slice(0, ADD_NAME_CHARS).join('').trimEnd()}…`
      : text(name);
  return `Add to ${shown}`;
}

/**
 * The outcome of "Add to <note>", as the line shows it. `conversationNote` is
 * undefined when the answer says nothing about it, null when the conversation
 * has no note now.
 */
export function addOutcome(status, body) {
  const named = body && Object.prototype.hasOwnProperty.call(body, 'conversation_note');
  const conversationNote = named ? body.conversation_note || null : undefined;
  if (status >= 200 && status < 300 && text(body?.receipt?.note_id)) {
    return {
      kind: 'added',
      receipt: body.receipt,
      records: Array.isArray(body.reply_notes) ? body.reply_notes : [],
      conversationNote
    };
  }
  const error = body?.error;
  if (error === 'note_changed_while_adding') {
    return { kind: 'changed', message: ADD_CHANGED, conversationNote };
  }
  if (error === 'note_missing') {
    // The note is gone: the line offers what the conversation now calls for (FR31).
    return { kind: 'moved', message: NOTE_GONE, conversationNote: conversationNote ?? null };
  }
  if (error === 'not_conversation_note' || error === 'reply_kept') {
    return {
      kind: 'moved',
      message: text(body?.message) || ADD_FAILED,
      conversationNote: conversationNote ?? null
    };
  }
  if (
    error === 'reply_missing' ||
    error === 'reply_not_keepable' ||
    error === 'workspace_unavailable'
  ) {
    return { kind: 'refused', message: text(body?.message) || ADD_FAILED };
  }
  return { kind: 'failed', message: ADD_FAILED, conversationNote };
}

// The conversation's note per drawn thread (FR20): the note "Add to" names,
// with the session it belongs to, so a thread reused for another conversation
// never offers the last one's note. Unknown until a session read, a new reply
// or a save says what it is.
const conversationNotes = new WeakMap();

function conversationNoteOf(row) {
  const conversation = row?.parentElement;
  const known = conversation && conversationNotes.get(conversation);
  if (!known || known.sessionID !== text(row?.dataset?.leadSessionId)) return null;
  return known.note;
}

/**
 * Records the thread's conversation's note for one session. Lines that show
 * their buttons redraw when it changes, so they name the note it is now.
 */
function setConversationNote(conversation, note, sessionID) {
  if (!conversation || note === undefined) return;
  const next =
    note && text(note.note_id)
      ? { note_id: text(note.note_id), name: text(note.name), href: text(note.href) }
      : null;
  const known = conversationNotes.get(conversation);
  const before = known?.sessionID === text(sessionID) ? known.note : undefined;
  conversationNotes.set(conversation, { sessionID: text(sessionID), note: next });
  if (before !== undefined && before?.note_id === next?.note_id && before?.name === next?.name) {
    return;
  }
  for (const node of Array.from(conversation.children || [])) {
    node.firstElementChild?.querySelector?.(`[${KEEP_ATTR}]`)?.oriKeep?.refreshControl?.();
  }
}

/** The words a receipt starts with, by what happened. */
export function receiptWords(kind) {
  return RECEIPT_WORDS_BY_KIND[text(kind)] || RECEIPT_WORDS;
}

/**
 * Tells the page a reply saved, changed, undid or added to a note. The
 * workspace page reloads its notes on these events (workspace-detail.js), so
 * its Notes show the change without a reload. No workspace is named: the page
 * open beside the drawer reloads its own notes.
 */
export function announceNotesChanged(win, created) {
  const bus = win?.EventBus || globalThis.EventBus;
  if (typeof bus?.emit !== 'function') return;
  try {
    bus.emit(created ? 'note:created' : 'note:updated', {});
  } catch (_) {
    // A page listener's failure never breaks the reply's line.
  }
}

/** Records grouped by reply, each reply's in the order saved. */
function recordsByMessage(records) {
  const byMessage = new Map();
  if (!Array.isArray(records)) return byMessage;
  for (const record of records) {
    const id = text(record?.message_id);
    if (!id || !text(record?.note_id)) continue;
    if (!byMessage.has(id)) byMessage.set(id, []);
    byMessage.get(id).push(record);
  }
  return byMessage;
}

/**
 * The note line of one reply row. It holds one state at a time: the control,
 * organizing, a reply the agent could not organize, the name field, or the
 * receipts (one per note the reply is linked to).
 */
function keepLine(row, { doc, win, fetchImpl }) {
  const bubble = row.firstElementChild;
  let line = bubble.querySelector(`[${KEEP_ATTR}]`);
  if (line?.oriKeep) return line.oriKeep;
  line = element(doc, 'div', 'personal-assistant-message__keep');
  line.setAttribute(KEEP_ATTR, '');
  bubble.append(line);

  const state = {
    latest: false,
    receipts: [],
    undoing: false,
    operationID: '',
    saving: false,
    typed: '',
    // The agent's organized note, kept while the page is open so pressing
    // again after Cancel reopens it without another model call.
    draft: null,
    // The organizing request in flight; replaced or cleared when it is
    // cancelled, so a late answer is ignored.
    organizing: null,
    // The add in flight, likewise (FR24).
    adding: null
  };

  function messageID() {
    return text(row.dataset.leadMessageId);
  }

  function sessionPath() {
    return `/api/sessions/${encodeURIComponent(row.dataset.leadSessionId)}`;
  }

  function stopOrganizing() {
    state.organizing?.abort?.();
    state.organizing = null;
  }

  function stopAdding() {
    state.adding?.abort?.();
    state.adding = null;
  }

  // Escape closes this line, never the drawer around it.
  function onEscape(node, close) {
    node.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close();
    });
  }

  // A sentence the line says before its control or receipts, announced.
  function noticeOf(words) {
    if (!words) return [];
    const notice = element(doc, 'p', 'personal-assistant-message__keep-status', words);
    notice.dataset.replyKeepNotice = '';
    notice.setAttribute('role', 'status');
    notice.setAttribute('aria-live', 'polite');
    return [notice];
  }

  /**
   * The reply's button: "Turn into a note" while the conversation has no
   * note, else "Add to <note>" and "New note instead" (FR21, FR22).
   */
  function showControl({ focus = false, notice = '' } = {}) {
    const note = conversationNoteOf(row);
    if (note) {
      showAddChoice(note, { focus, notice });
      return;
    }
    const control = button(doc, '', 'personal-assistant-message__keep-open');
    control.dataset.replyKeepOpen = '';
    const icon = element(doc, 'i', 'bi bi-journal-plus');
    icon.setAttribute('aria-hidden', 'true');
    const label = element(doc, 'span', state.latest ? '' : 'visually-hidden', TURN_LABEL);
    control.append(icon, label);
    if (!state.latest) {
      control.setAttribute('aria-label', TURN_LABEL);
      control.title = TURN_LABEL;
      control.classList.add('personal-assistant-message__keep-open--icon');
    }
    control.addEventListener('click', () => void organize());
    line.replaceChildren(...noticeOf(notice), control);
    line.dataset.replyKeepState = 'control';
    if (focus) control.focus();
  }

  function cancelToControl() {
    stopOrganizing();
    stopAdding();
    showControl({ focus: true });
  }

  /**
   * "Add to <note>" in the outlined style and the quieter "New note instead".
   * An earlier reply shows one icon-only "Add to a note" until pressed; then
   * the pair opens with Cancel (`opened`).
   */
  function showAddChoice(note, { focus = false, notice = '', opened = false } = {}) {
    if (!state.latest && !opened) {
      const choose = button(
        doc,
        '',
        'personal-assistant-message__keep-open personal-assistant-message__keep-open--icon'
      );
      choose.dataset.replyKeepChoose = '';
      const icon = element(doc, 'i', 'bi bi-journal-plus');
      icon.setAttribute('aria-hidden', 'true');
      choose.append(icon, element(doc, 'span', 'visually-hidden', ADD_A_NOTE));
      choose.setAttribute('aria-label', ADD_A_NOTE);
      choose.title = ADD_A_NOTE;
      choose.addEventListener('click', () =>
        showAddChoice(conversationNoteOf(row) || note, { focus: true, opened: true })
      );
      line.replaceChildren(...noticeOf(notice), choose);
      line.dataset.replyKeepState = 'control';
      if (focus) choose.focus();
      return;
    }
    const wrap = element(doc, 'div', 'personal-assistant-message__keep-choice');
    const add = button(
      doc,
      '',
      'personal-assistant-message__keep-open personal-assistant-message__keep-add'
    );
    add.dataset.replyKeepAdd = '';
    const icon = element(doc, 'i', 'bi bi-journal-plus');
    icon.setAttribute('aria-hidden', 'true');
    add.append(icon, element(doc, 'span', '', addLabel(note.name)));
    // The whole name, however long the button's cut (FR22).
    add.setAttribute('aria-label', `Add to ${note.name}`);
    add.title = `Add to ${note.name}`;
    // One add per press: a second press while one is in flight does nothing.
    add.addEventListener('click', () => {
      if (!state.adding) void addToNote(note);
    });
    const instead = button(doc, NEW_NOTE_LABEL, 'personal-assistant-message__keep-new');
    instead.dataset.replyKeepNew = '';
    instead.addEventListener('click', () => void organize());
    wrap.append(add, instead);
    if (opened) {
      const cancel = button(doc, 'Cancel', 'personal-assistant-message__keep-cancel');
      cancel.addEventListener('click', () => showControl({ focus: true }));
      wrap.append(cancel);
      onEscape(wrap, () => showControl({ focus: true }));
    }
    line.replaceChildren(...noticeOf(notice), wrap);
    line.dataset.replyKeepState = opened ? 'choosing' : 'control';
    if (focus) add.focus();
  }

  /**
   * Asks the agent to write the conversation's note again with this reply in
   * it; the host saves at once (FR24–FR31). Try again repeats the same
   * operation, so a lost answer never adds twice (FR29).
   */
  async function addToNote(note, { operationID = '' } = {}) {
    stopOrganizing();
    stopAdding();
    const operation = operationID || newOperationID(win);
    const controller = newAbortController(win) || {};
    state.adding = controller;

    const wrap = element(doc, 'div', 'personal-assistant-message__keep-organizing');
    const status = element(doc, 'p', 'personal-assistant-message__keep-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const spinner = element(doc, 'span', 'spinner-border spinner-border-sm');
    spinner.setAttribute('aria-hidden', 'true');
    status.append(spinner, element(doc, 'span', '', ADDING));
    const cancel = button(doc, 'Cancel', 'personal-assistant-message__keep-cancel');
    cancel.addEventListener('click', cancelToControl);
    wrap.append(status, cancel);
    onEscape(wrap, cancelToControl);
    line.replaceChildren(wrap);
    line.dataset.replyKeepState = 'adding';
    cancel.focus();

    let outcome;
    try {
      const response = await fetchImpl(`${sessionPath()}/reply-notes/add`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          message_id: messageID(),
          note_id: text(note.note_id),
          operation_id: operation
        }),
        signal: controller.signal
      });
      let body = null;
      try {
        body = await response.json();
      } catch (_) {
        body = null;
      }
      outcome = addOutcome(response.status, body);
    } catch (_) {
      outcome = addOutcome(0, null);
    }
    // Cancelled, or another tab's receipt arrived: this answer is not wanted.
    if (state.adding !== controller) return;
    state.adding = null;
    setConversationNote(row.parentElement, outcome.conversationNote, row.dataset.leadSessionId);
    if (outcome.kind === 'added') {
      announceNotesChanged(win, false);
      const records = outcome.records.filter(r => text(r?.note_id));
      showReceipts(records.length ? records : [{ kind: 'added', undo: true, ...outcome.receipt }], {
        focus: true
      });
      return;
    }
    if (outcome.kind === 'moved' || outcome.kind === 'refused') {
      showControl({ focus: true, notice: outcome.message });
      return;
    }
    showAddProblem(outcome, () =>
      addToNote(conversationNoteOf(row) || note, { operationID: operation })
    );
  }

  // The note changed meanwhile (FR27), or the agent could not write it
  // (FR28): nothing changed; try again, make a new note, or cancel.
  function showAddProblem(outcome, again) {
    const wrap = element(doc, 'div', 'personal-assistant-message__keep-organizing');
    const problem = element(doc, 'p', 'personal-assistant-message__keep-problem', outcome.message);
    problem.setAttribute('role', 'status');
    problem.setAttribute('aria-live', 'polite');
    const retry = button(doc, 'Try again', 'personal-assistant-message__keep-retry');
    retry.addEventListener('click', () => void again());
    const actions = [retry];
    if (outcome.kind === 'failed') {
      const instead = button(doc, NEW_NOTE_LABEL, 'personal-assistant-message__keep-new');
      instead.dataset.replyKeepNew = '';
      instead.addEventListener('click', () => void organize());
      actions.push(instead);
    }
    const cancel = button(doc, 'Cancel', 'personal-assistant-message__keep-cancel');
    cancel.addEventListener('click', cancelToControl);
    actions.push(cancel);
    wrap.append(problem, ...actions);
    onEscape(wrap, cancelToControl);
    line.replaceChildren(wrap);
    line.dataset.replyKeepState = 'add-failed';
    retry.focus();
  }

  async function organize() {
    if (state.draft) {
      showNameField(state.draft);
      return;
    }
    stopOrganizing();
    const controller = newAbortController(win) || {};
    state.organizing = controller;

    const wrap = element(doc, 'div', 'personal-assistant-message__keep-organizing');
    const status = element(doc, 'p', 'personal-assistant-message__keep-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const spinner = element(doc, 'span', 'spinner-border spinner-border-sm');
    spinner.setAttribute('aria-hidden', 'true');
    status.append(spinner, element(doc, 'span', '', ORGANIZING));
    const cancel = button(doc, 'Cancel', 'personal-assistant-message__keep-cancel');
    cancel.addEventListener('click', cancelToControl);
    wrap.append(status, cancel);
    onEscape(wrap, cancelToControl);
    line.replaceChildren(wrap);
    line.dataset.replyKeepState = 'organizing';
    // Focus stays in the line, on the way out of it.
    cancel.focus();

    let outcome;
    try {
      const response = await fetchImpl(`${sessionPath()}/reply-notes/draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ message_id: messageID() }),
        signal: controller.signal
      });
      let body = null;
      try {
        body = await response.json();
      } catch (_) {
        body = null;
      }
      outcome = draftOutcome(response.status, body);
    } catch (_) {
      outcome = draftOutcome(0, null);
    }
    // Cancelled, or pressed again: this answer is no longer wanted.
    if (state.organizing !== controller) return;
    state.organizing = null;
    if (outcome.kind === 'draft') {
      state.draft = {
        name:
          outcome.draft.title || defaultNoteName(outcome.draft.content, row.dataset.messageAuthor),
        content: outcome.draft.content
      };
      showNameField(state.draft);
      return;
    }
    showOrganizeProblem(outcome);
  }

  function showOrganizeProblem(outcome) {
    const wrap = element(doc, 'div', 'personal-assistant-message__keep-organizing');
    const problem = element(doc, 'p', 'personal-assistant-message__keep-problem', outcome.message);
    problem.setAttribute('role', 'status');
    problem.setAttribute('aria-live', 'polite');
    wrap.append(problem);
    const actions = [];
    if (outcome.retry) {
      const again = button(doc, 'Try again', 'personal-assistant-message__keep-retry');
      again.addEventListener('click', () => void organize());
      actions.push(again);
    }
    if (outcome.asWritten) {
      const asWritten = button(
        doc,
        'Save as written',
        'personal-assistant-message__keep-as-written'
      );
      asWritten.addEventListener('click', () =>
        showNameField({
          name: defaultNoteName(messageTextOf(row), row.dataset.messageAuthor),
          content: ''
        })
      );
      actions.push(asWritten);
    }
    const cancel = button(doc, 'Cancel', 'personal-assistant-message__keep-cancel');
    cancel.addEventListener('click', cancelToControl);
    actions.push(cancel);
    wrap.append(...actions);
    onEscape(wrap, cancelToControl);
    line.replaceChildren(wrap);
    line.dataset.replyKeepState = 'organize-failed';
    actions[0].focus();
  }

  /**
   * The name field. `source` is the agent's organized note ({name, content}),
   * or the reply as written ({name, content: ''}): the server then saves the
   * stored reply itself.
   */
  function showNameField(source) {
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
    input.value = state.typed || source.name;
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
    onEscape(form, () => close());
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
      let body = null;
      const request = { message_id: messageID(), name, operation_id: state.operationID };
      if (text(source.content)) request.content = source.content;
      try {
        const response = await fetchImpl(`${sessionPath()}/reply-notes`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(request)
        });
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
        // The new note is the conversation's note now (conversation-note FR23).
        setConversationNote(
          row.parentElement,
          body?.conversation_note || undefined,
          row.dataset.leadSessionId
        );
        if (outcome.receipt?.created !== false) announceNotesChanged(win, true);
        showReceipts([{ kind: 'turned', ...outcome.receipt }], { focus: true });
        return;
      }
      showProblem(outcome.message, { kind: outcome.kind, retry: outcome.retry === true });
      input.focus();
    }
  }

  /**
   * One receipt per note, in the order saved: what happened, then the note's
   * current name as a link (conversation-note FR3, FR5), then "Undo" while
   * that change is still the note's latest (FR12). `focus` is true for the
   * first link, or the id of the note whose link takes focus.
   */
  function showReceipts(receipts, { focus = false, notice = '' } = {}) {
    state.receipts = receipts;
    const links = new Map();
    const entries = receipts.map(receipt => {
      const noteID = text(receipt.note_id);
      const words = element(doc, 'p', 'personal-assistant-message__keep-receipt');
      words.dataset.replyNoteId = noteID;
      words.dataset.replyNoteKind = text(receipt.kind) || 'turned';
      const link = element(doc, 'a', 'personal-assistant-message__keep-link', text(receipt.name));
      link.href = text(receipt.href) || `/notes/${encodeURIComponent(noteID)}`;
      link.addEventListener('click', event => openNote(event, noteID, win));
      words.append(doc.createTextNode(receiptWords(receipt.kind)), link);
      if (receipt.undo === true && /^(updated|added)$/.test(text(receipt.kind))) {
        const undoButton = button(doc, UNDO_LABEL, 'personal-assistant-message__keep-undo');
        undoButton.dataset.replyNoteUndo = '';
        undoButton.setAttribute('aria-label', `${UNDO_LABEL} the change to ${text(receipt.name)}`);
        undoButton.addEventListener('click', () => void undo(receipt, undoButton));
        words.append(' ', undoButton);
      }
      if (!links.has(noteID)) links.set(noteID, link);
      return words;
    });
    line.replaceChildren(...noticeOf(notice), ...entries);
    line.dataset.replyKeepState = 'kept';
    if (focus === true) links.values().next().value?.focus();
    else if (focus) (links.get(focus) || links.values().next().value)?.focus();
  }

  /** Puts the note back as it was before this reply's change (FR14–FR17). */
  async function undo(receipt, undoButton) {
    if (state.undoing) return;
    state.undoing = true;
    undoButton.disabled = true;
    undoButton.setAttribute('aria-busy', 'true');
    const noteID = text(receipt.note_id);
    let outcome;
    let body = null;
    try {
      const response = await fetchImpl(`${sessionPath()}/reply-notes/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ message_id: messageID(), note_id: noteID })
      });
      try {
        body = await response.json();
      } catch (_) {
        body = null;
      }
      outcome = undoOutcome(response.status, body);
    } catch (_) {
      outcome = undoOutcome(0, null);
    }
    state.undoing = false;
    const others = state.receipts.filter(r => text(r.note_id) !== noteID);
    if (outcome.kind === 'undone') {
      // The reply is no longer in that note: its record went with the change.
      setConversationNote(row.parentElement, outcome.conversationNote, row.dataset.leadSessionId);
      announceNotesChanged(win, false);
      const notice = undoneWords(outcome.name || receipt.name);
      const left = outcome.records.filter(r => text(r?.note_id));
      if (left.length) showReceipts(left, { notice, focus: true });
      else showControl({ focus: true, notice });
      return;
    }
    if (outcome.kind === 'missing') {
      if (others.length) showReceipts(others, { notice: outcome.message, focus: true });
      else showControl({ focus: true, notice: outcome.message });
      return;
    }
    if (outcome.kind === 'changed') {
      // Only the latest change can be undone; this one no longer is.
      const stale = state.receipts.map(r =>
        text(r.note_id) === noteID ? { ...r, undo: false } : r
      );
      showReceipts(stale, { notice: outcome.message, focus: noteID });
      return;
    }
    showReceipts(state.receipts, { notice: outcome.message, focus: noteID });
  }

  const api = {
    line,
    setLatest(latest) {
      const changed = state.latest !== latest;
      state.latest = latest;
      if (line.dataset.replyKeepState === 'control' && changed) showControl();
    },
    /** The reply's records, as a session read or a new reply gives them. */
    setReceipts(receipts) {
      const list = Array.isArray(receipts) ? receipts.filter(r => text(r?.note_id)) : [];
      if (list.length) {
        // The notes' current names after a rename elsewhere (FR26). A note
        // another tab made ends any organizing here.
        if (line.dataset.replyKeepState !== 'naming') {
          stopOrganizing();
          stopAdding();
          showReceipts(list);
        }
      } else if (line.dataset.replyKeepState === 'kept' || !line.dataset.replyKeepState) {
        // Deleted elsewhere: the reply is keepable again (FR6).
        state.receipts = [];
        showControl();
      }
    },
    /** Redraws the button after the conversation's note changed (FR21). */
    refreshControl() {
      const shown = line.dataset.replyKeepState;
      if (shown === 'control') showControl();
      else if (shown === 'choosing') {
        const note = conversationNoteOf(row);
        if (note) showAddChoice(note, { opened: true });
        else showControl();
      }
    },
    setReceipt(receipt) {
      api.setReceipts(receipt ? [receipt] : []);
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
    afterClose: () => focusInput(doc)
  });
}

/**
 * Draws the change to the Documents guide a manager suggested under a reply.
 * Only a conversation that has one loads the card.
 */
async function drawGuideUpdate(conversation, update, { doc, fetchImpl }) {
  const { declineGuideUpdate, showGuideUpdate } =
    await import('./personal-assistant-guide-update.js');
  const row = Array.from(conversation.children || []).find(
    node => text(node?.dataset?.leadMessageId) === text(update.message_id)
  );
  const sessionID = text(row?.dataset?.leadSessionId);
  if (!sessionID) return null;
  return showGuideUpdate(conversation, row, update, {
    doc,
    request: fetchImpl,
    decline: () => declineGuideUpdate(sessionID, update.message_id, fetchImpl),
    afterClose: () => focusInput(doc)
  });
}

// Focus returns to the message box rather than falling to the page.
function focusInput(doc) {
  const input = doc.getElementById?.('personalAssistantInput');
  if (input && !input.disabled) input.focus();
}

/**
 * Draws Keep on every keepable reply in the drawer's thread, and the latest
 * reply's offer. `notes` are the session read's reply_notes, every record of
 * the conversation (pass undefined to leave receipts as they are, as after a
 * new reply); `newNotes` are a new reply's reply_notes, the records its turn
 * made, on that reply or on the reply a typed save saved (conversation-note
 * FR7, FR9); `conversationNote` is the note "Add to" names (null: none;
 * undefined: unchanged); `offer` is the session read's reply_offer, or a new
 * reply's; `guideUpdate` is a guide_update from either. Returns the rows
 * decorated.
 */
export function decorateEntryReplies(
  conversation,
  {
    notes,
    newNotes,
    conversationNote,
    offer,
    guideUpdate,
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
  // The thread's conversation is the one its stored replies belong to.
  const sessionID = text(rows[rows.length - 1]?.dataset?.leadSessionId);
  setConversationNote(conversation, conversationNote, sessionID);
  const byMessage = recordsByMessage(notes);
  const fresh = recordsByMessage(newNotes);
  rows.forEach((row, index) => {
    const keep = keepLine(row, { doc, win, fetchImpl });
    keep.setLatest(index === rows.length - 1);
    const id = text(row.dataset.leadMessageId);
    if (Array.isArray(notes)) keep.setReceipts(byMessage.get(id) || []);
    else if (fresh.has(id)) keep.setReceipts(fresh.get(id));
    else if (!keep.line.dataset.replyKeepState) keep.setReceipts([]);
  });
  // A new reply's turn saved or changed notes: the page's Notes catch up.
  if (fresh.size) {
    const records = [...fresh.values()].flat();
    announceNotesChanged(
      win,
      records.some(r => r.kind === 'saved' || r.kind === 'turned')
    );
  }
  if (offer) drawOffer(conversation, offer, { doc, win, fetchImpl });
  if (guideUpdate) void drawGuideUpdate(conversation, guideUpdate, { doc, fetchImpl });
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
