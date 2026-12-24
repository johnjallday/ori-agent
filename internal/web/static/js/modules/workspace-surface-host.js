import { FILL_CLOSED_EVENT, OPEN_FILL_EVENT } from './base-fill-events.js';
import { OPEN_SONGS_EVENT, SONGS_CLOSED_EVENT } from './home-songs.js';
import { ParentSurfaceBridge } from './workspace-surface-bridge.js';
import { workspaceOverlayCoordinator } from './workspace-overlay-coordinator.js';
import {
  isKeyRefusal,
  keyBanner,
  openPluginKeyDialog,
  readPluginKeys
} from './plugin-key-dialog.js';

const HOST_ICON_CLASSES = Object.freeze({
  puzzle: 'bi-puzzle',
  sliders: 'bi-sliders2-vertical',
  waveform: 'bi-soundwave',
  folder: 'bi-folder2-open',
  compass: 'bi-compass',
  grid: 'bi-grid-1x2'
});

// Bridge request types an inline-mounted surface may not use. They act on the
// modal surface the user is looking at, which an inline surface is not.
const INLINE_UNAVAILABLE_REQUESTS = new Set([
  'ori.surface.host.ask_ori',
  'ori.surface.host.create_task',
  'ori.surface.host.open_setup',
  'ori.surface.host.close'
]);

// A plugin dashboard's request for an outside host. Ori makes one only while
// the dashboard's tab is on screen (plugin dashboards PRD 26): a hidden frame
// keeps running, so the host refuses on its behalf rather than letting it
// fetch in the background.
const OUTSIDE_FETCH_OPERATION = 'outside.fetch';

// A plugin dashboard's ask for Ori's own screen for one project (a declared
// `screens` entry). The server only confirms the project is in this Home's
// list; opening the screen is done here, and only for the dashboard on screen,
// right after the person pressed something on that page, with no other dialog
// open. The page is told the project was found and nothing else.
const SHOW_PROJECT_OPERATION = 'home.project.show';
// The same ask for Ori's own list of the Home's projects, at the list rather
// than at one project (the `home.project_list` screen). The server only
// confirms the Home has a list; the same rules decide whether it is shown.
const SHOW_PROJECT_LIST_OPERATION = 'home.project_list.show';
// The same ask for Ori's own question about filling in the Base's songs (the
// `home.fill` screen). The server only confirms there is something to ask; the
// same rules decide whether it is shown. The question is Ori's: the page draws
// none of it, and is told only that it was shown, never the answer.
const SHOW_FILL_OPERATION = 'home.fill.show';
const PROJECT_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/;
// A dialog the person is in: a native one, a Bootstrap one, or the song list
// while it steps aside for a page-level review and is about to come back.
const OPEN_DIALOGS = 'dialog[open], .modal.show, [data-stepped-aside]';
// How long a browser counts a press as fresh. Where the browser cannot say
// which frame was pressed, a press made in one of Ori's dialogs could pass
// for a press on a page for this long, so no page is heard until then.
const PRESS_FRESH_MS = 5000;

// The Plugins page announces installs, updates, enables, disables and removals
// on this channel (plugin-lifecycle.js announceChanged).
const PLUGIN_CHANGE_CHANNEL = 'ori-plugins';

const STATE_TONES = Object.freeze({
  checking: 'loading',
  ready: 'clear',
  attention: 'attention',
  degraded: 'degraded',
  unavailable: 'degraded',
  disabled: 'degraded'
});

function text(value) {
  return typeof value === 'string' ? value : '';
}

function workspaceIDFromPage() {
  if (typeof window === 'undefined') return '';
  return String(window.currentWorkspaceId || document.body?.dataset?.workspaceId || '');
}

