// Edit list (tags-by-kind 3.0): the owner changes a Base's list of tag words
// in place, beside the kind rows of the tagging round and of a song's Tags
// panel. Each change is saved at once. Add, move and restore change the list
// only. × on a word songs hold asks first, in the editor's own line
// (remove-used-tag): "Take it off N songs" takes it off those songs and off the
// list in one write, with Undo; "Keep it" writes nothing. Words and kind labels
// are untrusted text, set as text.
import { lowerNoun } from './library-open.js';
import { KIND_SHOWN, tagKey, typedTags } from './project-library-tags.js';

/** How long a removal's Undo stays, as a bulk tag edit's does. */
export const LIST_UNDO_MS = 30000;

const text = value => (typeof value === 'string' ? value.trim() : '');
const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * The Base's own words for the lines: a song and songs, and the tags field's
 * name. noun may be a word ("song", made plural with an s, as before) or
 * { one, many, tags }.
 */
function nounsOf(noun) {
  if (noun && typeof noun === 'object') {
    const one = text(noun.one) || 'song';
    return { one, many: text(noun.many) || `${one}s`, tags: text(noun.tags) || 'tags' };
  }
  const one = text(noun) || 'song';
  return { one, many: `${one}s`, tags: 'tags' };
}

/** The nouns a host passes to the lines, from the Base's words and tags field. */
export function listNouns(words, field) {
  return {
    one: lowerNoun(words),
    many: lowerNoun(words, { plural: true }),
    tags: text(field?.label).toLowerCase() || 'tags'
  };
}

/**
 * The question × on a word songs hold asks, in the editor's line: "3 songs
 * have #house. Take it off them too?", and when some of them hold no other
 * tag, how many will have none left. ask: { value, count, untagged }.
 */
export function askText(ask, noun = 'song') {
  const { one, many, tags } = nounsOf(noun);
  const n = count(ask?.count);
  const word = `#${text(ask?.value)}`;
  const bare = Math.min(count(ask?.untagged), n);
  let said =
    n === 1
      ? `1 ${one} has ${word}. Take it off that ${one} too?`
      : `${n} ${many} have ${word}. Take it off them too?`;
  if (bare && n === 1) said += ` It will have no ${tags} left.`;
  else if (bare && bare === n)
    said += ` ${n === 2 ? 'Both' : `All ${n}`} will have no ${tags} left.`;
  else if (bare) said += ` ${bare} of them will have no ${tags} left.`;
  return said;
}

/** The question's yes: "Take it off 3 songs". */
export function takeOffLabel(n, noun = 'song') {
  const { one, many } = nounsOf(noun);
  return `Take it off ${plural(count(n), one, many)}`;
}

