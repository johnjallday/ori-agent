export function membershipChanges(files, previous, next) {
  const before = new Set(previous);
  const after = new Set(next.map(f => f.version));
  return {
    gained: next.filter(f => !before.has(f.version)),
    lost: files.filter(f => before.has(f.version) && !after.has(f.version))
  };
}

export function exceptionEditor({ node, button, box, commit, home }, view, c) {
  const search = node('input', '');
  search.type = 'search';
  search.placeholder = 'Find a reviewed file';
  search.setAttribute('aria-label', search.placeholder);
  const list = node('div', '');
  const members = new Set(c.members);
  const files = [...view.files].sort(
    (a, b) => Number(!!c.exceptions[b.version]) - Number(!!c.exceptions[a.version])
  );
  function draw() {
    const term = search.value.trim().toLowerCase();
    list.replaceChildren();
    const visible = files.filter(f => f.path.toLowerCase().includes(term));
    if (!visible.length)
      list.append(
        node('p', 'No accessible files here. You can also add an original from its Files preview.')
      );
    let shown = 0;
    function more() {
      const end = Math.min(visible.length, shown + 40);
      while (shown < end) {
        const { path, version } = visible[shown++];
        const row = node('article', '');
        const choice = c.exceptions[version];
        const member = members.has(version);
        const label =
          choice === 'exclude'
            ? 'Excluded'
            : choice === 'include'
              ? 'Included manually'
              : member
                ? 'Matches rule'
                : 'Outside rule';
        row.append(node('strong', path), node('small', label));
        function change(action, text) {
          const b = button(text, () =>
            commit(view, action, { id: c.id, version }, next => home(next, c.id))
          );
          b.setAttribute('aria-label', text + ' ' + path);
          row.append(b);
        }
        if (choice) change('reset', 'Clear exception');
        change(member ? 'exclude' : 'include', member ? 'Exclude' : 'Include');
        list.append(row);
      }
      if (shown < visible.length) {
        const next = button('Show more choices', () => {
          next.remove();
          const index = list.childElementCount;
          more();
          list.children[index]?.querySelector('button')?.focus();
        });
        list.append(next);
      }
    }
    more();
  }
  search.oninput = draw;
  box.append(
    button('Back to collection', () => home(view, c.id)),
    node(
      'p',
      'These choices apply only here. They leave saved tags and originals unchanged. Use the rule again to clear an exception.'
    ),
    search,
    list
  );
  draw();
}

export function collectionUndo({ button, commit, home, shelves }, view, collection) {
  const undo = view.undo;
  if (!undo || (collection && undo.id !== collection.id)) return null;
  const action = {
    save: 'save',
    include: 'inclusion',
    exclude: 'exclusion',
    reset: 'reset',
    pin: 'pin',
    unpin: 'unpin',
    remove: 'removal'
  }[undo.action];
  return button('Undo ' + action + ' · ' + undo.name, () =>
    commit(view, 'undo', { id: undo.id }, next =>
      next.selected ? home(next, next.selected) : shelves()
    )
  );
}
