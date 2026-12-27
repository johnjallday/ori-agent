// Only the owner sees this sheet. Names, paths, model answers and collected
// notes are text throughout, including when a saved reference is selected.
import { button, node } from './personal-vault.js';
import { findSongs, kindLine, readCollected } from './music-collected.js';

export async function projectRequest(id, action, body) {
  const response = await fetch(
    '/api/workspaces/' + encodeURIComponent(id) + '/assistant-program/project/' + action,
    {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }
  );
  const result = await response.json();
  if (!response.ok)
    throw Object.assign(
      new Error(result.reason ? result.error : 'Could not check your Base. Try again.'),
      { reason: result.reason }
    );
  return result;
}

export function projectField(label, input) {
  const row = node('label', label);
  row.append(input);
  return row;
}

export function projectCheck(label, hint = '') {
  const row = node('label', '', 'music-link-row');
  const input = node('input');
  input.type = 'checkbox';
  const title = node('span', label);
  if (hint) title.append(node('small', hint));
  row.append(input, title);
  return { row, input };
}

export function itemRef({ id, version }) {
  return { id, version };
}

export async function materialPicker(id, container, current) {
  const choices = [];
  const more = button('Show more', () => load());
  const list = node('div');
  const status = node('p');
  status.setAttribute('role', 'status');
  let offset = 0;
  async function load() {
    more.disabled = true;
    try {
      const result = await readCollected(id, offset);
      if (!current()) return;
      status.textContent = result.total ? '' : 'No saved ideas or references yet.';
      for (const item of result.items) {
        if (choices.some(c => c.item.id === item.id)) continue;
        const hint = [
          kindLine(item),
          item.song && 'About ' + item.song.name,
          item.address,
          item.text
        ]
          .filter(Boolean)
          .join('\n');
        const { row, input } = projectCheck(item.title, hint);
        if (item.clipped) {
          input.disabled = true;
          row.append(node('small', 'Too long to include here.'));
        }
        list.append(row);
        choices.push({ input, item });
      }
      offset = result.next_offset;
      more.hidden = !offset;
    } catch (error) {
      status.textContent = error.message;
      more.hidden = false;
    } finally {
      more.disabled = false;
    }
  }
  container.append(list, status, more);
  await load();
  return () => choices.filter(c => c.input.checked).map(c => c.item);
}