function createElement(documentRef, tag, className, content) {
  const node = documentRef.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

export class WorkspaceSurfaceHost {
  constructor(options = {}) {
    this.workspaceId = options.workspaceId || workspaceIDFromPage();
    this.fetch = options.fetch || globalThis.fetch?.bind(globalThis);
    this.document = options.document || globalThis.document || null;
    this.window = options.window || globalThis.window || null;
    this.coordinator = options.coordinator || workspaceOverlayCoordinator();
    this.Bridge = options.Bridge || ParentSurfaceBridge;
    this.confirm = options.confirm || (message => this.window?.confirm?.(message) ?? false);
    // Ori's own key dialog (plugin-key-dialog.js); injectable for tests.
    this.openKeyDialog = options.openKeyDialog || openPluginKeyDialog;
    this.readKeys = options.readKeys || readPluginKeys;
    this.schedule =
      options.schedule || ((callback, delay) => this.window?.setTimeout?.(callback, delay));
    this.cancelSchedule = options.cancelSchedule || (timer => this.window?.clearTimeout?.(timer));
    this.surfaces = [];
    // Whether the catalog has completed at least one load. An empty `surfaces`
    // is otherwise ambiguous — "this workspace has none" and "we have not asked
    // yet" look identical, and callers gating UI on it need to tell them apart.
    this.catalogLoaded = false;
    // Whether the last load failed in a way that may pass, so asking again helps.
    this.loadFailed = false;
    // Settles when that first load has, for a caller that draws something only
    // once the tabs are known (the Home's Songs button, home-songs.js).
    this.catalogReady = new Promise(resolve => {
      this._catalogReady = resolve;
    });
    this.active = null;
    // Surfaces mounted inline as workspace view modes (the user's dashboard and
    // any plugin dashboards), by surface key, each in its own container.
    // Independent of this.active so a modal can open over a dashboard without
    // tearing it down, and of each other so switching tabs reloads nothing.
    this.inlineMounts = new Map();
    // The most recently mounted inline surface, which `inline` reports.
    this.lastInlineKey = '';
    // The inline surface on screen; the others are told they are hidden.
    this.visibleInlineKey = null;
    // In-flight mounts by key, so concurrent mount requests for one surface
    // serialize instead of each appending their own frame.
    this.inlineMounting = new Map();
    this.loading = null;
    this.mapVisible = false;
    this.documentVisible = this.document?.visibilityState !== 'hidden';
    this.pollTimer = null;
    this.deepLinkHandled = false;
    this._boundVisibility = () => {
      this.setDocumentVisible(this.document?.visibilityState !== 'hidden');
    };
    this.document?.addEventListener?.('visibilitychange', this._boundVisibility);
    // A plugin disabled, removed or updated on the Plugins page (another tab),
    // or a capability removed on this page, must take its tab and open frame
    // with it at once, not at the next poll (plugin dashboards PRD 16).
    this._boundRefresh = () => {
      void this.refreshCatalog();
      // A key added or a vault unlocked on the Plugins page (another tab)
      // lets a page waiting on Ori's key banner load its data now.
      void this._recheckKeyBanners();
    };
    this.document?.addEventListener?.('ori:capabilities-changed', this._boundRefresh);
    // The dashboard page Ori's own project screen was last shown for. When the
    // person closes that screen the page is told it is in view once more: that
    // is its cue to read again, since they may have changed something there.
    this.screenShownFor = '';
    this._boundScreenClosed = () => {
      const key = this.screenShownFor;
      this.screenShownFor = '';
      const record = key ? this.inlineMounts.get(key) : null;
      record?.bridge?.visibility(this.documentVisible && this._inlineShown(key));
    };
    this.document?.addEventListener?.(SONGS_CLOSED_EVENT, this._boundScreenClosed);
    this.document?.addEventListener?.(FILL_CLOSED_EVENT, this._boundScreenClosed);
    // When the person last pressed something in one of Ori's dialogs (see
    // _pressed): the press that closes a dialog is one of them.
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.dialogPressedAt = Number.NEGATIVE_INFINITY;
    this._boundDialogPress = () => {
      if (this.document?.querySelector?.(OPEN_DIALOGS)) this.dialogPressedAt = this.now();
    };
    this.document?.addEventListener?.('pointerdown', this._boundDialogPress, true);
    this.document?.addEventListener?.('keydown', this._boundDialogPress, true);
    const Channel = options.BroadcastChannel || this.window?.BroadcastChannel;
    if (typeof Channel === 'function') {
      try {
        this._pluginChannel = new Channel(PLUGIN_CHANGE_CHANNEL);
        this._pluginChannel.addEventListener?.('message', this._boundRefresh);
      } catch (_error) {
        this._pluginChannel = null;
      }
    }
  }

  /**
   * Re-read the catalog once it has loaded at least once. Reconciliation then
   * closes any frame whose surface left or changed generation, and the command
   * view drops the tab.
   */
  refreshCatalog() {
    if (!this.catalogLoaded) return Promise.resolve(this.surfaces);
    return this.loadCatalog();
  }

  /** The most recently mounted inline surface record, or null. */
  get inline() {
    return (this.lastInlineKey && this.inlineMounts.get(this.lastInlineKey)) || null;
  }

  async loadCatalog() {
    if (!this.workspaceId || !this.fetch) {
      this.surfaces = [];
      return this.surfaces;
    }
    if (this.loading) return this.loading;
    const previousStationSignature = this._stationSignature(this.surfaces);
    this.loading = this._request(
      '/api/workspaces/' + encodeURIComponent(this.workspaceId) + '/surfaces'
    )
      .then(payload => {
        this.loadFailed = false;
        this.surfaces = Array.isArray(payload?.surfaces) ? payload.surfaces : [];
        this._reconcileActiveSurface();
        this._notifyStationsChanged(previousStationSignature);
        this._openDeepLink();
        return this.surfaces;
      })
      .catch(error => {
        // A catalog page has no Map to read again, and its pop-up may hold
        // changes that are not saved: both stay through a passing failure. The
        // server still decides on every request. A refusal (4xx) removes them.
        const passing = !(error?.status >= 400 && error.status < 500);
        this.loadFailed = passing;
        this.surfaces = this.surfaces.filter(
          surface => passing && surface?.placement === 'resource_catalog'
        );
        this._reconcileActiveSurface();
        this._notifyStationsChanged(previousStationSignature);
        return this.surfaces;
      })
      .finally(() => {
        this.loading = null;
        // Set on failure too: a failed catalog load is a definitive "we asked
        // and there is nothing to show", not a permanent unknown that would
        // leave optimistic UI hanging.
        this.catalogLoaded = true;
        this._catalogReady?.();
      });
    return this.loading;
  }

  // Poll responses include volatile metadata such as status.checked_at. The
  // Map does not render that metadata, so it must not trigger a full Command
  // view rebuild. Keep the signature aligned with stations(), plus plugin
  // generation so a changed contribution is never mistaken for a no-op.
  _stationSignature(surfaces) {
    return JSON.stringify(
      (Array.isArray(surfaces) ? surfaces : []).map(surface => ({
        key: text(surface?.key),
        label: text(surface?.label) || 'Plugin surface',
        icon: HOST_ICON_CLASSES[surface?.icon?.value] || 'bi-puzzle',
        available: surface?.available !== false,
        generation: text(surface?.plugin?.generation),
        state: this.stationState(surface)
      }))
    );
  }

  _notifyStationsChanged(previousSignature) {
    if (this._stationSignature(this.surfaces) !== previousSignature) this._notifyChanged();
  }

  stations() {
    return this.surfaces
      .filter(surface => surface?.placement === 'map_modal')
      .map(surface => ({
        key: text(surface.key),
        label: text(surface.label) || 'Plugin surface',
        icon: HOST_ICON_CLASSES[surface.icon?.value] || 'bi-puzzle',
        state: () =>
          this.stationState(this.surfaces.find(item => item?.key === surface.key) || surface),
        action: trigger => {
          void this.open(surface.key, trigger);
        }
      }));
  }

  /**
   * The pop-ups a resource workspace's catalog page offers. Only the server
   * decides which workspace has one, so an unavailable one is left out rather
   * than drawn as a button that does nothing.
   */
  catalogActions() {
    return this.surfaces
      .filter(surface => surface?.placement === 'resource_catalog' && surface?.available !== false)
      .map(surface => ({
        key: text(surface.key),
        label: text(surface.label) || 'Plugin surface',
        description: text(surface.description),
        open: trigger => this.open(surface.key, trigger)
      }));
  }

  projectEntryActions() {
    return this.surfaces
      .filter(surface => surface?.placement === 'project_entry')
      .map(surface => {
        const state = text(surface?.status?.state) || 'checking';
        const enabled = surface?.available !== false && state === 'ready';
        return {
          key: text(surface.key),
          label: text(surface.label) || 'Project action',
          description: text(surface.description),
          enabled,
          disabledReason: enabled
            ? ''
            : text(surface?.status?.description) || 'Set up the required workspace runtime first.',
          setupAvailable: Boolean(surface?.features?.open_setup),
          badge: state === 'ready' ? text(surface?.status?.value) : '',
          run: trigger => this.runProjectEntryTask(surface.key, trigger),
          open: trigger => this.open(surface.key, trigger),
          setup: () => this.openProjectEntrySetup(surface.key)
        };
      });
  }

  stationState(surface) {
    const status = surface?.status || {};
    const state = text(status.state) || (surface?.available === false ? 'unavailable' : 'checking');
    return {
      applies: true,
      value: text(status.value) || (state === 'checking' ? 'Checking…' : 'Unavailable'),
      description: text(status.description) || 'Plugin surface status',
      tone: STATE_TONES[state] || 'degraded'
    };
  }

  async _openHeadlessSession(surface) {
    if (!surface || !this.workspaceId || !this.fetch) return null;
    return this._request(
      '/api/workspaces/' +
        encodeURIComponent(this.workspaceId) +
        '/surfaces/' +
        encodeURIComponent(surface.key) +
        '/sessions',
      { method: 'POST' }
    );
  }

  async _closeHeadlessSession(session) {
    if (!session || !this.fetch) return;
    await this.fetch('/api/workspace-surfaces/sessions', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session })
    }).catch(() => {});
  }

  async runProjectEntryTask(surfaceKey, _trigger = null) {
    const surface = this.surfaces.find(item => item?.key === surfaceKey);
    const action = this.projectEntryActions().find(item => item.key === surfaceKey);
    if (!surface || !action) return false;
    if (!action.enabled) {
      if (action.setupAvailable) await this.openProjectEntrySetup(surfaceKey);
      return false;
    }
    let opened = null;
    try {
      opened = await this._openHeadlessSession(surface);
      if (!opened?.session) return false;
      const intent = await this._intentForSession(opened.session, 'create_task', '', {
        variables: {}
      });
      const result = await this._applyResolvedTaskIntent(intent);
      return Boolean(result?.ok);
    } catch (_error) {
      return false;
    } finally {
      await this._closeHeadlessSession(opened?.session);
    }
  }

  async openProjectEntrySetup(surfaceKey) {
    const surface = this.surfaces.find(item => item?.key === surfaceKey);
    if (!surface) return false;
    let opened = null;
    try {
      opened = await this._openHeadlessSession(surface);
      if (!opened?.session) return false;
      const intent = await this._intentForSession(opened.session, 'open_setup', '');
      this.window?.SetupWizard?.open?.();
      this._dispatch('ori:workspace-surface-open-setup', {
        providerId: intent.provider_id,
        requirementKey: intent.requirement_key
      });
      return true;
    } catch (_error) {
      return false;
    } finally {
      await this._closeHeadlessSession(opened?.session);
    }
  }

  setMapVisible(visible) {
    this.mapVisible = Boolean(visible);
    this._schedulePolling();
  }

  setDocumentVisible(visible) {
    const wasVisible = this.documentVisible;
    this.documentVisible = Boolean(visible);
    this.active?.bridge?.visibility(this.documentVisible);
    this._announceInlineVisibility();
    this._schedulePolling();
    // Coming back to the tab is when a change made elsewhere shows up.
    if (!wasVisible && this.documentVisible) void this.refreshCatalog();
  }

  /**
   * Name the inline surface on screen ('' for none). Hidden dashboards keep
   * their frames and sessions but are told they are hidden, so a well-behaved
   * page pauses its own work. Until this is first called every mounted frame
   * is treated as visible, which is the single-dashboard behaviour.
   */
  setInlineVisible(surfaceKey) {
    const next = text(surfaceKey);
    if (next === this.visibleInlineKey) return;
    this.visibleInlineKey = next;
    this._announceInlineVisibility();
  }

  _inlineShown(key) {
    return this.visibleInlineKey === null || this.visibleInlineKey === key;
  }

  /**
   * Whether a frame may ask for an outside request now: only an inline
   * dashboard that is the tab on screen, in a browser tab that is not hidden.
   * Modal surfaces never declare outside.fetch, so they are refused too.
   */
  _outsideAllowed(mounted) {
    if (!mounted || !this.inlineMounts.has(text(mounted.surface?.key))) return false;
    return this.documentVisible && this._inlineShown(text(mounted.surface?.key));
  }

  /**
   * Whether the person is in this page: the browser's focus is in the page's
   * own frame, in a window that has focus. A press on the page puts it there;
   * a press anywhere else in Ori, or one of Ori's own dialogs, takes it away.
   * It is what ties "the person pressed something" to this page and no other
   * part of Ori, which the browser's own press record cannot say.
   */
  _focusIn(mounted) {
    const frame = mounted?.frame;
    if (!frame || this.document?.activeElement !== frame) return false;
    return this.document?.hasFocus?.() !== false;
  }

  /**
   * Whether the person just pressed something on the page that asked.
   *
   * A browser that records presses per frame says so with the page's message
   * (`pressed`, see ParentSurfaceBridge): a press on Ori's own page, such as
   * the one that closed a dialog, never counts for the page, and a page whose
   * bridge does not ask the browser to say is not heard.
   *
   * Elsewhere there is only the window's record, which a press anywhere sets.
   * A press made in one of Ori's dialogs (the one that closes it, say) would
   * then count for a page that takes the focus back, and the page could
   * reopen the dialog each time it is closed. So for as long as such a press
   * is fresh, no page is heard.
   */
  _pressed(pressed) {
    const Message = this.window?.MessageEvent;
    if (typeof Message === 'function' && 'userActivation' in Message.prototype) {
      return pressed === true;
    }
    if (this.window?.navigator?.userActivation?.isActive === false) return false;
    return this.now() - this.dialogPressedAt >= PRESS_FRESH_MS;
  }

  /**
   * Why a frame may not have one of Ori's own screens shown now, as a bridge
   * error, or null when it may. Only the dashboard on screen may ask; only
   * while the person is in that page and just pressed something on it (so a
   * page cannot ask on load, on a timer, or off a press made elsewhere in
   * Ori); and only while no dialog is open (a page must not move a screen the
   * person is already in). The press is checked before the dialogs, so a page
   * that asks without one learns nothing about what Ori is showing.
   *
   * `press` is what the browser said of the page's press with its message. It
   * is left out for the second look after the server answers, which asks only
   * whether the person is still in the page.
   */
  _screenRefusal(mounted, press) {
    if (!this._outsideAllowed(mounted)) {
      return this._bridgeError(
        'tab_not_open',
        'Ori shows its own screens only while this tab is open.'
      );
    }
    if (!this._focusIn(mounted) || (press && !this._pressed(press.pressed))) {
      return this._bridgeError(
        'press_required',
        'Ori shows its own screen only when you press something on the page.'
      );
    }
    if (this.active || this.document?.querySelector?.(OPEN_DIALOGS)) {
      return this._bridgeError('screen_busy', 'Ori is already showing a screen. Close it first.');
    }
    return null;
  }

  /**
   * Open Ori's own screen for a project the server found in this Home's list:
   * the Home's song list, at that project. The reply took a moment, so that
   * the page is on screen, the person is still in it and no dialog has opened
   * is checked again first.
   */
  _showProject(mounted, result) {
    const id = text(result?.result?.id);
    if (!PROJECT_ID.test(id)) {
      return this._bridgeError('project_not_found', "That project is not in this Base's list.");
    }
    const refusal = this._screenRefusal(mounted);
    if (refusal) return refusal;
    this.screenShownFor = text(mounted.surface?.key);
    this._dispatch(OPEN_SONGS_EVENT, { song: id });
    return { ok: true, result: { id } };
  }

  /**
   * Open Ori's own list of the Home's projects, which the server found this
   * Home has. Checked again first, as for one project. The page is told its
   * ask was taken and nothing about the list.
   */
  _showProjectList(mounted) {
    const refusal = this._screenRefusal(mounted);
    if (refusal) return refusal;
    this.screenShownFor = text(mounted.surface?.key);
    this._dispatch(OPEN_SONGS_EVENT, {});
    return { ok: true, result: {} };
  }

  /**
   * Show Ori's own question about filling in the Base's songs, which the
   * server said there is something to ask about. Checked again first, as for
   * the list. The page is told its ask was taken and nothing of the answer:
   * it learns what happened from its own read when it is told it is in view
   * again.
   */
  _showFill(mounted) {
    const refusal = this._screenRefusal(mounted);
    if (refusal) return refusal;
    this.screenShownFor = text(mounted.surface?.key);
    this._dispatch(OPEN_FILL_EVENT, { workspaceId: this.workspaceId });
    return { ok: true, result: {} };
  }

  _announceInlineVisibility() {
    for (const [key, record] of this.inlineMounts) {
      record.bridge?.visibility(this.documentVisible && this._inlineShown(key));
    }
  }

  async open(surfaceKey, trigger = null) {
    if (this.active) await this.close();
    const surface = this.surfaces.find(item => item?.key === surfaceKey);
    if (!surface || surface.available === false || !this.document || !this.fetch) return false;

    const opened = await this._request(
      '/api/workspaces/' +
        encodeURIComponent(this.workspaceId) +
        '/surfaces/' +
        encodeURIComponent(surface.key) +
        '/sessions',
      { method: 'POST' }
    );
    if (!opened?.session || !opened?.frame_url) return false;

    const modal = createElement(this.document, 'section', 'workspace-surface-modal');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'workspaceSurfaceTitle');

    const backdrop = createElement(this.document, 'button', 'workspace-surface-backdrop');
    backdrop.type = 'button';
    backdrop.setAttribute('aria-label', 'Close ' + text(surface.label));
    const panel = createElement(this.document, 'div', 'workspace-surface-panel ui-section');
    const header = createElement(this.document, 'header', 'workspace-surface-header');
    const identity = createElement(this.document, 'div', 'workspace-surface-identity');
    identity.appendChild(
      createElement(this.document, 'span', 'workspace-surface-eyebrow', 'Plugin workspace surface')
    );
    const title = createElement(
      this.document,
      'h2',
      'workspace-surface-title',
      text(surface.label)
    );
    title.id = 'workspaceSurfaceTitle';
    identity.appendChild(title);
    const close = createElement(
      this.document,
      'button',
      'workspace-surface-close modern-btn modern-btn-secondary',
      'Close'
    );
    close.type = 'button';
    close.setAttribute('aria-label', 'Close ' + text(surface.label));
    header.appendChild(identity);
    header.appendChild(close);

    const frame = createElement(this.document, 'iframe', 'workspace-surface-frame');
    frame.title = text(surface.label);
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('credentialless', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = opened.frame_url;
    const width = Math.max(320, Math.min(1600, Number(surface.modal?.width || 720)));
    const height = Math.max(240, Math.min(1200, Number(surface.modal?.height || 560)));
    panel.style.setProperty('--workspace-surface-width', width + 'px');
    panel.style.setProperty('--workspace-surface-height', height + 'px');
    panel.appendChild(header);
    panel.appendChild(frame);
    modal.appendChild(backdrop);
    modal.appendChild(panel);
    this.document.body.appendChild(modal);

    const overlayId = 'workspace-surface:' + surface.key;
    const features = surface.features || {};
    const bridge = new this.Bridge({
      frameWindow: frame.contentWindow,
      eventTarget: this.window,
      surface: {
        key: text(surface.key),
        plugin_id: text(surface.plugin?.id),
        capability_id: text(surface.capability_id),
        surface_id: text(surface.surface_id),
        label: text(surface.label)
      },
      features: {
        operation: true,
        confirmation: Boolean(features.confirmation),
        state: Boolean(features.state),
        // Retired: never advertised, whatever an older catalog or manifest says.
        ask_ori: false,
        create_task: Boolean(features.create_task),
        open_setup: Boolean(features.open_setup),
        close: Boolean(features.close)
      },
      onRequest: request => this._handleFrameRequest(request)
    });

    this.active = {
      surface,
      session: opened.session,
      modal,
      frame,
      bridge,
      overlayId,
      trigger,
      closing: false
    };
    this.coordinator.open({
      id: overlayId,
      kind: 'modal',
      trigger,
      container: modal,
      onClose: () => this._teardownActive()
    });
    frame.addEventListener('load', () => bridge.start(), { once: true });
    close.addEventListener('click', () => void this.close());
    backdrop.addEventListener('click', () => void this.close());
    close.focus();
    this._setDeepLink(surface.key);
    this._schedulePolling();
    return true;
  }

  async close() {
    const active = this.active;
    if (!active || active.closing) return false;
    active.closing = true;
    if (!this.coordinator.close(active.overlayId)) this._teardownActive();
    return true;
  }

  /**
   * Mount a surface inline, into a container the caller owns, instead of as a
   * modal. Used by workspace_view surfaces — currently user dashboards.
   *
   * The frame is built with exactly the same isolation as the modal path:
   * `sandbox="allow-scripts"` (no allow-same-origin, so the document has an
   * opaque origin and cannot reach parent DOM or cookies), `credentialless`,
   * and `referrerpolicy="no-referrer"`. Any divergence here would quietly make
   * the inline path weaker than the modal one.
   *
   * Mounting is idempotent: re-mounting the same surface into the same still-
   * populated container is a no-op. The caller can therefore call this on every
   * render without reloading the frame or dropping its bridge. Each surface
   * keeps its own frame, so mounting one dashboard never unmounts another.
   *
   * `probe: true` fetches the entry document before placing the frame, so a
   * page Ori cannot serve (a missing entry file, an invalidated session) is
   * reported as a failed mount instead of an error body inside the frame.
   */
  async mountInline(surfaceKey, container, options = {}) {
    if (!container || !this.document || !this.fetch) return false;
    const key = text(surfaceKey);
    // Mounts of one surface are serialized. render() can fire again while the
    // first mount is still awaiting its session response, and two concurrent
    // mounts would each see an empty slot and append their own frame — leaving
    // two live dashboards stacked in the container, only one of them tracked.
    const previous = this.inlineMounting.get(key);
    const attempt = (async () => {
      if (previous) await previous.catch(() => {});
      return this._mountInlineOnce(key, container, options);
    })();
    this.inlineMounting.set(key, attempt);
    try {
      return await attempt;
    } finally {
      if (this.inlineMounting.get(key) === attempt) this.inlineMounting.delete(key);
    }
  }

  async _mountInlineOnce(surfaceKey, container, options = {}) {
    const surface = this.surfaces.find(item => item?.key === surfaceKey);
    if (!surface || surface.available === false) return false;

    const mounted = this.inlineMounts.get(surfaceKey);
    if (mounted && mounted.container === container && mounted.frame?.parentNode === container) {
      this.lastInlineKey = surfaceKey;
      return true;
    }
    await this.unmountInline(surfaceKey);

    let opened;
    try {
      opened = await this._request(
        '/api/workspaces/' +
          encodeURIComponent(this.workspaceId) +
          '/surfaces/' +
          encodeURIComponent(surface.key) +
          '/sessions',
        { method: 'POST' }
      );
    } catch (error) {
      if (options.probe) return false;
      throw error;
    }
    if (!opened?.session || !opened?.frame_url) return false;
    if (options.probe && !(await this._entryServes(opened.frame_url))) {
      await this._closeHeadlessSession(opened.session);
      return false;
    }

    const frame = createElement(this.document, 'iframe', 'workspace-surface-frame-inline');
    frame.title = text(surface.label);
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('credentialless', '');
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.src = opened.frame_url;
    // Belt and braces: never leave an untracked frame behind in the container.
    for (const child of Array.from(container.children || [])) {
      if (child?.tagName === 'IFRAME') child.remove();
    }
    container.appendChild(frame);

    const features = surface.features || {};
    const record = { surface, session: opened.session, frame, container, bridge: null };
    record.bridge = new this.Bridge({
      frameWindow: frame.contentWindow,
      eventTarget: this.window,
      surface: {
        key: text(surface.key),
        plugin_id: text(surface.plugin?.id),
        capability_id: text(surface.capability_id),
        surface_id: text(surface.surface_id),
        label: text(surface.label)
      },
      features: {
        operation: true,
        confirmation: Boolean(features.confirmation),
        state: Boolean(features.state),
        // Retired: never advertised, whatever an older catalog or manifest says.
        ask_ori: false,
        create_task: Boolean(features.create_task),
        open_setup: Boolean(features.open_setup),
        close: Boolean(features.close)
      },
      // Requests are bound to this record, not to this.active, so an inline
      // surface and a modal surface cannot be confused for one another.
      onRequest: request => this._handleFrameRequest(request, record)
    });

    this.inlineMounts.set(surfaceKey, record);
    this.lastInlineKey = surfaceKey;
    frame.addEventListener(
      'load',
      () => {
        record.bridge.start();
      },
      { once: true }
    );
    this._schedulePolling();
    return true;
  }

  /**
   * Whether the entry document a session points at is actually served. The
   * frame token authorizes assets only, so this GET reads nothing a frame
   * could not; it exists so a broken page becomes Ori's message, not a blank
   * or error-text panel.
   */
  async _entryServes(frameURL) {
    try {
      const response = await this.fetch(frameURL, { credentials: 'omit' });
      const type = text(response?.headers?.get?.('Content-Type'));
      return Boolean(response?.ok) && type.toLowerCase().startsWith('text/html');
    } catch (_error) {
      return false;
    }
  }

  /**
   * Unmount one inline surface, or every inline surface when no key is given.
   * Resolves true when something was unmounted.
   */
  async unmountInline(surfaceKey) {
    const keys =
      surfaceKey === undefined ? Array.from(this.inlineMounts.keys()) : [text(surfaceKey)];
    let unmounted = false;
    for (const key of keys) {
      const mounted = this.inlineMounts.get(key);
      if (!mounted) continue;
      unmounted = true;
      this.inlineMounts.delete(key);
      if (this.lastInlineKey === key) this.lastInlineKey = '';
      this._clearKeyBanner(mounted);
      mounted.bridge?.destroy();
      mounted.frame?.remove();
      if (mounted.session && this.fetch) {
        void this.fetch('/api/workspace-surfaces/sessions', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ session: mounted.session })
        }).catch(() => {});
      }
    }
    if (unmounted) this._schedulePolling();
    return unmounted;
  }

  /** The surface most recently mounted inline, if any. */
  inlineSurfaceKey() {
    return text(this.inline?.surface?.key);
  }

  async _handleFrameRequest(request, mounted = null) {
    const active = mounted || this.active;
    if (!active)
      return this._bridgeError(
        'session_invalidated',
        'This plugin surface is no longer available.'
      );
    const payload = request.payload || {};
    // Host intents (Ask Ori, create task, setup, close) are modal-surface
    // affordances and address this.active. An inline surface must not be able
    // to reach them by name, or it would act on whichever modal happens to be
    // open. v1 inline surfaces declare none of these features anyway.
    if (mounted && INLINE_UNAVAILABLE_REQUESTS.has(request.type)) {
      return this._bridgeError('host_intent_unavailable', 'That host action is unavailable.');
    }
    switch (request.type) {
      case 'ori.surface.operation.invoke': {
        const operationId = text(payload.operation_id);
        if (operationId === OUTSIDE_FETCH_OPERATION && !this._outsideAllowed(mounted)) {
          return this._bridgeError(
            'tab_not_open',
            'Ori fetches from outside services only while this tab is open.'
          );
        }
        // Only a dashboard can have declared a screen; a pop-up surface's own
        // operation of the same name is left to its plugin.
        const showsProject = Boolean(mounted) && operationId === SHOW_PROJECT_OPERATION;
        const showsList = Boolean(mounted) && operationId === SHOW_PROJECT_LIST_OPERATION;
        const showsFill = Boolean(mounted) && operationId === SHOW_FILL_OPERATION;
        if (showsProject || showsList || showsFill) {
          const refusal = this._screenRefusal(mounted, { pressed: request.pressed });
          if (refusal) return refusal;
        }
        const result = await this._invokeOperation(operationId, payload.input || {}, active);
        if (operationId === OUTSIDE_FETCH_OPERATION && mounted) {
          this._noteOutsideResult(mounted, result, text(payload.input?.key));
        }
        if (showsProject && result.ok) return this._showProject(mounted, result);
        if (showsList && result.ok) return this._showProjectList(mounted);
        if (showsFill && result.ok) return this._showFill(mounted);
        return result;
      }
      case 'ori.surface.state.get':
        return this._state('get', payload, active);
      case 'ori.surface.state.set':
        return this._state('set', payload, active);
      case 'ori.surface.state.delete':
        return this._state('delete', payload, active);
      case 'ori.surface.host.ask_ori':
        // Retired with Ori's Ask Ori persona. An older plugin release may still
        // send it; it is refused here, before any host request, panel or model,
        // and its context is never read. Work goes to this workspace's own
        // chat, outside the surface.
        return this._bridgeError(
          'ask_ori_retired',
          "Ask Ori has been retired. Use this workspace's own chat instead."
        );
      case 'ori.surface.host.create_task':
        return this._createTask(text(payload.template_id), payload.variables || {});
      case 'ori.surface.host.open_setup':
        return this._openSetup();
      case 'ori.surface.status_changed':
        await this.loadCatalog();
        return { ok: true, result: { refreshed: true } };
      case 'ori.surface.host.close':
        this.window?.setTimeout?.(() => void this.close(), 0);
        return { ok: true, result: { closed: true } };
      default:
        return this._bridgeError('host_intent_unavailable', 'That host action is unavailable.');
    }
  }

  async _invokeOperation(operationId, input, active = this.active) {
    const invoke = confirmationToken =>
      this._request('/api/workspace-surfaces/operations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: active.session,
          operation_id: operationId,
          input,
          ...(confirmationToken ? { confirmation_token: confirmationToken } : {})
        })
      });
    try {
      const response = await invoke('');
      return { ok: true, result: response?.output };
    } catch (error) {
      if (error.code !== 'confirmation_required' || !error.confirmationId) {
        return this._bridgeError(error.code || 'service_unavailable', error.message);
      }
      const approved = await Promise.resolve(
        this.confirm(
          `${text(active.surface.label) || 'This plugin'} wants to run ${operationId}. Review this exact action before continuing.`
        )
      );
      if (!approved) {
        await this._request('/api/workspace-surfaces/confirmations', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session: active.session,
            confirmation_id: error.confirmationId
          })
        }).catch(() => {});
        return this._bridgeError('confirmation_cancelled', 'The plugin action was cancelled.');
      }
      try {
        const approval = await this._request('/api/workspace-surfaces/confirmations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            session: active.session,
            confirmation_id: error.confirmationId
          })
        });
        const response = await invoke(text(approval?.confirmation_token));
        return { ok: true, result: response?.output };
      } catch (confirmedError) {
        return this._bridgeError(
          confirmedError.code || 'confirmation_invalid',
          confirmedError.message
        );
      }
    }
  }

  async _state(action, payload, active = this.active) {
    try {
      const result = await this._request('/api/workspace-surfaces/state', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: active.session,
          action,
          key: text(payload.key),
          ...(action === 'set'
            ? {
                schema_version: Number(payload.schema_version || 0),
                expected_revision: text(payload.expected_revision),
                value: payload.value
              }
            : {}),
          ...(action === 'delete' ? { expected_revision: text(payload.expected_revision) } : {})
        })
      });
      return { ok: true, result };
    } catch (error) {
      return this._bridgeError(error.code || 'state_invalid', error.message);
    }
  }

  async _createTask(templateId, variables) {
    try {
      const intent = await this._intent('create_task', '', {
        ...(templateId ? { template_id: templateId } : {}),
        variables: variables && typeof variables === 'object' ? variables : {}
      });
      return this._applyResolvedTaskIntent(intent);
    } catch (error) {
      return this._bridgeError(error.code || 'task_unavailable', error.message);
    }
  }

  async _applyResolvedTaskIntent(intent) {
    const task = intent?.task || {};
    const page = this.window?.workspaceDetail;
    if (
      !page ||
      typeof page.createTask !== 'function' ||
      typeof task.title !== 'string' ||
      !task.title.trim() ||
      typeof task.details !== 'string' ||
      !Array.isArray(task.required_capabilities)
    ) {
      return this._bridgeError('task_unavailable', 'The workspace ticket could not be created.');
    }
    const workspace = page.workspace || {};
    const assignee =
      text(workspace.entry_agent_name) || text(workspace.shared_data?.entry_agent_name);
    const created = await page.createTask(task.title, task.details, '', {
      assignee,
      requiredCapabilities: task.required_capabilities,
      successToast: false
    });
    if (!created?.id) {
      return this._bridgeError('task_create_failed', 'The workspace ticket could not be created.');
    }
    if (task.auto_start) {
      if (typeof page.executeTask !== 'function') {
        return this._bridgeError(
          'task_start_failed',
          'The workspace ticket was created but could not be started.'
        );
      }
      await page.executeTask(created.id, { skipConfirm: true, skipModal: true });
    }
    await this.loadCatalog();
    return {
      ok: true,
      result: { task_id: String(created.id), started: Boolean(task.auto_start) }
    };
  }

  async _openSetup() {
    try {
      const intent = await this._intent('open_setup', '');
      this.window?.setTimeout?.(() => {
        void this.close();
        this.window?.SetupWizard?.open?.();
        this._dispatch('ori:workspace-surface-open-setup', {
          providerId: intent.provider_id,
          requirementKey: intent.requirement_key
        });
      }, 0);
      return { ok: true, result: { opened: true } };
    } catch (error) {
      return this._bridgeError(error.code || 'intent_unavailable', error.message);
    }
  }

  _intent(type, context, extra = {}) {
    return this._intentForSession(this.active.session, type, context, extra);
  }

  _intentForSession(session, type, context, extra = {}) {
    return this._request('/api/workspace-surfaces/intents', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        session,
        type,
        ...(context ? { context } : {}),
        ...(extra && typeof extra === 'object' ? extra : {})
      })
    });
  }

  /**
   * After an outside request: a key refusal shows Ori's own banner above the
   * page (PRD 34), and a request that worked with that key clears it. The
   * banner is Ori's element in Ori's document; the page only ever sees the
   * refusal's code and message, never a key.
   */
  _noteOutsideResult(record, result, keyId) {
    const code = text(result?.error?.code);
    if (!result?.ok && isKeyRefusal(code) && keyId) {
      void this._showKeyBanner(record, code, keyId);
      return;
    }
    if (result?.ok && record.keyBanner && record.keyBanner.keyId === keyId) {
      this._clearKeyBanner(record);
    }
  }

  async _showKeyBanner(record, code, keyId) {
    if (record.keyBanner?.code === code && record.keyBanner?.keyId === keyId) return;
    if (record.keyBanner?.pending) return;
    const pluginId = text(record.surface?.plugin?.id);
    if (!pluginId || !this.document || !record.container) return;
    record.keyBanner = { code, keyId, pending: true, node: null };
    let key = null;
    try {
      const state = await this.readKeys(this.fetch, pluginId);
      key = (state.keys || []).find(entry => text(entry?.id) === keyId) || null;
    } catch (_error) {
      key = null;
    }
    // The page may have been closed, or the banner cleared, meanwhile.
    if (this.inlineMounts.get(text(record.surface?.key)) !== record || !record.keyBanner) return;
    const words = keyBanner(code, key || { id: keyId }, text(record.surface?.label));
    const banner = createElement(this.document, 'div', 'plugin-key-banner');
    banner.setAttribute('role', 'alert');
    banner.setAttribute('data-plugin-key-banner', code);
    banner.appendChild(
      createElement(this.document, 'p', 'plugin-key-banner-message', words.message)
    );
    const action = createElement(
      this.document,
      'button',
      'modern-btn modern-btn-primary modern-btn-sm',
      words.action
    );
    action.type = 'button';
    action.setAttribute('data-plugin-key-banner-action', '');
    action.addEventListener('click', () => void this._resolveKeyBanner(record, action));
    banner.appendChild(action);
    record.keyBanner.node?.remove?.();
    if (typeof record.container.insertBefore === 'function' && record.frame) {
      record.container.insertBefore(banner, record.frame);
    } else {
      record.container.appendChild(banner);
    }
    record.keyBanner = { code, keyId, pending: false, node: banner };
  }

  async _resolveKeyBanner(record, trigger) {
    const banner = record.keyBanner;
    if (!banner || banner.pending) return;
    const saved = await this.openKeyDialog({
      document: this.document,
      fetch: this.fetch,
      pluginId: text(record.surface?.plugin?.id),
      keyId: banner.keyId,
      pageLabel: text(record.surface?.label),
      trigger,
      mode: banner.code === 'vault_locked' ? 'unlock' : ''
    });
    if (saved) await this._reloadInline(record);
  }

  _clearKeyBanner(record) {
    record.keyBanner?.node?.remove?.();
    record.keyBanner = null;
  }

  /**
   * Reload one plugin page in its own frame so it fetches again with the key
   * now in place. Ori's page itself is not reloaded.
   */
  async _reloadInline(record) {
    const key = text(record.surface?.key);
    const container = record.container;
    if (this.inlineMounts.get(key) !== record) return false;
    this._clearKeyBanner(record);
    await this.unmountInline(key);
    return this.mountInline(key, container, { probe: true });
  }

  /** Reload every page whose banner's key is now usable. */
  async _recheckKeyBanners() {
    for (const record of Array.from(this.inlineMounts.values())) {
      const banner = record.keyBanner;
      if (!banner || banner.pending) continue;
      try {
        const state = await this.readKeys(this.fetch, text(record.surface?.plugin?.id));
        const key = (state.keys || []).find(entry => text(entry?.id) === banner.keyId);
        if (key?.state === 'set') await this._reloadInline(record);
      } catch (_error) {
        // Keep the banner; its button still works.
      }
    }
  }

  _bridgeError(code, message) {
    return {
      ok: false,
      error: {
        code: text(code) || 'host_request_failed',
        message: text(message) || 'Ori could not complete that request.'
      }
    };
  }

  _teardownActive() {
    const active = this.active;
    if (!active) return;
    this.active = null;
    active.bridge.destroy();
    active.modal.remove();
    this._setDeepLink('');
    this._schedulePolling();
    if (active.session && this.fetch) {
      void this.fetch('/api/workspace-surfaces/sessions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: active.session })
      }).catch(() => {});
    }
  }

  _reconcileActiveSurface() {
    this._reconcileInlineSurface();
    if (!this.active) return;
    const current = this.surfaces.find(surface => surface?.key === this.active.surface?.key);
    if (
      !current ||
      current.available === false ||
      text(current.plugin?.generation) !== text(this.active.surface?.plugin?.generation)
    ) {
      this.active.bridge.invalidate('session_invalidated');
      void this.close();
      return;
    }
    this.active.surface = current;
  }

  // A dashboard deleted from the workspace folder, or a plugin dashboard whose
  // plugin was disabled, uninstalled or detached, disappears from the catalog.
  // A plugin update changes its generation. Either way tear the frame down
  // rather than leave a live bridge pointed at a session the server has
  // already closed; the page mounts the current generation afresh.
  _reconcileInlineSurface() {
    for (const [key, record] of Array.from(this.inlineMounts)) {
      const current = this.surfaces.find(surface => surface?.key === key);
      if (
        !current ||
        current.available === false ||
        text(current.plugin?.generation) !== text(record.surface?.plugin?.generation)
      ) {
        record.bridge?.invalidate?.('session_invalidated');
        void this.unmountInline(key);
        continue;
      }
      record.surface = current;
    }
  }

  _schedulePolling() {
    if (this.pollTimer) {
      this.cancelSchedule?.(this.pollTimer);
      this.pollTimer = null;
    }
    if (!this.documentVisible || (!this.mapVisible && !this.active && this.inlineMounts.size === 0))
      return;
    const seconds = this.active
      ? Math.max(1, Math.min(60, Number(this.active.surface?.polling?.open_seconds || 1)))
      : Math.max(
          5,
          Math.min(60, ...this.surfaces.map(surface => Number(surface?.polling?.map_seconds || 60)))
        );
    this.pollTimer = this.schedule?.(async () => {
      this.pollTimer = null;
      await this.loadCatalog();
      this._schedulePolling();
    }, seconds * 1000);
  }

  _openDeepLink() {
    if (this.deepLinkHandled || this.active || !this.window?.location) return;
    this.deepLinkHandled = true;
    const key = new URLSearchParams(this.window.location.search || '').get('surface');
    if (key && this.surfaces.some(surface => surface?.key === key && surface.available !== false)) {
      void this.open(key, null);
    }
  }

  _setDeepLink(key) {
    if (!this.window?.history || !this.window?.location) return;
    const params = new URLSearchParams(this.window.location.search || '');
    if (key) params.set('surface', key);
    else params.delete('surface');
    const query = params.toString();
    const next = this.window.location.pathname + (query ? '?' + query : '');
    this.window.history.replaceState(null, '', next);
  }

  async _request(path, options = {}) {
    const response = await this.fetch(path, { credentials: 'same-origin', ...options });
    if (response.ok) {
      if (response.status === 204) return null;
      return response.json();
    }
    let payload = {};
    try {
      payload = await response.json();
    } catch (_err) {
      // Use the bounded generic fallback below.
    }
    const error = new Error(text(payload.message) || 'Workspace surface request failed.');
    error.code = text(payload.code) || 'surface_unavailable';
    error.status = response.status;
    error.confirmationId = text(payload.confirmation_id);
    throw error;
  }

  _dispatch(type, detail) {
    const EventCtor = this.window?.CustomEvent || globalThis.CustomEvent;
    if (typeof EventCtor === 'function')
      this.document?.dispatchEvent?.(new EventCtor(type, { detail }));
  }

  _notifyChanged() {
    this._dispatch('ori:workspace-surfaces-changed');
  }
}
