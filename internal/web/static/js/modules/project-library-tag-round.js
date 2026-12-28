// The Songs dialog's tagging round (home-songs-tagging). The owner goes
// through the songs that have no tags, eight at a time, and stops whenever
// they like. The server draws each batch from every song the Home keeps (one
// folder, newest first; songs in no folder by the year saved) and the round is
// a view of the Songs dialog, not a dialog over it. Only the owner's press
// writes: Save gives each song its own tags in one press of the tag write, a
// song left without one is passed, Skip passes the batch. Only Ask calls the
// lead, for this draft alone. Tags and names are untrusted text, set as text.
import { lowerNoun } from './library-open.js';
import {
  LIST_UNDO_MS,
  droppedPicksText,
  editListButton,
  editTagList,
  keptText,
  listChangeView,
  listFocusTarget,
  listNouns,
  renderTagListEditor,
  typedListWord
} from './project-library-tag-list.js';
import {
  KIND_SHOWN,
  kindRow,
  listKindOf,
  listSpelling,
  tagKey,
  tagList,
  typedTags,
  underKindText,
  TAGS_PER_SONG
} from './project-library-tags.js';

/** The most songs one batch shows; the most tags in use each row offers. */
export const ROUND_BATCH = 8;
export const ROUND_OFFERS = 6;
/** How long a save's Undo stays, as a bulk edit's does. */
export const ROUND_UNDO_MS = 30000;

const NUMBER_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const text = value => (typeof value === 'string' ? value.trim() : '');
const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
const noun = (words, n) => lowerNoun(words, { plural: n !== 1 });
const songs = (words, n) => `${n} ${noun(words, n)}`;

/** "eight", "three": a batch's size in words (a number past eight). */
export function countWord(n) {
  return NUMBER_WORDS[n] || String(n);
}

/**
 * The Songs list's quiet line: how many songs have no tags (passed or not),
 * with the button that opens a round. Nothing on a Home without
 * tags, a read-only one, while the round is open, or when none are left.
 */
export function tagsLineView(untagged, { field, words, readOnly = false, open = false } = {}) {
  const n = count(untagged);
  if (!field || readOnly || open || !n) return { visible: false };
  const name = field.label.toLowerCase();
  return {
    visible: true,
    text: `${songs(words, n)} ${n === 1 ? 'has' : 'have'} no ${name}.`,
    button: `Add ${name}`
  };
}

/**
 * The lead's suggestions list's line about the songs the last scan found that
 * still have no tags (lead-brings-up-tags): "3 new songs have no tags. Tag
 * them?" with the button that opens a round on them first. Ori writes it from
 * the summary's count; nothing on a Home without tags or a read-only one, or
 * when none are left.
 */
export function newTagsLineView(newUntagged, { field, words, readOnly = false } = {}) {
  const n = count(newUntagged);
  if (!field || readOnly || !n) return { visible: false };
  const name = field.label.toLowerCase();
  const one = n === 1;
  return {
    visible: true,
    text: `${n} new ${noun(words, n)} ${one ? 'has' : 'have'} no ${name}. Tag ${one ? 'it' : 'them'}?`,
    button: `Add ${name}`
  };
}

function savedAt(row) {
  const at = text(row?.last_saved_at) ? new Date(row.last_saved_at) : null;
  return at && !Number.isNaN(at.getTime()) ? at : null;
}

/** The month every song of a batch was saved in, read in the viewer's zone, or "". */
export function batchMonth(rows, locale = undefined) {
  let month = '';
  let date = null;
  for (const row of Array.isArray(rows) ? rows : []) {
    const at = savedAt(row);
    if (!at) return '';
    const key = `${at.getFullYear()}-${at.getMonth()}`;
    if (month && key !== month) return '';
    month = key;
    date = at;
  }
  return date ? date.toLocaleDateString(locale, { month: 'long', year: 'numeric' }) : '';
}

/**
 * The one sentence that says what a batch's songs share: the folder (and the
 * month, when all were saved in one), or for songs in no folder the year
 * saved; and how many more of that folder or year come after these.
 */
export function batchSentence(batch, words, locale = undefined) {
  const rows = Array.isArray(batch?.rows) ? batch.rows : [];
  const n = rows.length;
  const one = n === 1;
  const these = one ? `This ${noun(words, 1)}` : `These ${songs(words, n)}`;
  const month = batchMonth(rows, locale);
  const label = text(batch?.label);
  let line;
  if (batch?.by === 'folder') {
    const place = text(batch.folder_label) ? `${label} (in ${text(batch.folder_label)})` : label;
    line = `${these} ${one ? 'sits' : 'sit together'} in ${place}`;
    line += month ? `, ${one ? 'saved' : 'all saved'} in ${month}.` : '.';
  } else if (batch?.by === 'year') {
    line = `${these} ${one ? 'is' : 'are'} in no folder and ${one ? 'was' : 'were'} last saved in ${month || label}.`;
  } else {
    line = `${these} ${one ? 'is' : 'are'} in no folder and ${one ? 'has' : 'have'} no save date.`;
  }
  const more = count(batch?.left) - n;
  if (more > 0) {
    const from =
      batch?.by === 'folder' ? ` in ${label}` : batch?.by === 'year' ? ` from ${label}` : '';
    line += ` ${songs(words, more)}${from} ${more === 1 ? 'comes' : 'come'} after ${one ? 'it' : 'these'}.`;
  }
  return line;
}

/** "6 of 20 done." since the round opened, with how many of them were skipped. */
export function roundProgress(start, now) {
  const total = count(start?.left);
  if (!total) return '';
  const done = Math.min(total, Math.max(0, total - count(now?.left)));
  const skipped = Math.min(done, Math.max(0, count(now?.passed) - count(start?.passed)));
  return `${done} of ${total} done${skipped ? `, ${skipped} skipped` : ''}.`;
}

/** What the round's last screen says, once no batch is left. */
export function roundEndView(round, { field, words, listed = false }) {
  const passed = count(round?.passed);
  const name = field.label.toLowerCase();
  if (passed) {
    return {
      text: `That was all. ${songs(words, passed)} still ${passed === 1 ? 'has' : 'have'} no ${name}: you passed ${passed === 1 ? 'it' : 'them'}.`,
      again: `Go through ${passed === 1 ? 'it' : 'them'} again`
    };
  }
  if (listed) return { text: 'No more listed songs need tags.', again: '' };
  return { text: `That was the last batch: every ${noun(words, 1)} has ${name} now.`, again: '' };
}

/**
 * A batch's tags before Save: which tags are on for each song. A tag the
 * song's own name or folder already says (from_name) starts on, marked; the
 * owner turns any tag on or off for one song, or for all of them, from the
 * tags in use or one they type. Nothing here is written until Save.
 */
export class TagRoundDraft {
  constructor(batch, uses = [], list = null) {
    this.rows = (Array.isArray(batch?.rows) ? batch.rows : []).filter(row => text(row?.id));
    this.uses = (Array.isArray(uses) ? uses : []).filter(use => text(use?.value));
    // The Base's list by kind (tags-by-kind), or null: then the round offers
    // the tags in use as before.
    this.list = list && Array.isArray(list.kinds) ? list : null;
    // Words typed at a kind's "+" that the list does not hold yet: key ->
    // { value, kind }. Save records each one a song gets under its kind.
    this.plus = new Map();
    // Per song: tag key -> the spelling shown; and the keys its name says.
    this.on = new Map(this.rows.map(row => [row.id, new Map()]));
    this.named = new Map(this.rows.map(row => [row.id, new Set()]));
    this.suggested = new Map(this.rows.map(row => [row.id, new Set()]));
    this.touched = new Map(this.rows.map(row => [row.id, new Set()]));
    // Tags this batch brought into play that the offers do not hold.
    this.extra = new Map();
    for (const row of this.rows) {
      for (const tag of Array.isArray(row.from_name) ? row.from_name : []) {
        if (!text(tag)) continue;
        const key = tagKey(tag);
        this.on.get(row.id).set(key, this.spelling(tag));
        this.named.get(row.id).add(key);
      }
    }
  }

