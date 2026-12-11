// Edit list (tags-by-kind 3.0): the owner changes a Base's list of tag words
// in place, beside the kind rows of the tagging round and of a song's Tags
// panel. Each change is saved at once and changes the list only, never a
// song's tags. Words and kind labels are untrusted text, set as text.
import { KIND_SHOWN, tagKey, typedTags } from './project-library-tags.js';

/** How long a removal's Undo stays, as a bulk tag edit's does. */
export const LIST_UNDO_MS = 30000;

const text = value => (typeof value === 'string' ? value.trim() : '');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The kind a list holds by id, or null. */
export function kindById(list, id) {
  return (list?.kinds || []).find(kind => kind.id === id) || null;
}

/** The kinds a word can move to: every other kind, Other included. */
export function moveTargets(list, fromId) {
  const targets = (list?.kinds || []).filter(kind => kind.id !== fromId);
  if (!targets.some(kind => kind.other) && fromId !== 'other')
    targets.push({ id: 'other', label: 'Other', other: true, words: [] });
  return targets.map(kind => ({ id: kind.id, label: kind.label }));
}

/**
 * The line after an Edit list change, from the server's outcome and the list
 * as it was: what happened, or why nothing did. noun is the Base's word for a
 * project ("song").
 */
export function listEditText(outcome, edit, list, noun = 'song') {
  const word = `#${text(outcome?.value) || text(edit?.value)}`;
  const kind = kindById(list, outcome?.kind || edit?.kind);
  switch (outcome?.refused) {
    case 'in_use': {
      const n = Number.isInteger(outcome.count) ? outcome.count : 0;
      return `${plural(n, noun, `${noun}s`)} ${n === 1 ? 'has' : 'have'} ${word}, so it stays on your list.`;
    }
    case 'elsewhere':
      return `${word} is already under ${kind?.label || 'another kind'}. Use Move to.`;
    case 'here':
      return `${word} is already under ${kind?.label || 'that kind'}.`;
    case 'missing':
      return `${word} is no longer on your list.`;
  }
  const to = kindById(outcome?.list || list, edit?.kind);
  if (edit?.action === 'add') return `Added ${word} under ${to?.label || 'the list'}.`;
  if (edit?.action === 'move') return `Moved ${word} to ${to?.label || 'Other'}.`;
  if (edit?.action === 'restore') return `${word} is back under ${to?.label || 'the list'}.`;
  return `Removed ${word} from your list.`;
}

/** Why a change was not saved because the list changed somewhere else. */
export const LIST_CHANGED_TEXT =
  'Your list changed somewhere else, so this change was not saved. Refresh to see it.';

/**
 * In the round, the songs whose picks hold a word the list no longer has,
 * so they are turned off and said (R27).
 */
export function droppedPicksText(value, names) {
  const who = names.length ? names.join(', ') : 'a song';
  return `#${value} left your list, so it is off for ${who}.`;
}

function node(tag, className = '', value = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}

function button(label, className = 'modern-btn modern-btn-secondary') {
  const element = node('button', className, label);
  element.type = 'button';
  return element;
}

let fields = 0;

/**
 * Draws the list in Edit list mode into container: per kind, each word with a
 * remove mark (×) and a Move to choice of the other kinds, and on each
 * declared kind a field "Add to <kind>"; then Done. A line above says what
 * the last change did, with Undo after a removal and Refresh when the list
 * changed somewhere else. view: { list, busy, openKinds: Set of kind ids shown
 * in full, focus, message, undo, refresh }; on: { add(kindId, raw, input) ->
 * error, remove(word, kindId, trigger), move(word, fromId, toId, trigger),
 * more(kindId), done(), undo(), refresh() }.
 */
