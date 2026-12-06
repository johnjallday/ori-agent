import { ProjectLibraryPanel } from './project-library.js';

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

// This tab hint can suggest the reported folder, never authorize a path or a
// scan. The server rechecks the owner, conversion receipt and folder witness.
export function shelfFolderOffer(raw, now = Date.now()) {
  try {
    const hint = JSON.parse(raw);
    if (hint?.expires > now && /^music-source-[0-9a-f-]{36}$/.test(hint.id)) return hint;
  } catch (_) {
    /* A fresh folder selection is always available in settings. */
  }
  return null;
}

async function mount(root) {
  const id = document.body.dataset.workspaceId;
  const name = document.body.dataset.workspaceSlug;
  const counts = root.querySelector('[data-shelf-count]');
  const coverage = root.querySelector('[data-shelf-coverage]');
  const workspaces = root.dataset.shelfView === 'workspaces';
  const key = `music-folder:${id}`;
  let hint;
  try {
    hint = shelfFolderOffer(sessionStorage.getItem(key));
  } catch (_) {
    /* Storage is optional. */
  }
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
          batch.hidden = panel.readOnly || panel.summary.kept <= linked.total;
        }
      } catch (_) {
        counts.textContent = 'Shelf totals unavailable';
      }
    };
    await panel.init();
    await panel.open();
    if (!hint || workspaces || panel.readOnly) return;
    const button = root.querySelector('[data-shelf-folder]');
    const folder = hint.folder || 'this folder';
    button.textContent = `Review folder: ${folder}`;
    button.hidden = false;
    panel.onOfferConsumed = offer => {
      if (offer !== hint.id) return;
      button.hidden = true;
      try {
        sessionStorage.removeItem(key);
      } catch (_) {
        /* Optional hint. */
      }
    };
    const reviewFolder = async () => {
      if (panel.busy || panel.readOnly) return;
      panel.offerID = hint.id;
      if (panel.state.initialized) await panel.addFolder(button);
      else await panel.initialize(button);
    };
    button.addEventListener('click', reviewFolder);
    if (!hint.prompted) {
      try {
        sessionStorage.setItem(key, JSON.stringify({ ...hint, prompted: true }));
      } catch (_) {
        /* Optional hint. */
      }
      if (
        await panel.confirm(
          `Add ${folder} to your song shelf?`,
          [
            'Your workspace no longer gives agents access to this folder. Review connecting it to the Home’s library instead.',
            'You’ll choose what to list separately. No files move and no song workspaces are created.'
          ],
          'Review folder',
          button,
          { cancelLabel: 'Not now' }
        )
      )
        await reviewFolder();
    }
  } catch (_) {
    counts.textContent = 'The shelf could not be loaded. Reload to check again.';
  }
}
const root = globalThis.document?.querySelector('.music-home-shelf');
if (root) void mount(root);
