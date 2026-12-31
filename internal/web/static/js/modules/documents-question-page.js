import { illustratedFolder } from './documents-folder-art.js';
import { askFirst, explain, guideLimit, size } from './documents-questions.js';

let count = 0;

// A text field that says how much room is left, for any guidance the owner writes.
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
  // Escape leaves the field. It must not close the dialog and lose the draft.
  area.onkeydown = event => {
    if (event.key !== 'Escape' && !(event.key === 'Enter' && (event.metaKey || event.ctrlKey)))
      return;
    event.preventDefault();
    onleave();
  };
  measure();
  field.append(area, left);
  return { field, area };
}

// One question. Every change stays in `talk`, and `changed` repaints what the
// guide would say.
export function questionPage(ui, { q, talk, now, neutral, isFile, changed }) {
  const { node, button, panel } = ui;
  const id = `doc-question-${++count}`;
  const heading = node('h3', q.question, 'doc-question');
  heading.id = id;
  heading.tabIndex = -1;
  const context = node('p', q.context || '', 'doc-lead');
  context.id = `${id}-context`;
  context.hidden = !q.context;
  panel.append(heading, context);
  if (q.changed) panel.append(node('p', q.changed, 'doc-note'));

  const options = node('div', '', 'doc-options');
  options.setAttribute('role', 'radiogroup');
  options.setAttribute('aria-labelledby', id);
  if (q.context) options.setAttribute('aria-describedby', context.id);
  const picks = new Map();
  function option(pick, style, ...content) {
    const label = node('label', '', `doc-option ${style}`);
    const input = node('input', '');
    input.type = 'radio';
    input.name = id;
    input.checked = talk.picked(q) === pick;
    input.onchange = () => {
      talk.choose(q, pick);
      paint(pick === explain);
      changed();
    };
    picks.set(pick, input);
    label.append(input, ...content);
    options.append(label);
  }
  q.choices.forEach((choice, i) => {
    const text = node('span', '', 'doc-option-text');
    text.append(node('strong', choice.label || choice.name));
    const detail = [choice.label && choice.name, choice.clue].filter(Boolean).join(' · ');
    if (detail) text.append(node('small', detail));
    const art = node('span', '', 'doc-option-art');
    if (isFile(choice.name)) art.append(node('i', '', 'bi bi-file-earmark-text'));
    else art.innerHTML = illustratedFolder(i, choice.name);
    art.setAttribute('aria-hidden', 'true');
    option(i, 'is-item', art, text);
  });
  option(askFirst, 'is-plain', node('span', 'Ask me each time'));
  option(explain, 'is-plain', node('span', 'Let me explain'));
  panel.append(options);

  const guidance = node('section', '', 'doc-guidance');
  panel.append(guidance);
  function paint(editing = false) {
    const pick = talk.picked(q);
    const own = pick === explain;
    const open = editing || own;
    const title = node('strong', '');
    title.append(
      node('i', '', 'bi bi-journal-bookmark me-2'),
      pick === undefined
        ? now
          ? 'Your guide says now'
          : 'Until you answer'
        : own
          ? 'In your own words'
          : 'Your guide will say'
    );
    title.firstChild.setAttribute('aria-hidden', 'true');
    const bar = node('div', '', 'doc-between');
    bar.append(title);
    guidance.classList.toggle('is-tentative', pick === undefined);
    guidance.replaceChildren(bar);
    if (!open) {
      const line = node('p', pick === undefined ? now || neutral : talk.text(q));
      line.setAttribute('aria-live', 'polite');
      guidance.append(line);
      if (pick !== undefined) {
        const edit = button('Edit', () => paint(true));
        edit.prepend(node('i', '', 'bi bi-pencil me-1'));
        edit.setAttribute('aria-label', 'Edit guidance');
        bar.append(edit);
      }
      return;
    }
    const leave = () => {
      if (own) picks.get(explain).focus();
      else {
        paint();
        guidance.querySelector('button').focus();
      }
    };
    const { field, area } = guidanceField(node, {
      value: talk.text(q),
      label: 'Your guidance',
      placeholder: own ? 'For example, use the newest file unless I say otherwise.' : '',
      oninput: value => {
        talk.edit(q, value);
        changed();
      },
      onleave: leave
    });
    if (!own) bar.append(button('Done', leave));
    guidance.append(field);
    if (editing) {
      area.focus({ preventScroll: true });
      guidance.scrollIntoView({ block: 'nearest' });
    }
  }
  paint();
  return heading;
}
