import { node, button } from './away-file.js';

export function tagGroups(files) {
  const groups = new Map();
  for (const file of files)
    for (const tag of file.tags) {
      const key = tag.state + ':' + tag.name.toLowerCase();
      if (!groups.has(key)) groups.set(key, { name: tag.name, state: tag.state, items: [] });
      groups.get(key).items.push({ file, tag });
    }
  return [...groups.values()].sort(
    (a, b) =>
      a.state.localeCompare(b.state) ||
      b.items.length - a.items.length ||
      a.name.localeCompare(b.name)
  );
}

export function editFor(file, action, from = '', name = '') {
  return { path: file.path, version: file.version, action, from, name };
}
export function describeEdit(edit) {
  const { action, from, name } = edit;
  if (action === 'rename') return `Save “${name}” in place of “${from}”`;
  return `${{ accept: 'Accept', add: 'Add', remove: 'Remove', dismiss: 'Dismiss' }[action]} “${name || from}”`;
}
export function leavePending(draft, selected) {
  return draft.filter(
    edit => !selected.some(({ file, tag }) => edit.path === file.path && edit.from === tag.name)
  );
}

export function fileCount(edits) {
  const n = new Set(edits.map(e => e.path)).size;
  return `${n} file${n === 1 ? '' : 's'}`;
}
export function changeList(edits, remove) {
  const rows = node('div');
  rows.className = 'doc-tags-changes';
  for (const edit of edits) {
    const row = node('article');
    row.append(node('strong', edit.path), node('p', describeEdit(edit)));
    if (remove) row.append(button('Leave unchanged', () => remove(edit)));
    rows.append(row);
  }
  return rows;
}

export function renderReview(view, { page, request, show, close, line, check }, stats, more) {
  const { files, draft = [], receipt, revision } = view;
  const save = edits => request('draft', { edits, revision }, show);
  const review = node('div');
  const controls = line();
  const confirm = () => {
    page(
      `Change tags on ${fileCount(draft)}?`,
      node(
        'p',
        'Only these choices will change. Other suggestions stay pending. Originals and Finder tags stay as they are.'
      ),
      changeList(draft, edit => save(draft.filter(e => e !== edit))),
      line(
        button('Apply changes', () => request('apply', { revision, edits: draft }, show), true),
        button('Back', () => show(view))
      )
    );
  };
  if (draft.length && !view.stale_draft)
    controls.append(button(`Check changes · ${fileCount(draft)}`, confirm, true));
  controls.append(button('Pause review', close));
  if (view.stale_draft)
    review.append(
      node('p', 'Some choices have outdated files. Check the remaining choices before applying.'),
      button('Keep only available choices', () => save(draft))
    );
  if (view.stale_undo)
    review.append(
      node('p', 'A file or decision changed. Undo is unavailable for the last change.')
    );
  if (receipt) {
    const last = node('details');
    last.append(
      node('summary', `Last change · ${fileCount(receipt.edits)}`),
      changeList(receipt.edits)
    );
    const undo = () =>
      page(
        'Undo these changes?',
        changeList(receipt.edits),
        line(
          button('Confirm undo', () => request('undo', { revision }, show), true),
          button('Cancel', () => show(view))
        )
      );
    review.append(line(last, button('Undo', undo)));
  }
  if (draft.length)
    review.append(
      node(
        'p',
        `Ready to check · ${draft.length} choices on ${fileCount(draft)}. Your choices are saved here until you apply them.`
      )
    );
  const groups = tagGroups(files);
  const details = (name, items, state) => {
    const box = node('details');
    const saved = state === 'saved';
    const title = node('summary');
    const count = items.length;
    title.append(node('strong', name), node('span', `${count} file${count === 1 ? '' : 's'}`));
    const examples = node(
      'small',
      items
        .slice(0, 2)
        .map(({ file }) => file.path)
        .join(' · ') + (count > 2 ? ' …' : '')
    );
    title.append(examples);
    box.append(title);
    const manual = !state;
    const field = node('fieldset');
    field.append(node('legend', manual ? 'Pick files' : 'Check the evidence'));
    const picks = items.map(({ file, tag }) => {
      const label = check(file.path, !manual);
      const item = node('div');
      const existing = draft.find(e => e.path === file.path && e.from === (tag?.name || ''));
      if (tag?.reason) item.append(node('small', tag.reason));
      if (existing) item.append(node('p', `Planned · ${describeEdit(existing)}`));
      if (manual) item.append(node('small', file.tags.map(t => t.name).join(' · ') || 'No tags'));
      field.append(label, item);
      return { file, tag, input: label.firstChild };
    });
    const nameInput = node('input');
    nameInput.className = 'form-control';
    nameInput.maxLength = 60;
    nameInput.placeholder = manual ? 'New tag' : 'Rename or merge into another tag';
    nameInput.setAttribute('aria-label', nameInput.placeholder);
    const feedback = node('p');
    feedback.setAttribute('role', 'status');
    function stage(action) {
      const selected = picks.filter(p => p.input.checked);
      const target = action === 'rename' || action === 'add' ? nameInput.value.trim() : '';
      if (!selected.length) {
        feedback.textContent = 'Select at least one file.';
        return;
      }
      if ((action === 'add' || action === 'rename') && (!target || target === name)) {
        feedback.textContent = 'Enter a new tag name.';
        nameInput.focus();
        return;
      }
      const changes = selected
        .filter(
          ({ file }) =>
            action !== 'add' ||
            !file.tags.some(
              t => t.state === 'saved' && t.name.toLowerCase() === target.toLowerCase()
            )
        )
        .map(({ file, tag }) => editFor(file, action, tag?.name, target));
      if (!changes.length) {
        feedback.textContent = 'Those files already have that tag.';
        return;
      }
      const keep = draft.filter(
        e =>
          !changes.some(c => e.path === c.path && (c.from ? c.from === e.from : c.name === e.name))
      );
      save([...keep, ...changes]);
    }
    const actions = line();
    if (!manual) {
      if (!saved) actions.append(button('Accept selected', () => stage('accept'), true));
      actions.append(
        button(saved ? 'Remove selected' : 'Dismiss selected', () =>
          stage(saved ? 'remove' : 'dismiss')
        )
      );
      actions.append(
        button(saved ? 'Close group' : 'Leave pending', () => {
          if (!saved) {
            const kept = leavePending(
              draft,
              picks.filter(p => p.input.checked)
            );
            if (kept.length !== draft.length) return save(kept);
          }
          box.open = false;
          title.focus();
        })
      );
    }
    const toggle = value =>
      picks.forEach(p => {
        p.input.checked = value;
      });
    box.append(
      line(
        button('Select all', () => toggle(true)),
        button('Clear', () => toggle(false))
      ),
      field,
      actions,
      line(
        nameInput,
        button(manual ? 'Add to selected' : 'Rename or merge', () =>
          stage(manual ? 'add' : 'rename')
        )
      ),
      feedback
    );
    return box;
  };
  for (const state of ['pending', 'saved']) {
    const rows = groups.filter(g => g.state === state);
    if (!rows.length) continue;
    review.append(node('h3', state === 'pending' ? 'Suggested tags' : 'Saved tags'));
    for (const group of rows) review.append(details(group.name, group.items, state));
  }
  if (!groups.length)
    review.append(node('p', 'No tags to review. Uncertain files are left untagged.'));
  if (files.length)
    review.append(
      details(
        'Add a tag to files',
        files.map(file => ({ file }))
      )
    );
  page('Review by tag', stats, more, review, controls);
}
