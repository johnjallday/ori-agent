// Review original filesystem items, never workspace records or uploaded files.
import { escapeHtml as esc } from './note-editor.js';

export const isFolder = row => row?.kind === 'linkedFolder';
export const trashable = row =>
  (isFolder(row) || row?.kind === 'linkedFile') && !!row.meta.trashSelection;
// A Home's song row stands for its folder, so it counts as one.
export function countItems(rows) {
  const folders = rows.filter(row => isFolder(row) || row?.kind === 'song').length;
  const kind = !folders ? 'file' : folders === rows.length ? 'folder' : 'item';
  return `${rows.length} ${kind}${rows.length === 1 ? '' : 's'}`;
}
export const trashLabel = rows =>
  rows.length === 1 ? 'Move to Trash…' : `Move ${countItems(rows)} to Trash…`;

// Returns null on cancellation, true for Trash, or the exact destination as
// offered before confirmation. No raw paths or transfer payloads are trusted.
export function reviewItems(rows, signal, destinations = null, preferred = null) {
  const folder = rows[0].meta.dirName;
  const folders = rows.some(isFolder);
  const song = rows.some(r => r.song) ? ' This selection includes a song on the map.' : '';
  const includes = folders ? ' Every selected folder moves with all of its contents.' : '';
  if (!destinations && rows.length === 1)
    return window.confirm(
      `Move “${rows[0].meta.path}” from ${folder} to your Mac’s Trash?\n\nThis moves the original ${folders ? 'folder and all of its contents' : 'file'}, not just its listing in Ori.${song}`
    );
  const dialog = document.createElement('dialog');
  dialog.className = 'wf-trash-review';
  const title = destinations ? `Move ${countItems(rows)}` : `Move ${countItems(rows)} to Trash?`;
  dialog.setAttribute('aria-label', title);
  const options = destinations
    ?.map(
      (d, i) =>
        `<option value="${i}" ${d.id === preferred?.id ? 'selected' : ''}>${esc([folder, d.meta.path].filter(Boolean).join(' / '))}</option>`
    )
    .join('');
  const choose = destinations
    ? `<label>Destination folder<select required>${preferred ? '' : '<option value="" selected disabled>Choose a folder…</option>'}${options}</select></label>`
    : '';
  const explanation = destinations
    ? `These originals will move within ${folder}. Nothing will be overwritten.`
    : `These originals will move from ${folder} to your Mac’s Trash.`;
  dialog.innerHTML = `<form method="dialog"><h2>${title}</h2><p>${esc(explanation + includes + song)}</p><ul>${rows.map(r => `<li>${esc(r.meta.path)}${isFolder(r) ? '/' : ''}</li>`).join('')}</ul>${choose}<div class="wf-actions"><button class="wf-action" value="cancel" autofocus formnovalidate>Cancel</button><button class="wf-action" value="confirm">${destinations ? 'Move here' : 'Move to Trash'}</button></div></form>`;
  document.body.append(dialog);
  return new Promise(resolve => {
    const cancel = () => dialog.close('cancel');
    signal.addEventListener('abort', cancel, { once: true });
    dialog.addEventListener(
      'close',
      () => {
        signal.removeEventListener('abort', cancel);
        const choice = dialog.querySelector('select')?.value;
        dialog.remove();
        resolve(
          dialog.returnValue === 'confirm' &&
            !signal.aborted &&
            (destinations ? choice !== '' && destinations[Number(choice)] : true)
        );
      },
      { once: true }
    );
    dialog.showModal();
  });
}

// Fixed, user-initiated settings links; neither the API nor a filename can
// provide the URL. The manual path works in clients that block deep links.
export function trashAccessHelp(code) {
  const settings =
    'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_';
  if (code === 'trash_directory_denied')
    return `<div class="wf-access-help"><strong>Folder access doesn’t include Trash.</strong><p>To move just this item, select it in Finder and press ⌘-Delete. No permission change is needed in Ori.</p><details><summary>Allow Ori to use Trash</summary><p>macOS has no Trash-only switch. Full Disk Access is much broader: it lets the app running Ori access protected files. If you trust that app, open System Settings → Privacy &amp; Security → Full Disk Access. Enable the app that launched Ori (for example Ori, Herdr, or Terminal), not your browser. If it’s missing, use the + button to add that app.</p><a href="${settings}AllFiles" rel="noopener">Open Full Disk Access settings</a><p>Quit and reopen that app, restart Ori, then refresh the folder and confirm the move again.</p></details></div>`;
  if (code === 'trash_access_denied')
    return `<div class="wf-access-help"><strong>Check folder access</strong><p>Open System Settings → Privacy &amp; Security → Files &amp; Folders. Expand the app that launched Ori (for example Ori, Herdr, or Terminal), not your browser. For Downloads, turn on Downloads Folder if listed.</p><a href="${settings}FilesAndFolders" rel="noopener">Open Files &amp; Folders settings</a><p>If the folder is not listed or access is already on, check the item’s Locked checkbox and the parent folder’s Sharing &amp; Permissions in Finder → Get Info. After any change, restart Ori if prompted, refresh the folder and select the item again.</p></div>`;
  return '';
}

