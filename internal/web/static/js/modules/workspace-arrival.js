import { playEveryday, walkFromHQ } from './everyday-map.js';
import { welcomeSheet } from './workspace-welcome.js';

function retryLayout() {
  const { dialog, content, form, back, confirm } = welcomeSheet('Your workspace is ready');
  content.textContent =
    'The position on Home Map is unconfirmed. Retry only the position or open Overview now.';
  back.textContent = 'Open Overview';
  confirm.disabled = false;
  confirm.textContent = 'Retry layout';
  form.onsubmit = event => {
    event.preventDefault();
    dialog.close('retry');
  };
  return new Promise(resolve =>
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'retry'), { once: true })
  );
}

// placeAdditions reads the shared layout before patching only missing pins.
// The presentation below has neither the creation draft nor a hire callback.
export async function placeConfirmed(map, id, current, retry = retryLayout) {
  while (current()) {
    try {
      if (await map.placeAdditions([id], current)) return true;
    } catch {
      /* The reply can be lost after saving the position. */
    }
    if (!current() || !(await retry())) break;
  }
  return false;
}

export async function showArrival(folder, agent) {
  const home = window.OriHomeCockpit;
  const map = window.OriWorkspaceMap;
  const status = home?.getState()?.hqStatus;
  const hq = status?.valid && status.workspace_id;
  const id = folder.id;
  if (
    !hq ||
    !map?.canPresentHQCreation?.() ||
    document.hidden ||
    window.OriCreationTransition?.blocksReveal() ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
    return;
  const current = () =>
    home.getState().view === 'map' && !document.hidden && map.canPresentHQCreation();
  try {
    home.setView('map', { pushUrl: false, transient: true });
    if (agent) map.queueManagers([id]);
    await home.getState().inFlight;
    if (!current() || !(await home.refreshQuietly())) return;
    const row = home.getState().flattened.find(item => item.id === id);
    if (!row || (agent && row.entry_agent_name !== agent.name)) return;
    if (!(await placeConfirmed(map, id, current))) return;
    const steps = [
      { workspace_id: id, title: `Building ${row.name}`, detail: 'Your new workspace on Home Map.' }
    ];
    if (agent)
      steps.push({
        workspace_id: id,
        manager: agent.name,
        character: agent.appearance?.character?.catalog_id,
        title: `${agent.name} is on the way`,
        detail: `From HQ to ${row.name} · Workspace manager`
      });
    await playEveryday({
      steps,
      version: id,
      current,
      frame: () => map.framePlaced([hq, id]) === 2,
      start: step => (step.manager ? walkFromHQ(hq, step) : map.playAssembly(id))
    });
  } finally {
    if (agent) map.queueManagers([]);
  }
}
