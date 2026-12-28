import {
  collectionUndo,
  exceptionEditor,
  membershipChanges
} from './tag-collection-maintenance.js';
import { visitOriginal } from './tag-collection-original.js';
import { renderHome } from './tag-collection-home.js';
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

export async function collectionRequest(id, action = 'list', fields = {}, origin) {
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
  if (!['list', 'passages'].includes(action)) notifyTags(origin);
  return view;
}

export const filesLabel = n => n + (n === 1 ? ' file' : ' files');

// Small spine marks on the book covers. The paths are fixed artwork.
export function coverFor(c) {
  const subject = [c.name, ...c.tags].join(' ');
  if (/music|studio|audio/i.test(subject))
    return ['jade', 'M9 17V6l11-3v13M9 9l11-3M9 17a3 3 0 1 1-3-3h3M20 16a3 3 0 1 1-3-3h3'];
  if (/finance|tax|receipts?|invoice/i.test(subject))
    return ['rust', 'M5 3h14v18l-3-2-4 2-4-2-3 2zM8 8h8m-8 4h5m-5 4h8'];
  if (/travel|trip/i.test(subject))
    return ['blue', 'M3 5l6-2 6 2 6-2v16l-6 2-6-2-6 2zM9 3v16m6-14v16'];
  return ['plum', 'M3 5q5-2 9 1 4-3 9-1v15q-5-2-9 1-4-3-9-1zM12 6v15'];
}

export const ruleLabel = c =>
  (c.tags.length > 1 ? (c.any ? 'Any of · ' : 'All of · ') : 'Saved tag · ') + c.tags.join(', ');

