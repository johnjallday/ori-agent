import { reviewProviderMemory } from './memory-provider.js';
import { button, node, sheet } from './personal-vault.js';

const locations = ['Documents', 'Desktop', 'Downloads', 'Music'];
const endpoint = '/api/personal-assistant/home-categories';

function check(text, checked, change) {
  const label = node('label');
  const input = node('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => change(input.checked));
  label.append(input, node('span', text));
  return label;
}

export function openCategories(hq, vaultReady = false, otherSteps) {
  if (document.querySelector('dialog[open]')) return;
  const { dialog, body, actions, heading, error, run } = sheet(
    'Choose where to look',
    vaultReady
      ? 'Personal Vault ready · Categories'
      : otherSteps
        ? 'First steps · Categories'
        : 'Home · Categories'
  );
  dialog.classList.add('home-categories');
  const selected = new Set();
  let controller;
  let saved;
  const back = () => review(saved);
  const edit = data => save('edit', { edit: data });
  function finish() {
    dialog.close();
    if (document.getElementById('homeCockpit')?.dataset.view === 'tree')
      document.querySelector('[data-desk-destination="map"]')?.click();
  }
  function offerOtherSteps() {
    if (!otherSteps) return;
    actions.append(
      button('Other first steps', () => {
        dialog.close();
        void otherSteps();
      })
    );
  }
  const ownerChanged = event => {
    const pa = event.detail?.personalAssistant;
    if (pa?.state !== 'active' || pa.hq_workspace_id !== hq) dialog.close();
  };
  document.addEventListener('personal-assistant:status', ownerChanged);
  dialog.addEventListener('close', () => {
    controller?.abort();
    document.removeEventListener('personal-assistant:status', ownerChanged);
  });

  function screen(title, description) {
    heading.textContent = title;
    heading.tabIndex = -1;
    body.replaceChildren(node('p', description));
    actions.replaceChildren();
    error.textContent = '';
    body.scrollTop = 0;
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }

  function choose() {
    screen(
      'Choose where to look',
      'Find related folders across locations. Ori checks names and file types once on this device, without opening files or asking a model.'
    );
    const grid = node('div', '', 'hc-places');
    const start = button('Scan once', scan, true);
    start.disabled = !selected.size;
    for (const name of locations) {
      const key = name.toLowerCase();
      grid.append(
        check(name, selected.has(key), on => {
          if (on) selected.add(key);
          else selected.delete(key);
          start.disabled = !selected.size;
        })
      );
    }
    body.append(
      grid,
      node(
        'small',
        'Ori saves the grouping and folder locations on this device. Your files stay in place. No workspaces, manager access or ongoing scans. Assistant sharing starts off.'
      )
    );
    if (saved?.revision) {
      body.append(
        node(
          'p',
          'A new scan replaces this list and clears Undo. Your corrections follow folders you choose again.'
        )
      );
      actions.append(button('Back', back));
    } else {
      offerOtherSteps();
      actions.append(button('Skip for now', finish));
    }
    actions.append(start);
  }

  async function request(action, data, signal) {
    const response = await fetch(endpoint, {
      method: 'POST',
      cache: 'no-store',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ hq, action, ...data })
    });
    const result = await response.json().catch(() => null);
    if (!response.ok || !result)
      throw Error(
        result?.error?.message || result?.error || 'Couldn’t check Categories. Reopen to try again.'
      );
    return result;
  }

  // Losing a reply (including Stop) does not mean the write lost the race.
  // Keep the cached review and its permission summary off screen until we
  // have the current local revision. If that read fails, allow only a retry.
  async function refresh(message = '', scanning = false) {
    const previous = saved?.revision;
    screen('Categories', 'Checking for a saved grouping…');
    try {
      saved = await request('open');
    } catch {
      error.textContent =
        'Couldn’t verify saved categories or sharing. Check again before continuing.';
      actions.append(button('Check again', () => run(() => refresh(message, scanning)), true));
      return;
    }
    if (!dialog.open) return;
    if (scanning && saved.revision !== previous) {
      review(saved);
      error.textContent = 'The saved grouping changed. Showing the latest results.';
    } else {
      if (saved.revision && !scanning) review(saved);
      else choose();
      error.textContent = message;
    }
  }

  function save(action, data) {
    return run(async () => {
      try {
        review(await request(action, { revision: saved.revision, ...data }));
      } catch (e) {
        if (dialog.open)
          await refresh(
            'Showing the latest saved categories and sharing. ' +
              (e instanceof TypeError ? 'The connection was interrupted.' : e.message)
          );
      }
    });
  }

  async function scan() {
    screen(
      'Looking for folders…',
      'If your computer asks, allow access only to locations you chose.'
    );
    const current = new AbortController();
    controller = current;
    actions.append(
      button('Stop scan', () => {
        current.abort();
        void run(() => refresh('Scan stopped. You can try again.', true));
      })
    );
    try {
      const result = await request(
        'scan',
        { revision: saved.revision, roots: [...selected] },
        current.signal
      );
      if (!current.signal.aborted && dialog.open) review(result);
    } catch (e) {
      if (!current.signal.aborted && dialog.open) {
        await run(() => refresh(e.message, true));
      }
    }
  }

  function pick(names, label) {
    const menu = node('select');
    menu.setAttribute('aria-label', label);
    for (const name of names) {
      const option = node('option', name || 'Ungrouped');
      option.value = name;
      menu.append(option);
    }
    return menu;
  }

  function change(kind, from = '', members = []) {
    const titles = {
      create: 'Create a category',
      rename: 'Rename ' + from,
      merge: 'Merge ' + from,
      split: 'Split ' + from
    };
    screen(
      titles[kind],
      kind === 'split'
        ? 'Choose some folders for the new category. Leave at least one here.'
        : kind === 'merge'
          ? 'All folders in this category will join the one you choose.'
          : 'Choose a distinct name. Your folders won’t move.'
    );
    const field = node('label', kind === 'merge' ? 'Merge into' : 'Category name');
    const input =
      kind === 'merge'
        ? pick(
            saved.categories.filter(n => n !== from),
            'Merge into'
          )
        : node('input');
    if (kind !== 'merge') {
      input.maxLength = 60;
      if (kind === 'rename') input.value = from;
    }
    field.append(input);
    body.append(field);
    const ids = new Set();
    const save = button(
      'Save changes',
      () => edit({ kind, from, to: input.value, ids: [...ids] }),
      true
    );
    const validate = () => {
      save.disabled =
        !input.value.trim() ||
        input.value.trim() === from ||
        (kind === 'split' && (!ids.size || ids.size === members.length));
    };
    input.addEventListener('input', validate);
    if (kind === 'split')
      for (const f of members) {
        body.append(
          check(f.path, false, on => {
            if (on) ids.add(f.id);
            else ids.delete(f.id);
            validate();
          })
        );
      }
    validate();
    actions.append(button('Cancel', back), save);
    input.focus();
    if (kind === 'rename') input.select();
  }

  function groupRow(name, members) {
    const group = node('section');
    const bar = node('div', '', 'hc-bar');
    bar.append(node('h3', (name || 'Ungrouped') + ' · ' + members.length));
    if (name) {
      const tool = (title, kind) => {
        const b = button(title, () => change(kind, name, members));
        b.setAttribute('aria-label', title + ' ' + name);
        bar.append(b);
      };
      tool('Rename', 'rename');
      if (saved.categories.length > 1) tool('Merge', 'merge');
      if (members.length > 1) tool('Split', 'split');
    }
    group.append(bar);
    if (!name)
      group.append(node('small', 'Where do these belong? You can leave any of them ungrouped.'));
    for (const f of members) {
      const row = node('div', '', 'hc-row');
      const info = node('div');
      const leaf = f.path.split(/[\\/]/).pop();
      info.append(node('strong', leaf), node('small', f.path.slice(0, -leaf.length)));
      const menu = pick([...saved.categories, ''], 'Category for ' + f.path);
      menu.value = name;
      menu.addEventListener('change', () => {
        const to = menu.value;
        menu.value = name;
        void edit({ kind: 'assign', ids: [f.id], to });
      });
      row.append(info, menu);
      group.append(row);
    }
    body.append(group);
  }

  function memory() {
    screen(
      'What may your Assistant remember?',
      'Choose category names, then any locations to include for later questions. This gives no file or manager access.'
    );
    const names = new Set(saved.shared.names);
    const ids = new Set(saved.shared.locations?.map(f => f.id));
    const note = node(
      'p',
      'Providers you allow in My Memory can receive these details in Home replies. Revoking them stops future sharing here. Past replies stay in your chat.'
    );
    const preview = button('Review provider settings', () => reviewProviderMemory());
    body.append(note, preview);
    const share = (names, ids) => save('share', { choices: { names, ids } });
    for (const name of saved.categories) {
      const group = node('section');
      const paths = node('div', '', 'hc-paths');
      const members = saved.folders.filter(f => f.category === name);
      paths.hidden = !names.has(name);
      const toggle = check(name, names.has(name), on => {
        paths.hidden = !on;
        if (on) names.add(name);
        else {
          names.delete(name);
          for (const f of members) ids.delete(f.id);
          paths.querySelectorAll('input').forEach(input => {
            input.checked = false;
          });
        }
      });
      if (members.length) paths.append(node('small', 'Include specific locations (optional)'));
      for (const f of members)
        paths.append(
          check(f.path, ids.has(f.id), on => {
            if (on) ids.add(f.id);
            else ids.delete(f.id);
          })
        );
      group.append(toggle, paths);
      body.append(group);
    }
    actions.append(button('Cancel', back));
    if (saved.shared.names?.length) actions.append(button('Revoke all', () => share([], [])));
    actions.append(button('Save sharing', () => share([...names], [...ids]), true));
  }

  function review(result) {
    saved = result;
    selected.clear();
    for (const key of result.roots) selected.add(key);
    const { categories, folders, warnings = [] } = result;
    screen(
      'Your categories',
      folders.length
        ? 'Saved on this device. Changing a category leaves your files in place.'
        : warnings.length
          ? 'No folders to show from this scan.'
          : 'No folders found in the selected locations.'
    );
    for (const message of warnings) body.append(node('p', message, 'hc-warning'));
    const names = result.shared.names || [];
    const locations = result.shared.locations || [];
    const summary = node('div', '', 'hc-memory');
    summary.setAttribute('role', 'status');
    summary.append(
      node('strong', names.length ? 'Assistant remembers' : 'Assistant sharing is off')
    );
    if (names.length) {
      summary.append(node('div', names.join(' · ')));
      for (const f of locations) summary.append(node('small', f.category + ' · ' + f.path));
      summary.append(node('small', 'Changed names and locations need your approval again.'));
    }
    if (categories.length) body.append(summary);
    const tools = node('div', '', 'hc-bar');
    tools.append(button('New category', () => change('create')));
    if (result.can_undo) tools.append(button('Undo', () => edit({ kind: 'undo' })));
    body.append(tools);
    const ungrouped = folders.filter(f => !f.category);
    if (ungrouped.length) groupRow('', ungrouped);
    for (const name of categories)
      groupRow(
        name,
        folders.filter(f => f.category === name)
      );
    offerOtherSteps();
    actions.append(button('Choose locations', choose));
    if (categories.length) actions.append(button('Assistant memory', memory));
    actions.append(button('Done', finish, true));
  }

  void run(() => refresh());
}
