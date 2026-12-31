import { guidanceField } from './documents-guidance-field.js';
import { guideExport, titleProblem } from './documents-guide.js';
import { checkWords, typedWords } from './documents-private-words.js';
import { guideOf, oneLine } from './documents-questions.js';

// The one place anything is saved: what the owner said, checked, then what the
// manager only guesses, unchecked. Returns the card's content.
export function reviewContent(
  thread,
  { rows, manager, kept, original, title, notice, save, later }
) {
  const { node, button, primary, group } = thread;
  const status = node('p', '', 'documents-talk__status');
  status.setAttribute('role', 'status');
  let working = false;
  let stale = notice;
  const keep = primary('', () =>
    checkWords(typedWords(rows), { manager, status, button, save: write, back: () => keep.focus() })
  );
  async function write() {
    const { guide } = guideExport(guideOf(rows), original);
    working = true;
    status.textContent = 'Saving BASE.md…';
    total();
    const problem = await save(guide, rows, keep.textContent);
    working = false;
    stale = problem || '';
    total();
  }
  const leave = button('Not now', later);

  function total() {
    const chosen = rows.filter(row => row.kind !== 'saved' && row.checked).length;
    const saved = rows.filter(row => row.kind === 'saved');
    const removed = saved.filter(row => !row.checked);
    const changed = removed.length || saved.some(row => oneLine(row.body) !== row.saved);
    const renamed = rows.find(
      row =>
        row.checked &&
        row.own &&
        !row.saved &&
        titleProblem(
          row.title,
          rows.filter(other => other !== row && other.kind !== 'guess').map(other => other.title)
        )
    );
    const { error } = renamed
      ? { error: 'Give what you told me a short, plain name of its own.' }
      : guideExport(guideOf(rows), original);
    keep.textContent = chosen
      ? `Save ${chosen} to my guide`
      : changed
        ? 'Save changes'
        : 'Check what’s right to save it';
    keep.disabled = working || Boolean(error) || !(chosen || changed);
    leave.disabled = working;
    if (working) return;
    status.textContent =
      stale ||
      ((chosen || changed) && error) ||
      (removed.length
        ? `Saving also removes ${removed.map(row => `“${row.title}”`).join(' and ')} from your guide.`
        : '');
  }

  function rule(row) {
    const remember = change => kept.set(row.title, { ...kept.get(row.title), ...change });
    const part = node('div', '', 'documents-talk__rule');
    const box = node('input');
    box.type = 'checkbox';
    box.checked = row.checked;
    box.value = row.title;
    const label = node('label', '');
    const name = node('span', row.title);
    label.append(box, name);
    const text = node('p', row.body);
    const editor = node('div', '', 'documents-talk__editor');
    editor.hidden = true;
    const changed = () => {
      stale = '';
      total();
    };
    const edit = button('Edit', () => show(editor.hidden));
    const { field, area } = guidanceField(node, {
      value: row.body,
      label: `What to remember about ${row.title}`,
      oninput: value => {
        row.body = text.textContent = value;
        remember({ edits: { ...kept.get(row.title)?.edits, [row.text]: value } });
        changed();
      },
      onleave: () => {
        show(false);
        edit.focus();
      }
    });
    // The owner's own words have no question to take a name from.
    if (row.own && !row.saved) {
      const about = node('input', '', 'form-control');
      about.value = row.title;
      about.maxLength = 80;
      about.setAttribute('aria-label', 'What is it about?');
      about.oninput = () => {
        const choice = kept.get(row.title);
        kept.delete(row.title);
        row.title = row.own.title = name.textContent = box.value = oneLine(about.value);
        if (choice) kept.set(row.title, choice);
        changed();
      };
      editor.append(about);
    }
    editor.append(field);
    function show(editing) {
      edit.textContent = editing ? 'Done' : 'Edit';
      edit.setAttribute('aria-label', `${editing ? 'Done editing' : 'Edit'} ${row.title}`);
      edit.setAttribute('aria-expanded', String(editing));
      text.hidden = editing;
      editor.hidden = !editing;
      if (editing) area.focus();
    }
    show(false);
    box.onchange = () => {
      row.checked = box.checked;
      remember({ checked: row.checked });
      changed();
    };
    part.append(label, edit);
    if (row.kind === 'told' && row.saved && row.saved !== row.text) {
      const before = node('del', row.saved);
      before.setAttribute('aria-label', `Your guide says now: ${row.saved}`);
      part.append(before);
    }
    part.append(text, editor);
    if (row.overlap)
      part.append(
        node(
          'small',
          row.kind === 'told'
            ? `What you taught me about “${row.overlap}” before is still here. Check that it fits your new answer.`
            : `This also mentions “${row.overlap}”. Check that it still fits your answer.`
        )
      );
    return part;
  }

  const of = kind => rows.filter(row => row.kind === kind).map(rule);
  const content = [];
  if (title) content.push(title);
  const told = of('told');
  if (told.length) content.push(node('h4', 'You told me'), ...told);
  const guesses = of('guess');
  if (guesses.length) {
    const heading = node('h4', 'My guesses');
    heading.append(node('small', 'I won’t use these unless you check them.'));
    content.push(group('guesses', heading, ...guesses));
  }
  const saved = of('saved');
  if (saved.length) {
    const box = node('details', '', 'documents-talk__saved');
    box.append(node('summary', `Already in your guide · ${saved.length}`), ...saved);
    box.open =
      rows.some(row => row.kind === 'saved' && row.overlap) ||
      rows.filter(row => row.checked).length > 6;
    content.push(box);
  }
  content.push(
    status,
    group('row', keep, leave),
    node(
      'p',
      'Saved as BASE.md in this workspace. My model reads it in every chat here. It never lets me open, move or share your files.',
      'documents-talk__foot'
    )
  );
  total();
  return content;
}
