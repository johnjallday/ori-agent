// A declared file tree's own behaviour on the Files tab (home-song-tree R15 to
// R31): the sort its headings pick, what a song row offers, and the one line
// about songs with no numbers. The Home's song list is sorted by the server
// (home-songs-first A9); a song row carries its own numbers. Nothing here
// reads a project file, calls a plugin or starts a fill until the person
// presses a button.
import { createLibraryClient } from './library-setup.js';
import { fillRunning, libraryFillView } from './library-fill.js';
import { openSongInApp } from './library-open.js';

export const NAME_COLUMN = 'name';

// openingSort is the tree's sort when the person has picked none: the one the
// plugin declared, else name order (R19).
export function openingSort(marks) {
  const sort = marks?.tree?.sort;
  if (sort?.column && (sort.direction === 'asc' || sort.direction === 'desc'))
    return { column: sort.column, direction: sort.direction };
  return { column: NAME_COLUMN, direction: 'asc' };
}

// nextSort is the sort after pressing a heading: the same heading reverses,
// another starts in its natural direction (newest save first, A to Z, low to
// high) (R15).
export function nextSort(current, column) {
  if (current?.column === column)
    return { column, direction: current.direction === 'asc' ? 'desc' : 'asc' };
  return { column, direction: column === 'last_saved' ? 'desc' : 'asc' };
}

// rowValues are a song row's own numbers, or null for any other row. A song
// workspace that two saved songs claim carries none (home-songs-first).
export function rowValues(row) {
  return row?.kind === 'song' ? row.songValues || null : null;
}

// songAction is what a song row offers in one press, or null (R20, R21, R24):
// a song set up opens in the app the server names for its own project file
// (row.openApp, open-in-live R6), or opens its workspace when it has none
// (R7), on a Home that is not read-only; a song not set up is set up where
// Files offers that today. A song whose folder is away keeps its Open button,
// disabled, and cannot be set up (A10 to A12).
export function songAction(row, marks) {
  const away = row?.kind === 'song' && row.meta?.state && row.meta.state !== 'available';
  if (row?.song) {
    const values = rowValues(row);
    const app = row.openApp;
    if (marks?.read_only || !values?.entry_id) return null;
    if (!app?.name) return { kind: 'workspace', label: 'Open workspace', workspaceId: row.song };
    return {
      kind: 'open',
      label: `Open in ${app.name}`,
      entryId: values.entry_id,
      workspaceId: row.song,
      app: app.name,
      ...(away ? { disabled: true } : {})
    };
  }
  if (row?.project && marks?.can_set_up && !away)
    return { kind: 'setup', label: 'Put on the map', entryId: row.project };
  return null;
}

// openInApp asks the Home to open one song in its app and returns the status
// line, through the shelf's own open action and words. A song with several
// project files is asked about there, by the name given (the row's label) and
// with each file's numbers in the Home's words.
export function openInApp(homeID, action, fetchImpl, name = '', words = undefined) {
  return openSongInApp(createLibraryClient(homeID, fetchImpl), { ...action, name, words });
}

// learnLine is the one line under the tree (R29 to R31): the song details
// could not be loaded, with Retry; or, while song details are on, the shelf's
// own fill line, whose action this tree can take only when it is a fill.
export function learnLine(marks) {
  if (!marks?.tree) return null;
  if (marks.values_unavailable)
    return {
      status: 'unavailable',
      text: 'The song details could not be loaded.',
      action: { id: 'retry', label: 'Retry' }
    };
  const view = marks.read_only ? null : libraryFillView(marks.fill, { words: marks.words });
  if (!view) return null;
  return { ...view, action: view.action?.id === 'fill' ? view.action : null };
}

// filling says a fill is running, so the tree re-reads its values until it
// ends and then shows the new numbers without a reload (R30).
export function filling(marks) {
  return fillRunning(marks?.fill);
}

// startFill asks for the same fill the shelf's "Learn them" starts. The key
// survives a lost reply, so pressing again replays the same request.
export async function startFill(homeID, requestID, fetchImpl) {
  const client = createLibraryClient(homeID, fetchImpl);
  return client.post('/fill', { request_id: requestID });
}
