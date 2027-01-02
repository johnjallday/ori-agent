// One read-only view of the visible tree. Membership follows saved IDs. The
// server supplies navigation labels, independently of setup and map artwork.
import { workspaceRootURL } from './workspace-routes.js';
import { chromeText as escape } from './workspace-command-chrome.js';
import { prepareVisit } from './base-place.js';
import { isGroupWorkspace, isBase } from './workspace-map-snapshot.js';
import {
  categoryPlaces,
  categoryRequest,
  personalHQ,
  relatedWorkspaces
} from './category-places.js';

export { isBase };

const everyday = row =>
  !isGroupWorkspace(row) && ['desktop', 'documents', 'downloads'].includes(row.navigation_kind);

const paths = {
  add: 'M12 4v16 M4 12h16',
  arrow: 'M9 5l7 7-7 7',
  home: 'M3 10 12 3l9 7v10H3z M9 20v-7h6v7',
  base: 'M3 7 12 3l9 4-9 4z M3 12l9 4 9-4 M3 17l9 4 9-4',
  folder: 'M3 5h7l2 3h9v12H3z',
  group: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v6H3z M14 15h7v6h-7z',
  workspace: 'M5 3h10l4 4v14H5z M9 11h6 M9 15h4'
};

function icon(kind) {
  return `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round" stroke-width="1.7"><path d="${paths[kind]}"/></svg>`;
}

function categoryHTML(entries, open, expanded, hasIdeas) {
  if (!entries.length) return '';
  const items = entries.map(({ name, count, findings }) => {
    const noun = findings === 1 ? 'finding' : 'findings';
    const findingBadge = Number.isInteger(findings)
      ? `<small title="${findings} saved ${noun}">${findings}<span class="visually-hidden"> ${noun}</span></small>`
      : '';
    const label = escape(name);
    const shown = expanded.has(name);
    const totals = expanded.get(name);
    const shortcut = (action, title, total) => {
      const badge = Number.isInteger(total) ? `<small>${total}</small>` : '';
      return `<li><button type="button" data-category-${action}="${label}" aria-haspopup="dialog"><span>${title}</span>${badge}</button></li>`;
    };
    return `<li class="category-place">
      <div class="category-place-row">
        <button type="button" data-category-toggle="${label}" aria-expanded="${shown}" aria-label="Shortcuts for ${label}">${icon('arrow')}</button>
        <button type="button" data-category="${label}" title="${label}" aria-haspopup="dialog"><span>${label}</span>${findingBadge}</button>
      </div>
      ${
        shown
          ? `<ul aria-label="${label}">
        ${shortcut('findings', 'Findings', findings)}
        ${shortcut('folders', 'Connected folders', count)}
        ${hasIdeas ? shortcut('ideas', 'Ideas', totals?.ideas) : ''}
        ${hasIdeas ? shortcut('saved', 'Saved ideas', totals?.saved) : ''}
      </ul>`
          : ''
      }
    </li>`;
  });
  return `<div class="destination-categories">
    <h3><button type="button" data-categories-toggle aria-expanded="${open}">${icon('arrow')}Categories</button></h3>
    <button type="button" data-category-create aria-label="New category" title="New category" aria-haspopup="dialog">${icon('add')}</button>
    </div><ul${open ? '' : ' hidden'}>${items.join('')}</ul>`;
}

