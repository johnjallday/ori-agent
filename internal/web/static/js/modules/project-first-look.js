import { chromeText as text } from './workspace-command-chrome.js';

export const codexLookNotice =
  'Codex uses your CLI sign-in without tools. It controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Replies are limited to 16 KiB.';

const workLabels = {
  starting: 'Checking start…',
  started: 'Run started',
  refused: 'Not started',
  cancelled: 'Cancelled',
  failed: 'Run failed',
  interrupted: 'Start interrupted. Check the workspace before trying again.',
  unconfirmed: 'Check the ticket in Tickets'
};

export function firstLookHTML(view, selected, busy = false) {
  if (view.state === 'setup')
    return '<p role="status">The project description isn’t saved yet. Reopen Overview after setup finishes.</p>';
  if (view.state === 'reading')
    return '<p role="status">Your manager is reading the project description…</p>';
  if (view.state === 'unavailable')
    return '<p role="status">Your manager couldn’t give a first look. Check the project note and model, or ask the manager directly.</p>';
  if (view.state === 'unknown')
    return '<p role="status">Couldn’t confirm the latest decision. Reload Overview or check Tickets before starting anything else.</p>';
  if (view.state === 'decided') {
    const rows = view.work
      .filter(w => workLabels[w.state])
      .map(w => `<li>${text(w.title)} · ${workLabels[w.state]}</li>`);
    return rows.length
      ? `<section aria-label="Selected notes" role="status"><ul>${rows.join('')}</ul></section>`
      : '';
  }
  if (view.state !== 'offered') return '';
  const choices = (view.notes || []).map(
    (name, i) =>
      `<label><input type="checkbox" data-look-note="${i}"${selected.has(i) ? ' checked' : ''}>${text(name)}</label>`
  );
  const start = choices.length
    ? `<button type="button" class="modern-btn modern-btn-primary" data-look-action="start"${busy || !selected.size ? ' disabled' : ''}>Start these</button>`
    : '';
  return `<section aria-label="Manager’s first look">
    <h3>${text(view.manager)}</h3>
    <p>${text(view.summary)}</p>
    ${view.questions ? `<p>${text(view.questions)}</p>` : ''}
    ${choices.length ? `<fieldset${busy ? ' disabled' : ''}><legend>I can draft these notes now</legend>${choices.join('')}</fieldset>` : ''}
    <small>${text(view.provider)} · ${text(view.model)}${choices.length ? ' · Each selected note uses two requests: a first draft, then the full note.' : ''}</small>
    ${view.codex_cli ? `<p>${codexLookNotice}</p>` : ''}
    <div class="note-review-actions">${start}
      <button type="button" class="modern-btn modern-btn-secondary" data-look-action="later"${busy ? ' disabled' : ''}>${choices.length ? 'Not yet' : 'Close'}</button>
    </div>
    ${busy ? '<p role="status">Saving your choice…</p>' : ''}
    ${view.message ? `<p role="status">${text(view.message)}</p>` : ''}
  </section>`;
}

// Only a visible Overview asks for a turn. Background refreshes and competing
// tabs can observe a saved claim, but cannot replace the person's checks.
export function bindFirstLook(c) {
  const host = c.container?.querySelector?.('[data-project-look]');
  const id = host && c.workspaceId();
  if (c.firstLook?.id !== id) {
    c.firstLook?.stop();
    c.firstLook = null;
  }
  if (!id) return;
  const state = (c.firstLook ||= firstLookController(c, id));
  state.mount(host);
}

function firstLookController(c, id) {
  const url = `/api/workspaces/${encodeURIComponent(id)}/first-look`;
  let host, view, timer;
  let selected = new Set();
  let busy = false;
  let generation = 0;
  const controller = { id, mount, stop };
  const current = () =>
    c.firstLook === controller &&
    c.active &&
    c.viewMode === 'details' &&
    c.workspaceId() === id &&
    host.isConnected;

  function stop() {
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', open);
  }

  function paint() {
    if (!current() || !view) return;
    host.innerHTML = firstLookHTML(view, selected, busy);
    host.hidden = !host.innerHTML;
  }

  function mount(node) {
    host = node;
    host.addEventListener('change', event => {
      if (!current() || node !== host || busy || !event.target.hasAttribute('data-look-note'))
        return;
      const i = Number(event.target.dataset.lookNote);
      if (event.target.checked) selected.add(i);
      else selected.delete(i);
      host.querySelector('[data-look-action="start"]').disabled = !selected.size;
    });
    host.addEventListener('click', event => {
      const action = event.target.closest('button')?.dataset.lookAction;
      if (!action || !current() || node !== host || busy || view.state !== 'offered') return;
      if (action === 'start' && !selected.size) return;
      const choice = {
        action,
        revision: view.revision,
        selected: action === 'start' ? view.notes.filter((_, i) => selected.has(i)) : []
      };
      busy = true;
      paint();
      void load('/decide', choice);
    });
    paint();
    if (!view) {
      document.addEventListener('visibilitychange', open);
      requestAnimationFrame(open);
    }
  }

  function open() {
    if (
      view ||
      !current() ||
      document.visibilityState !== 'visible' ||
      !c.container.getClientRects().length
    )
      return;
    document.removeEventListener('visibilitychange', open);
    // Reopening a decided project must not announce a second model turn.
    view = { state: 'opening' };
    timer = setTimeout(() => {
      if (view.state === 'opening') {
        view = { state: 'reading' };
        paint();
      }
    }, 500);
    void load('/open');
  }

  async function load(path = '', decision) {
    if (!current()) return;
    if (path !== '/open') clearTimeout(timer);
    const request = ++generation;
    let next;
    try {
      const response = await fetch(url + path, {
        method: path ? 'POST' : 'GET',
        cache: 'no-store',
        ...(decision
          ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision) }
          : {})
      });
      if (!response.ok) throw new Error('First look unavailable');
      next = await response.json();
    } catch {
      if (request !== generation || !current()) return;
      // Only observe after a lost response. Never resend a start or a turn.
      if (path) return load('', undefined);
      next = { state: 'unknown' };
    }
    if (request !== generation || !current()) return;
    clearTimeout(timer);
    const changed = next.state !== view.state || next.revision !== view.revision;
    if (next.state === 'offered' && changed)
      selected = new Set((next.notes || []).map((_, i) => i));
    if (busy && next.state === 'offered')
      next.message = 'Decision not confirmed. Check the original note, manager and model.';
    if (changed || busy || next.state === 'decided') {
      busy = false;
      view = next;
      paint();
    }
    if (view.state === 'decided') {
      void c.noteReviews?.refresh();
      if (view.work.some(w => ['starting', 'started', 'writing'].includes(w.state)))
        timer = setTimeout(() => load(), 1200);
    } else if (view.state === 'reading' || view.state === 'offered') {
      timer = setTimeout(() => load(), view.state === 'reading' ? 1000 : 6000);
    }
  }
  return controller;
}
