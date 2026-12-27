// One read-only view of the visible tree. Membership follows saved IDs. The
// server supplies navigation labels, independently of setup and map artwork.
import { workspaceRootURL } from './workspace-routes.js';
import { chromeText as escape } from './workspace-command-chrome.js';
import { prepareVisit } from './base-place.js';
import { isGroupWorkspace, isBase } from './workspace-map-snapshot.js';

export { isBase };

const everyday = row =>
  !isGroupWorkspace(row) && ['desktop', 'documents', 'downloads'].includes(row.navigation_kind);

const paths = {
  home: 'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
  base: 'M3 7 12 3l9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
  folder: 'M3 5h7l2 3h9v12H3z',
  group: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
  workspace: 'M5 3h10l4 4v14H5z M9 11h6 M9 15h4'
};

function icon(kind) {
  return `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.7"><path d="${paths[kind]}"/></svg>`;
}

export function destinationHTML(tree, currentId = '', expanded = new Map()) {
  const seen = new Set();
  const sections = new Map(['', 'Bases', 'Everyday folders', 'Workspaces'].map(k => [k, []]));
  const current = id => (id === currentId ? ' aria-current="page"' : '');
  function item(row) {
    if (!row?.id || seen.has(row.id)) return '';
    const foundBefore = seen.has(currentId);
    seen.add(row.id);
    const id = escape(row.id);
    const label = escape(row.name || row.folder_slug || 'Untitled');
    const kind = isBase(row)
      ? 'base'
      : isGroupWorkspace(row)
        ? 'group'
        : everyday(row)
          ? 'folder'
          : 'workspace';
    const children = (Array.isArray(row.children) ? row.children : []).map(item).filter(Boolean);
    const onPath = !foundBefore && seen.has(currentId);
    const open = expanded.get(row.id) ?? (kind === 'base' || onPath);
    const arrow = children.length
      ? `<button type="button" data-expand="${id}" aria-label="Workspaces in ${label}" aria-expanded="${open}"><svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14"><path d="m5 3 4 4-4 4" stroke="currentColor" stroke-width="1.6" fill="none"/></svg></button>`
      : '';
    const title =
      kind === 'base'
        ? 'Base'
        : kind === 'group'
          ? 'Group'
          : kind === 'folder'
            ? 'Linked folder'
            : 'Workspace';
    const url =
      row.folder_slug?.trim() &&
      workspaceRootURL(row.folder_slug, { search: kind === 'base' ? 'mode=details' : '' });
    const link = url ? `href="${escape(url)}"` : 'aria-disabled="true"';
    const count =
      kind === 'base'
        ? `<small>${children.length}<span class="visually-hidden"> ${children.length === 1 ? 'workspace' : 'workspaces'}</span></small>`
        : '';
    return `<li><div class="destination-row">${arrow}<a data-destination="${id}" ${link}${current(row.id)} title="${label} · ${title}">${icon(kind)}<span>${label}</span>${count}</a></div>${
      children.length ? `<ul${open ? '' : ' hidden'}>${children.join('')}</ul>` : ''
    }</li>`;
  }
  for (const row of tree || []) {
    if (!row) continue;
    const section =
      row.designation === 'personal_hq'
        ? ''
        : isBase(row)
          ? 'Bases'
          : everyday(row)
            ? 'Everyday folders'
            : 'Workspaces';
    const html = item(row);
    if (html) sections.get(section).push(html);
  }
  return (
    `<a href="/?view=map" data-destination=""${current('')}>${icon('home')}<span>Home</span></a>` +
    [...sections]
      .map(([name, rows]) =>
        rows.length ? `${name ? `<h3>${name}</h3>` : ''}<ul>${rows.join('')}</ul>` : ''
      )
      .join('')
  );
}

function mount(host) {
  const expanded = new Map();
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'modern-btn modern-btn-secondary destination-menu';
  trigger.textContent = 'Places';
  trigger.setAttribute('aria-haspopup', 'dialog');
  trigger.setAttribute('aria-controls', 'destinationDrawer');
  const slot = document.querySelector('.ori-navbar-left') || host;
  slot.prepend(trigger);
  const drawer = document.createElement('dialog');
  drawer.id = 'destinationDrawer';
  drawer.setAttribute('aria-label', 'Places');
  drawer.innerHTML =
    '<button type="button" class="modern-btn modern-btn-secondary" autofocus>Close</button>';
  host.append(drawer);
  const nav = document.createElement('nav');
  nav.className = 'destinations';
  nav.setAttribute('aria-label', 'Places');
  host.append(nav);
  trigger.onclick = () => {
    drawer.append(nav);
    drawer.showModal();
    nav.querySelector('[aria-current]')?.focus();
  };
  drawer.querySelector('button').onclick = () => drawer.close();
  drawer.onclose = () => {
    if (!drawer.open) host.append(nav);
  };
  window.matchMedia('(min-width: 75rem)').addEventListener('change', () => drawer.close());
  window.addEventListener('pagehide', () => drawer.close());
  nav.addEventListener('click', event => {
    const button = event.target.closest('[data-expand]');
    if (!button) {
      const link = event.target.closest('a[data-destination][href]');
      if (
        link &&
        !event.defaultPrevented &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.button
      )
        prepareVisit(link.dataset.destination);
      return;
    }
    const open = button.getAttribute('aria-expanded') !== 'true';
    button.setAttribute('aria-expanded', String(open));
    expanded.set(button.dataset.expand, open);
    button.parentElement.nextElementSibling.hidden = !open;
  });
  let previous;
  return (tree, current) => {
    trigger.hidden = host.hidden;
    if (host.hidden) drawer.close();
    const html = tree
      ? destinationHTML(tree, current, expanded)
      : '<a href="/?view=map">Home</a><p>Places unavailable. Reload to try again.</p>';
    if (html === previous) return;
    previous = html;
    const focus = nav.contains(document.activeElement) && document.activeElement.dataset;
    const scroll = nav.scrollTop;
    nav.innerHTML = html;
    nav.scrollTop = scroll;
    if (focus) {
      const target = focus.expand
        ? `[data-expand="${CSS.escape(focus.expand)}"]`
        : `[data-destination="${CSS.escape(focus.destination || '')}"]`;
      (nav.querySelector(target) || nav.querySelector('a'))?.focus({ preventScroll: true });
    }
  };
}

let render;
// The cockpit and the detail page already own tree reads, including refreshes.
// No separate request or second cache for the sidebar.
export function showDestinations(tree, current = '') {
  const host = globalThis.document?.querySelector?.('[data-workspace-navigation]');
  if (!host) return;
  host.hidden = Array.isArray(tree) && !tree.length;
  if (host.hidden && !render) return;
  render ??= mount(host);
  render(Array.isArray(tree) ? tree : null, current);
}
