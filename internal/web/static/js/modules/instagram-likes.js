// The likes in the archive Instagram gives a person of their own account. The
// one likes file in it is read here, in the page: which post, whose it is and
// when it was liked. Captions and hashtags are read past. Nothing here draws,
// sends or keeps anything, and nothing is logged: the text is the person's own,
// and is not trusted.
//
// Its shape is as one real export had it, in one language. The labels in it
// follow the account's language, so no label is looked at: a field is known by
// where it stands and by its form. An entry that fits this in any other way is
// counted as not read, never guessed at.

import { ArchiveError, openArchive } from './zip-entries.js';

export const LIKES_LIMITS = { file: 4 * 1024 * 1024, entries: 5000 };

/** Why a file gives no list. `code` is the reason, never a value from it. */
export class LikesError extends Error {
  constructor(code) {
    super(`likes refused: ${code}`);
    this.code = code;
  }
}

const refuse = code => {
  throw new LikesError(code);
};

/**
 * What an archive's entry is: `json` or `html` for the list of likes, or ''. It
 * may sit in one folder, as in an export that was unpacked and packed again. A
 * Mac puts a shadow of each file under __MACOSX when it does that.
 */
export function likesFile(entry) {
  const [, folder, kind] =
    /^(?:([^/]+)\/)?your_instagram_activity\/likes\/liked_posts\.(json|html)$/.exec(entry) || [];
  return !kind || folder === '__MACOSX' ? '' : kind;
}

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * Turns a text back into what was written, or gives null. The file has each byte
 * of its UTF-8 as a character of its own.
 */
export function turnBack(text) {
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code > 0xff) return null;
    bytes[i] = code;
  }
  try {
    return UTF8.decode(bytes);
  } catch {
    return null;
  }
}

// A post or a reel, the two forms the real export had. Any other address there,
// such as a profile, is not a post. The id may hold what Ori takes for a key: see
// secretPatterns in internal/sensitive. Keep would refuse such a link, and all
// with it.
const LINK = /^https:\/\/www\.instagram\.com\/(?:p|reel)\/[\w-]{1,100}\/$/;
const LIKE_A_KEY =
  /\b(?:sk-[\w-]{8}|gh[poasur]_[A-Za-z0-9]{8}|github_pat_\w{8}|AKIA[0-9A-Z]{8}|xox[baprs]-[A-Za-z0-9-]{8})/;

/** Whether an address is a link to a post on Instagram that Ori keeps. */
export const isLikedLink = address => LINK.test(address) && !LIKE_A_KEY.test(address);

const USERNAME = /^[a-z0-9._]{1,30}$/i;

// A display name that a save can carry and that shows as something, or ''.
function shownName(raw) {
  const name = (turnBack(raw) ?? '').trim();
  const shows = /[^\p{Default_Ignorable_Code_Point}\s]/u.test(name);
  return shows && [...name].length <= 200 && !/\p{Cc}/u.test(name) ? name : '';
}

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = value => typeof value === 'string';

/**
 * One entry as `{ url, username, name, likedAt }`, or null when it cannot be
 * placed. The rule, for the entry's list of items:
 *
 * - the first item, and no other, has an `href`. It is the link to the post, and
 *   its `value` is the same address;
 * - the last three items, and no other, are lists of rows: the hashtags, the
 *   account and the brand partners. What stands between is captions;
 * - the account is the middle one. It has one row of three texts: the link on
 *   its profile, its display name and its username. The first must be a web
 *   address or empty and the last look like a username, so an export that has
 *   them in another order is not read wrongly.
 */
export function readEntry(entry) {
  const items = isObject(entry) && entry.label_values;
  if (!Array.isArray(items) || items.length < 4 || !items.every(isObject)) return null;
  const [link] = items;
  if (items.some((item, i) => 'href' in item !== (i === 0)) || link.value !== link.href)
    return null;
  const lists = items.length - 3;
  if (items.some((item, i) => Array.isArray(item.dict) !== i >= lists)) return null;
  const rows = items[lists + 1].dict;
  const cells = rows.length === 1 && isObject(rows[0]) && rows[0].dict;
  if (!Array.isArray(cells) || cells.length !== 3) return null;
  if (!cells.every(cell => isObject(cell) && isText(cell.value))) return null;
  const [profile, name, username] = cells.map(cell => cell.value);
  if (!isText(link.href) || !isLikedLink(link.href)) return null;
  if ((profile && !/^https?:\/\//i.test(profile)) || !USERNAME.test(username)) return null;
  return { url: link.href, username, name: shownName(name), likedAt: dayOf(entry.timestamp) };
}

// Whole seconds since 1970, or '' for a time that is none or has not come yet.
function dayOf(seconds) {
  const time = seconds * 1000;
  return Number.isInteger(seconds) && time > 0 && time <= Date.now()
    ? new Date(time).toISOString()
    : '';
}

/**
 * The likes of one file: `{ likes, accounts, unread, repeated }`. `accounts` has
 * `{ username, name, likes }`, those with the most likes first. An account is
 * told by its username, and goes by the newest display name the file has for it.
 * `unread` counts entries that could not be placed, and `repeated` those whose
 * link came before.
 */
export function readLikes(data, limits = LIKES_LIMITS) {
  if (data.length > limits.file) refuse('too_big');
  let entries;
  try {
    entries = JSON.parse(UTF8.decode(data));
  } catch {
    refuse('not_json');
  }
  if (!Array.isArray(entries)) refuse('shape');
  if (!entries.length) refuse('empty');
  if (entries.length > limits.entries) refuse('too_many');
  const seen = new Set();
  const accounts = new Map();
  const list = { likes: [], accounts: [], unread: 0, repeated: 0 };
  for (const entry of entries) {
    const like = readEntry(entry);
    if (!like) {
      list.unread++;
      continue;
    }
    if (seen.has(like.url)) {
      list.repeated++;
      continue;
    }
    seen.add(like.url);
    list.likes.push(like);
    const account = accounts.get(like.username) || { username: like.username, name: '', likes: [] };
    account.name ||= like.name;
    account.likes.push(like);
    accounts.set(like.username, account);
  }
  if (!list.likes.length) refuse('shape');
  list.accounts = [...accounts.values()].sort((a, b) => b.likes.length - a.likes.length);
  return list;
}

/** Reads the likes out of a file the person chose, or throws why it gives none. */
export async function likesIn(file, limits = LIKES_LIMITS) {
  let head;
  try {
    head = new Uint8Array(await file.slice(0, 2).arrayBuffer());
  } catch {
    throw new ArchiveError('changed');
  }
  if (head[0] !== 0x50 || head[1] !== 0x4b) refuse('not_zip');
  const { entries } = await openArchive(file);
  const found = kind => entries.filter(entry => likesFile(entry.name) === kind);
  const lists = found('json');
  if (!lists.length) refuse(found('html').length ? 'html' : 'no_likes');
  if (lists.length > 1) refuse('two');
  if (lists[0].size > limits.file) refuse('too_big');
  return readLikes(await lists[0].read(), limits);
}
