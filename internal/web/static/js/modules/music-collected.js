// Ideas and web references an owner keeps in a Base: saving one, and
// reading them again. Each is a note of this Base. Saved words are only ever
// drawn as text, and a saved address is only ever a link the owner may press:
// nothing here opens, reads or previews it.
import { button, node } from './personal-vault.js';
import { workspaceNotePath } from './note-routes.js';

export const COLLECTED_FAILED = 'Ori could not confirm this was saved. Try again.';
const READ_FAILED = 'Your ideas and references could not be read. Try again.';
const SHOWN_SONGS = 8;

const base = id => '/api/workspaces/' + encodeURIComponent(id) + '/assistant-program';

async function ask(url, body, failed, fetchImpl = globalThis.fetch) {
  let response;
  try {
    response = await fetchImpl(url, {
      cache: 'no-store',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {})
    });
  } catch (_) {
    throw new Error(failed);
  }
  const answer = await response.json().catch(() => ({}));
  if (response.ok) return answer;
  const error = new Error(
    answer.reason && typeof answer.error === 'string' ? answer.error : failed
  );
  error.reason = answer.reason;
  throw error;
}

export async function saveCollected(id, draft, fetchImpl) {
  const { item } = await ask(base(id) + '/collected', draft, COLLECTED_FAILED, fetchImpl);
  if (item?.id !== draft.id) throw new Error(COLLECTED_FAILED);
  return item;
}

export async function relateCollected(id, noteId, entryId, fetchImpl) {
  const url = base(id) + '/collected/' + encodeURIComponent(noteId) + '/song';
  const failed = 'The song was not changed. Try again.';
  const { item } = await ask(url, { entry_id: entryId }, failed, fetchImpl);
  if (item?.id !== noteId) throw new Error(failed);
  return item;
}

export async function readBaseRoom(id, fetchImpl) {
  const data = await ask(base(id) + '/collected?room=1', null, READ_FAILED, fetchImpl);
  if (!Array.isArray(data.items) || !['study', 'travel'].includes(data.appearance))
    throw new Error(READ_FAILED);
  return data;
}

export async function updateBaseRoom(id, change, fetchImpl) {
  const failed = 'Could not confirm the change. Reload to check your room.';
  const result = await ask(base(id) + '/collected/room', change, failed, fetchImpl);
  if (!result.saved) throw new Error(failed);
}

export async function readCollected(id, offset = 0, fetchImpl, section = '') {
  const { collected } = await ask(
    base(id) +
      '/collected?offset=' +
      offset +
      (section ? '&section=' + encodeURIComponent(section) : ''),
    null,
    READ_FAILED,
    fetchImpl
  );
  if (!Array.isArray(collected?.items)) throw new Error(READ_FAILED);
  return collected;
}

/** Songs whose name matches and that a linked folder or workspace holds now. */
export async function findSongs(id, words, fetchImpl) {
  const query = new URLSearchParams({
    folder_sections: '1',
    view: 'current',
    text: words,
    sort: 'name'
  });
  const page = await ask(
    base(id) + '/library/projects?' + query,
    null,
    'Songs could not be read. Try again.',
    fetchImpl
  );
  const rows = (page.rows || []).filter(row => row.can_star);
  return {
    rows: rows.slice(0, SHOWN_SONGS),
    more: rows.length > SHOWN_SONGS || !!page.next_cursor
  };
}

/** kindLine is what an item is, and for a reference where it leads. */
export function kindLine(item) {
  if (item.kind === 'resource') return 'Resource';
  return item.kind === 'reference'
    ? ['Web reference', item.host].filter(Boolean).join(' · ')
    : 'Idea';
}

export const songGone = name =>
  `About ${name}. It is not in a linked folder now, so it can’t be opened from here.`;

const field = (label, input) => {
  const el = node('label', label);
  el.append(input);
  return el;
};

/**
 * A song chooser: search by name, press one. It holds the song's own ID, so two
 * songs with one name are never mixed up.
 */
