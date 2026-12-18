import { sites } from './rules.js';
import { connect } from './bridge.js';

const status = document.querySelector('[role=status]');
const form = document.querySelector('form');
const checks = document.querySelectorAll('[type=checkbox]');
async function refresh() {
  const { origins } = await chrome.permissions.getAll();
  checks.forEach((box, i) => {
    box.checked = origins.includes(sites[i]);
  });
}
checks.forEach((box, i) => {
  box.onchange = async () => {
    const request = { origins: [sites[i]] };
    try {
      if (box.checked) await chrome.permissions.request(request);
      else await chrome.permissions.remove(request);
    } finally {
      await refresh();
    }
  };
});
chrome.permissions.onRemoved.addListener(refresh);
await refresh();
if ((await chrome.storage.local.get('pairing')).pairing)
  status.textContent = 'Connection saved. Check status in Ori.';
let attempt;
form.onsubmit = async event => {
  event.preventDefault();
  attempt?.abort();
  const controller = (attempt = new AbortController());
  const [port, key] = form.querySelector('input').value.trim().split('.');
  form.reset();
  if (![...checks].some(box => box.checked)) {
    status.textContent = 'Allow at least one site, then enter the code again.';
    return;
  }
  try {
    await connect({ port: Number(port), key }, controller.signal, null, pairing =>
      chrome.storage.local.set({ pairing })
    );
    if (controller.signal.aborted) return;
    status.textContent = 'Paired. Open a new documentation page to begin.';
  } catch {
    if (!controller.signal.aborted)
      status.textContent =
        'Could not pair. Unlock your Vault, check the extension version and get a new code in Ori.';
  }
};
form.querySelector('[type=button]').onclick = async () => {
  attempt?.abort();
  await chrome.storage.local.remove('pairing');
  status.textContent = 'Forgotten here. Disconnect in Ori to revoke the key.';
};
