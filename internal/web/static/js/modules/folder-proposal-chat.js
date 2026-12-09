// folder-proposal-chat.js — a Files folder proposal's card in the workspace
// lead's chat drawer.
//
// The card hangs under the proposal's newest message in its own conversation
// and draws the same draft as Files' Split view (folder-proposal-store.js).
// It follows the request ("Asking Avery…"), says what is proposed and how
// many files would move, and takes a reply that revises the proposal. It has
// no move control: only Files' "Move N files" applies a proposal. Cancelled,
// expired and completed proposals stay as history.

import {
  countsText,
  isLive,
  isWaiting,
  proposalCounts,
  proposalsFor,
  requestReview,
  reviseProposal
} from './folder-proposal-store.js';

const CARD_ATTR = 'data-folder-proposal-card';

const text = value => String(value ?? '').trim();

function escapeAttr(value) {
  const id = String(value || '');
  if (globalThis.CSS?.escape) return globalThis.CSS.escape(id);
  return id.replace(/["\\]/g, '\\$&');
}

function count(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

// statusLine is the card's one sentence about where the proposal stands.
export function proposalStatus(p) {
  const lead = p.lead || 'Your workspace lead';
  const files = count(p.files?.length || 0, 'file', 'files');
  switch (p.state) {
    case 'asking':
      return `Asking ${lead}…`;
    case 'revising':
      return `${lead} is revising the proposal…`;
    case 'unavailable':
      return `No proposal. ${p.notice || ''}`.trim();
    case 'applying':
      return 'Files is moving the files…';
    case 'completed': {
      const o = p.outcome || { moved: 0, stayed: 0 };
      return o.moved
        ? `Files moved ${count(o.moved, 'file', 'files')}${o.stayed ? ` · ${o.stayed} stayed` : ''}`
        : `Files moved nothing · ${o.stayed} stayed`;
    }
    case 'cancelled':
      // Ended by unlinking its folder, the notice says so.
      return p.notice || 'Cancelled in Files. Nothing moved.';
    case 'expired':
      return 'Expired. Select the files again in Files to ask again.';
    default:
      return p.advice === 'stay'
        ? `${lead} recommends leaving ${p.files?.length === 1 ? 'this file' : `all ${files}`} where ${p.files?.length === 1 ? 'it is' : 'they are'}`
        : 'Ready to review';
  }
}

// folderLabel is a suggested folder's full name: the place it is in, then the
// folder, one level down written "Music › Demos".
export function folderLabel(p, name) {
  const place = p.place || p.source || 'Downloads';
  return `${place} › ${String(name).split('/').join(' › ')}`;
}

// groupsOf lists the draft as destinations with the files going to each: the
// place's folders first, then what stays.
export function groupsOf(p) {
  const source = p.source || 'Downloads';
  const folders = new Map((p.folders || []).map(f => [f.name, f]));
  const order = [];
  const files = new Map();
  (p.choices || []).forEach((name, i) => {
    if (!files.has(name)) {
      files.set(name, []);
      order.push(name);
    }
    files.get(name).push(p.files[i]);
  });
  order.sort((a, b) => (a === '') - (b === ''));
  return order.map(name => ({
    label: name ? folderLabel(p, name) : `Leave in ${source}`,
    kind: name ? (folders.get(name)?.existing ? 'existing' : 'new') : 'stay',
    ticked: !!folders.get(name)?.ticked,
    files: files.get(name),
    // The lead's one-line reason for this destination, while it is in the draft.
    reason: text(p.reasons?.[name])
  }));
}

// signatureOf changes when anything the card draws changes.
function signatureOf(p) {
  return JSON.stringify([
    p.state,
    p.revision,
    p.choices,
    p.folders,
    p.reasons,
    p.notice,
    p.late,
    p.advice,
    p.outcome,
    p.message_id
  ]);
}

function el(doc, tag, className, words) {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (words !== undefined) node.textContent = words;
  return node;
}

// drawBody fills the part of the card that follows the proposal. The reply
// form is outside it, so a redraw never loses what the person is typing.
function drawBody(body, p, doc, win) {
  body.replaceChildren();
  const kicker = el(
    doc,
    'p',
    'folder-proposal-kicker',
    `Requested from Files · ${count(p.files?.length || 0, 'file', 'files')} selected`
  );
  const status = el(doc, 'p', 'folder-proposal-status', proposalStatus(p));
  status.dataset.state = p.state;
  body.append(kicker, status);
  // No answer is not advice: an unavailable proposal shows a draft only once
  // the person has chosen folders in Files themselves.
  const { moves: chosen } = proposalCounts(p);
  if (isLive(p.state) && p.state !== 'asking' && (p.state !== 'unavailable' || chosen > 0)) {
    body.append(el(doc, 'p', 'folder-proposal-counts', countsText(p)));
    const list = el(doc, 'ul', 'folder-proposal-groups');
    for (const group of groupsOf(p)) {
      const item = el(doc, 'li', `folder-proposal-group is-${group.kind}`);
      item.append(
        el(doc, 'strong', '', group.label),
        el(doc, 'span', 'folder-proposal-count', ` · ${count(group.files.length, 'file', 'files')}`)
      );
      item.append(el(doc, 'span', 'folder-proposal-files', group.files.join(', ')));
      if (group.reason) item.append(el(doc, 'span', 'folder-proposal-reason', group.reason));
      // The tick is part of the move, so it is given in Files, not here.
      if (group.kind === 'new')
        item.append(
          el(
            doc,
            'span',
            `folder-proposal-tick${group.ticked ? '' : ' is-owed'}`,
            group.ticked ? 'New folder. Ticked in Files.' : 'New folder. Not ticked in Files yet.'
          )
        );
      list.append(item);
    }
    body.append(list);
  }
  if (p.late && isLive(p.state))
    body.append(
      el(
        doc,
        'p',
        'folder-proposal-note',
        `${p.lead || 'The lead'}’s revision came back after your changes in Files, so your changes were kept.`
      )
    );
  else if (p.notice && p.state === 'ready')
    body.append(el(doc, 'p', 'folder-proposal-note', p.notice));
  if (p.state === 'completed' && p.outcome?.files?.length) {
    const list = el(doc, 'ul', 'folder-proposal-outcome');
    for (const file of p.outcome.files)
      list.append(el(doc, 'li', `is-${file.result}`, `${file.name}: ${file.message}`));
    body.append(list);
  }
  for (const made of p.state === 'completed' ? p.outcome?.made || [] : [])
    body.append(el(doc, 'p', 'folder-proposal-note', `Made the folder ${made}.`));
  if (isLive(p.state) && p.state !== 'applying') {
    const actions = el(doc, 'div', 'folder-proposal-actions');
    const review = el(
      doc,
      'button',
      'btn btn-sm btn-outline-secondary',
      p.state === 'unavailable' ? 'Choose folders in Files' : 'Review in Files'
    );
    review.type = 'button';
    review.dataset.chatControl = 'review';
    review.addEventListener('click', () => requestReview(p, { win }));
    actions.append(review);
    body.append(actions);
  }
}

function replyForm(host, p, doc, win) {
  const form = el(doc, 'form', 'folder-proposal-reply');
  form.dataset.folderProposalReply = '';
  const label = el(
    doc,
    'label',
    'visually-hidden',
    `Reply to ${p.lead || 'the lead'} about this proposal`
  );
  const id = `folder-proposal-reply-${p.id}`;
  label.htmlFor = id;
  const input = el(doc, 'input', 'form-control form-control-sm');
  input.id = id;
  input.type = 'text';
  input.maxLength = 500;
  input.placeholder = `Reply to ${p.lead || 'the lead'}, e.g. “Only use existing folders”`;
  input.dataset.chatControl = 'reply';
  const send = el(doc, 'button', 'btn btn-sm btn-primary', 'Send');
  send.type = 'submit';
  send.dataset.chatControl = 'send';
  const error = el(doc, 'p', 'folder-proposal-error');
  error.setAttribute('role', 'status');
  form.append(label, input, send, error);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const words = text(input.value);
    const current = host.__proposal;
    if (!words || !current || current.state !== 'ready') return;
    send.disabled = input.disabled = true;
    error.textContent = '';
    try {
      await reviseProposal(current, words, { win });
      input.value = '';
    } catch (err) {
      error.textContent = err.message || 'The reply was not sent.';
    } finally {
      send.disabled = input.disabled = false;
    }
  });
  return form;
}

// attachFolderProposalCards draws each proposal of the shown conversation
// under its newest message, moves a card when a newer message carries it,
// and takes away cards whose message the thread no longer shows. Returns the
// row of the most recently drawn proposal, for scrolling, or null.
export function attachFolderProposalCards(
  transcript,
  workspaceID,
  sessionID,
  { doc = globalThis.document, win = globalThis.window, focusID = '' } = {}
) {
  if (!transcript?.querySelectorAll) return null;
  const wanted = proposalsFor(workspaceID, sessionID);
  const keep = new Set();
  let focusRow = null;
  for (const p of wanted) {
    let row = transcript.querySelector(`[data-lead-message-id="${escapeAttr(p.message_id)}"]`);
    if (row?.dataset.leadSessionId && row.dataset.leadSessionId !== p.session_id) row = null;
    let host = transcript.querySelector(`[${CARD_ATTR}][data-proposal-id="${escapeAttr(p.id)}"]`);
    // The newest message is not in the thread yet (it is being loaded again):
    // the card stays under the message it was under, and still redraws.
    if (!row && host) row = host.previousElementSibling;
    if (!row) continue;
    keep.add(p.id);
    if (!host) {
      host = el(doc, 'section', 'folder-proposal-card');
      host.setAttribute(CARD_ATTR, '');
      host.setAttribute('aria-label', 'Folder proposal');
      host.dataset.proposalId = p.id;
      host.append(el(doc, 'div', 'folder-proposal-body'));
    }
    if (row.nextElementSibling !== host) row.after(host);
    host.__proposal = p;
    const signature = signatureOf(p);
    if (host.dataset.signature !== signature) {
      drawBody(host.querySelector('.folder-proposal-body'), p, doc, win);
      host.dataset.signature = signature;
    }
    let form = host.querySelector('[data-folder-proposal-reply]');
    if (p.state === 'ready' || p.state === 'revising') {
      if (!form) {
        form = replyForm(host, p, doc, win);
        host.append(form);
      }
      const waiting = isWaiting(p.state);
      form.querySelector('input').disabled = waiting;
      form.querySelector('button').disabled = waiting;
    } else form?.remove();
    if (!focusID || focusID === p.id) focusRow = row;
  }
  transcript.querySelectorAll(`[${CARD_ATTR}]`).forEach(node => {
    if (!keep.has(node.dataset.proposalId)) node.remove();
  });
  return focusRow;
}
