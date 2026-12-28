// The same owner-only notes as Music, without a provider, song picker or
// library. The workspace's canonical members panel owns the projects.
import { roomHTML, studyObjects } from './base-room.js';
import { openMusicProject } from './music-project.js';
import { collectedPanel } from './music-base-overview.js';
import { openCollected, openCollectedForm, readCollected } from './music-collected.js';

export function interestBaseHTML(c) {
  if (!c.page?.interestBase || !c.isGroupWorkspace()) return '';
  const state = c.baseCollection;
  const ready = state?.id === c.workspaceId() && state.notes === c.page.notes && state.loaded;
  const collection = ready
    ? collectedPanel({ collected: state.collected })
    : '<p class="music-base-collected" role="status">Loading ideas and references…</p>';
  const hire = c.baseManagerRole()
    ? '<button type="button" data-home-press="hire-manager" data-cmd-roster-offer data-cmd-hire-role="group-manager" aria-haspopup="dialog">Hire a manager</button>'
    : '';
  const actions = `<div class="home-experience-actions">
      <details class="music-add"><summary>Add to Base</summary><div>
        <button type="button" data-home-press="add-idea">Idea</button>
        <button type="button" data-home-press="add-reference">Web reference</button>
        <button type="button" data-home-press="add-project">New project</button>
      </div></details>
      <button type="button" data-home-press="idea">Add idea</button>
      <button type="button" data-home-press="reference">Save link</button>
      <button type="button" data-home-press="project">Start project</button>
      ${hire}
    </div>`;
  const room = roomHTML({
    title: 'Study',
    actions,
    objects: studyObjects,
    art: '<img src="/icons/base-study.svg" alt="Study with a pinboard above the desk and a project cabinet on the right">'
  });
  return `<div class="interest-base home-experience">${room}${collection}</div>`;
}

export function bindInterestBase(c, root) {
  const host = root.querySelector('.interest-base');
  if (!host) return;
  const id = c.workspaceId();
  const active = () => c.active && c.workspaceId() === id && c.page.interestBase;
  const focus = press => {
    if (!active()) return;
    const panel = c.container.querySelector('.interest-base');
    const button = [...(panel?.querySelectorAll('[data-home-press]') || [])].find(
      el => el.dataset.homePress === press
    );
    (button || panel?.querySelector('h3'))?.focus();
  };

  // Reuse a read through Overview redraws. Invalidate it when the workspace
  // reloads its notes, and never publish an older response over a newer one.
  if (c.baseCollection?.id !== id || c.baseCollection.notes !== c.page.notes) {
    const state = { id, notes: c.page.notes, loaded: false };
    c.baseCollection = state;
    state.read = readCollected(id)
      .then(page => ({ ...page, items: page.items.slice(0, 5) }))
      .catch(() => null)
      .then(collected => {
        state.collected = collected;
        state.loaded = true;
        if (active() && c.baseCollection === state) c.render();
      });
  }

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
    const press = trigger.dataset.homePress.replace(/^add-/, '');
    if (press === 'hire-manager') {
      const row = c.baseManagerRole();
      if (row) c.openRoleCreateModal(row.roleId, row);
      return;
    }
    const common = {
      id,
      trigger,
      active,
      restoreFocus: () => {
        if (menu && active()) c.container.querySelector('.interest-base summary')?.focus();
        else focus(press);
      }
    };
    const startProject = initialItem => openMusicProject({ ...common, general: true, initialItem });
    if (press === 'project') startProject();
    else if (press === 'idea' || press === 'reference') {
      openCollectedForm({
        ...common,
        kind: press,
        general: true,
        done: async (message, itemId) => {
          if (!active()) return;
          await c.page.loadNotes();
          if (!active()) return;
          c.render();
          await c.baseCollection?.read;
          if (!active()) return;
          const status = c.container.querySelector('.interest-base .music-collected-status');
          if (status) status.textContent = message;
          focus('collected-' + itemId);
        }
      });
    } else if (/^collected(-|$)/.test(press)) {
      await openCollected({
        ...common,
        slug: c.workspaceSlug(),
        itemId: press.slice('collected-'.length),
        writable: false,
        startProject
      });
    }
  });
}
