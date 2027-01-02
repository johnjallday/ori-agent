import { flattenWorkspaceTree, isBase } from './workspace-map-snapshot.js';
import { workspaceRootURL } from './workspace-routes.js';

export async function categoryRequest(hq, action, data, signal) {
  const response = await fetch('/api/personal-assistant/home-categories', {
    method: 'POST',
    cache: 'no-store',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hq, action, ...data })
  });
  const result = await response.json().catch(() => null);
  // A shelf read or rejected card can prune a saved finding while rechecking
  // a project. Refresh Places without closing the active Ideas card.
  if (
    action === 'ideas' &&
    (result?.findings_changed || (data?.idea?.id && (data.idea.decision || !response.ok)))
  )
    document.dispatchEvent(new CustomEvent('category-ideas:changed', { detail: { hq } }));
  if (!response.ok || !result)
    throw Error(
      result?.error?.message ||
        result?.message ||
        result?.error ||
        'Couldn’t check Categories. Reopen to try again.'
    );
  if (
    [
      'scan',
      'scan-discover',
      'share',
      'apply',
      'add-categories',
      'edit',
      'look-start',
      'look-dismiss',
      'look-forget'
    ].includes(action) ||
    (action === 'look-open' && result.look_revision !== data.revision)
  ) {
    invalidateIdeas();
    document.dispatchEvent(new CustomEvent('home-categories:changed', { detail: { hq } }));
  }
  return result;
}

export const personalHQ = row => row?.designation === 'personal_hq' || row?.is_personal_hq === true;

// Use only the visible, already loaded tree. A path match is a navigation
// hint, never authority to inspect a folder, link a workspace or share data.
export function relatedWorkspaces(tree, hq, members) {
  const rows = flattenWorkspaceTree(tree);
  const owner = rows.find(row => row.id === hq && personalHQ(row))?.owner_user_id;
  if (!owner) return [];
  const paths = new Set(members.map(f => f.path).filter(Boolean));
  const matches = new Map();
  for (const row of rows) {
    if (
      !row.id ||
      personalHQ(row) ||
      row.owner_user_id !== owner ||
      (row.status && row.status !== 'active') ||
      !row.folder_slug?.trim()
    )
      continue;
    const linked =
      Array.isArray(row.directory_references) &&
      row.directory_references.some(
        ref =>
          ref &&
          !ref.purpose &&
          !ref.attached_file_stamp &&
          (!ref.workspace_id || ref.workspace_id === row.id) &&
          paths.has(ref.path)
      );
    const imported = row.shape === 'imported' && paths.has(row.shared_data?.folder_import?.path);
    if (linked || imported) {
      matches.set(row.id, {
        id: row.id,
        name: row.name || row.folder_slug,
        url: workspaceRootURL(row.folder_slug, { search: isBase(row) ? 'mode=details' : '' })
      });
    }
  }
  return [...matches.values()];
}

// Drop late reads on identity changes. Only the open sheet needs the full
// review. Other tabs can pick up changes when they become visible again.
export function categoryPlaces(update) {
  let treeHQ;
  let assistant = window.PersonalAssistantPanel?._state?.personalAssistant;
  let hq;
  let pending;
  async function load() {
    pending?.abort();
    if (!hq) return;
    pending = new AbortController();
    const { signal } = pending;
    try {
      const { categories } = await categoryRequest(hq, 'navigation', {}, signal);
      if (!signal.aborted) update(hq, categories);
    } catch {
      if (!signal.aborted) update(hq, []);
    }
  }
  function sync(replaced = false) {
    const next =
      !assistant || (assistant.state === 'active' && assistant.hq_workspace_id === treeHQ)
        ? treeHQ
        : undefined;
    if (next === hq && !replaced) return;
    hq = next;
    update(hq, []);
    void load();
  }
  document.addEventListener('personal-assistant:status', event => {
    const previousID = assistant?.assistant_id;
    assistant = event.detail?.personalAssistant || {};
    sync(previousID !== assistant.assistant_id);
  });
  const changed = event => {
    if (event.detail?.hq === hq) void load();
  };
  document.addEventListener('home-categories:changed', changed);
  document.addEventListener('category-ideas:changed', changed);
  ideasChannel()?.addEventListener('message', () => {
    if (!document.hidden) void load();
  });
  window.addEventListener('pagehide', () => {
    pending?.abort();
    update(hq, []);
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void load();
  });
  return tree => {
    treeHQ = tree?.find(personalHQ)?.id;
    sync();
  };
}

let channel;
export function ideasChannel() {
  if (typeof window === 'undefined' || !window.BroadcastChannel) return null;
  channel ??= new BroadcastChannel('ori.ideas.changed');
  return channel;
}

export function invalidateIdeas() {
  ideasChannel()?.postMessage(true);
}
