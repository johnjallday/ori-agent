import { chromeText as text } from './workspace-command-chrome.js';

const keyFor = (ticket, note) => JSON.stringify([ticket.id, ticket.run_id, note.id]);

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

function ticketHTML(ticket, expanded) {
  const review = ticket.state === 'review';
  const caption = `${ticket.number ? `Ticket #${ticket.number}` : 'Ticket'} · ${ticket.title}`;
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
          ? `<div class="note-preview"><p>${text(excerpt(note))}</p>
        <a href="/notes/${encodeURIComponent(note.id)}" data-review-link="${text(key)}">Open the note</a></div>`
          : ''
      }</li>`;
  });
  return `<article><small>${text(caption)}</small><ul>${rows.join('')}</ul></article>`;
}

export function noteReviewsHTML({ tickets = [], expanded, failed }) {
  if (failed)
    return '<p role="status">Note reviews are unavailable. <button type="button" class="ws-cmd-agent-action" data-review-retry>Retry</button></p>';
  function section(state, title) {
    const entries = tickets.filter(t => t.state === state && t.notes.length);
    if (!entries.length) return '';
    return `<section aria-label="${title}"><h3>${title}</h3>${entries.map(t => ticketHTML(t, expanded)).join('')}</section>`;
  }
  return section('review', 'Notes to review') + section('in_progress', 'Being written');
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
  state.mount(host);
}

function reviewController(c, id) {
  let host;
  let timer;
  let loading = false;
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
      if (!button) return;
      if (button.hasAttribute('data-review-retry')) return void refresh();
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

  async function refresh() {
    if (!current()) return;
    clearTimeout(timer);
    if (loading) {
      again = true;
      return;
    }
    loading = true;
    let active = false;
    try {
      const response = await fetch(`/api/workspaces/${encodeURIComponent(id)}/note-reviews`, {
        cache: 'no-store'
      });
      if (!response.ok) throw new Error('Unavailable');
      const data = await response.json();
      if (data.workspace_id !== id || !Array.isArray(data.tickets))
        throw new Error('Wrong workspace');
      state.tickets = data.tickets;
      active = data.running;
      state.failed = false;
    } catch {
      state.failed = true;
      state.tickets = [];
    } finally {
      loading = false;
    }
    if (!current()) return;
    if (!state.tickets.some(t => t.notes.some(n => keyFor(t, n) === state.expanded)))
      state.expanded = null;
    paint();
    // Live events refresh immediately. Poll during a run (including before
    // its first write) and recover missed events or an out-of-band deletion.
    timer = setTimeout(refresh, again ? 0 : active ? 900 : state.expanded ? 4000 : 15000);
    again = false;
  }
  return state;
}
