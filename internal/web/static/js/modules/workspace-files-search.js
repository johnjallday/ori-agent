import {
  contentsGroups,
  contentsSearch,
  contentsStatus,
  takeFindArrival
} from './find-contents.js';
import { fileFilterButton } from './file-filters.js';
import { openScanner } from './file-scanner.js';
import { request } from './search-desk.js';
import { openFileWorkspace } from './file-result.js';
import { scanInsideLabel, tabFromResult } from './home-files-search.js';
import { findWorkspaceNode, readWorkspaceTree } from './workspace-detail-members.js';
import { loadOutputPreview } from './home-tree-sources.js';
import { ReadEpoch } from './project-library-browser.js';

// The browsing tree and its selection stay mounted, untouched, behind search.
export function mountWorkspaceFilesSearch(host, workspace, { readPreview, previewHTML, signal }) {
  const tools = document.createElement('section');
  tools.className = 'wf-search-tools';
  tools.innerHTML = `<label>Search this workspace <input type="search" maxlength="128" autocomplete="off" spellcheck="false" placeholder="Find a file or note…"></label><button type="button" class="wf-action" hidden>Clear</button>`;
  const results = document.createElement('section');
  results.className = 'wf-search-results';
  results.setAttribute('aria-label', 'Search results');
  results.innerHTML = '<p role="status"></p><div></div>';
  const preview = document.createElement('section');
  preview.className = 'wf-search-preview';
  preview.setAttribute('aria-label', 'Search result preview');
  preview.innerHTML =
    '<button type="button" class="wf-back">Back to results</button><p class="wf-crumb"></p><h2 tabindex="-1"></h2><div class="wf-body"></div>';
  host.prepend(tools, results, preview);
  const input = tools.querySelector('input'),
    clear = tools.querySelector('button');
  const status = results.querySelector('p'),
    list = results.querySelector('div');
  const crumb = preview.querySelector('p'),
    title = preview.querySelector('h2'),
    body = preview.querySelector('.wf-body');
  const selection = new ReadEpoch();
  let selected = '',
    pendingRow = '',
    selectedButton;
  function resetPreview() {
    selection.cancel();
    selected = '';
    selectedButton = null;
    crumb.textContent = '';
    title.textContent = 'Select a result';
    body.replaceChildren();
    host.classList.remove('wf-search-reading');
  }
  async function select(item, trigger) {
    const turn = selection.begin();
    selected = item.rowKey;
    selectedButton = trigger;
    for (const b of list.querySelectorAll('[aria-pressed]'))
      b.setAttribute('aria-pressed', String(b === trigger));
    host.classList.add('wf-search-reading');
    crumb.textContent = item.location.join(' / ');
    title.textContent = item.label;
    if (window.matchMedia('(max-width: 700px)').matches) title.focus();
    body.textContent = 'Loading preview…';
    try {
      if (item.workspaceId !== workspace.id) {
        const root = findWorkspaceNode(
          await readWorkspaceTree({ signal: turn.signal }),
          workspace.id
        );
        if (!turn.current()) return;
        if (!root || !findWorkspaceNode(root.children, item.workspaceId))
          throw new Error('Membership changed');
      }
      if (item.kind === 'indexed') {
        body.textContent = `Filename in a searchable folder. Contents are not indexed. `;
        const details = document.createElement('p');
        details.textContent = [item.workspaceName, ...item.details].filter(Boolean).join(' · ');
        const notice = document.createElement('p');
        notice.setAttribute('role', 'status');
        body.append(details);
        const action = (label, op) =>
          body.append(
            button(
              label,
              async () => {
                if (!turn.current()) return;
                try {
                  if (op === 'workspace')
                    await openFileWorkspace(request, item, item.workspaceId, item.link, () =>
                      turn.current()
                    );
                  else {
                    await request(op, {
                      id: item.id,
                      generation: item.generation,
                      workspace: item.workspaceId,
                      link: item.link
                    });
                    notice.textContent =
                      op === 'reveal' ? 'Requested in Finder.' : 'Sent to the document reader.';
                  }
                } catch (e) {
                  notice.textContent = e.message;
                }
              },
              'modern-btn modern-btn-secondary modern-btn-sm me-2 mb-2'
            )
          );
        if (item.reader) action(`Open in ${item.reader}`, 'open');
        if (item.desktop) action('Reveal in Finder', 'reveal');
        if (item.link && !item.lastKnown) action('Open workspace', 'workspace');
        body.append(notice);
        return;
      }
      const options = { fetchImpl: (url, init) => fetch(url, { ...init, signal: turn.signal }) };
      const value =
        item.kind === 'output'
          ? await loadOutputPreview(item.workspaceId, item.path, { ...options, size: item.size })
          : await readPreview(tabFromResult(item), options);
      if (turn.current()) body.innerHTML = previewHTML(value, item.label);
    } catch {
      if (turn.current()) body.textContent = 'Preview unavailable. Select the result to retry.';
    }
  }
  function button(text, action, className = '') {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.className = className;
    b.onclick = action;
    return b;
  }
  const local = !!document.querySelector('#searchPaletteFiles');
  const filters =
    local &&
    fileFilterButton(() => {
      search.rescope();
      input.focus();
    });
  if (filters) tools.append(filters.button);
  // Home's Files has the same button. Here it starts from this workspace's folder.
  function scanButton(text, action, className) {
    const b = button(text, action, className);
    b.setAttribute('aria-haspopup', 'dialog');
    return b;
  }
  if (local)
    tools.append(
      scanButton('Scan files', () => openScanner({ workspace: workspace.id }), 'wf-action')
    );
  // One element for every redraw of the results, so focus can come back to it.
  let term = '',
    refocus = false;
  const inside = scanButton('', () =>
    openScanner({
      question: term,
      workspace: workspace.id,
      opener: () => (inside.isConnected ? inside : input)
    })
  );
  const search = contentsSearch(
    workspace,
    local,
    (snapshot, reason) => {
      host.classList.toggle('wf-searching', !!snapshot);
      clear.hidden = !snapshot;
      if (!snapshot || reason === 'typed') resetPreview();
      const focused = list.contains(document.activeElement)
        ? document.activeElement.dataset.key
        : '';
      // Asking again takes the button away until the answer is in.
      if (document.activeElement === inside) refocus = true;
      list.replaceChildren();
      if (!snapshot) {
        status.textContent = '';
        return;
      }
      const groups = contentsGroups(snapshot, workspace),
        summary = contentsStatus(snapshot, groups);
      status.textContent = summary.text;
      for (const g of groups) {
        if (g.items.length) {
          const heading = document.createElement('h3');
          heading.textContent = g.label;
          list.append(heading);
        }
        for (const item of g.items) {
          const b = button(item.label, () => void select(item, b));
          b.dataset.key = item.rowKey;
          b.setAttribute('aria-pressed', String(item.rowKey === selected));
          const location = document.createElement('small');
          location.textContent = [
            item.lastKnown && 'Last known',
            item.location.join(' / '),
            item.native && 'Spotlight'
          ]
            .filter(Boolean)
            .join(' · ');
          b.append(location);
          list.append(b);
          if (item.rowKey === focused) b.focus({ preventScroll: true });
          if (item.rowKey === selected) selectedButton = b;
          if (item.rowKey === pendingRow) {
            pendingRow = '';
            void select(item, b);
          }
        }
        if (g.more)
          list.append(
            button(`${g.failed ? 'Retry' : 'More'} ${g.label.toLowerCase()}`, () =>
              search.loadMore(g.kind)
            )
          );
      }
      if (selected && !groups.some(g => g.items.some(item => item.rowKey === selected)))
        resetPreview();
      if (pendingRow && summary.text !== 'Searching…') {
        status.textContent += ' The selected result is no longer available.';
        pendingRow = '';
      }
      if (summary.miss) {
        const widen = button('Search Everywhere', () =>
          window.SearchPalette?.open('', widen, '', input.value)
        );
        list.append(widen);
      } else if (summary.incomplete) list.append(button('Retry search', () => search.rescope()));
      if (local && summary.text !== 'Searching…') {
        term = snapshot.term;
        inside.textContent = scanInsideLabel(term);
        list.append(inside);
        if (refocus && document.activeElement === document.body)
          inside.focus({ preventScroll: true });
        refocus = false;
      }
    },
    filters ? filters.read : {}
  );
  const channel =
    local && typeof BroadcastChannel === 'function'
      ? new BroadcastChannel('ori-file-search-v1')
      : null;
  channel?.addEventListener('message', () => search.rescope());
  function clearSearch() {
    input.value = '';
    pendingRow = '';
    search.clear();
    input.focus();
  }
  clear.onclick = clearSearch;
  input.oninput = event => {
    if (!event.isComposing) {
      pendingRow = '';
      search.input(input.value);
    }
  };
  input.oncompositionend = () => search.input(input.value);
  tools.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      clearSearch();
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      list.querySelector('button')?.focus();
    }
  };
  preview.querySelector('button').onclick = () => {
    host.classList.remove('wf-search-reading');
    (selectedButton || input).focus();
  };
  signal.addEventListener(
    'abort',
    () => {
      channel?.close();
      search.dispose();
      selection.cancel();
      host.classList.remove('wf-search-reading', 'wf-searching');
    },
    { once: true }
  );
  const arrival = takeFindArrival();
  if (arrival) {
    if (filters && arrival.filters) filters.set(arrival.filters);
    input.value = arrival.term;
    pendingRow = arrival.row;
    input.focus();
    search.input(arrival.term);
  }
}
