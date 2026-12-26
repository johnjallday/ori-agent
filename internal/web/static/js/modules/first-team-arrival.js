import { departureLanes, playEveryday, walkFromHQ } from './everyday-map.js';
import { workspaceRootURL } from './workspace-routes.js';

export function overview(ws, meet = false) {
  return workspaceRootURL(ws.folder_slug, {
    search: '?mode=details',
    hash: meet ? '#meet-manager' : ''
  });
}

// A non-modal, hidden sheet keeps its owner and draft alive without the
// backdrop or focus trap swallowing the map's playback controls.
function stepAside(dialog) {
  dialog.dataset.presenting = '';
  dialog.close();
  dialog.show();
}

function restoreSheet(dialog) {
  if (!dialog?.open || !dialog.hasAttribute('data-presenting')) return;
  dialog.close();
  delete dialog.dataset.presenting;
  if (!document.querySelector('dialog[open], .modal.show')) dialog.showModal();
}

// The map owns only the presentation. Each press keeps its creation or hire
// receipts even if Home goes away, the view changes or placement fails.
function presentMap(hq, dialog, active, queueTiles) {
  const home = window.OriHomeCockpit;
  const map = window.OriWorkspaceMap;
  const transition = window.OriCreationTransition;
  let handle;
  const current = () =>
    active() && !document.hidden && home.getState().view === 'map' && map.canPresentHQCreation();
  const presenting = () => handle && transition.isCurrent(handle) && current();
  try {
    if (
      active() &&
      home &&
      queueTiles &&
      map.canPresentHQCreation?.() &&
      transition &&
      !transition.blocksReveal() &&
      !document.hidden &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      home.setView('map', { pushUrl: false, transient: true });
      handle = transition.enter({ owner: 'first-steps', token: crypto.randomUUID() });
      if (handle) {
        transition.dispatch(handle);
        if (dialog) stepAside(dialog);
      }
    }
  } catch {
    if (handle) transition.release(handle);
    handle = null;
    restoreSheet(dialog);
  }

  function queue(ids) {
    try {
      if (handle && (!ids.length || transition.isCurrent(handle))) queueTiles(ids);
    } catch {
      // A remount during a save must not interrupt its recovery slot.
    }
  }

  return {
    queue,
    progress(title, detail) {
      try {
        if (presenting()) transition.showStatus(handle, { title, detail });
      } catch {
        // A hidden map must not stop an approved setup.
      }
    },
    async finish(confirmed, scene) {
      try {
        if (!home || !active()) return;
        await home.getState().inFlight;
        if (!active() || (dialog && !(await home.refreshQuietly())) || !presenting()) return;
        const saved = new Map(home.getState().flattened.map(ws => [ws.id, ws]));
        const steps = confirmed(saved).filter(row => {
          // A changed or collapsed group has no visible destination. Other
          // verified buildings can still assemble or receive their managers.
          const ws = saved.get(row.workspace_id);
          return ws && !ws.parent_id && (ws.kind !== 'group' || map.hasBuilding(ws.id));
        });
        if (!steps.length) return;
        const ids = steps.map(step => step.workspace_id);
        if (dialog && !(await map.placeAdditions(ids, presenting))) return;
        if (!presenting()) return;
        transition.release(handle);
        await playEveryday({
          steps,
          version: crypto.randomUUID(),
          current,
          ...scene(steps, [hq, ...ids])
        });
      } catch {
        // Return to the verified results even if the map could not play.
      } finally {
        if (handle) {
          transition.release(handle);
          queue([]);
          restoreSheet(dialog);
        }
      }
    }
  };
}

export function beginBuild(hq, dialog, active) {
  const map = window.OriWorkspaceMap;
  const view = presentMap(hq, dialog, active, map?.queueBuildings);
  const ids = [];
  view.progress('Setting up your map…', 'Preparing your workspaces.');
  return {
    progress: view.progress,
    added(id) {
      if (ids.includes(id)) return;
      ids.push(id);
      view.queue(ids);
    },
    finish: () =>
      view.finish(
        saved =>
          ids
            .map(id => saved.get(id))
            .filter(Boolean)
            .map(row => ({
              name: row.name,
              workspace_id: row.id,
              title: 'Building ' + row.name,
              detail: 'Adding a workspace to your map.'
            })),
        (steps, places) => ({
          group: {
            title: `Building ${steps.length} workspaces`,
            detail:
              steps.length <= 3
                ? steps.map(row => row.name).join(' · ')
                : 'Adding your workspaces to the map.'
          },
          frame: () => {
            if (map.framePlaced(places) < steps.length) return false;
            view.queue([]);
            return true;
          },
          start: row => map.playAssembly(row.workspace_id),
          completed: () =>
            steps.length === 1
              ? steps[0].name + ' is ready'
              : `${steps.length} workspaces are ready`
        })
      )
  };
}

