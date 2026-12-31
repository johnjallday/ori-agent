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

export function openCategories(hq) {
  const { dialog, body, actions, heading, error } = sheet(
    'Choose where to look',
    'Home · Categories'
  );
  dialog.classList.add('home-categories');
  const selected = new Set();
  let controller;
  const close = () => dialog.close();
  const ownerChanged = event => {
    const pa = event.detail?.personalAssistant;
    if (pa?.state !== 'active' || pa.hq_workspace_id !== hq) close();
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
        'Your files stay in place. No workspaces, manager access or ongoing scans. Nothing is shared with your Assistant by default.'
      )
    );
    actions.append(button('Skip for now', close), start);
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
        choose();
        error.textContent = 'Scan stopped. You can try again or skip.';
      })
    );
    try {
      const result = await request('scan', { roots: [...selected] }, current.signal);
      if (!current.signal.aborted && dialog.open) review(result);
    } catch (e) {
      if (!current.signal.aborted && dialog.open) {
        choose();
        error.textContent = e.message;
      }
    }
  }

  function review(result) {
    const { categories, folders, warnings = [] } = result;
    screen(
      'Your categories',
      folders.length
        ? 'Folders stay in their original locations.'
        : warnings.length
          ? 'No folders to show from this scan.'
          : 'No folders found in the selected locations.'
    );
    for (const message of warnings) body.append(node('p', message, 'hc-warning'));
    for (const name of [...categories, '']) {
      const members = folders.filter(f => f.category === name);
      if (!name && !members.length) continue;
      const group = node('section');
      group.append(node('h3', (name || 'Ungrouped') + ' · ' + members.length));
      for (const folder of members) group.append(node('div', folder.path, 'hc-row'));
      body.append(group);
    }
    actions.append(button('Choose locations', choose), button('Done', close, true));
  }
  choose();
}
