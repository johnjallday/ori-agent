// General Bases share Music's private collection and explicit copy review.
// Appearance changes labels only. It cannot activate a plugin or import places.
import { chromeText as text } from './workspace-command-chrome.js';
import { roomHTML, studyObjects, travelObjects } from './base-room.js';
import { baseGuideHTML, bindBaseGuide } from './base-guide.js';
import { baseFileSources } from './base-guide-sources.js';
import { iconHTML } from './home-tree-icons.js';
import { openMusicProject } from './music-project.js';
import { collectedPanel } from './music-base-overview.js';
import {
  openCollected,
  openCollectedForm,
  readBaseRoom,
  updateBaseRoom
} from './music-collected.js';

const press = (key, label) =>
  `<button type="button" data-home-press="${text(key)}">${text(label)}</button>`;

function shelf(items, travel, desk) {
  const heading = desk ? 'Current focus' : travel ? 'Saved places' : 'Resources';
  const resource = travel ? 'place' : 'resource';
  const rows = items
    .map(item => {
      const action = item.pinned ? 'Remove from Current focus' : 'Pin to Current focus';
      return `<li><button type="button" data-home-press="${desk ? 'focus' : 'resource'}-${text(item.id)}"><span><strong>${text(item.title)}</strong></span></button>
      <button type="button" class="base-pin" aria-label="${action} · ${text(item.title)}" data-home-press="${desk ? 'desk' : 'shelf'}-pin-${text(item.id)}">${item.pinned ? 'Unpin' : 'Pin'}</button></li>`;
    })
    .join('');
  const intro = desk
    ? 'Pin a ' + resource + ' from the bookshelf to keep it on your desk.'
    : travel
      ? 'Save a place here when you choose. Your My Places list stays separate.'
      : 'Save a book, a technique or anything you want to return to.';
  return `<section class="home-experience-panel ${desk ? 'base-focus' : 'base-shelf'}"><header><h3 tabindex="-1">${heading} (${items.length})</h3></header>
    ${rows ? `<ul>${rows}</ul>` : `<p>${intro}</p>`}
    ${desk ? '' : press('resource', travel ? 'Save place' : 'Save resource')}
    <p role="status"></p></section>`;
}

// Leave room for both kinds, even on a Base with many links or uploads.
function baseFilesHTML(c) {
  const page = c.page;
  if (!page.workspace?.id || page.workspace.id !== c.workspaceId()) return '';
  const sources = baseFileSources(page);
  const folders = sources.folders.filter(item => item.id);
  const files = sources.files.filter(item => item.id && item.path);
  const count = folders.length + files.length;
  if (!count) return '';
  const links = folders.slice(-Math.max(2, 4 - files.length)).reverse();
  const visible = links.concat(files.slice(links.length - 4).reverse());
  const rows = visible
    .map(item => {
      const folder = item.kind === 'Folder';
      const name = text(item.title || item.kind);
      const icon = iconHTML(folder ? 'linked' : 'file', {
        size: 20,
        className: 'guide-source-icon'
      });
      return `<button type="button" data-home-press="base-${folder ? 'folder' : 'file'}-${text(item.id)}" title="${name}">
      ${icon}<span><strong>${name}</strong><small>${folder ? 'Linked folder' : 'File in this Base'}</small></span>
      ${iconHTML('caretRight', { size: 16, className: 'guide-source-icon' })}</button>`;
    })
    .join('');
  return `<section class="home-experience-panel base-files" aria-label="Folders and files">
    <header><h3>Folders &amp; files (${count})</h3>${press('base-files', 'View all in Files')}</header>
    <div>${rows}</div></section>`;
}

const baseInterests = {
  '': 'General',
  code: 'Software Development',
  travel: 'Travel',
  manuscript: 'Writing',
  notes: 'Personal Knowledge',
  corpus: 'Research',
  finance: 'Personal Finance',
  learning: 'Learning'
};