function songPicker(id, chosen = null) {
  const el = node('div', '', 'music-song-picker');
  const search = node('input');
  search.type = 'search';
  search.autocomplete = 'off';
  const label = field('About a song (optional)', search);
  const list = node('ul');
  const status = node('small');
  status.setAttribute('role', 'status');
  const picked = node('p', '', 'music-song-picked');
  const first = chosen;
  let asked = 0;
  let timer;
  const draw = () => {
    label.hidden = !!chosen;
    list.replaceChildren();
    status.textContent = '';
    picked.hidden = !chosen;
    if (!chosen) return picked.replaceChildren();
    const clear = button('Remove', () => {
      chosen = null;
      search.value = '';
      draw();
      search.focus();
    });
    clear.setAttribute('aria-label', 'Remove ' + chosen.name);
    picked.replaceChildren(node('span', 'About ' + chosen.name), clear);
  };
  const look = async () => {
    const words = search.value.trim();
    const mine = ++asked;
    if (!words) return draw();
    try {
      const { rows, more } = await findSongs(id, words);
      if (mine !== asked || chosen) return;
      list.replaceChildren(
        ...rows.map(row => {
          const item = node('li');
          const choose = button('', () => {
            asked++;
            chosen = { id: row.id, name: row.name };
            draw();
            picked.querySelector('button').focus();
          });
          // Two songs may share a name; the folder tells them apart.
          choose.append(node('span', row.name), node('small', row.folder_label));
          item.append(choose);
          return item;
        })
      );
      status.textContent = !rows.length
        ? 'No song in your linked folders has this name.'
        : more
          ? 'Type more of the name to see others.'
          : '';
    } catch (error) {
      if (mine === asked) status.textContent = error.message;
    }
  };
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(look, 200);
  });
  // Enter looks for the song; it never saves a half-chosen one.
  search.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    clearTimeout(timer);
    void look();
  });
  el.append(label, picked, list, status);
  draw();
  return {
    el,
    value: () => chosen?.id || '',
    changed: () => chosen !== first,
    focus: () => (chosen ? picked.querySelector('button') : search).focus()
  };
}

