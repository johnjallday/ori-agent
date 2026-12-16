import { home, progress, remember, setup, refreshBuilding } from './personal-vault.js';

function finish(hq, deferred = false) {
  remember(hq, { deferred });
  window.PersonalAssistantHQCard?.finishWelcome();
  document.dispatchEvent(new CustomEvent('ori:personal-ready', { detail: { hq } }));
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
  if (control.matches('[data-private-defer]')) return finish(hq, true);
  setup(hq, () => finish(hq));
}
window.OriPrivateHome = { refreshBuilding };
document.addEventListener('click', event => {
  const control = event.target.closest(
    '[data-private-site],[data-private-start],[data-private-defer],[data-private-controls]'
  );
  if (control) void open(control);
});
window.addEventListener('focus', () => void refreshBuilding());
window.addEventListener('storage', event => {
  if (event.key?.startsWith('ori.private-home.')) void refreshBuilding();
});
window.addEventListener('ori:vault-locked', () => void refreshBuilding());
void refreshBuilding();