  // An answer is for this draft only. The server already checked its words;
  // check our list too in case the owner was editing it while the lead looked.
  applySuggestions(suggestions, lead) {
    const picks = new Map();
    for (const { id } of this.rows) {
      const row = new Map();
      for (const tag of Array.isArray(suggestions?.[id]) ? suggestions[id] : []) {
        const key = tagKey(tag);
        const word = this.list
          ? listSpelling(this.list, tag)
          : this.uses.find(use => tagKey(use.value) === key)?.value;
        if (word) row.set(key, word);
        if (row.size === TAGS_PER_SONG) break;
      }
      if (row.size) picks.set(id, row);
    }
    if (!picks.size) return 0;
    this.lead = lead;
    for (const { id } of this.rows) {
      const tags = this.on.get(id);
      const touched = this.touched.get(id);
      const previous = this.suggested.get(id);
      for (const key of previous) {
        if (!touched.has(key) && !this.named.get(id).has(key)) tags.delete(key);
      }
      previous.clear();
      for (const [key, value] of picks.get(id) || []) {
        if (!touched.has(key) && tags.size < TAGS_PER_SONG) tags.set(key, value);
        if (tags.has(key) || touched.has(key)) previous.add(key);
      }
    }
    return picks.size;
  }

  /** The spelling a tag is shown in: the Home's, else the first given. */
  spelling(tag) {
    const key = tagKey(tag);
    return (
      this.uses.find(use => tagKey(use.value) === key)?.value ||
      listSpelling(this.list, tag) ||
      this.extra.get(key) ||
      text(tag)
    );
  }

  /** The kinds' rows to draw: the list's, each with the words typed at its "+". */
  kinds() {
    return (this.list?.kinds || []).map(kind => ({
      ...kind,
      extra: [...this.plus.values()].filter(word => word.kind === kind.id).map(word => word.value)
    }));
  }

  /**
   * Words typed at a kind's "+" (R16) for one song (id) or for all: each is
   * turned on. A word the list already holds under another kind is turned on
   * where it lives and said (R17); a new one joins this kind's row and is
   * recorded there when Save gives it to a song. { error }, or { full, notes }.
   */
  addAtKind(raw, kindId, id = '') {
    const typed = typedTags(raw);
    if (typed.error) return { error: typed.error };
    const notes = [];
    const full = new Set();
    for (const tag of typed.tags) {
      const key = tagKey(tag);
      const where = listKindOf(this.list, tag);
      const typedEarlier = this.plus.get(key);
      if (where && where.id !== kindId) notes.push(underKindText(this.spelling(tag), where));
      else if (typedEarlier && typedEarlier.kind !== kindId) {
        const kind = this.list?.kinds.find(item => item.id === typedEarlier.kind);
        if (kind) notes.push(underKindText(typedEarlier.value, kind));
      } else if (!where && !typedEarlier) this.plus.set(key, { value: tag, kind: kindId });
      if (id) {
        if (!this.set(id, tag, true)) full.add(id);
      } else for (const row of this.setAll(tag, true)) full.add(row.id);
    }
    return { full: [...full], notes };
  }

  /**
   * A word that left the list while the round is open is turned off for
   * every song of the batch (R27); returns the names of the songs that had it.
   */
  dropWord(value) {
    const key = tagKey(value);
    const names = [];
    for (const row of this.rows) {
      if (this.on.get(row.id)?.delete(key)) names.push(text(row.name) || 'a song');
      this.named.get(row.id)?.delete(key);
      this.suggested.get(row.id)?.delete(key);
    }
    this.plus.delete(key);
    this.extra.delete(key);
    return names;
  }

  /** The "+" words Save records: those at least one song of the batch gets. */
  listAdds() {
    const adds = [];
    for (const [key, word] of this.plus) {
      if (this.rows.some(row => this.on.get(row.id)?.has(key)))
        adds.push({ value: this.spelling(word.value), kind: word.kind });
    }
    return adds;
  }

  /** The tags offered to every song: the most used, then those brought in. */
  offered() {
    const shown = this.uses.slice(0, ROUND_OFFERS).map(use => use.value);
    const keys = new Set(shown.map(tagKey));
    for (const [key, value] of this.extra) {
      if (!keys.has(key)) {
        shown.push(value);
        keys.add(key);
      }
    }
    return shown;
  }

  /**
   * One song's tags as toggles: the offered ones, then any other it has on.
   * With a list, only the ones it has on and the ones its name says (R12):
   * the kinds' rows for it are behind "More for <song>".
   */
  chips(id) {
    const on = this.on.get(id) || new Map();
    const named = this.named.get(id) || new Set();
    const values = this.list ? [] : this.offered();
    const keys = new Set(values.map(tagKey));
    for (const [key, value] of on) {
      if (!keys.has(key)) {
        values.push(value);
        keys.add(key);
      }
    }
    const suggested = this.suggested.get(id) || new Set();
    for (const key of [...named, ...suggested]) {
      if (!keys.has(key)) {
        values.push(this.spelling(key));
        keys.add(key);
      }
    }
    return values.map(value => ({
      value,
      key: tagKey(value),
      on: on.has(tagKey(value)),
      fromName: named.has(tagKey(value)),
      ...(suggested.has(tagKey(value)) ? { fromLead: this.lead } : {})
    }));
  }

  /** The tags one song will get, in the order turned on. */
  tagsOf(id) {
    return [...(this.on.get(id) || new Map()).values()];
  }

  /** Whether every song of the batch has the tag on. */
  allOn(tag) {
    const key = tagKey(tag);
    return this.rows.length > 0 && this.rows.every(row => this.on.get(row.id).has(key));
  }

  bring(tag) {
    const key = tagKey(tag);
    const spelled = this.spelling(tag);
    if (!this.uses.some(use => tagKey(use.value) === key) && !this.extra.has(key))
      this.extra.set(key, spelled);
    return { key, spelled };
  }

  /**
   * Turn a tag on or off for one song; returns false when turning it on would
   * give the song more tags than one holds.
   */
  set(id, tag, on) {
    const tags = this.on.get(id);
    if (!tags || !text(tag)) return false;
    const { key, spelled } = this.bring(tag);
    this.touched.get(id).add(key);
    if (!on) {
      tags.delete(key);
      return true;
    }
    if (tags.has(key)) return true;
    if (tags.size >= TAGS_PER_SONG) return false;
    tags.set(key, spelled);
    return true;
  }

  toggle(id, tag) {
    const tags = this.on.get(id);
    return Boolean(tags) && this.set(id, tag, !tags.has(tagKey(tag)));
  }

  /** Turn a tag on (or off) for every song; returns the songs that were full. */
  setAll(tag, on) {
    const full = [];
    for (const row of this.rows) if (!this.set(row.id, tag, on)) full.push(row);
    return full;
  }

