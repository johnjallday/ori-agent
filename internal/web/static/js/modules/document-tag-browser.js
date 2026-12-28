import { node, button } from './away-file.js';

const key = text => text.normalize('NFC').toLowerCase();
export function filterTaggedFiles(files, { tags = [], untagged = false, hide = false, term = '' }) {
  const saved = [],
    pending = [];
  const query = key(term.trim());
  for (const file of files) {
    if (!key(file.path).includes(query)) continue;
    const confirmed = file.tags.filter(t => t.state === 'saved').map(t => key(t.name));
    if (untagged && confirmed.length) continue;
    if (tags.every(name => confirmed.includes(key(name)))) saved.push(file);
    else if (!hide && tags.every(name => file.tags.some(t => key(t.name) === key(name))))
      pending.push(file);
  }
  return { saved, pending };
}

export function browseTags(view, { page, line, check, review, close, saveRule }, initial) {
  const tags = new Map(),
    savedNames = new Set();
  for (const file of view.files)
    for (const tag of file.tags) {
      tags.set(key(tag.name), tag.name);
      if (tag.state === 'saved') savedNames.add(key(tag.name));
    }
  const aliases = new Map(Object.entries(view.tag_aliases || {}));
  const selected = new Set(initial ? [key(aliases.get(initial.name) || initial.name)] : []);
  const filters = line();
  const search = node('input');
  search.type = 'search';
  search.className = 'form-control';
  search.placeholder = 'Find by filename or folder';
  search.setAttribute('aria-label', search.placeholder);
  const untagged = check('No saved tags'),
    hide = check('Hide suggestions');
  const results = node('section');
  results.className = 'doc-tag-results';
  const status = node('p');
  status.setAttribute('role', 'status');
  const save = button('Save as collection', async () => {
    save.disabled = true;
    try {
      await saveRule([...selected].map(k => tags.get(k)));
    } catch {
      status.textContent = 'Check your saved tags and reopen Files to try again.';
    } finally {
      save.disabled = false;
    }
  });
  const choices = [...tags.keys()].sort().map(name => {
    const b = button(tags.get(name), () => {
      if (selected.has(name)) selected.delete(name);
      else selected.add(name);
      untagged.firstChild.checked = false;
      draw();
    });
    filters.append(b);
    return { name, b };
  });
  function draw() {
    const opts = {
      tags: [...selected],
      untagged: untagged.firstChild.checked,
      hide: hide.firstChild.checked,
      term: search.value
    };
    for (const { name, b } of choices) {
      b.setAttribute('aria-pressed', String(selected.has(name)));
      b.hidden = opts.hide && !savedNames.has(name) && !selected.has(name);
    }
    save.hidden =
      !selected.size || selected.size > 32 || ![...selected].every(k => savedNames.has(k));
    const { saved, pending } = filterTaggedFiles(view.files, opts);
    status.textContent =
      `${saved.length} ${opts.untagged ? 'untagged' : opts.tags.length ? (saved.length === 1 ? 'saved match' : 'saved matches') : saved.length === 1 ? 'file' : 'files'}` +
      (opts.hide
        ? ''
        : ` · ${pending.length} suggested ${pending.length === 1 ? 'match' : 'matches'}`);
    if (view.unavailable) status.append(` · ${view.unavailable} unavailable`);
    results.replaceChildren();
    for (const [label, files] of [
      [opts.untagged ? 'No saved tags' : opts.tags.length ? 'Saved matches' : 'Files', saved],
      ['Suggested matches', pending]
    ]) {
      if (!files.length) continue;
      results.append(node('h3', label));
      for (const file of files) {
        const row = node('article');
        row.append(node('strong', file.path));
        const badges = line();
        for (const t of file.tags) {
          if (opts.hide && t.state === 'pending') continue;
          const b = button((t.state === 'saved' ? '✓ ' : 'Suggested · ') + t.name, () => {
            selected.add(key(t.name));
            untagged.firstChild.checked = false;
            draw();
            search.focus();
          });
          b.className = 'doc-tag-chip';
          b.dataset.kind = t.state;
          badges.append(b);
        }
        if (!badges.childElementCount) badges.append(node('small', 'No saved tags'));
        row.append(badges);
        results.append(row);
      }
    }
    if (!saved.length && !pending.length)
      results.append(
        node('p', 'No matching files. Remove a filter or choose more files in First look.')
      );
  }
  untagged.onchange = () => {
    selected.clear();
    draw();
  };
  hide.onchange = draw;
  search.oninput = draw;
  page(
    'Find by tag',
    node(
      'p',
      'Across reviewed documents and the files shown here. Select tags to match all of them.'
    ),
    search,
    filters,
    line(untagged, hide, save),
    status,
    results,
    line(button('Review tags', review), button('Back to Files', close, true))
  );
  draw();
}