export function interestBaseHTML(c) {
  if (!c.page?.interestBase || !c.isGroupWorkspace()) return '';
  const state = c.baseCollection;
  const ready = state?.id === c.workspaceId() && state.notes === c.page.notes && state.loaded;
  const view = ready && state.collected;
  const travel = view?.appearance === 'travel';
  const resources = view && view.items.filter(item => item.kind === 'resource');
  const board = view && view.items.filter(item => item.kind !== 'resource');
  const hire = c.baseManagerRole()
    ? '<button type="button" data-home-press="hire-manager" data-cmd-roster-offer data-cmd-hire-role="group-manager" aria-haspopup="dialog">Hire a manager</button>'
    : '';
  const add = view
    ? `<details class="music-add"><summary>Add to Base</summary><div>
      ${press('add-sources', 'Folders, files & workspaces')}
      ${press('add-resource', travel ? 'Place' : 'Resource')}
      ${press('add-idea', travel ? 'Trip idea' : 'Idea')}
      ${press('add-reference', 'Web reference')}
      ${press('add-project', travel ? 'New trip' : 'New project')}
      </div></details>
      ${press('idea', travel ? 'Add trip idea' : 'Add idea')}
      ${press('reference', 'Save link')}
      ${press('project', travel ? 'Start trip' : 'Start project')}`
    : '';
  const selector = view
    ? `<label>Interest <select data-room-control="interest">${Object.entries(baseInterests)
        .map(
          ([key, label]) =>
            `<option value="${key}" ${key === (view.collection?.interest || '') ? 'selected' : ''}>${label}</option>`
        )
        .join('')}</select></label>
      <label>Appearance <select data-room-control="appearance">
      <option value="study">Study</option><option value="travel" ${travel ? 'selected' : ''}>Travel</option>
    </select></label>`
    : '';
  const room = roomHTML({
    title: travel ? 'Travel' : 'Study',
    actions: `<div class="home-experience-actions">${selector}${add}${hire}</div>`,
    objects: travel ? travelObjects : studyObjects,
    art: `<img src="/icons/base-study.svg${travel ? '#travel' : ''}" alt="Bookshelf on the left, pinboard above the desk and project cabinet on the right">`
  });
  const panels = view
    ? collectedPanel(
        { collected: { items: board, total: board.length } },
        travel ? 'Trip ideas & links' : 'Ideas & references'
      ) +
      shelf(resources, travel, false) +
      shelf(
        resources.filter(item => item.pinned),
        travel,
        true
      )
    : ['music-base-collected', 'base-shelf', 'base-focus']
        .map(
          name => `<section class="home-experience-panel ${name}">
    <p role="status">${ready ? 'Your collection could not be read.' : 'Loading your collection…'}</p>${ready ? press('retry', 'Try again') : ''}</section>`
        )
        .join('');
  return `<div class="interest-base home-experience">${baseGuideHTML(c)}${baseFilesHTML(c)}${room}<div class="base-material">${panels}</div></div>`;
}

// A late read must never replace another room's contents or a later save.
export function loadBaseRoom(c) {
  const id = c.workspaceId();
  if (c.baseCollection?.id === id && c.baseCollection.notes === c.page.notes)
    return c.baseCollection.read;
  const state = { id, notes: c.page.notes, loaded: false };
  c.baseCollection = state;
  state.read = readBaseRoom(id)
    .catch(() => null)
    .then(collected => {
      state.collected = collected;
      state.loaded = true;
      if (c.active && c.workspaceId() === id && c.page.interestBase && c.baseCollection === state)
        c.render();
    });
  return state.read;
}

