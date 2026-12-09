import { operationKey, ProjectLibraryPanel } from './project-library.js';

// What is left of a one-press Base set-up (base-setup-one-press), as one card
// on the Map with one press. Its state is the server's (the Base's set-up
// record and its library), so it is the same in every tab and after a restart,
// and a Base set up any other way gets no card. Opening the Map runs nothing.
// The press runs what is left in order, each step the library's own reviewed
// commit; a review that differs from what the card says is shown here for its
// own answer, never taken silently.
const LISTING_POLL_MS = 2000;
const FOLDER_ONLY = 'folder names and project markers only';

class MapSetupCard extends ProjectLibraryPanel {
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
    // The Base's one song list is the Songs dialog. The page that mounts this
    // card says how to open it and is told when a step here changed the list.
    this.openSongs = typeof options.openSongs === 'function' ? options.openSongs : null;
    this.songsChanged =
      typeof options.onSongsChanged === 'function' ? options.onSongsChanged : null;
    // The songs' tools are installed through their own install review, the
    // same one the song list opens (base-hires-assistant).
    this.reviewTools =
      typeof options.reviewTools === 'function'
        ? options.reviewTools
        : async offer => (await import('./setup-journey.js')).reviewSongWorkspaceTools(offer);
    this.ui.songs.textContent = 'Open Songs';
    // Opening the list from the result finishes the set-up: the card ends for
    // good, as Dismiss does. The list is the Songs dialog from now on.
    this.ui.songs.addEventListener('click', () => {
      void this.openSongs?.();
      void this.dismiss();
    });
    this.ui.next.addEventListener('click', () => this.advance());
    this.ui.later.addEventListener('click', () => this.dismiss());
    this.timer = null;
  }
  // Only an open set-up is shown, and the server opens none on a read-only Base.
  get readOnly() {
    return this.state?.open !== true;
  }
  status(message) {
    this.ui.status.textContent = message;
  }
  async refresh() {
    this.state = await this.request('/base-setup');
  }
  frame(title, path, copy, action, later = 'Dismiss', details = '') {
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
    ui.songs.hidden = this.state?.stage !== 'result' || !this.openSongs || Boolean(this.waiting);
  }
  render() {
    const state = this.state;
    const active = document.body.dataset.workspaceViewMode === 'map' && state?.open === true;
    this.mount.hidden = !active;
    this.watchListing(active && state.stage === 'listing');
    if (!active || this.waiting) return;
    const folder = state.folder || 'your folder';
    const scope = state.tree_scan_scope
      ? `${state.tree_scan_scope}${state.tree_scan_limit ? ` · Up to ${state.tree_scan_limit} entries.` : ''}`
      : '';
    const reads =
      'Reads folder names and project markers in this folder and its subfolders. No song workspaces are made.';
    const assistant = state.assistant?.name || '';
    switch (state.stage) {
      // What the set-up's press did not get in place (base-hires-assistant):
      // the songs' tools, then the Base's assistant the card approved.
      case 'tools': {
        const tools = state.tools?.plugin_name || 'the tools';
        this.frame(
          `Install ${tools}`,
          '',
          assistant
            ? `Set-up did not install ${tools}, so ${assistant} was not hired. Install it from its own review; then ${assistant} is hired for this Base.`
            : `Set-up did not install ${tools}. Install it from its own review so its songs can go on the map.`,
          'Install tools'
        );
        break;
      }
      case 'assistant':
        this.frame(
          `Hire ${assistant}`,
          '',
          `Set-up did not hire ${assistant}. It joins the songs you put on the map from this Base. Turn that off any time in Team and settings. Nothing starts: no ticket runs and no model is called.`,
          `Hire ${assistant}`
        );
        break;
      case 'result': {
        const songs = Number.isInteger(state.songs) ? state.songs : 0;
        this.frame(
          songs ? `${songs} ${songs === 1 ? 'song' : 'songs'} found` : 'No songs found',
          state.path,
          state.partial
            ? 'Some folders weren’t checked. Songs shows what was found.'
            : songs
              ? 'They are in Songs. You choose which songs get a workspace.'
              : 'Ori found no song projects in this folder. You can add another folder from Songs.',
          ''
        );
        break;
      }
      case 'listing':
        this.frame(
          `Finding songs in ${folder}…`,
          state.path,
          'The list fills in as Ori finds them.',
          '',
          ''
        );
        break;
      case 'interrupted':
        this.frame(
          `Listing ${folder} was cut off`,
          state.path,
          'Ori stopped while it listed the songs. Find them again; the cut-off listing is marked as interrupted.',
          'Find songs',
          'Dismiss',
          scope
        );
        break;
      case 'list':
        this.frame(
          `Find the songs in ${folder}`,
          state.path,
          `${['failed', 'cancelled', 'interrupted'].includes(state.status) ? 'The last listing did not finish. ' : ''}${reads}`,
          'Find songs',
          'Dismiss',
          scope
        );
        break;
      case 'connect':
        this.frame(
          `Choose ${folder} to list its songs`,
          '',
          state.picker_available === false
            ? 'Set-up could not keep the folder. Add it again from Team and settings → Folders, then find its songs from Songs.'
            : `Set-up could not keep the folder. Choose it again and Ori lists its songs. ${reads}`,
          state.picker_available === false ? 'Open Folders' : 'Choose folder'
        );
        break;
      default:
        this.frame(
          `Finish listing the songs in ${folder}`,
          '',
          `Starts your song list, asks you for the folder, then lists its songs. ${reads}`,
          'Finish setup'
        );
    }
  }
  // A listing running now (another tab's press, or a reload during one) is
  // followed until it ends. Nothing is started by watching it.
  watchListing(on) {
    if (!on) {
      clearTimeout(this.timer);
      this.timer = null;
      return;
    }
    if (this.timer || this.busy) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (this.busy) return;
      try {
        await this.refresh();
      } catch (_) {
        /* Try again on the next tick. */
      }
      this.render();
      if (this.state?.stage === 'result') void this.songsChanged?.();
    }, LISTING_POLL_MS);
  }
  // A review that differs from what the card says, shown in this card.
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
      return false;
    await this.commit('/initialize/commit', review, 'initialize');
    return true;
  }
  // The ordinary picker: the folder the owner chooses there is connected for
  // names and project markers only; another name or scope is asked first.
  async connect() {
    const picked = await this.post('/roots/pick');
    if (picked.cancelled) {
      this.status('No folder was chosen. Nothing was connected or read.');
      return false;
    }
    let id = picked.existing_root_id;
    if (!id) {
      const review = await this.post('/roots/review', {
        selection_token: picked.selection_token,
        if_revision: this.state.revision
      });
      if (review.includes_scan !== false)
        throw Error('This connection is not a folder-only review. Use Team and settings.');
      const name = String(review.root_path || '')
        .split(/[\\/]/)
        .filter(Boolean)
        .pop();
      if (
        (review.scope !== FOLDER_ONLY || name !== this.state.folder) &&
        !(await this.ask('Connect this folder?', review.root_path, review.scope, 'Connect folder'))
      )
        return false;
      id = (await this.commit('/roots/commit', review, 'root')).root_id;
    }
    if (!id) throw Error('Could not verify the connected folder.');
    this.state = await this.post('/base-setup/root', { root_id: id });
    return true;
  }
  async find() {
    const state = this.state;
    const cutOff = state.stage === 'interrupted';
    await this.scanRootFlow(state.root_id, this.ui.next, '', {
      includeSubfolders: true,
      openPicker: false,
      reviewTree: review => {
        if (review.root_id !== state.root_id || !review.includes_scan || review.scope_id)
          throw Error('Folder changed. Check its connection again.');
        if (
          review.scope === state.tree_scan_scope &&
          review.max_entries === state.tree_scan_limit &&
          review.root_path === state.path &&
          (!review.interrupts_prior_scan || cutOff)
        )
          return true;
        return this.ask(
          'Find songs with this scope?',
          review.root_path,
          `${review.scope}. Up to ${review.max_entries} entries.${review.interrupts_prior_scan ? ' This marks the previous listing as interrupted.' : ''}`,
          'Find songs'
        );
      }
    });
  }
  // The songs' tools through their own install review; true when they are in
  // place afterwards. Closing the review installs nothing.
  async installTools() {
    const tools = this.state.tools;
    if (!tools?.key || !tools.quest_id) throw Error('The tools review is not available here.');
    this.status(`Opening the review of ${tools.plugin_name || 'the tools'}…`);
    await this.reviewTools({ key: tools.key, quest_id: tools.quest_id });
    await this.refresh();
    if (this.state.open && this.state.stage === 'tools') {
      this.status('Nothing was installed. Install the tools to go on.');
      return false;
    }
    return true;
  }
  // The Base's own hire of its assistant, for exactly the team the set-up's
  // card approved; the server checks the team again.
  async hireAssistant() {
    const assistant = this.state.assistant;
    this.status(`Hiring ${assistant.name}…`);
    await this.post('/sharing', {
      request_id: operationKey('base-setup-assistant'),
      enabled: true,
      hire: true,
      team_digest: assistant.team_digest
    });
  }
  async advance() {
    if (this.waiting) {
      this.answer(true);
      return;
    }
    if (this.busy || this.readOnly) return;
    if (this.state.stage === 'connect' && this.state.picker_available === false) {
      globalThis.location?.assign?.(
        `/workspaces/${encodeURIComponent(this.workspaceSlug)}/assistant#projectLibraryPanel`
      );
      return;
    }
    this.busy = true;
    this.ui.next.disabled = this.ui.later.disabled = true;
    this.status('Finishing setup…');
    try {
      // Never repeat a finished step after a lost reply or another tab's work.
      await this.refresh();
      if (this.state.open && this.state.stage === 'tools' && !(await this.installTools())) return;
      if (this.state.open && this.state.stage === 'assistant') {
        await this.hireAssistant();
        await this.refresh();
      }
      if (this.state.open && this.state.stage === 'start') {
        if (!(await this.startList())) return;
        await this.refresh();
      }
      if (this.state.open && this.state.stage === 'connect' && !(await this.connect())) return;
      if (this.state.open && ['list', 'interrupted'].includes(this.state.stage)) {
        this.status('Looking for songs…');
        await this.find();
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
        (this.state?.stage === 'result' && !this.ui.songs.hidden
          ? this.ui.songs
          : this.ui.next
        ).focus();
    }
  }
  // Ends the set-up's card for good. Nothing in the library changes.
  async dismiss() {
    if (this.waiting) {
      this.answer(false);
      return;
    }
    if (this.busy) return;
    this.busy = true;
    try {
      this.state = await this.post('/base-setup/dismiss');
      this.status('');
    } catch (error) {
      this.status(error.message || 'The card could not be dismissed. Reload the Map to try again.');
    } finally {
      this.busy = false;
      this.render();
    }
  }
}

export function mountMapSetupCard(options, mount) {
  const card = new MapSetupCard(options, mount);
  let loading = false;
  async function sync() {
    if (document.body.dataset.workspaceViewMode !== 'map') {
      if (card.waiting) card.answer(false);
      card.watchListing(false);
      mount.hidden = true;
      return;
    }
    if (loading || card.busy) return;
    loading = true;
    try {
      await card.refresh();
      card.render();
    } catch (_) {
      // No set-up to show, or none that can be read: the Songs list and Team
      // and settings stay where they are.
      mount.hidden = true;
    } finally {
      loading = false;
    }
  }
  document.addEventListener('ori:workspace-view-mode-changed', sync);
  return sync().then(() => card);
}
