// workspace-map-snapshot.js — shapes a `?tree=true` workspace hierarchy into
// the flat rows and per-id metadata that OriWorkspaceMap.mount consumes.
//
// Shared by Home's cockpit and the group page's Detachment map, so the Command
// view never has to import the Home cockpit coordinator.

// Compare everything except folder facts for a folder-only background refresh.
// Children are already flattened; primary/reference changes never classify a tile.
export function folderIndependentMapKey(rows) {
  return JSON.stringify(rows, (key, value) =>
    [
      'children',
      'shape',
      'directory_references',
      'anchor',
      'sidecar_path',
      'home_directory',
      'primary_directory_id',
      'anchor_directory_reference_id',
      'folder_import',
      'updated_at'
    ].includes(key)
      ? undefined
      : value
  );
}

export function normalizeKind(kind) {
  return String(kind || '')
    .trim()
    .toLowerCase();
}

export function isGroupWorkspace(workspace) {
  return normalizeKind(workspace && workspace.kind) === 'group';
}

export function isBase(row) {
  return isGroupWorkspace(row) && ['base', 'music', 'provider'].includes(row.navigation_kind);
}

/** Flatten the `?tree=true` hierarchy into the flat rows the Map consumes. */
export function flattenWorkspaceTree(nodes, depth = 0, path = [], parentId = '') {
  const rows = [];
  (Array.isArray(nodes) ? nodes : []).forEach(workspace => {
    if (!workspace) return;
    const currentPath = [...path, workspace.name || 'Untitled'];
    rows.push({
      ...workspace,
      depth,
      parent_id: workspace.parent_id || parentId || '',
      path: currentPath.join(' / ')
    });
    const children = Array.isArray(workspace.children) ? workspace.children : [];
    if (children.length > 0) {
      rows.push(...flattenWorkspaceTree(children, depth + 1, currentPath, workspace.id));
    }
  });
  return rows;
}

/**
 * The immediate parent group of a workspace, from flattened `?tree=true` rows.
 *
 * Only a distinct parent that is a group and has a folder slug qualifies: the
 * header links to it by route, so anything else would be a guessed URL. The
 * descriptor carries the child's id so it can never be shown for another one.
 *
 * @param {Array<object>} rows - flattenWorkspaceTree output
 * @param {string} workspaceId - the current workspace's UUID
 * @returns {{workspaceId: string, id: string, name: string, slug: string}|null}
 */
export function resolveParentGroup(rows, workspaceId) {
  const id = String(workspaceId || '').trim();
  if (!id || !Array.isArray(rows)) return null;
  const current = rows.find(row => row && row.id === id);
  const parentId = String(current?.parent_id || '').trim();
  if (!parentId || parentId === id) return null;
  const parent = rows.find(row => row && row.id === parentId);
  const slug = String(parent?.folder_slug || '').trim();
  if (!parent || !isGroupWorkspace(parent) || !slug) return null;
  return {
    workspaceId: id,
    id: parentId,
    name: String(parent.name || '').trim() || slug,
    slug,
    ...(isBase(parent) ? { base: true, owner: parent.owner_user_id } : {})
  };
}

export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return tags.map(tag => String(tag || '').trim()).filter(Boolean);
}

/**
 * Build the per-id metadata bundle the Map's renderer expects.
 *
 * Mirrors the launcher's `buildLauncherMapMetadata` contract so the production
 * Map renders identically from cockpit state, without importing the launcher.
 */
export function buildMapMetadata(flattened, tree) {
  const folderDisplayById = {};
  const tagsById = {};
  const groupPreviewById = {};

  (Array.isArray(flattened) ? flattened : []).forEach(workspace => {
    if (!workspace || !workspace.id) return;
    folderDisplayById[workspace.id] = folderDisplayFor(workspace);
    tagsById[workspace.id] = normalizeTags(workspace.tags);
  });

  const visit = nodes => {
    (Array.isArray(nodes) ? nodes : []).forEach(workspace => {
      if (!workspace || !workspace.id) return;
      const children = Array.isArray(workspace.children) ? workspace.children : [];
      if (isGroupWorkspace(workspace)) {
        const previewNames = children
          .slice(0, 3)
          .map(child => String((child && (child.name || child.id)) || 'Untitled Workspace').trim())
          .filter(Boolean);
        groupPreviewById[workspace.id] = {
          childCount: children.length,
          previewNames,
          overflowCount: Math.max(0, children.length - previewNames.length)
        };
      }
      if (children.length > 0) visit(children);
    });
  };
  visit(tree);

  return { folderDisplayById, tagsById, groupPreviewById };
}

/**
 * Linked-folder badge data for a workspace, matching the Map's expectations.
 *
 * The wire field is `directory_references` (see `/api/workspaces?tree=true` and
 * the launcher's collectWorkspaceLinkedDirectories). `directories` is accepted
 * as a fallback because some callers pass an already-normalized shape.
 */
export function folderDisplayFor(workspace) {
  const refs = Array.isArray(workspace && workspace.directory_references)
    ? workspace.directory_references
    : Array.isArray(workspace && workspace.directories)
      ? workspace.directories
      : [];
  const directories = refs.filter(Boolean);
  const primary = directories.find(dir => dir && dir.is_primary) || directories[0] || null;
  const path = String((primary && (primary.path || primary.name)) || '').trim();
  if (!path) {
    return {
      linked: false,
      badgeLabel: 'No folder linked',
      badgeClass: 'is-unlinked',
      detail: 'No local folder attached.',
      detailTitle: 'This workspace is not linked to a local folder.',
      ariaLabel: 'no linked folder'
    };
  }
  const short = path.split('/').filter(Boolean).slice(-2).join('/') || path;
  return {
    linked: true,
    badgeLabel: 'Folder',
    badgeClass: 'is-linked',
    detail: short,
    detailTitle: path,
    ariaLabel: `linked folder ${short}`
  };
}
