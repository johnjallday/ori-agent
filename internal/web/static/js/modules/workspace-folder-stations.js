// Linked folders as buildings on a workspace's map (retire-workspace-resources
// section C). Pure: the command view turns these into stations, which it
// already knows how to draw, place, drag and save.
import { linkedFolderSign } from './workspace-link-folder.js';

export const FOLDER_STATION_PREFIX = 'folder:';
export const MORE_FOLDERS_KEY = 'folders-more';
// A Home names at most four of its folders; the map shows as many.
export const FOLDER_BUILDING_LIMIT = 4;

export const folderStationKey = id => FOLDER_STATION_PREFIX + id;

/**
 * The folders that get a building, anchored folder first, and how many more
 * wait behind "More folders". Nothing is drawn until the workspace's folders
 * were read successfully: an unread list is not an empty one.
 */
export function folderBuildings({ directories, loaded, anchorId = '' }) {
  if (!loaded || !Array.isArray(directories)) return { shown: [], more: 0 };
  const linked = directories.filter(
    dir =>
      dir &&
      dir.id &&
      dir.source === 'reference' &&
      dir.internal !== true &&
      // Already a workspace of its own on this map (a Home's fed folder, a
      // member's folder): never a second building.
      dir.on_map !== true
  );
  const anchor = linked.find(dir => dir.id === anchorId);
  const desktop = anchor?.desktop ? anchor : linked.find(dir => dir.desktop);
  const ordered = [
    ...new Set([anchor, ...linked.filter(dir => dir.downloads), desktop].filter(Boolean)),
    ...linked.filter(dir => dir !== anchor && !dir.downloads && !dir.desktop)
  ];
  return {
    shown: ordered.slice(0, FOLDER_BUILDING_LIMIT),
    more: Math.max(0, ordered.length - FOLDER_BUILDING_LIMIT)
  };
}

/**
 * What a folder's building says under it, and to a screen reader. `look` is
 * the sign of its lead's look while it has something to say ("Looking…",
 * "Report ready"; link-folder-look), '' otherwise.
 */
export function folderStationState(
  dir,
  { anchored = false, look = '', lookAround = false, lookAroundError = '' } = {}
) {
  if (dir.missing)
    return {
      sign: 'Folder not found',
      value: 'Folder not found',
      description: 'Relink it to its new place',
      tone: 'attention'
    };
  const sign = anchored ? 'Anchored folder' : linkedFolderSign(dir.access);
  if (dir.desktop) {
    const status = dir.desktopStatus || 'Checking…';
    return {
      sign: status,
      value: `${sign} · Desktop workbench · ${status}`,
      accessibleName: `Desktop workbench, ${status}`,
      tone: status === 'Needs attention' ? 'attention' : undefined
    };
  }
  if (look && !anchored)
    return {
      sign: look,
      value: `${sign} · ${look}`,
      ...(look === 'Report ready' ? { tone: 'attention' } : {})
    };
  // A folder nobody looked at in a workspace with a lead: pressing it starts
  // the look, and its name says so (hire-starts-look PRD 19). A look that
  // could not start says why here, where it was pressed (PRD 22).
  if (lookAround && !anchored)
    return {
      sign: 'Look around',
      value: `${sign} · Look around`,
      accessibleName: [`Look around ${dir.name || 'this folder'}`, lookAroundError]
        .filter(Boolean)
        .join(', '),
      ...(lookAroundError ? { description: lookAroundError, tone: 'attention' } : {})
    };
  return { sign, value: sign };
}

// The files Ori keeps for this workspace (uploads and copies), as a building:
// Files → Stored in Ori. It reads the page's files list; unread or failed is
// never "no files".
export const STORED_FILES_STATION = 'workspace-stored';

export function storedFilesState({ loaded, failed, count }) {
  if (failed)
    return {
      sign: 'Unavailable',
      value: 'Unavailable',
      description: 'files could not be read',
      tone: 'degraded'
    };
  if (!loaded) return { value: '—', description: 'reading files', tone: 'loading' };
  const sign = count ? `${count} file${count === 1 ? '' : 's'}` : 'No files yet';
  return { sign, value: sign };
}

// A new folder's spot: two short columns at the field's left edge, three high
// so a building and its two-line sign never meet the next one, ending above the
// bottom-left map controls a group's map has. The right-hand column is the other
// buildings'. Saved positions win, so a building that was moved stays put.
const FOLDER_SPOTS = [
  { x: 0.1, y: 0.24 },
  { x: 0.1, y: 0.46 },
  { x: 0.1, y: 0.68 },
  { x: 0.25, y: 0.24 },
  { x: 0.25, y: 0.46 }
];
export function folderStationPosition(index) {
  return { ...FOLDER_SPOTS[Math.min(Math.max(0, index), FOLDER_SPOTS.length - 1)] };
}
