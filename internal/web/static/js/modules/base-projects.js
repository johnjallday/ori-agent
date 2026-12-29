import { node, button } from './personal-vault.js';
import { linkChosenFolder, openFolderSelection } from './workspace-link-folder.js';
import { folderReceipt } from './base-guide-sources.js';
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
const scopeCopy =
  'Choose whether to link the whole folder for /init or find individual projects inside. Nothing is linked until you confirm.';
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
    manager
      ? 'Review the whole folder with /init or pick projects inside.'
      : 'Find projects one level inside a folder you choose.',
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
    node('small', manager ? 'You’ll confirm access before linking anything.' : discoveryCopy),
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
        : manager
          ? scopeCopy
          : discoveryCopy,
      onSelected: async (token, path) => {
        if (!active() || !token) return false;
        if (manager && !individual) {
          chooseScope(token, path);
          return true;
        }
        const result = await projectRequest(id, { selection_token: token, individual });
        if (!active() || !picker.dialog.open) return false;
        addChoices(result, path, individual);
        return true;
      }
    });
  }
  // A parent link grants access to more than a set of child projects.
  // Choosing the path alone must never create a link or start inspection.
  function chooseScope(token, path) {
    status('');
    heading.textContent = 'What should this Base have access to?';
    body.replaceChildren(
      heading,
      node('p', path, 'look-quote'),
      node('h3', 'Review the whole folder with /init'),
      node(
        'p',
        'Agents in this Base can read the folder and its subfolders in place. Existing write access stays in effect. You’ll choose what to inspect and share after linking.'
      ),
      node('h3', 'Link selected projects instead'),
      node('p', discoveryCopy),
      button('Find projects inside', () =>
        perform('Finding projects…', async () => {
          const result = await projectRequest(id, { selection_token: token, individual: false });
          if (active()) addChoices(result, path, false);
        })
      )
    );
    const link = button('Link whole folder', () =>
      perform('Checking folder access…', async () => {
        const result = await linkChosenFolder(id, token);
        if (active()) await linked(folderReceipt(result), result.directory);
      })
    );
    link.type = 'submit';
    footer.replaceChildren(button('Back', back), link);
    requestAnimationFrame(() => {
      if (active()) heading.focus();
    });
  }
  function addChoices(result, path, individual) {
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
  function save() {
    if (!selected.size) return;
    return perform('Checking access and linking…', async () => {
      const link = [...selected].map(key => choices.get(key));
      const result = await projectRequest(id, { link });
      if (active())
        await linked(
          result.linked === 1 ? '1 project linked.' : result.linked + ' projects linked.'
        );
    });
  }
  async function perform(message, work) {
    if (saving || !active()) return;
    saving = true;
    busy(true);
    status(message);
    try {
      await work();
    } catch (error) {
      if (active()) {
        back();
        status(error.message, true);
      }
    } finally {
      saving = false;
      if (active()) busy(false);
    }
  }
}
