// All source changes go through their existing owner controls. The interview
// can offer titles to share. It never fetches a web page or reads file bodies.
import { node, button } from './personal-vault.js';
import { iconHTML } from './home-tree-icons.js';
import { isHiddenPath } from './home-tree-sources.js';
import { openCollectedForm } from './music-collected.js';
import { openChooseFolder } from './workspace-link-folder.js';
import { directMembers } from './workspace-detail-members.js';

// Overview and setup use the same workspace snapshot. Only Overview needs
// the source identity. Keep paths and IDs out of the guide's material list.
export function baseFileSources(page) {
  const folders = [];
  const files = [];
  for (const dir of page.directories || []) {
    if (dir.internal || dir.missing || dir.source !== 'reference') continue;
    const title = dir.name || dir.path?.split(/[\\/]/).filter(Boolean).pop();
    folders.push({
      kind: 'Folder',
      id: dir.id,
      title,
      itemID: dir.base_collection_id || dir.id,
      marker: dir.base_project_marker,
      access: dir.access
    });
  }
  for (const file of page.files || []) {
    const meta = file.file_meta;
    if (!meta || file.vault_reference || file.deleted_at || meta.status === 'missing') continue;
    if (file.workspace_id && file.workspace_id !== page.workspaceId) continue;
    const path = meta.relative_path;
    if (path === 'BACKLOG.md' || (path && isHiddenPath(path))) continue;
    files.push({ kind: 'File', id: file.id, title: file.title || meta.name, path });
  }
  return { folders, files };
}

// Count saved items separately from shareable names. Two items with the
// same name each count, but only one copy of that name goes into the review.
export function sourceMaterials(page, items) {
  const materials = [];
  function add(kind, title) {
    materials.push({ kind, title: title?.trim() || '' });
  }
  for (const item of items || [])
    add({ resource: 'Resource', reference: 'Link', idea: 'Note' }[item.kind] || 'Note', item.title);
  const { folders, files } = baseFileSources(page);
  for (const item of folders) add(item.kind, item.title);
  for (const item of files) add(item.kind, item.title);
  const panel = page.membersPanel;
  if (page.workspaceId && !panel?.readFailed && panel?.group?.id === page.workspaceId)
    for (const member of directMembers(panel.group)) add('Workspace', member.name);
  return materials;
}

export function materialSummary(materials) {
  const kinds = {
    Folder: 'folder',
    File: 'file',
    Link: 'web link',
    Note: 'note',
    Resource: 'resource',
    Workspace: 'workspace'
  };
  const counts = [];
  for (const [kind, name] of Object.entries(kinds)) {
    const n = materials.filter(item => item.kind === kind).length;
    if (n) counts.push(n + ' ' + name + (n === 1 ? '' : 's'));
  }
  return new Intl.ListFormat('en-GB').format(counts);
}

export function sourceLabels(materials) {
  const labels = new Map();
  for (const item of materials) {
    const name = item.title;
    if (!name || [...name].length > 160 || /\p{Cc}/u.test(name)) continue;
    if (!labels.has(name.toLowerCase())) labels.set(name.toLowerCase(), item);
  }
  return [...labels.values()];
}

const maxNames = 20;

// Keep the overflow out of this request even after another name is removed.
// Only an explicit Include can bring a name back into the review.
export function reviewNames(labels, omitted) {
  const included = [];
  const excluded = [];
  for (const item of labels) {
    const key = item.title.toLowerCase();
    if (included.length === maxNames) omitted.add(key);
    if (omitted.has(key)) excluded.push(item);
    else included.push(item);
  }
  return { included, excluded };
}

function nameRow({ kind, title }) {
  const row = node('div', '', 'guide-name');
  row.append(node('span', title), node('small', kind));
  return row;
}

export function reviewNameList(section, plan, change) {
  const { included, excluded } = plan;
  if (!included.length && !excluded.length) return;
  const list = node('div', '', 'guide-sharing');
  const heading = node('div', '', 'guide-name-heading');
  heading.append(node('h3', 'Names to share (' + included.length + ')'));
  if (included.length > 1) heading.append(button('Remove all', () => change(included, false)));
  list.append(heading);
  if (included.length) {
    list.append(
      node('small', 'Remove a name to leave it out of this request. Everything stays in your Base.')
    );
    for (const item of included) {
      const row = nameRow(item);
      const remove = button('Remove', () => change([item], false));
      remove.setAttribute('aria-label', 'Remove ' + item.title + ' from suggestions');
      row.append(remove);
      list.append(row);
    }
  } else {
    list.append(node('p', 'I’ll use your goal alone. All your items stay in this Base.'));
  }
  if (excluded.length) {
    const details = node('details');
    details.append(node('summary', 'Left out (' + excluded.length + ')'));
    const full = included.length === maxNames;
    if (full)
      list.append(node('small', 'You can share up to 20 names. Remove one to include another.'));
    for (const item of excluded) {
      const row = nameRow(item);
      const include = button('Include', () => change([item], true));
      include.setAttribute('aria-label', 'Include ' + item.title + ' in suggestions');
      include.disabled = full;
      row.append(include);
      details.append(row);
    }
    list.append(details);
  }
  section.append(list);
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
    'Link folders',
    'Agents can read files in place. Existing permissions stay in effect.'
  ],
  ['file', 'file', 'Add files', 'Copy files into this Base where agents can use them.'],
  [
    'reference',
    'linkedFolders',
    'Save a link',
    'Keep a private bookmark. Ori won’t open the page.'
  ],
  ['idea', 'pencil', 'Write a note', 'Save a private idea or reminder.'],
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
    if (key === 'workspace' && env.collecting) continue;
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
  const materials = sourceMaterials(
    page,
    c.baseCollection?.id === id && c.baseCollection.collected?.items
  );
  const failed =
    c.baseCollection?.id === id && c.baseCollection.loaded && !c.baseCollection.collected;
  if (failed) {
    section.append(
      node('p', 'Couldn’t refresh notes and links. They’re missing from this view.'),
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
  } else if (guided && materials.length) {
    section.append(node('p', 'You’ve added ' + materialSummary(materials) + '.', 'guide-counts'));
  } else {
    section.append(
      node('p', 'Add anything useful. Each item stays in this Base even if you leave setup.')
    );
  }
  if (env.collecting) grid.classList.add('guide-collection');
  section.append(grid, detail);
  const labels = sourceLabels(materials);
  if (guided && !env.collecting) return labels;
  if (!labels.length) return;
  const items = node('div', '', 'guide-titles');
  section.append(node('h3', 'In this Base (' + labels.length + ')'));
  for (const item of labels) items.append(nameRow(item));
  section.append(items);
}
