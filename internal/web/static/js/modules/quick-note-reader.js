import { notesRequest } from './notes-api.js';
import { checklistControls } from './quick-note-checklist.js';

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
  const field = node('textarea');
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
    const body = node('p', capture.text);
    body.className = 'quick-note-reader__prose';
    root.replaceChildren(body, node('p', `Captured by Ori on ${capture.date}.`), edit, message);
  }
  function editor() {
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