  /**
   * Typed tags for one song (id) or for all (no id): { error } when what was
   * typed is not tags, else { full } with the songs that could not take them.
   */
  addTyped(raw, id = '') {
    const typed = typedTags(raw);
    if (typed.error) return { error: typed.error };
    const full = new Set();
    for (const tag of typed.tags) {
      if (id) {
        if (!this.set(id, tag, true)) full.add(id);
      } else for (const row of this.setAll(tag, true)) full.add(row.id);
    }
    return { full: [...full] };
  }

  /** The press's songs: each its own tags, or passed when it has none. */
  entries(field) {
    return this.rows.map(row => {
      const tags = this.tagsOf(row.id);
      const entry = { entry_id: row.id, if_fields_revision: row.fields_revision };
      if (tags.length) entry.tags = { id: field.id, add: tags };
      else entry.pass = true;
      return entry;
    });
  }

  /** Skip: every song passed, no tag written. */
  skipEntries() {
    return this.rows.map(row => ({
      entry_id: row.id,
      if_fields_revision: row.fields_revision,
      pass: true
    }));
  }

  /** What Save will write: each tag with how many songs get it, and how many are passed. */
  plan() {
    const adds = new Map();
    let passes = 0;
    for (const row of this.rows) {
      const tags = this.tagsOf(row.id);
      if (!tags.length) passes++;
      for (const tag of tags) adds.set(tag, (adds.get(tag) || 0) + 1);
    }
    return { adds: [...adds.entries()], passes };
  }
}

/** "Save adds #ambient to 5 songs and #interlude to 1, and passes 2 with no tags." */
export function planText(plan, { field, words }) {
  const name = field.label.toLowerCase();
  const adds = plan.adds.map(([tag, n], index) =>
    index === 0 ? `#${tag} to ${songs(words, n)}` : `#${tag} to ${n}`
  );
  const parts = [];
  if (adds.length) {
    const last = adds.pop();
    parts.push(`adds ${adds.length ? `${adds.join(', ')} and ${last}` : last}`);
  }
  if (plan.passes) {
    const passed = adds.length || parts.length ? plan.passes : songs(words, plan.passes);
    parts.push(`passes ${passed} with no ${name}`);
  }
  return parts.length ? `Save ${parts.join(', and ')}.` : '';
}

const SKIP_REASONS = {
  revision_changed: 'changed somewhere else',
  not_found: 'no longer in the library'
};

/**
 * What a press did, from the write's answer: how many were tagged and passed,
 * and each song not saved by name with why (it stays to be tagged).
 */
export function roundSavedText(outcome, rows, { field, words, skip = false }) {
  const updated = Array.isArray(outcome?.updated) ? outcome.updated : [];
  const skipped = Array.isArray(outcome?.skipped) ? outcome.skipped : [];
  const name = field.label.toLowerCase();
  // A tagged song can still carry an older pass. Count the tags the write
  // returned, not the marker that suppresses the question after Open.
  const passed = updated.filter(item => !item.fields?.extra?.[field.id]?.length).length;
  const tagged = updated.length - passed;
  let line = '';
  if (skip) line = passed ? `Skipped ${songs(words, passed)}.` : '';
  else if (tagged && passed)
    line = `Saved: ${songs(words, tagged)} tagged, ${passed} passed with no ${name}.`;
  else if (tagged) line = `Saved: ${songs(words, tagged)} tagged.`;
  else if (passed) line = `Saved: ${songs(words, passed)} passed with no ${name}.`;
  if (skipped.length) {
    const named = skipped.map(item => {
      const row = (rows || []).find(candidate => candidate.id === item?.entry_id);
      const why =
        item?.reason === 'too_many_tags'
          ? `it already has ${TAGS_PER_SONG} ${name}`
          : SKIP_REASONS[item?.reason] || SKIP_REASONS.revision_changed;
      return `${text(row?.name) || 'A song'} (${why})`;
    });
    line += `${line ? ' ' : ''}Not saved: ${named.join(', ')}. ${skipped.length === 1 ? 'It stays' : 'They stay'} to be tagged.`;
  }
  return line;
}

/** Undo of a press: each saved song's tags set back to none and its pass taken back. */
export function undoEntries(outcome, field) {
  // A replay returns current fields, not the original pass before-image.
  if (outcome?.replay) return [];
  return (Array.isArray(outcome?.updated) ? outcome.updated : [])
    .filter(item => text(item?.entry_id) && Number.isInteger(item?.fields?.revision))
    .map(item =>
      item.undo_pass
        ? {
            entry_id: item.entry_id,
            if_fields_revision: item.fields.revision,
            pass: false,
            undo_pass: item.undo_pass
          }
        : {
            entry_id: item.entry_id,
            if_fields_revision: item.fields.revision,
            tags: { id: field.id, set: [] }
          }
    );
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

// Suggestions on a library row are drafts. The editor submits exactly the
// list shown, and a dismissal uses the round's existing pass, without tags.
export function inlineTagReview(row, field, save) {
  const tags = row.tags_passed ? [] : row.suggested_tags || [];
  const song = row.name || 'this song';
  const box = node('div', 'project-library-inline-tags');
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `Tags for ${song}`);
  box.addEventListener('click', event => event.stopPropagation());
  // Wrap the draft and its controls independently so an extra tag doesn't
  // shift Accept, Edit and Dismiss across consecutive songs.
  const actions = node('div', 'library-tag-actions');
  const controls = node('div', 'library-tag-controls');
  const action = (label, description, onClick) => {
    const control = button(label, 'library-tag-action');
    control.setAttribute('aria-label', `${description} for ${song}`);
    control.addEventListener('click', () => onClick(control));
    controls.append(control);
    return control;
  };
  if (tags.length) {
    const draft = node('div', 'library-tag-draft');
    draft.append(node('span', 'library-tag-hint', 'Suggested'));
    for (const tag of tags) draft.append(node('span', 'project-library-tag', '#' + tag));
    actions.append(draft);
    const accept = action('Accept', 'Accept suggested tags', trigger => save({ tags }, trigger));
    accept.classList.add('library-tag-accept');
  }
  const edit = action(
    tags.length ? 'Edit' : '+ Add tag',
    tags.length ? 'Edit suggested tags' : 'Add tags',
    () => {
      const form = node('form', 'library-tag-editor');
      const input = node('input', 'form-control');
      input.type = 'text';
      input.autocomplete = 'off';
      input.placeholder = 'Separate tags with commas';
      input.setAttribute('aria-label', `Tags for ${song}, separated by commas`);
      input.value = tags.join(', ');
      input.addEventListener('input', () => input.setCustomValidity(''));
      const submit = button('Save', 'library-tag-action library-tag-accept');
      submit.type = 'submit';
      submit.setAttribute('aria-label', `Save tags for ${song}`);
      const cancel = button('Cancel', 'library-tag-action');
      const back = () => {
        box.replaceChildren(actions);
        edit.focus();
      };
      cancel.addEventListener('click', back);
      form.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        back();
      });
      form.addEventListener('submit', event => {
        event.preventDefault();
        const result = typedTags(input.value);
        if (result.error) {
          input.setCustomValidity(typedError(field, result.error));
          input.reportValidity();
          return;
        }
        save(result, submit);
      });
      form.append(input, submit, cancel);
      box.replaceChildren(form);
      input.focus();
    }
  );
  if (tags.length)
    action('Dismiss', 'Dismiss suggested tags', trigger => save({ pass: true }, trigger));
  actions.append(controls);
  box.append(actions);
  return box;
}

let inputs = 0;

/**
 * A small form: a labelled field and its button. submit gets what was typed
 * and returns an error message to show, or "".
 */