export function openMusicProject({
  id,
  trigger,
  active,
  entry,
  navigate,
  restoreFocus,
  songs = true
}) {
  const doc = trigger.ownerDocument;
  if (!active() || doc.querySelector('dialog.music-project[open]')) return;
  const dialog = node('dialog', '', 'home-review music-links music-project');
  dialog.setAttribute('aria-labelledby', 'music-project-heading');
  const body = node('section');
  const footer = node('footer');
  const title = node('h2');
  const status = node('p');
  status.setAttribute('role', 'alert');
  title.id = 'music-project-heading';
  title.tabIndex = -1;
  const close = () => dialog.close();
  const cancel = button('Cancel', close);
  let turn = 0;
  const current = () => dialog.open && active();
  const draw = (heading, back) => {
    const token = ++turn;
    title.textContent = heading;
    status.textContent = '';
    body.replaceChildren(title, status);
    footer.replaceChildren(...(back ? [button('Back', back)] : []), cancel);
    dialog.scrollTop = 0;
    title.focus();
    return () => turn === token && current();
  };
  const go = route => {
    if (!current() || !/^\/workspaces\/[^/?#]+$/.test(route)) return;
    navigate?.();
    globalThis.location.assign(route);
  };
  // Remember only the opaque token, and only after an explicit confirmation.
  // A reload offers a retry but never sends one on the person's behalf.
  const pendingKey = 'ori.music.project.' + id;
  function pending(token) {
    try {
      if (token) sessionStorage.setItem(pendingKey, token);
      else if (token === '') sessionStorage.removeItem(pendingKey);
      return sessionStorage.getItem(pendingKey);
    } catch (_) {
      return null;
    }
  }
  let committing = false;
  dialog.addEventListener('cancel', event => {
    if (committing) event.preventDefault();
  });
  async function commit(token, again) {
    if (committing || !current()) return;
    committing = true;
    pending(token);
    const live = draw('Creating your workspace');
    footer.replaceChildren();
    status.textContent = 'Checking the saved review…';
    try {
      const result = await projectRequest(id, 'confirm', { token, confirm: true });
      if (!result.route) throw new Error();
      pending('');
      if (live()) go(result.route);
    } catch (error) {
      if (!live()) return;
      if (error.reason === 'review_changed') {
        pending('');
        draw('Review needed');
        status.textContent = error.message;
        body.append(button('Review again', again));
      } else {
        draw('Check your workspace');
        status.textContent =
          'Ori could not confirm the result. Retry to finish the same workspace.';
        footer.append(button('Retry', () => commit(token, again)));
      }
    } finally {
      committing = false;
    }
  }

  function choose() {
    const live = draw('Choose a project');
    body.append(button('Start from scratch', () => review('', choose)));
    if (!songs) return;
    const search = node('input');
    search.type = 'search';
    search.autocomplete = 'off';
    const results = node('div', '', 'music-project-list');
    body.append(projectField('Find a song', search), results);
    let request = 0;
    const list = async () => {
      const key = ++request;
      try {
        const page = await findSongs(id, search.value);
        if (!live() || request !== key) return;
        status.textContent = '';
        results.replaceChildren();
        for (const song of page.rows) {
          const pick = button(song.name, () => review(song.id, choose));
          pick.append(
            node(
              'small',
              [song.folder_label, song.format, song.connection === 'connected' && 'Open workspace']
                .filter(Boolean)
                .join(' · ')
            )
          );
          results.append(pick);
        }
        if (!page.rows.length) results.append(node('p', 'No matching songs.'));
        if (page.more) results.append(node('small', 'Search by name to narrow this list.'));
      } catch (error) {
        if (live() && request === key) status.textContent = error.message;
      }
    };
    search.addEventListener('input', list);
    void list();
  }

  async function review(entryID, back) {
    const live = draw('Review project', back);
    status.textContent = 'Checking your Base…';
    let view;
    try {
      view = await projectRequest(id, 'options', { entry_id: entryID });
    } catch (error) {
      if (!live()) return;
      status.textContent = error.message;
      body.append(
        button('Try again', () => review(entryID, back)),
        button('Start from scratch', () => review('', choose))
      );
      return;
    }
    if (!live()) return;
    if (view.route) return go(view.route);
    status.textContent = '';
    const name = node('input');
    name.value = view.name;
    name.maxLength = 128;
    const goal = node('input');
    goal.maxLength = 300;
    const where = node('p', 'New workspace in ' + view.base, 'music-project-place');
    where.append(node('small', view.destination));
    body.append(where, projectField('Workspace name', name), projectField('Goal (optional)', goal));
    const file = node('select');
    const grant = projectCheck('Allow project folder access', view.folder);
    const assistant = projectCheck('Add ' + view.assistant, view.role);
    if (entryID) {
      if (view.files.length > 1) file.add(new Option('Choose the exact project file', ''));
      for (const f of view.files) file.add(new Option(f, f));
      body.append(
        projectField('Project file', file),
        grant.row,
        node(
          'p',
          'File-only mode allows reading and changing files throughout this folder, including other takes. There is no read-only option. No live control or audio permissions will be enabled.'
        )
      );
      if (view.assistant) body.append(assistant.row);
      body.append(
        node(
          'small',
          view.role +
            ' is required for assisted work. ' +
            (view.assistant
              ? 'Leave unchecked to fill this role later.'
              : 'No approved assistant is available. Fill this role later in the workspace.')
        )
      );
    } else {
      body.append(
        node('p', 'Start with no linked folder and no assistant. Your Base team stays in the Base.')
      );
    }
    body.append(
      node('h3', 'Copy ideas & references'),
      node(
        'p',
        'Choose independent copies for anyone with access to the workspace, including its current and future assistants. Originals stay in your Base. Links won’t be opened.'
      )
    );
    const materials = node('div');
    body.append(materials);
    const selected = await materialPicker(id, materials, () => current() && materials.isConnected);
    if (!live()) return;
    const submit = button('Review choices', async () => {
      const copies = selected();
      const draft = {
        entry_id: entryID,
        version: view.version,
        name: name.value.trim(),
        goal: goal.value.trim().replace(/\s+/g, ' '),
        file: file.value,
        access: grant.input.checked ? 'project_folder' : 'none',
        assistant: assistant.input.checked ? view.assistant : '',
        copies: copies.map(itemRef)
      };
      const fields = [...body.children].slice(2);
      const restore = () => {
        draw('Review project', back);
        body.append(...fields);
        footer.append(submit);
        submit.focus();
      };
      const checking = draw('Check your workspace', restore);
      body.append(
        where,
        node('h3', draft.name),
        node('p', draft.goal || 'No goal'),
        node(
          'p',
          entryID
            ? 'Project file · ' + draft.file + '\nRead and change files in ' + view.folder
            : 'No source access'
        ),
        node('p', draft.assistant || 'No assistant'),
        node('h3', 'Copies · ' + copies.length)
      );
      for (const item of copies) body.append(node('p', item.title + ' · ' + kindLine(item)));
      body.append(node('small', 'Nothing starts automatically. No tickets are added.'));
      status.textContent = 'Checking your choices…';
      try {
        const { token } = await projectRequest(id, 'review', draft);
        if (!checking()) return;
        status.textContent = '';
        const create = button('Create workspace', () => commit(token, () => review(entryID, back)));
        create.type = 'submit';
        footer.append(create);
      } catch (error) {
        if (!checking()) return;
        status.textContent = error.message;
        body.append(button('Review again', () => review(entryID, back)));
      }
    });
    submit.type = 'submit';
    const update = () => {
      submit.disabled = !name.value.trim() || !!(entryID && (!file.value || !grant.input.checked));
    };
    for (const field of [file, name, grant.input]) field.addEventListener('input', update);
    update();
    footer.append(submit);
  }
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (active()) {
      if (trigger.isConnected) trigger.focus();
      else restoreFocus?.();
    }
  });
  dialog.append(body, footer);
  doc.body.append(dialog);
  dialog.showModal();
  const unfinished = pending();
  if (unfinished) {
    draw('Finish creating your workspace');
    body.append(
      node(
        'p',
        'A confirmation was interrupted. Retry to open the same workspace and finish any missing copies.'
      )
    );
    footer.append(button('Retry', () => commit(unfinished, choose)));
  } else if (entry) void review(entry, choose);
  else choose();
}