function sheet({ trigger, active, restoreFocus }, heading) {
  const doc = trigger.ownerDocument;
  const parent = trigger.closest?.('dialog.base-guide[open]');
  if (!active() || [...doc.querySelectorAll('dialog.home-review[open]')].some(d => d !== parent))
    return null;
  const dialog = node('dialog', '', 'home-review music-links music-collected');
  const title = node('h2', heading);
  title.id = 'music-collected-heading';
  title.tabIndex = -1;
  dialog.setAttribute('aria-labelledby', title.id);
  const state = { busy: false, returnFocus: true };
  dialog.addEventListener('cancel', event => {
    if (state.busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (state.returnFocus && active()) {
      if (restoreFocus) restoreFocus();
      else trigger.focus();
    }
  });
  return { doc, dialog, title, state };
}

/**
 * openCollectedForm saves an idea or a web reference. One draft keeps one ID,
 * so pressing Save again after a lost answer never makes a second note.
 */
export function openCollectedForm({
  id,
  kind,
  songs,
  general,
  initialNote,
  travel,
  trigger,
  active,
  done,
  restoreFocus
}) {
  const reference = kind === 'reference';
  const resource = general && kind === 'resource';
  const saveLabel = resource
    ? travel
      ? 'Save place'
      : 'Save resource'
    : reference
      ? 'Save reference'
      : initialNote
        ? 'Save note'
        : 'Save idea';
  const parts = sheet(
    { trigger, active, restoreFocus },
    resource
      ? saveLabel
      : reference
        ? 'Save a web reference'
        : general
          ? initialNote
            ? 'Review your first note'
            : 'Save an idea'
          : 'Start a song idea'
  );
  if (!parts) return;
  const { doc, dialog, title, state } = parts;
  const form = node('form');
  const body = node('section');
  const footer = node('footer');
  const address = node('input');
  address.type = 'text';
  address.inputMode = 'url';
  address.autocomplete = 'off';
  address.spellcheck = false;
  address.maxLength = 8000;
  address.placeholder = 'https://';
  const name = node('input');
  name.maxLength = 120;
  name.required = true;
  const words = node('textarea');
  words.rows = initialNote ? 9 : 4;
  words.maxLength = 8000;
  if (initialNote) {
    name.value = initialNote.title;
    words.value = initialNote.text;
  }
  const picker = songs ? songPicker(id) : null;
  const status = node('p');
  status.setAttribute('role', 'alert');
  body.append(
    title,
    node(
      'p',
      'Saved as a note in this Base, for you only. Remove its owner-only tag to share it with your assistants.' +
        (reference ? ' Ori keeps the address and never opens it.' : '')
    ),
    ...(reference ? [field('Web address', address)] : []),
    field(reference || general ? 'Title' : 'Working title', name),
    field(
      resource
        ? travel
          ? 'Address or notes (optional)'
          : 'Notes (optional)'
        : reference
          ? 'What to remember (optional)'
          : general
            ? initialNote
              ? 'Note'
              : 'Idea (optional)'
            : 'First idea (optional)',
      words
    ),
    ...(picker ? [picker.el] : []),
    status
  );
  const save = node('button', saveLabel);
  save.type = 'submit';
  const ready = () => !!name.value.trim() && (!reference || !!address.value.trim());
  address.addEventListener('input', () => {
    if (address.getAttribute('aria-invalid') === 'true') {
      address.removeAttribute('aria-invalid');
      status.textContent = '';
    }
  });
  const check = () => (save.disabled = !ready());
  check();
  for (const input of [name, address]) input.addEventListener('input', check);
  footer.append(
    button('Cancel', () => dialog.close()),
    save
  );
  form.append(body, footer);
  form.noValidate = true;
  dialog.append(form);
  const draftId = globalThis.crypto.randomUUID();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (state.busy || !active() || !ready()) return;
    state.busy = form.inert = true;
    status.textContent = 'Saving…';
    try {
      const item = await saveCollected(id, {
        id: draftId,
        kind,
        title: name.value.trim(),
        text: words.value.trim(),
        ...(reference ? { address: address.value.trim() } : {}),
        entry_id: picker?.value() || ''
      });
      state.returnFocus = false;
      dialog.close();
      await done(
        general
          ? `${item.title} is saved in this Base.`
          : `${item.title} is saved in Ideas & references.`,
        item.id
      );
    } catch (error) {
      state.busy = form.inert = false;
      status.textContent = error.message;
      if (error.reason === 'address') address.setAttribute('aria-invalid', 'true');
      save.focus();
    }
  });
  doc.body.append(dialog);
  dialog.showModal();
  (reference ? address : name).focus();
}

/**
 * openCollected shows every idea and reference, or one of them (itemId).
 * openSong is called with the ID of a related song that is current.
 */