function typedForm(labelText, buttonText, focusKey, submit, visibleLabel = true) {
  const form = node('form', 'project-library-tag-new tag-round-new');
  const input = node('input', 'form-control');
  input.id = `projectLibraryTagRoundInput-${++inputs}`;
  input.type = 'text';
  input.maxLength = 300;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.dataset.roundFocus = focusKey;
  // A field whose label is only for a screen reader says what it is for.
  if (!visibleLabel) input.placeholder = 'A new one';
  const label = node('label', visibleLabel ? '' : 'visually-hidden', labelText);
  label.htmlFor = input.id;
  const save = node('button', 'modern-btn modern-btn-secondary', buttonText);
  save.type = 'submit';
  input.addEventListener('input', () => input.setCustomValidity(''));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const error = submit(input.value);
    if (error) {
      input.setCustomValidity(error);
      input.reportValidity?.();
    }
  });
  form.append(label, input, save);
  return form;
}

function chipButton(chip, { label, focusKey, onPress, disabled }) {
  const element = button('', 'project-library-tag tag-round-chip');
  element.setAttribute('aria-pressed', String(chip.on));
  element.setAttribute('aria-label', label);
  element.dataset.roundFocus = focusKey;
  element.disabled = disabled;
  const hash = node('span', 'project-library-tag-hash', '#');
  hash.setAttribute('aria-hidden', 'true');
  element.append(hash, chip.value);
  if (chip.fromName) element.append(' ', node('span', 'tag-round-from-name', 'From the name'));
  if (chip.fromLead)
    element.append(' ', node('span', 'tag-round-from-name', `From ${chip.fromLead}`));
  element.addEventListener('click', onPress);
  return element;
}

/**
 * The kinds' rows for every song of the batch (id "") or for one song: each a
 * labelled group of one-press toggles, the first few of a row until its "N
 * more" is pressed, then the kind's "+" (not Other's: its typed field does
 * that job; none on a read-only Base). view: { kindOpen, plusOpen }.
 */
function kindRowsNode(draft, { id = '', songName = '', disabled, readOnly, view, on }) {
  const scope = id || 'all';
  const forWhom = id ? ` for ${songName}` : ` for all ${countWord(draft.rows.length)}`;
  const box = node('div', 'tag-kind-rows');
  for (const kind of draft.kinds()) {
    const openKey = `${scope}:${kind.id}`;
    const row = kindRow(kind, { open: Boolean(view.kindOpen?.has(openKey)), extra: kind.extra });
    if (kind.other && !row.words.length) continue;
    const group = node('div', 'tag-kind-row');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `${kind.label}${forWhom}`);
    group.append(node('span', 'tag-kind-label', kind.label));
    for (const value of row.words) {
      const key = tagKey(value);
      const pressed = id ? Boolean(draft.on.get(id)?.has(key)) : draft.allOn(value);
      group.append(
        chipButton(
          { value, on: pressed, fromName: false },
          {
            label: `${value}${forWhom}`,
            focusKey: `kind:${scope}:${key}`,
            disabled,
            onPress: () => (id ? on.toggle(id, value) : on.all(value, !pressed))
          }
        )
      );
    }
    if (row.more > 0) {
      const more = button(`${row.more} more`, 'modern-btn modern-btn-secondary tag-kind-more');
      more.setAttribute('aria-label', `${row.more} more under ${kind.label}${forWhom}`);
      more.dataset.roundFocus = `kindmore:${openKey}`;
      more.addEventListener('click', () => on.expand(openKey));
      group.append(more);
    }
    if (!kind.other && !readOnly) {
      if (view.plusOpen === openKey) {
        const form = typedForm(
          `A new word under ${kind.label}${forWhom}`,
          'Add',
          `plus-input:${openKey}`,
          raw => on.atKind(raw, kind.id, id, openKey),
          false
        );
        form.querySelector('input')?.addEventListener('keydown', event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            on.plus('', openKey);
          }
        });
        group.append(form);
      } else {
        const plus = button('+', 'modern-btn modern-btn-secondary tag-kind-plus');
        plus.setAttribute('aria-label', `A new word under ${kind.label}${forWhom}`);
        plus.dataset.roundFocus = `plus:${openKey}`;
        plus.disabled = disabled;
        plus.addEventListener('click', () => on.plus(openKey));
        group.append(plus);
      }
    }
    box.append(group);
    if (view.kindNote?.key === openKey) box.append(node('p', 'tag-kind-note', view.kindNote.text));
  }
  return box;
}

/**
 * Draws the round into its section. view: { round, draft, field, words,
 * progress, readOnly, busy, message, undo, facts(row) -> [{label, value}] };
 * on: { toggle(id, tag), all(tag), typed(raw, id) -> error, save(), skip(),
 * stop(), undo(), again() }. Keyboard focus stays on the control that was
 * pressed when the round is drawn again.
 */
