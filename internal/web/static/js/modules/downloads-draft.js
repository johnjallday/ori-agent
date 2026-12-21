// An email draft to edit, copy and, through Personal HQ's account, review and
// send. It is a piece of text in this page: Ori keeps no copy, so leaving it
// asks first, and going to its review and back keeps every word.
import { sizeText } from './downloads-list.js';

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

/** Who an email goes out from, as a person reads it. */
export const sender = ({ name, address: from }) => (name ? `${name} <${from}>` : from);

/**
 * Asks before any way out of a screen that holds an edited draft, and lets the
 * browser ask before the page is closed. Pressing a way out again never
 * answers for the person, so a double press cannot throw the draft away.
 * `through` lets a way out pass that keeps the draft, such as Edit draft.
 */
export function holdDraft(
  screen,
  { node, button, draft, text, restore, focus, through, win = window }
) {
  const { footer, current, guard } = screen;
  const edited = () => current() && text() !== draft.kept;
  guard(go => {
    if (through?.(go) || !edited()) return go();
    const stay = button('Keep editing', () => {
      restore();
      focus?.();
    });
    const warning = node('span', 'Your changes are not copied or saved.', 'dm-progress');
    warning.setAttribute('role', 'alert');
    footer.replaceChildren(
      stay,
      warning,
      button('Leave without them', () => {
        draft.kept = text();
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

/**
 * The draft's fields. `draft` is its state and outlives this screen: To,
 * Subject, Message, whether the original is attached and the last text the
 * person would not miss. `sending`, when Ori may send, adds From and Review
 * email: `from` says who sends, or why nobody can; `review` goes on with the
 * fields as they stand; `note` and `field` say what stopped the last review.
 */
export function editDraft(screen, { node, button, to = '', draft, sending, win = window }) {
  const { panel, footer, current } = screen;
  draft.to ??= to;
  const form = node('form', '', 'dm-draft');
  form.onsubmit = event => event.preventDefault();
  const from = sending && node('p', 'From …', 'dm-from');
  if (from) form.append(from);
  const field = (label, el, value, max) => {
    const wrap = node('label', label);
    el.value = value;
    el.maxLength = max;
    wrap.append(el);
    form.append(wrap);
    return el;
  };
  const recipient = field('To', node('input'), draft.to, 320);
  recipient.type = 'text';
  recipient.inputMode = 'email';
  recipient.autocomplete = 'off';
  recipient.spellcheck = false;
  recipient.placeholder = 'Add an address';
  const subject = field('Subject', node('input'), draft.subject, 1000);
  const message = field('Message', node('textarea'), draft.message, 20000);
  message.rows = 9;
  const fields = { to: recipient, subject, message };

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
  draft.kept ??= text(); // the last version the person would not miss
  const keep = () =>
    Object.assign(draft, { to: recipient.value, subject: subject.value, message: message.value });
  const said = node('span', '', 'dm-progress');
  said.setAttribute('role', 'status');
  const copied = () => {
    draft.kept = text();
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
    sending ? '' : 'dm-primary'
  );
  whole.oncopy = () => {
    const all = whole.selectionEnd - whole.selectionStart === whole.value.length;
    if (all && whole.value === text()) setTimeout(() => current() && copied());
  };
  // The original goes only when the person ticks it, every time.
  const file = sending?.file;
  let attach, wrap;
  if (file) {
    wrap = node('label', '', 'dm-attach');
    attach = node('input');
    attach.type = 'checkbox';
    attach.checked = draft.attach === true;
    attach.onchange = () => (draft.attach = attach.checked);
    wrap.append(attach, node('span', `Attach original · ${file.size}`));
    form.append(wrap);
    fields.attach = attach;
  }
  // What stopped the last review, beside the field it is about.
  const problem = node('p', sending?.note || '', 'dm-problem');
  problem.setAttribute('role', 'alert');
  problem.hidden = !sending?.note;
  form.append(problem);
  const mark = name => {
    for (const [key, el] of Object.entries(fields))
      if (key === name) el.setAttribute('aria-invalid', 'true');
      else el.removeAttribute?.('aria-invalid');
  };
  if (sending?.field) mark(sending.field);
  form.oninput = () => {
    keep();
    said.textContent = '';
    manual.hidden = true;
  };
  const usual = [button('Back', () => screen.leave()), said, copy];
  let review;
  if (sending) {
    review = button(
      'Review email',
      () => {
        keep();
        if (attach) draft.attach = attach.checked;
        const empty = ['to', 'subject', 'message'].find(name => !fields[name].value.trim());
        if (empty) {
          problem.textContent = {
            to: 'Type the address to send this to.',
            subject: 'Add a subject.',
            message: 'Write a message.'
          }[empty];
          problem.hidden = false;
          mark(empty);
          return fields[empty].focus();
        }
        sending.review(draft);
      },
      'dm-primary'
    );
    usual.push(review);
    // Who sends is known without asking Google or a model.
    void Promise.resolve(sending.from).then(answer => {
      if (!current()) return;
      if (answer?.from) {
        from.textContent = `From ${sender(answer.from)}`;
        // Too big for Gmail is said here, before any review.
        if (attach && file.bytes > answer.max_file_bytes) {
          attach.disabled = true;
          attach.checked = draft.attach = false;
          // In the unit the file's own size is shown in.
          const limit = sizeText(answer.max_file_bytes);
          wrap.append(
            node(
              'small',
              limit === file.size
                ? `Gmail sends attachments up to ${limit}, and this file is just over that.`
                : `Gmail sends attachments up to ${limit}. This file is ${file.size}.`
            )
          );
        }
        return;
      }
      from.textContent = '';
      from.hidden = true;
      usual.splice(usual.indexOf(review), 1);
      footer.replaceChildren(...usual);
      copy.className = 'dm-primary';
      sending.cannot?.(panel, answer?.unavailable, form);
    });
  }
  footer.replaceChildren(...usual);
  if (sending?.field) fields[sending.field].focus();

  holdDraft(screen, {
    node,
    button,
    draft,
    text,
    win,
    restore: () => footer.replaceChildren(...usual),
    focus: () => message.focus()
  });
}
