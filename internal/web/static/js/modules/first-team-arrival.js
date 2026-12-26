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

// Start showing the map at confirmation. Only verified additions from this
// press enter the animation. Presentation never owns a setup or retry request.
export function beginBuild(hq, dialog, active) {
  const home = window.OriHomeCockpit;
  const map = window.OriWorkspaceMap;
  const transition = window.OriCreationTransition;
  const ids = [];
  let handle;
  const current = () =>
    active() && !document.hidden && home.getState().view === 'map' && map.canPresentHQCreation();
  // Rendering must never interrupt the creation receipt or its recovery slot.
  function queue(waiting) {
    try {
      map.queueBuildings(waiting);
    } catch {
      // The map may have unmounted while this batch was being saved.
    }
  }
  try {
    if (
      home &&
      map?.queueBuildings &&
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
        transition.showStatus(handle, {
          title: 'Setting up your map…',
          detail: 'Preparing your workspaces.'
        });
        stepAside(dialog);
      }
    }
  } catch {
    // Keep the ordinary review available if Home cannot present the map.
    if (handle) transition.release(handle);
    handle = null;
    restoreSheet(dialog);
  }

  return {
    added(id) {
      if (ids.includes(id)) return;
      ids.push(id);
      if (handle && transition.isCurrent(handle)) queue(ids);
    },
    async finish() {
      try {
        if (!ids.length || !home || !active()) return;
        await home.getState().inFlight;
        if (
          !active() ||
          !(await home.refreshQuietly()) ||
          !handle ||
          !transition.isCurrent(handle) ||
          !current()
        )
          return;
        const saved = home.getState().flattened;
        const steps = ids
          .map(id => saved.find(ws => ws.id === id))
          .filter(Boolean)
          .map(row => ({
            name: row.name,
            workspace_id: row.id,
            title: 'Building ' + row.name,
            detail: 'Adding a workspace to your map.'
          }));
        const placed = steps.map(step => step.workspace_id);
        const placing = () => transition.isCurrent(handle) && current();
        if (!placed.length || !(await map.placeAdditions(placed, placing)) || !placing()) return;
        transition.release(handle);
        await playEveryday({
          steps,
          version: crypto.randomUUID(),
          current,
          group: {
            title: `Building ${steps.length} workspaces`,
            detail:
              steps.length <= 3
                ? steps.map(row => row.name).join(' · ')
                : 'Adding your workspaces to the map.'
          },
          frame: () => {
            if (map.framePlaced([hq, ...placed]) < placed.length) return false;
            queue([]);
            return true;
          },
          start: row => map.playAssembly(row.workspace_id)
        });
      } catch {
        // A layout failure never undoes a confirmed workspace.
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

// A confirmed hire is already durable. The map is presentation only.
// Use the same queue, framing and playback controls as the everyday folders.
export async function walkTeam(hq, hires, active, dialog) {
  const home = window.OriHomeCockpit,
    map = window.OriWorkspaceMap;
  if (!home || !hires.length) return;
  const ids = hires.map(row => row.workspace_id);
  const current = () =>
    active() && !document.hidden && map?.canPresentHQCreation?.() && home.getState().view === 'map';
  const animate =
    map?.queueManagers &&
    !matchMedia('(prefers-reduced-motion: reduce)').matches &&
    !document.hidden;
  try {
    if (animate) map.queueManagers(ids);
    await home.getState().inFlight;
    if (
      !active() ||
      (dialog && !(await home.refreshQuietly())) ||
      !animate ||
      !active() ||
      !map.canPresentHQCreation()
    )
      return;
    const state = home.getState();
    const steps = hires.filter(step =>
      state.flattened.some(
        row => row.id === step.workspace_id && row.entry_agent_name === step.manager
      )
    );
    if (!steps.length || !state.flattened.some(row => row.id === hq)) return;
    home.setView('map', { pushUrl: false, transient: true });
    await home.getState().inFlight;
    const placed = steps.map(step => step.workspace_id);
    if (!current()) return;
    if (dialog && !(await map.placeAdditions(placed, current))) return;
    if (!current()) return;
    if (dialog) stepAside(dialog);
    const lanes = departureLanes(steps);
    await playEveryday({
      steps,
      version: crypto.randomUUID(),
      current,
      group: {
        title: `${steps.length} managers are on their way`,
        detail:
          steps.length <= 3
            ? steps.map(row => row.manager).join(' · ')
            : 'From HQ to their new workspaces.'
      },
      frame: () => map.framePlaced([hq, ...placed]) === placed.length + 1,
      start: row => walkFromHQ(hq, row, lanes.get(row))
    });
  } catch {
    // The receipt also covers unavailable layouts and interrupted playback.
  } finally {
    if (animate) map.queueManagers([]);
    restoreSheet(dialog);
  }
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
  if (hq && here() && (await mounted(hq, ws.id)) && here()) await walkTeam(hq, [saved.step], here);
  if (here()) location.replace(overview(ws, true));
}
