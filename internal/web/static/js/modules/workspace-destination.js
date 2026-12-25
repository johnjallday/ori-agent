import { workspaceRootURL } from './workspace-routes.js';
import { savedCreationReference } from './workspace-creation-operation.js';
import { savedGroupedCreationReference } from './grouped-creation-operation.js';

const isMusicBase = row =>
  row?.kind === 'managed_home' &&
  (row.provider?.plugin_id || row.plugin_id) === 'music-project-management' &&
  row.program_id === 'music-producer-assistant';

// Never infer membership in a Base from a title. A matching ordinary
// workspace is only a navigation suggestion, with no changes to its role.
export function destination(idea, hq, workspaces, catalog = {}) {
  const home = workspaces.find(ws => ws.id === hq);
  if (!hq || !home?.owner_user_id) throw new Error('Home changed. Reopen discovery.');
  const owned = workspaces.filter(
    ws =>
      ws.id !== hq &&
      ws.owner_user_id === home.owner_user_id &&
      !['missing', 'trashed'].includes(ws.status)
  );
  const music = idea.id === 'audio';
  const bases = music ? (catalog.group_templates || []).filter(isMusicBase) : [];
  const base = bases[0];
  const existing = music
    ? owned.filter(
        ws =>
          isMusicBase(ws.group_template) ||
          (base?.home?.state === 'exists' && ws.id === base.home.workspace_id)
      )
    : [];
  const same = owned.filter(
    ws =>
      ws.kind === 'workspace' &&
      ws.shape === 'managed' &&
      ws.name?.trim().toLowerCase() === idea.name.toLowerCase()
  );
  const matches = existing.length ? existing : same;
  if (matches.length > 1 || bases.length > 1 || base?.availability?.state === 'ambiguous')
    throw new Error('Several workspaces could match. Check your map before creating another.');
  if (matches.length) {
    const row = matches[0];
    if (!row.folder_slug) throw new Error('Check this workspace on your map first.');
    return { url: workspaceRootURL(row.folder_slug), name: row.name };
  }
  if (
    base?.home?.workspace_id ||
    (music && (catalog.catalog_unavailable || catalog.dependency_state_unavailable))
  )
    throw new Error('Couldn’t verify the Music Production Base. Check your map or retry.');
  return base?.availability?.state === 'creatable' && base.home?.state === 'absent' ? { base } : {};
}

async function read(url) {
  const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Couldn’t check your workspaces. Try again.');
  return res.json();
}

export async function checkDestination(idea, hq) {
  const [list, catalog] = await Promise.all([
    read('/api/workspaces'),
    idea.id === 'audio' ? read('/api/workspaces/group-templates') : undefined
  ]);
  if (
    !Array.isArray(list.workspaces) ||
    (idea.id === 'audio' && !Array.isArray(catalog?.group_templates))
  )
    throw new Error('Couldn’t check your workspaces. Try again.');
  return destination(idea, hq, list.workspaces, catalog);
}

export function reviewBase(base, invoker) {
  const manager = window.sessionManager;
  const modal = document.getElementById('addFolderModal');
  if (
    !manager?.showAddWorkspaceModal ||
    !window.GroupTemplateCreator ||
    !modal ||
    modal.classList.contains('show') ||
    modal.dataset.sourceSetupOwner ||
    savedCreationReference(localStorage) ||
    savedGroupedCreationReference(localStorage)
  )
    return false;
  // The backdrop fades in after show() returns. Use the cancellable event,
  // not the delayed CSS class, to tell whether the creator took the draft.
  let opening;
  const onShow = event => (opening = event);
  modal.addEventListener('show.bs.modal', onShow);
  try {
    manager.showAddWorkspaceModal({
      kind: 'group',
      entryPoint: 'workspace_discovery',
      invoker,
      initialGroupTemplate: { id: base.id, revision: base.revision }
    });
  } finally {
    modal.removeEventListener('show.bs.modal', onShow);
  }
  return Boolean(
    opening &&
    !opening.defaultPrevented &&
    manager.workspaceCreatorContext?.entryPoint === 'workspace_discovery'
  );
}
