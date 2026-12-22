// My Places, inside the Saved dialog: places the person named, each joined to
// their own saved links and collections. It is a view of what saved-links.js
// loaded. Ori guesses nothing: a name read from a pasted Maps link is only a
// suggestion, and joining anything is its own press.

import {
  PLACES,
  REFUSED,
  address,
  browserHost,
  button,
  chips,
  createShelf,
  el,
  failureText,
  field,
  fold,
  handoff,
  hasWords,
  hintLine,
  inCollection,
  linkName,
  literal,
  matchesSaved,
  openHint,
  openLink,
  rowForm,
  say,
  send,
  statusLine,
  tooLong
} from './saved-links-parts.js';

const MARKS = [
  ['want_to_go', 'Want to go'],
  ['visited', 'Visited'],
  ['favorite', 'Favorite']
];
const OFFERS = 5;
const LABELS = { title: 'place name', note: 'reason' };

// ---- a name out of a pasted link ----

const MAPS_HOST = /^(?:www\.|maps\.)?google\.(?:com|cat|[a-z]{2}|com?\.[a-z]{2})$/;
const PLUS_CODE = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}(?:\s|,|$)/i;
const DEGREES = /\p{Nd}\s*°.*\p{Nd}/u;
const NUMBER_PAIR =
  /^[^\p{L}\p{Nd}]*\p{Nd}{1,3}(?:[.,٫]\p{Nd}+)?[^\p{L}\p{Nd}]*[NSEW]?[^\p{L}\p{Nd}]+\p{Nd}{1,3}(?:[.,٫]\p{Nd}+)?[^\p{L}\p{Nd}]*[NSEW]?$/iu;

