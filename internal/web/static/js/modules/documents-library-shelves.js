import { tagShelves } from './tag-collections.js';
import { scopeNames } from './file-search-api.js';

export function relatedCopies(docs) {
  const groups = new Map();
  for (const d of docs) {
    if (!d.related) continue;
    const key = d.related.toLocaleLowerCase();
    if (!groups.has(key)) groups.set(key, { title: d.related, members: [] });
    groups.get(key).members.push(d.id);
  }
  return [...groups.values()].filter(g => g.members.length > 1);
}
export function libraryShelves(ui) {
  const { body, id, node, button, run, load, status, notify } = ui;
  const tags = tagShelves(ui, () => open());
  const open = () =>
    run(
      'shelves',
      'Collections',
      () => load('shelves').catch(() => ({ unavailable: true })),
      render
    );
  function render(result) {
    tags.mount();
    if (result.unavailable) {
      body.append(
        node(
          'p',
          'Folder shortcuts and hand-picked documents are unavailable. Check Library access.'
        )
      );
      return;
    }
    const names = scopeNames(result.folders || []);
    const docs = (result.folders || []).flatMap(f =>
      (f.documents || []).map(d => ({ ...d, label: names.get(f.id) + ' / ' + d.path }))
    );
    const choices = result.destinations || [];
    const shelf = result.folder_shelf;
    if (shelf) {
      body.append(node('h4', 'Folders'));
      if (shelf.ungrouped != null)
        body.append(button(`Ungrouped · ${shelf.ungrouped}`, ui.ungrouped));
      for (const item of shelf.items || [])
        body.append(button(item.title, () => ui.collection(item.id)));
      if (shelf.review || shelf.more)
        body.append(
          button(
            shelf.pending
              ? `Resume discovery · ${shelf.pending} to review`
              : shelf.more && !shelf.review
                ? 'Resume discovery'
                : 'Review First look',
            () => ui.collection()
          )
        );
    }
    body.append(node('h4', 'Hand-picked documents'));
    body.append(
      node(
        'p',
        'Keep documents together across folders. Only you can open a collection. Originals stay in place.'
      )
    );
    if (result.preference) body.append(node('p', 'Your saved preference · ' + result.preference));
    function edit(view = {}) {
      body.replaceChildren();
      const title = node('input', '');
      title.setAttribute('aria-label', 'Collection name');
      title.placeholder = 'Collection name';
      title.maxLength = 80;
      title.value = view.title || '';
      const target = node('select', '');
      target.setAttribute('aria-label', 'Workspace reference');
      target.append(new Option('No workspace reference', ''));
      for (const place of choices)
        if (place.id !== id) target.append(new Option(place.name, place.id));
      target.value = view.target || '';
      body.append(
        title,
        node(
          'p',
          'Optional shortcut for this profile. The workspace and its agents gain no access.'
        ),
        target
      );
      const selected = new Set();
      for (const doc of docs) {
        const label = node('label', '');
        const check = node('input', '');
        check.type = 'checkbox';
        check.checked = view.members?.includes(doc.id) || false;
        const changed = () => (check.checked ? selected.add(doc.id) : selected.delete(doc.id));
        changed();
        check.onchange = changed;
        label.append(
          check,
          node('span', [doc.label, doc.category, doc.edition].filter(Boolean).join(' · '))
        );
        body.append(label);
      }
      if (view.members?.some(m => !selected.has(m)))
        body.append(node('p', 'Saving these changes removes references to unavailable documents.'));
      body.append(
        button('Save collection', () => {
          if (!title.value.trim() || !selected.size || selected.size > 64) {
            status.textContent = 'Name the collection and select 1 to 64 documents.';
            return;
          }
          run(
            'shelves',
            'Collections',
            async () => {
              const result = await load('collect', {
                view: {
                  id: view.id,
                  revision: view.revision,
                  title: title.value.trim(),
                  target: target.value,
                  members: [...selected]
                }
              });
              notify();
              return result;
            },
            render
          );
        }),
        button('Cancel', open)
      );
      title.focus();
    }
    if (docs.length) body.append(button('New collection', () => edit()));
    else
      body.append(
        node('p', 'To pick individual documents here, review local indexing at the reading desk.')
      );
    for (const v of [...(result.views || []), ...relatedCopies(docs)]) {
      const detail = node('details', '');
      detail.append(node('summary', (v.kept ? '' : 'Possible related copies · ') + v.title));
      for (const member of v.members) {
        const d = docs.find(d => d.id === member);
        detail.append(
          node(
            'p',
            d
              ? [d.label, d.edition, d.category].filter(Boolean).join(' · ')
              : 'Broken reference · unavailable or outside current access'
          )
        );
      }
      if (v.target)
        detail.append(
          node(
            'p',
            'Shortcut · ' + (choices.find(p => p.id === v.target)?.name || 'Workspace unavailable')
          )
        );
      detail.append(button(v.kept ? 'Edit collection' : 'Review matches', () => edit(v)));
      body.append(detail);
    }
    const reviews = window.FolderAgentCard?.savedReviews(document, id);
    if (reviews) body.append(reviews);
  }
  return open;
}
