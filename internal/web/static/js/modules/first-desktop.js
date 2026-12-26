import { api } from './personal-vault.js';
import { workspaceRootURL } from './workspace-routes.js';

// A URL alone must never opt a person into a folder read. Keep only an
// expiring, one-use transition in this tab, not a path or a file selection.
const prefix = 'ori.firstSteps.screenshots.';
function put(key, value) {
  try {
    sessionStorage.setItem(prefix + key, JSON.stringify({ ...value, expires: Date.now() + 90000 }));
    return true;
  } catch {
    return false;
  }
}
export function takeTransition(key) {
  try {
    const raw = sessionStorage.getItem(prefix + key);
    sessionStorage.removeItem(prefix + key);
    const value = JSON.parse(raw);
    if (value?.hq && value.expires > Date.now()) return value;
  } catch {
    /* Unavailable tab storage cannot establish a handoff. */
  }
  return null;
}

export function desktopIdentity(ws) {
  const link = ws.shared_data?.anchor_directory_reference_id;
  if (!ws.id || !link || !ws.folder_slug || ws.shape !== 'anchored' || ws.root?.key !== 'desktop')
    return null;
  return { id: ws.id, link, manager: ws.quick_setup_manager_id || '' };
}

export async function startScreenshots(hq, ws, dialog) {
  const target = desktopIdentity(ws);
  if (!target || !put('open', { hq, ...target }))
    throw Error('Could not open the review. Open Desktop from your map.');
  const url = workspaceRootURL(ws.folder_slug, {
    search: '?mode=details',
    hash: '#first-screenshots'
  });
  dialog.close();
  try {
    const map = window.OriWorkspaceMap;
    if (
      !matchMedia('(prefers-reduced-motion: reduce)').matches &&
      !document.hidden &&
      map?.hasBuilding(ws.id)
    ) {
      window.OriHomeCockpit?.setView('map', { pushUrl: false, transient: true });
      if (map.reveal(ws.id, { frameFolder: true })) {
        const viewport = document.querySelector('#cockpitMap [data-ws-map-viewport]');
        await viewport?.animate(
          [{ transform: 'scale(1)' }, { transform: 'scale(1.65)', opacity: 0.35 }],
          { duration: 520, easing: 'ease-in' }
        ).finished;
      }
    }
  } catch {
    /* A remounted map can finish the handoff without animation. */
  }
  location.assign(url);
}

// Re-check the live receipt in the destination page. Neither a recycled
// folder slug nor a renamed manager can redirect an accepted review.
export async function arriveScreenshots(page, target) {
  const dir = page.directories.find(d => d.desktop && !d.missing && d.id === target.link);
  if (!dir || page.workspaceId !== target.id) return false;
  const [account, list, bench] = await Promise.all([
    api('/api/personal-assistant'),
    api('/api/workspaces'),
    import('./desktop-workbench.js')
  ]);
  const pa = account.personal_assistant;
  const owner = list.workspaces?.find(ws => ws.id === target.hq)?.owner_user_id;
  const ws = list.workspaces?.find(item => item.id === target.id);
  if (
    page._destroyed ||
    pa?.state !== 'active' ||
    pa.hq_workspace_id !== target.hq ||
    !owner ||
    ws?.owner_user_id !== owner ||
    ws.shape !== 'anchored' ||
    ws.shared_data?.anchor_directory_reference_id !== target.link ||
    (ws.quick_setup_manager_id || '') !== target.manager ||
    (target.manager && ws.quick_setup_ready_folder !== 'desktop') ||
    document.querySelector('dialog[open],.modal.show')
  )
    return false;
  const name = pa.display_name || 'my assistant';
  bench.openDesktopWorkbench({
    workspace: ws.id,
    dir,
    face: target.manager
      ? page.commanderFacePresentation?.(ws.entry_agent_name)?.markup?.('desktop-manager')
      : undefined,
    guided: {
      name,
      manager: target.manager ? ws.entry_agent_name : '',
      returnToHQ(totals) {
        if (put('return', { hq: target.hq, totals })) location.assign('/?view=map#first-steps');
        else location.assign('/?view=map');
      }
    },
    back: (_status, leave) => {
      page.reviewingScreenshots = false;
      leave?.();
    }
  });
  return true;
}
