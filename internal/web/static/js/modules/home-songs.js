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
// (`&tab=…`); arriving opens the dialog and shows that pane, nothing more. The
// lead's line about new songs with no tags asks for the tagging round on them
// (`&round=new`): a view of the dialog that writes nothing until Save.
//
// One way in, not two. When the plugin that declared the Home has a page that
// may ask for this list (the `home.project_list` screen), that page's tab is
// the Home's way into it and the button is not drawn. Ori's server decides
// which page that is: it marks the workspace page as it draws it
// (`data-project-list-entry`, so the button never waits for the tabs) and the
// page's entry in the surface catalog (`project_list_entry`, which follows a
// plugin turned off or on). The dialog is unchanged, and a link, the Map's
// folder card and the page itself still open it.

import { workspacePageURL } from './workspace-routes.js';

export const SONGS_PANEL = 'songs';
// Another module on the page asks for the dialog with this event; its detail
// may name { song, tab }, or { view }: 'shortlist' or 'all' of a Base that has
// a shortlist.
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
 * The plugin page that stands in for the button, from the workspace's surface
 * catalog: the entry Ori's server marked, while it is available. A page that
 * cannot open has not taken the button's place.
 */
export function listEntryPage(surfaces) {
  return (
    (Array.isArray(surfaces) ? surfaces : []).find(
      surface => surface?.project_list_entry === true && surface?.available !== false
    ) || null
  );
}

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

/**
 * leaveFrame takes the browser's focus out of a plugin page's frame before one
 * of Ori's own screens opens for that page's ask: to the page's tab (the tab on
 * screen is its own, since only that page may ask), to the More menu's button
 * when a narrow window keeps the tab there, and otherwise to nothing. A page is
 * heard only while the focus is in its frame (workspace-surface-host.js), so
 * focus left there, or handed back there when the screen closes, would let the
 * page ask again unpressed. Ori's song list and its question about filling in
 * (base-fill-screen.js) both use it.
 */
export function leaveFrame(doc) {
  const inFrame = () => String(doc?.activeElement?.tagName || '').toUpperCase() === 'IFRAME';
  if (!inFrame()) return;
  const frame = doc.activeElement;
  const tabs = Array.from(doc.querySelectorAll?.('[data-cmd-plugin-dashboard]') || []);
  tabs.find(tab => tab.getAttribute?.('aria-pressed') === 'true' && !tab.hidden)?.focus?.();
  if (inFrame()) doc.querySelector?.('[data-cmd-plugin-more]')?.focus?.();
  if (inFrame()) frame.blur?.();
}

/**
 * The dialog a link asks for, or null: { song, tab, round } with only valid
 * parts. round is 'new' when the lead's line about new songs with no tags
 * asked for the tagging round on them (never with a song).
 */
export function songsLinkRequest(search) {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (params.get('panel') !== SONGS_PANEL) return null;
  const song = ENTRY.test(params.get('song') || '') ? params.get('song') : '';
  const tab = song && TABS.includes(params.get('tab')) ? params.get('tab') : '';
  return !song && params.get('round') === 'new' ? { song, tab, round: 'new' } : { song, tab };
}

/** The same address without the dialog request, so a reload does not reopen it. */
export function withoutSongsLink({ pathname = '', search = '', hash = '' } = {}) {
  const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
  if (params.get('panel') !== SONGS_PANEL) return `${pathname}${search || ''}${hash || ''}`;
  for (const key of ['panel', 'song', 'tab', 'round']) params.delete(key);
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
    // Whether the first read of the workspace's tabs is being waited for.
    this.tabsWatched = false;
  }

  get active() {
    return Boolean(this.workspaceId && this.program?.is_station === true && this.fetchImpl);
  }

  async init() {
    if (!this.active) return;
    const request = songsLinkRequest(this.win.location?.search);
    if (request) this.consumeLink();
    this.doc?.addEventListener?.(OPEN_SONGS_EVENT, event => void this.open(event?.detail || {}));
    // A plugin turned off or on, here or on the Plugins page, changes whose
    // way in the list has.
    this.doc?.addEventListener?.('ori:workspace-surfaces-changed', () => this.render());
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

  /**
   * The plugin page that has taken the button's place: its catalog entry, or
   * null when there is none. Until the workspace's tabs have been read once
   * (which waits for every station's status and can take seconds), the page's
   * own mark answers instead: undefined when a page stood in as Ori drew the
   * workspace page, so the button never shows and then leaves when the tab
   * arrives, and null otherwise, so every other Home has its button at once.
   * The first read then settles it either way, a failed one included.
   */
  entryPage() {
    const host = this.win?.WorkspaceSurfaceHost;
    if (!host) return null;
    if (host.catalogLoaded === true) return listEntryPage(host.surfaces);
    if (!this.tabsWatched) {
      this.tabsWatched = true;
      Promise.resolve(host.catalogReady).then(() => this.render());
    }
    return this.doc?.body?.dataset?.projectListEntry === '1' ? undefined : null;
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
    // No list, or a page's tab in the button's place (or about to be).
    if (!view.visible || this.entryPage() !== null) {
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
  open({ song = '', tab = '', round = '', view = '' } = {}) {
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
        if (!dialog.open) {
          // A plugin page asked: the focus is in its frame. It is taken out
          // first, so the browser hands it back to the page's tab, not to the
          // page, whenever this dialog closes or steps aside.
          this.leaveFrame();
          dialog.showModal();
        }
        let panel;
        try {
          panel = await this.ensurePanel(dialog);
        } catch (_) {
          const status = this.doc.getElementById('projectLibraryStatus');
          if (status)
            status.textContent = 'The list could not be loaded. Close this and try again.';
          return;
        }
        await panel.open({
          song,
          tab,
          ...(['new', 'listed'].includes(round) ? { round } : {}),
          ...(['all', 'shortlist'].includes(view) ? { view } : {})
        });
      } finally {
        this.opening = null;
      }
    })();
    return this.opening;
  }

  // Takes the focus out of a plugin page's frame (leaveFrame above).
  leaveFrame() {
    leaveFrame(this.doc);
  }

  // Where focus goes when the dialog closes: the button, when there is one.
  // Without it the browser hands focus back to what had it when the dialog
  // opened, which open() made sure is not a plugin page's frame; this looks
  // once more, for a browser that hands it back to the frame anyway.
  focusAfterClose() {
    const button = this.doc.querySelector?.('[data-home-songs]');
    if (button) button.focus?.();
    else this.leaveFrame();
  }

  // Escape or Close: focus goes back to the button at once (or stays out of
  // a plugin page, see focusAfterClose), a set-up sheet left open inside the
  // dialog closes (without taking focus), and the count is read again, since
  // the list may have changed while it was open. The page is then told the
  // dialog closed, whether or not the count could be read.
  async closed() {
    this.focusAfterClose();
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
