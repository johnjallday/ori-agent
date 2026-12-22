// The review of a ticket's own move, in Files. The server draws the move from the
// ticket and checks it; this shows what it said, and Move sends back only the
// review's name. The rows, the Undo line and Undo itself are Files' own.
import { responseError } from './home-tree-sources.js';
import { escapeHtml as esc } from './note-editor.js';

/** What the Tickets page dispatches to open a review in Files. */
export const TICKET_MOVE_REVIEW_EVENT = 'ori:review-ticket-move';

export function ticketMoveURL({ workspaceId, ticketId }) {
  return `/api/workspaces/${encodeURIComponent(workspaceId)}/tickets/${encodeURIComponent(ticketId)}/move`;
}

/** Asks for a review. A move that cannot run throws the server's reason. */
export async function readTicketMoveReview(ticket, fetchImpl) {
  const response = await fetchImpl(`${ticketMoveURL(ticket)}?review=1`);
  if (!response.ok) throw await responseError(response);
  const view = await response.json();
  if (!view.runnable || !view.review)
    throw new Error(view.reason || 'This ticket has no move to review now.');
  return view;
}

const placeKey = (workspaceId, dirId, path) => JSON.stringify([workspaceId, dirId, path]);

/** Where each item would go, for the tags in the tree. */
export function moveTags(view) {
  const folder = view?.folder;
  if (!folder) return new Map();
  return new Map(
    (view.items || []).map(item => [
      placeKey(folder.workspace_id, folder.dir_id, item.path),
      item.into
    ])
  );
}

export const moveTag = (tags, place) =>
  (place && tags?.get(placeKey(place.workspaceId, place.dirId, place.path))) || '';

/** The words after a press that moved something. */
export function movedText(answer) {
  // A clean move is the Undo line's own sentence. Anything that stayed is named.
  const text = answer?.message || `${answer?.undo?.text || 'Moved'}.`;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * The pane, by stage: loading, review, failed, moved, or back (after Undo).
 * `lines` are the songs review's sentences, already worded.
 */
export function ticketMoveHTML(state) {
  const number = esc(state.number || '');
  const back = `<button type="button" class="wf-action" data-ticket-back>Back to ticket ${number}</button>`;
  const status = `<p role="status" data-ticket-status>${esc(state.message || '')}</p>`;
  if (state.stage === 'loading') return '<p role="status">Checking what would move…</p>';
  if (state.stage === 'failed')
    return `<p role="status">${esc(state.message)}</p><div class="wf-actions">${back}</div>`;
  if (state.stage === 'moved')
    return `<p>${esc(state.message)}${state.inReview ? ` Ticket ${number} is waiting for you in Review.` : ''}</p><div class="wf-actions">${back}</div>`;
  if (state.stage === 'back')
    return `<p>${esc(state.message)}</p><div class="wf-actions">${back}</div>`;
  const view = state.view;
  const lines = view.lines
    .map(
      line =>
        `<li>${esc(line.what)} → <b>${esc(line.into)}</b>${line.new ? ' <span>(new folder)</span>' : ''}</li>`
    )
    .join('');
  const songs = (state.lines || []).map(line => `<p>${esc(line)}</p>`).join('');
  const off = state.busy ? ' disabled' : '';
  return `<ul class="wf-ticket-move-lines">${lines}</ul><p>Nothing is renamed and no file is opened.</p>${songs}<div class="wf-actions"><button type="button" class="wf-action wf-action-primary" data-ticket-move${off}>Move ${esc(view.total)}</button><button type="button" class="wf-action" data-ticket-cancel${off}>Cancel</button></div>${status}`;
}

export function ticketMoveTitle(state) {
  if (state.stage === 'moved') return 'Moved';
  if (state.stage === 'back') return state.back ? 'Put back' : 'Nothing was put back';
  return 'Review this move';
}
