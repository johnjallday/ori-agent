import { button, node, onAwayChange, post } from './away-file.js';
import { coverage } from './away-report.js';
import { matchDetail, matchReason, terms } from './scan-matches.js';

const folderName = key =>
  key === 'chosen' ? 'One-time folder' : key[0].toUpperCase() + key.slice(1);

export function collectionStatus({ collection, folders, matches }) {
  if (!collection.ended)
    return collection.source.folders.includes('chosen')
      ? 'Choose the one-time folder again in Scan files. Access is not saved.'
      : 'Not run yet. Confirm this version in Scan files to see results.';
  if (folders.length && folders.every(f => f.problem))
    return 'Folder access unavailable. Files are hidden.';
  if (matches.limited || folders.some(f => f.problem))
    return 'Some files are unavailable. Only current files are shown.';
  if (collection.outcome === 'interrupted')
    return 'Refresh interrupted. Unchecked files have not been ruled out.';
  if (collection.missing?.length || matches.comparison?.incomplete)
    return 'Incomplete coverage. Check the folders below.';
  if (!matches.items?.length && !matches.offset && !matches.next)
    return 'No matches in the files checked.';
  return '';
}

// The dialog retains only its route between checks. Never reuse rendered
// results after a focus/authority change or replay a write as a refresh.
export function openCollections(source, revision) {
  const dialog = node('dialog');
  dialog.className = 'away-explorer file-scanner smart-collections';
  dialog.setAttribute('aria-label', 'Smart collections');
  const head = node('header');
  head.append(
    node('small', 'Smart collections · Private on this Mac'),
    button('Close', () => dialog.close())
  );
  const body = node('div');
  body.tabIndex = -1;
  dialog.append(head, body);
  document.body.append(dialog);
  let generation = 0;
  let timer;
  let route;
  let last;
  let backOffset;
  const list = () => show({});
  const invalidate = () => {
    if (!route || !dialog.open) return;
    clearTimeout(timer);
    generation++;
    body.replaceChildren();
    if (!document.hidden) show(route);
  };
  const unsubscribe = onAwayChange(invalidate);
  window.addEventListener('focus', invalidate);
  document.addEventListener('visibilitychange', invalidate);
  dialog.onclose = () => {
    clearTimeout(timer);
    unsubscribe();
    window.removeEventListener('focus', invalidate);
    document.removeEventListener('visibilitychange', invalidate);
    dialog.remove();
  };
  dialog.showModal();
  if (source) create();
  else list();

  function create() {
    const label = node('label', 'Collection name');
    label.className = 'scan-name';
    const input = node('input');
    input.maxLength = 80;
    input.autocomplete = 'off';
    label.append(input);
    const save = button(
      'Create collection',
      async () => {
        save.disabled = true;
        const { id, version } = source;
        try {
          const view = await post({
            action: 'collection',
            revision,
            collection: { source: { id, version }, name: input.value.trim() }
          });
          if (dialog.open) show({ id: view.collection.id });
        } catch {
          body.replaceChildren(
            node('p', 'Couldn’t create the collection. Check your saved scan and try again.'),
            button('View collections', list)
          );
        }
      },
      true
    );
    save.disabled = true;
    input.oninput = () => {
      save.disabled = !input.value.trim();
    };
    body.append(
      node('h2', 'New smart collection'),
      node('p', `From ${source.name} · ${source.question}`),
      label,
      node('p', 'Uses only checked files. Nothing is scanned, copied or shared.'),
      save
    );
    input.focus();
  }

  async function show(next, poll = false) {
    clearTimeout(timer);
    route = next;
    const ticket = ++generation;
    if (!poll) body.replaceChildren(node('p', 'Checking access…'));
    try {
      const view = await post({ action: 'collection', collection: next });
      if (!dialog.open || generation !== ticket) return;
      const snapshot = JSON.stringify(view);
      if (!poll || last !== snapshot) {
        last = snapshot;
        body.replaceChildren();
        render(view, next);
        if (!poll) body.focus();
      }
      timer = setTimeout(() => show(next, true), 3000);
    } catch {
      if (!dialog.open || generation !== ticket) return;
      route = null;
      body.replaceChildren(
        node('p', 'No current evidence. Check the saved scan, file and folder access.'),
        button('View collections', list)
      );
    }
  }

  function render(view, next) {
    const { collection: c, matches } = view;
    if (!c) {
      body.append(
        node('h2', 'Smart collections'),
        node('p', 'To create a collection, open a saved scan in Scan files.')
      );
      for (const item of view.collections || []) {
        const link = button(item.name, () => show({ id: item.id }));
        link.classList.add('collection-link');
        body.append(link);
      }
      return;
    }
    const page = (offset = 0) => show({ id: c.id, offset });
    if (next.file) return matchDetail(body, view, () => page(backOffset));
    backOffset = next.offset;
    const from = node('div');
    from.className = 'collection-source';
    from.append(
      node('strong', `From ${c.source.name}`),
      node('span', c.source.question),
      node('small', terms(c.source.criteria)),
      node('small', c.source.folders.map(folderName).join(' · '))
    );
    if (c.ended) from.append(node('time', `Last refresh · ${new Date(c.ended).toLocaleString()}`));
    body.append(button('All collections', list), node('h2', c.name), from);
    const status = collectionStatus(view);
    if (status) body.append(node('p', status));
    if (!matches) return;
    const results = node('section');
    results.className = 'scan-matches';
    for (const item of matches.items || []) {
      const row = button('', () => show({ id: c.id, file: item.ref }));
      row.classList.add('scan-hit');
      row.append(
        node('bdi', item.name),
        node('small', folderName(item.key)),
        node('span', matchReason(item))
      );
      results.append(row);
    }
    if (matches.offset) results.append(button('Previous files', () => page(matches.offset - 12)));
    if (matches.next) results.append(button('More files', () => page(matches.next)));
    body.append(results);
    for (const key of c.missing || [])
      body.append(node('p', `${folderName(key)} · Not checked this time`));
    body.append(coverage(view.folders, true));
  }
}
