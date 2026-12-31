import { guideLimit, size } from './documents-questions.js';

let count = 0;

// A text field that says how much room is left, for any guidance the owner
// writes. `onleave` returns focus without closing the dialog or the drawer.
export function guidanceField(
  node,
  { value, label, placeholder = '', rows = 2, oninput, onleave }
) {
  const field = node('div', '', 'doc-guidance-field');
  const area = node('textarea', '', 'form-control');
  const left = node('small', '');
  left.id = `doc-guidance-${++count}`;
  area.rows = rows;
  area.value = value;
  area.placeholder = placeholder;
  area.setAttribute('aria-label', label);
  area.setAttribute('aria-describedby', left.id);
  const measure = () => {
    const used = size(area.value);
    const over = used - guideLimit;
    left.textContent = over > 0 ? `Shorten by ${over}` : `${used} / ${guideLimit}`;
    left.classList.toggle('is-over', over > 0);
    area.setAttribute('aria-invalid', String(over > 0));
  };
  area.oninput = () => {
    measure();
    oninput(area.value);
  };
  // Escape leaves the field. It must not lose what is being written.
  area.onkeydown = event => {
    if (event.key !== 'Escape' && !(event.key === 'Enter' && (event.metaKey || event.ctrlKey)))
      return;
    event.preventDefault();
    event.stopPropagation();
    onleave();
  };
  measure();
  field.append(area, left);
  return { field, area };
}
