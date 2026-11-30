const MARKER = '- [ ] ';
const EXAMPLE = `${MARKER}Call the dentist`;

// Use the same input path as typing: draft ownership, validation and retry IDs
// stay with the form. Append, never replace a selection or submit the form.
export function checklistControls(doc, field, { hintID, hintClass, buttonClass }) {
  const hint = doc.createElement('p');
  hint.id = hintID;
  hint.className = hintClass;
  hint.textContent = `Making a list? Add a to-do, or type ${EXAMPLE}.`;
  field.setAttribute('aria-describedby', hintID);

  const add = doc.createElement('button');
  add.type = 'button';
  add.className = buttonClass;
  add.textContent = 'Add to-do';
  const suffix = () => (!field.value || field.value.endsWith('\n') ? MARKER : '\n' + MARKER);
  const update = () => {
    // Leave room for the first character after the marker.
    add.disabled = field.readOnly || field.value.length + suffix().length >= field.maxLength;
  };
  update();
  field.addEventListener('input', update);
  add.addEventListener('click', () => {
    if (add.disabled || field.readOnly) return;
    const end = field.value.length;
    field.setRangeText(suffix(), end, end, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.focus();
  });
  return [hint, add];
}
