// The Map's "Add files or a folder" door: one dialog, two choices.
//
// It only chooses between flows the page already has: the upload, the folder
// copy and the link (each with its own picker, review and confirmation). It
// never feeds a Home, hires, installs or scans, and opening or cancelling it
// changes nothing.
import { chromeText as text } from './workspace-command-chrome.js';
import { workspaceOverlayCoordinator } from './workspace-overlay-coordinator.js';
import { supportsFolderCopy, openCopyFolder } from './workspace-folder-copy.js';
import { addedFilesSentence, linkFolderSentence } from './workspace-link-folder.js';
import { HOME_FILES, OTHER_FOLDERS } from './workspace-files-songs.js';

export const ADD_FILES_LABEL = 'Add files or a folder';

const FOLDER_PLUS =
  '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false">' +
  '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9A1.5 1.5 0 0 1 19.5 19h-15A1.5 1.5 0 0 1 3 17.5z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>' +
  '<path d="M12 10.5v5M9.5 13h5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';

const COPY_PAGES = `<svg class="ws-add-pictogram" viewBox="0 0 48 48" width="52" height="52" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">
  <path d="M10 35H7a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h18l5 5"/>
  <path d="M16 12h17l8 8v22a2 2 0 0 1-2 2H16a2 2 0 0 1-2-2V14a2 2 0 0 1 2-2Z" fill="currentColor" fill-opacity=".14"/>
  <path d="M32 12v9h9M21 28h13M21 34h9"/>
</svg>`;

const LINKED_FOLDER = `<svg class="ws-add-pictogram ws-add-pictogram--link" viewBox="0 0 48 48" width="52" height="52" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">
  <path d="M3 18V10a3 3 0 0 1 3-3h11l5 5h17a3 3 0 0 1 3 3v3"/>
  <rect x="3" y="17" width="42" height="24" rx="3" fill="currentColor" fill-opacity=".14"/>
  <path transform="translate(12 17)" d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
</svg>`;

/** The icon-only button. Its name and tooltip are the same words. */
export function addFilesButtonHTML() {
  return `<button type="button" class="ws-cmd-nav-btn ws-cmd-add-files" data-cmd-add-files aria-haspopup="dialog" aria-label="${ADD_FILES_LABEL}" title="${ADD_FILES_LABEL}">${FOLDER_PLUS}</button>`;
}

// Where Files shows what the dialog adds: a copy, and a linked folder. On a
// Home whose Files lists its songs first they are its "Home files and notes"
// and "Other folders" (home-songs-first); elsewhere Files names linked folders
// by where this browser runs.
export function addedWhere({ local, songsFirst }) {
  if (songsFirst) return { copy: HOME_FILES, link: OTHER_FOLDERS };
  return { copy: 'Stored in Ori', link: local ? 'Folders on this Mac' : 'Linked folders' };
}

/**
 * The dialog's body. `commander` is the commander's name or ''; `preview` is
 * the server's `link_access`; `local` says whether Files calls linked folders
 * "Folders on this Mac"; `songsFirst` whether Files lists this Home's songs
 * first; `copyFolder` whether this workspace can copy a folder in; `feedHome`
 * whether it is a Home that can be fed from a folder.
 */
export function addDialogBodyHTML({ commander, preview, local, songsFirst, copyFolder, feedHome }) {
  const where = addedWhere({ local, songsFirst });
  return (
    `<p class="ws-add-who" id="ws-add-files-who">${text(addedFilesSentence(commander))}</p>` +
    '<div class="ws-add-choices">' +
    '<section class="ws-add-choice" aria-labelledby="ws-add-copy-title">' +
    `<h3 id="ws-add-copy-title">${COPY_PAGES}Copy into this workspace</h3>` +
    '<p>Ori keeps its own copy. The original stays where it is, untouched.</p>' +
    `<p class="ws-add-where">Shows under ${text(where.copy)}</p>` +
    '<div class="ws-add-actions">' +
    '<button type="button" class="ws-cmd-nav-btn" data-add-copy-files aria-describedby="ws-add-copy-title">Choose files…</button>' +
    (copyFolder
      ? '<button type="button" class="ws-cmd-nav-btn" data-add-copy-folder aria-describedby="ws-add-copy-title">Choose a folder…</button>'
      : '') +
    '</div></section>' +
    '<section class="ws-add-choice" aria-labelledby="ws-add-link-title">' +
    `<h3 id="ws-add-link-title">${LINKED_FOLDER}Link a folder</h3>` +
    `<p>${text(linkFolderSentence(commander, preview))}</p>` +
    `<p class="ws-add-where">Shows under ${text(where.link)}</p>` +
    '<div class="ws-add-actions">' +
    '<button type="button" class="ws-cmd-nav-btn" data-add-link aria-describedby="ws-add-link-title">Choose a folder…</button>' +
    '</div></section></div>' +
    (feedHome
      ? '<p class="ws-add-feed">To make a folder a workspace of its own on this map, use ' +
        '<button type="button" class="ws-cmd-agent-action" data-add-feed>From a folder…</button> under Add workspace.</p>'
      : '')
  );
}