export function renderTagRound(section, view, on) {
  // The control a press wants focus back on once the round is drawn again
  // (view.restore), else the one that has it now.
  const focused =
    view.restore ||
    (section.contains?.(document.activeElement)
      ? document.activeElement?.dataset?.roundFocus || ''
      : '');
  const { round, draft, field, words } = view;
  const name = field.label.toLowerCase();
  const disabled = Boolean(view.busy || view.readOnly);
  // Keep the live region mounted across redraws so changes are announced even
  // when the owner is working in a song's row when the answer arrives.
  let status = section.querySelector('.tag-round-lead-status');
  if (!status) {
    status = node('p', 'tag-round-lead-status');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    section.append(status);
  }
  while (status.previousSibling) status.previousSibling.remove();
  while (status.nextSibling) status.nextSibling.remove();
  const head = node('div', 'tag-round-head');
  const title = node('h3', '', `Add ${name}, ${countWord(ROUND_BATCH)} at a time`);
  title.id = 'projectLibraryTagRoundTitle';
  title.tabIndex = -1;
  title.dataset.roundFocus = 'title';
  const stop = button('Stop here');
  stop.dataset.roundFocus = 'stop';
  stop.addEventListener('click', () => on.stop());
  head.append(title, stop);
  status.before(head);
  if (view.progress) status.before(node('p', 'tag-round-progress', view.progress));
  status.before(resultLine(view, on));
  const batch = round?.batch;
  const lead = batch && !view.readOnly && text(round.lead);
  if (lead) {
    const ask = button(`Ask ${lead} for ${name}`);
    ask.dataset.roundFocus = 'ask';
    ask.setAttribute('aria-disabled', String(Boolean(disabled || view.asking)));
    ask.addEventListener('click', () => on.ask());
    const line = node('div', 'tag-round-lead');
    const details = round.names
      ? ' It also uses tempo, length, track count, track names, markers and regions where available.'
      : round.details
        ? ' It also uses tempo, length and track count where available.'
        : '';
    const note = node(
      'p',
      'tag-round-note',
      `${lead} goes by names, folders, save dates and how you use ${name}.${details} No audio is sent. Only Save adds ${name}.`
    );
    note.id = 'tagRoundLeadNote';
    ask.setAttribute('aria-describedby', note.id);
    line.append(ask, note);
    if (view.listed) {
      const label = node('label', 'tag-round-note');
      const follow = node('input');
      follow.type = 'checkbox';
      follow.checked = view.follow;
      follow.disabled = disabled;
      follow.dataset.roundFocus = 'follow';
      follow.setAttribute('aria-describedby', note.id);
      follow.addEventListener('change', () => on.follow(follow.checked));
      label.append(
        follow,
        ' Ask automatically for each batch in this review. Model usage may apply.'
      );
      line.append(label);
    }
    status.before(line);
  } else {
    status.before(
      node(
        'p',
        'tag-round-note',
        view.listed
          ? 'Suggestions match words in song and folder names. Review each tag before saving. No audio is read.'
          : 'Ori goes by folders, save dates and what it read from each project file. It does not hear the songs, and it writes nothing until you press Save.'
      )
    );
  }
  const announcement = lead ? view.leadMessage || '' : '';
  if (status.textContent !== announcement) status.textContent = announcement;
  if (!batch || !draft?.rows.length) {
    const end = roundEndView(round, { field, words, listed: view.listed });
    const box = node('div', 'tag-round-end');
    box.append(node('p', '', end.text));
    const actions = node('div', 'tag-round-actions');
    if (end.again && !view.readOnly) {
      const again = button(end.again, 'modern-btn modern-btn-primary');
      again.dataset.roundFocus = 'again';
      again.disabled = disabled;
      again.addEventListener('click', () => on.again());
      actions.append(again);
    }
    const back = button('Back to the list');
    back.dataset.roundFocus = 'back';
    back.addEventListener('click', () => on.stop());
    actions.append(back);
    box.append(actions);
    section.append(box);
  } else {
    section.append(node('p', 'tag-round-sentence', batchSentence(batch, words)));
    // Add to all of them: the tags in play as one-press toggles, and a field.
    // A batch of one song has only its own row.
    const all = node('div', 'tag-round-all');
    const allLabel = `Add to all ${countWord(draft.rows.length)}`;
    const offered = draft.list ? [] : draft.offered();
    // With kinds, one row per kind takes the place of the most used tags
    // (R11): every word of the Base's list, by kind, in its fixed order.
    // Edit list (3.0) sits beside the kind rows and, switched on, takes their
    // place: the picks made so far stay (R21, R27). None on a read-only Base.
    const canEdit = Boolean(draft.list) && !view.readOnly;
    const editSwitch = () => {
      const toggle = editListButton(Boolean(view.editing), () => on.editList());
      toggle.dataset.roundFocus = 'edit-list';
      return toggle;
    };
    const editor = () => {
      const box = node('div');
      renderTagListEditor(box, { ...view.listEditor, list: draft.list }, on.listEditor);
      return box;
    };
    if (draft.list && draft.rows.length > 1) {
      const head = node('div', 'tag-round-all-head');
      head.append(node('p', 'tag-round-all-label', `${allLabel}:`));
      if (canEdit) head.append(editSwitch());
      all.append(head);
      all.append(
        canEdit && view.editing
          ? editor()
          : kindRowsNode(draft, { disabled, readOnly: view.readOnly, view, on })
      );
    } else if (canEdit) {
      const head = node('div', 'tag-round-all-head');
      head.append(editSwitch());
      section.append(head);
      if (view.editing) section.append(editor());
    }
    if (offered.length && draft.rows.length > 1) {
      const group = node('div', 'project-library-tag-offers');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', `${allLabel}: ${name} in use`);
      group.append(node('span', 'tag-round-all-label', `${allLabel}:`));
      for (const value of offered) {
        const allOn = draft.allOn(value);
        group.append(
          chipButton(
            { value, on: allOn, fromName: false },
            {
              label: `${value} for all ${countWord(draft.rows.length)}`,
              focusKey: `all:${tagKey(value)}`,
              disabled,
              onPress: () => on.all(value, !allOn)
            }
          )
        );
      }
      all.append(group);
    }
    if (draft.rows.length > 1) {
      all.append(
        typedForm(
          offered.length || draft.list ? `Or a new one for all` : `${allLabel}`,
          'Add to all',
          'all-new',
          raw => on.typed(raw, '')
        )
      );
      section.append(all);
    }
    const list = node('ul', 'tag-round-rows');
    list.setAttribute('aria-label', `The ${noun(words, 2)} of this batch`);
    for (const row of draft.rows) {
      const item = node('li', 'tag-round-row');
      const song = node('div', 'tag-round-song');
      song.append(node('strong', 'tag-round-name', text(row.name) || 'Unnamed project'));
      const facts = (view.facts?.(row) || []).filter(fact => text(fact?.value));
      if (facts.length) {
        const line = node('span', 'tag-round-facts');
        line.append(
          ...facts.flatMap((fact, index) => [
            ...(index ? [' · '] : []),
            node('span', 'visually-hidden', `${fact.label}: `),
            fact.value
          ])
        );
        song.append(' ', line);
      }
      item.append(song);
      const chips = node('div', 'tag-round-chips');
      chips.setAttribute('role', 'group');
      chips.setAttribute('aria-label', `${field.label} for ${text(row.name) || 'this song'}`);
      for (const chip of draft.chips(row.id)) {
        chips.append(
          chipButton(chip, {
            label: `${chip.value} for ${text(row.name) || 'this song'}${chip.fromName ? ', from the name' : ''}${chip.fromLead ? `, from ${chip.fromLead}` : ''}`,
            focusKey: `chip:${row.id}:${chip.key}`,
            disabled,
            onPress: () => on.toggle(row.id, chip.value)
          })
        );
      }
      chips.append(
        typedForm(
          `A new one for ${text(row.name) || 'this song'}`,
          'Add',
          `new:${row.id}`,
          raw => on.typed(raw, row.id),
          false
        )
      );
      item.append(chips);
      // With kinds, a song's own kinds' rows are behind "More for <song>"
      // (R12); a batch of one song has no Add to all, so they are open. While
      // Edit list is on, the list's editor stands in for them.
      if (draft.list && !(canEdit && view.editing)) {
        const songName = text(row.name) || 'this song';
        const open = draft.rows.length === 1 || Boolean(view.moreOpen?.has(row.id));
        if (draft.rows.length > 1) {
          const more = button(
            `More for ${songName}`,
            'modern-btn modern-btn-secondary tag-round-more'
          );
          more.setAttribute('aria-expanded', String(open));
          more.dataset.roundFocus = `morefor:${row.id}`;
          more.addEventListener('click', () => on.moreFor(row.id));
          item.append(more);
        }
        if (open)
          item.append(
            kindRowsNode(draft, {
              id: row.id,
              songName,
              disabled,
              readOnly: view.readOnly,
              view,
              on
            })
          );
      }
      // Says the same in words: what Save does with this song.
      const tags = draft.tagsOf(row.id);
      item.append(
        node(
          'p',
          'tag-round-will',
          tags.length
            ? `Gets ${tags.map(tag => `#${tag}`).join(' ')}`
            : `No ${name}: Save passes it`
        )
      );
      list.append(item);
    }
    section.append(list);
    section.append(node('p', 'tag-round-plan', planText(draft.plan(), { field, words })));
    const actions = node('div', 'tag-round-actions');
    const last = count(round.left) <= draft.rows.length;
    const save = button(
      last ? 'Save' : `Save and show the next ${countWord(ROUND_BATCH)}`,
      'modern-btn modern-btn-primary'
    );
    save.dataset.roundFocus = 'save';
    save.disabled = disabled;
    save.addEventListener('click', () => on.save());
    const skip = button(
      draft.rows.length === 1 ? 'Skip this one' : `Skip these ${countWord(draft.rows.length)}`
    );
    skip.dataset.roundFocus = 'skip';
    skip.disabled = disabled;
    skip.addEventListener('click', () => on.skip());
    actions.append(save, skip);
    section.append(actions);
  }
  // An Edit list change puts focus where the next press is, once the editor
  // is in the document: Undo after a removal, the same field after an add.
  const listTarget = view.editing ? listFocusTarget(section, view.listEditor?.focus) : null;
  if (listTarget) {
    listTarget.focus();
    return;
  }
  const again =
    focused &&
    [...(section.querySelectorAll?.('[data-round-focus]') || [])].find(
      element => element.dataset.roundFocus === focused
    );
  if (again && !again.disabled) again.focus();
  else if (focused) title.focus();
}