export function destinationHTML(
  tree,
  currentId = '',
  expanded = new Map(),
  categories = [],
  categoriesOpen = true,
  expandedCategories = new Map(),
  hasIdeas = true
) {
  const seen = new Set();
  const sections = new Map(
    ['', 'Bases', 'Everyday folders', 'Categories', 'Workspaces'].map(k => [k, []])
  );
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
    const section = personalHQ(row)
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
      .map(([name, rows]) => {
        if (name === 'Categories')
          return categoryHTML(categories, categoriesOpen, expandedCategories, hasIdeas);
        return rows.length ? `${name ? `<h3>${name}</h3>` : ''}<ul>${rows.join('')}</ul>` : '';
      })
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
  let tree, current, hq;
  let categories = [];
  let categoriesOpen = true;
  // Each expansion belongs only to this page and the current Assistant.
  // Never put paths, project names or edited requests in Places.
  const expandedCategories = new Map();
  let pendingCounts;
  async function refreshCounts() {
    pendingCounts?.abort();
    const pa = window.PersonalAssistantPanel?._state?.personalAssistant;
    if (
      !hq ||
      !expandedCategories.size ||
      !categoriesOpen ||
      !pa?.assistant_id ||
      pa.hq_workspace_id !== hq ||
      document.hidden
    )
      return;
    pendingCounts = new AbortController();
    const { signal } = pendingCounts;
    let counts;
    try {
      ({ counts } = await categoryRequest(
        hq,
        'ideas',
        {
          idea: { assistant_id: pa.assistant_id, counts_only: true }
        },
        signal
      ));
    } catch {
      // Leave the links usable without presenting a failed read as zero.
    }
    if (signal.aborted) return;
    for (const name of expandedCategories.keys())
      expandedCategories.set(name, counts && Object.hasOwn(counts, name) ? counts[name] : null);
    paint();
  }
  const syncCategories = categoryPlaces((id, entries) => {
    if (hq !== id) categoriesOpen = true;
    hq = id;
    categories = entries;
    for (const name of expandedCategories.keys()) {
      if (!categories.some(row => row.name === name)) expandedCategories.delete(name);
    }
    paint();
    void refreshCounts();
  });
  nav.addEventListener('click', async event => {
    if (event.target.closest('[data-categories-toggle]')) {
      categoriesOpen = !categoriesOpen;
      paint();
      void refreshCounts();
      return;
    }
    const toggle = event.target.closest('[data-category-toggle]');
    if (toggle) {
      const name = toggle.dataset.categoryToggle;
      if (expandedCategories.has(name)) expandedCategories.delete(name);
      else expandedCategories.set(name, null);
      paint();
      void refreshCounts();
      return;
    }
    const category = event.target.closest(
      '[data-category], [data-category-create], [data-category-findings], [data-category-folders], [data-category-ideas], [data-category-saved]'
    );
    if (category && hq) {
      const id = hq;
      const {
        category: label,
        categoryFindings,
        categoryFolders,
        categoryIdeas,
        categorySaved
      } = category.dataset;
      const name = label || categoryFindings || categoryFolders || categoryIdeas || categorySaved;
      const origin = drawer.open ? trigger : category;
      if (drawer.open) drawer.close();
      if (categoryIdeas || categorySaved) {
        const dialog = window.OriAssistantIdeas?.open(
          id,
          origin,
          name,
          categorySaved ? 'saved' : 'for'
        );
        dialog?.addEventListener('close', () => {
          // Saving repaints the counts and can replace the original button.
          if (document.activeElement !== document.body || id !== hq) return;
          const key = categorySaved ? 'saved' : 'ideas';
          const shortcut = nav.querySelector(`[data-category-${key}="${CSS.escape(name)}"]`);
          (trigger.offsetWidth ? trigger : shortcut)?.focus({ preventScroll: true });
        });
        return;
      }
      const { openCategories } = await import('./home-categories.js');
      if (id !== hq) return;
      openCategories(id, {
        place: {
          name,
          findings: !!categoryFindings,
          folders: !!categoryFolders,
          create: category.hasAttribute('data-category-create'),
          related: members => relatedWorkspaces(tree, id, members)
        }
      });
      return;
    }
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
  function paint() {
    trigger.hidden = host.hidden;
    if (host.hidden) drawer.close();
    // Manager setup also has Places, but no Assistant drawer.
    const html = tree
      ? destinationHTML(
          tree,
          current,
          expanded,
          categories,
          categoriesOpen,
          expandedCategories,
          Boolean(window.OriAssistantIdeas?.home(hq))
        )
      : '<a href="/?view=map">Home</a><p>Places unavailable. Reload to try again.</p>';
    if (html === previous) return;
    previous = html;
    const focus = nav.contains(document.activeElement) && document.activeElement;
    const key =
      focus &&
      [
        'data-expand',
        'data-destination',
        'data-category',
        'data-category-toggle',
        'data-category-findings',
        'data-category-folders',
        'data-category-ideas',
        'data-category-saved',
        'data-category-create',
        'data-categories-toggle'
      ].find(attr => focus.hasAttribute(attr));
    const scroll = nav.scrollTop;
    nav.innerHTML = html;
    nav.scrollTop = scroll;
    if (key) {
      const target = `[${key}="${CSS.escape(focus.getAttribute(key))}"]`;
      (nav.querySelector(target) || nav.querySelector('a'))?.focus({ preventScroll: true });
    }
  }
  return (rows, activeId) => {
    tree = rows;
    current = activeId;
    syncCategories(tree);
    paint();
  };
}

let render;
// The cockpit and the detail page already own tree reads, including refreshes.
// The separate private category read never changes the workspace tree.
export function showDestinations(tree, current = '') {
  const host = globalThis.document?.querySelector?.('[data-workspace-navigation]');
  if (!host) return;
  host.hidden = Array.isArray(tree) && !tree.length;
  if (host.hidden && !render) return;
  render ??= mount(host);
  render(Array.isArray(tree) ? tree : null, current);
}
