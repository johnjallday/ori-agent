// Bringing in what a person liked on Instagram, from the archive it gives them.
// The file is read here, in the page: see instagram-likes.js. It is listed by
// account with nothing ticked, and goes nowhere until Keep sends the likes of
// the accounts that were ticked. No press here contacts a site, and what is in
// Saved already is told from the loaded list, so before Keep the server is not
// sent anything either. Errors are never logged: they could carry the file's
// text.

import {
  button,
  el,
  failureText,
  hintLine,
  literal,
  say,
  send,
  statusLine,
  steadyButton
} from './saved-links-parts.js';
import { LIKES_LIMITS, LikesError, likesIn } from './instagram-likes.js';
import { ArchiveError } from './zip-entries.js';

export const LIKES = '/api/saved-likes';

/** How many saves Saved holds: MaxLinks in internal/savedlinks/store.go. */
export const ROOM = 5000;

const number = n => n.toLocaleString('en');
const many = (n, one, more) => `${number(n)} ${n === 1 ? one : more}`;
const likes = n => many(n, 'like', 'likes');

const NOTHING = 'Nothing was saved.';
const SHORTER = 'Ask Instagram for a shorter date range, and choose that file.';
const AGAIN = 'Ask Instagram for the download again, and choose that file.';
const ARCHIVE_PROBLEMS = {
  too_big: `This archive is bigger than Ori reads, or than it says it is. ${SHORTER}`,
  parts: `This is one part of an archive that was split. ${SHORTER}`,
  unsafe: `This archive has a file name that isn’t safe. ${AGAIN}`,
  encrypted: `This archive is locked with a password. ${AGAIN}`,
  unreadable: `This archive is damaged or incomplete. ${AGAIN}`,
  changed: 'This file was moved or changed since you chose it. Choose it again.'
};
const LIKES_PROBLEMS = {
  not_zip:
    'This isn’t a ZIP. Choose the ZIP that Instagram gave you. If your computer unpacked it, compress the folder again.',
  no_likes:
    'Ori found no list of liked posts in this archive. Ask Instagram for a download that has your likes, in the format JSON.',
  html: 'This download is in the format HTML, which Ori doesn’t read. Ask Instagram for it again, in the format JSON.',
  two: `This archive has two lists of liked posts, and Ori can’t tell which one to read. ${AGAIN}`,
  too_big: `The list of liked posts is bigger than Ori reads. ${SHORTER}`,
  too_many: `The list has more than ${number(LIKES_LIMITS.entries)} likes, which is the most Ori reads. ${SHORTER}`,
  not_json: `The list of liked posts in this archive is damaged. ${AGAIN}`,
  shape:
    'Ori doesn’t know the way this list of liked posts is written, so it read none of it. Instagram may have changed its downloads.',
  empty: 'The list of liked posts in this archive is empty.'
};

/** Why a file gave no list. */
export function whyNoLikes(error) {
  const why =
    error instanceof ArchiveError
      ? ARCHIVE_PROBLEMS[error.code]
      : error instanceof LikesError
        ? LIKES_PROBLEMS[error.code]
        : 'Ori couldn’t read this file.';
  return `${why} ${NOTHING}`;
}

/**
 * The lines above the list. `saved` is how many of the likes are in Saved, or
 * null when that could not be found out.
 */
export function aboutLikes({ likes: all, accounts, unread, repeated }, saved) {
  return [
    `This file holds ${likes(all.length)}, from ${many(accounts.length, 'account', 'accounts')}.`,
    saved === null
      ? 'Ori couldn’t check which are in Saved already. None is kept twice.'
      : saved === all.length
        ? 'Every one is in Saved already.'
        : saved > 0 &&
          `${number(saved)} ${saved === 1 ? 'is in Saved already, and stays as it is' : 'are in Saved already, and stay as they are'}.`,
    unread > 0 && `${many(unread, 'entry', 'entries')} couldn’t be read, and won’t be kept.`,
    repeated > 0 &&
      `${many(repeated, 'entry repeats a post', 'entries repeat a post')} listed before, and ${repeated === 1 ? 'isn’t' : 'aren’t'} counted.`
  ].filter(Boolean);
}

