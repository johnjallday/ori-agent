// Save to Ori and Saved, on Home. Links live in Ori's own records. This module
// never contacts a saved address, puts nothing in browser storage or a query
// string, and writes every saved value as text. Search runs over the loaded
// list, here in the page.

const API = '/api/saved-links';
const PAGE = 50;
const TIMEOUT = 15000;

const REFUSED =
  'Ori can’t keep this link. Use a full public http or https address without a password, key or sign-in code. Nothing was saved.';

const FAILURES = {
  unsafe_address: REFUSED,
  invalid: 'Something here is too long or can’t be saved as text. Nothing was saved.',
  limit: 'Saved is full. Nothing was saved. Remove something you no longer need first.',
  owner_unavailable: 'Ori can’t tell whose Saved this is right now. Nothing was changed.',
  not_found: 'This link is no longer in Saved.'
};

/** What to say when a change did not go through. */
export function failureText(code, unconfirmed) {
  return FAILURES[code] || unconfirmed;
}

const LIMITS = { url: 8000, title: 200, note: 4000, collection: 60 };
const LABELS = { url: 'link', title: 'name', note: 'note', collection: 'collection name' };

/**
 * Says which value is over Ori's limit, or ''. A field never cuts what is
 * pasted: a shortened link would be saved as a different, broken address.
 */
