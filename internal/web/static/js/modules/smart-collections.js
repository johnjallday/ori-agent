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
  const unavailable = matches.limited || folders.some(f => f.problem);
  if (collection.outcome === 'interrupted')
    return unavailable
      ? 'Refresh interrupted. Unavailable files are hidden; unchecked files are marked.'
      : 'Refresh interrupted. Unchecked files have not been ruled out.';
  if (unavailable) return 'Some files are unavailable. Only current files are shown.';
  if (collection.missing?.length || collection.incomplete)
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
  let back;
  async function change(view, next, item) {
    clearTimeout(timer);
    route = null;
    const ticket = ++generation;
    body.replaceChildren(node('p', 'Saving choice…'));
    const choice = item.manual ? 'clear' : item.non_match ? 'include' : 'exclude';
    try {
      await post({
        action: 'collection',
        revision: view.revision,
        collection: { id: next.id, others: next.others, file: item.ref, choice }
      });
      if (dialog.open && generation === ticket) show({ id: next.id });
    } catch {
      if (dialog.open && generation === ticket)
        body.replaceChildren(
          node('p', 'Couldn’t save this choice. Check the latest files after the review ends.'),
          button('Reopen collection', () => show({ id: next.id }))
        );
    }
  }
  const list = () => show({});
  const invalidate = () => {
    if (!route || !dialog.open) return;
    clearTimeout(timer);
    generation++;
    last = null;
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
        if (!poll) {
          body.focus({ preventScroll: true });
          dialog.scrollTop = 0;
        }
      }
      timer = setTimeout(() => show(next, true), 3000);
    } catch {
      if (!dialog.open || generation !== ticket) return;
      route = null;
      last = null;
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
    const page = offset => show({ ...next, offset });
    if (next.file) {
      matchDetail(body, view, () => show(back));
      if (matches.items[0].unchecked)
        body.prepend(node('p', 'Earlier evidence · not checked this refresh.'));
      return;
    }
    back = next;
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
    if (status && !next.others) body.append(node('p', status));
    if (!matches) return;
    body.append(
      button(next.others ? 'Back to collection' : 'Other checked files', () =>
        show({ id: c.id, others: !next.others })
      )
    );
    if (next.others)
      body.append(
        node(
          'p',
          matches.items?.length
            ? 'Checked non-matches and files you excluded from this collection.'
            : 'No other eligible files on this page.'
        )
      );
    const results = node('section');
    results.className = 'scan-matches';
    for (const item of matches.items || []) {
      const entry = node('div');
      entry.className = 'collection-entry';
      const row = item.non_match
        ? node('div')
        : button('', () => show({ id: c.id, others: next.others, file: item.ref }));
      row.classList.add('scan-hit');
      if (item.unchecked) row.append(node('strong', 'Not checked this refresh'));
      if (item.change === 'new') {
        const badge = node('strong', 'New match');
        badge.className = 'collection-new';
        row.append(badge);
      }
      if (item.manual)
        row.append(
          node('strong', item.manual === 'include' ? 'Included by you' : 'Excluded by you')
        );
      row.append(
        node('bdi', item.path || item.name),
        node('small', folderName(item.key)),
        node(
          'span',
          item.non_match
            ? item.unchecked
              ? 'Match unknown'
              : 'Not a scan match'
            : matchReason(item)
        )
      );
      const label = item.manual ? 'Undo choice' : item.non_match ? 'Include' : 'Exclude';
      const action = button(label, () => change(view, next, item));
      action.setAttribute(
        'aria-label',
        `${label} ${folderName(item.key)}/${item.path || item.name}`
      );
      entry.append(row);
      if (!item.unchecked) entry.append(action);
      results.append(entry);
    }
    if (matches.offset) results.append(button('Previous files', () => page(matches.offset - 12)));
    if (matches.next) results.append(button('More files', () => page(matches.next)));
    body.append(results);
    for (const key of c.missing || [])
      body.append(node('p', `${folderName(key)} · Not checked this time`));
    body.append(coverage(view.folders, true));
  }
}