/**
 * What Keep sends: every like of the ticked accounts, in the file's order. Those
 * that seem to be saved go too: what this page has loaded may be out of date, and
 * the server leaves a link that is in Saved as it is.
 */
export function likesBody({ likes: all, accounts }, ticked) {
  const names = new Map(
    accounts
      .filter(account => ticked.has(account.username))
      .map(account => [account.username, account.name || account.username])
  );
  return {
    likes: all
      .filter(like => names.has(like.username))
      .map(({ url, username, likedAt }) => ({
        url,
        title: names.get(username),
        ...(likedAt ? { liked_at: likedAt } : {})
      }))
  };
}

/** Why Keep kept nothing. `left` is when the list it was pressed in is gone. */
export function likesProblem({ code, room }, left = false) {
  if (code === 'limit') {
    if (left) return 'The likes you ticked were not kept: there is no room for them.';
    if (room > 0) return `${roomFor(room)} Nothing was kept. Untick some.`;
    return failureText(code);
  }
  if (code === 'unsafe_address' || code === 'invalid') {
    return 'There is a like in this that Ori can’t keep, so nothing was kept.';
  }
  return failureText(
    code,
    left
      ? 'Ori couldn’t confirm that it kept the likes you ticked. Look in Saved, or choose the file again: nothing is kept twice.'
      : 'Ori couldn’t confirm that. Your ticks are still here. Try again: nothing is kept twice.'
  );
}

const roomFor = room => `Saved has room for ${many(room, 'more save', 'more saves')}.`;

/** What to say before the press, when Saved has less room than `n` more need. */
export function roomNote(n, room) {
  if (n <= room) return '';
  if (room === 0) return 'Saved is full. Remove something you no longer need first.';
  return `${roomFor(room)} Untick some before you keep these.`;
}

// A line that a control can be described by.
let lineId = 0;
function named(node) {
  node.id = `saved-likes-line-${++lineId}`;
  return node;
}

/**
 * The part of the Saved pane for likes. Its button goes in `bar`, beside the one
 * for a page of yours. `items` gives what is loaded, or null; `load`, `replace`
 * and `kept` are as in saved-links-pages.js.
 */