/** The line after "Keep it": nothing was written. */
export function keptText(value) {
  return `#${text(value)} stays on your list and on its songs.`;
}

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
  const { one, many } = nounsOf(noun);
  const word = `#${text(outcome?.value) || text(edit?.value)}`;
  const kind = kindById(list, outcome?.kind || edit?.kind);
  switch (outcome?.refused) {
    case 'in_use': {
      const n = Number.isInteger(outcome.count) ? outcome.count : 0;
      return `${plural(n, one, many)} ${n === 1 ? 'has' : 'have'} ${word}, so it stays on your list.`;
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
  if (edit?.action === 'put_back') return putBackText(outcome, edit, to, { one, many });
  const took = count(outcome?.count);
  if (took) return `Took ${word} off ${plural(took, one, many)} and off your list.`;
  return `Removed ${word} from your list.`;
}

// After Undo of a removal that took the word off songs: how many got it back
// of the songs it came off (edit.took), and that the others changed since.
function putBackText(outcome, edit, to, { one, many }) {
  const word = `#${text(outcome?.value) || text(edit?.value)}`;
  const total = count(edit?.took);
  const got = Math.min(count(outcome?.count), total);
  if (!total) return `${word} is back under ${to?.label || 'the list'}.`;
  if (got === total) return `${word} is back on ${plural(got, one, many)} and on your list.`;
  const left = total - got;
  const kept =
    left === 1 ? `changed since and keeps what it has.` : `changed since and keep what they have.`;
  if (!got)
    return `${word} is back on your list. ${left === 1 ? `The ${one}` : `The ${left} ${many}`} ${kept}`;
  return `${word} is back on ${got} of ${total} ${many} and on your list. ${plural(left, one, many)} ${kept}`;
}

/**
 * The Undo a change offers, or null: after a removal, restore (the word took
 * off no song) or put_back with the songs it came off; none after a refusal
 * or a retry the server replayed, which hands back no songs.
 */
export function listUndoFor(outcome, edit) {
  if (!outcome || outcome.refused || outcome.replay || edit?.action !== 'remove') return null;
  const value = text(outcome.value) || text(edit.value);
  const songs = Array.isArray(outcome.taken_from) ? outcome.taken_from : [];
  if (!songs.length) return { action: 'restore', value, kind: outcome.kind };
  return {
    action: 'put_back',
    value,
    kind: outcome.kind,
    taken_from: songs,
    took: count(outcome.count)
  };
}

/**
 * What the editor shows after one change: its line, where focus goes, the
 * list to draw, the question when × found songs holding the word (ask), the
 * Undo to offer, Refresh when the list changed somewhere else, and whether
 * songs' tags changed (so the host reads its songs again). result is
 * editTagList's.
 */
export function listChangeView(result, edit, before, noun = 'song') {
  if (result?.changed) return { message: LIST_CHANGED_TEXT, refresh: true, focus: 'refresh' };
  if (result?.error) return { message: result.error, focus: '' };
  const outcome = result?.outcome || {};
  const list = outcome.list || null;
  if (outcome.refused === 'in_use' && edit?.action === 'remove') {
    const ask = {
      value: text(outcome.value) || text(edit.value),
      kind: outcome.kind || '',
      count: count(outcome.count),
      untagged: count(outcome.untagged)
    };
    return { list, ask, message: askText(ask, noun), focus: 'take-off' };
  }
  return {
    list,
    message: listEditText(outcome, edit, before, noun),
    focus: listFocusAfter(edit, outcome),
    undo: listUndoFor(outcome, edit),
    songs:
      !outcome.refused &&
      !outcome.replay &&
      (edit?.action === 'put_back' ||
        (Array.isArray(outcome.taken_from) && outcome.taken_from.length > 0))
  };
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
 * changed somewhere else. While × on a word songs hold asks (view.ask), the
 * line is the question with "Take it off N songs" and "Keep it"; Escape is
 * Keep it. view: { list, busy, openKinds: Set of kind ids shown in full,
 * focus, message, undo, refresh, ask: { value, count } | null, noun }; on: {
 * add(kindId, raw, input) -> error, remove(word, kindId, trigger), move(word,
 * fromId, toId, trigger), more(kindId), done(), undo(), refresh(), takeOff(),
 * keep() }.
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
  if (view.ask) {
    const yes = button(
      takeOffLabel(view.ask.count, view.noun),
      'modern-btn modern-btn-primary tag-list-take-off'
    );
    yes.dataset.listFocus = 'take-off';
    yes.disabled = Boolean(view.busy);
    yes.addEventListener('click', () => on.takeOff());
    const no = button('Keep it', 'modern-btn modern-btn-secondary tag-list-keep');
    no.dataset.listFocus = 'keep';
    no.disabled = Boolean(view.busy);
    no.addEventListener('click', () => on.keep());
    result.append(' ', yes, ' ', no);
  }
  // Escape answers the question with Keep it, and goes no further (it does not
  // close the dialog around the editor). The listener is the container's own,
  // set once.
  if (!container.dataset?.listEscape) {
    if (container.dataset) container.dataset.listEscape = '1';
    container.addEventListener?.('keydown', event => {
      const handler = container.listEscape;
      if (event.key !== 'Escape' || !handler) return;
      event.preventDefault();
      event.stopPropagation();
      handler();
    });
  }
  container.listEscape = view.ask && !view.busy ? () => on.keep() : null;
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
      // The owner's yes: the number of songs the question showed.
      ...(edit.action === 'remove' && Number.isInteger(edit.if_count)
        ? { if_count: edit.if_count }
        : {}),
      // Undo of a removal that took the word off songs: the songs as the
      // removal returned them, sent back unread.
      ...(edit.action === 'put_back' ? { taken_from: edit.taken_from || [] } : {}),
      if_list_revision: Number.isInteger(list?.revision) ? list.revision : 0,
      idempotency_key: `library-tag-list-${globalThis.crypto.randomUUID()}`
    });
    return { outcome };
  } catch (error) {
    if (error?.status === 409 && error?.reason === 'tag_list_changed') return { changed: true };
    return { error: error?.message || 'The list could not be changed. Nothing was saved.' };
  }
}
