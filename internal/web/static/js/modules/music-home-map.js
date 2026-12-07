import { operationKey, ProjectLibraryPanel } from './project-library.js';
import { readFolderOffer, folderHintValue, saveFolderHint } from './music-home-folder-offer.js';

// This card stays on the Map. The only durable operations are the same tokened
// commits as in Folders. Opening, resuming and dismissing it never commit one.
class MapFolderCard extends ProjectLibraryPanel {
  constructor(options, mount) {
    super({ ...options, surface: 'songs' });
    this.mount = mount;
    const find = selector => mount.querySelector(selector);
    this.ui = {
      title: find('h2'),
      path: find('[data-folder-path]'),
      copy: find('[data-folder-copy]'),
      details: find('details'),
      scope: find('[data-folder-details]'),
      next: find('[data-folder-action]'),
      later: find('[data-folder-later]'),
      songs: find('[data-folder-songs]'),
      status: find('[role="status"]')
    };
    // The Home's one song list is the Songs dialog. The page that mounts this
    // card says how to open it and is told when a step here changed the list.
    this.openSongs = typeof options.openSongs === 'function' ? options.openSongs : null;
    this.songsChanged =
      typeof options.onSongsChanged === 'function' ? options.onSongsChanged : null;
    this.ui.songs.addEventListener('click', () => void this.openSongs?.());
    this.rootID = folderHintValue(this.workspaceId, 'connected-root');
    this.paused = Boolean(folderHintValue(this.workspaceId, 'folder-paused'));
    this.ui.next.addEventListener('click', () => this.advance());
    this.ui.later.addEventListener('click', () => this.pause());
  }
  status(message) {
    this.ui.status.textContent = message;
  }
  async refresh() {
    const state = await this.request('/roots');
    // A connected source can move beyond the first page as roots are added.
    let offset = state.next_offset;
    while (this.rootID && offset > 0 && !(state.roots || []).some(r => r.id === this.rootID)) {
      const page = await this.request(`/roots?offset=${offset}`);
      if (page.revision !== state.revision || page.provider_read_only !== state.provider_read_only)
        throw Error('Folder list changed. Reload the Map.');
      state.roots.push(...page.roots);
      if (!page.next_offset || page.next_offset <= offset) break;
      offset = page.next_offset;
    }
    const hint = readFolderOffer(this.workspaceId);
    if (
      state.initialized &&
      !state.provider_read_only &&
      hint &&
      !this.rootID &&
      this.source?.id !== hint.id
    ) {
      const { path } = await this.request(`/folder-offers/${encodeURIComponent(hint.id)}`);
      this.source = { id: hint.id, path };
    }
    this.state = state;
  }
  root() {
    return this.state?.roots?.find(
      row => row.id === this.rootID && !row.revoked_at && !row.needs_review
    );
  }
  setPaused(value) {
    this.paused = value;
    saveFolderHint(this.workspaceId, 'folder-paused', value ? '1' : null);
  }
  pause() {
    if (this.waiting) this.answer(false);
    if (this.stage === 'result') {
      saveFolderHint(this.workspaceId, 'connected-root', null);
      this.rootID = null;
    }
    this.setPaused(true);
    this.status('');
    this.render();
    this.ui.next.focus();
  }
  frame(title, path, copy, action, later = 'Not now', details = '') {
    const ui = this.ui;
    ui.title.textContent = title;
    ui.path.textContent = path || '';
    ui.path.hidden = !path;
    ui.copy.textContent = copy;
    ui.copy.hidden = !copy;
    ui.next.textContent = action;
    ui.next.hidden = !action;
    ui.next.disabled = this.busy && !this.waiting;
    ui.later.textContent = later;
    ui.later.hidden = !later;
    ui.later.disabled = this.busy && !this.waiting;
    ui.scope.textContent = details;
    ui.details.hidden = !details;
    ui.songs.hidden = this.stage !== 'result' || !this.openSongs;
  }
  render() {
    const hint = readFolderOffer(this.workspaceId);
    const root = this.root();
    const active =
      document.body.dataset.workspaceViewMode === 'map' && !this.readOnly && (hint || root);
    this.mount.hidden = !active;
    if (!active || this.waiting) return;
    this.shownOffer = hint && {
      id: hint.id,
      path: this.source?.id === hint.id ? this.source.path : ''
    };
    const folder = root?.path || this.shownOffer?.path || hint?.folder || '';
    const scan = root?.last_scan;
    if (root && scan?.include_subfolders && ['complete', 'partial'].includes(scan.status)) {
      this.stage = 'result';
      const found = Number.isInteger(scan.projects_found)
        ? `${scan.projects_found} ${scan.projects_found === 1 ? 'song' : 'songs'} found`
        : 'Folder scan finished';
      this.frame(
        found,
        folder,
        scan.status === 'partial'
          ? 'Some folders weren’t checked. Songs shows the saved results.'
          : 'The results are in Songs. You choose which songs get workspaces.',
        '',
        'Dismiss'
      );
    } else if (this.paused) {
      this.stage = 'resume';
      this.frame(
        root ? 'Folder connected' : 'Your song list',
        folder,
        '',
        'Resume folder setup',
        ''
      );
    } else if (root) {
      this.stage = 'scan';
      const scope = this.state.tree_scan_scope;
      this.frame(
        'Folder connected',
        folder,
        `Find songs in this folder and its subfolders. ${this.state.song_details?.state === 'on' ? 'Your song details permission also applies: ' + scope + '.' : 'Only names and project markers are read.'} No song workspaces are created.`,
        'Find songs',
        'Later',
        `${scope || 'Review the scan scope before starting.'}${this.state.tree_scan_limit ? ` · Up to ${this.state.tree_scan_limit} entries.` : ''}`
      );
    } else if (this.state.initialized) {
      this.stage = 'connect';
      this.frame(
        `Connect ${hint.folder || 'music folder'}`,
        folder,
        'Let Ori recognize song projects by name. This won’t scan the folder or restore agents’ previous access.',
        'Connect folder'
      );
    } else {
      this.stage = 'start';
      this.frame(
        'Start your song list',
        folder,
        'A place to list songs from this folder. Starting the list won’t connect or scan it.',
        'Start song list'
      );
    }
  }
  // Unusual scope, a changed path, or saved links to import: show the actual
  // server review in this card. Never silently widen the decision just made.
  ask(title, path, copy, action) {
    return new Promise(resolve => {
      this.waiting = resolve;
      this.frame(title, path, copy, action, 'Not now');
      this.ui.title.focus();
    });
  }
  answer(yes) {
    const resolve = this.waiting;
    this.waiting = null;
    this.ui.next.disabled = true;
    this.ui.later.disabled = true;
    resolve?.(yes);
  }
  async commit(path, review, name) {
    return this.post(path, {
      review_token: review.token,
      idempotency_key: operationKey(name),
      confirm: true
    });
  }
  async startList() {
    const review = await this.post('/initialize/review');
    if (!Number.isInteger(review.linked_count))
      throw Error('The saved links could not be verified.');
    if (
      review.linked_count &&
      !(await this.ask(
        'Include your linked songs?',
        '',
        `The list will include ${review.linked_count} linked ${review.linked_count === 1 ? 'song' : 'songs'} and copy saved notes once. No project files change.`,
        'Start song list'
      ))
    )
      return;
    await this.commit('/initialize/commit', review, 'initialize');
  }
  async connect(hint) {
    const picked = await this.post('/roots/pick-offer', { offer_id: hint.id });
    let id = picked.existing_root_id;
    if (!id) {
      const review = await this.post('/roots/review', {
        selection_token: picked.selection_token,
        if_revision: this.state.revision
      });
      if (review.includes_scan !== false)
        throw Error('This connection is not a folder-only review. Use Team and settings.');
      if (
        (review.root_path !== hint.path ||
          review.scope !== 'folder names and project markers only') &&
        !(await this.ask('Connect this folder?', review.root_path, review.scope, 'Connect folder'))
      )
        return;
      id = (await this.commit('/roots/commit', review, 'root')).root_id;
    }
    if (!id) throw Error('Could not verify the connected folder.');
    this.rootID = id;
    saveFolderHint(this.workspaceId, 'connected-root', id);
    saveFolderHint(this.workspaceId, 'folder', null);
  }
  async advance() {
    if (this.waiting) {
      this.answer(true);
      return;
    }
    if (this.busy || this.readOnly) return;
    if (this.paused) {
      this.setPaused(false);
      this.render();
      return;
    }
    const stage = this.stage;
    const hint = this.shownOffer;
    if (!this.rootID && (!hint || readFolderOffer(this.workspaceId)?.id !== hint.id)) {
      this.render();
      return;
    }
    const root = this.root();
    const scope = this.state.tree_scan_scope;
    const limit = this.state.tree_scan_limit;
    this.busy = true;
    this.ui.next.disabled = this.ui.later.disabled = true;
    this.status(stage === 'scan' ? 'Looking for songs…' : 'Checking setup…');
    try {
      // Do not repeat a completed step after a lost reply or another tab's work.
      await this.refresh();
      if (this.readOnly) return;
      if (stage === 'start' && hint && !this.state.initialized) await this.startList();
      if (stage === 'connect' && hint && this.state.initialized) await this.connect(hint);
      if (
        stage === 'scan' &&
        root &&
        this.root() &&
        this.root().last_scan?.id === root.last_scan?.id
      ) {
        await this.scanRootFlow(root.id, this.ui.next, '', {
          includeSubfolders: true,
          openPicker: false,
          reviewTree: review => {
            if (review.root_id !== root.id || !review.includes_scan || review.scope_id)
              throw Error('Folder changed. Check its connection again.');
            if (
              scope &&
              review.scope === scope &&
              review.max_entries === limit &&
              review.root_path === root.path &&
              !review.interrupts_prior_scan
            )
              return true;
            return this.ask(
              'Find songs with this scope?',
              review.root_path,
              `${review.scope}. Up to ${review.max_entries} entries.${review.interrupts_prior_scan ? ' This marks the previous scan as interrupted.' : ''}`,
              'Find songs'
            );
          }
        });
      }
      this.status('');
      await this.refresh();
    } catch (error) {
      this.status(error.message || 'Could not verify this step. Open Songs to check its status.');
      try {
        await this.refresh();
      } catch (_) {
        /* Keep the error visible. */
      }
    } finally {
      this.busy = false;
      this.render();
      // A step may have started the list or added songs to it.
      void this.songsChanged?.();
      if (!this.mount.hidden)
        (this.stage === 'result' && !this.ui.songs.hidden ? this.ui.songs : this.ui.next).focus();
    }
  }
}

export function mountMapFolderReview(options, mount) {
  const card = new MapFolderCard(options, mount);
  let loading = false;
  async function sync() {
    if (document.body.dataset.workspaceViewMode !== 'map') {
      if (card.waiting) card.answer(false);
      mount.hidden = true;
      return;
    }
    if (loading || card.busy) return;
    loading = true;
    try {
      await card.refresh();
      card.render();
    } catch (_) {
      mount.hidden = document.body.dataset.workspaceViewMode !== 'map';
      card.stage = 'result';
      card.frame(
        'Songs unavailable',
        '',
        'Open Songs to check the saved list or reload the Map to try again.',
        '',
        ''
      );
    } finally {
      loading = false;
    }
  }
  document.addEventListener('ori:workspace-view-mode-changed', sync);
  return sync();
}
