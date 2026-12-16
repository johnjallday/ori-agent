import { home, progress, remember, setup, refreshBuilding } from './personal-vault.js';

function finish(hq, deferred = false) {
  remember(hq, { deferred });
  window.PersonalAssistantHQCard?.finishWelcome();
  document.dispatchEvent(new CustomEvent('ori:personal-ready', { detail: { hq } }));
}
async function open(control) {
  const hq = control.dataset.privateSite || (await home());
  if (!hq) return;
  if (control.matches('[data-private-defer]')) return finish(hq, true);
  if (control.matches('[data-private-site]') && progress(hq).id) {
    window.location.href = '/vault';
    return;
  }
  setup(hq, () => finish(hq));
}
window.OriPrivateHome = { refreshBuilding };
document.addEventListener('click', event => {
  const control = event.target.closest(
    '[data-private-site],[data-private-start],[data-private-defer]'
  );
  if (control) void open(control);
});
window.addEventListener('focus', () => void refreshBuilding());
window.addEventListener('storage', () => void refreshBuilding());
void refreshBuilding();
