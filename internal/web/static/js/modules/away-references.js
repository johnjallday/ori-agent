import { button, node, onAwayChange, openAwayFiles, post } from './away-file.js';
import { roomLink } from './away-report.js';
import { rooms } from './away-links.js';
import { showConnections } from './away-discoveries.js';

const names = { documents: 'Documents', downloads: 'Downloads', desktop: 'Desktop' };
const workspace = (key, name) =>
  key === 'chosen' ? name || 'Chosen folder' : `${name || names[key]} · ${rooms[key]}`;
const sourceLabel = row => (row.page ? `Page ${row.page}` : `Passage ${row.passage}`);

export function referenceSummary({ count, approved, incomplete }) {
  if (!approved) return 'No text approved for local reading.';
  const total = `${count} current reference${count === 1 ? '' : 's'}`;
  if (incomplete) return `${total} · Incomplete review or limited access`;
  return count ? total : 'No current references found.';
}

export function referenceEntry(view, host, refresh, scanFiles, fromScan = false) {
  const section = node('section');
  section.className = 'away-reference-entry';
  section.append(
    node('strong', referenceSummary(view.references)),
    button(fromScan ? 'Open Reference Explorer' : 'View discovered references', () =>
      openReferences(view.review, host, refresh, scanFiles, fromScan, view.references.chosen)
    )
  );
  return section;
}

function tabBar(panel, select) {
  const bar = node('div');
  bar.setAttribute('role', 'tablist');
  bar.setAttribute('aria-label', 'Discovery views');
  const tabs = ['References', 'Connections'].map((name, index) => {
    const tab = button(name, () => activate(index));
    tab.id = `away-tab-${index}`;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    tab.onkeydown = event => {
      const next = { Home: 0, End: 1, ArrowLeft: 1 - index, ArrowRight: 1 - index }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      activate(next);
    };
    bar.append(tab);
    return tab;
  });
  function activate(index, openSharing = false) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(index === i));
      tab.tabIndex = index === i ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', tabs[index].id);
    tabs[index].focus();
    select(index, openSharing);
  }
  return { bar, activate };
}

