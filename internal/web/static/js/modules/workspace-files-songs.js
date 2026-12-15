// The songs section of a Home whose Files tab is a declared tree
// (home-songs-first A1 to A13). Its rows come from the Home's song list, read
// one page at a time; a song's folder is listed by the ordinary Files read on
// the place its row names, under that read's own checks. Nothing here opens a
// file, grants a folder or names an application: the heading is the Home's
// own word for its projects.
import { sectionKey } from './home-tree-sources.js';

// The two sections after the songs (A1). Everything that sends a person to,
// or names, a section of such a Home uses these words (A14).
export const OTHER_FOLDERS = 'Other folders';
export const HOME_FILES = 'Base files and notes';

export const songsKey = rootId => sectionKey(rootId, 'songs');
export const songGroupKey = (rootId, groupId) => `${songsKey(rootId)}/g/${groupId}`;
export const songRowKey = (rootId, entryId) => `${songsKey(rootId)}/s/${entryId}`;

// The section's heading: the plural noun the Home's plugin declares, else
// "Projects" (A1).
export function songsHeading(marks) {
  const noun = marks?.words?.noun_plural;
  return typeof noun === 'string' && noun.trim() ? noun.trim() : 'Projects';
}

// readSongsPage reads one page of one level: the top (no group) or a group's
// songs, in the tree's sort. A stale cursor is a 409; the caller reads the
// level again from the top.
export async function readSongsPage(homeId, { sort, group = '', cursor = '' }, fetchImpl) {
  const params = new URLSearchParams();
  if (sort?.column) {
    params.set('sort', sort.column);
    params.set('direction', sort.direction === 'desc' ? 'desc' : 'asc');
  }
  if (group) params.set('group', group);
  if (cursor) params.set('cursor', cursor);
  const response = await fetchImpl(
    `/api/workspaces/${encodeURIComponent(homeId)}/assistant-program/files-songs?${params}`
  );
  if (!response.ok) {
    const error = new Error('The list could not be loaded.');
    error.status = response.status;
    throw error;
  }
  const body = await response.json();
  return {
    items: Array.isArray(body?.items) ? body.items : [],
    next: typeof body?.next_cursor === 'string' ? body.next_cursor : '',
    total: Number.isFinite(body?.total) ? body.total : 0
  };
}

// groupRow is a group heading: a branch with no numbers, never a workspace and
// never dragged (A4). Two groups of one name each name their linked folder.
// A group whose folder Files can list is a place to drop a song on: `drop` is
// that folder in its linked folder, with the listing's own selection
// (home-songs-move C16).
export function groupRow(rootId, group) {
  const row = {
    id: songGroupKey(rootId, group.id),
    kind: 'songGroup',
    label: group.label || 'Folder',
    workspaceId: rootId,
    meta: {
      groupId: group.id,
      folderLabel: group.shared_name ? group.folder_label || '' : ''
    }
  };
  const folder = group.folder;
  if (folder?.workspace_id && folder.dir_id && folder.path && group.destination_selection)
    row.drop = {
      workspaceId: folder.workspace_id,
      kind: 'linkedFolder',
      meta: {
        dirId: folder.dir_id,
        dirName: group.folder_label || '',
        path: folder.path,
        destinationSelection: group.destination_selection
      }
    };
  return row;
}

// songRow is one song (A5, A6). A song set up has its workspace (`song`), one
// not set up its saved entry (`project`), the marks' own row shape, so the
// row's button and panel are the ones Files already draws. An available song's
// folder is listed from its place; a song that is away has none.
export function songRow(rootId, song) {
  const place = song.state === 'available' ? song.place : null;
  const workspaceId = song.connection === 'connected' ? song.workspace_id || '' : '';
  const row = {
    id: songRowKey(rootId, song.entry_id),
    kind: 'song',
    label: song.name || 'Untitled',
    workspaceId: place?.workspace_id || workspaceId || rootId,
    meta: {
      entryId: song.entry_id,
      state: song.state || 'available',
      dirId: place?.dir_id || '',
      dirName: song.name || '',
      path: place?.path || ''
    },
    songValues: song.claimed ? null : song.values || null,
    songClaimed: !!song.claimed
  };
  if (place)
    row.contentsSource = {
      id: `${place.workspace_id}/l/${place.dir_id}/${place.path}`,
      kind: 'linked',
      workspaceId: place.workspace_id,
      meta: { dirId: place.dir_id, dirName: song.name || '', path: place.path || '' }
    };
  // A side-by-side song is its project folder: one row, never opened.
  if (song.project === true) row.meta.projectFolder = true;
  if (workspaceId) row.song = workspaceId;
  // The app the server names for the song's own project file: a name and a
  // format to draw with (open-in-live R6). None: the song opens its workspace.
  if (workspaceId && song.open_app?.name)
    row.openApp = { name: String(song.open_app.name), format: String(song.open_app.format || '') };
  else if (song.connection === 'catalog_only') row.project = song.entry_id;
  // A song that is here, on a Home that can record a move, moves its folder
  // from the place it was found in its linked folder (C12, C16). It never
  // offers Trash.
  const move = song.move;
  if (place && move?.workspace_id && move.dir_id && move.path && song.move_selection) {
    row.move = { workspaceId: move.workspace_id, dirId: move.dir_id, path: move.path };
    row.meta.moveSelection = song.move_selection;
  }
  return row;
}

// The words a song row says beside its name, and what its body says when its
// folder cannot be listed (A10 to A12).
const AWAY = {
  unavailable: { mark: 'folder not available', line: 'The folder is not available now.' },
  not_connected: {
    mark: 'not connected',
    line: 'The linked folder this came from is not connected.'
  },
  not_browsable: {
    mark: 'not linked for browsing',
    line: 'The folder is not linked for browsing.'
  }
};

// What a side-by-side song's row says when opened: it is its project folder,
// which is listed as one row and never opened.
export const PROJECT_FOLDER_LINE = 'One project folder. Ori never lists or reads inside it.';

export function songAway(row) {
  return row?.kind === 'song' ? AWAY[row.meta?.state] || null : null;
}

// What a folder in "Other folders" says when everything in it is a song
// folder, listed under the songs instead (A7). Whether a folder holds only
// songs at any depth is not known without reading more of the disk than Files
// reads, so such a folder stays listed and says so when opened.
export function onlySongsLine(marks) {
  const heading = songsHeading(marks);
  return `Holds only ${heading.toLowerCase()}, listed under ${heading}.`;
}

export function songMark(row) {
  if (row?.kind !== 'song') return '';
  return songAway(row)?.mark || (row.project ? 'not on the map' : '');
}
