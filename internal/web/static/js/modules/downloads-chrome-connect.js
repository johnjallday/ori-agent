// Connect Chrome: where Ori can see Downloads for Ori in this browser, one
// press asks for a one-time code and opens the extension's options with it.
// The person presses Connect to Ori there; nothing pairs without that. One
// piece any surface can show, with its own request for the code.

/** The extension's fixed address, from its manifest's key. */
export const EXTENSION = 'chrome-extension://cabmhlokdpnhppmbimdhdooepcfkibep';
const OPTIONS = `${EXTENSION}/options.html`;

/**
 * Said beside the steps, where Ori cannot see the extension. It cannot tell why.
 * What to do with Ori open in another browser is the surface's to add.
 */
export const RELOAD =
  'Already in Chrome? Ori can’t see it from this browser. After Ori updates the folder, press reload on Downloads for Ori on Chrome’s Extensions page, then come back here.';
/** The same, on a surface that gives a pairing code. */
export const UNSEEN = `${RELOAD} If Ori is open in another browser, use a pairing code.`;

/** Why the last code did not pair, by the status's `failure`. */
export const CODE_FAILED = {
  expired: 'The last pairing code expired before Chrome used it.',
  interrupted: 'Chrome began pairing and didn’t finish.'
};

/** The code as Downloads for Ori's options take it: this Ori's port and the code. */
export function pairingCode(code, where = globalThis.location) {
  const port = where?.port || (where?.protocol === 'https:' ? '443' : '80');
  return `${port}.${code}`;
}

export function minutes(seconds) {
  const left = Math.max(1, Math.ceil((seconds || 0) / 60));
  return left === 1 ? 'a minute' : `${left} minutes`;
}

/**
 * Whether Downloads for Ori 1.1.0 or newer is loaded in this browser: only then
 * may Ori's page load its options page. Nothing is sent to the extension.
 */
export async function extensionHere(fetcher = globalThis.fetch) {
  try {
    const signal = AbortSignal.timeout(3000);
    return (await fetcher(OPTIONS, { cache: 'no-store', credentials: 'omit', signal })).ok;
  } catch {
    return false;
  }
}

const openTab = url => void globalThis.open(url, '_blank', 'noopener');

/**
 * The piece. `said` is its line of text and `actions` its buttons, for the
 * surface to place. `request(path)` does '/pair' and '/cancel' and gives the
 * new status, with the code when it made one. `changed()` hears when what
 * `state()` says changed: `here` is undefined until the first look answers,
 * and `opened` is true while a code this piece opened the options with waits.
 * `set(status)` takes each status the surface reads. `label` is the button's
 * name on a surface whose code does more than pair.
 */
export function connectChrome(
  { node, button },
  request,
  changed = () => {},
  { look = extensionHere, open = openTab, label = 'Connect Chrome' } = {}
) {
  const said = node('p', '', 'dm-chrome-connect-said');
  said.setAttribute('role', 'status');
  const actions = node('span', '', 'dm-chrome-connect');
  const connect = button(label, () => void press());
  connect.dataset.focus = 'connect';
  const plain = connect.className;
  const again = button('Open it again', () => void reopen());
  again.dataset.focus = 'connect-again';
  const cancel = button('Cancel pairing', () => void stop());
  cancel.dataset.focus = 'connect-cancel';
  actions.append(connect, again, cancel);

  let here;
  let status = null;
  // The code the options were opened with, while it is the one waiting.
  let link = null;
  let problem = '';
  // Whether that was Ori not answering: the next answer ends it.
  let unanswered = false;
  let busy = false;
  let looking = null;

  const opened = () => !!link && here === true;

  function draw() {
    // Hiding a button drops the keyboard's place at once, so it is handed on.
    const held = globalThis.document?.activeElement;
    connect.hidden = opened();
    again.hidden = cancel.hidden = !opened();
    if (held?.hidden && [connect, again, cancel].includes(held))
      (opened() ? again : connect).focus({ preventScroll: true });
    connect.textContent = status?.connected ? 'Pair again' : label;
    connect.className = status?.connected ? plain : `${plain} dm-primary`.trim();
    const words =
      problem ||
      (opened()
        ? `Downloads for Ori opens in a new tab with the code in it. Press Connect to Ori there within ${minutes(status?.expires_in)}. If you don’t see that tab, open it again.`
        : '');
    if (said.textContent !== words) said.textContent = words;
    said.hidden = !words;
  }

  function redraw() {
    draw();
    changed();
  }

  // One look at a time. What was last seen stands until this one answers.
  function check() {
    looking ??= Promise.resolve(look()).then(seen => {
      looking = null;
      if (here !== seen) {
        here = seen;
        redraw();
      }
      return seen;
    });
    return looking;
  }

  // Not `disabled`, which would drop the keyboard's place.
  async function once(action) {
    if (busy) return;
    busy = true;
    problem = '';
    for (const item of [connect, again, cancel]) item.setAttribute('aria-disabled', 'true');
    try {
      await action();
    } catch (error) {
      unanswered = !error.status;
      problem = unanswered ? 'Couldn’t reach Ori. Check that it is running.' : error.message;
    } finally {
      busy = false;
      for (const item of [connect, again, cancel]) item.removeAttribute('aria-disabled');
    }
    redraw();
  }

  const press = () =>
    once(async () => {
      // With the extension gone no code is made and no tab opens.
      if (!(await check())) return;
      const next = await request('/pair');
      if (!next?.code) return;
      link = { url: `${OPTIONS}#${pairingCode(next.code)}`, id: next.code_id };
      status = next;
      open(link.url);
    });

  const reopen = () =>
    once(async () => {
      if ((await check()) && link) open(link.url);
    });

  const stop = () =>
    once(async () => {
      const next = await request('/cancel');
      if (!next) return;
      status = next;
      link = null;
    });

  draw();
  return {
    said,
    actions,
    check,
    state: () => ({ here, opened: opened() }),
    // For a surface that is opened again: why an earlier press failed is over.
    forget() {
      problem = '';
      draw();
    },
    set(next) {
      // Why the last press failed goes once something has changed since.
      if (
        unanswered ||
        !next?.pairing !== !status?.pairing ||
        !next?.connected !== !status?.connected
      )
        problem = '';
      status = next;
      if (link && (!next?.pairing || next.code_id !== link.id)) link = null;
      draw();
    }
  };
}