// Keep the portraits out of their seats while the hires are being saved.
// Only managers confirmed both by this press and by Home leave HQ.
export function beginHiring(hq, dialog, active, ids) {
  const map = window.OriWorkspaceMap;
  const view = presentMap(hq, dialog, active, map?.queueManagers);
  view.queue(ids);
  return {
    progress: view.progress,
    finish: hires =>
      view.finish(
        saved =>
          hires.filter(step => saved.get(step.workspace_id)?.entry_agent_name === step.manager),
        (steps, places) => {
          const lanes = departureLanes(steps);
          return {
            group: {
              title: `${steps.length} managers are on their way`,
              detail:
                steps.length <= 3
                  ? steps.map(row => row.manager).join(' · ')
                  : 'From HQ to their new workspaces.'
            },
            frame: () => map.framePlaced(places) === places.length,
            start: row => walkFromHQ(hq, row, lanes.get(row)),
            completed: () => {
              view.queue([]);
              return steps.length === 1
                ? steps[0].manager + ' has arrived'
                : `${steps.length} managers have arrived`;
            }
          };
        }
      )
  };
}

export function arrival(ws, agent, role) {
  return {
    workspace_id: ws.id,
    manager: agent.name,
    character: agent.appearance?.character?.catalog_id || role.character,
    title: agent.name + ' · ' + role.role,
    detail: 'Hi, I’m ' + agent.name + '. ' + role.pitch
  };
}

// A deferred hire starts in Overview. Hand off to the actual Home map once,
// then derive the return route from the current workspace, never from storage.
const arrivalKey = 'ori.firstSteps.arrival.v1';
export function afterSoloHire(ws, reference, agent, role) {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    try {
      sessionStorage.setItem(
        arrivalKey,
        JSON.stringify({
          id: ws.id,
          ...reference,
          step: arrival(ws, agent, role),
          until: Date.now() + 30000
        })
      );
      location.replace('/?view=map#manager-arrival');
      return;
    } catch {
      /* sessionStorage is optional */
    }
  }
  location.replace(overview(ws, true));
}

// Home loads the workspace tree, HQ and map layout independently. Wait for
// real endpoints on a cold start, without tying a hire to map availability.
function mounted(hq, id) {
  const map = document.getElementById('cockpitMap');
  if (!map) return false;
  return new Promise(resolve => {
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => finish(false), 6000);
    function finish(ready) {
      clearTimeout(timer);
      observer.disconnect();
      resolve(ready);
    }
    function check() {
      if (
        [hq, id].every(key =>
          map.querySelector('.ws-map-tile[data-ws-id="' + CSS.escape(key) + '"] .ws-map-struct')
        )
      )
        finish(true);
    }
    observer.observe(map, { childList: true, subtree: true });
    check();
  });
}

export async function resumeArrival(hq) {
  const here = () =>
    location.hash === '#manager-arrival' && !document.querySelector('dialog[open], .modal.show');
  const saved = JSON.parse(sessionStorage.getItem(arrivalKey) || 'null');
  sessionStorage.removeItem(arrivalKey);
  if (!here() || !saved || saved.until < Date.now() || saved.id !== saved.step.workspace_id) return;
  const response = await fetch('/api/workspaces/' + encodeURIComponent(saved.id), {
    cache: 'no-store'
  });
  const ws = response.ok && (await response.json());
  if (
    !ws ||
    ws.id !== saved.id ||
    !ws.folder_slug ||
    ['trashed', 'missing'].includes(ws.status) ||
    ws.shared_data?.workspace_creation_operation_id !== saved.operation ||
    ws.shared_data?.workspace_creation_operation_digest !== saved.digest ||
    (ws.entry_agent_name || ws.shared_data?.entry_agent_name) !== saved.step.manager
  )
    return;
  await window.CharacterCatalog?.load().catch(() => {});
  if (hq && here() && (await mounted(hq, ws.id)) && here())
    await beginHiring(hq, null, here, [ws.id]).finish([saved.step]);
  if (here()) location.replace(overview(ws, true));
}