// A Home's song row moves its folder from the place the song was found in its
// linked folder (home-songs-move C16); every other movable row moves from
// where it is listed.
export const movable = row => !!row?.meta?.moveSelection;
export const movePlace = row =>
  row?.move || { workspaceId: row?.workspaceId, dirId: row?.meta?.dirId, path: row?.meta?.path };
export const movesAsFolder = row => isFolder(row) || row?.kind === 'song';

export function canDrop(rows, dest) {
  if (!rows?.length || !dest?.destinationSelection) return false;
  return rows.every(r => {
    const place = movePlace(r);
    return (
      r.meta.moveSelection &&
      place.workspaceId === dest.workspaceId &&
      place.dirId === dest.meta.dirId &&
      r.parent !== dest.id &&
      parentPath(place.path) !== dest.meta.path &&
      (!movesAsFolder(r) ||
        (place.path !== dest.meta.path && !dest.meta.path.startsWith(`${place.path}/`)))
    );
  });
}

const parentPath = path => (path?.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '');

// holdsAlready says the items already sit directly in dest: it is not a place
// to drop them, but Move to… offers it for a new folder made there (C4).
export function holdsAlready(rows, dest) {
  if (!rows?.length || !dest?.destinationSelection) return false;
  return rows.every(r => {
    const place = movePlace(r);
    return (
      r.meta.moveSelection &&
      place.workspaceId === dest.workspaceId &&
      place.dirId === dest.meta.dirId &&
      parentPath(place.path) === dest.meta.path
    );
  });
}

const quoted = names => {
  const marks = names.map(name => `“${name}”`);
  return marks.length < 2 ? marks.join('') : `${marks.slice(0, -1).join(', ')} and ${marks.at(-1)}`;
};

// moveLines is what a move's confirmation says about the songs it takes, from
// the server's review (C10, C12, C17). The noun is the Home's own and the
// application's name is the one the row's Open button shows; Ori names
// neither itself.
export function moveLines(review, { noun = 'project', nouns = 'projects', app = '' } = {}) {
  const songs = Array.isArray(review?.songs) ? review.songs : [];
  if (!songs.length) return [];
  const lines = [];
  const names = songs.map(song => song.name);
  lines.push(
    songs.length === 1
      ? `${quoted(names)} moves with its folder and keeps what Ori knows about it.`
      : `${songs.length} ${nouns} move with it and keep what Ori knows about them.`
  );
  const setUp = songs.filter(song => song.set_up).map(song => song.name);
  if (setUp.length)
    lines.push(
      `Close ${quoted(setUp)}${app ? ` in ${app}` : ''} first, or ${setUp.length === 1 ? 'it' : 'they'} may be saved back to the old place.`
    );
  const leaving = songs.filter(song => song.leaves_list).map(song => song.name);
  if (leaving.length)
    lines.push(
      `${quoted(leaving)} will leave the list there: ${review.home || 'the Home'}’s choices leave that folder out. Undo brings ${leaving.length === 1 ? 'it' : 'them'} back.`
    );
  if (review.unrecorded)
    lines.push(
      `${review.home || 'The Home'} cannot record moves right now, so ${songs.length === 1 ? `this ${noun} shows` : `these ${nouns} show`} as not found until it can and is scanned.`
    );
  return lines;
}

