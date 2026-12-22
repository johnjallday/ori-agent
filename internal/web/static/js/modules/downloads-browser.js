// Chrome in "When to help": getting Downloads for Ori into Chrome
// (downloads-chrome-folder.js), pairing it, whether it is connected and the
// name of the last download it reported. Only a name, never where it is.
// Nothing here reads, moves or announces a file, or changes when Ori helps:
// only "When the browser finishes", chosen above, lets a report bring up help.
import { chromeFolder } from './downloads-chrome-folder.js';

const BASE = '/api/downloads/browser';

/** The code as Downloads for Ori's options take it: this Ori's port and the code. */
export function pairingCode(code, where = globalThis.location) {
  const port = where?.port || (where?.protocol === 'https:' ? '443' : '80');
  return `${port}.${code}`;
}

function minutes(seconds) {
  const left = Math.max(1, Math.ceil((seconds || 0) / 60));
  return left === 1 ? 'a minute' : `${left} minutes`;
}

/**
 * What the section says and offers for a status. `code` is the one this page
 * asked for, if it is still the one waiting. Actions: pair, cancel, disconnect.
 * `load` shows how to get the extension into Chrome: 'first', before the code,
 * or 'after' a code that is already waiting for something to be pasted into.
 */
export function browserWords(status, code = '') {
  if (status === undefined) return { text: 'Checking Chrome…', actions: [] };
  if (!status) return { text: 'Chrome’s connection is unavailable.', actions: ['retry'] };
  const failure = {
    expired: 'The last pairing code expired before Chrome used it.',
    interrupted: 'Chrome began pairing and didn’t finish.'
  }[status.failure];
  if (status.pairing) {
    // A waiting code never hides a pairing that works, or the way to end it.
    const meanwhile = status.connected
      ? ' Chrome stays connected with its earlier pairing until it uses this code.'
      : '';
    const disconnect = status.connected ? ['disconnect'] : [];
    const load = status.connected ? undefined : 'after';
    if (code)
      return {
        load,
        text: `Paste this code into Downloads for Ori’s options within ${minutes(status.expires_in)}. It works once. Keep it private.${meanwhile}`,
        code,
        actions: ['cancel', ...disconnect]
      };
    return {
      load,
      text: `A pairing code is waiting in another Ori window. Get a new code to show one here.${meanwhile}`,
      actions: ['pair', 'cancel', ...disconnect]
    };
  }
  if (status.connected && !status.reachable)
    return {
      text: 'Chrome is paired with a Downloads folder Ori can’t reach now, so Ori turns its reports away.',
      detail:
        'Check access to Downloads on your Mac and the Downloads link. If Downloads was replaced or moved to this Mac, disconnect and pair again.',
      actions: ['disconnect', 'pair']
    };
  if (status.connected) {
    const last = status.last?.name;
    return {
      text: 'Chrome is connected.',
      last: last
        ? `Last download Chrome reported: ${last}`
        : 'Chrome hasn’t reported a download since Ori started.',
      detail: [
        failure && `${failure} Chrome stays connected with its earlier pairing.`,
        status.wants
          ? 'Ori offers help with each download Chrome finishes. It doesn’t read, move or send a file unless you ask.'
          : 'Ori turns Chrome’s reports away unless “When the browser finishes” is chosen. Then it offers help with each download Chrome finishes, with no folder monitoring.'
      ]
        .filter(Boolean)
        .join(' '),
      actions: ['disconnect', 'pair']
    };
  }
  if (!status.available)
    return {
      text: 'Chrome isn’t connected. Link Downloads to a workspace and check access on your Mac to pair it.',
      actions: []
    };
  return {
    text: failure ? `${failure} Get a new code to try again.` : 'Chrome isn’t connected.',
    detail:
      'Downloads for Ori is a small Chrome extension that tells Ori which download it just finished.',
    load: 'first',
    then: 'Then get a pairing code here and paste it into Downloads for Ori’s options: click its button in Chrome’s toolbar.',
    actions: ['pair']
  };
}

export async function browserRequest(path = '', fetcher = globalThis.fetch) {
  const response = await fetcher(
    BASE + path,
    path
      ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }
      : { cache: 'no-store' }
  );
  const answer = await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(answer?.message || answer?.error?.message || 'Couldn’t save that.');
    error.status = response.status;
    throw error;
  }
  return answer;
}

const LABELS = {
  pair: status => (status?.connected ? 'Pair again' : 'Get pairing code'),
  cancel: () => 'Cancel pairing',
  disconnect: () => 'Disconnect',
  retry: () => 'Try again'
};

/**
 * The Chrome section of When to help. It asks again while it is shown, more
 * often while a code waits, and stops once `current()` is false. `onChange`
 * hears when Chrome connects, disconnects or becomes reachable or not.
 */
