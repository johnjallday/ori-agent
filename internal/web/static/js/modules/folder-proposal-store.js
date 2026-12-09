// folder-proposal-store.js — one Files folder proposal, two views.
//
// The server holds the proposal (internal/workspace/folder_proposals.go): the
// selection, the lead it was asked of, the conversation it belongs to, the
// draft both views show and its revision. Files' Split view and the card in
// the lead's chat drawer read it here, so an edit in one is the other's too.
// Opening a view never asks again: only Files' "Suggest folders…" creates a
// proposal, and only its "Move N files" applies one.

export const FOLDER_PROPOSAL_EVENT = 'ori:folder-proposal';
// A card's "Review in Files": the workspace page opens Files on the proposal.
export const FOLDER_PROPOSAL_REVIEW_EVENT = 'ori:folder-proposal-review';

const proposals = new Map();
const polls = new Map();
const POLL_MS = 1000;

const text = value => String(value ?? '').trim();
const enc = value => encodeURIComponent(text(value));

// waiting: the lead is answering. live: Files can still edit or apply.
export const isWaiting = state => state === 'asking' || state === 'revising';
export const isLive = state =>
  ['asking', 'ready', 'unavailable', 'revising', 'applying'].includes(state);

export function proposalBase(view) {
  return `/api/workspaces/${enc(view.workspace_id)}/directories/${enc(view.dir_id)}/folder-proposals/${enc(view.id)}`;
}

export function getProposal(id) {
  return proposals.get(text(id)) || null;
}

// proposalsFor are the proposals whose card belongs in one conversation.
export function proposalsFor(workspaceID, sessionID) {
  const ws = text(workspaceID);
  const session = text(sessionID);
  if (!ws || !session) return [];
  return [...proposals.values()].filter(
    p => p.workspace_id === ws && p.session_id === session && p.message_id
  );
}

export function resetFolderProposals() {
  for (const timer of polls.values()) clearTimeout(timer);
  polls.clear();
  proposals.clear();
}

// waitsForTick: a suggested new folder the person has not ticked. Its files
// stay until they do; nothing is made without the tick.
export function waitsForTick(view, name) {
  const folder = (view?.folders || []).find(f => f.name === name);
  return !!folder && !folder.existing && !folder.ticked;
}

// counts is what both views say: "2 will move · 3 will stay · 1 new folder is
// not ticked". A file going to a new folder moves only once it is ticked.
export function proposalCounts(view) {
  const choices = Array.isArray(view?.choices) ? view.choices : [];
  const waiting = new Set(choices.filter(name => name && waitsForTick(view, name)));
  const moves = choices.filter(name => name && !waiting.has(name)).length;
  return { moves, stays: choices.length - moves, unticked: waiting.size };
}

// countsText is the summary line both views show.
export function countsText(view) {
  const { moves, stays, unticked } = proposalCounts(view);
  const owed = unticked
    ? ` · ${unticked === 1 ? '1 new folder is' : `${unticked} new folders are`} not ticked`
    : '';
  return `${moves} will move · ${stays} will stay${owed}`;
}

// publishProposal records the server's newest view and tells both views. An
// older revision never replaces a newer one, so a slow read cannot undo an
// edit.
export function publishProposal(view, { win = globalThis.window, fetchImpl } = {}) {
  const id = text(view?.id);
  if (!id) return null;
  const previous = proposals.get(id);
  if (previous && (view.revision ?? 0) < (previous.revision ?? 0)) return previous;
  proposals.set(id, view);
  const changed = !previous || JSON.stringify(previous) !== JSON.stringify(view);
  if (isWaiting(view.state)) schedulePoll(view, { win, fetchImpl });
  else {
    clearTimeout(polls.get(id));
    polls.delete(id);
  }
  if (changed && typeof win?.CustomEvent === 'function')
    win.dispatchEvent?.(
      new win.CustomEvent(FOLDER_PROPOSAL_EVENT, {
        detail: { id, workspaceID: view.workspace_id, sessionID: view.session_id || '' }
      })
    );
  return view;
}

function schedulePoll(view, options) {
  const id = view.id;
  if (polls.has(id) || typeof setTimeout !== 'function') return;
  polls.set(
    id,
    setTimeout(async () => {
      polls.delete(id);
      const current = proposals.get(id);
      if (!current || !isWaiting(current.state)) return;
      try {
        await refreshProposal(current, options);
      } catch (_) {
        // A failed read is retried while the lead is still answering.
        if (isWaiting(proposals.get(id)?.state)) schedulePoll(current, options);
      }
    }, POLL_MS)
  );
}

async function call(url, { method = 'GET', body, fetchImpl = globalThis.fetch } = {}) {
  const response = await fetchImpl(url, {
    method,
    headers: {
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {})
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    cache: 'no-store'
  });
  let data = null;
  try {
    data = await response.json();
  } catch (_) {
    data = null;
  }
  if (!response.ok) {
    const error = new Error(
      text(data?.error || data?.message) || 'The proposal could not be updated. Try again.'
    );
    error.status = response.status;
    error.code = text(data?.code);
    error.proposal = data?.proposal || null;
    throw error;
  }
  return data;
}

// Each action publishes what the server answered, including the current draft
// it sends with a refusal, so both views redraw from the same state.
async function act(view, suffix, body, options = {}) {
  try {
    const next = await call(`${proposalBase(view)}${suffix}`, { ...options, method: 'POST', body });
    return publishProposal(next, options);
  } catch (error) {
    if (error.proposal) publishProposal(error.proposal, options);
    throw error;
  }
}

export async function refreshProposal(view, options = {}) {
  return publishProposal(await call(proposalBase(view), options), options);
}

export function editProposal(view, choices, options) {
  return act(view, '/choices', { revision: view.revision, choices }, options);
}

// A suggested new folder's tick and name belong to the draft: { ticked } or
// { rename }. A refused name rejects with code "name_refused" and the
// sentence to show; the draft stays as it was.
export function editNewFolder(view, name, change, options) {
  return act(view, '/new-folder', { revision: view.revision, name, ...change }, options);
}

export function reviseProposal(view, instruction, options) {
  return act(view, '/revise', { revision: view.revision, instruction }, options);
}

export function cancelProposal(view, options) {
  return act(view, '/cancel', {}, options);
}

// loadSessionProposals is the drawer's read when it shows a conversation.
export async function loadSessionProposals(workspaceID, sessionID, options = {}) {
  if (!text(workspaceID) || !text(sessionID)) return [];
  const data = await call(
    `/api/workspaces/${enc(workspaceID)}/folder-proposals?session_id=${enc(sessionID)}`,
    options
  );
  return (Array.isArray(data?.proposals) ? data.proposals : []).map(p =>
    publishProposal(p, options)
  );
}

// requestReview asks the workspace page to open Files on the proposal.
export function requestReview(view, { win = globalThis.window } = {}) {
  if (typeof win?.CustomEvent !== 'function') return;
  win.dispatchEvent?.(
    new win.CustomEvent(FOLDER_PROPOSAL_REVIEW_EVENT, {
      detail: { id: view.id, workspaceID: view.workspace_id }
    })
  );
}