// The address as this browser reads it, or null when there is any doubt.
function webAddress(text) {
  const address = text.trim();
  if (/[\s\\\p{Cc}\p{Cf}]/u.test(address)) return null;
  try {
    const url = new URL(address);
    const web = url.protocol === 'https:' || url.protocol === 'http:';
    return web && !url.port && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

/** Whether a link leads to Google Maps, judged by its host. */
export function isMapsLink(text) {
  const url = webAddress(text);
  if (!url) return false;
  const host = url.hostname;
  const google = MAPS_HOST.test(host);
  if (host === 'maps.app.goo.gl' || (google && host.startsWith('maps.'))) return true;
  return (google || host === 'goo.gl') && /^\/maps(?:\/|$)/.test(url.pathname);
}

/**
 * The place name a long Google Maps link carries in its own address, or ''.
 * Nothing is requested, and anything doubtful gives no name: a short link, a
 * search, directions, a dropped pin, a broken escape or a name over the limit.
 */
export function mapsPlaceName(text) {
  const url = webAddress(text);
  if (!url || !MAPS_HOST.test(url.hostname)) return '';
  const part = /^\/maps\/(?:u\/\d+\/)?place\/([^/]+)(?:\/|$)/.exec(url.pathname)?.[1];
  if (!part || /^(?:@|data=)/.test(part)) return '';
  let name;
  try {
    name = decodeURIComponent(part.replaceAll('+', ' ')).trim();
  } catch {
    return '';
  }
  if (!name || tooLong({ title: name }) || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(name)) {
    return '';
  }
  const pin =
    PLUS_CODE.test(name) || DEGREES.test(name) || (/[.,٫]/.test(name) && NUMBER_PAIR.test(name));
  return pin || name.startsWith('@') ? '' : name;
}

/**
 * Keeps a suggested name in an empty name field. It follows the link until the
 * person types in the field. From then on the name is theirs.
 */
export function nameSuggestion(name, hint) {
  let given = '';
  const show = () => (hint.hidden = !given);
  const reset = () => {
    given = '';
    show();
  };
  name.addEventListener('input', reset);
  return {
    reset,
    follow(link) {
      if (name.value.trim() && name.value !== given) return;
      given = mapsPlaceName(link);
      name.value = given;
      show();
    }
  };
}

export const SUGGESTED = 'Taken from the link. Change it if it isn’t right.';

// ---- places ----

const linksOf = place => [place.destinationLink, ...place.postLinks].filter(Boolean);
const has = (place, link) => linksOf(place).some(other => other.id === link.id);

/**
 * Whether a saved place says what the draft just sent says. A retry returns the
 * place as first saved, without anything typed since.
 */
export function holdsDraft({ place, links = [] }, draft) {
  const to = draft.destination || {};
  const end = links.find(link => link.id === place.destination);
  return (
    draft.name.trim() === place.name &&
    draft.area.trim() === place.area &&
    draft.note.trim() === place.note.trim() &&
    (!draft.collection.trim() || inCollection(place, draft.collection)) &&
    (to.link_id ? to.link_id === place.destination : (to.url || '') === (end?.url || '')) &&
    (!draft.post?.link_id || place.posts.includes(draft.post.link_id))
  );
}

/** What to say when it does not. The draft is still there. */
export const savedEarlier = place =>
  `Ori had already saved this place, as ${quoted(place)}. What you changed after that isn’t saved. It is still here: add it to the card in My Places, then press Cancel.`;

export function matchesPlace(place, query, collectionId = '') {
  if (collectionId && !place.collections.some(c => c.id === collectionId)) return false;
  return hasWords(
    [
      place.name,
      place.area,
      place.note,
      ...place.collections.map(c => c.name),
      ...linksOf(place).flatMap(link => [link.title, link.url])
    ],
    query
  );
}

/**
 * Places the person already has that may be the one being typed, and why. The
 * same link comes first. A name is only ever an offer.
 */
export function offersFor(places, { name, url = '', link = null, own = false }) {
  const typed = fold(name.trim());
  const rank = { link: 0, name: 1, part: 2 };
  return (
    places
      // A place's own link can still become its destination.
      .filter(place => (own ? !place.destination : !link || !has(place, link)))
      .map(place => {
        const title = fold(place.name);
        let why = '';
        if (url && linksOf(place).some(other => other.url === url)) why = 'link';
        else if (link && has(place, link)) why = 'link';
        else if (typed && title === typed) why = 'name';
        else if (link && typed && title.includes(typed)) why = 'part';
        return { place, why };
      })
      .filter(offer => offer.why)
      .sort((a, b) => rank[a.why] - rank[b.why])
      .slice(0, OFFERS)
  );
}

/** What one place would keep of two. Nothing either held is left out. */
export function joinedPlace(keep, other, destinationId) {
  const links = [...new Map([...linksOf(keep), ...linksOf(other)].map(l => [l.id, l])).values()];
  const collections = new Map([...keep.collections, ...other.collections].map(c => [c.id, c.name]));
  return {
    name: keep.name,
    area: keep.area || other.area,
    note: [...new Set([keep.note, other.note])].filter(Boolean).join('\n\n'),
    marks: MARKS.filter(([key]) => keep[key] || other[key]).map(([, label]) => label),
    collections: [...collections.values()],
    destination: links.find(link => link.id === destinationId) || null,
    links: links.filter(link => link.id !== destinationId)
  };
}

const quoted = place => `“${place.name}”${place.area ? ` · ${place.area}` : ''}`;

export function placeFailure(code, unconfirmed) {
  if (code === 'limit') {
    return 'My Places or Saved is full. Nothing was saved. Remove something you no longer need first.';
  }
  return failureText(code, unconfirmed);
}

// Says why a typed link cannot be sent, or ''.
function linkProblem(url) {
  return tooLong({ url }) || (browserHost(url) ? '' : REFUSED);
}

/**
 * The My Places pane. `library` is what is loaded: links() and places(), which
 * is null before the first load, put() and dropPlace() for a confirmed change,
 * reload(), which says whether it could, and showPlace() to go to a card.
 */
export function createMyPlaces(pane, library, title) {
  const shelf = createShelf(pane, {
    itemClass: 'my-places-item',
    all: library.places,
    matches: matchesPlace,
    show: showPlace,
    count: n => (n === 1 ? '1 place matches.' : `${n} places match.`),
    title
  });
  const path = (place, rest = '') => `${PLACES}/${encodeURIComponent(place.id)}${rest}`;
  const placeNow = id => library.places()?.find(place => place.id === id);
  // The offers of each open form, drawn again when what is loaded changes.
  const offering = new Map();
  function refresh() {
    offering.forEach((draw, node) => {
      if (!node.isConnected) offering.delete(node);
      else if (!node.contains(document.activeElement)) draw();
    });
  }

  // A confirmed change: the card shows it, with focus where the person was.
  function done(row, reply, focus, text = '') {
    library.put(reply);
    shelf.settle(row, focus);
    say(row.message, text);
  }

  const cancel = (row, focus) => () => shelf.settle(row, focus);

  function showPlace(row, focus = '') {
    const place = row.item;
    row.busy = false;
    row.message = statusLine();
    const name = literal('h3', 'saved-links-title', place.name);
    name.tabIndex = -1;
    const parts = [name];
    if (place.area) parts.push(literal('p', 'saved-links-hint', place.area));

    const targets = { title: name };
    const marks = el('div', 'saved-links-actions');
    marks.setAttribute('role', 'group');
    marks.setAttribute('aria-label', 'Marks');
    MARKS.forEach(([key, label]) => {
      targets[key] = markButton(row, key, label);
      marks.append(targets[key]);
    });
    parts.push(marks);
    if (place.note) parts.push(literal('p', 'saved-links-note', place.note));
    if (place.collections.length) {
      parts.push(
        chips(place.collections, async collection => {
          const reply = await send(
            'DELETE',
            path(place, `/collections/${encodeURIComponent(collection.id)}`)
          );
          if (reply.ok) done(row, reply, 'title');
          else
            say(row.message, failureText(reply.code, 'That didn’t go through. Try again.'), true);
          return reply.ok;
        })
      );
    }

    const hint = openHint();
    const end = el('div', 'my-places-link');
    end.append(el('p', 'cockpit-capture-label', 'Destination'));
    if (place.destinationLink) {
      targets.destination = button('Change', () => showDestination(row));
      end.append(
        address(place.destinationLink),
        linkActions(row, place.destinationLink, hint, targets.destination)
      );
    } else {
      const about = hintLine(
        place.area
          ? 'Opens Google Maps in your browser and sends it this name and area.'
          : 'Opens Google Maps in your browser and sends it this name.'
      );
      targets.destination = button('Add destination', () => showDestination(row));
      const actions = el('div', 'saved-links-actions');
      actions.append(
        handoff('Search Google Maps', path(place, '/search'), about),
        targets.destination
      );
      end.append(el('p', 'saved-links-hint', 'None yet.'), actions, about);
    }
    parts.push(end);

    if (place.postLinks.length) {
      const posts = el('div', 'my-places-link');
      posts.append(el('p', 'cockpit-capture-label', 'Saved links'));
      place.postLinks.forEach(link => {
        if (link.title) posts.append(literal('p', 'saved-links-note', link.title));
        posts.append(address(link), linkActions(row, link, hint));
      });
      parts.push(posts);
    }
    if (linksOf(place).length) parts.push(hint);

    targets.edit = button('Edit', () => showEdit(row));
    targets.collect = button('Add to collection', () => showCollect(row));
    targets.post = button('Add a saved link', () => showAddLink(row));
    targets.remove = button('Remove', () => showRemove(row));
    const change = el('div', 'saved-links-actions');
    change.append(targets.edit, targets.collect, targets.post, targets.remove);
    row.node.replaceChildren(...parts, change, row.message);
    targets[focus]?.focus({ preventScroll: focus !== 'title' });
  }

  // Each press sets one mark to a value. The second click of a double click,
  // or a held key, does not set it back.
  function markButton(row, key, label) {
    const on = row.item[key];
    const node = button(
      label,
      async event => {
        if (event.detail > 1) return;
        node.disabled = true;
        const reply = await send('PUT', path(row.item, `/marks/${key}`), { on: !on });
        if (reply.ok) {
          done(row, reply, key);
          return;
        }
        node.disabled = false;
        node.focus({ preventScroll: true });
        say(
          row.message,
          failureText(reply.code, 'Ori couldn’t confirm that. Try again: nothing else changes.'),
          true
        );
      },
      'secondary'
    );
    node.addEventListener('keydown', event => event.repeat && event.preventDefault());
    node.setAttribute('aria-pressed', String(on));
    return node;
  }

  function linkActions(row, link, hint, ...more) {
    const actions = el('div', 'saved-links-actions');
    const open = openLink(link, hint);
    if (open.href) open.setAttribute('aria-label', `Open ${linkName(link)}`);
    const off = button('Unlink', async () => {
      off.disabled = true;
      const reply = await send('DELETE', path(row.item, `/links/${encodeURIComponent(link.id)}`));
      if (reply.ok) {
        done(row, reply, 'title', 'Unlinked. The link is still in Saved.');
        return;
      }
      off.disabled = false;
      say(
        row.message,
        failureText(reply.code, 'Ori couldn’t confirm that. Try again: it is only unlinked once.'),
        true
      );
    });
    off.setAttribute('aria-label', `Unlink ${linkName(link)}`);
    actions.append(open, off, ...more);
    return actions;
  }

  // ---- changing a card ----

  function showEdit(row) {
    const name = el('input');
    const area = el('input');
    const reason = el('textarea');
    reason.rows = 3;
    let { revision } = row.item;
    rowForm(row, {
      heading: row.item.name,
      controls: [
        field('Name', name, row.item.name),
        field('Area', area, row.item.area, true),
        field('Reason', reason, row.item.note, true)
      ],
      label: 'Save changes',
      focus: name,
      cancel: cancel(row, 'edit'),
      async submit() {
        if (!name.value.trim()) return 'A place needs a name.';
        const long = tooLong({ title: name.value, area: area.value, note: reason.value }, LABELS);
        if (long) return long;
        const reply = await send('PATCH', path(row.item), {
          name: name.value,
          area: area.value,
          note: reason.value,
          revision
        });
        if (reply.ok) {
          done(row, reply, 'edit');
          return '';
        }
        if (reply.code === 'changed') {
          ({ revision } = reply.place);
          library.put(reply);
          await library.reload(); // it may name links this window has not seen
          return `This was changed in another window. It is now ${quoted(reply.place)} with the reason “${reply.place.note}”. Save changes again to replace them, or Cancel to keep them.`;
        }
        return failureText(
          reply.code,
          'Ori couldn’t confirm the change. What you typed is still here. Try again.'
        );
      }
    });
  }

  function showCollect(row) {
    const name = el('input');
    name.setAttribute('list', 'savedLinksCollections');
    name.autocomplete = 'off';
    rowForm(row, {
      heading: row.item.name,
      controls: [field('Collection', name)],
      label: 'Add',
      focus: name,
      cancel: cancel(row, 'collect'),
      async submit() {
        if (!name.value.trim()) return 'Type a collection name first.';
        const long = tooLong({ collection: name.value });
        if (long) return long;
        const reply = await send('POST', path(row.item, '/collections'), { name: name.value });
        if (reply.ok) {
          done(row, reply, 'collect');
          return '';
        }
        if (reply.code === 'limit') {
          return 'This place is already in as many collections as Ori allows.';
        }
        return failureText(
          reply.code,
          'Ori couldn’t confirm that. Try again: adding it twice changes nothing.'
        );
      }
    });
  }

  function showDestination(row) {
    const url = el('input');
    url.inputMode = 'url';
    url.autocomplete = 'off';
    url.spellcheck = false;
    // What the card shows, so replacing anything else is refused.
    let expected = row.item.destinationLink?.id || '';
    rowForm(row, {
      heading: row.item.name,
      controls: [
        field('Google Maps link', url),
        el(
          'p',
          'saved-links-hint',
          expected
            ? 'Paste the link of this place. The one it has now stays in Saved.'
            : 'Paste the link of this place. Ori doesn’t open or read it.'
        )
      ],
      label: 'Save destination',
      focus: url,
      cancel: cancel(row, 'destination'),
      async submit() {
        const typed = url.value.trim();
        if (!typed) return 'Paste a link first.';
        const problem = linkProblem(typed);
        if (problem) return problem;
        const reply = await send('PUT', path(row.item, '/destination'), { url: typed, expected });
        if (reply.ok) {
          done(row, reply, 'destination', 'Destination saved. Ori didn’t open it.');
          return '';
        }
        if (reply.code === 'taken') return offerJoin(row, reply.place, typed, true);
        if (reply.code === 'changed') {
          if (!(await library.reload())) {
            return 'The destination was changed in another window, and Ori couldn’t load it. Nothing was saved. Try again.';
          }
          const now = placeNow(row.item.id)?.destinationLink;
          expected = now?.id || '';
          return `The destination was changed in another window. ${now ? `It is now ${now.url}` : 'There is none now'}. Save destination again to replace it, or Cancel to keep it.`;
        }
        return placeFailure(
          reply.code,
          'Ori couldn’t confirm the change. What you typed is still here. Try again.'
        );
      }
    });
  }

  function showAddLink(row) {
    const link = el('input');
    link.autocomplete = 'off';
    link.spellcheck = false;
    const found = el('ul', 'my-places-offers');
    found.setAttribute('aria-label', 'In Saved');
    const form = rowForm(row, {
      heading: row.item.name,
      controls: [field('Link, or words to find one in Saved', link), found],
      label: 'Add link',
      focus: link,
      cancel: cancel(row, 'post'),
      async submit() {
        const typed = link.value.trim();
        if (!typed) return 'Paste a link, or type a word to find one in Saved.';
        if (!browserHost(typed)) return 'Paste a full link, or choose one from the list.';
        return linkProblem(typed) || add({ url: typed }, typed);
      }
    });
    async function add(ref, url) {
      const reply = await send('POST', path(row.item, '/links'), ref);
      if (reply.ok) {
        done(row, reply, 'post', 'Added. In Saved it is as it was.');
        return '';
      }
      if (reply.code === 'taken') return offerJoin(row, reply.place, url, false);
      if (reply.code === 'limit') {
        return 'This place has as many links as Ori allows, or Saved is full. Nothing was added.';
      }
      return failureText(
        reply.code,
        'Ori couldn’t confirm that. Try again: adding it twice changes nothing.'
      );
    }
    const search = () => {
      const typed = link.value.trim();
      const here = new Set(linksOf(row.item).map(other => other.id));
      const near =
        typed && !browserHost(typed)
          ? library.links().filter(item => !here.has(item.id) && matchesSaved(item, typed))
          : [];
      found.replaceChildren(
        ...near.slice(0, OFFERS).map(item => {
          const line = el('li');
          line.append(
            button(
              `Add “${linkName(item)}”`,
              () => form.run(() => add({ link_id: item.id }, item.url)),
              'secondary'
            ),
            literal('span', 'saved-links-hint', item.host)
          );
          return line;
        })
      );
    };
    link.addEventListener('input', search);
  }

  // The link is on another place. One destination is one place, so Ori offers
  // to make the two one, showing both and what the one will keep.
  // `toCard` goes to the place's card first when the press was somewhere else.
  async function offerJoin(row, taken, url, asDestination, toCard) {
    if (!(await library.reload())) {
      return `${quoted(taken)} already has this link. Nothing was saved. Try again.`;
    }
    const link = library.links().find(item => item.url === url);
    const keep = placeNow(row.item.id);
    const other = placeNow(taken.id);
    if (!link || !keep || !other) {
      return 'This changed in another window. Nothing was saved. Try again.';
    }
    if (toCard) row = toCard();
    showJoin(row, keep, other, asDestination ? link.id : keep.destination || other.destination);
    return '';
  }

  function showJoin(row, keep, other, destinationId) {
    const draft = joinedPlace(keep, other, destinationId);
    const name = el('input');
    const area = el('input');
    const reason = el('textarea');
    reason.rows = 3;
    const facts = el('div', 'my-places-link');
    const drawFacts = () => {
      const kept = joinedPlace(keep, other, destinationId);
      const line = (label, text) => {
        const node = el('p', 'saved-links-hint');
        node.append(el('strong', '', `${label}: `), literal('span', '', text));
        return node;
      };
      const before = place => line(quoted(place), place.note || 'no reason');
      facts.replaceChildren(
        el('p', 'cockpit-capture-label', 'The two now'),
        before(keep),
        before(other),
        el('p', 'cockpit-capture-label', 'The one place also keeps'),
        line('Destination', kept.destination ? kept.destination.url : 'none'),
        line('Saved links', kept.links.map(linkName).join(', ') || 'none'),
        line('Collections', kept.collections.join(', ') || 'none'),
        line('Marks', kept.marks.join(', ') || 'none')
      );
    };
    drawFacts();
    rowForm(row, {
      heading: 'Make them one place?',
      controls: [
        literal(
          'p',
          'saved-links-hint',
          `${quoted(other)} already has this link, and one destination is one place. Nothing has changed yet. Joining can’t be undone. Cancel keeps both as they are.`
        ),
        facts,
        field('Name', name, draft.name),
        field('Area', area, draft.area, true),
        field('Reason', reason, draft.note, true)
      ],
      label: 'Make them one place',
      focus: name,
      cancel: cancel(row, 'destination'),
      async submit() {
        if (!name.value.trim()) return 'A place needs a name.';
        const long = tooLong({ title: name.value, area: area.value, note: reason.value }, LABELS);
        if (long) return long;
        const reply = await send('POST', path(keep, '/join'), {
          name: name.value,
          area: area.value,
          note: reason.value,
          revision: keep.revision,
          keep_destination: keep.destination,
          other: other.id,
          other_revision: other.revision,
          other_destination: other.destination,
          destination: destinationId
        });
        if (reply.ok) {
          library.dropPlace(other.id);
          done(row, reply, 'title', 'They are one place now.');
          return '';
        }
        if (reply.code === 'taken') {
          return `${quoted(reply.place)} has this link too. Nothing was changed. Unlink it there first.`;
        }
        if (reply.code === 'limit') {
          return 'Together they have more collections or links than one place can have. Nothing was changed.';
        }
        const refused = reply.code === 'invalid' || reply.code === 'owner_unavailable';
        if (!refused && (await library.reload())) {
          const [mine, theirs] = [placeNow(keep.id), placeNow(other.id)];
          if (!mine || !theirs) {
            return 'One of these places is no longer in My Places. Cancel to see what is there now.';
          }
          // The two shown here stay, so pressing again is refused again.
          if (
            mine.destination !== keep.destination ||
            theirs.destination !== other.destination ||
            (destinationId &&
              !has(mine, { id: destinationId }) &&
              !has(theirs, { id: destinationId }))
          ) {
            return 'A destination was changed in another window. Nothing was joined. Cancel to see it.';
          }
          keep = mine;
          other = theirs;
          drawFacts();
          if (reply.code === 'changed') {
            return 'One of them was changed in another window. Both are shown above as they are now. Check what you typed, then press again.';
          }
        }
        return failureText(
          reply.code,
          'Ori couldn’t confirm that. Try again: it is only done once.'
        );
      }
    });
  }

  function showRemove(row) {
    rowForm(row, {
      heading: row.item.name,
      controls: [
        el(
          'p',
          'saved-links-hint',
          `Remove this place? ${linksOf(row.item).length ? 'Its links stay in Saved. ' : ''}Its reason, marks and place in collections go with it. This can’t be undone.`
        )
      ],
      label: 'Remove',
      cancel: cancel(row, 'remove'),
      async submit() {
        const focus = shelf.focusBeside(row);
        const reply = await send('DELETE', path(row.item));
        if (!reply.ok && reply.code !== 'place_not_found') {
          return failureText(reply.code, 'Ori couldn’t confirm the removal. Try again.');
        }
        row.busy = false;
        library.dropPlace(row.item.id);
        say(shelf.status, 'Removed from My Places. Its links are still in Saved.');
        focus();
        return '';
      }
    });
  }

  // ---- a new place ----

  /**
   * The form for a place, by hand or for a link in Saved. For a link it also
   * offers the places the person already has, each its own press.
   */
  function placeForm(row, { link = null, heading, cancel: back }) {
    const id = crypto.randomUUID(); // one draft is one place, however often sent
    const role = el('select');
    const url = el('input');
    const name = el('input');
    const area = el('input');
    const reason = el('textarea');
    const collection = el('input');
    const offers = el('ul', 'my-places-offers');
    const hint = el('p', 'saved-links-hint', SUGGESTED);
    url.inputMode = 'url';
    url.spellcheck = false;
    reason.rows = 2;
    [url, name, area, collection].forEach(input => (input.autocomplete = 'off'));
    collection.setAttribute('list', 'savedLinksCollections');
    offers.setAttribute('aria-label', 'Places you already have');
    hint.hidden = true;
    hint.setAttribute('role', 'status');
    role.append(
      new Option('A post about the place', 'post'),
      new Option('The place’s own link', 'destination')
    );
    const urlField = field('Google Maps link', url, '', true);
    const suggestion = nameSuggestion(name, hint);
    const own = () => role.value === 'destination';

    const form = rowForm(row, {
      heading,
      controls: [
        ...(link
          ? [field('This link is', role, isMapsLink(link.url) ? 'destination' : 'post')]
          : []),
        urlField,
        field('Place name', name),
        hint,
        offers,
        field('Area', area, '', true),
        field('Reason', reason, '', true),
        field('Collection', collection, '', true)
      ],
      label: 'Save place',
      focus: link ? name : url,
      cancel: back,
      async submit() {
        const typed = own() ? '' : url.value.trim();
        if (!name.value.trim()) return 'Type the place’s name first.';
        const problem =
          tooLong(
            {
              title: name.value,
              area: area.value,
              note: reason.value,
              collection: collection.value
            },
            LABELS
          ) ||
          (typed && linkProblem(typed));
        if (problem) return problem;
        const leadsThere = link && own();
        const draft = {
          id,
          name: name.value,
          area: area.value,
          note: reason.value,
          collection: collection.value,
          destination: leadsThere ? { link_id: link.id } : { url: typed },
          post: link && !leadsThere ? { link_id: link.id } : {}
        };
        const reply = await send('POST', PLACES, draft);
        if (reply.ok && !reply.created && !holdsDraft(reply, draft)) {
          library.put(reply);
          return savedEarlier(reply.place);
        }
        if (reply.ok) {
          back();
          library.put(reply);
          library.showPlace(
            reply.place.id,
            reply.created
              ? 'Saved. Ori didn’t open or read any link.'
              : 'This place was already saved. Check that it says what you want.'
          );
          return '';
        }
        if (reply.code === 'taken') {
          await library.reload();
          drawOffers();
          return `${quoted(reply.place)} already has this link. Nothing was saved. ${offers.children.length ? 'Choose it from the list, or use another link.' : 'Unlink it there first, or use another link.'}`;
        }
        return placeFailure(
          reply.code,
          'Ori couldn’t confirm the save. What you typed is still here. Try again: this place is only kept once.'
        );
      }
    });

    async function addTo(place) {
      const [method, rest, body] = own()
        ? ['PUT', '/destination', { link_id: link.id, expected: '' }]
        : ['POST', '/links', { link_id: link.id }];
      const reply = await send(method, path(place, rest), body);
      if (reply.ok) {
        back();
        library.put(reply);
        library.showPlace(place.id, 'Added. Nothing else on this place changed.');
        return '';
      }
      if (reply.code === 'taken') {
        if (shelf.rows.get(place.id)?.busy) {
          return `${quoted(reply.place)} already has this link. Nothing was added. To make them one place, first finish what you are typing on ${quoted(place)} in My Places.`;
        }
        return offerJoin({ item: place }, reply.place, link.url, own(), () => {
          back();
          library.showPlace(place.id, '');
          return shelf.rows.get(place.id);
        });
      }
      if (reply.code === 'changed' || reply.code === 'place_not_found') {
        await library.reload();
        drawOffers();
        return 'This place was changed or removed in another window. Nothing was added.';
      }
      if (reply.code === 'limit') return 'This place has as many links as Ori allows.';
      return failureText(
        reply.code,
        'Ori couldn’t confirm that. Try again: adding it twice changes nothing.'
      );
    }

    const WHY = { link: 'Has this same link', name: 'Has the same name', part: '' };
    function drawOffers() {
      const near = offersFor(library.places() || [], {
        name: name.value,
        url: own() ? '' : url.value.trim(),
        link,
        own: own()
      });
      offers.replaceChildren(
        ...near.map(({ place, why }) => {
          const line = el('li');
          const press = link
            ? button(`Add to ${quoted(place)}`, () => form.run(() => addTo(place)), 'secondary')
            : button(`Show ${quoted(place)}`, () => library.showPlace(place.id, ''), 'secondary');
          line.append(press, el('span', 'saved-links-hint', WHY[why]));
          return line;
        })
      );
      if (link && near.length) {
        offers.append(
          el('li', 'saved-links-hint', 'Adds this link only. What you typed here is left out.')
        );
      }
    }
    const follow = () => {
      suggestion.follow(own() ? link.url : url.value);
      drawOffers();
    };
    name.addEventListener('input', drawOffers);
    url.addEventListener('input', follow);
    role.addEventListener('change', () => {
      urlField.hidden = own();
      follow();
    });
    urlField.hidden = own();
    // A name the person already gave their own Maps link is theirs.
    if (own() && link.title) name.value = link.title;
    follow();
    offering.set(offers, drawOffers);
  }

  const adding = { node: pane.querySelector('[data-add-place]'), busy: false, item: null };
  const addButton = pane.querySelector('[data-add-place-button]');
  function startPlace() {
    if (adding.busy) {
      adding.node.querySelector('input')?.focus();
      return;
    }
    placeForm(adding, {
      heading: 'Add a place',
      cancel() {
        adding.busy = false;
        adding.node.replaceChildren();
        addButton.focus({ preventScroll: true });
      }
    });
  }
  addButton.addEventListener('click', startPlace);

  return { shelf, placeForm, refresh };
}
