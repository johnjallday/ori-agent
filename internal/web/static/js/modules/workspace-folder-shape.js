import { isInsideFolder } from './home-tree-sources.js';

// Presentation only. Paths sent to the server always remain absolute.
export function shortenWorkspacePath(path, workspace = {}) {
  workspace ||= {};
  const value = String(path || '');
  const home = String(workspace.home_directory || '').replace(/[\\/]+$/, '');
  if (home && value === home) return '~';
  if (home && (value.startsWith(home + '/') || value.startsWith(home + '\\')))
    return '~' + value.slice(home.length);
  return value;
}

export function anchorFolder(workspace = {}) {
  workspace ||= {};
  const id = String(
    workspace.anchor?.directory_reference_id ||
      workspace.shared_data?.anchor_directory_reference_id ||
      ''
  );
  if (!id && workspace.shape !== 'anchored') return null;
  const references = workspace.directory_references || [];
  const reference =
    references.find(ref => ref.id === id) || (references.length === 1 ? references[0] : null);
  return {
    id,
    path: workspace.anchor?.path || reference?.path || '',
    missing: workspace.anchor?.missing === true || reference?.missing === true
  };
}

// Selection facts use actual local storage, never the primary reference or a
// reconstructed slug. An unrecognised shape is not evidence of any folder type.
export function workspaceFolderFacts(workspace = {}) {
  workspace ||= {};
  const shape = workspace.shape;
  if (!['managed', 'anchored', 'imported'].includes(shape)) return null;
  const refs = Array.isArray(workspace.directory_references) ? workspace.directory_references : [];
  const own = String(workspace.sidecar_path || '');
  const anchorId =
    workspace.anchor?.directory_reference_id ||
    workspace.shared_data?.anchor_directory_reference_id;
  const anchorRef = anchorId ? refs.find(ref => ref?.id === anchorId) : null;
  const main = shape === 'anchored' ? String(workspace.anchor?.path || anchorRef?.path || '') : own;
  const missing =
    shape === 'anchored' && (workspace.anchor?.missing === true || anchorRef?.missing === true);
  const locations =
    shape === 'anchored'
      ? [
          { label: 'Works in', path: main, missing },
          { label: 'Ori’s notes and settings', path: own }
        ]
      : [
          {
            label: shape === 'imported' ? 'Imported folder' : 'Ori workspace folder',
            path: own,
            note: shape === 'imported' ? 'Ori keeps its notes and settings here.' : ''
          }
        ];
  const seen = new Set();
  const linked = refs
    .filter(ref => {
      if (!ref || ref.purpose === 'sample_library' || (shape === 'anchored' && ref.id === anchorId))
        return false;
      const path = String(ref.path || '')
        .replace(/\\/g, '/')
        .replace(/\/+$/, '');
      if (
        !path ||
        seen.has(path) ||
        isInsideFolder(path, own) ||
        path === main.replace(/\\/g, '/').replace(/\/+$/, '')
      )
        return false;
      seen.add(path);
      return true;
    })
    .map(ref => ({
      name: String(ref.name || ''),
      path: String(ref.path),
      missing: ref.missing === true
    }));
  return {
    locations: locations.map(row => ({
      ...row,
      displayPath: shortenWorkspacePath(row.path, workspace)
    })),
    linked: linked.map(row => ({ ...row, displayPath: shortenWorkspacePath(row.path, workspace) }))
  };
}

const readTools = new Set([
  'list_directory',
  'list_directory_with_sizes',
  'directory_tree',
  'search_files',
  'get_file_info',
  'list_allowed_directories',
  'read_file',
  'read_text_file',
  'read_media_file',
  'read_multiple_files'
]);

export function filesystemBindingSubtitle(item, workspace = {}) {
  if (String(item?.name || '').toLowerCase() !== 'filesystem') return '';
  const parts = [item.alias, shortenWorkspacePath(item.roots?.[0], workspace)].filter(Boolean);
  // Missing/null is legacy all-tools, never read-only. Unknown future tools
  // also cannot acquire a read-only label just because they aren't on a denylist.
  // The anchored folder's own reading connection is not called read-only when
  // agents can change files there through another (a folder handed off with
  // write access; linked-folder-becomes-place PRD 40).
  if (
    Array.isArray(item.allowedTools) &&
    item.allowedTools.every(tool => readTools.has(tool)) &&
    !(item.alias === 'anchor-folder' && anchorWritable(workspace))
  )
    parts.push('read-only');
  return parts.join(' · ');
}

// anchorWritable says agents can change files in the workspace's anchored
// folder (its reference's access, as the host projects it).
export function anchorWritable(workspace = {}) {
  const id =
    workspace?.anchor?.directory_reference_id ||
    workspace?.shared_data?.anchor_directory_reference_id ||
    '';
  if (!id) return false;
  const ref = (workspace.directory_references || []).find(entry => entry?.id === id);
  return ref?.access === 'write';
}

export function anchoredDeletionCopy(workspace = {}) {
  const anchor = anchorFolder(workspace);
  if (!anchor) return '';
  const sidecar = shortenWorkspacePath(workspace.sidecar_path, workspace);
  const path = shortenWorkspacePath(anchor.path, workspace);
  return `This removes Ori's notes, settings and agents for this workspace${sidecar ? ` from ${sidecar}` : ' from its separate workspace folder'}. Your folder${path ? ` ${path}` : ''} is not touched.`;
}
