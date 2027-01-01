import { home, progress, remember, setup, refreshBuilding, viewedVault } from './personal-vault.js';
import { takeTransition } from './first-desktop.js';

let pending;
function finish(hq, deferred = false) {
  remember(hq, { deferred });
  window.PersonalAssistantHQCard?.finishWelcome();
  continueWithAssistant(
    hq,
    deferred || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 840
  );
}

// Only the explicit Vault decision or a return from Desktop queues this.
// Wait for Home without interrupting new input, another route or another HQ.
function continueWithAssistant(hq, delay, result) {
  pending?.abort();
  const controller = new AbortController();
  pending = controller;
  const { signal } = controller;
  const cancel = () => controller.abort();
  const until = Date.now() + delay + 12000;
  const address = location.href;
  let timer;
  signal.addEventListener('abort', () => clearTimeout(timer));
  for (const event of ['pagehide', 'popstate', 'hashchange', 'pointerdown', 'keydown']) {
    window.addEventListener(event, cancel, { signal, once: true });
  }
  function ready() {
    if (signal.aborted) return;
    const panel = window.PersonalAssistantPanel;
    const pa = panel?._state?.personalAssistant;
    if (
      Date.now() >= until ||
      location.href !== address ||
      (pa?.hq_workspace_id && pa.hq_workspace_id !== hq) ||
      panel?._state?.draft ||
      document.getElementById('personalAssistantInput')?.value ||
      document.querySelector('.pv-sheet[open], #personalHQInterviewWizard')
    )
      return cancel();
    if (
      document.hidden ||
      pa?.state !== 'active' ||
      pa.hq_workspace_id !== hq ||
      panel.conversationLocked?.() ||
      document.querySelector('.modal.show, dialog[open]')
    ) {
      timer = setTimeout(ready, 180);
      return;
    }
    cancel();
    void launch(hq, result, true);
  }
  void import('./first-activity.js')
    .then(() => {
      if (!signal.aborted) timer = setTimeout(ready, delay);
    })
    .catch(cancel);
}
async function launch(hq, result, automatic = false) {
  pending?.abort();
  const { firstActivity } = await import('./first-activity.js');
  return firstActivity(hq, { result, automatic });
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
    const state = progress(hq);
    const initial = !settings && hq && !state.id && !state.step && !state.deferred;
    controls(
      hq,
      settings ? document.getElementById('privacyOverview') : null,
      initial ? () => finish(hq) : null
    );
    return;
  }
  if (!hq) return;
  if (control.matches('[data-home-categories]')) {
    pending?.abort();
    const { openCategories } = await import('./home-categories.js');
    return openCategories(hq);
  }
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
const categories = document.querySelector('[data-home-categories]');
if (resume) {
  document.addEventListener('personal-assistant:status', event => {
    resume.hidden = event.detail?.personalAssistant?.state !== 'active';
    if (categories) categories.hidden = resume.hidden;
  });
  void home()
    .then(hq => {
      resume.hidden = !hq;
      if (categories) categories.hidden = !hq;
    })
    .catch(() => {});
}
if (location.hash === '#first-steps' && resume) {
  const saved = takeTransition('return');
  history.replaceState(null, '', location.pathname + location.search);
  if (saved) continueWithAssistant(saved.hq, 0, saved.totals);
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
    '[data-private-site],[data-private-start],[data-private-defer],[data-private-controls],[data-first-activity],[data-home-categories]'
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
