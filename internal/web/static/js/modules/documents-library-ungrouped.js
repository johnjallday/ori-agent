const labels = {
  pending: 'Pending review',
  unchecked: 'Not yet checked',
  unmatched: 'No match found',
  separate: 'Left separate'
};
const pageSize = 50;

export function matchingFolders(data, status, search) {
  const term = search.trim().toLocaleLowerCase();
  return (data.ungrouped || []).filter(
    name =>
      (!status || data.ungrouped_status[name] === status) && name.toLocaleLowerCase().includes(term)
  );
}

export function canReviewSelection(folders) {
  return (
    folders.length >= 2 &&
    folders.length <= 96 &&
    new TextEncoder().encode(folders.join('')).length <= 12 * 1024
  );
}

// Only the confirmation screen can submit a selection. In particular a filter
// change must never change the names a person is about to send to the model.
export function ungroupedFolders({ node, button, body }, data, submit, message, selection) {
  const names = data.ungrouped || [];
  const unavailable = new Set(data.unavailable);
  const collections = (data.suggestions || []).filter(
    item => item.group?.collection_id && item.group.action !== 'remove_collection'
  );
  const section = node('section', '');
  section.className = 'ungrouped-folders';
  body.append(section);
  if (message) {
    const receipt = node('p', message);
    receipt.setAttribute('role', 'status');
    section.append(receipt);
  }
  if (!names.length) {
    section.append(node('p', 'All listed folders have a saved collection link.'));
    return;
  }
  const filters = node('div', '');
  filters.className = 'library-actions';
  const search = node('input', '');
  search.type = 'search';
  search.placeholder = 'Search ungrouped folders';
  search.setAttribute('aria-label', search.placeholder);
  const filter = node('select', '');
  filter.setAttribute('aria-label', 'Folder status');
  filter.append(new Option(`All statuses · ${names.length}`, ''));
  for (const [value, label] of Object.entries(labels)) {
    const count = names.filter(name => data.ungrouped_status[name] === value).length;
    filter.append(new Option(`${label} · ${count}`, value));
  }
  filters.append(search, filter);
  const selected = new Set(selection);
  const list = node('div', '');
  list.className = 'ungrouped-list';
  const range = node('small', '');
  range.setAttribute('role', 'status');
  const pager = node('div', '');
  pager.className = 'library-actions';
  const previous = button('Previous', () => populate(offset - pageSize));
  const next = button('Next', () => populate(offset + pageSize));
  pager.append(range, previous, next);
  const actions = node('div', '');
  actions.className = 'library-actions';
  const count = node('strong', '');
  count.setAttribute('aria-live', 'polite');
  const clear = button('Clear selection', () => {
    selected.clear();
    populate(offset);
    search.focus();
  });
  const create = button('Create collection', () => confirmSelection(create));
  create.className = 'library-primary';
  const add = button('Add to existing collection', () => confirmSelection(add));
  const ask = button('Ask manager', () => confirmSelection(ask));
  const hint = node('small', '');
  actions.append(count, clear, create);
  if (collections.length) actions.append(add);
  actions.append(ask, hint);
  section.append(
    node('p', 'Folders without a saved collection link. Leave as many separate as you like.'),
    filters,
    pager,
    list,
    actions
  );
  let offset = 0;
  let visible = [];
  function update() {
    const hidden = selected.size - visible.filter(name => selected.has(name)).length;
    count.textContent = `${selected.size} selected` + (hidden ? ` · ${hidden} not shown` : '');
    clear.disabled = add.disabled = !selected.size;
    create.disabled = selected.size < 2;
    ask.disabled = !canReviewSelection([...selected]);
    hint.textContent =
      selected.size < 2
        ? 'Choose at least two folders to create a collection or ask the manager.'
        : ask.disabled
          ? 'To ask the manager, choose up to 96 names totaling at most 12 KiB.'
          : 'Creating or adding links won’t send names to the model.';
  }
  function populate(start = 0) {
    const matches = matchingFolders(data, filter.value, search.value);
    offset = start;
    const end = Math.min(start + pageSize, matches.length);
    range.textContent = matches.length ? `${start + 1}–${end} of ${matches.length}` : 'No matches';
    previous.hidden = next.hidden = matches.length <= pageSize;
    previous.disabled = start === 0;
    next.disabled = end >= matches.length;
    list.replaceChildren();
    list.scrollTop = 0;
    visible = matches.slice(start, end);
    for (const name of visible) {
      const row = node('label', '');
      const box = node('input', '');
      box.type = 'checkbox';
      box.checked = selected.has(name);
      box.disabled = unavailable.has(name);
      box.onchange = () => {
        if (box.checked) selected.add(name);
        else selected.delete(name);
        update();
      };
      const status = labels[data.ungrouped_status[name]];
      row.append(box, node('span', name), node('small', box.disabled ? 'Unavailable' : status));
      list.append(row);
    }
    if (!matches.length) list.append(node('p', 'Try a different name or status.'));
    update();
  }
  search.oninput = filter.onchange = () => populate();
  populate();
  search.focus();

  function confirmSelection(trigger) {
    const folders = [...selected];
    const panel = node('section', '');
    panel.className = 'ungrouped-folders';
    const title = node('h4', trigger.textContent);
    title.tabIndex = -1;
    const summary = node('ul', '');
    summary.className = 'ungrouped-list';
    summary.tabIndex = 0;
    for (const name of folders) summary.append(node('li', name));
    panel.append(title, node('strong', `${folders.length} selected`), summary);
    const cancel = button('Cancel', () => {
      panel.replaceWith(section);
      trigger.focus();
    });
    const controls = node('div', '');
    controls.className = 'library-actions';
    let save;
    if (trigger === ask) {
      panel.append(
        node(
          'p',
          'Send only these folder names to the manager’s model to look for relationships? No other names or file contents will be sent. Nothing is saved as a collection without your review.'
        )
      );
      save = button('Review selected names', () => submit({ action: 'review_selected', folders }));
    } else if (trigger === create) {
      const name = node('input', '');
      name.type = 'text';
      name.maxLength = 64;
      name.placeholder = 'Collection name';
      name.setAttribute('aria-label', name.placeholder);
      panel.append(name);
      save = button('Save collection', () =>
        submit({ action: 'create_collection', name: name.value.trim(), folders })
      );
      save.disabled = true;
      name.oninput = () => (save.disabled = !name.value.trim());
    } else {
      const target = node('select', '');
      target.setAttribute('aria-label', 'Existing folder collection');
      target.append(new Option('Choose a collection', ''));
      for (const { id, group } of collections) target.append(new Option(group.name, id));
      const members = node('p', '');
      panel.append(target, members);
      save = button('Add folders', () => {
        const { id, group } = collections.find(item => item.id === target.value);
        submit({
          action: 'edit_collection',
          suggestion_id: id,
          name: group.name,
          folders: [...group.folders, ...folders]
        });
      });
      save.disabled = true;
      target.onchange = () => {
        const group = collections.find(item => item.id === target.value)?.group;
        const missing = group?.folders.some(name => unavailable.has(name));
        save.disabled = !group || missing;
        members.textContent = missing
          ? 'Edit this collection to remove unavailable links first.'
          : group
            ? `Already linked: ${group.folders.join(' · ')}`
            : '';
      };
    }
    if (trigger !== ask)
      panel.append(node('small', 'Only links are saved. Originals stay in place.'));
    save.className = 'library-primary';
    controls.append(save, cancel);
    panel.append(controls);
    section.replaceWith(panel);
    (panel.querySelector('input, select') || title).focus();
  }
}
