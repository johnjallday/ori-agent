import { node, button } from './personal-vault.js';
import { openFolderSelection } from './workspace-link-folder.js';
import { iconHTML } from './home-tree-icons.js';

export async function projectRequest(id, body, send = fetch) {
  const response = await send('/api/workspaces/' + encodeURIComponent(id) + '/base-projects', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store'
  });
  const result = await response.json().catch(() => null);
  if (
    !response.ok ||
    !result ||
    (body.link ? result.linked !== body.link.length : !Array.isArray(result.projects))
  )
    throw Error(
      result?.error?.message ||
        result?.message ||
        'Couldn’t confirm the result. Check Files before trying again.'
    );
  return result;
}

const discoveryCopy =
  'Ori checks folder names and project markers on this device. It won’t open files or link the parent folder.';
const linkCopy =
  'Agents in this Base can read selected folders in place. Existing write access stays in effect. No files move and no workspaces are created.';

export function projectAccess(row) {
  const access = row.access === 'write' ? 'Agents can already change files' : 'Read only';
  return [row.marker, row.existing ? 'Already linked' : '', access].filter(Boolean).join(' · ');
}

export function softwareStart({
  id,
  header,
  body,
  heading,
  footer,
  manager,
  active,
  busy,
  status,
  leave,
  back,
  ordinary,
  scratch,
  later,
  linked
}) {
  const choices = new Map();
  // Keep picker paths local and separate from the signed rows sent to link.
  const locations = new Map();
  const selected = new Set();
  let partial = false;
  let saving = false;
  const close = () => leave();
  header.replaceChildren(
    node('strong', manager ? manager + ' · Base manager' : 'Software Development'),
    button('Close', close)
  );
  heading.textContent = 'Let’s bring your projects together.';
  const grid = node('div', '', 'guide-sources guide-collection');
  function option(title, detail, icon, individual) {
    const b = button('', () => choose(individual));
    const label = node('strong', title);
    label.insertAdjacentHTML(
      'afterbegin',
      iconHTML(icon, { size: 23, className: 'guide-source-icon' })
    );
    b.append(label, node('small', detail));
    grid.append(b);
  }
  option(
    'Choose a projects folder',
    'Find projects one level inside a folder you choose.',
    'importFolder',
    false
  );
  option(
    'Pick individual projects',
    'Choose projects one at a time, even without a marker.',
    'folder',
    true
  );
  body.append(
    node('p', 'Where do you keep your code? You decide which projects to link.'),
    grid,
    node('small', discoveryCopy),
    button('Add other folders, files, links or notes', ordinary)
  );
  footer.replaceChildren();
  if (later) footer.append(button('Maybe later', later));
  if (scratch) footer.append(button('I’m starting from scratch', scratch));
  footer.append(button('Done', close));

  function choose(individual) {
    if (!active() || saving) return;
    const picker = openFolderSelection({
      workspaceId: id,
      title: individual ? 'Pick a project' : 'Choose a projects folder',
      copy: individual
        ? 'Ori checks the folder you choose for project markers. No files are opened. You’ll review access before linking.'
        : discoveryCopy,
      onSelected: async (token, path) => {
        if (!active() || !token) return false;
        const result = await projectRequest(id, { selection_token: token, individual });
        if (!active() || !picker.dialog.open) return false;
        let duplicate = false;
        partial ||= result.partial;
        for (const row of result.projects) {
          if (choices.has(row.key)) {
            duplicate = true;
            continue;
          }
          if (choices.size >= 64) {
            partial = true;
            break;
          }
          choices.set(row.key, row);
          if (path) locations.set(row.key, individual ? path : path + '/' + row.name);
          selected.add(row.key);
        }
        review();
        status(duplicate ? 'That folder is already in this review.' : '');
        return true;
      }
    });
  }
  function review() {
    const count = choices.size;
    heading.textContent = count
      ? 'Review ' + count + (count === 1 ? ' project' : ' projects')
      : 'No projects found.';
    body.replaceChildren(heading);
    footer.replaceChildren(button('Back', back));
    if (partial)
      body.append(
        node(
          'p',
          'Partial results. Some folders were unavailable or the scan reached its limit. You can pick individual projects too.'
        )
      );
    if (!count) {
      body.append(
        node('p', 'Try another folder or pick projects yourself.'),
        button('Pick individual projects', () => choose(true))
      );
      return;
    }
    body.append(node('p', linkCopy));
    const all = button('', () => {
      const clear = selected.size === count;
      for (const input of list.querySelectorAll('input')) {
        input.checked = !clear;
        input.onchange();
      }
    });
    const confirm = button('', save);
    confirm.type = 'submit';
    const list = node('div', '', 'base-name-list base-project-list');
    function update() {
      all.textContent = selected.size === count ? 'Clear all' : 'Select all';
      confirm.disabled = selected.size === 0;
      confirm.textContent =
        'Link ' + selected.size + (selected.size === 1 ? ' project' : ' projects');
    }
    const rows = [...choices.values()];
    for (const [index, row] of rows.entries()) {
      const label = node('label');
      const input = node('input');
      input.type = 'checkbox';
      input.checked = selected.has(row.key);
      input.onchange = () => {
        if (input.checked) selected.add(row.key);
        else selected.delete(row.key);
        update();
      };
      const detail = node('span');
      detail.append(node('strong', row.name), node('small', projectAccess(row)));
      if (
        rows.some(
          other => other.key !== row.key && other.name.toLowerCase() === row.name.toLowerCase()
        )
      )
        detail.append(node('small', locations.get(row.key) || 'Selection ' + (index + 1)));
      label.append(input, detail);
      list.append(label);
    }
    body.append(all, list);
    if (count < 64) body.append(button('Pick another project', () => choose(true)));
    footer.append(confirm);
    update();
    requestAnimationFrame(() => {
      if (active()) heading.focus();
    });
  }
  async function save() {
    if (saving || !active() || !selected.size) return;
    saving = true;
    busy(true);
    status('Checking access and linking…');
    try {
      const link = [...selected].map(key => choices.get(key));
      const result = await projectRequest(id, { link });
      if (active())
        await linked(
          result.linked === 1 ? '1 project linked.' : result.linked + ' projects linked.'
        );
    } catch (error) {
      if (active()) {
        back();
        status(error.message, true);
      }
    } finally {
      if (active()) busy(false);
    }
  }
}
