import { button, node } from './personal-vault.js';

// Only proposed labels live here. No folder IDs or assignment controls are
// part of this step. Repeated proposals across batches collapse into one.
export function categoryIdeas(body, actions, error, existing, suggestions, discard, save) {
  const key = name => name.trim().toLowerCase();
  const known = new Set(existing.map(key));
  const seen = new Set(known);
  const ideas = [];
  // These edits belong only to this review. Saving starts a separate,
  // persistent undo step for the accepted labels.
  const removed = [];
  for (const { category, reason } of suggestions || []) {
    if (seen.has(key(category))) continue;
    seen.add(key(category));
    ideas.push({ name: category, reason });
  }

  const heading = node('div', '', 'hc-bar');
  const count = node('h3');
  const add = button('Add category', () => {
    ideas.push({ name: '', reason: '' });
    render(ideas.length - 1);
  });
  add.className = 'hc-link';
  heading.append(count, add);
  const list = node('div', '', 'hc-ideas');
  body.append(heading, list);
  if (existing.length) {
    const kept = node('details', '', 'hc-results');
    kept.append(
      node('summary', 'Already saved · ' + existing.length),
      node('small', existing.join(' · '))
    );
    body.append(kept);
  }
  const notice = node('div', '', 'hc-idea-undo');
  const note = node('span');
  note.setAttribute('role', 'status');
  const undo = button('Undo', () => {
    const { index, item } = removed.pop();
    ideas.splice(index, 0, item);
    render();
    list.querySelectorAll('.hc-idea-edit')[index].focus();
  });
  notice.append(note, undo);
  const accept = button('Save categories', () => save(ideas.map(item => item.name.trim())), true);
  actions.append(notice, button('Discard', discard), accept);

  function validate() {
    const names = ideas.map(item => key(item.name));
    const invalid = names.some(n => !n || /^ungrouped$|^\.{1,2}$|[/\\]/i.test(n) || known.has(n));
    const repeated = new Set(names).size !== names.length;
    accept.disabled = invalid || repeated || !names.length || names.length > 30;
    error.textContent =
      names.length > 30
        ? 'Keep up to 30 new categories.'
        : repeated || invalid
          ? 'Use a distinct new name for each category. Avoid paths and the label Ungrouped.'
          : '';
  }

  function render(editing = -1) {
    list.replaceChildren();
    notice.hidden = !removed.length;
    note.textContent = removed.at(-1)?.message || '';
    count.textContent = ideas.length + (ideas.length === 1 ? ' new category' : ' new categories');
    add.disabled = ideas.length >= 30;
    if (!ideas.length)
      list.append(
        node('p', 'No new categories to save. Add one of your own or return to your folders.')
      );
    for (const [index, item] of ideas.entries()) {
      const row = node('div', '', 'hc-idea');
      const number = node('span', String(index + 1).padStart(2, '0'), 'hc-idea-number');
      number.setAttribute('aria-hidden', 'true');
      const text = node('div');
      row.append(number, text);
      list.append(row);
      if (editing !== index) {
        text.append(node('strong', item.name || 'Untitled'));
        if (item.reason) text.append(node('small', item.reason));
        const edit = button('Edit', () => render(index));
        edit.className = 'hc-idea-edit';
        edit.setAttribute('aria-label', 'Edit suggestion ' + item.name);
        row.append(edit);
        continue;
      }
      const originalName = item.name;
      const remove = (mergeInto = '') => {
        ideas.splice(index, 1);
        // Clearing the field and choosing Done also removes the suggestion.
        // Cancelling an empty new row should leave the previous Undo intact.
        item.name = item.name.trim() || originalName;
        if (item.name) {
          const message = mergeInto
            ? 'Combined ' + item.name + ' with ' + mergeInto + '.'
            : 'Removed ' + item.name + '.';
          removed.push({ index, item, message });
        }
        render();
        if (item.name) undo.focus({ preventScroll: true });
        else add.focus();
      };
      const field = node('input');
      field.setAttribute('aria-label', 'Category name');
      field.value = item.name;
      field.maxLength = 60;
      field.autocomplete = 'off';
      field.addEventListener('input', () => {
        item.name = field.value;
        validate();
      });
      const controls = node('div', '', 'hc-bar');
      const close = () => {
        if (!item.name.trim()) return remove();
        item.name = item.name.trim();
        render();
        list.querySelectorAll('.hc-idea-edit')[index].focus();
      };
      field.addEventListener('keydown', e => {
        if (e.key === 'Enter' && !e.isComposing) close();
      });
      text.append(field, controls);
      if (ideas.length > 1 || existing.length) {
        const merge = node('select');
        merge.setAttribute('aria-label', 'Merge into');
        merge.append(new Option('Merge into…', ''));
        for (const other of ideas)
          if (other !== item && other.name.trim()) merge.append(new Option(other.name, other.name));
        for (const label of existing) merge.append(new Option(label, label));
        merge.addEventListener('change', () => {
          if (merge.value) remove(merge.value);
        });
        controls.append(merge);
      }
      controls.append(
        button('Remove', () => remove()),
        button('Done editing', close)
      );
      field.focus();
      field.select();
    }
    validate();
  }
  if (suggestions === null) add.click();
  else render();
}