export class AddFilesDialog {
  // `command` is the workspace page's command view: its page, workspace,
  // commander and the hooks below.
  constructor(command, coordinator = workspaceOverlayCoordinator()) {
    this.command = command;
    this.coordinator = coordinator;
    this.node = null;
    this.open_ = false;
  }

  get page() {
    return this.command.page || {};
  }

  isOpen() {
    return this.open_;
  }

  ensure() {
    if (this.node) return this.node;
    const node = document.createElement('div');
    node.className = 'ws-cmd ws-add-files';
    node.hidden = true;
    node.innerHTML =
      '<div class="ws-add-files-backdrop" data-add-close></div>' +
      '<section class="ws-add-files-dialog ui-section" role="dialog" aria-modal="true" aria-labelledby="ws-add-files-title" aria-describedby="ws-add-files-who" tabindex="-1">' +
      `<header><h2 id="ws-add-files-title">${ADD_FILES_LABEL}</h2>` +
      '<button type="button" class="ws-cmd-nav-btn" data-add-close aria-label="Close">Close</button></header>' +
      '<div data-add-body></div>' +
      '<p class="ws-add-status" data-add-status role="status" aria-live="polite"></p>' +
      '<footer><p>You can add more later from the Files tab.</p>' +
      '<button type="button" class="ws-cmd-nav-btn" data-add-close>Cancel</button></footer>' +
      '</section>';
    document.body.appendChild(node);
    node.addEventListener('click', event => this.click(event));
    node.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      this.close();
    });
    // The upload is a Bootstrap modal: it registers as a child while this is
    // open, so this dialog steps aside and comes back when it closes.
    this.onChildShow = event => {
      if (!this.open_ || event.target?.id !== 'hubAddFileModal') return;
      this.adoptChild(event.target, 'bootstrap');
    };
    this.onChildHidden = event => {
      if (event.target?.id === 'hubAddFileModal') this.releaseChild();
    };
    document.addEventListener('show.bs.modal', this.onChildShow);
    document.addEventListener('hidden.bs.modal', this.onChildHidden);
    this.node = node;
    return node;
  }

  open(trigger) {
    this.ensure();
    if (this.open_) return;
    this.open_ = true;
    this.trigger = trigger;
    this.workspaceId = this.command.workspaceId();
    this.outcome = null;
    this.local = this.local ?? false;
    this.render();
    this.status('');
    this.node.hidden = false;
    this.coordinator.open({
      id: 'workspace-add-files',
      kind: 'modal',
      container: this.node,
      canEscape: () => true,
      trigger: null,
      onClose: info => {
        this.node.hidden = true;
        if (info.reason === 'closed') this.open_ = false;
      },
      onResume: () => this.resume()
    });
    this.node.querySelector('[data-add-copy-files]')?.focus();
    void this.readLocal();
  }

  render() {
    const ws = this.page.workspace || {};
    this.node.querySelector('[data-add-body]').innerHTML = addDialogBodyHTML({
      commander: this.command.commanderName?.() || '',
      preview: ws.link_access,
      local: this.local,
      songsFirst: !!this.command.filesSongsFirst?.(),
      copyFolder: supportsFolderCopy(ws),
      feedHome: !!this.command.canFeedHome?.()
    });
  }

  // Files names linked folders by where this browser runs; ask it the same way.
  async readLocal() {
    const id = this.workspaceId;
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(id)}/files-layout`);
      const data = res.ok ? await res.json() : null;
      if (!data || !this.open_ || this.workspaceId !== id) return;
      const local = data.local_mac === true;
      if (local === this.local) return;
      this.local = local;
      const where = this.node.querySelector('[aria-labelledby="ws-add-link-title"] .ws-add-where');
      const songsFirst = !!this.command.filesSongsFirst?.();
      if (where) where.textContent = `Shows under ${addedWhere({ local, songsFirst }).link}`;
    } catch {
      /* "Linked folders" stays; it is what Files says when it cannot tell. */
    }
  }

  status(message) {
    this.node.querySelector('[data-add-status]').textContent = message;
  }

  click(event) {
    if (event.target.closest('[data-add-close]')) {
      this.close();
      return;
    }
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-add-copy-files')) this.chooseFiles(button);
    else if (button.hasAttribute('data-add-copy-folder')) this.chooseCopyFolder(button);
    else if (button.hasAttribute('data-add-link')) this.chooseLinkFolder(button);
    else if (button.hasAttribute('data-add-feed')) {
      // The Home's own action, with its own review. This dialog feeds nothing.
      this.close({ restoreFocus: false });
      this.command.openHomeMapFeed?.('');
    }
  }

  chooseFiles(button) {
    this.opener = button;
    this.status('');
    this.stopListening?.();
    this.stopListening = this.page.onFilesAdded?.(result => {
      this.outcome = { kind: 'files', ...result };
      // Said here, not by the upload's own toast.
      return true;
    });
    this.page.showFileModal?.(null);
  }

  chooseCopyFolder(button) {
    this.opener = button;
    this.status('');
    const picker = openCopyFolder(this.workspaceId, () => {
      this.outcome = { kind: 'copy' };
    });
    if (picker?.dialog) this.adoptChild(picker.dialog, 'native');
  }

  chooseLinkFolder(button) {
    this.opener = button;
    this.status('');
    const entry = this.page.showLinkFolderDialog?.({
      onLinked: linked => {
        this.outcome = { kind: 'link', ...linked };
      }
    });
    if (entry?.dialog) this.adoptChild(entry.dialog, 'native');
  }

  adoptChild(dialog, kind) {
    const key = 'workspace-add-files-child:' + (dialog.id || kind);
    this.childKey = key;
    this.coordinator.open({ id: key, kind: 'modal', container: dialog, canEscape: () => false });
    if (kind === 'native')
      dialog.addEventListener('close', () => this.releaseChild(), { once: true });
  }

  releaseChild() {
    const key = this.childKey;
    this.childKey = '';
    this.stopListening?.();
    this.stopListening = null;
    if (key && this.coordinator.openIds().includes(key)) this.coordinator.close(key);
  }

  // Back from a picker: what it did decides whether this dialog stays.
  resume() {
    this.node.hidden = false;
    const outcome = this.outcome;
    this.outcome = null;
    if (outcome) {
      // The coordinator makes the page inert again for this dialog after it
      // calls back here, so closing must wait until it has: closing now would
      // leave the page inert behind a dialog that is gone.
      setTimeout(() => {
        if (this.open_ && !this.finish(outcome)) this.focusOpener();
      }, 0);
      return;
    }
    this.focusOpener();
  }

  focusOpener() {
    const target = this.opener?.isConnected
      ? this.opener
      : this.node.querySelector('.ws-add-files-dialog');
    target?.focus({ preventScroll: true });
  }

  // Returns true when the dialog closed.
  finish(outcome) {
    if (outcome.kind === 'files') {
      if (outcome.error) {
        // Only what the server confirmed is counted.
        const added = outcome.added
          ? `${outcome.added} of ${outcome.total} files ${outcome.added === 1 ? 'was' : 'were'} added. `
          : '';
        this.status(`${added}${outcome.error}`);
        return false;
      }
      if (!outcome.added) return false;
      this.close({ restoreFocus: true });
      this.command.announceAdded?.(
        `Added ${outcome.added} file${outcome.added === 1 ? '' : 's'}.`,
        { viewFiles: true, path: outcome.paths?.[0] || '' }
      );
      return true;
    }
    if (outcome.kind === 'copy') {
      this.close({ restoreFocus: true });
      this.command.announceAdded?.('Copied the folder into this workspace.', { viewFiles: true });
      return true;
    }
    if (outcome.kind === 'link') {
      this.close({ restoreFocus: false });
      const name = outcome.directory?.name || 'the folder';
      this.command.folderLinked?.(outcome.directory, outcome.note || `Linked ${name}.`);
      return true;
    }
    return false;
  }

  close({ restoreFocus = true } = {}) {
    if (!this.open_) return;
    this.releaseChild();
    this.coordinator.close('workspace-add-files');
    this.open_ = false;
    this.node.hidden = true;
    if (!restoreFocus) return;
    const door = this.trigger?.isConnected
      ? this.trigger
      : this.command.container?.querySelector?.('[data-cmd-add-files]');
    door?.focus?.({ preventScroll: true });
  }

  destroy() {
    if (this.open_) this.coordinator.close('workspace-add-files');
    document.removeEventListener('show.bs.modal', this.onChildShow);
    document.removeEventListener('hidden.bs.modal', this.onChildHidden);
    this.node?.remove();
    this.node = null;
  }
}