// reviewMove is a move's confirmation: the items, the destination, "New
// folder…" under it when the person chose Move to… (never on a drop), and
// what the server says the move takes. It resolves null on cancellation, or
// the exact destination as offered and the new folder's name (or null).
export function reviewMove(rows, signal, destinations, preferred, { describe, newFolder } = {}) {
  // A song row is named for its song; the folder it moves within is its
  // linked folder, which every destination names.
  const folder =
    rows[0].kind === 'song'
      ? (preferred || destinations[0])?.meta.dirName || 'its linked folder'
      : rows[0].meta.dirName;
  const includes = rows.some(movesAsFolder)
    ? ' Every selected folder moves with all of its contents.'
    : '';
  // One song is named; anything else is counted.
  const title =
    rows.length === 1 && rows[0].kind === 'song'
      ? `Move “${rows[0].label}”`
      : `Move ${countItems(rows)}`;
  const dialog = document.createElement('dialog');
  dialog.className = 'wf-trash-review wf-move-review';
  dialog.setAttribute('aria-label', title);
  const label = d =>
    [d.meta.dirName, d.meta.path].filter(Boolean).join(' / ') +
    (d.here ? ' (new folder here)' : '');
  const offerNew = newFolder ?? !preferred;
  // The folder the items are in is offered only for a new folder made there.
  const offered = offerNew ? destinations : destinations.filter(d => !d.here);
  const options = offered
    .map(
      d =>
        `<option value="${destinations.indexOf(d)}" ${d.id === preferred?.id ? 'selected' : ''}>${esc(label(d))}</option>`
    )
    .join('');
  const fresh = offerNew
    ? '<button type="button" class="wf-action" data-new-folder>New folder…</button><label class="wf-new-folder" hidden>New folder name<input type="text" name="new_folder" autocomplete="off" maxlength="255"></label>'
    : '';
  dialog.innerHTML = `<form method="dialog"><h2>${esc(title)}</h2><p>${esc(`These originals will move within ${folder}. Nothing will be overwritten.${includes}`)}</p><ul>${rows.map(r => `<li>${esc(r.kind === 'song' ? r.label : r.meta.path)}${movesAsFolder(r) ? '/' : ''}</li>`).join('')}</ul><label>Destination folder<select required>${preferred ? '' : '<option value="" selected disabled>Choose a folder…</option>'}${options}</select></label>${fresh}<div class="wf-move-notes" role="status"></div><div class="wf-actions"><button class="wf-action" value="cancel" autofocus formnovalidate>Cancel</button><button class="wf-action" value="confirm" data-confirm-move>Move here</button></div></form>`;
  document.body.append(dialog);
  const select = dialog.querySelector('select');
  const notes = dialog.querySelector('.wf-move-notes');
  const confirm = dialog.querySelector('[data-confirm-move]');
  const toggle = dialog.querySelector('[data-new-folder]');
  const nameLabel = dialog.querySelector('.wf-new-folder');
  const nameInput = nameLabel?.querySelector('input');
  let version = 0;
  let refused = false;
  let timer = 0;
  const newName = () => (nameLabel && !nameLabel.hidden ? nameInput.value : null);
  const refresh = async () => {
    const choice = destinations[Number(select.value)];
    const mine = ++version;
    if (choice?.here && newName() === null) {
      // They are in this folder already: only a new folder here moves them.
      notes.innerHTML = `<p>${esc('They are in this folder already. Choose New folder… to make one here.')}</p>`;
      refused = true;
      confirm.disabled = true;
      return;
    }
    if (!choice || select.value === '' || !describe) {
      notes.innerHTML = '';
      refused = false;
      confirm.disabled = false;
      return;
    }
    confirm.disabled = true;
    let result;
    try {
      result = await describe(choice, newName());
    } catch (err) {
      result = { refusal: err?.message || 'This move cannot be checked now.' };
    }
    if (mine !== version) return;
    refused = !!result?.refusal;
    notes.innerHTML = (refused ? [result.refusal] : result?.lines || [])
      .map(line => `<p>${esc(line)}</p>`)
      .join('');
    confirm.disabled = refused;
  };
  select.addEventListener('change', refresh);
  toggle?.addEventListener('click', () => {
    nameLabel.hidden = false;
    toggle.hidden = true;
    nameInput.focus();
    void refresh();
  });
  nameInput?.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(refresh, 250);
  });
  void refresh();
  return new Promise(resolve => {
    const cancel = () => dialog.close('cancel');
    signal.addEventListener('abort', cancel, { once: true });
    dialog.addEventListener(
      'close',
      () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        const choice = select.value;
        const name = newName();
        dialog.remove();
        resolve(
          dialog.returnValue === 'confirm' && !signal.aborted && !refused && choice !== ''
            ? { destination: destinations[Number(choice)], newFolder: name }
            : null
        );
      },
      { once: true }
    );
    dialog.showModal();
  });
}
