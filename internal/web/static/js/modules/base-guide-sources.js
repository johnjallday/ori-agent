// All source changes go through their existing owner controls. The interview
// can offer titles to share. It never fetches a web page or reads file bodies.
import { node, button } from './personal-vault.js';
import { iconHTML } from './home-tree-icons.js';
import { openCollectedForm } from './music-collected.js';
import { openChooseFolder } from './workspace-link-folder.js';
import { directMembers } from './workspace-detail-members.js';

export function sourceLabels(page, items) {
  const labels = new Map();
  function add(kind, title) {
    const clean = title?.trim();
    if (!clean || clean.length > 160 || /[\r\n\t]/.test(clean)) return;
    if (!labels.has(clean.toLowerCase())) labels.set(clean.toLowerCase(), { kind, title: clean });
  }
  for (const item of items || [])
    add({ resource: 'Resource', reference: 'Link', idea: 'Note' }[item.kind] || 'Note', item.title);
  for (const dir of page.directories || []) {
    if (!dir.internal && !dir.missing && dir.source === 'reference')
      add('Folder', dir.name || dir.path?.split(/[\\/]/).pop());
  }
  for (const file of page.files || []) {
    if (
      file.file_meta &&
      !file.vault_reference &&
      file.file_meta.status !== 'missing' &&
      file.file_meta.relative_path !== 'BACKLOG.md'
    )
      add('File', file.title || file.file_meta.name);
  }
  const panel = page.membersPanel;
  if (!panel?.readFailed && panel?.group?.id === page.workspaceId)
    for (const member of directMembers(panel.group)) add('Workspace', member.name);
  return [...labels.values()];
}

// Upload only to this Base's own Files. Ignore any last-used folder in the
// separate Files tab. A lost reply needs reconciliation before another copy.
export async function copySources(id, files, active, request = fetch) {
  let count = 0;
  for (const file of files) {
    if (!active()) return count;
    const body = new FormData();
    body.append('file', file);
    const response = await request('/api/workspaces/' + encodeURIComponent(id) + '/files', {
      method: 'POST',
      body
    });
    const result = await response.json();
    if (!response.ok || result?.workspace !== id || !result.attachment?.id)
      throw Error('Check Files before adding more copies.');
    count++;
  }
  return count;
}

export function folderReceipt({ directory, reused }) {
  const linked = reused ? 'Folder already linked.' : 'Folder linked.';
  if (directory.access === 'write')
    return linked + ' Agents already have permission to change files here.';
  if (directory.access === 'read') return linked + ' Agents have read-only access.';
  return linked + ' Check access in Files.';
}

const sourceChoices = [
  [
    'folder',
    'linked',
    'Link a folder',
    'Agents can read files in place. Existing permissions stay in effect.'
  ],
  ['file', 'file', 'Add files', 'Copy files into this Base where agents can use them.'],
  ['reference', 'linkedFolders', 'Save a URL', 'Keep a private bookmark. Ori won’t open the page.'],
  ['idea', 'pencil', 'Add a note', 'Save a private idea or reminder.'],
  [
    'workspace',
    'workspace',
    'Add an existing workspace',
    'Move a workspace under this Base. Its contents stay separate.'
  ]
];

