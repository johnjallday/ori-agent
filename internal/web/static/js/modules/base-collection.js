import { chromeText as text } from './workspace-command-chrome.js';
import { iconHTML } from './home-tree-icons.js';
import { baseFileSources } from './base-guide-sources.js';
import { updateBaseRoom } from './music-collected.js';
import { reviewRows } from './base-groups.js';

function entries(page, view) {
  const { folders, files } = baseFileSources(page);
  const rows = [];
  for (const item of view?.items || []) {
    const kind = { idea: 'Note', reference: 'Link', resource: 'Resource' }[item.kind];
    if (kind)
      rows.push({
        ...item,
        kind,
        type: 'note',
        icon: item.kind === 'idea' ? 'pencil' : 'linkedFolders'
      });
  }
  for (const folder of folders) {
    if (!folder.id) continue;
    const project = view?.collection?.interest === 'code' && Boolean(folder.marker);
    rows.push({
      ...folder,
      type: 'folder',
      icon: 'linked',
      project,
      kind: project ? folder.marker : 'Linked folder',
      star: project && !!view.collection.stars?.[folder.itemID]
    });
  }
  for (const file of files) {
    if (file.id && file.path)
      rows.push({ ...file, type: 'file', kind: 'File in this Base', icon: 'file' });
  }
  return reviewRows(
    rows.map(row => ({
      ...row,
      key: row.type + ':' + (row.itemID || row.id),
      title: row.title || row.kind
    }))
  );
}

function rowHTML(row) {
  const id = text(row.id);
  const title = text(row.title);
  const star = row.project
    ? `<button type="button" data-home-press="star-${text(row.itemID)}" class="collection-star"
    aria-label="${row.star ? 'Unstar' : 'Star'} ${title}" aria-pressed="${row.star}">${row.star ? '★' : '☆'}</button>`
    : '';
  const access =
    row.type !== 'folder'
      ? ''
      : row.access === 'write'
        ? ' · Read and write'
        : row.access === 'read'
          ? ' · Read only'
          : '';
  const remove = { note: 'Delete', file: 'Trash', folder: 'Unlink' }[row.type];
  return `<div class="base-entry">
    ${star}<button type="button" class="collection-open" data-home-press="base-${row.type}-${id}" title="${title}">
    ${iconHTML(row.icon, { size: 20, className: 'guide-source-icon' })}<span><strong>${title}</strong><small>${text(row.detail)}${access}</small></span></button>
    <button type="button" class="collection-remove" data-remove-entry="${row.type}" data-entry-id="${id}" aria-label="${remove} ${title}">${remove}</button></div>`;
}

export function collectionHTML(c, view) {
  const page = c.page;
  if (!page.workspace?.id || page.workspace.id !== c.workspaceId()) return '';
  const rows = entries(page, view);
  if (!rows.length) return '';
  const code = view?.collection?.interest === 'code';
  const count = rows.filter(row => row.project).length;
  const filter =
    c.baseFilter?.id === page.workspace.id ? c.baseFilter.value : count ? 'all' : 'ideas';
  const choices = [
    ['all', 'All projects', count],
    ['active', 'Active projects', rows.filter(row => row.star).length],
    ['ideas', 'Ideas & references', rows.length - count]
  ];
  const tabs = code
    ? `<div class="collection-filters" role="group" aria-label="Show materials">${choices
        .map(
          ([key, name, n]) =>
            `<button type="button" data-home-press="show-${key}" aria-pressed="${key === filter}">${name} <span>${n}</span></button>`
        )
        .join('')}</div>`
    : '';
  // Membership is by source identity. Removed entries never leave behind
  // empty sections, and a new item of the same name never inherits a group.
  const groups = new Map();
  const other = [];
  for (const row of rows) {
    if (code && !(filter === 'active' ? row.star : filter === 'ideas' ? !row.project : row.project))
      continue;
    const group = view?.collection?.groups?.[row.key];
    if (!group) other.push(row);
    else {
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push(row);
    }
  }
  const block = (name, items) =>
    `<div class="collection-group">${name ? '<h4>' + text(name) + '</h4>' : ''}${items.map(rowHTML).join('')}</div>`;
  const content =
    [...groups].map(([key, items]) => block(key, items)).join('') +
    (other.length ? block(groups.size ? 'Other items' : '', other) : '');
  const empty =
    filter === 'active'
      ? 'Star a project in All projects to keep it here.'
      : filter === 'ideas'
        ? 'Add a file, note, link or reference to see it here.'
        : 'Choose project folders to see them here.';
  return `<section class="home-experience-panel base-files" aria-label="Base collection">
    <header><h3 tabindex="-1">Your collection (${rows.length})</h3>
    <div>${rows.some(row => row.type !== 'note') ? '<button type="button" data-home-press="base-files">View all in Files</button>' : ''}
    <button type="button" data-home-press="add-sources">Add materials</button></div></header>
    ${tabs}<div class="collection-list">${content || '<p>' + empty + '</p>'}</div><div role="status"></div></section>`;
}

export async function removeEntry(c, view, trigger, env) {
  const { active, id, refresh } = env;
  if (!active() || trigger.disabled || c.page.workspace?.id !== id) return;
  const row = entries(c.page, view).find(
    item => item.type === trigger.dataset.removeEntry && item.id === trigger.dataset.entryId
  );
  if (!row) return;
  trigger.disabled = true;
  try {
    if (row.type === 'folder') {
      if (!(await c.page.deleteDirectory(row.id))) return;
    } else if (row.type === 'file') {
      if (!window.confirm('Move “' + row.title + '” in this Base to Trash?')) return;
      const res = await fetch(
        '/api/workspaces/' +
          encodeURIComponent(id) +
          '/attachments/' +
          encodeURIComponent(row.id) +
          '/trash',
        { method: 'PATCH' }
      );
      if (!res.ok) throw Error('Couldn’t move this file to Trash. Check Files before retrying.');
      if (active()) await c.page.loadFiles();
    } else {
      if (
        !row.delete_review ||
        !window.confirm(
          'Permanently delete “' + row.title + '” from this Base, including its saved note file?'
        )
      )
        return;
      await updateBaseRoom(id, { note_id: row.id, delete_review: row.delete_review });
      if (active()) await c.page.loadNotes();
    }
    if (active()) await refresh();
    if (active())
      c.container.querySelector('.base-files h3, .interest-base .music-add summary')?.focus();
  } catch (error) {
    const status = active() && c.container.querySelector('.base-files [role="status"]');
    if (status) status.textContent = error.message;
  } finally {
    trigger.disabled = false;
  }
}