export function chromeSection({ node, button, current, onChange }, request = browserRequest) {
  const box = node('section', '', 'dm-chrome');
  box.setAttribute('aria-labelledby', 'dm-chrome-title');
  const title = node('h3', 'Chrome');
  title.id = 'dm-chrome-title';
  const status = node('p', '', 'dm-chrome-status');
  status.setAttribute('role', 'status');
  const folder = chromeFolder({ node, button }, request);
  let answer;
  let code = '';
  let codeId = '';
  let said = '';
  let busy = false;
  let timer = 0;
  let shown = '';
  // A slower, older answer never replaces a newer one.
  let asked = 0;
  let answered = 0;

  // Redraws only what changed, and keeps the keyboard where it was.
  function draw() {
    const words = browserWords(answer, answer?.pairing ? code : '');
    const next = JSON.stringify([words, said, busy]);
    if (next === shown) return;
    shown = next;
    const focused = box.contains(document.activeElement) && document.activeElement.dataset.focus;
    status.textContent = said || words.text;
    const parts = [title, status];
    if (words.last) parts.push(node('p', words.last, 'dm-chrome-last'));
    if (words.code) {
      const field = node('div', '', 'dm-chrome-code');
      const input = node('input');
      input.readOnly = true;
      input.value = pairingCode(words.code);
      input.dataset.focus = 'code';
      input.setAttribute('aria-label', 'One-time pairing code');
      input.spellcheck = false;
      input.onfocus = () => input.select();
      const copy = button('Copy', async () => {
        input.select();
        try {
          await navigator.clipboard.writeText(input.value);
          said = 'Copied. Paste it into Downloads for Ori’s options.';
        } catch {
          said = 'Select the code and copy it.';
        }
        draw();
      });
      copy.dataset.focus = 'copy';
      field.append(input, copy);
      parts.push(field);
    }
    if (words.detail) parts.push(node('p', words.detail, 'dm-note'));
    if (words.load === 'first') parts.push(folder.box, node('p', words.then, 'dm-chrome-then'));
    if (words.actions.length) {
      const row = node('div', '', 'dm-tools dm-chrome-actions');
      for (const action of words.actions) {
        const press = button(LABELS[action](answer), () => act(action));
        press.disabled = busy;
        press.dataset.focus = action;
        if (action === 'pair' && !answer?.connected) press.className = 'dm-primary';
        row.append(press);
      }
      parts.push(row);
    }
    if (words.load === 'after')
      parts.push(
        node('p', 'If Downloads for Ori isn’t in Chrome yet:', 'dm-chrome-then'),
        folder.box
      );
    box.replaceChildren(...parts);
    if (focused) box.querySelector(`[data-focus="${focused}"]`)?.focus({ preventScroll: true });
  }

  async function ask(path) {
    const run = ++asked;
    const turn = folder.turn();
    const next = await request(path);
    if (run < answered) return false;
    answered = run;
    folder.set(next.folder, turn);
    // A code made in this window is shown only while it is the one waiting.
    if (path === '/pair') [code, codeId] = [next.code || '', next.code_id || ''];
    else if (path || !next.pairing || next.code_id !== codeId) code = '';
    if (!path && !same(next, answer)) said = '';
    const was = answer;
    answer = next;
    if (onChange && standing(next) !== standing(was)) onChange(next);
    return true;
  }

  async function act(action) {
    if (busy) return;
    busy = true;
    said = '';
    draw();
    try {
      await ask(action === 'retry' ? '' : '/' + action);
      if (action === 'disconnect')
        said = 'Disconnected. Chrome can’t report downloads until it is paired again.';
    } catch (error) {
      said = error.status ? error.message : 'Couldn’t reach Ori. Check that it is running.';
    } finally {
      busy = false;
    }
    if (current()) draw();
    schedule();
  }

  async function refresh() {
    if (!current()) return;
    if (!busy) {
      try {
        await ask('');
      } catch {
        if (answer === undefined) answer = null;
      }
      if (current()) draw();
    }
    schedule();
  }

  function schedule() {
    clearTimeout(timer);
    if (!current()) return;
    const delay = globalThis.document?.hidden ? 30000 : answer?.pairing ? 2000 : 5000;
    timer = setTimeout(() => void refresh(), delay);
  }

  draw();
  void refresh();
  return box;
}

// What the choice above depends on: whether Chrome can be heard, and is.
const standing = status =>
  JSON.stringify([!!status?.connected, !!status?.reachable, !!status?.wants]);

// Two answers that differ only in the seconds a code has left say the same.
// The code itself is only ever in the answer to the request that made it.
function same(a, b) {
  return JSON.stringify({ ...a, expires_in: 0 }) === JSON.stringify({ ...b, expires_in: 0 });
}