export function sourcePicker(c, env, section) {
  const { id, active, refresh, busy, render, status, guided } = env;
  const page = c.page;
  const grid = node('div', '', 'guide-sources');
  const detail = node('div', '', 'guide-detail');
  const done = message => {
    if (active()) render(message);
  };
  const collapse = trigger => {
    detail.replaceChildren();
    trigger.focus();
  };
  function files(trigger) {
    const input = node('input');
    input.type = 'file';
    input.multiple = true;
    input.setAttribute('aria-label', 'Files to copy');
    const copy = button('Upload copies', async () => {
      if (!active() || !input.files.length) return;
      busy(true);
      let message;
      try {
        const n = await copySources(id, input.files, active);
        message = n === 1 ? '1 file copied into this Base.' : n + ' files copied into this Base.';
      } catch {
        message = 'Couldn’t confirm every upload. Check Files before adding another copy.';
      } finally {
        if (active()) await page.loadFiles();
        busy(false);
      }
      done(message);
    });
    copy.disabled = true;
    input.onchange = () => {
      copy.disabled = !input.files.length;
    };
    detail.append(
      node('strong', 'Choose files to copy'),
      input,
      button('Cancel', () => collapse(trigger)),
      copy
    );
    input.focus();
  }
  function workspace(trigger) {
    const panel = page.membersPanel;
    if (!panel || panel.readFailed || panel.group?.id !== id)
      return status('Reopen the Base to check your workspaces.');
    const picker = node('div');
    detail.append(
      node('strong', 'Move under this Base'),
      node(
        'p',
        'Adding a workspace changes its parent and can move its folder on disk. The manager gets no access to its contents.'
      ),
      picker
    );
    const offered = panel.renderAddPickerInto(picker, {
      onCancel: () => collapse(trigger),
      onBusy: busy,
      onFailure: reason =>
        status(reason || 'Couldn’t confirm the move. Check Projects before trying again.', true),
      onAdded: () => done('Workspace added to Projects.')
    });
    if (!offered) detail.append(button('Close', () => collapse(trigger)));
    detail.scrollIntoView({ block: 'nearest' });
  }
  function choose(kind, trigger) {
    if (!active()) return;
    detail.replaceChildren();
    if (kind === 'file') return files(trigger);
    if (kind === 'workspace') return workspace(trigger);
    if (kind === 'folder') {
      openChooseFolder({
        workspaceId: id,
        copy: 'Agents in this Base can read files in place. This adds no write access. If agents can already change files here or through a parent folder, they still can. Setup won’t scan the folder.',
        onChosen: async result => {
          if (active()) await page.loadDirectories();
          done(folderReceipt(result));
        }
      });
      return;
    }
    openCollectedForm({
      id,
      kind,
      general: true,
      trigger,
      active,
      done: async message => {
        if (!active()) return;
        await page.loadNotes();
        if (active()) await refresh();
        done(message);
      }
    });
  }
  for (const [key, icon, title, copy] of sourceChoices) {
    const b = button('', () => choose(key, b));
    b.dataset.source = key;
    const heading = node('strong', title);
    heading.insertAdjacentHTML(
      'afterbegin',
      iconHTML(icon, { size: 21, className: 'guide-source-icon' })
    );
    b.append(heading, node('small', copy));
    grid.append(b);
  }
  const labels = sourceLabels(
    page,
    c.baseCollection?.id === id && c.baseCollection.collected?.items
  );
  const available = new Set(labels.map(item => item.title));
  // These are the user's explicit choices in this dialog. A failed refresh
  // must not silently drop them or disguise an old title as a fresh result.
  const earlier = [...env.selected].filter(title => !available.has(title));
  const failed =
    c.baseCollection?.id === id && c.baseCollection.loaded && !c.baseCollection.collected;
  if (failed) {
    section.append(
      node('p', 'Couldn’t refresh notes and links. Your selections are still here.'),
      button('Refresh notes and links', async () => {
        busy(true);
        try {
          await refresh();
        } finally {
          busy(false);
          done('');
        }
      })
    );
  }
  section.append(grid, detail);
  if (earlier.length) {
    section.append(
      node(
        'p',
        'We couldn’t verify the earlier selections below. Uncheck any titles you no longer want to share.'
      )
    );
    labels.unshift(...earlier.map(title => ({ kind: 'Earlier selection', title })));
  }
  if (!labels.length) return;
  const items = node('div', '', 'guide-titles');
  section.append(node('h3', guided ? 'Which titles can I use for suggestions?' : 'In this Base'));
  if (guided)
    section.append(
      node(
        'p',
        'Optional · Choose up to 20. You’ll review them before sending. Pausing clears these checkboxes.'
      )
    );
  for (const { kind, title } of labels) {
    const label = node(guided ? 'label' : 'div');
    if (guided) {
      const box = node('input');
      box.type = 'checkbox';
      box.checked = env.selected.has(title);
      box.onchange = () => {
        if (box.checked && env.selected.size >= 20) {
          box.checked = false;
          status('Choose at most 20 titles.');
        } else if (box.checked) env.selected.add(title);
        else env.selected.delete(title);
      };
      label.append(box);
    }
    label.append(node('span', title), node('small', kind));
    items.append(label);
  }
  section.append(items);
}
