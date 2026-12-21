import { chromeText as text } from './workspace-command-chrome.js';

const restoredIds = ticket => ticket.notes.filter(n => n.restored).map(n => n.id);
const keyFor = (ticket, note) =>
  JSON.stringify([ticket.id, ticket.run_id, ticket.version, note.id, ...restoredIds(ticket)]);

// Keep the note's own words, but don't let a Markdown checklist push the
// controls a screenful away. Render as escaped text, never agent HTML.
function excerpt(note) {
  return (
    (note.summary || '')
      .split('\n')
      .map(line => line.trim().replace(/^(?:#{1,6}|[-*+]\s+\[[ xX]\]|[-*+])\s+/, ''))
      .filter(Boolean)
      .join(' · ') || 'This note is empty.'
  );
}

const decisions = [
  ['done', 'Looks good'],
  ['in_progress', 'Ask for changes']
];

function canDecide(ticket, to) {
  return (
    ticket?.state === 'review' &&
    !!ticket.run_id &&
    Number.isSafeInteger(ticket.version) &&
    ticket.version > 0 &&
    decisions.some(([move]) => move === to) &&
    ticket.legal_transitions?.includes(to) &&
    ticket.notes.every(n => n.id && !n.unavailable)
  );
}

function decisionHTML(ticket, busy) {
  const buttons = decisions
    .filter(([to]) => canDecide(ticket, to))
    .map(
      ([to, label]) =>
        `<button type="button" class="modern-btn modern-btn-${to === 'done' ? 'primary' : 'secondary'}" data-review-move="${to}"${busy ? ' disabled' : ''}>${label}</button>`
    );
  if (!buttons.length) return '<p>Check this ticket in Tickets before deciding.</p>';
  const scope =
    ticket.notes.length > 1
      ? `This decision covers all ${ticket.notes.length} notes on this ticket. `
      : '';
  return `<div class="note-review-actions">${buttons.join('')}</div><small>${scope}Asking for changes moves the ticket to In Progress without starting another run.</small>`;
}

function previewHTML(note, key, busy) {
  if (note.restored) return `<small>Put back as approved</small><p>${text(excerpt(note))}</p>`;
  if (!note.changes?.length) return `<p>${text(excerpt(note))}</p>`;
  function passage(kind, label, value) {
    if (typeof value !== 'string') return '';
    return `<div class="note-change-${kind}"><small>${label}</small><span>${text(value || '(blank line)')}</span></div>`;
  }
  const edits = note.changes.map(change => {
    const before = passage('before', change.name ? 'Old name' : 'Removed', change.removed);
    const after = passage('after', change.name ? 'New name' : 'Added', change.added);
    return `<div class="note-change">${before}${after}</div>`;
  });
  return `<div class="note-changes" role="region" aria-label="Changes since approval" tabindex="0">${edits.join('')}</div>
    <div class="note-restore"><button type="button" class="ws-cmd-nav-btn" data-review-restore="${text(key)}"${busy ? ' disabled' : ''}>Put it back</button>
    <small>Restores only this note to the version you approved.</small></div>`;
}

function ticketHTML(ticket, expanded, busy, slug) {
  const review = ticket.state === 'review';
  const number = ticket.number ? `Ticket #${ticket.number}` : 'Ticket';
  const caption =
    ticket.notes.length === 1 && ticket.notes[0].name === ticket.title
      ? number
      : `${number} · ${ticket.title}`;
  const rows = ticket.notes.map(note => {
    if (!note.id || note.unavailable) return '<li class="note-unavailable">Note unavailable</li>';
    const title = `<strong>${text(note.name || 'Untitled note')}</strong>`;
    if (!review) return `<li>${title}</li>`;
    const key = keyFor(ticket, note);
    const open = key === expanded;
    return `<li><div class="note-review-row">${title}
      <button type="button" class="ws-cmd-nav-btn" data-review-toggle="${text(key)}" aria-expanded="${open}">${open ? 'Close' : 'Review'}</button></div>
      ${
        open
          ? `<div class="note-preview">${previewHTML(note, key, busy)}
        <a href="/workspaces/${encodeURIComponent(slug)}/notes/${encodeURIComponent(note.id)}" data-review-link="${text(key)}">Open the note</a>${decisionHTML(ticket, busy)}</div>`
          : ''
      }</li>`;
  });
  return `<article><small>${text(caption)}</small><ul>${rows.join('')}</ul></article>`;
}

export function noteReviewsHTML({ tickets = [], expanded, failed, busy, message, slug }) {
  if (failed)
    return '<p role="status">Note reviews are unavailable. <button type="button" class="ws-cmd-agent-action" data-review-retry>Retry</button></p>';
  function section(state, title) {
    const entries = tickets.filter(t => t.state === state && t.notes.length);
    if (!entries.length) return '';
    return `<section aria-label="${title}"><h3>${title}</h3>${entries.map(t => ticketHTML(t, expanded, busy, slug)).join('')}</section>`;
  }
  const status = message
    ? `<p role="status">${text(message)} <button type="button" class="ws-cmd-nav-btn" data-review-dismiss>Dismiss</button></p>`
    : '';
  return status + section('review', 'Notes to review') + section('in_progress', 'Being written');
}

async function readReviews(id) {
  const response = await fetch(`/api/workspaces/${encodeURIComponent(id)}/note-reviews`, {
    cache: 'no-store'
  });
  if (!response.ok) throw new Error('Unavailable');
  const data = await response.json();
  if (data.workspace_id !== id || !Array.isArray(data.tickets)) throw new Error('Wrong workspace');
  return data;
}

// A note may have been removed without touching the ticket version. Recheck
// the displayed outputs, then use the board's versioned transition, never Start.
export async function decideReview(api, id, ticket, to, current) {
  if (!canDecide(ticket, to)) return;
  const data = await readReviews(id);
  const fresh = data.tickets.find(t => t.id === ticket.id);
  if (
    !canDecide(fresh, to) ||
    fresh.version !== ticket.version ||
    fresh.run_id !== ticket.run_id ||
    JSON.stringify(fresh.notes) !== JSON.stringify(ticket.notes)
  )
    throw new Error('Review changed');
  if (!current()) return;
  const restored = restoredIds(ticket);
  const updated = await api.transition(id, ticket.id, to, {
    version: ticket.version,
    noteReviewRunId: ticket.run_id,
    ...(restored.length && { restoredNoteIds: restored })
  });
  if (updated?.id !== ticket.id || updated.owningWorkspaceId !== id || updated.state !== to)
    throw new Error('Move not confirmed');
}

// Keep one controller per visible workspace. Overview replaces its DOM on
// background renders; a poll must neither collapse a preview nor steal focus.
export function bindNoteReviews(c) {
  const host = c.container?.querySelector?.('[data-note-reviews]');
  const id = host && c.workspaceId();
  if (!host || !id || c.noteReviews?.id !== id) {
    c.noteReviews?.stop();
    c.noteReviews = null;
  }
  if (!host || !id) return;
  const state = (c.noteReviews ||= reviewController(c, id));
  state.slug = c.workspaceSlug();
  state.mount(host);
}

function reviewController(c, id) {
  let host;
  let timer;
  let loading = false;
  let revision = 0;
  let again = false;
  let lastHTML;
  const state = { id, tickets: [], mount, refresh, stop: () => clearTimeout(timer) };
  const current = () =>
    c.noteReviews === state &&
    host.isConnected &&
    c.workspaceId() === id &&
    c.viewMode === 'details';

  function paint() {
    const html = noteReviewsHTML(state);
    if (html === lastHTML) return;
    const focused = host.contains(document.activeElement) && document.activeElement;
    lastHTML = html;
    host.hidden = !html;
    host.innerHTML = html;
    if (focused) {
      const match = [...host.querySelectorAll('button, a')].find(node =>
        Object.keys(focused.dataset).some(key => node.dataset[key] === focused.dataset[key])
      );
      match?.focus({ preventScroll: true });
    }
  }

  function mount(node) {
    host = node;
    lastHTML = null;
    host.addEventListener('click', event => {
      if (!current() || node !== host) return;
      const button = event.target.closest('button');
      if (!button || state.busy) return;
      if (button.hasAttribute('data-review-retry')) return void refresh();
      state.message = '';
      if (button.hasAttribute('data-review-dismiss')) return paint();
      if (button.dataset.reviewMove) return void decide(button.dataset.reviewMove);
      if (button.dataset.reviewRestore) return void restore(button.dataset.reviewRestore);
      const key = button.dataset.reviewToggle;
      if (key) {
        state.expanded = key === state.expanded ? null : key;
        paint();
        if (state.expanded) void refresh();
      }
    });
    paint();
    if (!timer && !loading) void refresh();
  }

  async function restore(key) {
    if (key !== state.expanded) return;
    const ticket = state.tickets.find(t => t.notes.some(n => keyFor(t, n) === key));
    const note = ticket?.notes.find(n => keyFor(ticket, n) === key);
    if (ticket?.state !== 'review' || !note?.changes?.length || note.restored) return;
    state.busy = true;
    revision++;
    clearTimeout(timer);
    paint();
    try {
      const response = await fetch(
        `/api/workspaces/${encodeURIComponent(id)}/note-reviews/restore`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ticket_id: ticket.id,
            version: ticket.version,
            run_id: ticket.run_id,
            note_id: note.id
          })
        }
      );
      if (response.status !== 204) throw new Error('Restore not confirmed');
      state.message = 'Note put back. The ticket is still in review.';
      state.reopen = { id: ticket.id, version: ticket.version, run: ticket.run_id, note: note.id };
    } catch {
      state.message = 'Could not confirm the restore. Check the latest note and its file.';
    } finally {
      state.expanded = null;
      state.tickets = [];
      state.busy = false;
      if (current()) {
        paint();
        await refresh();
      }
    }
  }

  async function decide(to) {
    const ticket = state.tickets.find(t => t.notes.some(n => keyFor(t, n) === state.expanded));
    if (!canDecide(ticket, to)) return;
    const api = window.WorkspaceHubTickets?.api;
    state.busy = true;
    revision++;
    clearTimeout(timer);
    paint();
    try {
      await decideReview(api, id, ticket, to, current);
      state.tickets = state.tickets.filter(t => t.id !== ticket.id);
      state.expanded = null;
    } catch {
      const latest = await api?.get(id, ticket.id).catch(() => null);
      const status = latest?.owningWorkspaceId === id ? latest.stateLabel : '';
      state.expanded = null;
      state.message = `Decision not confirmed. ${status ? `Current ticket state: ${status}.` : 'Check the ticket in Tickets.'}`;
      state.tickets = [];
    } finally {
      state.busy = false;
      if (current()) {
        paint();
        await refresh();
      }
    }
  }

  async function refresh() {
    if (!current() || state.busy) return;
    clearTimeout(timer);
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    const request = revision;
    let active = false;
    try {
      const data = await readReviews(id);
      if (request !== revision) return;
      // Do not silently let a poll upgrade the decision to a new version.
      if (
        state.expanded &&
        !data.tickets.some(t => t.notes.some(n => keyFor(t, n) === state.expanded))
      ) {
        state.expanded = null;
        state.message = 'The ticket or note changed. Check the latest version before deciding.';
      }
      state.tickets = data.tickets;
      if (state.reopen) {
        const { id: ticketId, version, run, note } = state.reopen;
        const fresh = state.tickets.find(
          t => t.id === ticketId && t.version === version && t.run_id === run
        );
        const restored = fresh?.notes.find(n => n.id === note && n.restored);
        if (restored) state.expanded = keyFor(fresh, restored);
        state.reopen = null;
      }
      active = data.running;
      state.failed = false;
    } catch {
      if (request !== revision) return;
      state.failed = true;
      state.tickets = [];
      state.expanded = null;
    } finally {
      loading = false;
      if (request !== revision && !state.busy) void refresh();
    }
    if (!current()) return;
    paint();
    // Live events refresh immediately. Poll during a run (including before
    // its first write) and recover missed events or an out-of-band deletion.
    timer = setTimeout(refresh, again ? 0 : active ? 900 : state.expanded ? 4000 : 15000);
    again = false;
  }
  return state;
}
