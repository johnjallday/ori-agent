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
  return 'Saved listing · Only reviewed folders are included.';
}

async function mount(root) {
  const id = document.body.dataset.workspaceId;
  const name = document.body.dataset.workspaceSlug;
  const counts = root.querySelector('[data-shelf-count]');
  const coverage = root.querySelector('[data-shelf-coverage]');
  const workspaces = root.dataset.shelfView === 'workspaces';
  try {
    const hint = JSON.parse(sessionStorage.getItem(`music-folder:${id}`) || 'null');
    if (hint?.expires > Date.now() && /^music-source-[0-9a-f-]{36}$/.test(hint.id)) {
      const link = root.querySelector('footer a');
      const url = new URL(link.href);
      url.searchParams.set('folder_offer_id', hint.id);
      link.href = url.href;
    }
  } catch (_) {
    /* Without a recent selection Team and settings uses a fresh picker. */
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
    panel.onShelfRead = async () => {
      const state = panel.state;
      coverage.textContent = coverageLine(state);
      if (!state.initialized) {
        counts.textContent = 'Song shelf not yet started';
        return;
      }
      counts.textContent = 'Checking saved links…';
      try {
        const linked = await panel.request('/projects?connection=connected&page_size=1');
        if (!Number.isInteger(linked.total) || !Number.isInteger(panel.summary?.kept))
          throw new Error('missing count');
        if (panel.state === state)
          counts.textContent = `${panel.summary.kept} ${panel.summary.kept === 1 ? 'song' : 'songs'} · ${linked.total} song ${linked.total === 1 ? 'workspace' : 'workspaces'}`;
      } catch (_) {
        counts.textContent = 'Shelf totals unavailable';
      }
    };
    await panel.init();
    await panel.open();
  } catch (_) {
    counts.textContent = 'The shelf could not be loaded. Reload to check again.';
  }
}
const root = globalThis.document?.querySelector('.music-home-shelf');
if (root) void mount(root);
