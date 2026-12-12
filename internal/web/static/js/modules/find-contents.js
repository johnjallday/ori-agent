// Both Find's name results and workspace Files use Home Files' search model.
import {
  createFilesSearch,
  KIND_ORDER,
  kindLabel,
  mergedFiles,
  partlyIndexed,
  PAGE_SIZE
} from './home-files-search.js';
import { request as filenameIndex } from './search-desk.js';
import { workspacePageURL } from './workspace-routes.js';

const localKinds = ['notes', 'files'];
let capabilities;
function hasIndex() {
  capabilities ??= fetch('/api/find-capabilities', { cache: 'no-store' })
    .then(async res => {
      if (!res.ok) throw new Error('Filename search availability unknown.');
      return (await res.json()).indexed_filenames === true;
    })
    .catch(err => {
      capabilities = null;
      throw err;
    });
  return capabilities;
}

export function contentsSearch(workspace, local, onChange, filters = {}) {
  if (workspace && !workspace.id) throw new Error('Workspace unavailable.');
  return createFilesSearch({
    onChange,
    getScope: () => workspace && { workspaceId: workspace.id, kind: workspace.kind },
    getKinds: () => (workspace ? localKinds : null),
    indexSearch:
      local === false
        ? null
        : async ({ term, cursor }) => {
            if (local == null && !(await hasIndex())) return { hits: [], sources: [] };
            return filenameIndex('query', {
              ...(typeof filters === 'function' ? filters() : filters),
              term,
              cursor,
              limit: PAGE_SIZE,
              ...(workspace ? { workspace_id: workspace.id } : {})
            });
          }
  });
}

export function contentsGroups(snapshot, workspace) {
  return (workspace ? localKinds : KIND_ORDER).map(kind => {
    const part = snapshot.kinds[kind];
    const merged = kind === 'files' ? mergedFiles(snapshot) : null;
    return {
      kind,
      label: kindLabel(kind),
      items: merged ? merged.items.slice(0, snapshot.filesShown) : part.items,
      more: merged ? merged.more || merged.items.length > snapshot.filesShown : !!part.nextCursor,
      failed: part.moreFailed || (merged && snapshot.index.moreFailed)
    };
  });
}

export function contentsStatus(snapshot, groups) {
  if (snapshot.status === 'searching' || snapshot.index.status === 'loading')
    return { text: 'Searching…' };
  const warnings = [];
  if (snapshot.status === 'failed') warnings.push('Ori name search unavailable.');
  else
    for (const { kind, label } of groups) {
      const state = snapshot.kinds[kind].status;
      if (state !== 'ok')
        warnings.push(`${label} ${state === 'partial' ? 'only partly searched' : 'unavailable'}.`);
    }
  if (snapshot.index.status === 'unavailable') warnings.push('Searchable folders unavailable.');
  if (partlyIndexed(snapshot).length) warnings.push('Some folders are only partly searchable.');
  const count = groups.reduce((n, g) => n + g.items.length, 0);
  if (warnings.length) return { text: warnings.join(' '), incomplete: true };
  return count
    ? { text: `${count}${groups.some(g => g.more) ? '+' : ''} found` }
    : { text: 'No matching names.', miss: true };
}

export function takeFindArrival() {
  const el = document.getElementById('findFilesArrival');
  if (!el) return null;
  const { term, row, filters } = el.dataset;
  el.remove();
  if (filters) {
    try {
      return { term, row, filters: JSON.parse(filters) };
    } catch {
      return null;
    }
  }
  return { term, row };
}

// Never put terms or result keys (which can include filenames) in the URL,
// window.name or browser storage. The receiving page resolves a key only
// against the results of its own fresh search, not as a path or action token.
export function openFilesResults(workspace, term, row = '', filters = '') {
  const form = document.createElement('form');
  form.method = 'post';
  form.action = workspace
    ? workspacePageURL(workspace.folder_slug, [], { search: 'mode=files' })
    : '/?view=tree';
  for (const [name, value] of Object.entries({
    workspace: workspace?.id || '',
    term,
    row,
    ...(filters ? { filters } : {})
  })) {
    const input = document.createElement('input');
    input.type = 'hidden';
    input.name = name;
    input.value = value;
    form.append(input);
  }
  document.body.append(form);
  form.submit();
  form.remove();
}
