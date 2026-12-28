import { passageLabel } from './documents-library-desk.js';
// Everything here is a projection of one authorized snapshot. A reload, pin
// or return from Files must get a fresh snapshot before drawing again.
export function describeHome(view, collection) {
  const ids = new Set(collection.members);
  const members = view.files.filter(f => ids.has(f.version));
  const related = new Map();
  const folders = new Set();
  for (const file of members) {
    folders.add(file.path.slice(0, file.path.lastIndexOf('/') + 1));
    for (const name of file.tags) {
      if (!collection.tags.includes(name)) related.set(name, (related.get(name) || 0) + 1);
    }
  }
  const overlaps = view.collections
    .filter(c => c.id !== collection.id)
    .map(c => ({ name: c.name, id: c.id, count: c.members.filter(key => ids.has(key)).length }))
    .filter(c => c.count)
    .sort((a, b) => b.count - a.count);
  return {
    members,
    folders: folders.size,
    related: [...related].sort((a, b) => b[1] - a[1]),
    overlaps
  };
}

export function orderedMembers(files, collection, section) {
  if (section === 'Pinned') {
    const pins = new Set(collection.pins);
    return files.filter(f => pins.has(f.version));
  }
  if (section === 'Recently added')
    return files
      .filter(f => collection.joined[f.version])
      .sort((a, b) => collection.joined[b.version] - collection.joined[a.version]);
  if (section === 'Recently modified') return [...files].sort((a, b) => b.modified - a.modified);
  return files;
}

export function filterMembers(files, tags, term, hits = {}) {
  const key = s => s.normalize('NFC').toLowerCase();
  const query = key(term.trim());
  return files.filter(
    f => tags.every(t => f.tags.includes(t)) && (key(f.path).includes(query) || hits[f.version])
  );
}

export function renderHome(tools, view, c, filter = {}) {
  const { node, button, manager, line, box, openHome, commit, home, filesLabel } = tools;
  box.classList.add('tag-home');
  const { members, folders, related, overlaps } = describeHome(view, c);
  const summary = node('div', '');
  summary.className = 'tag-insight';
  summary.append(
    node(
      'strong',
      manager.name +
        ' · ' +
        filesLabel(members.length) +
        ' across ' +
        folders +
        (folders === 1 ? ' folder' : ' folders')
    )
  );
  if (overlaps.length) {
    const links = line();
    for (const item of overlaps)
      links.append(button(item.name + ' · ' + item.count + ' in common', () => openHome(item.id)));
    summary.append(links);
  } else
    summary.append(
      node(
        'p',
        members.length
          ? 'No shared files in the collections you can see.'
          : 'No accessible files match this rule right now.'
      )
    );
  box.append(summary);
  if (!members.length) return;
  const section = filter.section || 'All files';
  const selected = new Set((filter.tags || []).filter(name => related.some(([t]) => t === name)));
  const search = node('input', '');
  search.type = 'search';
  search.maxLength = 128;
  search.value = filter.term || '';
  search.placeholder = 'Search by filename or folder';
  search.setAttribute('aria-label', 'Search this collection');
  let passages = filter.passages && filter.term?.trim() ? view.search : null;
  const also = button('Include indexed passages', () =>
    openHome(c.id, { ...state(), passages: true })
  );
  const coverage = node('small', '');
  const clear = button('Clear filters', () => {
    search.value = '';
    selected.clear();
    current = 'All files';
    passages = null;
    draw();
    search.focus();
  });
  search.oninput = () => {
    passages = null;
    draw();
  };
  const tabs = line();
  const chips = line();
  const list = node('div', '');
  const count = node('p', '');
  count.setAttribute('role', 'status');
  let current = section;
  const state = () => ({
    section: current,
    tags: [...selected],
    term: search.value,
    passages: !!passages
  });
  const date = stamp =>
    new Date(stamp).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  function renderFile(file) {
    const row = node('article', '');
    const pinned = c.pins.includes(file.version);
    const added = c.joined[file.version];
    const action = pinned ? 'Unpin' : 'Pin';
    const pin = button(action, () =>
      commit(view, action.toLowerCase(), { id: c.id, version: file.version }, next =>
        passages ? openHome(c.id, state()) : home(next, c.id, state())
      )
    );
    pin.setAttribute('aria-label', action + ' ' + file.path);
    const original = button('View in Files', () => tools.visit(file, state()));
    original.setAttribute('aria-label', 'View ' + file.path + ' in Files');
    row.append(
      node('strong', file.path),
      original,
      pin,
      node(
        'small',
        (added ? 'Added ' + date(added) : 'Added date unknown') +
          ' · Modified ' +
          date(file.modified)
      ),
      node(
        'small',
        [
          ...(pinned ? ['Pinned'] : []),
          ...(c.exceptions[file.version] ? ['Included manually'] : []),
          ...file.tags
        ].join(' · ')
      )
    );
    const hit = passages?.hits[file.version];
    if (hit) row.append(node('blockquote', hit.text), node('small', passageLabel(hit)));
    list.append(row);
  }
  function draw() {
    for (const tab of tabs.children)
      tab.setAttribute('aria-pressed', String(tab.dataset.section === current));
    for (const chip of chips.children)
      chip.setAttribute('aria-pressed', String(selected.has(chip.dataset.tag)));
    also.disabled = !search.value.trim() || !!passages;
    coverage.textContent =
      passages && !passages.checked
        ? 'No indexed passages available. Searching names and folders only.'
        : passages
          ? 'Searched indexed passages in ' +
            passages.checked +
            ' of ' +
            members.length +
            ' files · ' +
            passages.partial +
            ' partial. Other files use names and folders only.'
          : 'Passages use existing Library access only.';
    clear.hidden = !selected.size && !search.value;
    tools.onFilter(state());
    const files = filterMembers(
      orderedMembers(members, c, current),
      [...selected],
      search.value,
      passages?.hits
    );
    count.textContent =
      filesLabel(files.length) + (current.startsWith('Recently') ? ' · newest first' : '');
    list.replaceChildren();
    if (!files.length)
      list.append(
        node(
          'p',
          current === 'Pinned' && !c.pins.length
            ? 'Pin a file from All files to keep it here.'
            : 'No matches. Try removing a filter.'
        )
      );
    let shown = 0;
    function more() {
      const end = Math.min(files.length, shown + 40);
      while (shown < end) renderFile(files[shown++]);
      if (shown < files.length) {
        const next = button('Show more files', () => {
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
  for (const name of ['All files', 'Pinned', 'Recently added', 'Recently modified']) {
    const b = button(name, () => {
      current = name;
      draw();
    });
    b.dataset.section = name;
    tabs.append(b);
  }
  box.append(line(search, also, clear), coverage);
  if (related.length) {
    box.append(node('h4', 'Related tags'), chips);
    for (const [tag, n] of related) {
      const chip = button(tag + ' · ' + n, () => {
        if (selected.has(tag)) selected.delete(tag);
        else selected.add(tag);
        draw();
      });
      chip.dataset.tag = tag;
      chips.append(chip);
    }
  }
  box.append(tabs, count, list);
  draw();
}
