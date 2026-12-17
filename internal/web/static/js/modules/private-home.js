import { home, progress, remember, setup, refreshBuilding, viewedVault } from './personal-vault.js';

function finish(hq, deferred = false) {
  remember(hq, { deferred });
  window.PersonalAssistantHQCard?.finishWelcome();
  // Let the assembled building settle before presenting the optional interview.
  const delay = deferred || matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 840;
  setTimeout(() => void launch(hq), delay);
}
async function launch(hq) {
  const { firstActivity } = await import('./first-activity.js');
  return firstActivity(hq);
}
async function open(control) {
  const hq = control.dataset.privateSite || (await home().catch(() => ''));
  if (
    control.matches('[data-private-controls]') ||
    (control.matches('[data-private-site]') && progress(hq).id)
  ) {
    const { controls } = await import('./private-controls.js');
    controls(hq);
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
    return viewedVault(vaults, requested, requested ? '' : (await this.selection())?.id);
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
if (location.hash === '#private-recap' && resume) {
  history.replaceState(null, '', location.pathname + location.search);
  void home().then(async hq => {
    if (hq) {
      const { recap } = await import('./first-activity.js');
      await recap(hq);
    }
  });
}
if (location.hash === '#privacy-controls' && document.querySelector('[data-private-controls]'))
  void open(document.querySelector('[data-private-controls]'));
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
