import { HomeSongs } from './home-songs.js';
import { workspacePageURL } from './workspace-routes.js';

/** Declaration-owned destinations. The host is independent of secondary links. */
export class AssistantProgramEntry {
  constructor({ workspaceId, workspaceSlug, fetchImpl = globalThis.fetch } = {}) {
    this.workspaceId = String(workspaceId || '').trim();
    this.workspaceSlug = String(workspaceSlug || '').trim();
    this.fetchImpl = typeof fetchImpl === 'function' ? (...args) => fetchImpl(...args) : null;
    this.visible = false;
    this.program = null;
    this.observer = null;
    // A Home's Songs button (home-songs-list B1), beside "Team and settings".
    this.songs = null;
  }

  async init() {
    if (!this.workspaceId || !this.workspaceSlug || typeof this.fetchImpl !== 'function') return;
    try {
      const response = await this.fetchImpl(
        `/api/workspaces/${encodeURIComponent(this.workspaceId)}/assistant-program`,
        { headers: { Accept: 'application/json' } }
      );
      if (!response.ok) return;
      this.program = await response.json();
      this.visible = Boolean(this.program?.available || this.program?.activation_needed);
      if (this.visible) this.install();
    } catch (_) {
      // Optional contributions fail closed. No declaration means no guessed link.
    }
    if (this.visible && this.program?.is_station === true) {
      this.songs = new HomeSongs({
        workspaceId: this.workspaceId,
        workspaceSlug: this.workspaceSlug,
        program: this.program,
        fetchImpl: this.fetchImpl
      });
      // What is left of a one-press set-up (base-setup-one-press) is the
      // Base's own state: the card asks the server and stays hidden when the
      // Base has none, in any tab and after a restart.
      // The lead's chip asks to learn the songs once the set-up card is closed
      // (lead-asks-to-learn); this follows the Base for it.
      const { workspaceId: baseId, workspaceSlug: baseSlug, fetchImpl: baseFetch } = this;
      void import('./base-learning.js')
        .then(({ watchBaseLearning }) => {
          this.learning = watchBaseLearning(baseId, {
            workspaceSlug: baseSlug,
            fetchImpl: baseFetch
          });
        })
        .catch(() => {
          /* The card and Team and settings still ask. */
        });
      // Ori's own question about filling in the songs, for the Base's plugin
      // page to ask for from a press (page-asks-to-learn).
      void import('./base-fill-screen.js')
        .then(({ mountBaseFillScreen }) => {
          this.fillScreen = mountBaseFillScreen({
            workspaceId: baseId,
            workspaceSlug: baseSlug,
            fetchImpl: baseFetch
          });
        })
        .catch(() => {
          /* The page's ask then shows nothing; Team and settings still asks. */
        });
      const mapCard = document.getElementById?.('musicHomeMapFolder');
      if (mapCard) {
        const { workspaceId, workspaceSlug, program, fetchImpl, songs } = this;
        // The card's results are in the Base's one song list: it opens the
        // Songs dialog and has the button count again after each step.
        const openSongs = () => songs.open();
        const onSongsChanged = () => songs.refresh();
        void import('./music-home-map.js')
          .then(({ mountMapSetupCard }) =>
            mountMapSetupCard(
              { workspaceId, workspaceSlug, program, fetchImpl, openSongs, onSongsChanged },
              mapCard
            )
          )
          .catch(() => {
            /* Songs and Team and settings remain available. */
          });
      }
      await this.songs.init();
    }
  }

  install() {
    this.render();
    if (typeof MutationObserver !== 'function' || !document.body) return;
    this.observer?.disconnect();
    this.observer = new MutationObserver(() => this.render());
    this.observer.observe(document.body, { childList: true, subtree: true });
  }

  render() {
    if (!this.visible) return;
    const host = document.querySelector('[data-cmd-program-destinations]');
    if (!host) return;
    const homeName = String(this.program?.declaration?.station_name || '').trim() || 'Team Base';
    // On a Home the link opens its page of sections, so it says what is there
    // (home-song-tree R36); on a song's own workspace it still names the Home
    // it belongs to (R39).
    if (this.program?.is_station === true)
      this.addLink(
        host,
        'assistantProgramEntry',
        'assistant',
        'Team and settings',
        `Open ${homeName} team and settings`
      );
    else this.addLink(host, 'assistantProgramEntry', 'assistant', homeName, `Open ${homeName}`);
    this.songs?.render();
    if (
      this.program?.is_station &&
      this.program.studio_setup &&
      !host.querySelector('[data-studio-setup]')
    ) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ws-cmd-view-btn';
      button.dataset.studioSetup = '';
      button.textContent =
        this.program.studio_setup === 'resume' ? 'Resume studio setup' : 'Set up your studio';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const { HomeProfilePanel } = await import('./home-profile.js');
          const profile = new HomeProfilePanel(this);
          this.program.studio_setup = await profile.openStudio();
          button.remove();
          this.render();
        } catch (_) {
          button.disabled = false;
          button.textContent = 'Retry studio setup';
        }
      });
      host.appendChild(button);
    }
    if (this.program?.resource_workspace) {
      this.addLink(
        host,
        'resourceCatalogEntry',
        'catalog',
        'Catalog',
        'Open this workspace’s catalog'
      );
    }
  }

  addLink(host, key, route, label, accessibleName) {
    const attribute = 'data-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase());
    if (host.querySelector(`[${attribute}]`)) return;
    const link = document.createElement('a');
    link.className = 'ws-cmd-view-btn ws-cmd-view-link';
    link.dataset[key] = '';
    link.href = workspacePageURL(this.workspaceSlug, [route]);
    // Literal text: these names belong to a declaration, not to this renderer.
    link.textContent = label;
    link.setAttribute('aria-label', accessibleName);
    host.appendChild(link);
  }

  destroy() {
    this.observer?.disconnect();
    this.observer = null;
    this.learning?.stop();
    this.learning = null;
    this.fillScreen?.stop();
    this.fillScreen = null;
  }
}