/**
 * What the last press did, with its Undo, right under the round's progress,
 * so it is in view with the batch that follows.
 */
function resultLine(view, on) {
  const result = node('p', 'tag-round-result');
  const said = node('span', '', view.message || '');
  said.setAttribute('role', 'status');
  said.setAttribute('aria-live', 'polite');
  result.append(said);
  if (view.undo) {
    const undo = button('Undo');
    undo.dataset.roundFocus = 'undo';
    undo.disabled = Boolean(view.busy);
    undo.addEventListener('click', () => on.undo());
    result.append(' ', undo);
  }
  return result;
}

/** Why typed tags cannot be added, in the declared name. */
export function typedError(field, error) {
  const name = field.label.toLowerCase();
  return error === 'empty'
    ? 'Type at least one.'
    : `Each of the ${name} is at most 32 characters, without a line break.`;
}

/**
 * Whether the Songs list asks for a song's tags after an Open or a Set up
 * (home-songs-tagging 4.0): on a Home with tags that can be changed, for a
 * song with none that was not passed. Not now passes it, so there is no
 * second record of having asked.
 */
export function asksForTags(row, { field, readOnly = false } = {}) {
  return (
    Boolean(field) &&
    !readOnly &&
    Boolean(text(row?.id)) &&
    Number.isInteger(row?.fields_revision) &&
    !(Array.isArray(row.tags) && row.tags.some(tag => text(tag))) &&
    !row.tags_passed
  );
}

/**
 * The question in the line that reported the Open: the tags in use as
 * one-press buttons, a field for a new one, and Not now. on: { add(tags,
 * trigger), typed(raw, trigger) -> error, notNow(trigger) }.
 */
export function renderTagAsk(container, { row, field, uses = [], busy = false }, on) {
  const song = text(row?.name) || 'this song';
  const name = field.label.toLowerCase();
  container.replaceChildren();
  container.setAttribute('aria-label', `${field.label} for ${song}`);
  container.append(node('span', 'project-library-tag-ask-text', `Add ${name} for ${song}?`));
  for (const use of (Array.isArray(uses) ? uses : []).slice(0, ROUND_OFFERS)) {
    const offer = button(
      `#${use.value}`,
      'modern-btn modern-btn-secondary modern-btn-sm project-library-tag-offer'
    );
    offer.setAttribute('aria-label', `Add ${use.value} to ${song}`);
    offer.disabled = busy;
    offer.addEventListener('click', () => on.add([use.value], offer));
    container.append(offer);
  }
  const form = typedForm(
    `A new one for ${song}`,
    'Add',
    'ask-new',
    raw => on.typed(raw, form),
    false
  );
  form.querySelector('button').disabled = busy;
  container.append(form);
  const later = button('Not now', 'modern-btn modern-btn-secondary modern-btn-sm');
  later.disabled = busy;
  later.addEventListener('click', () => on.notNow(later));
  container.append(later);
}

const roundKey = action => `library-${action}-${globalThis.crypto.randomUUID()}`;

/**
 * The round as the Songs dialog runs it. host: { request(path), post(path,
 * body), field(), words(), readOnly(), facts(row), section(), timeZone(),
 * closed(message) }. It reads the round from the server after every press,
 * carrying the same server-clock boundary until the owner starts again.
 */
export class TagRoundView {
  constructor(host) {
    this.host = host;
    this.open = false;
    this.round = null;
    this.draft = null;
    this.start = null;
    this.first = '';
    this.busy = false;
    this.message = '';
    this.undo = null;
    this.restore = '';
    // With kinds: rows shown in full ("all:genre", "<song id>:mood"), the
    // one "+" field open, and the songs whose own rows are open.
    this.kindOpen = new Set();
    this.plusOpen = '';
    this.moreOpen = new Set();
    // Edit list (3.0): whether it is on, its line, a removal's Undo, whether
    // the list changed somewhere else, and the kinds it shows in full.
    this.editing = false;
    this.listBusy = false;
    this.listMessage = '';
    this.listUndo = null;
    this.listRefresh = false;
    this.listOpenKinds = new Set();
    this.listFocus = '';
    // The question × on a word songs hold asks (remove-used-tag), or null.
    this.listAsk = null;
  }

  /**
   * Opens a new sitting. first: 'new' when the lead's line about new songs
   * with no tags opened it: the server puts those songs first on every read
   * of this sitting (lead-brings-up-tags). Go through them again does not.
   */
  async begin({ first = '' } = {}) {
    this.open = true;
    this.busy = false;
    this.first = ['new', 'listed'].includes(first) ? first : '';
    this.followLead = null;
    this.start = {};
    this.round = null;
    this.editing = false;
    this.listBusy = false;
    this.listMessage = '';
    this.listRefresh = false;
    this.listAsk = null;
    this.clearListUndo();
    this.draft = null;
    this.pendingPress = null;
    this.message = '';
    this.clearUndo();
    await this.load();
    if (this.open) this.host.section()?.querySelector?.('#projectLibraryTagRoundTitle')?.focus();
  }

  // The round's read for this sitting: the viewer's zone, the server's start
  // time once it has one, and first=new for a round the lead's line opened.
  roundQuery() {
    const query = new URLSearchParams({
      time_zone: this.host.timeZone() || 'UTC',
      sitting: this.start?.sitting || 'new'
    });
    if (this.first) query.set('first', this.first);
    return query;
  }

  async load({ message } = {}) {
    const start = this.start;
    let round = null;
    try {
      round = await this.host.request(`/tags/round?${this.roundQuery()}`);
    } catch (error) {
      if (!this.open || this.start !== start) return;
      this.followLead = null;
      if (error?.status === 409) {
        this.close('This Base has no tags to add now, so the round was closed.');
        return;
      }
      this.message = error?.message || 'The round could not be read. Nothing was changed.';
      this.render();
      return;
    }
    if (!this.open || this.start !== start) return;
    this.round = round;
    if (
      !round.lead ||
      this.readOnly() ||
      this.host.visible?.() === false ||
      this.followLead !== this.leadScope()
    )
      this.followLead = null;
    this.asking = false;
    this.leadMessage = '';
    if (!start.sitting)
      Object.assign(start, { left: round.left, passed: round.passed, sitting: round.sitting });
    this.pendingPress = null;
    this.draft = new TagRoundDraft(round.batch, round.tags, tagList(round));
    // A new batch opens with each song's own rows closed and no "+" open.
    this.plusOpen = '';
    this.moreOpen = new Set();
    for (const key of [...this.kindOpen]) if (!key.startsWith('all:')) this.kindOpen.delete(key);
    if (message !== undefined) this.message = message;
    this.render();
  }

  readOnly() {
    return Boolean(this.round?.read_only) || this.host.readOnly();
  }

