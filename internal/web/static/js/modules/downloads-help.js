// What the server says about new downloads, shared by everything on the page:
// the notice, the Mailroom and the two signs that show a count. It asks about
// the notice only; it never lists Downloads or names a path.
const BASE = '/api/downloads/help';

export const ARRIVAL = 'arrival';
// Only what a paired Chrome reports it finished. Nothing watches or lists.
export const BROWSER = 'browser';
export const RETURN = 'return';
export const MANUAL = 'manual';

/**
 * Why help when the browser finishes waits, or '' when it does not: Chrome is
 * not paired ("disconnected"), or paired with a Downloads Ori can't reach now.
 */
export function browserPaused(status) {
  if (status?.mode !== BROWSER || !status.available || status.browser === 'ready') return '';
  return status.browser === 'disconnected' ? 'disconnected' : 'unreachable';
}

const AWAY_KEY = 'ori.downloads.away';
// Moving between two Ori tabs, or to another page of Ori, is not a return.
const AWAY_GAP = 1000;
// After a return, files that had just finished are ready within this time.
const SETTLING = 45000;

/** How long until the next question, for a page that is visible. */
export function askAgainIn(status, sinceReturn = Infinity) {
  if (status?.starting) return 2000;
  if (!status?.available) return 60000;
  if (status.mode === ARRIVAL || status.notice || sinceReturn < SETTLING) return 5000;
  if (status.mode === BROWSER && status.browser === 'ready') return 5000;
  return 30000;
}

/**
 * Whether the page may list Downloads by itself. undefined: not known yet, also
 * while Ori starts. A status nobody could read allows nothing. A choice holds
 * while its folder cannot be reached; with no choice there is none to obey.
 */
export function listsByItself(status) {
  if (status === undefined || status?.starting) return undefined;
  if (!status) return false;
  return (status.mode || ARRIVAL) === ARRIVAL;
}

/**
 * Whether opening this page is the person coming back to Ori. Following a link
 * inside Ori, going back or reloading is not.
 */
export function opensOri({ type = 'navigate', referrer = '', origin = '' } = {}) {
  return type === 'navigate' && !(origin && String(referrer).startsWith(origin + '/'));
}

export function createDownloadsHelp(win = globalThis.window, doc = globalThis.document) {
  const listeners = new Set();
  let status;
  let asked = 0;
  let answered = 0;
  let refused = false;
  let timer = 0;
  let started = false;
  let returnedAt = -Infinity;
  let cameBack = false;
  let memory = '';
  let channel = null;
  // A page that was left asks nothing, so another tab may have chosen since.
  // Its own answer is old until one asked for after that comes back.
  let stale = false;
  let leaves = 0;
  let renewing = null;
  const now = () => Date.now();

  function publish(next) {
    const before = JSON.stringify(status);
    status = next;
    if (JSON.stringify(next) !== before) for (const listener of [...listeners]) listener(status);
  }
  async function request(path, body) {
    const run = ++asked;
    const since = leaves;
    const response = await win.fetch(
      BASE + path,
      body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
          }
        : { cache: 'no-store' }
    );
    const answer = await response.json().catch(() => null);
    if (!response.ok) {
      const error = new Error(answer?.message || 'Couldn’t save that. Try again.');
      error.status = response.status;
      throw error;
    }
    // A slower, older answer never replaces a newer one.
    if (run > answered) {
      answered = run;
      if (since === leaves) stale = false;
      publish(answer);
    }
    return answer;
  }
  function schedule() {
    win.clearTimeout(timer);
    if (!started || refused || doc.hidden) return;
    timer = win.setTimeout(() => void refresh(), askAgainIn(status, now() - returnedAt));
  }
  async function refresh() {
    if (refused) return status;
    try {
      await request('');
    } catch (error) {
      // Only a page on this Mac is answered. Do not keep asking from another.
      if (error.status === 403) refused = true;
      if (refused || status === undefined) publish(null);
    }
    if (cameBack && status) {
      cameBack = false;
      if (status.mode === RETURN) await returned();
    }
    schedule();
    return status;
  }
  // One question for everything on the page that woke up with it.
  function renew() {
    if (renewing) return renewing;
    const run = refresh().finally(() => {
      if (renewing === run) renewing = null;
    });
    return (renewing = run);
  }
  function wentAway() {
    leaves++;
    stale = true;
    renewing = null;
  }
  async function act(path, body) {
    const answer = await request(path, body);
    channel?.postMessage('changed');
    schedule();
    return answer;
  }
  async function returned() {
    returnedAt = now();
    await act('/return', {}).catch(() => {});
  }

  // One place for every Ori tab of this browser to say the person left.
  function away(value) {
    try {
      if (value === undefined) return Number(win.localStorage.getItem(AWAY_KEY)) || 0;
      if (value) win.localStorage.setItem(AWAY_KEY, String(value));
      else win.localStorage.removeItem(AWAY_KEY);
    } catch {
      if (value === undefined) return Number(memory) || 0;
      memory = value ? String(value) : '';
    }
    return 0;
  }
  function left() {
    // Focus inside a frame of this page also blurs the window.
    if ((doc.hidden || !doc.hasFocus()) && !away()) away(now());
  }
  function back() {
    if (doc.hidden) return;
    const since = away();
    away(0);
    if (since && now() - since > AWAY_GAP) cameBack = true;
    void renew();
  }
  // Two tabs do not hear in order that one was left and the other opened. The
  // one being looked at knows the person is here.
  function stillHere(event) {
    if (event.key === AWAY_KEY && event.newValue && !doc.hidden && doc.hasFocus()) away(0);
  }

  return {
    status: () => status,
    /** undefined until the first answer, then whether the page may list. */
    lists: () => listsByItself(status),
    /** Whether a read nobody asked for may happen now, asking first if unsure. */
    async mayList() {
      if (stale) await renew();
      return !stale && listsByItself(status) === true;
    },
    refresh,
    subscribe(listener, { signal } = {}) {
      if (signal?.aborted) return () => {};
      listeners.add(listener);
      const stop = () => listeners.delete(listener);
      signal?.addEventListener('abort', stop, { once: true });
      if (status !== undefined) listener(status);
      return stop;
    },
    /** Leaves the notice as it was shown, or just the files given by their keys. */
    leave(notice, files) {
      if (!notice) return Promise.resolve(status);
      return act(
        '/leave',
        files ? { notice: notice.id, files } : { notice: notice.id, through: notice.through }
      );
    },
    choose: mode => act('/mode', { mode }),
    start() {
      if (started || !win || !doc) return;
      started = true;
      if (typeof win.BroadcastChannel === 'function') {
        channel = new win.BroadcastChannel('ori-downloads-help');
        channel.onmessage = () => {
          if (!doc.hidden) void refresh();
        };
      }
      win.addEventListener('focus', back);
      win.addEventListener('storage', stillHere);
      win.addEventListener('blur', () => {
        wentAway();
        win.setTimeout(left, 0);
      });
      win.addEventListener('pagehide', () => {
        if (!away()) away(now());
      });
      doc.addEventListener('visibilitychange', () => {
        if (doc.hidden) {
          wentAway();
          left();
        } else back();
        schedule();
      });
      const since = away();
      const entry = win.performance?.getEntriesByType?.('navigation')?.[0];
      if (!doc.hidden) {
        away(0);
        cameBack =
          opensOri({
            type: entry?.type,
            referrer: doc.referrer,
            origin: win.location?.origin
          }) &&
          (!since || now() - since > AWAY_GAP);
        void refresh();
      }
    }
  };
}

export const downloadsHelp = createDownloadsHelp();
