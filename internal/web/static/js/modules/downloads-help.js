// What the server says about new downloads, shared by everything on the page:
// the notice, the Mailroom and the two signs that show a count. It asks about
// the notice only; it never lists Downloads or names a path.
const BASE = '/api/downloads/help';

export const ARRIVAL = 'arrival';
export const RETURN = 'return';
export const MANUAL = 'manual';

const AWAY_KEY = 'ori.downloads.away';
// Moving between two Ori tabs, or to another page of Ori, is not a return.
const AWAY_GAP = 1000;
// After a return, files that had just finished are ready within this time.
const SETTLING = 45000;

/** How long until the next question, for a page that is visible. */
export function askAgainIn(status, sinceReturn = Infinity) {
  if (!status?.available) return 60000;
  if (status.mode === ARRIVAL || status.notice || sinceReturn < SETTLING) return 5000;
  return 30000;
}

/**
 * Whether the page may list Downloads by itself. undefined: not known yet.
 * A status nobody could read allows nothing; where no workspace links the
 * person's own Downloads there is no choice to obey.
 */
export function listsByItself(status) {
  if (status === undefined) return undefined;
  if (!status) return false;
  return !status.available || status.mode === ARRIVAL;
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
  const now = () => Date.now();

  function publish(next) {
    const before = JSON.stringify(status);
    status = next;
    if (JSON.stringify(next) !== before) for (const listener of [...listeners]) listener(status);
  }
  async function request(path, body) {
    const run = ++asked;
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
    void refresh();
  }

  return {
    status: () => status,
    /** undefined until the first answer, then whether the page may list. */
    lists: () => listsByItself(status),
    refresh,
    subscribe(listener, { signal } = {}) {
      if (signal?.aborted) return () => {};
      listeners.add(listener);
      const stop = () => listeners.delete(listener);
      signal?.addEventListener('abort', stop, { once: true });
      if (status !== undefined) listener(status);
      return stop;
    },
    /** Leaves the files of the notice shown, or one file of it, in Downloads. */
    leave(notice, file) {
      if (!notice) return Promise.resolve(status);
      return act(
        '/leave',
        file ? { notice: notice.id, file } : { notice: notice.id, through: notice.through }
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
      win.addEventListener('blur', () => win.setTimeout(left, 0));
      win.addEventListener('pagehide', () => {
        if (!away()) away(now());
      });
      doc.addEventListener('visibilitychange', () => {
        if (doc.hidden) left();
        else back();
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
