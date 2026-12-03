// A declared file tree's own behaviour on the Files tab (home-song-tree R15 to
// R31): how its rows sort, what a song row offers, and the one line about
// songs with no numbers. Everything here reads the marks answer the Files view
// already holds; nothing reads a project file, calls a plugin or starts a fill
// until the person presses a button.
import { createLibraryClient } from './library-setup.js';
import { fillRunning, libraryFillView } from './library-fill.js';
import { openSongInApp } from './library-open.js';

export const NAME_COLUMN = 'name';

const timeOf = value => {
  const at = Date.parse(value || '');
  return Number.isFinite(at) ? at : null;
};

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

// rowValues are the values a song row's mark keys, or null for any other row.
export function rowValues(row, marks) {
  const values = marks?.values;
  if (row?.song) return values?.songs?.[row.song] || null;
  if (row?.project) return values?.projects?.[row.project] || null;
  return null;
}

// sortValue is a row's value in one column, or null. A song has its own; a
// folder in a fed station has, for last save only, the newest save among the
// songs inside it at any depth (R17). A sheet column's id is its key in the
// song's facts, so no list of columns is kept here.
export function sortValue(row, column, marks) {
  const values = rowValues(row, marks);
  if (column === 'last_saved') {
    if (values) return timeOf(values.last_saved_at);
    const feed = row?.meta?.dirId && marks?.feeds?.[row.workspaceId] === row.meta.dirId;
    return feed ? timeOf(marks?.values?.folders?.[row.workspaceId]?.[row.meta.path]) : null;
  }
  const value = values?.facts?.[column];
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

const byName = (a, b) =>
  String(a?.label || '').localeCompare(String(b?.label || ''), undefined, {
    numeric: true,
    sensitivity: 'base'
  });

// sortTreeEntries orders the rows inside one folder. Rows with no value in the
// sorted column come after those with one, in name order (R16). The input is
// not changed.
export function sortTreeEntries(entries, sort, marks) {
  const rows = [...entries];
  if (!sort || sort.column === NAME_COLUMN) {
    const sign = sort?.direction === 'desc' ? -1 : 1;
    return rows.sort((a, b) => sign * byName(a, b));
  }
  const sign = sort.direction === 'desc' ? -1 : 1;
  return rows.sort((a, b) => {
    const left = sortValue(a, sort.column, marks);
    const right = sortValue(b, sort.column, marks);
    if (left !== null && right !== null)
      return left === right ? byName(a, b) : sign * (left - right);
    if (left !== null) return -1;
    if (right !== null) return 1;
    return byName(a, b);
  });
}

// songAction is what a song row offers in one press, or null (R20, R21, R24):
// a song on the map opens in the Home's app where the shelf offers that today
// (the Home is not read-only and the app opens the song's format); a song not
// set up is set up where Files offers that today.
export function songAction(row, marks) {
  if (row?.song) {
    const values = rowValues(row, marks);
    const app = marks?.project_app;
    if (marks?.read_only || !app?.name || !values?.entry_id) return null;
    if (values.format && app.format && values.format !== app.format) return null;
    return {
      kind: 'open',
      label: `Open in ${app.name}`,
      entryId: values.entry_id,
      workspaceId: row.song,
      app: app.name
    };
  }
  if (row?.project && marks?.can_set_up)
    return { kind: 'setup', label: 'Set up', entryId: row.project };
  return null;
}

// openInApp asks the Home to open one song in its app and returns the status
// line, through the shelf's own open action and words.
export function openInApp(homeID, action, fetchImpl) {
  return openSongInApp(createLibraryClient(homeID, fetchImpl), action);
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