function openReferences(review, host, refresh, scanFiles, fromScan, chosen) {
  let scanning = false;
  const dialog = node('dialog');
  dialog.className = 'away-explorer';
  dialog.setAttribute('aria-label', 'Reference Explorer');
  const head = node('header');
  const title = node('div');
  title.append(
    node('small', fromScan ? 'Discovery Report' : 'While you were away'),
    node('h2', 'Reference Explorer')
  );
  const reload = button('Refresh', () => {
    refresh();
    load();
  });
  head.append(
    title,
    button('Scan files', () => {
      scanning = true;
      dialog.close();
    }),
    reload,
    button('Close', () => dialog.close())
  );
  const panel = node('div');
  panel.id = 'away-discovery-panel';
  panel.setAttribute('role', 'tabpanel');
  const filters = node('div');
  filters.className = 'reference-filters';
  const search = node('input');
  search.type = 'search';
  search.autocomplete = 'off';
  search.placeholder = 'Identifier or document name';
  search.maxLength = 255;
  search.setAttribute('aria-label', 'Search references');
  const scope = node('select');
  scope.setAttribute('aria-label', 'Workspace');
  const clear = button('Clear filters', () => {
    search.value = scope.value = '';
    filter();
    search.focus();
  });
  filters.append(search, scope, clear);
  const results = node('div');
  results.tabIndex = -1;
  results.className = 'reference-results';
  const status = node('p');
  status.setAttribute('role', 'status');
  const privacy = node('div');
  privacy.className = 'reference-privacy';
  privacy.append(
    node('span', 'Private to you · Only approved fields are compared.'),
    button('Review sharing', () => tabs.activate(1, true))
  );
  panel.append(filters, privacy, status, results);
  let connections = false;
  let offset = 0;
  let sequence = 0;
  let delay;
  const tabs = tabBar(panel, (index, openSharing) => {
    connections = index === 1;
    load(0, null, openSharing);
  });
  if (chosen) {
    scope.remove();
    privacy.replaceChildren(node('span', 'Private one-time scan · Not shared with agents.'));
    panel.removeAttribute('role');
    dialog.append(head, panel);
  } else dialog.append(head, tabs.bar, panel);
  document.body.append(dialog);
  // Re-fetch the active tab, not the last quote or a consent command.
  const invalidate = () => {
    if (dialog.open) load();
  };
  const unsubscribe = onAwayChange(invalidate);
  window.addEventListener('focus', invalidate);
  document.addEventListener('visibilitychange', invalidate);
  host.addEventListener('away-state-changed', invalidate);
  dialog.onclose = async () => {
    clearTimeout(delay);
    unsubscribe();
    window.removeEventListener('focus', invalidate);
    document.removeEventListener('visibilitychange', invalidate);
    host.removeEventListener('away-state-changed', invalidate);
    dialog.remove();
    if (scanning) return scanFiles();
    // The report may have been replaced while the dialog was open. Wait
    // for the new opener, without stealing focus if the owner has moved on.
    await refresh();
    if (document.activeElement === document.body || document.activeElement === host)
      (host.querySelector('.away-reference-entry button') || host.querySelector('button'))?.focus();
  };
  dialog.showModal();
  if (chosen) load();
  else tabs.activate(0);
  search.focus();

  function filter(event) {
    offset = 0;
    load(event?.type === 'input' ? 200 : 0);
  }
  search.oninput = scope.onchange = filter;

  function page(next) {
    offset = next;
    load();
    results.focus();
  }
  function list(index, restore) {
    const key = scope.value;
    scope.replaceChildren(new Option('All workspaces', ''));
    for (const entry of Object.keys(names)) {
      if (Object.hasOwn(index.workspaces || {}, entry))
        scope.add(new Option(workspace(entry, index.workspaces[entry]), entry));
    }
    if (key && !Object.hasOwn(index.workspaces || {}, key))
      scope.add(new Option(`${names[key]} · unavailable`, key));
    scope.value = key;
    const items = index.items || [];
    const matched = index.matched || 0;
    const summary = referenceSummary(index);
    status.textContent = summary;
    if (!items.length) {
      if (offset) return page(0);
      if (key || search.value.trim())
        results.append(node('p', 'No references match these filters.'));
      return;
    }
    if (matched !== index.count || matched > items.length)
      status.textContent = `${offset + 1}–${offset + items.length} of ${matched} shown · ${summary}`;
    const columns = node('div');
    columns.className = 'reference-columns';
    columns.setAttribute('aria-hidden', 'true');
    for (const label of ['Identifier', 'Document', chosen ? 'Folder' : 'Workspace', 'Source'])
      columns.append(node('span', label));
    const rows = node('ul');
    for (const item of items) {
      const line = node('li');
      const row = button('', () => inspect(item));
      row.className = 'reference-row';
      row.append(
        node('strong', item.reference),
        node('bdi', item.filename),
        node('span', workspace(item.key, index.workspaces?.[item.key])),
        node('span', sourceLabel(item))
      );
      line.append(row);
      rows.append(line);
    }
    results.append(columns, rows);
    if (offset) results.append(button('Previous references', () => page(index.previous || 0)));
    if (index.next) results.append(button('More references', () => page(index.next)));
    if (restore) {
      const i = items.findIndex(row => row.ref.stamp === restore);
      (rows.children[i]?.firstElementChild || search).focus();
    }
  }

  // BroadcastChannel does not notify its own tab. A scanner can sit on top
  // of an open Away report, which must also drop withdrawn or forgotten data.
  function changed() {
    if (fromScan) document.dispatchEvent(new Event('file-scan-changed'));
    refresh();
    invalidate();
  }

  // Use the existing workspace-local file authority, never a path or an
  // identifier lookup. A list refresh invalidates even an in-flight quote.
  async function inspect({ key, workspace: id, ref, filename, reference }) {
    const request = ++sequence;
    privacy.hidden = filters.hidden = true;
    status.textContent = 'Checking saved evidence…';
    results.replaceChildren();
    results.focus();
    try {
      const file = { key, workspace: id, ref, source: 'reference' };
      const view = await post(
        chosen ? { action: 'scan-reference', review, citation: ref } : { action: 'file', file }
      );
      if (!dialog.open || request !== sequence) return;
      const folder = view.folders[0];
      const finding = folder.findings[0];
      const quote = finding.understanding.sources.reference;
      if (
        !quote?.text ||
        finding.ref.stamp !== ref.stamp ||
        finding.understanding.reference !== reference
      )
        throw new Error('Changed');
      status.textContent = 'Saved evidence';
      const detail = node('article');
      detail.className = 'reference-detail';
      const title = node('h3');
      title.append(node('bdi', filename));
      const block = node('blockquote', quote.text);
      block.tabIndex = -1;
      const back = button('← Back to references', () => load(0, ref.stamp));
      detail.append(
        back,
        title,
        node(
          'p',
          `${workspace(key, folder.location || folder.workspace_name)} · ${sourceLabel(quote)}${quote.ocr ? ' · OCR' : ''}`
        ),
        block,
        node('p', 'Ori found this identifier in the document. It didn’t create a project.')
      );
      if (!chosen) {
        const link = roomLink(folder, finding);
        if (link) detail.append(link);
        detail.append(button('File details', () => openAwayFiles(key, id, ref, changed)));
      }
      results.append(detail);
      block.focus();
    } catch {
      if (dialog.open && request === sequence) {
        unavailable('No current finding. The file, review or workspace access may have changed.');
        refresh();
      }
    }
  }

  async function submit(update, revision) {
    const request = ++sequence;
    results.replaceChildren();
    status.textContent = 'Updating this review…';
    results.focus();
    try {
      await post({ ...update, revision });
      changed();
    } catch {
      refresh();
      if (dialog.open && request === sequence) unavailable();
    }
  }

  function load(wait = 0, restore, openSharing = false) {
    privacy.hidden = filters.hidden = connections;
    clearTimeout(delay);
    const request = ++sequence;
    results.replaceChildren();
    status.textContent = connections ? 'Checking sharing…' : 'Checking current references…';
    if (document.hidden) return;
    clear.disabled = !scope.value && !search.value;
    delay = setTimeout(async () => {
      try {
        const view = await post(
          connections
            ? { action: 'connections', review }
            : {
                action: 'references',
                review,
                references: { offset, key: scope.value, search: search.value }
              }
        );
        if (!dialog.open || request !== sequence) return;
        if (!connections) return list(view.references, restore);
        showConnections(
          view,
          update => submit(update, view.revision),
          results,
          status,
          openSharing
        );
      } catch {
        if (dialog.open && request === sequence) unavailable();
      }
    }, wait);
  }
  function unavailable(message = 'This review is unavailable or has changed.') {
    status.textContent = message;
    results.replaceChildren(button('Refresh references', () => load()));
    results.focus();
  }
}
