import { ProjectLibraryPanel } from './project-library.js';
import { readFolderOffer } from './music-home-folder-offer.js';

export function coverageLine(state) {
  if (!state?.initialized)
    return 'No library folder has been connected. You can come back to this shelf at any time.';
  const roots = (state.roots || []).filter(root => !root.revoked_at);
  if (!roots.length) return 'No discovery folders connected.';
  if (
    state.next_offset ||
    roots.some(
      root =>
        root.needs_review || root.last_scan?.status !== 'complete' || Boolean(root.last_scan?.scope)
    )
  )
    return 'Partial listing · Only saved songs from reviewed folders are shown.';
  if (roots.some(root => !root.last_scan?.include_subfolders))
    return 'Top level scanned · Review the folder and its subfolders to find nested songs.';
  return 'Saved listing · Reviewed folders and their subfolders are included.';
}

async function mount(root) {
  const id = document.body.dataset.workspaceId;
  const name = document.body.dataset.workspaceSlug;
  const counts = root.querySelector('[data-shelf-count]');
  const coverage = root.querySelector('[data-shelf-coverage]');
  const workspaces = root.dataset.shelfView === 'workspaces';
  try {
    const response = await fetch(`/api/workspaces/${encodeURIComponent(id)}/assistant-program`);
    if (!response.ok) throw new Error('unavailable');
    const program = await response.json();
    if (program.is_station !== true) throw new Error('unavailable');
    const panel = new ProjectLibraryPanel({
      workspaceId: id,
      workspaceSlug: name,
      program,
      surface: 'songs',
      shelfView: root.dataset.shelfView
    });
    const heading = document.getElementById('projectLibraryTitle');
    heading.textContent = workspaces ? 'Song workspaces' : 'Songs by folder';
    document.getElementById('projectLibraryGroup').value = 'folder';
    document.getElementById('projectLibrarySort').value = 'name';
    document.getElementById('projectLibraryDirection').value = 'asc';
    if (workspaces) {
      const connection = document.getElementById('projectLibraryConnection');
      connection.value = 'connected';
      connection.disabled = true;
    }
    const batch = root.querySelector('[data-shelf-batch]');
    const review = batch.querySelector('[data-shelf-batch-review]');
    review.addEventListener('click', () => {
      if (!panel.busy && !panel.readOnly) panel.openSetupSheet(review);
    });
    panel.onShelfRead = async () => {
      const state = panel.state;
      batch.hidden = true;
      coverage.textContent = coverageLine(state);
      const scans = root.querySelector('[data-shelf-scans]');
      scans.replaceChildren();
      for (const source of state.roots || []) {
        if (
          workspaces ||
          panel.readOnly ||
          source.revoked_at ||
          source.needs_review ||
          (source.last_scan?.include_subfolders && source.last_scan.status === 'complete')
        )
          continue;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'modern-btn modern-btn-secondary';
        button.textContent = `Find songs in ${source.path} and subfolders`;
        button.addEventListener('click', () => panel.scanRoot(source, button));
        scans.append(button);
      }
      if (!state.initialized) {
        counts.textContent = 'Song shelf not yet started';
        return;
      }
      counts.textContent = 'Checking saved links…';
      try {
        const linked = await panel.request('/projects?connection=connected&page_size=1');
        if (!Number.isInteger(linked.total) || !Number.isInteger(panel.summary?.kept))
          throw new Error('missing count');
        if (panel.state === state) {
          counts.textContent = `${panel.summary.kept} ${panel.summary.kept === 1 ? 'song' : 'songs'} · ${linked.total} song ${linked.total === 1 ? 'workspace' : 'workspaces'}`;
          const onlyLinked = panel.summary.kept === linked.total && linked.total > 0;
          const assistants = workspaces && onlyLinked;
          batch.hidden = panel.readOnly || (panel.summary.kept <= linked.total && !assistants);
          review.textContent = assistants
            ? 'Review workspace assistants'
            : 'Set up song workspaces';
        }
      } catch (_) {
        counts.textContent = 'Shelf totals unavailable';
      }
    };
    await panel.init();
    await panel.open();
    root.querySelector('[data-shelf-folder]').hidden =
      workspaces || panel.readOnly || !readFolderOffer(id);
  } catch (_) {
    counts.textContent = 'The shelf could not be loaded. Reload to check again.';
  }
}
const root = globalThis.document?.querySelector('.music-home-shelf');
if (root) void mount(root);
