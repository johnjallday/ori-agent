import { notesRequest } from './notes-api.js';
import { checklistControls, checklistItems } from './quick-note-checklist.js';

// A repaint of the same preview keeps its live textarea and its save state.
// A new selection gets a different object, even for the same filename.
const readers = new WeakMap();
const buttonClass = 'modern-btn modern-btn-secondary modern-btn-sm';

export function lineToTodo(text, caret) {
  const start = text.slice(0, caret).lastIndexOf('\n') + 1;
  const line = text.slice(start).split('\n', 1)[0];
  if (!line.trim() || /^\s*(?:[-+*]|\d+[.)])\s+\[[ xX]\]/.test(line)) return null;
  const [prefix, indent] = /^(\s*)(?:(?:[-+*]|\d+[.)])[ \t]+)?/.exec(line);
  return { start, end: start + prefix.length, replacement: indent + '- [ ] ' };
}

export function captureReader(doc, preview, { ref, refresh, request = notesRequest }) {
  if (readers.has(preview)) return readers.get(preview);
  const { name, capture } = preview;
  const node = (tag, text = '') => {
    const n = doc.createElement(tag);
    n.textContent = text;
    return n;
  };
  const root = node('div');
  root.className = 'quick-note-reader';
  const message = node('p');
  message.setAttribute('role', 'alert');
  const actions = node('div');
  actions.className = 'quick-note-reader__actions';
  const button = (label, action) => {
    const b = node('button', label);
    b.type = 'button';
    b.className = buttonClass;
    b.addEventListener('click', action);
    return b;
  };
  let field = node('textarea');
  field.rows = 6;
  field.maxLength = 4000;
  field.setAttribute('aria-label', 'Quick note text');
  field.setAttribute('data-note-inventory-control', 'edit-draft');
  let busy = false;
  async function save(text, focusKey) {
    if (busy) return;
    busy = true;
    field.readOnly = true;
    message.textContent = '';
    const controls = [...root.querySelectorAll('button, input')];
    const previous = controls.map(c => c.disabled);
    controls.forEach(c => (c.disabled = true));
    try {
      const result = await request('/capture', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, source_ref: ref, revision: capture.revision, text })
      });
      if (result?.saved !== true) throw new Error('Ori could not confirm the save.');
      await refresh(focusKey);
    } catch (err) {
      message.textContent =
        (err?.message || 'Ori could not save this change.') +
        (root.contains(field) ? ' Your draft is here to copy.' : '');
    } finally {
      busy = false;
      field.readOnly = false;
      controls.forEach((c, i) => (c.disabled = previous[i]));
    }
  }
  const edit = button('Edit', editor);
  edit.dataset.captureFocus = 'edit';
  function reader() {
    message.textContent = '';
    root.replaceChildren();
    const prose = text => {
      if (!text) return;
      const p = node('p', text);
      p.className = 'quick-note-reader__prose';
      root.append(p);
    };
    let start = 0;
    for (const item of checklistItems(capture.text)) {
      prose(capture.text.slice(start, item.start).replace(/\r?\n$/, ''));
      const label = node('label');
      label.className = 'quick-note-reader__item';
      const box = node('input');
      box.type = 'checkbox';
      box.checked = item.checked;
      box.dataset.captureFocus = `item-${item.marker}`;
      box.setAttribute('data-note-inventory-control', box.dataset.captureFocus);
      box.addEventListener('change', () => {
        // Keep the confirmed state until the server proves the write. A
        // failed request must not leave a seemingly checked-off item.
        box.checked = item.checked;
        const text =
          capture.text.slice(0, item.marker) +
          (item.checked ? ' ' : 'x') +
          capture.text.slice(item.marker + 1);
        void save(text, box.dataset.captureFocus);
      });
      label.append(box, node('span', item.label));
      root.append(label);
      start = item.end + 1;
    }
    prose(capture.text.slice(start));
    root.append(node('p', `Captured by Ori on ${capture.date}.`), edit, message);
  }
  function editor() {
    // Drop input listeners and controls from any cancelled editing session.
    field = field.cloneNode(false);
    field.value = capture.text;
    const [hint, add] = checklistControls(doc, field, {
      hintID: 'quick-note-edit-hint',
      hintClass: 'quick-note-reader__hint',
      buttonClass
    });
    const convert = button('Turn line into to-do', () => {
      const edit = lineToTodo(field.value, field.selectionStart);
      if (
        edit &&
        field.value.length + edit.replacement.length - (edit.end - edit.start) <= field.maxLength
      ) {
        field.setRangeText(edit.replacement, edit.start, edit.end, 'preserve');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
      field.focus();
    });
    const cancel = button('Cancel', () => {
      reader();
      edit.focus();
    });
    actions.replaceChildren(
      add,
      convert,
      button('Save', () => save(field.value, 'edit')),
      cancel
    );
    message.textContent = '';
    root.replaceChildren(field, hint, actions, message);
    field.focus();
  }
  reader();
  readers.set(preview, root);
  return root;
}