  render() {
    const section = this.host.section();
    const field = this.host.field();
    if (!this.open || !section) return;
    if (!field) {
      this.close('This Base has no tags to add now, so the round was closed.');
      return;
    }
    const words = this.host.words();
    renderTagRound(
      section,
      {
        round: this.round,
        draft: this.draft,
        field,
        words,
        progress: roundProgress(this.start, this.round),
        asking: this.asking,
        listed: this.first === 'listed',
        follow: Boolean(this.followLead),
        leadMessage: this.leadMessage,
        readOnly: this.readOnly(),
        busy: this.busy,
        message:
          this.message ||
          (this.readOnly() ? 'This Base can’t be changed right now, so nothing can be saved.' : ''),
        undo: Boolean(this.undo),
        restore: this.restore || '',
        facts: row => this.host.facts(row),
        kindOpen: this.kindOpen,
        kindNote: this.kindNote || null,
        editing: this.editing,
        listEditor: {
          busy: this.listBusy || this.busy,
          openKinds: this.listOpenKinds,
          focus: this.listFocus,
          message: this.listMessage,
          undo: Boolean(this.listUndo),
          refresh: this.listRefresh,
          ask: this.listAsk,
          noun: listNouns(words, field)
        },
        plusOpen: this.plusOpen,
        moreOpen: this.moreOpen
      },
      {
        ask: () => void this.ask(),
        follow: on => void this.follow(on),
        editList: () => {
          this.editing = !this.editing;
          this.listMessage = '';
          this.listRefresh = false;
          this.listAsk = null;
          this.restore = 'edit-list';
          this.render();
          this.restore = '';
        },
        listEditor: {
          add: (kindId, raw) => {
            const typed = typedListWord(raw);
            if (typed.error)
              return typed.error === 'one'
                ? 'Add one word at a time.'
                : typedError(field, typed.error);
            this.listFocus = `add:${kindId}`;
            void this.listChange({ action: 'add', value: typed.value, kind: kindId });
            return '';
          },
          remove: value => {
            this.listFocus = 'done';
            void this.listChange({ action: 'remove', value });
          },
          move: (value, _from, to) => {
            this.listFocus = 'done';
            void this.listChange({ action: 'move', value, kind: to });
          },
          more: kindId => {
            this.listOpenKinds.add(kindId);
            this.render();
          },
          done: () => {
            this.editing = false;
            this.listMessage = '';
            this.listRefresh = false;
            this.listAsk = null;
            this.restore = 'edit-list';
            this.render();
            this.restore = '';
          },
          undo: () => {
            const undo = this.listUndo;
            this.clearListUndo();
            if (undo) void this.listChange(undo);
          },
          refresh: () => void this.refreshList(),
          // The question's yes carries the number it showed.
          takeOff: () => {
            const ask = this.listAsk;
            if (ask)
              void this.listChange({ action: 'remove', value: ask.value, if_count: ask.count });
          },
          keep: () => {
            const ask = this.listAsk;
            if (!ask) return;
            this.listAsk = null;
            this.listMessage = keptText(ask.value);
            this.listFocus = `remove:${tagKey(ask.value)}`;
            this.render();
            this.listFocus = '';
          }
        },
        expand: key => {
          this.kindOpen.add(key);
          // The first word the row did not show takes the focus.
          const split = key.lastIndexOf(':');
          const scope = key.slice(0, split);
          const kind = this.draft.kinds().find(item => item.id === key.slice(split + 1));
          const first = kind
            ? kindRow(kind, { open: true, extra: kind.extra }).words[KIND_SHOWN]
            : '';
          this.restore = first ? `kind:${scope}:${tagKey(first)}` : '';
          this.render();
          this.restore = '';
        },
        plus: (key, back = '') => {
          this.plusOpen = key;
          this.restore = key ? `plus-input:${key}` : `plus:${back}`;
          this.render();
          this.restore = '';
        },
        atKind: (raw, kindId, id, key) => {
          const added = this.draft.addAtKind(raw, kindId, id);
          if (added.error) return typedError(field, added.error);
          this.plusOpen = '';
          if (added.full.length) this.full(added.full);
          else this.message = '';
          if (added.notes.length)
            this.message = [this.message, ...added.notes].filter(Boolean).join(' ');
          // Said under the row too, where the owner is looking, for this one
          // drawing; the round's line above keeps it for a screen reader.
          this.kindNote = added.notes.length ? { key, text: added.notes.join(' ') } : null;
          this.restore = `plus:${key}`;
          this.render();
          this.restore = '';
          this.kindNote = null;
          return '';
        },
        moreFor: id => {
          if (this.moreOpen.has(id)) this.moreOpen.delete(id);
          else this.moreOpen.add(id);
          this.restore = `morefor:${id}`;
          this.render();
          this.restore = '';
        },
        toggle: (id, tag) => {
          if (!this.draft.toggle(id, tag)) this.full([id]);
          else this.message = '';
          this.render();
        },
        all: (tag, on) => {
          const full = this.draft.setAll(tag, on);
          if (full.length) this.full(full.map(row => row.id));
          else this.message = '';
          this.render();
        },
        typed: (raw, id) => {
          const added = this.draft.addTyped(raw, id);
          if (added.error) return typedError(field, added.error);
          if (added.full.length) this.full(added.full);
          else this.message = '';
          this.render();
          return '';
        },
        save: () => void this.press(this.draft.entries(field), false, this.draft.listAdds()),
        skip: () => void this.press(this.draft.skipEntries(), true),
        stop: () => this.close(''),
        undo: () => void this.revert(),
        again: () => void this.again()
      }
    );
  }

  /**
   * One Edit list change (3.0), saved at once, and the round keeps every pick
   * made so far. × on a word songs hold asks first; its yes takes the word
   * off those songs too (remove-used-tag). A word removed from the list is
   * turned off for the batch's songs and said (R27); a removal has Undo; a
   * list changed somewhere else is refused and offers Refresh (R29). Any
   * change closes an open question.
   */
  async listChange(edit) {
    if (this.listBusy || this.readOnly() || !this.draft?.list) return;
    // A new change ends the last removal's Undo, and the question.
    this.clearListUndo();
    this.listAsk = null;
    this.listBusy = true;
    this.render();
    const start = this.start;
    const before = this.draft.list;
    const result = await editTagList(this.host, before, edit);
    if (!this.open || this.start !== start) return;
    this.listBusy = false;
    const shown = listChangeView(
      result,
      edit,
      before,
      listNouns(this.host.words(), this.host.field())
    );
    this.listRefresh = Boolean(shown.refresh);
    this.listMessage = shown.message;
    this.listFocus = shown.focus || '';
    this.listAsk = shown.ask || null;
    const outcome = result.outcome;
    if (edit.action === 'remove' && outcome && !outcome.refused) {
      const value = outcome.value || edit.value;
      const names = this.draft.dropWord(value);
      if (names.length) this.listMessage += ` ${droppedPicksText(value, names)}`;
      if (shown.undo) this.setListUndo(shown.undo);
    }
    if (shown.list) this.setList(shown.list);
    this.render();
    this.listFocus = '';
  }

  setList(view) {
    if (this.round) this.round.tag_list = view;
    this.draft.list = tagList({ tag_list: view });
    for (const keys of this.draft.suggested.values()) {
      for (const key of keys) {
        if (!listSpelling(this.draft.list, key)) this.draft.dropWord(key);
      }
    }
  }

  setListUndo(edit) {
    this.clearListUndo();
    this.listUndo = edit;
    this.listUndoTimer = globalThis.setTimeout?.(() => {
      if (this.listUndo !== edit) return;
      this.listUndo = null;
      if (this.open) this.render();
    }, LIST_UNDO_MS);
  }

  clearListUndo() {
    globalThis.clearTimeout?.(this.listUndoTimer);
    this.listUndo = null;
  }

