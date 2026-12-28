import { notifyTags, watchTags } from './document-tags.js';

export function subjects({ files, collections, dismissed = [] }) {
  const saved = new Set(collections.filter(c => c.tags.length === 1).map(c => c.tags[0]));
  const byTag = new Map();
  for (const file of files) {
    for (const name of new Set(file.tags)) {
      if (saved.has(name) || dismissed.includes(name)) continue;
      if (!byTag.has(name)) byTag.set(name, { name, examples: [], count: 0 });
      const subject = byTag.get(name);
      subject.count++;
      if (subject.examples.length < 2) subject.examples.push(file.path);
    }
  }
  // Repeated subjects first. Leave room for one new topic like Finance,
  // even when there is only a single receipt. The editor offers every tag.
  const ranked = [...byTag.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name)
  );
  const repeated = ranked.filter(t => t.count > 1).slice(0, 3);
  const first = ranked.find(t => t.count === 1);
  return first ? [...repeated, first] : repeated;
}

export function matchesRule(files, { tags, any, exceptions = {} }) {
  return files.filter(f => {
    const choice = exceptions[f.version];
    if (choice) return choice === 'include';
    return tags.length && tags[any ? 'some' : 'every'](name => f.tags.includes(name));
  });
}

export async function collectionRequest(id, action = 'list', fields = {}) {
  const res = await fetch('/api/workspaces/' + encodeURIComponent(id) + '/document-collections', {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...fields, action })
  });
  if (!res.ok)
    throw Error(
      res.status === 403
        ? 'Check Documents access and its current manager.'
        : 'The collection, tags or files may have changed. Reopen Shelves and check the name and rule.'
    );
  const view = await res.json();
  if (action !== 'list') notifyTags();
  return view;
}

export const filesLabel = n => n + (n === 1 ? ' file' : ' files');

export function tagShelves(ui, shelves) {
  const { id, body, node, button, dialog, run, manager } = ui;
  const controller = new AbortController();
  const signal = controller.signal;
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  const active = () => dialog.open && body.querySelector('.tag-shelf');
  watchTags(() => {
    if (active()) shelves();
  }, signal);
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.hidden && active()) {
        ui.show('shelves', 'Collections');
        body.append(button('Refresh collections', shelves));
      }
    },
    { signal }
  );
  const line = (...items) => {
    const box = node('div', '');
    box.className = 'library-actions';
    box.append(...items);
    return box;
  };
  function panel(host) {
    const box = node('div', '');
    box.className = 'tag-shelf';
    host.append(box);
    return box;
  }
  function coverage(box, v) {
    if (v.unavailable || v.partial)
      box.append(
        node(
          'p',
          'Partial view · ' +
            (v.unavailable ? v.unavailable + ' unavailable. ' : '') +
            'Only accessible files with saved decisions count.'
        )
      );
  }
  function mount() {
    const box = panel(body);
    box.textContent = 'Checking saved tags…';
    collectionRequest(id)
      .then(v => {
        if (!box.isConnected || !dialog.open) return;
        box.replaceChildren(node('h4', 'From saved tags'));
        coverage(box, v);
        for (const c of v.collections)
          box.append(node('p', c.name + ' · ' + filesLabel(c.members.length)));
        box.append(button(manager.name + '’s collection ideas', () => ideas(v)));
      })
      .catch(() => {
        if (box.isConnected)
          box.textContent = 'Tag collections unavailable. Check Documents access and its manager.';
      });
  }
  function page(title, v) {
    ui.show('shelves', title);
    const box = panel(body);
    dialog.querySelector('h3').focus();
    coverage(box, v);
    return box;
  }
  function commit(v, action, fields, done) {
    run(
      'shelves',
      'Collections',
      () => collectionRequest(id, action, { ...fields, revision: v.revision }),
      done
    );
  }
  function ideas(v, notice = '') {
    const box = page(manager.name + '’s collection ideas', v);
    const offers = subjects(v);
    if (notice) box.append(node('strong', notice));
    box.append(
      node(
        'p',
        'Based on your saved tags across Documents. Choose what goes on your shelves. Originals stay in place.'
      )
    );
    if (!offers.length)
      box.append(
        node(
          'p',
          'No new subjects to suggest. Save tags in Files or combine existing tags yourself.'
        )
      );
    for (const item of offers) {
      const row = node('article', '');
      row.append(
        node('strong', item.name + ' · ' + filesLabel(item.count)),
        node('small', item.count === 1 ? 'One file so far' : 'Shared saved tag'),
        node('p', item.examples.join(' · ')),
        line(
          button('Review ' + item.name, () => editor(v, { tags: [item.name], name: item.name })),
          button('Dismiss ' + item.name, () => commit(v, 'dismiss', { name: item.name }, ideas))
        )
      );
      box.append(row);
    }
    if (v.dismissed?.length) {
      const more = node('details', '');
      more.append(node('summary', 'Dismissed ideas'));
      for (const name of v.dismissed)
        more.append(button('Restore ' + name, () => commit(v, 'restore', { name }, ideas)));
      box.append(more);
    }
    const actions = line(button('Not now', shelves));
    if (v.files.some(f => f.tags.length)) actions.prepend(button('Combine tags', () => editor(v)));
    box.append(actions);
  }
  function editor(v, rule = { tags: [] }) {
    const box = page('New tag collection', v);
    const name = node('input', '');
    name.maxLength = 60;
    name.setAttribute('aria-label', 'Collection name');
    name.placeholder = 'Collection name';
    name.value = rule.name || '';
    const mode = node('select', '');
    mode.setAttribute('aria-label', 'Match tags');
    mode.append(
      new Option('Match all selected tags', 'all'),
      new Option('Match any selected tag', 'any')
    );
    const tags = new Set(rule.tags);
    const choices = line();
    const count = node('p', '');
    count.setAttribute('role', 'status');
    const examples = node('div', '');
    const values = () => ({ name: name.value.trim(), tags: [...tags], any: mode.value === 'any' });
    const save = button('Save to Shelves', () => {
      const draft = values();
      commit(v, 'save', draft, next => ideas(next, draft.name + ' saved to Shelves.'));
    });
    save.className = 'library-primary';
    function draw() {
      const draft = values();
      const files = matchesRule(v.files, draft);
      count.textContent =
        filesLabel(files.length) + ' match now. Membership updates when you change saved tags.';
      examples.replaceChildren(...files.slice(0, 3).map(f => node('p', f.path)));
      const duplicate = v.collections.some(c => c.name.toLowerCase() === draft.name.toLowerCase());
      if (duplicate)
        count.textContent =
          'Choose a different name. You already have a collection with this name.';
      if (tags.size > 32) count.textContent = 'Choose up to 32 tags.';
      save.disabled = !draft.name || !tags.size || tags.size > 32 || duplicate;
    }
    for (const tag of [...new Set(v.files.flatMap(f => f.tags))].sort()) {
      const toggle = button(tag, () => {
        if (tags.has(tag)) tags.delete(tag);
        else tags.add(tag);
        toggle.setAttribute('aria-pressed', String(tags.has(tag)));
        draw();
      });
      toggle.setAttribute('aria-pressed', String(tags.has(tag)));
      choices.append(toggle);
    }
    mode.onchange = name.oninput = draw;
    const label = node('label', 'Collection name');
    label.append(name);
    box.append(
      label,
      mode,
      choices,
      count,
      examples,
      line(
        save,
        button('Cancel', () => ideas(v))
      )
    );
    draw();
    name.focus();
  }
  return { mount };
}