export function tooLong(values) {
  for (const [key, value] of Object.entries(values)) {
    const size = key === 'url' ? new TextEncoder().encode(value).length : [...value.trim()].length;
    if (size > LIMITS[key]) {
      return `This ${LABELS[key]} is too long: ${size} characters, and Ori keeps up to ${LIMITS[key]}. Nothing was saved.`;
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

const fold = text => String(text).normalize('NFKC').toLowerCase();

/** Every word of the query appears in the item, and it is in the collection. */
export function matchesSaved(item, query, collectionId = '') {
  if (collectionId && !item.collections.some(c => c.id === collectionId)) return false;
  const text = fold(
    [item.title, item.note, item.url, item.host, ...item.collections.map(c => c.name)].join('\n')
  );
  return fold(query)
    .split(/\s+/)
    .every(word => text.includes(word));
}

/** The collections in use, by name. */
export function collectionsIn(items) {
  const byId = new Map(items.flatMap(item => item.collections).map(c => [c.id, c]));
  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function inCollection(item, name) {
  return item.collections.some(c => fold(c.name) === fold(name.trim()));
}

async function send(method, path = '', body) {
  try {
    const response = await fetch(API + path, {
      method,
      cache: 'no-store',
      headers: method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT)
    });
    const reply = response.status === 204 ? {} : await response.json();
    return { ok: response.ok, code: reply.error || '', ...reply };
  } catch {
    return { ok: false, code: 'unconfirmed' };
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(text, onClick, kind = 'quiet') {
  const node = el('button', `modern-btn modern-btn-${kind} modern-btn-sm`, text);
  node.type = 'button';
  node.addEventListener('click', onClick);
  return node;
}

// A field someone typed, shown in its own direction so it cannot reorder the
// words around it.
function literal(tag, className, text) {
  const node = el(tag, className, text);
  node.dir = 'auto';
  return node;
}

function bindSavedLinks(modal) {
  document.body.append(modal);
  const find = selector => modal.querySelector(selector);
  const form = find('#savedLinksForm');
  const fields = {
    url: find('#savedLinksUrl'),
    title: find('#savedLinksName'),
    note: find('#savedLinksNote'),
    collection: find('#savedLinksCollection')
  };
  const status = find('#savedLinksStatus');
  const libraryStatus = find('[data-library-status]');
  const list = find('[data-list]');
  const search = find('[data-search]');
  const filter = find('[data-filter]');
  const triggers = document.querySelectorAll('[data-saved-links]');

  let items = null; // null until the first load succeeds
  let failed = false;
  let loads = 0;
  let shown = PAGE;
  let pinned = ''; // an item being pointed out, drawn however far down it is
  let saving = false;
  let existing = null;
  let opener = null;
  const rows = new Map();

  // ---- panes ----

  function showPane(name) {
    modal
      .querySelectorAll('[data-pane]')
      .forEach(node => (node.hidden = node.dataset.pane !== name));
    modal
      .querySelectorAll('[data-pane-button]')
      .forEach(node => node.setAttribute('aria-pressed', String(node.dataset.paneButton === name)));
    find('#savedLinksTitle').textContent = name === 'save' ? 'Save to Ori' : 'Saved';
    // Saving needs the list too, to suggest the collections already in use.
    return load();
  }

  function focusPane() {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    const field = find('[data-pane="save"]').hidden ? search : fields.url;
    // On a touch screen the keyboard would cover the dialog before it is read.
    const target = coarse || !field.offsetParent ? find('#savedLinksTitle') : field;
    target.focus({ preventScroll: true });
  }

  // ---- the library ----

  async function load() {
    const turn = ++loads;
    const loading = 'Loading…';
    if (!items) say(libraryStatus, loading);
    const reply = await send('GET');
    if (libraryStatus.textContent === loading) say(libraryStatus, '');
    if (turn !== loads) return;
    failed = !reply.ok;
    if (reply.ok) items = reply.items;
    render();
  }

  // A confirmed change replaces the one item and outdates any load under way.
  function put(item) {
    loads++;
    items = items && items.map(old => (old.id === item.id ? item : old));
    render();
  }

  function drop(id) {
    loads++;
    items = items && items.filter(item => item.id !== id);
    if (rows.has(id)) rows.get(id).busy = false;
    render();
  }

  function render() {
    const all = items || [];
    const collections = collectionsIn(all);
    const chosen = collections.some(c => c.id === filter.value) ? filter.value : '';
    filter.replaceChildren(
      new Option('All collections', ''),
      ...collections.map(c => new Option(c.name, c.id))
    );
    filter.value = chosen;
    filter.hidden = collections.length === 0;
    find('#savedLinksCollections').replaceChildren(...collections.map(c => new Option(c.name)));

    const matching = all.filter(item => matchesSaved(item, search.value, chosen));
    shown = Math.max(shown, matching.findIndex(item => item.id === pinned) + 1);
    // A row someone is typing in stays, whatever the search now says, and even
    // when the item was removed in another window.
    const ids = new Set(all.map(item => item.id));
    const orphans = [];
    for (const [id, row] of rows) {
      if (ids.has(id)) continue;
      if (row.busy) orphans.push(row.item);
      else rows.delete(id);
    }
    const page = new Set(matching.slice(0, shown));
    const visible = [...orphans, ...all.filter(item => rows.get(item.id)?.busy || page.has(item))];
    const nodes = visible.map(item => rowFor(item).node);
    if (nodes.length !== list.children.length || nodes.some((n, i) => n !== list.children[i])) {
      const focused = document.activeElement;
      list.replaceChildren(...nodes);
      if (list.contains(focused)) focused.focus({ preventScroll: true });
    }

    find('[data-failed]').hidden = !failed;
    find('[data-empty]').hidden = failed || !items || all.length > 0;
    find('[data-no-match]').hidden = all.length === 0 || visible.length > 0;
    find('[data-filters]').hidden = all.length === 0;
    find('[data-more]').hidden = matching.length <= shown;
  }

  function rowFor(item) {
    let row = rows.get(item.id);
    if (!row) {
      row = { node: el('li', 'saved-links-item'), busy: false, item: null };
      rows.set(item.id, row);
    }
    // A draft in this row keeps the revision it was started from, so saving it
    // over someone else's change is refused rather than silent.
    if (!row.busy && JSON.stringify(row.item) !== JSON.stringify(item)) {
      row.item = item;
      showItem(row);
    }
    return row;
  }

  function showItem(row, focus = '') {
    const { item } = row;
    row.busy = false;
    const title = literal('h3', 'saved-links-title', item.title || item.host || 'Saved link');
    title.tabIndex = -1;
    const message = el('p', 'cockpit-capture-status');
    message.setAttribute('role', 'status');
    row.message = message;

    const address = el('p', 'saved-links-address');
    if (item.host) address.append(el('strong', '', item.host), ' ');
    address.append(literal('span', '', item.url));

    const parts = [title, address];
    if (item.note) parts.push(literal('p', 'saved-links-note', item.note));
    if (item.collections.length) parts.push(chips(row));

    const actions = el('div', 'saved-links-actions');
    if (canOpen(item)) {
      const open = el('a', 'modern-btn modern-btn-secondary modern-btn-sm', 'Open');
      open.href = `${API}/${encodeURIComponent(item.id)}/open`;
      open.target = '_blank';
      open.rel = 'noopener noreferrer';
      const hint = el(
        'span',
        'saved-links-hint',
        'Only Open hands the link to your browser. The site may ask you to sign in.'
      );
      hint.id = `saved-link-open-${item.id}`;
      open.setAttribute('aria-describedby', hint.id);
      actions.append(open, hint);
    } else {
      actions.append(
        el('span', 'saved-links-hint', 'Ori won’t open this address because it isn’t safe.')
      );
    }
    const change = el('div', 'saved-links-actions');
    const edit = button('Edit', () => showEdit(row));
    const add = button('Add to collection', () => showAdd(row));
    const remove = button('Remove', () => showRemove(row));
    change.append(edit, add, remove);
    parts.push(actions, change, message);
    row.node.replaceChildren(...parts);
    ({ title, edit, add, remove })[focus]?.focus({ preventScroll: focus !== 'title' });
  }

  function chips(row) {
    const group = el('ul', 'saved-links-chips');
    group.setAttribute('aria-label', 'Collections');
    row.item.collections.forEach(collection => {
      const chip = el('li');
      const out = button('×', async () => {
        out.disabled = true;
        const reply = await send(
          'DELETE',
          `/${encodeURIComponent(row.item.id)}/collections/${encodeURIComponent(collection.id)}`
        );
        if (reply.ok) {
          put(reply.item);
          row.node.querySelector('h3')?.focus({ preventScroll: true });
          return;
        }
        out.disabled = false;
        say(row.message, failureText(reply.code, 'That didn’t go through. Try again.'), true);
      });
      out.setAttribute('aria-label', `Take out of ${collection.name}`);
      chip.append(literal('span', '', collection.name), out);
      group.append(chip);
    });
    return group;
  }

  // One small form inside a row. It stays, with what was typed, until the
  // change is confirmed or cancelled.
  function rowForm(row, { controls, submit, label, focus, back }) {
    row.busy = true;
    const node = el('form', 'saved-links-form');
    node.noValidate = true;
    const message = el('p', 'cockpit-capture-status');
    message.setAttribute('role', 'status');
    const go = el('button', 'modern-btn modern-btn-primary modern-btn-sm', label);
    go.type = 'submit';
    const cancel = button('Cancel', () => {
      const latest = items?.find(item => item.id === row.item.id);
      if (latest) row.item = latest;
      showItem(row, back);
      render();
      if (!latest) find('#savedLinksTitle').focus({ preventScroll: true });
    });
    const actions = el('div', 'saved-links-actions');
    actions.append(go, cancel);
    const heading = literal(
      'h3',
      'saved-links-title',
      row.item.title || row.item.host || 'Saved link'
    );
    node.append(...controls, message, actions);
    node.addEventListener('submit', async event => {
      event.preventDefault();
      if (go.disabled) return;
      const inputs = [go, cancel, ...node.querySelectorAll('input, textarea')];
      inputs.forEach(input => (input.disabled = true));
      const problem = await submit();
      if (!problem) return;
      inputs.forEach(input => (input.disabled = false));
      say(message, problem, true);
      (focus || go).focus({ preventScroll: true });
    });
    row.node.replaceChildren(heading, node);
    (focus || go).focus({ preventScroll: true });
  }

  function field(label, input, value) {
    const wrap = el('label', 'saved-links-field');
    input.className = 'modern-input';
    input.value = value;
    wrap.append(el('span', 'cockpit-capture-label', label), input);
    return wrap;
  }

  function finish(row, item, focus) {
    row.item = item;
    showItem(row, focus);
    put(item);
  }

  function showEdit(row) {
    const name = el('input');
    const note = el('textarea');
    note.rows = 3;
    let { revision } = row.item;
    rowForm(row, {
      controls: [field('Name', name, row.item.title), field('Note', note, row.item.note)],
      label: 'Save changes',
      focus: name,
      back: 'edit',
      async submit() {
        const problem = tooLong({ title: name.value, note: note.value });
        if (problem) return problem;
        const reply = await send('PATCH', `/${encodeURIComponent(row.item.id)}`, {
          title: name.value,
          note: note.value,
          revision
        });
        if (reply.ok) {
          finish(row, reply.item, 'edit');
          return '';
        }
        if (reply.code === 'changed') {
          ({ revision } = reply.item);
          put(reply.item);
          return `This was changed in another window. It now has the name “${reply.item.title}” and the note “${reply.item.note}”. Save changes again to replace them, or Cancel to keep them.`;
        }
        return failureText(
          reply.code,
          'Ori couldn’t confirm the change. What you typed is still here. Try again.'
        );
      }
    });
  }

  function showAdd(row) {
    const name = el('input');
    name.setAttribute('list', 'savedLinksCollections');
    name.autocomplete = 'off';
    rowForm(row, {
      controls: [field('Collection', name, '')],
      label: 'Add',
      focus: name,
      back: 'add',
      async submit() {
        if (!name.value.trim()) return 'Type a collection name first.';
        const problem = tooLong({ collection: name.value });
        if (problem) return problem;
        const reply = await addTo(row.item.id, name.value);
        if (!reply.ok) return addFailure(reply.code);
        finish(row, reply.item, 'add');
        return '';
      }
    });
  }

  function showRemove(row) {
    rowForm(row, {
      controls: [
        el(
          'p',
          'saved-links-hint',
          'Remove this from Saved? The page itself isn’t touched. This can’t be undone.'
        )
      ],
      label: 'Remove',
      back: 'remove',
      async submit() {
        const next = row.node.nextElementSibling || row.node.previousElementSibling;
        const reply = await send('DELETE', `/${encodeURIComponent(row.item.id)}`);
        if (!reply.ok && reply.code !== 'not_found') {
          return failureText(reply.code, 'Ori couldn’t confirm the removal. Try again.');
        }
        drop(row.item.id);
        say(libraryStatus, 'Removed from Saved.');
        (next?.querySelector('h3') || find('#savedLinksTitle')).focus({ preventScroll: true });
        return '';
      }
    });
  }

  const addTo = (id, name) => send('POST', `/${encodeURIComponent(id)}/collections`, { name });

  function addFailure(code) {
    if (code === 'limit') return 'This link is already in as many collections as Ori allows.';
    return failureText(
      code,
      'Ori couldn’t confirm that. Try again: adding it twice changes nothing.'
    );
  }

  function say(node, text, problem = false) {
    node.textContent = text;
    node.dataset.kind = problem ? 'error' : '';
  }

  // ---- saving ----

  function setExisting(item) {
    existing = item;
    find('[data-existing]').hidden = !item;
    if (!item) return;
    find('[data-existing-title]').textContent = item.title || item.host;
    find('[data-existing-collections]').textContent = item.collections.length
      ? `In ${item.collections.map(c => c.name).join(', ')}`
      : 'Not in a collection';
    offerCollection();
  }

  // Adding to another collection is its own explicit press.
  function offerCollection() {
    const add = find('[data-existing-add]');
    const name = fields.collection.value.trim();
    add.hidden = !existing || !name || inCollection(existing, name);
    add.textContent = `Add to “${name}”`;
  }

  function setSaving(on) {
    saving = on;
    [
      ...Object.values(fields),
      ...modal.querySelectorAll('[data-save], [data-cancel], [data-existing] button')
    ].forEach(node => (node.disabled = on));
  }

  function resetForm() {
    form.reset();
    setExisting(null);
    say(status, '');
    showHost();
  }

  function showHost() {
    const host = browserHost(fields.url.value.trim());
    const line = find('[data-form-host]');
    line.hidden = !host;
    line.textContent = host ? `This link goes to ${host}` : '';
  }

  async function reveal(item, text) {
    search.value = '';
    filter.value = '';
    shown = PAGE;
    pinned = item.id;
    if (items && !items.some(other => other.id === item.id)) items = [item, ...items];
    const loading = showPane('library');
    render();
    say(libraryStatus, text);
    const title = find('#savedLinksTitle');
    const heading = () => rows.get(item.id)?.node.querySelector('h3');
    (heading() || title).focus();
    await loading;
    // The first load brought the item in. Go to it unless focus has moved on.
    if (document.activeElement === title) heading()?.focus();
  }

  async function save() {
    if (saving) return;
    const address = fields.url.value.trim();
    setExisting(null);
    const long = tooLong({
      url: address,
      title: fields.title.value,
      note: fields.note.value,
      collection: fields.collection.value
    });
    if (!address || long || !browserHost(address)) {
      say(status, address ? long || REFUSED : 'Paste a link first.', true);
      fields.url.focus();
      return;
    }
    setSaving(true);
    say(status, 'Saving…');
    const reply = await send('POST', '', {
      url: address,
      title: fields.title.value,
      note: fields.note.value,
      collection: fields.collection.value
    });
    setSaving(false);
    if (!reply.ok) {
      say(
        status,
        failureText(
          reply.code,
          'Ori couldn’t confirm the save. What you typed is still here. Try again: the same link is only kept once.'
        ),
        true
      );
      fields.url.focus();
      return;
    }
    if (reply.created) {
      resetForm();
      reveal(reply.item, 'Saved. Ori didn’t open or read the page.');
      return;
    }
    say(status, 'This link is already in Saved. Its name, note and collections were not changed.');
    setExisting(reply.item);
    const add = find('[data-existing-add]');
    (add.hidden ? find('[data-existing-show]') : add).focus();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    void save();
  });
  fields.url.addEventListener('input', () => {
    showHost();
    if (existing) {
      setExisting(null);
      say(status, '');
    }
  });
  fields.collection.addEventListener('input', offerCollection);
  // Looking at the existing save keeps what was typed here until Cancel.
  find('[data-existing-show]').addEventListener('click', () => reveal(existing, ''));
  find('[data-existing-add]').addEventListener('click', async () => {
    if (saving) return;
    const long = tooLong({ collection: fields.collection.value });
    if (long) {
      say(status, long, true);
      return;
    }
    const { id } = existing;
    setSaving(true);
    const reply = await addTo(id, fields.collection.value);
    setSaving(false);
    if (!reply.ok) {
      say(status, addFailure(reply.code), true);
      return;
    }
    resetForm();
    put(reply.item);
    reveal(reply.item, 'Added to the collection. Nothing else changed.');
  });

  // ---- the dialog ----

  const dialog = () => window.bootstrap?.Modal?.getOrCreateInstance(modal);
  // Bootstrap ignores a close asked for while the dialog is still fading in, so
  // that request is kept and carried out once the dialog has shown.
  let opening = false;
  let closeOnceShown = false;
  const close = () => {
    closeOnceShown = opening;
    dialog()?.hide();
  };
  document.addEventListener('keydown', event => {
    if (opening && event.key === 'Escape') close();
  });
  find('[data-bs-dismiss]').addEventListener('click', close);
  triggers.forEach(trigger =>
    trigger.addEventListener('click', () => {
      opener = trigger;
      say(libraryStatus, '');
      showPane(trigger.dataset.savedLinks);
      dialog()?.show();
    })
  );
  // Cancel throws the draft away. Escape and Close only put it aside.
  find('[data-cancel]').addEventListener('click', () => {
    resetForm();
    close();
  });
  modal.addEventListener('show.bs.modal', event => {
    // Home may put this off until another dialog has closed, then ask again.
    queueMicrotask(() => {
      opening = !event.defaultPrevented;
      closeOnceShown = false;
    });
  });
  modal.addEventListener('shown.bs.modal', () => {
    opening = false;
    if (closeOnceShown) close();
    else focusPane();
  });
  modal.addEventListener('hidden.bs.modal', () => opener?.focus({ preventScroll: true }));
  modal.querySelectorAll('[data-pane-button]').forEach(node =>
    node.addEventListener('click', () => {
      say(libraryStatus, '');
      showPane(node.dataset.paneButton);
    })
  );
  find('[data-empty-save]').addEventListener('click', () => {
    showPane('save');
    focusPane();
  });
  find('[data-retry]').addEventListener('click', () => void load());
  find('[data-clear]').addEventListener('click', () => {
    search.value = '';
    filter.value = '';
    render();
    search.focus();
  });
  find('[data-more]').addEventListener('click', () => {
    const next = shown;
    shown += PAGE;
    render();
    list.children[next]?.querySelector('h3')?.focus();
  });
  const refilter = () => {
    shown = PAGE;
    pinned = '';
    say(libraryStatus, '');
    render();
    const count = (items || []).filter(item =>
      matchesSaved(item, search.value, filter.value)
    ).length;
    if (search.value.trim() || filter.value) {
      say(libraryStatus, count === 1 ? '1 save matches.' : `${count} saves match.`);
    }
  };
  search.addEventListener('input', refilter);
  filter.addEventListener('change', refilter);
}

if (typeof document !== 'undefined') {
  const modal = document.getElementById('savedLinksModal');
  if (modal) bindSavedLinks(modal);
}
