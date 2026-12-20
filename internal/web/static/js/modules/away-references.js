import { button, node, onAwayChange, openAwayFiles, post } from './away-file.js';
import { roomLink } from './away-report.js';
import { rooms } from './away-links.js';
import { connectionCards, sharingOptions } from './away-discoveries.js';

const names = { documents: 'Documents', downloads: 'Downloads', desktop: 'Desktop' };
const workspace = key => `${names[key]} · ${rooms[key]}`;
const sourceLabel = row => (row.page ? `Page ${row.page}` : `Passage ${row.passage}`);

export function referenceSummary({ count, approved, incomplete }) {
  if (!approved) return 'No text approved for local reading.';
  const total = `${count} current reference${count === 1 ? '' : 's'}`;
  if (incomplete) return `${total} · Incomplete review or limited access`;
  return count ? total : 'No current references found.';
}

export function referenceEntry(view, host, refresh) {
  const section = node('section');
  section.className = 'away-reference-entry';
  section.append(
    node('strong', referenceSummary(view.references)),
    button('View discovered references', () => openReferences(view.review, host, refresh))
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
  function activate(index) {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(index === i));
      tab.tabIndex = index === i ? 0 : -1;
    });
    panel.setAttribute('aria-labelledby', tabs[index].id);
    tabs[index].focus();
    select(index);
  }
  return { bar, activate };
}

function openReferences(review, host, refresh) {
  const dialog = node('dialog');
  dialog.className = 'away-explorer';
  dialog.setAttribute('aria-label', 'Reference Explorer');
  const head = node('header');
  const title = node('div');
  title.append(node('small', 'While you were away'), node('h2', 'Reference Explorer'));
  head.append(
    title,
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
  panel.append(filters, status, results);
  let connections = false;
  let offset = 0;
  let sequence = 0;
  let delay;
  const tabs = tabBar(panel, index => {
    connections = index === 1;
    load();
  });
  dialog.append(head, tabs.bar, panel);
  document.body.append(dialog);
  const unsubscribe = onAwayChange(() => load());
  dialog.onclose = () => {
    clearTimeout(delay);
    unsubscribe();
    dialog.remove();
    host.querySelector('.away-reference-entry button')?.focus();
  };
  dialog.showModal();
  tabs.activate(0);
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
    for (const entry of index.keys || []) scope.add(new Option(workspace(entry), entry));
    if (key && !index.keys?.includes(key))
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
    for (const label of ['Identifier', 'Document', 'Workspace', 'Source'])
      columns.append(node('span', label));
    const rows = node('ul');
    for (const item of items) {
      const line = node('li');
      const row = button('', () => inspect(item));
      row.className = 'reference-row';
      row.append(
        node('strong', item.reference),
        node('bdi', item.filename),
        node('span', workspace(item.key)),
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

  // Use the existing workspace-local file authority, never a path or an
  // identifier lookup. A list refresh invalidates even an in-flight quote.
  async function inspect({ key, workspace: id, ref, filename, reference }) {
    const request = ++sequence;
    filters.hidden = true;
    status.textContent = 'Checking saved evidence…';
    results.replaceChildren();
    results.focus();
    try {
      const file = { key, workspace: id, ref, source: 'reference' };
      const view = await post({ action: 'file', file });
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
        node('p', `${workspace(key)} · ${sourceLabel(quote)}${quote.ocr ? ' · OCR' : ''}`),
        block,
        node('p', 'Ori found this identifier in the document. It didn’t create a project.')
      );
      const link = roomLink(folder, finding);
      if (link) detail.append(link);
      detail.append(
        button('File details', () =>
          openAwayFiles(key, id, ref, () => {
            refresh();
            if (dialog.open) load();
          })
        )
      );
      results.append(detail);
      block.focus();
    } catch {
      if (dialog.open && request === sequence) {
        unavailable('No current finding. The file, review or workspace access may have changed.');
        refresh();
      }
    }
  }

  function load(wait = 0, restore) {
    filters.hidden = connections;
    clearTimeout(delay);
    const request = ++sequence;
    results.replaceChildren();
    status.textContent = 'Checking current references…';
    clear.disabled = !scope.value && !search.value;
    delay = setTimeout(async () => {
      try {
        const references = { offset, key: scope.value, search: search.value };
        const view = await post({ action: 'references', review, references });
        if (!dialog.open || request !== sequence) return;
        if (!connections) return list(view.references, restore);
        const submit = async update => {
          results.replaceChildren();
          try {
            await post({ ...update, revision: view.revision });
            refresh();
            if (dialog.open) load();
          } catch {
            unavailable();
          }
        };
        status.textContent = referenceSummary(view.references);
        results.append(sharingOptions(view, submit), ...connectionCards(view, submit));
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
