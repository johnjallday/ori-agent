// A Home's Songs button and dialog (home-songs-list B1, B2, B14, B15).
//
// The button sits beside "Team and settings" on every tab of a Home. It is
// named with the Home's saved words ("Songs", "Projects" without them) and
// counts the songs the Home keeps. Pressing it opens the Home's one song list
// (project-library.js, its "songs" surface) in a native dialog. The list's
// code and styles load on the first press, not with every workspace page.
//
// Nothing here changes a song or reads a project file. A link may ask for the
// dialog (`?panel=songs`), one song's pane (`&song=<id>`) and one of its tabs
// (`&tab=…`); arriving opens the dialog and shows that pane, nothing more.

import { workspacePageURL } from './workspace-routes.js';

export const SONGS_PANEL = 'songs';
// Another module on the page asks for the dialog with this event; its detail
// may name { song, tab }.
export const OPEN_SONGS_EVENT = 'ori:open-songs';
// The dialog says the person closed it with this event, once the count has
// been read again: a module that asked for the dialog can then show what
// changed in it.
export const SONGS_CLOSED_EVENT = 'ori:songs-closed';
const ENTRY = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/;
const TABS = ['overview', 'files', 'sessions'];
const STYLES = ['/css/assistant-program.css', '/css/project-library-browser.css'];
const NEUTRAL_NOUN = 'Projects';

/**
 * What the button shows. summary is undefined while it loads (the noun
 * alone), null when the library could not be read (the noun alone; the dialog
 * opens with the error and Retry), and the summary otherwise: no button
 * without a song list, else the noun and the count.
 */
export function songsButtonView({ noun = '', summary } = {}) {
  const name = String(noun || '').trim() || NEUTRAL_NOUN;
  if (summary === undefined || summary === null) return { visible: true, noun: name, count: '' };
  if (summary?.initialized !== true) return { visible: false, noun: name, count: '' };
  const kept = Number.isInteger(summary.kept) && summary.kept >= 0 ? String(summary.kept) : '';
  return { visible: true, noun: name, count: kept };
}

/** The dialog a link asks for, or null: { song, tab } with only valid parts. */
export function songsLinkRequest(search) {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (params.get('panel') !== SONGS_PANEL) return null;
  const song = ENTRY.test(params.get('song') || '') ? params.get('song') : '';
  const tab = song && TABS.includes(params.get('tab')) ? params.get('tab') : '';
  return { song, tab };
}

/** The same address without the dialog request, so a reload does not reopen it. */
export function withoutSongsLink({ pathname = '', search = '', hash = '' } = {}) {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (params.get('panel') !== SONGS_PANEL) return `${pathname}${search || ''}${hash || ''}`;
  for (const key of ['panel', 'song', 'tab']) params.delete(key);
  const query = params.toString();
  return `${pathname}${query ? `?${query}` : ''}${hash || ''}`;
}

// The list's stylesheets, added once and awaited so the dialog never shows
// unstyled. A sheet that fails or is slow still lets the dialog open.
function ensureStyles(doc, hrefs = STYLES, timeoutMs = 3000) {
  const head = doc?.head;
  if (!head || typeof doc.createElement !== 'function') return Promise.resolve();
  return Promise.all(
    hrefs.map(href => {
      if (doc.querySelector?.(`link[rel="stylesheet"][href="${href}"]`)) return null;
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = href;
      const loaded = new Promise(resolve => {
        link.addEventListener?.('load', resolve, { once: true });
        link.addEventListener?.('error', resolve, { once: true });
        setTimeout(resolve, timeoutMs);
      });
      head.append(link);
      return loaded;
    })
  );
}

export class HomeSongs {
  constructor({
    workspaceId,
    workspaceSlug,
    program,
    fetchImpl = globalThis.fetch,
    doc = globalThis.document,
    win = globalThis,
    loadList = () => import('./project-library.js')
  } = {}) {
    this.workspaceId = String(workspaceId || '').trim();
    this.workspaceSlug = String(workspaceSlug || '').trim();
    this.program = program || {};
    this.fetchImpl = typeof fetchImpl === 'function' ? (...args) => fetchImpl(...args) : null;
    this.doc = doc;
    this.win = win;
    this.loadList = loadList;
    this.noun = String(this.program.songs_noun || '').trim() || NEUTRAL_NOUN;
    this.summary = undefined;
    this.panel = null;
    this.opening = null;
  }

  get active() {
    return Boolean(this.workspaceId && this.program?.is_station === true && this.fetchImpl);
  }

  async init() {
    if (!this.active) return;
    const request = songsLinkRequest(this.win.location?.search);
    if (request) this.consumeLink();
    this.doc?.addEventListener?.(OPEN_SONGS_EVENT, event => void this.open(event?.detail || {}));
    await this.loadSummary();
    this.render();
    if (!request) return;
    if (!this.view().visible) {
      // A Home with no song list: where it sets one up is Team and settings.
      this.win.location?.replace?.(this.foldersURL());
      return;
    }
    await this.open(request);
  }

  foldersURL() {
    return workspacePageURL(this.workspaceSlug, ['assistant'], { hash: 'projectLibraryPanel' });
  }

  consumeLink() {
    const location = this.win.location;
    const history = this.win.history;
    if (!location || typeof history?.replaceState !== 'function') return;
    history.replaceState(history.state, '', withoutSongsLink(location));
  }

  // The bounded library summary: its initialized flag and the songs it keeps.
  // 404 and 403 mean this Home has no song list for this person.
  async loadSummary() {
    try {
      const response = await this.fetchImpl(
        `/api/workspaces/${encodeURIComponent(this.workspaceId)}/assistant-program/library/summary`,
        { headers: { Accept: 'application/json' }, cache: 'no-store' }
      );
      if (response.status === 404 || response.status === 403) this.summary = { initialized: false };
      else this.summary = response.ok ? await response.json() : null;
    } catch (_) {
      this.summary = null;
    }
    return this.summary;
  }

