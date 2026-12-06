import { ProjectLibraryPanel } from './project-library.js';
import { bindFolderOffer } from './music-home-folder-offer.js';
import { ensureSongListStyles } from './home-songs.js';

// Use the same review/commit sequence without mounting a second song list on
// the Map. The stable status line outlives the button once the offer is spent.
class MapFolderReview extends ProjectLibraryPanel {
  constructor(options, mount) {
    super({ ...options, surface: 'songs' });
    this.mount = mount;
    this.line = mount.querySelector('[role="status"]');
  }
  get panel() {
    return this.mount;
  }
  status(message) {
    this.line.textContent = message;
  }
  async refresh() {
    this.state = await this.request('/roots');
  }
  scanRootFlow(rootID) {
    return super.scanRootFlow(rootID, this.line, '', { includeSubfolders: true });
  }
  setUpDone(_, workspaceIds) {
    return globalThis.workspaceCommand?.landSetUpProjects(workspaceIds);
  }
}

export function mountMapFolderReview(options, mount) {
  const panel = new MapFolderReview(options, mount);
  let bound = false;
  let loading = false;
  async function sync() {
    const onMap = document.body.dataset.workspaceViewMode === 'map';
    mount.hidden = !onMap;
    if (!onMap || bound || loading) return;
    loading = true;
    try {
      await Promise.all([panel.refresh(), ensureSongListStyles(document)]);
      if (mount.hidden || panel.readOnly) return;
      bound = true;
      await bindFolderOffer(panel, mount.querySelector('button'));
    } catch (_) {
      panel.status('Folder review could not load. Open the Song shelf to try again.');
    } finally {
      loading = false;
    }
  }
  document.addEventListener('ori:workspace-view-mode-changed', sync);
  return sync();
}
