// An email draft to edit and copy. It is a piece of text and nothing else: Ori
// looks for no mailbox and keeps no copy, so leaving it asks first.

const address = /[\p{L}\p{N}][\p{L}\p{N}._%+-]*@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
// What stands before an address to write to: "email …", "send it to Sarah <…".
// "The bill from …" and "not …" name somebody else.
const toward =
  /(?:^|\b(?:to|e-?mail|mail|send|forward|ask|tell|notify|remind|message|write|reply|cc|recipient|let)\b(?:(?!\b(?:from|not|by|of|about|except|without|pay|paid|is|was)\b)[^.;!?\n]){0,60})[\s<("'“:]*$/i;

/**
 * The one address the person asked to write to, as they typed it. A name is no
 * address, another role in the sentence is no recipient, and several are theirs
 * to choose from. When in doubt it stays empty.
 */
export function addressIn(text) {
  const found = new Map();
  for (const { 0: one, index } of text.matchAll(address)) {
    const before = text.slice(0, index).replace(address, 'them');
    if (toward.test(before)) found.set(one.toLowerCase(), one);
  }
  return found.size === 1 ? [...found.values()][0] : '';
}

/** What Copy takes: the fields as they are now. */
export function draftText({ to, subject, message }) {
  const lines = [`Subject: ${subject.trim()}`, '', message];
  if (to.trim()) lines.unshift(`To: ${to.trim()}`);
  return lines.join('\n');
}

export function editDraft(screen, { node, button, to, draft, win = window }) {
  const { panel, footer, current, guard } = screen;
  const form = node('form', '', 'dm-draft');
  form.onsubmit = event => event.preventDefault();
  const field = (label, el, value, max) => {
    const wrap = node('label', label);
    el.value = value;
    el.maxLength = max;
    wrap.append(el);
    form.append(wrap);
    return el;
  };
  const recipient = field('To', node('input'), to, 320);
  recipient.type = 'text';
  recipient.inputMode = 'email';
  recipient.autocomplete = 'off';
  recipient.spellcheck = false;
  recipient.placeholder = 'Add an address';
  const subject = field('Subject', node('input'), draft.subject, 1000);
  const message = field('Message', node('textarea'), draft.message, 20000);
  message.rows = 9;

  // Shown only when the browser refuses the clipboard.
  const manual = node('div', '', 'dm-draft-manual');
  manual.hidden = true;
  const whole = node('textarea');
  whole.readOnly = true;
  whole.rows = 6;
  const manualLabel = node(
    'label',
    'Your browser didn’t allow the copy. Press ⌘C to copy this text.'
  );
  manualLabel.append(whole);
  manual.append(manualLabel);
  panel.append(form, manual);

  const text = () =>
    draftText({ to: recipient.value, subject: subject.value, message: message.value });
  let kept = text(); // the last version the person would not miss
  const edited = () => current() && text() !== kept;
  const said = node('span', '', 'dm-progress');
  said.setAttribute('role', 'status');
  const copied = () => {
    kept = text();
    manual.hidden = true;
    said.textContent = 'Copied.';
  };
  const copy = button(
    'Copy draft',
    async () => {
      const now = text();
      try {
        await win.navigator.clipboard.writeText(now);
        if (current() && now === text()) copied();
      } catch {
        if (!current()) return;
        said.textContent = '';
        whole.value = now;
        manual.hidden = false;
        whole.focus();
        whole.select();
      }
    },
    'dm-primary'
  );
  whole.oncopy = () => {
    const all = whole.selectionEnd - whole.selectionStart === whole.value.length;
    if (all && whole.value === text()) setTimeout(() => current() && copied());
  };
  form.oninput = () => {
    said.textContent = '';
    manual.hidden = true;
  };
  const usual = [button('Back', () => screen.leave()), said, copy];
  footer.replaceChildren(...usual);

  // Every way out comes here first. Pressing one again never answers for the
  // person, so a double press cannot throw the draft away.
  guard(go => {
    if (!edited()) return go();
    const stay = button('Keep editing', () => {
      footer.replaceChildren(...usual);
      message.focus();
    });
    const warning = node('span', 'Your changes are not copied or saved.', 'dm-progress');
    warning.setAttribute('role', 'alert');
    footer.replaceChildren(
      stay,
      warning,
      button('Leave without them', () => {
        kept = text();
        go();
      })
    );
    stay.focus();
  });
  // Closing or reloading the page is the browser's to ask about.
  const unload = event => {
    if (!current()) return win.removeEventListener('beforeunload', unload);
    if (edited()) event.preventDefault();
  };
  win.addEventListener('beforeunload', unload);
}
