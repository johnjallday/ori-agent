// An unbuilt Filing station on the Map of a workspace with no anchored folder.
// A Documents or Downloads workspace has its Manager's Filing offer; any other
// workspace gets this plot once it has a linked folder, so Filing has a place
// on its Map before it is added. Pressing it chooses the folder and opens the
// existing Filing review for it (Filing's linked-folder setup). The plot itself
// adds, grants, scans and moves nothing.

export const FILING_PLOT_STATION = 'filing-plot';
const FILING = 'file-janitor';
const deferKey = id => `ori:filing-plot:deferred:${id}`;

// Folders Filing could sort: linked here directly, present, and not drawn as
// a workspace of their own.
export function filingFolders(directories) {
  if (!Array.isArray(directories)) return [];
  return directories.filter(
    dir =>
      dir?.id &&
      dir.source === 'reference' &&
      dir.internal !== true &&
      dir.missing !== true &&
      dir.on_map !== true
  );
}

// Whether a person removed Filing from this workspace on purpose.
export function filingRemoved(workspace) {
  const list = workspace?.installed_capabilities;
  return (
    Array.isArray(list) &&
    list.some(item => String(item?.id || '').toLowerCase() === FILING && item.removed_at)
  );
}

export function plotDeferred(id, storage = globalThis.localStorage) {
  try {
    return storage?.getItem(deferKey(id)) === '1';
  } catch {
    return false;
  }
}

export function deferPlot(id, storage = globalThis.localStorage) {
  try {
    storage?.setItem(deferKey(id), '1');
  } catch {
    /* the plot comes back on the next visit */
  }
}

/**
 * What a linked folder can do about Filing here: 'build' (Filing is not
 * added), 'setup' (added, no folder yet), 'open' (this is Filing's folder), or
 * '' (Filing is unavailable, or sorts another folder).
 */
export function filingActionFor({ catalogItem, managedReferenceId, dirId }) {
  if (!catalogItem || catalogItem.available === false || !dirId) return '';
  if (!catalogItem.installed) return 'build';
  if (!managedReferenceId) return 'setup';
  return managedReferenceId === dirId ? 'open' : '';
}

export const FILING_ACTION_LABELS = Object.freeze({
  build: 'Build a Filing station',
  setup: 'Set up Filing here',
  open: 'Open Filing station'
});

export function filingPlotVisible({ workspace, catalogItem, folders, deferred }) {
  return Boolean(
    catalogItem &&
    catalogItem.available !== false &&
    !catalogItem.installed &&
    !filingRemoved(workspace) &&
    folders.length > 0 &&
    !deferred
  );
}

export function filingPlotState() {
  return {
    buildPart: 'foundation',
    sign: 'Not built',
    value: 'Not built',
    description: 'build it to sort the loose files in a linked folder'
  };
}

const esc = value =>
  String(value ?? '').replace(
    /[&<>"']/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  );

// The plot's panel: which folder, what happens next, and the two choices.
// One folder is chosen for the person; with several, none is until they pick.
export function filingPlotPanelHTML({ folders, choice, busy = false, error = '' }) {
  const chosen = folders.some(dir => dir.id === choice)
    ? choice
    : folders.length === 1
      ? folders[0].id
      : '';
  const options = folders
    .map(
      dir =>
        '<label class="ws-filing-plot__folder"><input type="radio" name="filing-plot-folder" value="' +
        esc(dir.id) +
        '" data-cmd-modal-action="filing-plot-choose" data-cmd-id="' +
        esc(dir.id) +
        '"' +
        (dir.id === chosen ? ' checked' : '') +
        (busy ? ' disabled' : '') +
        '><span><strong>' +
        esc(dir.name || dir.path) +
        '</strong>' +
        (dir.path ? '<small>' + esc(dir.path) + '</small>' : '') +
        '</span></label>'
    )
    .join('');
  return (
    '<header class="ws-cmd-modal-head"><h3 class="ws-cmd-modal-title">Build a Filing station</h3>' +
    '<div class="ws-cmd-modal-head-actions"><button type="button" class="ws-cmd-modal-close" data-cmd-modal-action="close" aria-label="Close Filing station">×</button></div></header>' +
    '<div class="ws-cmd-modal-body ws-filing-plot">' +
    '<p>Filing sorts the loose files directly inside one folder. Nothing moves until you press File, and you can undo a filing.</p>' +
    '<fieldset class="ws-filing-plot__folders"><legend>Which folder?</legend>' +
    options +
    '</fieldset>' +
    '<ul class="ws-filing-plot__terms">' +
    '<li>Filing is added to this workspace. Next you review the folder before Filing looks at it.</li>' +
    '<li>While Filing sorts the folder, this workspace’s agents can read it but not change it.</li>' +
    '</ul>' +
    (error ? '<p class="ws-filing-plot__error" role="alert">' + esc(error) + '</p>' : '') +
    '<div class="ws-filing-plot__actions">' +
    '<button type="button" class="btn btn-primary" data-cmd-modal-action="filing-plot-build"' +
    (busy ? ' disabled' : '') +
    '>' +
    (busy ? 'Adding Filing…' : 'Review station build') +
    '</button>' +
    '<button type="button" class="btn btn-outline-secondary" data-cmd-modal-action="filing-plot-later"' +
    (busy ? ' disabled' : '') +
    '>Not now</button>' +
    '</div>' +
    '<p class="ws-filing-plot__note">Not now takes the plot off this Map. A linked folder’s row in Files still offers Build a Filing station.</p>' +
    '</div>'
  );
}
