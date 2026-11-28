// Search only the selected source. Tree rows are picker hints; navigation
// re-reads identities rather than trusting a label or a previous result.
import { createLibraryClient } from './library-setup.js';
import { resultLabel } from './music-map-finder.js';

export const typeNames = {
  names: 'All',
  contents: 'Files and notes',
  global: 'Notes and headings',
  files: 'Files',
  notes: 'Notes',
  members: 'Workspaces',
  projects: 'Projects'
};
export function resultTypes(workspace, files) {
  if (!workspace) return files ? ['names', 'global', 'files'] : ['names', 'global'];
  if (workspace.kind !== 'group') return ['notes', 'contents'];
  const home = workspace.group_template;
  return home?.kind === 'managed_home' &&
    home.program_id === 'music-producer-assistant' &&
    home.plugin_id === 'music-project-management'
    ? ['projects', 'members', 'notes', 'contents']
    : ['members', 'notes', 'contents'];
}
export async function findJSON(url, signal) {
  const res = await fetch(url, {
    signal,
    cache: 'no-store',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok)
    throw new Error(
      res.status === 404 ? 'This item is no longer available.' : 'Search unavailable. Try again.'
    );
  return res.json();
}
function list(value) {
  if (!Array.isArray(value)) throw new Error('Search unavailable. Try again.');
  return value;
}
export function descendants(nodes) {
  return nodes.flatMap(n => [n, ...descendants(n.children || [])]);
}
export async function readContexts(signal) {
  const data = await findJSON('/api/workspaces?tree=true', signal);
  return descendants(list(data.workspaces));
}
export async function readMembers(id, signal) {
  const group = (await readContexts(signal)).find(n => n.id === id && n.kind === 'group');
  if (!group) throw new Error('This group is no longer available.');
  return descendants(group.children || []);
}
export async function findPage({ workspace, type, text, stage, cursor }, signal) {
  if (type === 'projects') {
    const params = new URLSearchParams({ text, stage, folder_sections: '1' });
    if (cursor) params.set('cursor', cursor);
    const page = await createLibraryClient(workspace.id).request(`/projects?${params}`, {
      signal,
      cache: 'no-store'
    });
    return {
      rows: list(page.rows).map(item => ({
        item,
        label: item.name,
        meta: resultLabel(item),
        action: item.connection === 'connected' ? 'Show on map' : 'Preview'
      })),
      cursor: page.next_cursor,
      total: page.total
    };
  }
  if (type === 'members') {
    const nodes = await readMembers(workspace.id, signal);
    return {
      rows: nodes
        .filter(n => n.name.toLowerCase().includes(text.toLowerCase()))
        .map(item => ({ item, label: item.name, action: 'Show on map' }))
    };
  }
  if (type === 'notes') {
    const data = await findJSON(
      `/api/workspaces/${encodeURIComponent(workspace.id)}/notes?title=${encodeURIComponent(text)}`,
      signal
    );
    return {
      rows: list(data.notes).map(item => ({ item, label: item.name, action: 'Open note' }))
    };
  }
  if (workspace || type !== 'global') throw new Error('Unsupported search context.');
  const query = `?q=${encodeURIComponent(text)}`;
  const [notes, headings] = await Promise.allSettled([
    findJSON(`/api/notes/search${query}`, signal).then(data => list(data.notes)),
    findJSON(`/api/notes/search/headings${query}`, signal).then(data => list(data.headings))
  ]);
  return {
    rows: [
      ...(notes.value || []).map(item => ({
        item,
        label: item.name || 'Untitled',
        section: 'Notes',
        meta: item.workspace_name,
        snippet: item.snippets?.[0]
      })),
      ...(headings.value || []).map(item => ({
        item,
        label: item.text,
        section: 'Headings',
        meta: [item.note_name, item.workspace_name].filter(Boolean).join(' · '),
        heading: true,
        snippet: item.snippet
      }))
    ],
    warning: [
      notes.status === 'rejected' && 'Notes unavailable.',
      headings.status === 'rejected' && 'Headings unavailable.'
    ]
      .filter(Boolean)
      .join(' ')
  };
}