export function createLikes(node, { bar, items, load, replace, kept }) {
  const open = button('Bring in your likes', () => (panel.hidden ? start() : close()), 'secondary');
  open.setAttribute('aria-expanded', 'false');
  bar.append(open);
  const panel = el('section', 'saved-links-posted-panel');
  panel.setAttribute('aria-label', 'Your likes');
  panel.hidden = true;
  const status = statusLine();
  node.replaceChildren(panel, status);

  let turn = 0; // whatever began in an earlier turn has nothing to say any more
  let fresh = () => {}; // brings an open list up to what is in Saved now
  let current = false; // whether Saved could be loaded the last time it was asked for

  /** Draws the panel. Focus follows only when it was in here, and is in sight. */
  function show(parts, focus, ready = () => {}) {
    const held = panel.contains(document.activeElement) || document.activeElement === open;
    panel.hidden = false;
    open.setAttribute('aria-expanded', 'true');
    say(status, '');
    fresh = ready;
    panel.replaceChildren(...parts);
    ready();
    if (held && focus.offsetParent) focus.focus();
  }

  // Nothing of the file is held after this.
  function close() {
    turn++;
    fresh = () => {};
    const held = panel.contains(document.activeElement);
    panel.hidden = true;
    panel.replaceChildren();
    open.setAttribute('aria-expanded', 'false');
    if (held) open.focus();
  }

  function titled(text) {
    const heading = el('h3', 'saved-links-title', text);
    heading.tabIndex = -1;
    return heading;
  }

  function actions(...nodes) {
    const line = el('div', 'saved-links-actions');
    line.append(...nodes);
    return line;
  }

  // ---- choosing a file ----

  function start(problem = '') {
    turn++;
    const heading = titled('Bring in your likes from Instagram');
    const message = named(statusLine());
    const input = el('input', 'modern-input');
    input.type = 'file';
    input.accept = '.zip';
    const label = el('label', 'saved-links-field');
    label.append(el('span', 'cockpit-capture-label', 'The ZIP from Instagram'), input);
    const how = hintLine(
      'In Instagram’s Accounts Center, ask for a download of your information with your likes in it, to your device, in the format JSON. Then choose the ZIP here.'
    );
    const about = hintLine(
      'Ori reads only its list of posts you liked, on this device. It contacts no site, keeps no copy of the file, and saves nothing until you choose.'
    );
    // A refusal is there before the focus is, so it is read out with the field.
    input.setAttribute('aria-describedby', `${message.id} ${how.id} ${about.id}`);
    say(message, problem, Boolean(problem));
    show([heading, how, about, label, message, actions(button('Cancel', close))], input);
    input.addEventListener('change', async () => {
      const [file] = input.files;
      if (!file) return;
      const mine = ++turn;
      say(message, 'Reading the file on this device…');
      input.disabled = true;
      heading.focus({ preventScroll: true }); // the input cannot hold it meanwhile
      let list;
      let why = '';
      try {
        list = await likesIn(file);
      } catch (error) {
        why = whyNoLikes(error);
      }
      if (mine !== turn) return;
      if (why) {
        start(why);
        return;
      }
      // What is in Saved may have changed in another window. That asks only Ori.
      await load();
      if (mine === turn) showList(list);
    });
  }

  // ---- the list ----

  function showList(list) {
    const ticked = new Set(); // usernames
    let saved = new Set();
    const heading = titled('Whose posts do you want to keep?');
    const about = el('div', 'saved-links-likes-about');
    const note = el(
      'p',
      'saved-links-hint',
      'Tick an account to keep its posts. Each becomes a save marked You liked, with the account’s name and the day you liked it. Captions aren’t kept. Nothing is saved until you press Keep.'
    );
    const message = statusLine();
    const full = named(el('p', 'saved-links-hint'));
    full.setAttribute('role', 'status');
    const rows = el('ul', 'saved-links-list saved-links-posted-list');
    rows.setAttribute('aria-label', 'Accounts');
    const lines = list.accounts.map(row);
    rows.append(...lines.map(({ line }) => line));

    const keep = steadyButton('', press, 'primary');
    keep.setAttribute('aria-describedby', full.id);
    let unsure = false; // a Keep may have landed without this page knowing
    const all = button('', () => {
      const left = offered();
      const on = left.some(({ account }) => !ticked.has(account.username));
      left.forEach(({ account, box }) => {
        box.checked = on;
        tick(account, on);
      });
      say(message, '');
      count();
    });
    const other = button('Choose another file', () => start());
    const back = button('Cancel', () => {
      close();
      if (unsure) void load();
    });
    const foot = el('div', 'my-places-import-bar');
    foot.append(full, message, actions(keep, all, other, back));

    const tick = ({ username }, on) => (on ? ticked.add(username) : ticked.delete(username));
    const offered = () => lines.filter(({ left }) => left > 0);
    const isNew = like => !saved.has(like.url);

    function row(account) {
      const box = el('input');
      box.type = 'checkbox';
      const text = el('span', 'saved-links-posted-text');
      const name = literal('span', 'saved-links-title', account.name || account.username);
      const where = el('span', 'saved-links-hint');
      const tally = el('span');
      if (account.name) where.append(literal('span', '', account.username), ' · ');
      where.append(tally);
      text.append(name, where);
      const label = el('label', 'saved-links-check');
      label.append(box, text);
      const line = el('li', 'saved-links-item');
      line.append(label);
      box.addEventListener('change', () => {
        tick(account, box.checked);
        say(message, '');
        count();
      });
      return { account, box, line, tally, left: account.likes.length };
    }

    function count() {
      const n = likesBody(list, ticked).likes.filter(isNew).length;
      const left = offered().length;
      keep.hidden = n === 0;
      keep.textContent = `Keep ${likes(n)}`;
      all.hidden = left < 2;
      all.textContent = offered().every(({ box }) => box.checked) ? 'Untick all' : 'Tick all';
      const loaded = current && items();
      const text = roomNote(n, loaded ? Math.max(0, ROOM - loaded.length) : Infinity);
      if (full.textContent !== text) full.textContent = text;
    }

    // A link can be saved or removed while the list is open, here or in another
    // window. An account with nothing left to keep has no box to tick. When Saved
    // could not be loaded, what was loaded before is not taken for the truth.
    function ready() {
      const loaded = current && items();
      saved = new Set((loaded || []).map(item => item.url));
      let had = 0;
      for (const line of lines) {
        const { account, box, tally } = line;
        const here = account.likes.filter(like => saved.has(like.url)).length;
        had += here;
        line.left = account.likes.length - here;
        tally.textContent = [
          likes(account.likes.length),
          here > 0 && (line.left ? `${number(here)} in Saved already` : 'in Saved already')
        ]
          .filter(Boolean)
          .join(' · ');
        box.hidden = line.left === 0;
        if (box.hidden) {
          box.checked = false;
          tick(account, false);
        }
      }
      about.replaceChildren(
        ...aboutLikes(list, loaded ? had : null).map(text => el('p', 'saved-links-note', text))
      );
      count();
    }

    // Once pressed it goes through, also when the dialog is left meanwhile.
    async function press() {
      const mine = turn;
      const sent = likesBody(list, ticked);
      const first = (sent.likes.find(isNew) || sent.likes[0]).url;
      const finish = text => {
        const inHand = mine === turn && node.contains(document.activeElement);
        if (mine === turn) close();
        return () =>
          kept(
            items().find(item => item.url === first),
            text,
            inHand
          );
      };
      rows.inert = true;
      [all, other].forEach(node => (node.disabled = true));
      back.textContent = 'Close'; // it no longer cancels anything
      say(message, 'Keeping…');
      const reply = await send('POST', LIKES, sent);
      if (reply.ok) {
        const stayed = sent.likes.length - reply.made;
        const text = [
          `Kept ${likes(reply.made)}, marked You liked.`,
          stayed > 0 &&
            `${likes(stayed)} ${stayed === 1 ? 'was' : 'were'} in Saved already, and ${stayed === 1 ? 'stays as it was' : 'stay as they were'}.`
        ];
        const tell = finish(text.filter(Boolean).join(' '));
        replace(reply);
        tell();
        return;
      }
      // It may have landed and only the answer was lost, or there is more in
      // Saved than this page knew. Either way Saved is shown as it is now.
      unsure = !['limit', 'invalid', 'unsafe_address'].includes(reply.code);
      const loaded = await load();
      if (unsure && loaded) {
        const now = new Set(items().map(item => item.url));
        if (sent.likes.every(like => now.has(like.url))) {
          finish('The likes you ticked are in Saved.')();
          return;
        }
      }
      if (mine !== turn) {
        say(status, likesProblem(reply, true), true);
        return;
      }
      rows.inert = false;
      [all, other].forEach(node => (node.disabled = false));
      back.textContent = 'Cancel';
      say(message, likesProblem(reply), true);
      // Not from the search box, say, where the person may be typing by now.
      const { activeElement } = document;
      if (activeElement === document.body || panel.contains(activeElement)) {
        keep.focus({ preventScroll: true });
      }
    }

    // To the browser a row under the bar is in view, so it would stay there.
    rows.addEventListener('focusin', ({ target }) => {
      const under = target.getBoundingClientRect().bottom + 8 - foot.getBoundingClientRect().top;
      if (under > 0) node.closest('.modal-body').scrollTop += under;
    });
    show([heading, about, note, rows, foot], heading, ready);
  }

  return {
    /**
     * What is loaded has changed. `failed` says how a load of Saved ended, and is
     * left out for a change made here.
     */
    refresh(failed) {
      if (failed !== undefined) current = !failed;
      fresh();
    }
  };
}
