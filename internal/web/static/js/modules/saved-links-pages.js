// What a person posted, from a page of theirs. One press asks the server to read
// that page once and, when it names a feed, that feed once: this page never
// contacts a site. What was found waits here, with nothing ticked, and goes
// nowhere until Keep sends back what was ticked. Pages something was kept from
// are listed below, to read again or to forget.

import {
  REFUSED,
  address,
  browserHost,
  button,
  el,
  failureText,
  field,
  hintLine,
  literal,
  say,
  send,
  statusLine,
  steadyButton,
  tooLong
} from './saved-links-parts.js';
import { problemText, reading, refusalText } from './saved-links-details.js';

export const PAGES = '/api/saved-pages';

const many = (n, one, more) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`;
const saves = n => many(n, 'save', 'saves');

const FEED = {
  blocked: 'Its feed is at an address Ori won’t contact.',
  too_large: 'Its feed is too large for Ori to read.',
  timeout: 'Its feed took too long to answer.',
  refused: 'The site didn’t give Ori its feed.',
  unreachable: 'Ori couldn’t reach its feed.',
  too_far: 'Its feed is passed on more times than Ori follows.',
  unreadable: 'What it gives as its feed isn’t in a form Ori reads.',
  empty: 'Its feed has no entries now.'
};

/** Why a read gave no list, or '' when it gave one. */
export function whyNoList(reply) {
  const { host = '', problem = '', feed } = reply;
  let why = '';
  if (!reply.ok) {
    if (reply.code === 'page_not_found') why = 'This page is no longer on your list.';
    else {
      why = refusalText(reply.code) || failureText(reply.code, 'Ori couldn’t finish reading this.');
    }
  } else if (problem === 'no_feed') {
    why = `${host} answered, but its page names no feed Ori can read, so there is nothing to list. If the site gives its feed an address of its own, paste that one.`;
  } else if (problem || !feed) why = problemText(problem, host);
  else if (feed.problem) why = FEED[feed.problem] || FEED.unreadable;
  else if (!feed.entries.length) why = 'None of its entries has a link Ori can keep.';
  return why && `${why} Nothing was saved.`;
}

/** What to say above a list. */
export function aboutList({ host, feed }, left) {
  return [
    feed.host && feed.host !== host && `The list came from ${feed.host}.`,
    'A feed holds only its newest entries, so older ones may be missing.',
    feed.more && 'This one holds more than is listed here.',
    feed.unusable &&
      `${many(feed.unusable, 'entry has', 'entries have')} no link Ori can keep, and ${feed.unusable === 1 ? 'isn’t' : 'aren’t'} listed.`,
    left ? 'Nothing is saved until you keep it.' : 'Everything listed is in Saved already.'
  ]
    .filter(Boolean)
    .join(' ');
}

/** A feed's day, which has no time or place, in this browser's words. */
export function dayText(date, locale) {
  const day = new Date(`${date}T00:00:00Z`);
  if (!date || Number.isNaN(day.getTime())) return '';
  return day.toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' });
}

/** Why Keep kept nothing. `left` is when the list it was pressed in is gone. */
export function keepProblem({ code, room }, left = false) {
  if (left) {
    if (code === 'limit' || code === 'page_limit') {
      return 'What you ticked was not kept: there is no room for it.';
    }
    return failureText(
      code,
      'Ori couldn’t confirm that it kept what you ticked. Look in Saved, or read the page again: nothing is kept twice.'
    );
  }
  if (code === 'limit' && room > 0) {
    return `Saved has room for ${many(room, 'more save', 'more saves')}. Nothing was kept. Untick some.`;
  }
  if (code === 'page_limit') {
    return 'Your list of pages is full. Nothing was kept. Forget a page first.';
  }
  return failureText(
    code,
    'Ori couldn’t confirm that. Your ticks are still here. Try again: nothing is kept twice.'
  );
}

/**
 * The part of the Saved pane for a page of yours. `items` and `pages` give what is
 * loaded, `load` asks for it again and says whether it came, `replace` takes the
 * library an answer carries, and `kept` shows a save that was just kept.
 */
export function createPages(node, { reader, items, pages, load, replace, dropPage, kept }) {
  const open = button('See what you posted', () => (panel.hidden ? start() : close()), 'secondary');
  const toggle = button('', () => {
    listOpen = !listOpen;
    say(listStatus, '');
    drawPages();
  });
  const bar = el('div', 'saved-links-actions');
  bar.append(open, toggle);
  const panel = el('section', 'saved-links-posted-panel');
  panel.setAttribute('aria-label', 'A page of yours');
  panel.hidden = true;
  const list = el('ul', 'saved-links-list');
  list.setAttribute('aria-label', 'Your pages');
  const listStatus = statusLine();
  node.replaceChildren(bar, panel, listStatus, list);

  let listOpen = false;
  let typed = '';
  let fresh = () => {}; // brings an open list up to what is in Saved now
  let turn = 0;
  let going = null; // the read under way
  let drawn = '';

  /** Draws the panel. Focus follows only when it was in here, and is in sight. */
  function show(parts, focus, ready = () => {}) {
    const held = node.contains(document.activeElement);
    panel.hidden = false;
    open.setAttribute('aria-expanded', 'true');
    fresh = ready;
    panel.replaceChildren(...parts);
    ready();
    if (held && focus.offsetParent) focus.focus();
  }

  function close(focus = open) {
    turn++;
    going?.abort();
    fresh = () => {};
    const held = panel.contains(document.activeElement);
    panel.hidden = true;
    panel.replaceChildren();
    open.setAttribute('aria-expanded', 'false');
    if (held) focus.focus();
  }

  function titled(text) {
    const heading = literal('h3', 'saved-links-title', text);
    heading.tabIndex = -1;
    return heading;
  }

  const contacts =
    'Ori reads this page once, now. When the page names a feed, Ori reads that feed once too. The feed may be at another address, which Ori only learns by reading the page.';

  // ---- handing a page over ----

  function start(problem = '') {
    const input = el('input');
    input.type = 'text';
    input.inputMode = 'url';
    input.autocomplete = 'off';
    input.autocapitalize = 'none';
    input.spellcheck = false;
    input.placeholder = 'https://…';
    const message = statusLine();
    const about = hintLine(`${contacts} It saves nothing.`);
    const form = el('form', 'saved-links-form');
    form.noValidate = true;
    const go = steadyButton(
      'See what’s there',
      async () => {
        const url = input.value.trim();
        const problem = url ? tooLong({ url }) || (browserHost(url) ? '' : REFUSED) : '';
        if (!url || problem) {
          say(message, problem || 'Paste a link first.', true);
          input.focus();
          return;
        }
        say(message, reading(browserHost(url)));
        input.readOnly = true;
        await read({ url, path: `${PAGES}/read`, body: { url } });
      },
      'primary'
    );
    go.setAttribute('aria-describedby', about.id);
    const actions = el('div', 'saved-links-actions');
    actions.append(
      go,
      button('Close', () => close())
    );
    form.append(field('Link to a public page of yours', input, typed), about, message, actions);
    input.addEventListener('input', () => {
      typed = input.value;
      say(message, '');
    });
    // Held down, Enter is one press.
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.repeat) event.preventDefault();
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      go.click();
    });
    show([form], input);
    say(message, problem, Boolean(problem));
    input.focus({ preventScroll: true });
  }

  // One press is one request to Ori, which reads each address once. Leaving the
  // pane or the dialog ends it, and nothing asks again.
  async function read({ url, path, body }) {
    const mine = ++turn;
    going?.abort();
    going = new AbortController();
    const reply = await reader.read(path, body, going);
    if (mine !== turn) return;
    if (!reply) {
      if (typed.trim() === url) start('Stopped. Nothing was saved.');
      else close();
      return;
    }
    // What is in Saved may have changed in another window. That asks only Ori.
    const loaded = await load();
    if (mine !== turn) return;
    const why = whyNoList(reply);
    if (why) showWhy(url, reply, why);
    else showList(url, reply, loaded);
  }

  // ---- no list ----

  function showWhy(url, reply, why) {
    const { host = '', title = '', read_at: readAt } = reply;
    const heading = titled(host || browserHost(url));
    const message = statusLine();
    const actions = el('div', 'saved-links-actions');
    const about = hintLine('');
    const back = button('Close', () => close());
    const other = button('Try another link', () => start());
    // An address Ori won't keep cannot be kept as a link either.
    const can = reply.ok || reply.code === 'unreadable_address';
    const keep = steadyButton(
      'Keep the page as one link',
      () =>
        submit(
          { url, readAt: readAt || new Date().toISOString(), entries: [{ url, title }] },
          message,
          keep
        ),
      'primary'
    );
    keep.setAttribute('aria-describedby', about.id);
    actions.append(keep, other, back);
    show([heading, el('p', 'saved-links-note', why), about, message, actions], heading, () => {
      const has = savedAddresses().has(url);
      keep.hidden = !can || has;
      about.textContent = has
        ? 'The link to this page is in Saved already.'
        : can
          ? `Keeps the link to this page in Saved${title ? `, as “${title}”` : ''}, marked You made. The page is listed too, so you can read it again later. This contacts no site.`
          : '';
    });
  }

  // ---- the list ----

  const savedAddresses = () => new Set((items() || []).map(item => item.url));

  function showList(url, reply, loaded) {
    const entries = reply.feed.entries.map(entry => ({ ...entry, ticked: false }));
    const heading = titled(`Posted on ${reply.host}`);
    const about = el('p', 'saved-links-hint');
    const message = statusLine();
    const rows = el('ul', 'saved-links-list saved-links-posted-list');
    rows.setAttribute('aria-label', heading.textContent);
    const keep = steadyButton('', press, 'primary');
    const all = button('', () => {
      const left = entries.filter(entry => !entry.saved);
      const on = left.some(entry => !entry.ticked);
      left.forEach(entry => {
        entry.ticked = on;
        entry.box.checked = on;
      });
      count();
    });
    const foot = el('div', 'my-places-import-bar');
    const actions = el('div', 'saved-links-actions');
    actions.append(
      keep,
      all,
      button('Close', () => close())
    );
    foot.append(message, actions);

    const ticked = () => entries.filter(entry => entry.ticked && !entry.saved);
    function count() {
      const n = ticked().length;
      const left = entries.filter(entry => !entry.saved).length;
      keep.hidden = n === 0;
      keep.textContent = `Keep ${saves(n)}`;
      all.hidden = left < 2;
      all.textContent = n === left ? 'Untick all' : 'Tick all';
      about.textContent = aboutList(reply, left);
    }

    function draw(entry) {
      const line = el('li', 'saved-links-item');
      const name = literal('span', 'saved-links-title', entry.title || entry.url);
      const where = el('span', 'saved-links-hint');
      where.append(
        [entry.host, dayText(entry.date), entry.saved && 'In Saved already']
          .filter(Boolean)
          .join(' · ')
      );
      const text = el('span', 'saved-links-posted-text');
      text.append(name, where);
      if (entry.saved) {
        line.append(text);
      } else {
        const box = el('input');
        box.type = 'checkbox';
        box.checked = entry.ticked;
        box.addEventListener('change', () => {
          entry.ticked = box.checked;
          say(message, '');
          count();
        });
        entry.box = box;
        const label = el('label', 'saved-links-check');
        label.append(box, text);
        line.append(label);
      }
      entry.line?.replaceWith(line);
      entry.line = line;
      return line;
    }

    // A link can be saved or removed while the list is open. What the read said
    // of an entry counts until this page has loaded Saved since, or has seen the
    // save here itself.
    let first = true;
    const seen = new Set();
    function ready(whole = false) {
      loaded ||= whole;
      const have = savedAddresses();
      for (const entry of entries) {
        if (have.has(entry.url)) seen.add(entry.url);
        const saved = have.has(entry.url) || (!loaded && !seen.has(entry.url) && entry.saved);
        if (!first && saved === entry.saved) continue;
        entry.saved = saved;
        draw(entry);
      }
      if (first) rows.append(...entries.map(entry => entry.line));
      first = false;
      count();
    }

    async function press() {
      const chosen = ticked().map(({ url, title }) => ({ url, title }));
      rows.inert = true;
      all.disabled = true;
      await submit({ url, readAt: reply.read_at, entries: chosen }, message, keep);
      rows.inert = false;
      all.disabled = false;
    }

    // To the browser a row under the bar is in view, so it would stay there.
    rows.addEventListener('focusin', ({ target }) => {
      const under = target.getBoundingClientRect().bottom + 8 - foot.getBoundingClientRect().top;
      if (under > 0) node.closest('.modal-body').scrollTop += under;
    });
    show([heading, about, rows, foot], heading, ready);
  }

  // ---- keeping ----

  // Once pressed it goes through, also when the dialog is left meanwhile.
  async function submit({ url, readAt, entries }, message, press) {
    const mine = turn;
    say(message, 'Keeping…');
    const reply = await send('POST', PAGES, { url, read_at: readAt, entries });
    if (!reply.ok) {
      if (mine !== turn) {
        say(listStatus, keepProblem(reply, true), true);
        return;
      }
      say(message, keepProblem(reply), true);
      press.focus({ preventScroll: true });
      return;
    }
    const inHand = mine === turn && node.contains(document.activeElement);
    if (mine === turn) {
      typed = '';
      close();
    }
    replace(reply);
    const stayed = entries.length - reply.made;
    const text = [
      `Kept ${saves(reply.made)}, marked You made.`,
      stayed > 0 &&
        `${saves(stayed)} ${stayed === 1 ? 'was' : 'were'} in Saved already, and ${stayed === 1 ? 'stays as it was' : 'stay as they were'}.`,
      'The page is under Your pages.'
    ];
    kept(
      reply.items.find(item => item.url === entries[0].url),
      text.filter(Boolean).join(' '),
      inHand
    );
  }

  // ---- your pages ----

  function when(page) {
    const time = new Date(page.read_at);
    return time.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function pageRow(page) {
    const line = el('li', 'saved-links-item');
    const about = hintLine(
      'Read again asks this page once and, when it names a feed, that feed once. Forget takes the page off this list: the saves you kept from it stay in Saved.'
    );
    const again = steadyButton(
      'Read again',
      async () => {
        const heading = titled(page.host);
        const message = statusLine();
        show([heading, message], heading);
        say(message, reading(page.host));
        say(listStatus, '');
        await read({ url: page.url, path: `${PAGES}/${encodeURIComponent(page.id)}/read` });
      },
      'secondary'
    );
    const forget = steadyButton('Forget', async () => {
      const beside = line.nextElementSibling || line.previousElementSibling;
      const reply = await send('DELETE', `${PAGES}/${encodeURIComponent(page.id)}`);
      if (!reply.ok && reply.code !== 'page_not_found') {
        say(
          listStatus,
          failureText(reply.code, 'Ori couldn’t confirm that. Try again: twice changes nothing.'),
          true
        );
        return;
      }
      const held = line.contains(document.activeElement);
      dropPage(page.id);
      say(listStatus, `${page.host} is off the list. What you kept from it is still in Saved.`);
      if (held) (beside?.isConnected ? beside.querySelector('button') : open).focus();
    });
    again.setAttribute('aria-describedby', about.id);
    forget.setAttribute('aria-describedby', about.id);
    const actions = el('div', 'saved-links-actions');
    actions.append(again, forget);
    line.append(
      address(page),
      el('p', 'saved-links-hint', `You last kept from what Ori read on ${when(page)}.`),
      actions,
      about
    );
    return line;
  }

  const lines = new Map();
  function drawPages() {
    const now = pages();
    toggle.hidden = now.length === 0;
    toggle.textContent = `Your pages (${now.length})`;
    if (!now.length) listOpen = false;
    toggle.setAttribute('aria-expanded', String(listOpen));
    list.hidden = !listOpen;
    if (JSON.stringify(now) === drawn) return;
    drawn = JSON.stringify(now);
    // A row that has not changed stays, with the focus that may be in it.
    const next = now.map(page => {
      const key = JSON.stringify(page);
      const line = lines.get(page.id)?.key === key ? lines.get(page.id).line : pageRow(page);
      return [page.id, { key, line }];
    });
    lines.clear();
    next.forEach(([id, entry]) => lines.set(id, entry));
    const focused = document.activeElement;
    list.replaceChildren(...next.map(([, { line }]) => line));
    if (list.contains(focused)) focused.focus({ preventScroll: true });
  }

  open.setAttribute('aria-expanded', 'false');
  drawPages();
  return {
    /** The line of ways in, for another one beside these. */
    bar,
    /** What is loaded has changed. `whole` is when the server just gave all of it. */
    refresh(whole) {
      drawPages();
      fresh(whole);
    }
  };
}