export function renderTagListEditor(container, view, on) {
  const { list } = view;
  container.replaceChildren();
  container.classList?.add?.('tag-list-editor');
  const result = node('p', 'tag-list-result');
  const said = node('span', '', view.message || '');
  said.setAttribute('role', 'status');
  said.setAttribute('aria-live', 'polite');
  result.append(said);
  if (view.undo) {
    const undo = button('Undo');
    undo.dataset.listFocus = 'undo';
    undo.disabled = Boolean(view.busy);
    undo.addEventListener('click', () => on.undo());
    result.append(' ', undo);
  }
  if (view.refresh) {
    const refresh = button('Refresh');
    refresh.dataset.listFocus = 'refresh';
    refresh.disabled = Boolean(view.busy);
    refresh.addEventListener('click', () => on.refresh());
    result.append(' ', refresh);
  }
  container.append(result);
  for (const kind of list?.kinds || []) {
    if (kind.other && !kind.words.length) continue;
    const group = node('div', 'tag-list-kind');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `${kind.label}, editing the list`);
    group.append(node('span', 'tag-kind-label', kind.label));
    const open = Boolean(view.openKinds?.has(kind.id));
    const shown = open ? kind.words : kind.words.slice(0, KIND_SHOWN);
    const words = node('ul', 'tag-list-words');
    for (const word of shown) {
      const item = node('li', 'tag-list-word');
      item.append(node('span', 'project-library-tag', `#${word.value}`));
      const remove = button('×', 'modern-btn modern-btn-secondary tag-list-remove');
      remove.setAttribute('aria-label', `Remove ${word.value} from your list`);
      remove.dataset.listFocus = `remove:${tagKey(word.value)}`;
      remove.disabled = Boolean(view.busy);
      remove.addEventListener('click', () => on.remove(word.value, kind.id, remove));
      const move = node('select', 'form-select form-select-sm tag-list-move');
      move.setAttribute('aria-label', `Move ${word.value} to`);
      move.dataset.listFocus = `move:${tagKey(word.value)}`;
      move.disabled = Boolean(view.busy);
      const prompt = node('option', '', 'Move to…');
      prompt.value = '';
      move.append(prompt);
      for (const target of moveTargets(list, kind.id)) {
        const option = node('option', '', target.label);
        option.value = target.id;
        move.append(option);
      }
      move.addEventListener('change', () => {
        if (move.value) on.move(word.value, kind.id, move.value, move);
      });
      item.append(remove, move);
      words.append(item);
    }
    group.append(words);
    if (kind.words.length > shown.length) {
      const more = button(
        `${kind.words.length - shown.length} more`,
        'modern-btn modern-btn-secondary tag-kind-more'
      );
      more.setAttribute(
        'aria-label',
        `${kind.words.length - shown.length} more under ${kind.label}`
      );
      more.addEventListener('click', () => on.more(kind.id));
      group.append(more);
    }
    if (!kind.other) {
      const form = node('form', 'project-library-tag-new tag-list-add');
      const input = node('input', 'form-control');
      input.id = `projectLibraryTagListAdd-${++fields}`;
      input.type = 'text';
      input.maxLength = 300;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.dataset.listFocus = `add:${kind.id}`;
      const label = node('label', '', `Add to ${kind.label}`);
      label.htmlFor = input.id;
      const add = node('button', 'modern-btn modern-btn-secondary', 'Add');
      add.type = 'submit';
      add.disabled = Boolean(view.busy);
      input.addEventListener('input', () => input.setCustomValidity(''));
      form.addEventListener('submit', event => {
        event.preventDefault();
        const error = on.add(kind.id, input.value, input);
        if (error) {
          input.setCustomValidity(error);
          input.reportValidity?.();
        }
      });
      form.append(label, input, add);
      group.append(form);
    }
    container.append(group);
  }
  const done = button('Done', 'modern-btn modern-btn-primary tag-list-done');
  done.dataset.listFocus = 'done';
  done.addEventListener('click', () => on.done());
  container.append(done);
}

/**
 * The editor's control a change wants focus on (view.focus), or null. Call it
 * once the editor is in the document: focus on a detached node is lost.
 */
export function listFocusTarget(root, focus) {
  if (!focus) return null;
  const target = [...(root?.querySelectorAll?.('[data-list-focus]') || [])].find(
    element => element.dataset.listFocus === focus
  );
  return target && !target.disabled ? target : null;
}

/**
 * Where focus goes after a change: Undo after a removal, the word's own ×
 * after a refusal or an Undo, its Move to after a move, the same Add field
 * after an add.
 */
export function listFocusAfter(edit, outcome) {
  const key = tagKey(outcome?.value || edit?.value || '');
  if (outcome?.refused) return edit.action === 'add' ? `add:${edit.kind}` : `remove:${key}`;
  if (edit.action === 'remove') return 'undo';
  if (edit.action === 'add') return `add:${edit.kind}`;
  if (edit.action === 'move') return `move:${key}`;
  return `remove:${key}`;
}

/** The Edit list switch: a toggle button whose state a screen reader hears. */
export function editListButton(on, onPress) {
  const element = button(
    on ? 'Done' : 'Edit list',
    'modern-btn modern-btn-secondary tag-list-switch'
  );
  element.setAttribute('aria-pressed', String(Boolean(on)));
  element.addEventListener('click', onPress);
  return element;
}

/** One word typed into an "Add to <kind>" field, or { error }. */
export function typedListWord(raw) {
  const typed = typedTags(raw);
  if (typed.error) return typed;
  if (typed.tags.length !== 1) return { error: 'one' };
  return { value: typed.tags[0] };
}

/**
 * One Edit list change against the server. host: { post(path, body) }.
 * Returns { outcome } with the new list, { changed: true } when the list
 * changed somewhere else since it was read (R29), or { error }.
 */
export async function editTagList(host, list, edit) {
  try {
    const outcome = await host.post('/tags/list', {
      action: edit.action,
      value: edit.value,
      ...(edit.kind ? { kind: edit.kind } : {}),
      if_list_revision: Number.isInteger(list?.revision) ? list.revision : 0,
      idempotency_key: `library-tag-list-${globalThis.crypto.randomUUID()}`
    });
    return { outcome };
  } catch (error) {
    if (error?.status === 409 && error?.reason === 'tag_list_changed') return { changed: true };
    return { error: error?.message || 'The list could not be changed. Nothing was saved.' };
  }
}
