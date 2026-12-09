// The explicit Home mission link is consumed once. Merely visiting HQ or My
// Notes never starts setup. No selection, folder path or draft enters a URL.
import { stationLink } from './workspace-station-link.js';

export function notesMissionDestination(status) {
  if (!status) return '/my-notes';
  if (!status.valid) return '/?quest=build-hq';
  return stationLink(status.workspace?.folder_slug, 'notes-setup') || '/my-notes';
}
if (
  typeof window !== 'undefined' &&
  window.location.pathname === '/' &&
  new URLSearchParams(window.location.search).get('quest') === 'second-brain'
) {
  void followMission().catch(() => window.location.replace('/my-notes'));
}

async function followMission() {
  const response = await fetch('/api/personal-assistant/second-brain?view=connection', {
    cache: 'no-store'
  });
  const view = response.ok ? (await response.json()).second_brain : null;
  if (['connected', 'missing'].includes(view?.status)) {
    // This link also serves the capture mission for an existing notebook.
    const drawer = window.PersonalAssistantSecondBrain;
    if (
      drawer &&
      window.PersonalAssistantPanel?.open?.(document.getElementById('personalAssistantLauncher'), {
        focus: false
      })
    ) {
      window.history.replaceState(window.history.state, '', '/');
      await drawer.openManage();
    } else window.location.replace('/my-notes');
    return;
  }
  const hq = await fetch('/api/personal-hq/status', { cache: 'no-store' });
  window.location.replace(notesMissionDestination(hq.ok ? (await hq.json()).status : null));
}
