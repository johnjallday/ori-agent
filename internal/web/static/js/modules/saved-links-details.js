// Fill in details: the press after which Ori contacts a link in Saved. The other
// one is for a page of yours: see saved-links-pages.js. One press asks the server
// for one read. This page never contacts the site, keeps
// nothing of the answer, and changes nothing until the person says so. In Saved
// the same press also asks for a picture: see saved-links-pictures.js.

import {
  LINKS,
  browserHost,
  button,
  el,
  failureText,
  field,
  hintLine,
  linkName,
  literal,
  rowForm,
  say,
  send,
  statusLine,
  steadyButton,
  tooLong
} from './saved-links-parts.js';
import { mapsPlaceName } from './maps-links.js';

export const linkPath = (link, rest = '') => `${LINKS}/${encodeURIComponent(link.id)}${rest}`;

export const contactHint = host =>
  hintLine(`Fill in details contacts ${host} once, now, to find a name.`);

/** The reads under way in the dialog. Leaving a pane or the dialog ends them. */
export function createReader() {
  const going = new Set();
  return {
    /** The server's answer, or null when the read was left. */
    async read(path, body, control = new AbortController()) {
      going.add(control);
      const reply = await send('POST', path, body, control.signal);
      going.delete(control);
      return control.signal.aborted ? null : reply;
    },
    stop: () => going.forEach(control => control.abort())
  };
}

export const readButton = press => steadyButton('Fill in details', press);

export const reading = host => `Asking ${host}…`;

const PROBLEMS = {
  sign_in: host => `${host} wants you to sign in or agree to something before it shows this page.`,
  refused: host => `${host} answered, but didn’t give Ori the page.`,
  timeout: host => `${host} took too long to answer.`,
  unreachable: host => `Ori couldn’t reach ${host}.`,
  blocked: host => `This link leads from ${host} to an address Ori won’t contact.`,
  too_far: host => `This link is passed on from ${host} more times than Ori follows.`,
  no_title: host => `${host} answered, but nothing there says what this is.`
};
/** Why a site's answer gave nothing. */
export const problemText = (problem, host) => (PROBLEMS[problem] || PROBLEMS.no_title)(host);

const REFUSALS = {
  unsafe_address: 'Ori didn’t contact the site, because this address isn’t safe to read.',
  unreadable_address:
    'Ori didn’t contact the site. This address is too long, or written in a way Ori won’t send.'
};

/** Why nothing was read, or '' for any other failure. */
export const refusalText = code => REFUSALS[code] || '';

/**
 * What a read found. `place` is a name out of a Maps address, `name` is that or
 * the page's title, `address` is the long form, and `why` says why there is no
 * name.
 */
export function findings(reply, url) {
  const { host = '', title = '', address = '', problem = '' } = reply;
  const answered = reply.ok && (!problem || problem === 'no_title');
  const place = address ? mapsPlaceName(address) : answered ? mapsPlaceName(url) : '';
  const name = place || title;
  let why = '';
  if (!reply.ok) {
    why =
      refusalText(reply.code) || failureText(reply.code, 'Ori couldn’t finish reading this link.');
  } else if (!name) {
    why = problemText(problem, host);
  }
  return { host, place, name, address, why: why && `${why} Nothing was changed.` };
}

/** Shows an answer without taking focus from what the person does meanwhile. */
export function arrive(node, show) {
  const held = document.activeElement;
  show();
  if (held && held !== node && held !== document.body && held.isConnected) {
    held.focus({ preventScroll: true });
  }
}

/** One labelled value on a line of its own, in its own direction. */
export function fact(label, text) {
  const line = el('p', 'saved-links-fact');
  line.append(el('span', 'saved-links-hint', label), ' ', literal('strong', '', text));
  line.tabIndex = -1;
  return line;
}

// ---- a link's own name ----

/**
 * Offers a found name for a link. A name it has is shown beside the new one, and
 * `note` says what else came of the read.
 */
export function offerLinkName(row, change) {
  const { link, found, put, done, cancel, edit, note } = change;
  const first = fact(`${found.host} calls it`, found.name);
  return rowForm(row, {
    heading: linkName(link),
    controls: [
      first,
      ...(link.title ? [fact('Its name now', link.title)] : []),
      ...(note ? [hintLine(note)] : [])
    ],
    label: link.title ? 'Replace the name' : 'Keep',
    more: [button('Edit', () => edit(link, found.name))],
    back: 'Dismiss',
    focus: first,
    cancel,
    async submit() {
      const reply = await send('PATCH', linkPath(link), {
        title: found.name,
        note: link.note,
        revision: link.revision
      });
      if (reply.ok) {
        done(row, reply, 'title');
        return '';
      }
      if (reply.code === 'changed') {
        const now = reply.item;
        put(reply);
        if (now.title === found.name) {
          cancel();
          say(row.message, 'This was changed in another window, and has this name now.');
          return '';
        }
        // Drawn again from the link as it is now, so every button acts on that.
        const text = `This was changed in another window. Its name is now ${now.title ? `“${now.title}”` : 'empty'}. Press again to use the one from ${found.host}, or Dismiss to leave it.`;
        say(offerLinkName(row, { ...change, link: now }).message, text, true);
        return '';
      }
      return failureText(reply.code, 'Ori couldn’t confirm the change. Try again.');
    }
  });
}