export async function openCollected({
  id,
  slug,
  itemId,
  section,
  travel,
  writable,
  trigger,
  active,
  openSong,
  startProject,
  restoreFocus,
  done
}) {
  const heading =
    section === 'shelf'
      ? travel
        ? 'Saved places'
        : 'Resources'
      : travel
        ? 'Trip ideas & links'
        : 'Ideas & references';
  const parts = sheet({ trigger, active, restoreFocus }, heading);
  if (!parts) return;
  const { doc, dialog, title, state } = parts;
  const body = node('section');
  const footer = node('footer');
  dialog.append(body, footer);
  const close = button('Close', () => dialog.close());
  let items = [];
  let next = 0;
  let total = 0;
  let changed = false;

  const load = async () => {
    const page = await readCollected(id, next, undefined, section);
    items = [...items, ...page.items.filter(item => !items.some(known => known.id === item.id))];
    next = page.next_offset || 0;
    total = page.total;
  };
  const say = (words, role = 'alert') => {
    const line = node('p', words);
    line.setAttribute('role', role);
    return line;
  };

  const showList = focusId => {
    title.textContent = `${heading} (${total})`;
    const list = node('ul', '', 'music-collected-list');
    for (const item of items) {
      const row = node('li');
      const open = button('', () => showItem(item));
      open.dataset.collected = item.id;
      const about = item.song ? 'About ' + item.song.name : '';
      open.append(
        node('strong', item.title),
        node('small', [kindLine(item), about].filter(Boolean).join(' · '))
      );
      row.append(open);
      list.append(row);
    }
    const more = next
      ? button('Show more', async () => {
          more.disabled = true;
          const from = items.length;
          try {
            await load();
            if (dialog.open) showList(items[from]?.id);
          } catch (error) {
            more.disabled = false;
            body.append(say(error.message));
          }
        })
      : '';
    body.replaceChildren(
      title,
      items.length
        ? list
        : node('p', 'Nothing saved yet. Use Add to Base to save an idea or a web reference.'),
      more
    );
    footer.replaceChildren(close);
    const row = [...list.querySelectorAll('button')].find(b => b.dataset.collected === focusId);
    (row || title).focus();
  };

  const showItem = item => {
    title.textContent = item.title;
    const nodes = [title, node('p', kindLine(item))];
    if (item.address) {
      const link = node('a', item.address);
      link.href = item.address;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const line = node('p', '', 'music-collected-address');
      line.append(link);
      nodes.push(line);
    } else if (item.kind === 'reference')
      nodes.push(node('p', 'This reference has no web address Ori can open. Its text is below.'));
    if (item.text) nodes.push(node('div', item.text, 'music-collected-text'));
    if (item.clipped) nodes.push(node('p', 'This is the start of a longer note.'));
    const song = node('div', '', 'music-collected-song');
    if (item.song?.entry_id)
      song.append(
        button('Open ' + item.song.name, () => {
          state.returnFocus = false;
          dialog.close();
          openSong(item.song.entry_id);
        })
      );
    else if (item.song) song.append(node('p', songGone(item.song.name)));
    if (writable)
      song.append(button(item.song ? 'Change song' : 'Choose a song', () => showSong(item)));
    if (startProject)
      nodes.push(
        button('Start project', () => {
          state.returnFocus = false;
          dialog.close();
          startProject(item);
        })
      );
    nodes.push(song);
    body.replaceChildren(...nodes);
    const edit = node('a', 'Edit note');
    edit.href = workspaceNotePath(slug, item.id);
    footer.replaceChildren(
      button('All ' + heading.toLowerCase(), () => showList(item.id)),
      edit,
      close
    );
    title.focus();
  };

  const showSong = item => {
    title.textContent = 'Song for ' + item.title;
    // A song that is gone is shown too: only Remove takes its name off.
    const current = item.song ? { id: item.song.entry_id || '', name: item.song.name } : null;
    const picker = songPicker(id, current);
    const status = say('');
    const save = button('Save song', async () => {
      if (state.busy) return;
      if (!picker.changed()) return showItem(item);
      state.busy = body.inert = footer.inert = true;
      status.textContent = 'Saving…';
      try {
        const saved = await relateCollected(id, item.id, picker.value());
        changed = true;
        item = saved;
        items = items.map(known => (known.id === saved.id ? saved : known));
        state.busy = body.inert = footer.inert = false;
        showItem(saved);
      } catch (error) {
        state.busy = body.inert = footer.inert = false;
        status.textContent = error.message;
        save.focus();
      }
    });
    save.classList.add('music-collected-save');
    body.replaceChildren(
      title,
      node('p', 'This only relates the two. It does not star the song or change its files.'),
      picker.el,
      status
    );
    footer.replaceChildren(
      button('Back', () => showItem(item)),
      save
    );
    picker.focus();
  };

  // The Overview behind names each item's song.
  dialog.addEventListener('close', () => {
    if (changed && active()) void done('', itemId);
  });
  body.append(title, say('Reading your notes…', 'status'));
  footer.append(close);
  doc.body.append(dialog);
  dialog.showModal();
  title.focus();
  try {
    do await load();
    while (itemId && next && dialog.open && !items.some(item => item.id === itemId));
    if (!dialog.open) return;
    const item = items.find(known => known.id === itemId);
    if (item) return showItem(item);
    showList();
    if (itemId) body.append(say('That one is no longer here.'));
  } catch (error) {
    if (dialog.open) body.replaceChildren(title, say(error.message));
  }
}
