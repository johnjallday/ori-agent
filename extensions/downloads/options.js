import { pair, parseCode, revoke, validPairing } from './bridge.js';

// Ori's page opens this one with a one-time code after the #. It leaves the
// address before anything else happens, and is kept only in the field.
const link = location.hash.slice(1);
if (link) history.replaceState(null, '', location.pathname);

const status = document.querySelector('[role=status]');
const form = document.querySelector('form');
const input = form.querySelector('input');
const asked = document.querySelector('#asked');
const disconnect = document.querySelector('#disconnect');
const NOT_WHOLE = 'That isn’t a whole pairing code. Get it again from Ori.';

// The code the link brought, until it is used or something else is typed.
let linked = null;
let attempt;

async function saved() {
  const { pairing } = await chrome.storage.local.get('pairing');
  return validPairing(pairing) ? pairing : null;
}

// Any page served from this Mac can open this one with a code of its own, so
// the port is named before the press, and so is the connection it would end.
function request(pairing) {
  if (!linked) return '';
  const ask = `Ori on port ${linked.port} asks to connect Chrome. Press Connect to Ori only if you started this there.`;
  if (!pairing) return ask;
  return pairing.port === linked.port
    ? `${ask} It replaces the connection Chrome already has with it.`
    : `${ask} It replaces Chrome’s connection to Ori on port ${pairing.port}.`;
}

async function show(message) {
  const pairing = await saved();
  disconnect.hidden = !pairing;
  asked.textContent = request(pairing);
  asked.hidden = !linked;
  status.textContent =
    message ||
    (pairing
      ? `Connected to Ori on port ${pairing.port}. Chrome tells Ori about a finished download only when Ori asks.`
      : linked
        ? 'Not connected yet.'
        : 'Not connected. Start in Ori: press Connect Chrome or Get pairing code, for example in the Downloads mailroom → When to help.');
}

async function connect(event) {
  event.preventDefault();
  attempt?.abort();
  const controller = (attempt = new AbortController());
  const code = parseCode(input.value);
  form.reset();
  linked = null;
  asked.hidden = true;
  if (!code) {
    attempt = null;
    return show(NOT_WHOLE);
  }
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
}

async function forget() {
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
}

// Inside a frame a press may not be the person's, so nothing is shown and
// nothing listens. The manifest's frame-ancestors has Chrome refuse it first.
if (window.top !== window) document.body.replaceChildren();
else {
  linked = parseCode(link);
  if (linked) input.value = link;
  form.onsubmit = connect;
  input.oninput = () => {
    // What is in the field is no longer what the link asked for.
    linked = null;
    asked.hidden = true;
  };
  disconnect.onclick = forget;
  // A link opened over this page is not taken: another page could swap the code
  // between the reading and the press. It leaves the address all the same.
  window.addEventListener('hashchange', () => {
    if (!location.hash) return;
    history.replaceState(null, '', location.pathname);
    if (!attempt) void show('This tab didn’t take the new code. Start again in Ori.');
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'pairing' in changes && !attempt) void show();
  });
  void show(link && !linked ? NOT_WHOLE : '');
}
