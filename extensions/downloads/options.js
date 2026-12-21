import { pair, parseCode, revoke, validPairing } from './bridge.js';

const status = document.querySelector('[role=status]');
const form = document.querySelector('form');
const input = form.querySelector('input');
const disconnect = document.querySelector('#disconnect');

async function saved() {
  const { pairing } = await chrome.storage.local.get('pairing');
  return validPairing(pairing) ? pairing : null;
}

async function show(message) {
  const pairing = await saved();
  disconnect.hidden = !pairing;
  status.textContent =
    message ||
    (pairing
      ? `Connected to Ori on port ${pairing.port}. Chrome tells Ori about a finished download only when Ori asks.`
      : 'Not connected. Get a pairing code in Ori: open the Downloads mailroom, then When to help.');
}

let attempt;
form.onsubmit = async event => {
  event.preventDefault();
  attempt?.abort();
  const controller = (attempt = new AbortController());
  const code = parseCode(input.value);
  form.reset();
  if (!code) return show('That isn’t a whole pairing code. Copy it again from Ori.');
  const before = await saved();
  status.textContent = 'Connecting…';
  try {
    await pair(code, controller.signal, pairing => chrome.storage.local.set({ pairing }));
    if (!controller.signal.aborted)
      await show('Connected. Ori shows the last download Chrome finished.');
  } catch {
    // Never keep a key Ori did not confirm it kept.
    if (before) await chrome.storage.local.set({ pairing: before });
    else await chrome.storage.local.remove('pairing');
    if (!controller.signal.aborted)
      await show(
        'Couldn’t pair. A code works once, within five minutes. Check that Ori is running and get a new code.'
      );
  } finally {
    if (attempt === controller) attempt = null;
  }
};

disconnect.onclick = async () => {
  attempt?.abort();
  const pairing = await saved();
  // Forget the key here first, so no new download can use it.
  await chrome.storage.local.remove('pairing');
  const confirmed = pairing ? await revoke(pairing).catch(() => false) : false;
  await show(
    confirmed
      ? 'Disconnected here and in Ori.'
      : 'Disconnected here. Ori didn’t answer, so press Disconnect in Ori’s Downloads mailroom too.'
  );
};

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'pairing' in changes && !attempt) void show();
});
void show();