/** Edits a link's name and note, starting from the given name. */
export function editLink(row, { link, name: start = link.title, put, done, cancel }) {
  const name = el('input');
  const note = el('textarea');
  note.rows = 3;
  let { revision } = link;
  rowForm(row, {
    heading: linkName(link),
    controls: [field('Name', name, start), field('Note', note, link.note)],
    label: 'Save changes',
    focus: name,
    cancel,
    async submit() {
      const problem = tooLong({ title: name.value, note: note.value });
      if (problem) return problem;
      const reply = await send('PATCH', linkPath(link), {
        title: name.value,
        note: note.value,
        revision
      });
      if (reply.ok) {
        done(row, reply, 'edit');
        return '';
      }
      if (reply.code === 'changed') {
        ({ revision } = reply.item);
        put(reply);
        return `This was changed in another window. It now has the name “${reply.item.title}” and the note “${reply.item.note}”. Save changes again to replace them, or Cancel to keep them.`;
      }
      return failureText(
        reply.code,
        'Ori couldn’t confirm the change. What you typed is still here. Try again.'
      );
    }
  });
}

// ---- a name field ----

const SUGGESTED = 'Taken from the link. Change it if it isn’t right.';

/**
 * Keeps a suggested name in an empty name field. It follows the link until the
 * person types in the field. From then on the name is theirs.
 */
export function nameSuggestion(name, hint) {
  let given = '';
  let title = false; // a page's title, which never names a place
  const give = (text, note, isTitle = false) => {
    given = text;
    title = isTitle;
    name.value = text;
    hint.textContent = given ? note : ''; // it describes the field even when hidden
    hint.hidden = !given;
  };
  const reset = () => {
    given = '';
    hint.textContent = '';
    hint.hidden = true;
  };
  const typed = () => name.value.trim() !== '' && name.value !== given;
  name.addEventListener('input', reset);
  return {
    reset,
    typed,
    give,
    follow(link) {
      if (!typed()) give(mapsPlaceName(link), SUGGESTED);
    },
    dropTitle() {
      if (given && title && !typed()) give('', '');
    }
  };
}

/**
 * Fill in details beside a link that is not saved yet. `source` says what to
 * read: { url, path, body }, or { problem } when nothing may be sent. What is
 * found belongs to that link, so `changed` drops it. `given` runs after a found
 * name went into the field.
 */
export function draftDetails({ node, reader, name, suggestion, forPlace, source, given }) {
  const about = hintLine('');
  const message = statusLine();
  const offer = el('div', 'saved-links-actions');
  let control = null;

  const clear = () => {
    say(message, '');
    offer.replaceChildren();
  };
  const stop = () => {
    control?.abort();
    control = null;
  };

  function show(found) {
    const text = forPlace() ? found.place : found.name;
    if (!text) {
      say(
        message,
        found.name
          ? 'Nothing here names a place: Ori takes a place’s name only from a Google Maps link. Nothing was changed.'
          : found.why,
        true
      );
      return;
    }
    const give = () => {
      suggestion.give(text, `From ${found.host}. Change it if it isn’t right.`, !found.place);
      given?.();
    };
    if (!suggestion.typed()) {
      give();
      return;
    }
    if (name.value.trim() === text) {
      say(message, `${found.host} has the name you typed.`);
      return;
    }
    say(message, 'The name you typed stays.');
    offer.append(
      fact(`${found.host} calls it`, text),
      button(
        'Use it instead',
        () => {
          clear();
          give();
          name.focus();
        },
        'secondary'
      )
    );
  }

  const press = readButton(async () => {
    clear();
    const { url, path, body, problem } = source();
    if (problem) {
      say(message, problem, true);
      return;
    }
    say(message, reading(browserHost(url)));
    const mine = (control = new AbortController());
    const reply = await reader.read(path, body, mine);
    if (control !== mine) return; // the link changed, or was saved
    control = null;
    clear();
    if (reply) show(findings(reply, url));
  });
  press.setAttribute('aria-describedby', about.id);
  const actions = el('div', 'saved-links-actions');
  actions.append(press, about);
  node.append(actions, message, offer);

  function changed() {
    stop();
    clear();
    const host = browserHost(source().url || '') || 'the site';
    about.textContent = `Contacts ${host} once, now, to find a name. Saves nothing.`;
  }
  changed();
  return {
    changed,
    /** Ends a read, and keeps what an earlier one said. */
    stop() {
      if (control) clear();
      stop();
    },
    /** What was found may name this link and still not name a place. */
    refit() {
      stop();
      clear();
      if (forPlace()) suggestion.dropTitle();
    }
  };
}