  view() {
    return songsButtonView({ noun: this.noun, summary: this.summary });
  }

  // The list was started or added to from elsewhere on the page (the Map's
  // folder card): read the count again and redraw the button.
  async refresh() {
    if (!this.active) return;
    await this.loadSummary();
    this.render();
  }

  // Drawn into the command bar's destinations, before "Team and settings".
  // Called again whenever the bar is redrawn, so it changes nothing that is
  // already right.
  render() {
    if (!this.active) return;
    const host = this.doc?.querySelector?.('[data-cmd-program-destinations]');
    if (!host) return;
    const view = this.view();
    let button = host.querySelector('[data-home-songs]');
    if (!view.visible) {
      button?.remove();
      return;
    }
    if (!button) {
      button = this.doc.createElement('button');
      button.type = 'button';
      button.className = 'ws-cmd-view-btn ws-cmd-songs-btn';
      button.dataset.homeSongs = '';
      button.setAttribute('aria-haspopup', 'dialog');
      const noun = this.doc.createElement('span');
      noun.dataset.homeSongsNoun = '';
      const count = this.doc.createElement('span');
      count.className = 'ws-cmd-songs-count';
      count.dataset.homeSongsCount = '';
      button.append(noun, count);
      button.addEventListener('click', () => void this.open());
      const team = host.querySelector('[data-assistant-program-entry]');
      if (team) host.insertBefore(button, team);
      else host.appendChild(button);
    }
    const noun = button.querySelector('[data-home-songs-noun]');
    const count = button.querySelector('[data-home-songs-count]');
    if (noun && noun.textContent !== view.noun) noun.textContent = view.noun;
    const shown = view.count ? ` ${view.count}` : '';
    if (count && count.textContent !== shown) count.textContent = shown;
  }

  renderTitle() {
    const view = this.view();
    for (const noun of this.doc.querySelectorAll?.('[data-songs-noun]') || [])
      if (noun.textContent !== view.noun) noun.textContent = view.noun;
    for (const count of this.doc.querySelectorAll?.('[data-songs-count]') || [])
      if (count.textContent !== view.count) count.textContent = view.count;
  }

  // The dialog, cloned once from the page's <template>.
  ensureDialog() {
    let dialog = this.doc.getElementById('projectLibraryDialog');
    if (dialog) return dialog;
    const template = this.doc.getElementById('projectLibrarySongsTemplate');
    if (!template?.content) return null;
    this.doc.body.append(template.content.cloneNode(true));
    dialog = this.doc.getElementById('projectLibraryDialog');
    if (!dialog) return null;
    // Kept, so a caller (or a test) can wait for the close to finish.
    dialog.addEventListener('close', () => {
      // The list steps aside for a page-level review and comes straight back
      // (project-library.js reviewToolsBesideDialog): nobody closed it, and
      // the set-up sheet inside it is still at work.
      if (dialog.dataset.steppedAside) return;
      this.closing = this.closed();
    });
    this.doc
      .getElementById('projectLibraryDialogClose')
      ?.addEventListener('click', () => dialog.close());
    return dialog;
  }

  async ensurePanel(dialog) {
    if (this.panel) return this.panel;
    const { ProjectLibraryPanel } = await this.loadList();
    const panel = new ProjectLibraryPanel({
      workspaceId: this.workspaceId,
      workspaceSlug: this.workspaceSlug,
      program: this.program,
      surface: 'songs',
      // The page's mark for a Home whose songs are set up through the full
      // review (tools, place on the Map, assistant), one song or many.
      songSetup: Boolean(this.doc?.body?.dataset?.songSetupHome),
      dialog
    });
    await panel.init();
    this.panel = panel;
    return panel;
  }

  // Opens the dialog, then reads the list into it (the list says it is
  // loading meanwhile). A second press while it opens joins the first.
  open({ song = '', tab = '' } = {}) {
    if (!this.active) return Promise.resolve();
    if (this.opening) return this.opening;
    this.opening = (async () => {
      try {
        // A list started since the page loaded is not in the summary read
        // then: read it once more before deciding there is nothing to open.
        if (!this.view().visible) await this.refresh();
        if (!this.view().visible) return;
        await ensureStyles(this.doc);
        const dialog = this.ensureDialog();
        if (!dialog) return;
        this.renderTitle();
        if (!dialog.open) dialog.showModal();
        let panel;
        try {
          panel = await this.ensurePanel(dialog);
        } catch (_) {
          const status = this.doc.getElementById('projectLibraryStatus');
          if (status)
            status.textContent = 'The list could not be loaded. Close this and try again.';
          return;
        }
        await panel.open({ song, tab });
      } finally {
        this.opening = null;
      }
    })();
    return this.opening;
  }

  // Escape or Close: focus goes back to the button at once, a set-up sheet
  // left open inside the dialog closes (without taking focus), and the count
  // is read again, since the list may have changed while it was open. The
  // page is then told the dialog closed, whether or not the count could be
  // read.
  async closed() {
    this.doc.querySelector?.('[data-home-songs]')?.focus?.();
    try {
      (await import('./map-library-sheet.js'))
        .currentLibrarySheet()
        ?.close({ restoreFocus: false });
    } catch (_) {
      // No sheet.
    }
    try {
      await this.loadSummary();
      this.render();
    } finally {
      const EventCtor = this.win?.CustomEvent || globalThis.CustomEvent;
      if (typeof EventCtor === 'function')
        this.doc.dispatchEvent?.(new EventCtor(SONGS_CLOSED_EVENT));
    }
  }
}