  /** Reads the list again after it changed somewhere else, keeping the picks. */
  async refreshList() {
    const start = this.start;
    try {
      const round = await this.host.request(`/tags/round?${this.roundQuery()}`);
      if (!this.open || this.start !== start) return;
      if (round?.tag_list) this.setList(round.tag_list);
      this.listMessage = 'Your list is as it is now.';
      this.listRefresh = false;
      // Refresh leaves the line, so focus goes on to Done.
      this.listFocus = 'done';
    } catch (error) {
      if (!this.open || this.start !== start) return;
      this.listMessage = error?.message || 'The list could not be read. Nothing was changed.';
      this.listFocus = 'refresh';
    }
    this.render();
    this.listFocus = '';
  }

  full(ids) {
    const field = this.host.field();
    const names = ids
      .map(id => text(this.draft.rows.find(row => row.id === id)?.name))
      .filter(Boolean);
    this.message = `${names.join(', ') || 'That song'} already ${names.length === 1 ? 'has' : 'have'} ${TAGS_PER_SONG} ${field.label.toLowerCase()}.`;
  }

  // An asynchronous answer can arrive in the middle of typing a new tag.
  renderAsk() {
    const inputs = () => this.host.section()?.querySelectorAll('input[data-round-focus]') || [];
    const typed = new Map([...inputs()].map(input => [input.dataset.roundFocus, input.value]));
    this.render();
    for (const input of inputs()) {
      if (typed.has(input.dataset.roundFocus)) input.value = typed.get(input.dataset.roundFocus);
    }
  }

  // Permission lasts for one open review, the same lead and the same
  // disclosed details. A link, reload, Undo or ordinary read never asks.
  leadScope() {
    const { lead, details, names } = this.round;
    return JSON.stringify([lead, Boolean(details), Boolean(names)]);
  }

  async follow(on) {
    this.followLead = null;
    if (
      !on ||
      !this.open ||
      this.first !== 'listed' ||
      this.host.visible?.() === false ||
      this.readOnly() ||
      !this.round?.lead
    )
      return;
    this.followLead = this.leadScope();
    if (!this.asking) await this.ask();
  }

  async ask() {
    const draft = this.draft;
    const lead = this.round?.lead;
    if (!this.open || this.asking || this.busy || this.readOnly() || !lead || !draft?.rows.length)
      return;
    const name = this.host.field().label.toLowerCase();
    const rows = draft.rows.map(({ id, entry_revision, fields_revision }) => ({
      id,
      entry_revision,
      fields_revision
    }));
    this.asking = true;
    this.leadMessage = `${lead} is looking at this batch…`;
    this.renderAsk();
    let answer, refusal;
    try {
      answer = await this.host.post(`/tags/round/ask?${this.roundQuery()}`, {
        lead,
        rows,
        details: this.round.details,
        names: this.round.names
      });
    } catch (error) {
      if (error?.reason) refusal = error.message;
    }
    if (!this.open || this.draft !== draft || !this.asking) return;
    this.asking = false;
    // An empty answer also covers a refused or timed-out turn. Stop the
    // automatic requests until the owner chooses to ask again.
    const stopped = this.followLead && !answer?.suggestions;
    if (stopped) this.followLead = null;
    const n = this.readOnly() ? 0 : draft.applySuggestions(answer?.suggestions, lead);
    this.leadMessage = n
      ? `${lead} suggested ${name} for ${n} of ${songs(this.host.words(), rows.length)}. Nothing is saved until you press Save.`
      : refusal || 'Nothing was suggested. Your choices are unchanged.';
    if (stopped) this.leadMessage += ' Automatic requests stopped.';
    this.renderAsk();
  }

  async press(entries, skip, listAdds = []) {
    const field = this.host.field();
    if (this.busy || this.readOnly() || !field || !entries.length) return;
    this.busy = true;
    if (this.asking) this.followLead = null;
    this.asking = false;
    this.leadMessage = '';
    // Keyboard focus comes back to the pressed button once the next batch is
    // drawn, so Save, Save, Save goes on by keyboard alone.
    this.restore = skip ? 'skip' : 'save';
    this.clearUndo();
    this.render();
    const start = this.start;
    const payload = JSON.stringify({ entries, listAdds });
    if (this.pendingPress?.payload !== payload) {
      this.pendingPress = { payload, key: roundKey('tag-round') };
    }
    let outcome = null;
    try {
      // Words typed at a kind's "+" are recorded under it by the same write
      // (R16); nothing reaches the list before Save.
      outcome = await this.host.post('/projects/fields/bulk', {
        entries,
        ...(listAdds.length ? { list_add: listAdds } : {}),
        idempotency_key: this.pendingPress.key
      });
    } catch (error) {
      if (!this.open || this.start !== start) return;
      this.busy = false;
      this.followLead = null;
      this.message = error?.message || 'Nothing was saved. Try again.';
      this.render();
      this.restore = '';
      return;
    }
    if (!this.open || this.start !== start) return;
    const said = roundSavedText(outcome, this.draft.rows, {
      field,
      words: this.host.words(),
      skip
    });
    this.setUndo(undoEntries(outcome, field));
    const prior = this.draft;
    await this.load({ message: said });
    if (!this.open || this.start !== start) return;
    this.busy = false;
    if (outcome?.skipped?.length || this.host.visible?.() === false) this.followLead = null;
    this.render();
    this.restore = '';
    if (this.followLead && this.draft !== prior && this.draft?.rows.length) void this.ask();
  }

  async revert() {
    const undo = this.undo;
    const start = this.start;
    if (!undo || this.busy) return;
    this.followLead = null;
    this.asking = false;
    this.leadMessage = '';
    this.clearUndo();
    this.busy = true;
    this.restore = 'title';
    this.render();
    let outcome = null;
    try {
      outcome = await this.host.post('/projects/fields/bulk', {
        entries: undo,
        idempotency_key: roundKey('tag-round-undo')
      });
    } catch (error) {
      if (!this.open || this.start !== start) return;
      this.busy = false;
      this.message = error?.message || 'Undo did not go through. Nothing more was changed.';
      this.render();
      return;
    }
    if (!this.open || this.start !== start) return;
    this.busy = false;
    const restored = Array.isArray(outcome?.updated) ? outcome.updated.length : 0;
    const skipped = Array.isArray(outcome?.skipped) ? outcome.skipped.length : 0;
    const words = this.host.words();
    await this.load({
      message: `Undone: ${songs(words, restored)} back as ${restored === 1 ? 'it was' : 'they were'}.${
        skipped
          ? ` ${songs(words, skipped)} changed somewhere else and ${skipped === 1 ? 'was' : 'were'} left as ${skipped === 1 ? 'it is' : 'they are'}.`
          : ''
      }`
    });
    this.restore = '';
  }

  async again() {
    if (this.busy || this.readOnly()) return;
    // A new sitting offers old passes without clearing Not now after Open.
    await this.begin({ first: this.first === 'listed' ? 'listed' : '' });
  }

  setUndo(entries) {
    if (!entries.length) return;
    const timer = globalThis.setTimeout?.(() => {
      if (this.undo !== entries) return;
      this.undo = null;
      if (this.open) this.render();
    }, ROUND_UNDO_MS);
    this.undo = entries;
    this.undoTimer = timer;
  }

  clearUndo() {
    globalThis.clearTimeout?.(this.undoTimer);
    this.undo = null;
  }

  close(message = '') {
    if (!this.open) return;
    this.open = false;
    this.followLead = null;
    this.busy = false;
    this.clearUndo();
    this.clearListUndo();
    this.host.closed(message);
  }
}