export function bindInterestBase(c, root) {
  const host = root.querySelector('.interest-base');
  if (!host) return;
  const id = c.workspaceId();
  const active = () => c.active && c.workspaceId() === id && c.page.interestBase;
  const focus = key => {
    if (!active()) return;
    const panel = c.container.querySelector('.interest-base');
    const button = [...(panel?.querySelectorAll('[data-home-press]') || [])].find(
      el => el.dataset.homePress === key
    );
    (
      button ||
      panel?.querySelector('.base-room-sheet[open] h3, .base-room-side h3') ||
      panel?.querySelector('summary')
    )?.focus();
  };
  void loadBaseRoom(c);
  const view = c.baseCollection.collected;
  const refresh = async () => {
    c.baseCollection = null;
    await loadBaseRoom(c);
  };
  bindBaseGuide(c, host, { id, active, refresh });
  const update = async (trigger, change) => {
    // Each note receives an absolute pin state. Keep the other controls usable.
    if (!active() || !view || trigger.disabled) return;
    trigger.disabled = true;
    try {
      await updateBaseRoom(id, change);
      if (!active()) return;
      await refresh();
      if (!active()) return;
      if ('interest' in change)
        c.container.querySelector('[data-room-control="interest"]')?.focus();
      else if (change.appearance)
        c.container.querySelector('[data-room-control="appearance"]')?.focus();
      else focus(trigger.dataset.homePress);
    } catch (error) {
      if (!active()) return;
      const panel = c.container.querySelector(
        '.base-room-sheet[open],.base-room-side:not(:empty),.base-material'
      );
      const status = panel?.querySelector('[role="status"]');
      if (status) status.textContent = error.message;
      if ('interest' in change) trigger.value = view.collection?.interest || '';
      if (change.appearance) trigger.value = view.appearance;
    } finally {
      trigger.disabled = false;
    }
  };
  host.querySelector('select[data-room-control="interest"]')?.addEventListener('change', event => {
    void update(event.target, { interest: event.target.value, revision: view.collection_revision });
  });
  host
    .querySelector('select[data-room-control="appearance"]')
    ?.addEventListener('change', event => {
      void update(event.target, { appearance: event.target.value });
    });
  host.addEventListener('keydown', event => {
    const menu = event.key === 'Escape' && event.target.closest('.music-add[open]');
    if (!menu) return;
    event.stopPropagation();
    menu.open = false;
    menu.querySelector('summary').focus();
  });
  host.addEventListener('click', async event => {
    const trigger = event.target.closest('[data-home-press]');
    if (!trigger || !active()) return;
    const menu = trigger.closest('.music-add');
    if (menu) menu.open = false;
    const action = trigger.dataset.homePress.replace(/^add-/, '');
    if (action === 'hire-manager') {
      const row = c.baseManagerRole();
      if (row) c.openRoleCreateModal(row.roleId, row);
      return;
    }
    if (action === 'base-files') {
      c.setCommandViewMode('files');
      return c.filesView?.revealContents();
    }
    const entry = action.match(/^base-(folder|file)-(.+)$/);
    if (entry && c.page.workspace?.id === id) {
      const { folders, files } = baseFileSources(c.page);
      if (entry[1] === 'folder') {
        if (folders.some(folder => folder.id === entry[2])) c.openFilesAtFolder(entry[2]);
      } else {
        const file = files.find(item => item.id === entry[2]);
        if (file?.path) c.openFilesAtStored(file.path);
      }
      return;
    }
    if (action === 'retry') return refresh();
    if (!view) return;
    const pin = action.match(/^(?:desk|shelf)-pin-(.+)$/);
    if (pin) {
      const item = view.items.find(row => row.kind === 'resource' && row.id === pin[1]);
      if (item) await update(trigger, { note_id: item.id, pinned: !item.pinned });
      return;
    }
    const common = {
      id,
      trigger: menu?.querySelector('summary') || trigger,
      active,
      restoreFocus: () => {
        if (menu && active()) c.container.querySelector('.interest-base summary')?.focus();
        else focus(action);
      }
    };
    const startProject = initialItem => openMusicProject({ ...common, general: true, initialItem });
    if (action === 'project') startProject();
    else if (['idea', 'reference', 'resource'].includes(action)) {
      openCollectedForm({
        ...common,
        kind: action,
        general: true,
        travel: view.appearance === 'travel',
        done: async (message, itemId) => {
          if (!active()) return;
          c.baseRoom.selected = action === 'resource' ? 'shelf' : 'board';
          await c.page.loadNotes();
          if (!active()) return;
          await loadBaseRoom(c);
          if (!active() || !c.baseCollection?.collected) return;
          const status = c.container.querySelector(
            action === 'resource'
              ? '.base-shelf [role="status"]'
              : '.interest-base .music-collected-status'
          );
          if (status) status.textContent = message;
          if (
            action === 'resource' &&
            window.matchMedia('(max-width: 900px)').matches &&
            !c.baseRoom.open
          )
            c.container.querySelector('[data-room-control="link-shelf"]')?.click();
          focus((action === 'resource' ? 'resource-' : 'collected-') + itemId);
        }
      });
    } else if (/^(collected|focus|resource)(-|$)/.test(action)) {
      await openCollected({
        ...common,
        slug: c.workspaceSlug(),
        itemId: action.replace(/^[^-]+-?/, ''),
        section: action.startsWith('collected') ? 'board' : 'shelf',
        travel: view.appearance === 'travel',
        writable: false,
        startProject
      });
    }
  });
}
