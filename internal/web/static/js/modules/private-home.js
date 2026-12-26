import { home, progress, remember, setup, refreshBuilding, viewedVault } from './personal-vault.js';

function finish(hq, deferred = false) {
  remember(hq, { deferred });
  window.PersonalAssistantHQCard?.finishWelcome();
  // First steps owns the welcome. Folder setup is available from Organize my files.
  const delay = deferred || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 840;
  setTimeout(() => {
    const panel = window.PersonalAssistantPanel;
    const pa = panel?._state?.personalAssistant;
    if (pa?.state !== 'active' || pa.hq_workspace_id !== hq) return;
    if (
      document.hidden ||
      document.querySelector('.modal.show, dialog[open]') ||
      panel.conversationLocked?.() ||
      panel._state.draft ||
      document.getElementById('personalAssistantInput')?.value
    )
      return;
    void launch(hq);
  }, delay);
}
async function launch(hq) {
  const { firstActivity } = await import('./first-activity.js');
  return firstActivity(hq);
}
async function open(control) {
  const settings = control.matches('[data-private-controls]');
  if (settings && location.hash !== '#privacy-controls') {
    history.pushState({ privacyControls: true }, '', '#privacy-controls');
  }
  const hq = control.dataset.privateSite || (await home().catch(() => ''));
  if (settings || control.matches('[data-private-site]')) {
    const { controls } = await import('./private-controls.js');
    if (settings && location.hash !== '#privacy-controls') return;
    controls(hq, settings ? document.getElementById('privacyOverview') : null);
    return;
  }
  if (!hq) return;
  if (control.matches('[data-first-activity]')) return launch(hq);
  if (control.matches('[data-private-defer]')) return finish(hq, true);
  if (progress(hq).step === 'private') return launch(hq);
  setup(hq, () => finish(hq));
}
window.OriPrivateHome = {
  refreshBuilding,
  async viewed(vaults, requested) {
    const hq = requested ? '' : await home();
    return viewedVault(vaults, requested, hq && progress(hq).id);
  },
  selection: async () => {
    const hq = await home().catch(() => '');
    return hq ? progress(hq) : null;
  }
};
const resume = document.querySelector('[data-first-activity]');
if (resume) {
  document.addEventListener('personal-assistant:status', event => {
    resume.hidden = event.detail?.personalAssistant?.state !== 'active';
  });
  void home()
    .then(hq => {
      resume.hidden = !hq;
    })
    .catch(() => {});
}
if (location.hash === '#manager-arrival' && resume) {
  void home()
    .then(async hq => {
      const { resumeArrival } = await import('./first-team-arrival.js');
      await resumeArrival(hq);
    })
    .catch(() => {
      /* Home remains usable if a handoff expires. */
    });
}
if (location.hash === '#private-recap' && resume) {
  history.replaceState(null, '', location.pathname + location.search);
  void home().then(async hq => {
    if (hq) {
      const { recap } = await import('./first-activity.js');
      await recap(hq);
    }
  });
}
const settingsControl = document.querySelector('[data-private-controls]');
if (settingsControl) {
  const route = () => {
    if (location.hash === '#privacy-controls') void open(settingsControl);
    else {
      document.getElementById('privacyOverview')?.dispatchEvent(new Event('close'));
    }
  };
  window.addEventListener('hashchange', route);
  route();
}
document.addEventListener('click', event => {
  const control = event.target.closest(
    '[data-private-site],[data-private-start],[data-private-defer],[data-private-controls],[data-first-activity]'
  );
  if (control) void open(control);
});
window.addEventListener('focus', () => void refreshBuilding());
window.addEventListener('storage', event => {
  if (event.key?.startsWith('ori.private-home.')) {
    void refreshBuilding();
    window.dispatchEvent(new Event('ori:vault-default'));
  }
});
window.addEventListener('ori:vault-locked', () => void refreshBuilding());
void refreshBuilding();
