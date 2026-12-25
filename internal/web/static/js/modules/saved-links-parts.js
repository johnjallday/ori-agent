// What Saved and My Places share: how a value is checked and shown, how a
// change is sent, and a searchable list whose rows keep a draft. Every saved
// value is written as text. Nothing here contacts a saved address.

const PAGE = 50;
const TIMEOUT = 15000;

export const LINKS = '/api/saved-links';
export const PLACES = '/api/saved-places';

export const REFUSED =
  'Ori can’t keep this link. Use a full public http or https address without a password, key or sign-in code. Nothing was saved.';

const FAILURES = {
  unsafe_address: REFUSED,
  session_changed:
    'Ori has changed. Copy any notes before you reload Home and reconnect. Nothing was saved.',
  invalid: 'Something here is too long or can’t be saved as text. Nothing was saved.',
  limit: 'Saved is full. Nothing was saved. Remove something you no longer need first.',
  owner_unavailable: 'Ori can’t tell whose Saved this is right now. Nothing was changed.',
  not_found: 'This link is no longer in Saved.',
  place_not_found: 'This place is no longer in My Places.'
};

/** What to say when a change did not go through. */
export function failureText(code, unconfirmed) {
  return FAILURES[code] || unconfirmed;
}

const LIMITS = { url: 8000, title: 200, area: 100, note: 4000, collection: 60 };
const LABELS = {
  url: 'link',
  title: 'name',
  area: 'area',
  note: 'note',
  collection: 'collection name'
};

/**
 * Says which value is over Ori's limit, or ''. A field never cuts what is
 * pasted: a shortened link would be saved as a different, broken address.
 */
export function tooLong(values, labels = LABELS) {
  for (const [key, value] of Object.entries(values)) {
    const size = key === 'url' ? new TextEncoder().encode(value).length : [...value.trim()].length;
    if (size > LIMITS[key]) {
      return `This ${labels[key] || LABELS[key]} is too long: ${size} characters, and Ori keeps up to ${LIMITS[key]}. Nothing was saved.`;
    }
  }
  return '';
}

/** The host this browser would contact, or '' if it would not use the address. */
export function browserHost(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : '';
  } catch {
    return '';
  }
}

/** Open is offered only when Ori and this browser agree on the destination. */
export function canOpen(item) {
  return item.openable === true && item.host !== '' && browserHost(item.url) === item.host;
}

export const fold = text => String(text).normalize('NFKC').toLowerCase();

/** Every word of the query appears somewhere in the texts. */
export function hasWords(texts, query) {
  const text = fold(texts.join('\n'));
  return fold(query)
    .split(/\s+/)
    .every(word => text.includes(word));
}

/** Every word of the query appears in the item, and it is in the collection. */
export function matchesSaved(item, query, collectionId = '') {
  if (collectionId && !item.collections.some(c => c.id === collectionId)) return false;
  return hasWords(
    [item.title, item.note, item.url, item.host, ...item.collections.map(c => c.name)],
    query
  );
}

