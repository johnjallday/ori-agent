import { button, node } from './personal-vault.js';
import { kindLine, readCollected } from './music-collected.js';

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

export async function materialPicker(id, container, current, initialItem) {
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
      // Opening from a saved item offers that exact version, even when it
      // came from a later page. Never auto-select a newer note on its ID.
      const page = initialItem && !offset ? [initialItem, ...result.items] : result.items;
      for (const item of page) {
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
        if (item === initialItem && !input.disabled) input.checked = true;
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
