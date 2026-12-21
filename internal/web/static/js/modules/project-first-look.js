import { chromeText as text } from './workspace-command-chrome.js';

export function firstLookHTML(view, selected) {
  if (view.state === 'reading')
    return '<p role="status">Your manager is reading the project description…</p>';
  if (view.state === 'unavailable')
    return '<p role="status">Your manager couldn’t give a first look. Check the project note and model, or ask the manager directly.</p>';
  if (view.state !== 'offered') return '';
  const choices = (view.notes || []).map(
    (name, i) =>
      `<label><input type="checkbox" data-look-note="${i}"${selected.has(i) ? ' checked' : ''}>${text(name)}</label>`
  );
  return `<section aria-label="Manager’s first look">
    <h3>${text(view.manager)}</h3>
    <p>${text(view.summary)}</p>
    ${view.questions ? `<p>${text(view.questions)}</p>` : ''}
    ${choices.length ? `<fieldset><legend>I can draft these notes now</legend>${choices.join('')}</fieldset>` : ''}
    <small>${text(view.provider)} · ${text(view.model)}</small>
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
  let loading = false;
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
    host.innerHTML = firstLookHTML(view, selected);
    host.hidden = !host.innerHTML;
  }

  function mount(node) {
    host = node;
    host.addEventListener('change', event => {
      if (!current() || node !== host || !event.target.hasAttribute('data-look-note')) return;
      const i = Number(event.target.dataset.lookNote);
      if (event.target.checked) selected.add(i);
      else selected.delete(i);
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
    view = { state: 'reading' };
    paint();
    void load(true);
  }

  async function load(first) {
    if (!current() || loading) return;
    loading = true;
    try {
      const response = await fetch(url + (first ? '/open' : ''), {
        method: first ? 'POST' : 'GET',
        cache: 'no-store'
      });
      if (!response.ok) throw new Error('First look unavailable');
      view = await response.json();
      selected = new Set((view.notes || []).map((_, i) => i));
    } catch {
      view = { state: 'unavailable' };
    } finally {
      loading = false;
    }
    if (!current()) return;
    paint();
    if (view.state === 'reading') timer = setTimeout(() => load(false), 1000);
  }
  return controller;
}