/** The collections in use, by name. */
export function collectionsIn(items) {
  const byId = new Map(items.flatMap(item => item.collections).map(c => [c.id, c]));
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function inCollection(item, name) {
  return item.collections.some(c => fold(c.name) === fold(name.trim()));
}

export const linkName = item => item.title || item.host || 'Saved link';

export async function send(method, path, body, stop) {
  const limit = AbortSignal.timeout(TIMEOUT);
  try {
    // The extension binds this Home to a single running Ori. Keep this
    // precondition even for a draft set aside and saved after a restart.
    const session = globalThis.document?.getElementById?.('savedLinksModal')?.dataset?.oriSession;
    const headers = method === 'GET' ? {} : { 'Content-Type': 'application/json' };
    if (session) headers['X-Ori-Saved-Session'] = session;
    const response = await fetch(path, {
      method,
      cache: 'no-store',
      headers,
      redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: stop ? AbortSignal.any([limit, stop]) : limit
    });
    const reply = response.status === 204 ? {} : await response.json();
    return { ok: response.ok, code: reply.error || '', ...reply };
  } catch {
    return { ok: false, code: 'unconfirmed' };
  }
}

// ---- elements ----

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(text, onClick, kind = 'quiet') {
  const node = el('button', `modern-btn modern-btn-${kind} modern-btn-sm`, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

/**
 * A button whose press takes a while. It stays in focus while it works, and a
 * double click or a held key is one press.
 */
export function steadyButton(text, press, kind) {
  let busy = false;
  const node = button(
    text,
    async event => {
      if (busy || event.detail > 1) return;
      busy = true;
      node.setAttribute('aria-disabled', 'true');
      try {
        await press(node);
      } finally {
        busy = false;
        node.removeAttribute('aria-disabled');
      }
    },
    kind
  );
  // Held down, the keys that press it do so once. Others still move and scroll.
  node.addEventListener('keydown', event => {
    if (event.repeat && ['Enter', ' '].includes(event.key)) event.preventDefault();
  });
  return node;
}

// A field someone typed, shown in its own direction so it cannot reorder the
// words around it.
export function literal(tag, className, text) {
  const node = el(tag, className, text);
  node.dir = 'auto';
  return node;
}

export function field(label, input, value = '', optional = false) {
  const wrap = el('label', 'saved-links-field');
  input.classList.add('modern-input');
  input.value = value;
  const name = el('span', 'cockpit-capture-label', label);
  if (optional) name.append(' ', el('span', 'cockpit-capture-optional', '(optional)'));
  wrap.append(name, input);
  return wrap;
}

export function say(node, text, problem = false) {
  node.textContent = text;
  node.dataset.kind = problem ? 'error' : '';
}

export function statusLine() {
  const node = el('p', 'cockpit-capture-status');
  node.setAttribute('role', 'status');
  return node;
}

let hints = 0;

/** A line that says what a press does, for that press to be described by. */
export function hintLine(text) {
  const hint = el('span', 'saved-links-hint', text);
  hint.id = `saved-links-hint-${++hints}`;
  return hint;
}

/** A press that hands something to the browser, in a new tab. */
export function handoff(label, href, hint) {
  const link = el('a', 'modern-btn modern-btn-secondary modern-btn-sm', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.setAttribute('aria-describedby', hint.id);
  return link;
}

export const openHint = () =>
  hintLine('Only Open hands the link to your browser. The site may ask you to sign in.');

export function openLink(item, hint, label = 'Open') {
  return canOpen(item)
    ? handoff(label, `${LINKS}/${encodeURIComponent(item.id)}/open`, hint)
    : el('span', 'saved-links-hint', 'Ori won’t open this address because it isn’t safe.');
}

export function address(item) {
  const node = el('p', 'saved-links-address');
  if (item.host) node.append(el('strong', '', item.host), ' ');
  node.append(literal('span', '', item.url));
  return node;
}

/** The collections of a link or place, each with a way out of it. */
export function chips(collections, takeOut) {
  const group = el('ul', 'saved-links-chips');
  group.setAttribute('aria-label', 'Collections');
  collections.forEach(collection => {
    const chip = el('li');
    const out = button('×', async () => {
      out.disabled = true;
      if (!(await takeOut(collection))) out.disabled = false;
    });
    out.setAttribute('aria-label', `Take out of ${collection.name}`);
    chip.append(literal('span', '', collection.name), out);
    group.append(chip);
  });
  return group;
}

/**
 * One small form inside a row. It stays, with what was typed, until the change
 * is confirmed or cancelled. `submit` returns the problem to show, or ''.
 * `more` are buttons beside its own, and `back` is the word for leaving it.
 */
export function rowForm(
  row,
  { heading, controls, submit, label, focus, cancel, more = [], back: leave = 'Cancel' }
) {
  row.busy = true;
  const node = el('form', 'saved-links-form');
  node.noValidate = true;
  const message = statusLine();
  const go = el('button', 'modern-btn modern-btn-primary modern-btn-sm', label);
  go.type = 'submit';
  const back = button(leave, cancel);
  const actions = el('div', 'saved-links-actions');
  actions.append(go, ...more, back);
  node.append(...controls, message, actions);
  // Any press in the form, not only its own Save, sends one request at a time.
  const run = async work => {
    if (go.disabled) return;
    const inputs = [...node.querySelectorAll('input, textarea, select, button')].filter(
      input => !input.disabled
    );
    inputs.forEach(input => (input.disabled = true));
    let problem;
    try {
      problem = await work();
    } catch (error) {
      // Whatever went wrong, the form and what was typed must stay usable.
      console.error('Saved form failed', error);
      problem = 'Something went wrong here. What you typed is still here. Try again.';
    }
    if (!problem) return;
    inputs.forEach(input => (input.disabled = false));
    say(message, problem, true);
    (focus || go).focus({ preventScroll: true });
  };
  node.addEventListener('submit', event => {
    event.preventDefault();
    void run(submit);
  });
  const name = literal('h3', 'saved-links-title', heading);
  name.tabIndex = -1; // so a save can be pointed out while its form is open
  row.node.replaceChildren(name, node);
  (focus || go).focus({ preventScroll: true });
  return { run, message };
}

const NO_FILTER = { on: () => false, matches: () => true, clear() {}, fit() {} };

/**
 * A searchable list in one pane. `all` returns what is loaded, or null before
 * the first load; `show` draws one row, and is called again only when what it
 * shows has changed and nobody is typing in it. `drew` runs after every draw.
 * `narrow` is one more filter beside the search and the collection, if there is
 * one: it shares their count, their no-match state and Clear.
 */
export function createShelf(
  pane,
  { itemClass, all, matches: matchesText, show, count, title, drew, narrow = NO_FILTER }
) {
  const find = selector => pane.querySelector(selector);
  const list = find('[data-list]');
  const search = find('[data-search]');
  const filter = find('[data-filter]');
  const status = find('[data-library-status]');
  const rows = new Map();
  let failed = false;
  let shown = PAGE;
  let pointed = ''; // an item being pointed out, drawn however far down it is
  let onScreen = [];

  const matches = (item, collection) =>
    narrow.matches(item) && matchesText(item, search.value, collection);
  const clear = () => {
    search.value = '';
    filter.value = '';
    narrow.clear();
  };

  function rowFor(item) {
    let row = rows.get(item.id);
    if (!row) {
      row = { node: el('li', `saved-links-item ${itemClass}`), busy: false, item: null };
      rows.set(item.id, row);
    }
    // A draft in this row keeps the revision it was started from, so saving it
    // over someone else's change is refused rather than silent.
    if (!row.busy && JSON.stringify(row.item) !== JSON.stringify(item)) {
      row.item = item;
      show(row);
    }
    return row;
  }

  function render(loadFailed = failed) {
    failed = loadFailed;
    const loaded = all();
    const items = loaded || [];
    const collections = collectionsIn(items);
    const chosen = collections.some(c => c.id === filter.value) ? filter.value : '';
    filter.replaceChildren(
      new Option('All collections', ''),
      ...collections.map(c => new Option(c.name, c.id))
    );
    filter.value = chosen;
    filter.hidden = collections.length === 0;

    narrow.fit(items);

    const matching = items.filter(item => matches(item, chosen));
    shown = Math.max(shown, matching.findIndex(item => item.id === pointed) + 1);
    // A row someone is typing in stays, whatever the search now says, and even
    // when the item was removed in another window.
    const ids = new Set(items.map(item => item.id));
    const orphans = [];
    for (const [id, row] of rows) {
      if (ids.has(id)) continue;
      if (row.busy) orphans.push(row.item);
      else rows.delete(id);
    }
    const page = new Set(matching.slice(0, shown));
    onScreen = items.filter(item => rows.get(item.id)?.busy || page.has(item));
    const visible = [...orphans, ...onScreen];
    const nodes = visible.map(item => rowFor(item).node);
    if (nodes.length !== list.children.length || nodes.some((n, i) => n !== list.children[i])) {
      const focused = document.activeElement;
      list.replaceChildren(...nodes);
      if (list.contains(focused)) focused.focus({ preventScroll: true });
    }

    find('[data-failed]').hidden = !failed;
    find('[data-empty]').hidden = failed || !loaded || items.length > 0;
    find('[data-no-match]').hidden = items.length === 0 || visible.length > 0;
    find('[data-filters]').hidden = items.length === 0;
    find('[data-more]').hidden = matching.length <= shown;
    drew?.();
  }

  /** Ends a row's form and shows the item as it is now. */
  function settle(row, focus = '') {
    const latest = all()?.find(item => item.id === row.item.id);
    if (latest) row.item = latest;
    show(row, focus);
    render();
    if (!latest) title.focus({ preventScroll: true });
  }

  const heading = id => rows.get(id)?.node.querySelector('h3');

  /**
   * Clears the search and points one item out. `loading` may bring it in. With
   * `gently` a search or filter that shows the item stays.
   */
  async function reveal(id, text, loading, gently = false) {
    const item = gently && all()?.find(other => other.id === id);
    if (!item || !matches(item, filter.value)) clear();
    shown = PAGE;
    pointed = id;
    render();
    say(status, text);
    (heading(id) || title).focus();
    await loading;
    // The first load brought the item in. Go to it unless focus has moved on.
    if (document.activeElement === title) heading(id)?.focus();
  }

  const refilter = () => {
    shown = PAGE;
    pointed = '';
    say(status, '');
    render();
    const found = (all() || []).filter(item => matches(item, filter.value)).length;
    if (search.value.trim() || filter.value || narrow.on()) say(status, count(found));
  };
  // The line above the list is about the last change. The next press ends it.
  list.addEventListener('click', () => say(status, ''), true);
  search.addEventListener('input', refilter);
  filter.addEventListener('change', refilter);
  find('[data-clear]').addEventListener('click', () => {
    clear();
    render();
    search.focus();
  });
  find('[data-more]').addEventListener('click', () => {
    const next = shown;
    shown += PAGE;
    render();
    list.children[next]?.querySelector('h3')?.focus();
  });

  /** Focus after a row has gone: the next one, or the dialog's title. */
  function focusBeside(row) {
    const next = row.node.nextElementSibling || row.node.previousElementSibling;
    return () => (next?.querySelector('h3') || title).focus({ preventScroll: true });
  }

  /**
   * Called before a change that can move a row. The answer is called after it:
   * the row is brought into view if the person is still on it, with `back()`
   * for a control that was drawn again. When the row now lies past what is
   * drawn, or is gone, focus goes beside where it was, and `away` says why.
   */
  function moving(row) {
    const held = row.node.contains(document.activeElement);
    const beside = focusBeside(row);
    pointed = '';
    return (back, away) => {
      const lost = held && (!document.activeElement || document.activeElement === document.body);
      if (!list.contains(row.node)) {
        if (lost) beside();
        if (away) say(status, away);
        return;
      }
      if (lost) back();
      if (held) row.node.scrollIntoView({ block: 'nearest' });
    };
  }

  return {
    rows,
    search,
    status,
    /** The items drawn now, in order: after the search, the filter and Show more. */
    drawn: () => onScreen,
    render,
    refilter,
    settle,
    reveal,
    focusBeside,
    moving
  };
}
