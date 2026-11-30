const MARKER = '- [ ] ';
const EXAMPLE = `${MARKER}Call the dentist`;

export const EDITOR_LIST_HINT = `Making a list? Add this in your notes editor: ${EXAMPLE}.`;

const TIP =
  'This is a note. When Ori reviews it, you can choose which items to track as follow-ups.';
const SESSION_KEY = 'ori.quick-note.checklist-tip-seen';
let seenOnPage = false;

// Keep offsets in the original text. A toggle replaces exactly one marker
// character, even with duplicate labels, CRLF, indentation or ordered lists.
export function checklistItems(text) {
  const items = [];
  let fence = '';
  let start = 0;
  for (const line of text.split('\n')) {
    const end = start + line.length;
    const delimiter = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (delimiter) {
      if (!fence) fence = delimiter[1];
      else if (delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = '';
    } else if (!fence) {
      const match = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX])\][ \t]+(\S[^\r\n]*)\r?$/.exec(line);
      if (match)
        items.push({
          start,
          end,
          marker: start + match[1].length,
          checked: match[2] !== ' ',
          label: match[3].trimEnd()
        });
    }
    start = end + 1;
  }
  return items;
}

// Only called when a confirmed receipt will be shown. Store a flag, never
// draft text or a notebook identifier. Blocked storage still allows the save.
export function checklistReceipt(receipt, submittedText) {
  if (seenOnPage) return receipt;
  if (!checklistItems(submittedText).length) return receipt;
  seenOnPage = true;
  try {
    if (sessionStorage.getItem(SESSION_KEY)) return receipt;
    sessionStorage.setItem(SESSION_KEY, '1');
  } catch {
    // Fall back to once per page when browser storage is unavailable.
  }
  return `${receipt} ${TIP}`;
}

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
