// Song tags (home-songs-style). A Home's package may declare one field of kind
// `tags` on its card: a few short values per song in the owner's own words
// (the music package calls it Tags). Ori offers the tags the Home already
// uses, adds or removes one with a single press and shows them under the
// song's name as #chips. Every word built here comes from the declared name (a
// plural, "Tags"); a tag is the owner's untrusted text and is only ever set as
// text, never as markup. The server decides when two tags are the same and
// which spelling is kept.

/** At most this many tags in use are offered as one-press buttons. */
export const TAG_OFFERS = 8;
/** The longest tag, in characters, and the most tags one song holds. */
export const TAG_MAX = 32;
export const TAGS_PER_SONG = 8;

const text = value => (typeof value === 'string' ? value.trim() : '');

/** The card's tags field ({ id, label }), or null when it declares none. */
export function tagsField(words) {
  const fields = Array.isArray(words?.fields) ? words.fields : [];
  const field = fields.find(item => item?.kind === 'tags' && text(item.id) && text(item.label));
  return field ? { id: text(field.id), label: text(field.label) } : null;
}

/** The fields an owner edits as text or lists: every declared field but the tags. */
export function editableFields(fields) {
  return (Array.isArray(fields) ? fields : []).filter(field => field?.kind !== 'tags');
}

/** A tag as it is stored: a leading "#" dropped, trimmed, inner spaces one. */
export function collapseTag(value) {
  return String(value ?? '')
    .trim()
    .replace(/^#+/, '')
    .split(/\s+/)
    .filter(Boolean)
    .join(' ');
}

/** When two tags are the same: equal after collapsing and lower-casing. */
export function tagKey(value) {
  return collapseTag(value).toLowerCase();
}

/**
 * What the owner typed, ready to send: { tags } in stored form (a comma
 * separates several), or { error } when one is empty, too long or holds a
 * control character.
 */
export function typedTags(raw) {
  const parts = String(raw ?? '').split(',');
  const tags = [];
  const seen = new Set();
  for (const part of parts) {
    const tag = collapseTag(part);
    if (!tag) continue;
    // eslint-disable-next-line no-control-regex
    if ([...tag].length > TAG_MAX || /[\u0000-\u001f\u007f]/.test(tag)) return { error: 'invalid' };
    if (seen.has(tagKey(tag))) continue;
    seen.add(tagKey(tag));
    tags.push(tag);
  }
  if (!tags.length) return { error: 'empty' };
  if (tags.length > TAGS_PER_SONG) return { error: 'invalid' };
  return { tags };
}

/** The tags in use from a list answer: [{ value, count }], most used first. */
export function tagUses(page) {
  return (Array.isArray(page?.tags) ? page.tags : []).filter(
    use => text(use?.value) && Number.isInteger(use.count) && use.count > 0
  );
}

/** The tags offered as buttons: those in use the song does not hold, at most `limit`. */
export function tagOffers(uses, held, limit = TAG_OFFERS) {
  const own = new Set((Array.isArray(held) ? held : []).map(tagKey));
  return (Array.isArray(uses) ? uses : [])
    .filter(use => !own.has(tagKey(use.value)))
    .slice(0, limit);
}

/** "No tags": what a song without any reads, from the declared name. */
export function noTagsText(field) {
  return `No ${field.label.toLowerCase()}`;
}

/** The write's patches: add tags, remove tags, or set a song's tags (Undo). */
export function addTagsPatch(field, tags) {
  return { tags: { id: field.id, add: [...tags] } };
}
export function removeTagsPatch(field, tags) {
  return { tags: { id: field.id, remove: [...tags] } };
}
export function setTagsPatch(field, tags) {
  return { tags: { id: field.id, set: [...(tags || [])] } };
}

/** A song's stored tags, or []. */
export function storedTagValues(fields, field) {
  const lines = fields?.extra?.[field?.id];
  return Array.isArray(lines) ? lines.filter(line => text(line)) : [];
}

/** The line after a one-press edit: "Added #hiphop." / "Removed #beat." */
export function tagSavedText(added, removed) {
  if (added.length) return `Added ${added.map(tag => `#${tag}`).join(' ')}.`;
  return `Removed ${removed.map(tag => `#${tag}`).join(' ')}.`;
}

/**
 * Why a one-press edit changed nothing, from the write's skip reason, in the
 * Home's own noun ("song", "project") and the declared name.
 */
export function tagSkippedText(field, reason, noun = 'project') {
  const name = field.label.toLowerCase();
  if (reason === 'not_found')
    return `This ${noun} is no longer in the library. Its ${name} were not changed.`;
  if (reason === 'too_many_tags')
    return `This ${noun} already has ${TAGS_PER_SONG} ${name}. Remove one first.`;
  return `This ${noun} was changed somewhere else, so it was read again. Its ${name} were not changed; try again.`;
}

// The bar's Add to <tags> and Remove from <tags> (home-songs-style 2.0): the
// tags in use (or held by the ticked songs) as one select each; Add also offers
// a new one. Each choice applies to every ticked song.
const TAG_PREFIX = 'tag:';
export const TAG_CHOICE_NEW = 'new';

/** The Add select's options: a prompt, every tag in use (most used first), New. */
export function tagAddOptions(field, uses) {
  return [
    { value: '', text: `Add to ${field.label.toLowerCase()}…` },
    ...(Array.isArray(uses) ? uses : []).map(use => ({
      value: `${TAG_PREFIX}${use.value}`,
      text: `#${use.value}`
    })),
    { value: TAG_CHOICE_NEW, text: 'New…' }
  ];
}

/** The Remove select's options: a prompt, then the tags the ticked songs hold. */
export function tagRemoveOptions(field, rows) {
  const seen = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    for (const tag of Array.isArray(row?.tags) ? row.tags : []) {
      if (text(tag) && !seen.has(tagKey(tag))) seen.set(tagKey(tag), tag);
    }
  }
  const tags = [...seen.values()].sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  );
  return [
    { value: '', text: `Remove from ${field.label.toLowerCase()}…` },
    ...tags.map(tag => ({ value: `${TAG_PREFIX}${tag}`, text: `#${tag}` }))
  ];
}

/** What a choice of the bar's selects asks for: { kind: tag|new, value }, or null. */
export function tagChoice(choice) {
  const raw = String(choice || '');
  if (raw === TAG_CHOICE_NEW) return { kind: 'new', value: '' };
  if (raw.startsWith(TAG_PREFIX) && raw.length > TAG_PREFIX.length)
    return { kind: 'tag', value: raw.slice(TAG_PREFIX.length) };
  return null;
}

/**
 * The bar's line after a tag edit, with the count and skip text the caller
 * words: "Added #hiphop to 6 songs" / "Removed #beat from 6 songs".
 */
export function tagBulkResultText(action, tag, count, skippedText = '') {
  return action === 'remove'
    ? `Removed #${tag} from ${count}${skippedText}`
    : `Added #${tag} to ${count}${skippedText}`;
}