export function tagShelves(ui, shelves) {
  const { id, body, node, button, dialog, manager } = ui;
  const origin = Symbol();
  const controller = new AbortController();
  const signal = controller.signal;
  dialog.addEventListener('close', () => controller.abort(), { once: true });
  let refresh;
  const active = () => dialog.open && body.querySelector('.tag-shelf');
  watchTags(event => {
    if (event.detail !== origin && active()) (refresh || shelves)();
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
  // The Library clears the old room before starting a request. Keep a
  // marker in the new room so hiding the tab or receiving an invalidation
  // also retires an in-flight response through the Library's revision.
  function run(room, title, read, paint) {
    return ui.run(
      room,
      title,
      async () => {
        const pending = panel(body);
        try {
          return await read();
        } finally {
          pending.remove();
        }
      },
      paint
    );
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
  function openHome(key, filter = {}) {
    refresh = () => openHome(key, filter);
    run(
      'shelves',
      'Collection',
      () =>
        filter.passages && filter.term
          ? collectionRequest(id, 'passages', { id: key, term: filter.term })
          : collectionRequest(id),
      v => home(v, key, filter)
    );
  }
  function home(v, key, filter) {
    const c = v.collections.find(entry => entry.id === key);
    if (!c) return shelves();
    const box = page(c.name, v);
    const actions = line(
      button('Back to Shelves', shelves),
      button('Edit rule', () => editor(v, c)),
      button('Manage files', () =>
        exceptionEditor(
          { node, button, box: page('Manage files · ' + c.name, v), commit, home },
          v,
          c
        )
      ),
      button('Remove collection', () => {
        const confirm = page('Remove ' + c.name + '?', v);
        confirm.append(
          node(
            'p',
            'Only this collection and its pins and exceptions will be removed. Originals, tags and other collections stay in place.'
          ),
          line(
            button('Remove from Shelves', () => commit(v, 'remove', { id: c.id }, shelves)),
            button('Cancel', () => home(v, c.id, filter))
          )
        );
      })
    );
    const undo = collectionUndo({ button, commit, home, shelves }, v, c);
    if (undo) actions.append(undo);
    box.append(actions, node('p', ruleLabel(c)));
    function visit(file, filter) {
      refresh = () => openHome(key, filter);
      visitOriginal({ ...ui, run }, c, file, () => collectionRequest(id), refresh);
    }
    renderHome(
      {
        node,
        button,
        manager,
        line,
        box,
        openHome,
        commit,
        home,
        filesLabel,
        visit,
        onFilter: state => {
          refresh = () => openHome(key, state);
        }
      },
      v,
      c,
      filter
    );
  }
  function card(c) {
    const b = button('', () => openHome(c.id));
    b.className = 'tag-book';
    b.setAttribute('aria-label', 'Open ' + c.name + ' · ' + filesLabel(c.members.length));
    const [tint, path] = coverFor(c);
    b.dataset.tint = tint;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('viewBox', '0 0 24 24');
    const art = document.createElementNS(svg.namespaceURI, 'path');
    art.setAttribute('d', path);
    svg.append(art);
    b.append(
      svg,
      node('span', filesLabel(c.members.length)),
      node('strong', c.name),
      node('small', ruleLabel(c))
    );
    return b;
  }
  function mount() {
    refresh = null;
    const box = panel(body);
    box.textContent = 'Checking saved tags…';
    collectionRequest(id)
      .then(v => {
        if (!box.isConnected || !dialog.open) return;
        box.replaceChildren(node('h4', 'From saved tags'));
        coverage(box, v);
        const grid = node('div', '');
        grid.className = 'tag-books';
        for (const c of v.collections) grid.append(card(c));
        if (v.collections.length) box.append(grid);
        else
          box.append(
            node(
              'p',
              'No tag collections yet. Save private tags in Files to group documents across folders. No indexing needed.'
            )
          );
        const actions = line(button(manager.name + '’s collection ideas', () => ideas(v)));
        if (v.files.some(f => f.tags.length))
          actions.append(button('New tag collection', () => editor(v)));
        const undo = collectionUndo({ button, commit, home, shelves }, v);
        if (undo) actions.append(undo);
        box.append(actions);
      })
      .catch(() => {
        if (box.isConnected)
          box.textContent = 'Tag collections unavailable. Check Documents access and its manager.';
      });
  }
  function page(title, v) {
    refresh = null;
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
      () => collectionRequest(id, action, { ...fields, revision: v.revision }, origin),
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
    const box = page(rule.id ? 'Edit tag collection' : 'New tag collection', v);
    if (rule.fromFiles)
      box.append(
        node('p', 'Only the selected tags become the rule. The search in Files stays temporary.')
      );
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
    mode.value = rule.any ? 'any' : 'all';
    const tags = new Set(rule.tags);
    const choices = line();
    const count = node('p', '');
    count.setAttribute('role', 'status');
    const examples = node('div', '');
    const values = () => ({
      id: rule.id,
      name: name.value.trim(),
      tags: [...tags],
      any: mode.value === 'any'
    });
    const save = button(rule.id ? 'Save changes' : 'Save to Shelves', () => {
      const draft = values();
      commit(v, 'save', draft, next =>
        rule.id || rule.fromFiles
          ? home(next, next.selected)
          : ideas(next, draft.name + ' saved to Shelves.')
      );
    });
    save.className = 'library-primary';
    function draw() {
      const draft = values();
      const files = matchesRule(v.files, { ...draft, exceptions: rule.exceptions });
      count.textContent =
        filesLabel(files.length) +
        (files.length === 1 ? ' matches' : ' match') +
        ' now. Membership updates when you change saved tags.';
      if (rule.id) {
        examples.replaceChildren();
        const { gained, lost } = membershipChanges(v.files, rule.members, files);
        for (const [title, rows] of [
          ['Gained', gained],
          ['Lost', lost]
        ]) {
          const section = node('div', '');
          section.append(node('strong', title + ' · ' + rows.length));
          const names = node('ul', '');
          for (const f of rows) names.append(node('li', f.path));
          section.append(names);
          examples.append(section);
        }
        if (Object.keys(rule.exceptions).length)
          examples.append(node('small', 'Manual inclusions and exclusions still apply.'));
      } else examples.replaceChildren(...files.slice(0, 3).map(f => node('p', f.path)));
      const duplicate = v.collections.some(
        c => c.id !== rule.id && c.name.toLowerCase() === draft.name.toLowerCase()
      );
      if (duplicate)
        count.textContent =
          'Choose a different name. You already have a collection with this name.';
      if (tags.size > 32) count.textContent = 'Choose up to 32 tags.';
      save.disabled = !draft.name || !tags.size || tags.size > 32 || duplicate;
    }
    for (const tag of [...new Set([...rule.tags, ...v.files.flatMap(f => f.tags)])].sort()) {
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
        button('Cancel', () => (rule.id ? home(v, rule.id) : ideas(v)))
      )
    );
    draw();
    name.focus();
  }
  ui.tagRule = (v, tags) => editor(v, { tags, fromFiles: true });
  return { mount };
}
