// Pick a place, in My Places: one place at random from an area, a collection
// or all of them, for a free afternoon. The pick is made here from what the
// dialog has loaded. It makes no request, and nothing about it is kept: the
// last place shown is remembered only while the dialog is open, so that Try
// another can leave it out. Ori knows only the Visited mark, so nothing here
// says where the person has been, or what is open or near.
//
// Going there is the person's own press, which hands one address to a new tab.
// Only Mark visited and its Undo change anything.

import { isMapsLink } from './maps-links.js';
import {
  PLACES,
  address,
  button,
  collectionsIn,
  el,
  failureText,
  fold,
  handoff,
  hintLine,
  linkName,
  literal,
  openLink,
  say,
  send
} from './saved-links-parts.js';

const ALL = { kind: 'all', key: '', name: '' };
const valueOf = set => `${set.kind}:${set.key}`;

/**
 * What a pick can be made from: each area as it was typed, once whatever its
 * letter case, and each collection that has a place in it.
 */
export function setsOf(places) {
  const areas = new Map();
  for (const { area } of places) {
    const key = fold(area);
    if (key && !areas.has(key)) areas.set(key, { kind: 'area', key, name: area });
  }
  return {
    areas: [...areas.values()].sort((a, b) => a.name.localeCompare(b.name)),
    collections: collectionsIn(places).map(({ id, name }) => ({
      kind: 'collection',
      key: id,
      name
    }))
  };
}

export function inSet(place, { kind, key }) {
  if (kind === 'area') return fold(place.area) === key;
  if (kind === 'collection') return place.collections.some(c => c.id === key);
  return true;
}

/** The places that can come up: in the set, and not marked Visited. */
export const openIn = (places, set) => places.filter(place => inSet(place, set) && !place.visited);

/**
 * One of them, each as likely as the next. The last one shown comes up again
 * only when there is no other.
 */
export function pickFrom(open, last = '', random = Math.random) {
  const others = open.filter(place => place.id !== last);
  const from = others.length ? others : open;
  return from[Math.floor(random() * from.length)] || null;
}

// A name in a sentence keeps its own direction, so it cannot reorder the rest.
const quoted = name => literal('span', '', `“${name}”`);
const within = set =>
  set.kind === 'all' ? ['in My Places'] : [`in the ${set.kind} `, quoted(set.name)];
const whyOf = (count, set) => [
  `Picked at random from the ${count === 1 ? 'one place' : `${count.toLocaleString('en')} places`} `,
  ...within(set),
  ' not marked Visited.'
];

const pathOf = (id, rest) => `${PLACES}/${encodeURIComponent(id)}${rest}`;

// A press with, beside it, what it hands over and to whom.
function beside(press, hint) {
  const line = el('div', 'saved-links-actions');
  line.append(press, hint);
  return line;
}

// The ways to go: where the destination leads, and directions to the place by
// its name. Without a destination there is only a search, which settles nothing.
function waysTo(place) {
  const link = place.destinationLink;
  const words = place.area ? 'only this name and area' : 'only this name';
  const block = el('div', 'my-places-link');
  block.append(el('p', 'cockpit-capture-label', 'Destination'));
  if (!link) {
    const about = hintLine(
      `Opens Google Maps in your browser and sends it ${words}. What it finds may be another place, and nothing is added here.`
    );
    const search = handoff('Search Google Maps', pathOf(place.id, '/search'), about);
    block.append(el('p', 'saved-links-hint', 'None yet.'), beside(search, about));
    return block;
  }
  const opens = hintLine(
    `Hands this link to your browser, which goes to ${link.host}. The site may ask you to sign in.`
  );
  const label = isMapsLink(link.url) ? 'Open in Google Maps' : `Open ${link.host}`;
  const open = openLink(link, opens, label);
  const about = hintLine(
    `Opens Google Maps in your browser and sends it ${words}. Google Maps finds the place by those words, so check that it is the right one, and decides where the route starts.`
  );
  const directions = handoff('Directions', pathOf(place.id, '/directions'), about);
  block.append(address(link), open.href ? beside(open, opens) : open, beside(directions, about));
  return block;
}

function postsOf(place) {
  const posts = el('div', 'my-places-link');
  const hint = hintLine('Open hands the link to your browser. The site may ask you to sign in.');
  posts.append(el('p', 'cockpit-capture-label', 'Found in'));
  let opens = false;
  place.postLinks.forEach(link => {
    const open = openLink(link, hint);
    if (open.href) {
      open.setAttribute('aria-label', `Open ${linkName(link)}`);
      opens = true;
    }
    if (link.title) posts.append(literal('p', 'saved-links-note', link.title));
    const line = el('div', 'saved-links-actions');
    line.append(open);
    posts.append(address(link), line);
  });
  if (opens) posts.append(hint);
  return posts;
}

/**
 * `library` is what my-places.js was given: places() is null before the first
 * load. `title` is the dialog's, for focus when nothing here is left to have it.
 */
export function createPick(pane, library, title) {
  const section = pane.querySelector('[data-pick]');
  const from = el('select', 'modern-input');
  const label = el('label', 'my-places-pick-from');
  label.append(el('span', 'cockpit-capture-label', 'Pick from'), from);
  const go = button('Pick a place', () => pick(true), 'secondary');
  const row = el('div', 'saved-links-filters');
  row.append(label, go);

  // Try another stays where it is, and keeps focus, while the place changes.
  const why = el('p', 'saved-links-hint');
  why.id = 'myPlacesPickWhy';
  why.tabIndex = -1;
  const another = button('Try another', () => pick(false), 'secondary');
  const top = el('div', 'my-places-pick-top');
  top.append(why, another);
  const message = el('p', 'cockpit-capture-status');
  const body = el('div', 'my-places-pick-place');
  const card = el('div', 'saved-links-existing my-places-pick-card');
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', 'Picked place');
  card.append(top, message, body);
  // Always on the page, so that what is put in it is read out.
  const heard = el('p', 'visually-hidden');
  heard.setAttribute('role', 'status');
  section.append(row, card, heard);

  let sets = [ALL];
  let offered = '';
  let shown = null; // { set } when nothing could come up, or { set, id, name, count }
  let last = '';
  let drawn = '';
  let redrawn = -Infinity;
  let waiting = false; // for the answer to Mark visited or Undo

  const chosen = () => sets.find(set => valueOf(set) === from.value) || ALL;

  function tell(problem, ...parts) {
    (problem ? body : top).after(message); // near the press it answers
    message.dataset.kind = problem ? 'error' : '';
    message.replaceChildren(...parts);
    say(heard, message.textContent);
  }

  function drawSets(places) {
    const { areas, collections } = setsOf(places);
    sets = [ALL, ...areas, ...collections];
    const now = JSON.stringify(sets);
    if (now === offered) return; // a list someone has open stays as it is
    offered = now;
    const before = from.value;
    const group = (name, list) => {
      const node = el('optgroup');
      node.label = name;
      node.append(...list.map(set => new Option(set.name, valueOf(set))));
      return node;
    };
    from.replaceChildren(
      new Option('All of My Places', valueOf(ALL)),
      ...(areas.length ? [group('Areas', areas)] : []),
      ...(collections.length ? [group('Collections', collections)] : [])
    );
    from.value = valueOf(sets.find(set => valueOf(set) === before) || ALL);
  }

  // What to show, from the place as it is now. It can have been edited, marked,
  // joined or removed on its card or in another window since it came up.
  function view(places) {
    if (!shown) return null;
    const place = shown.id && places.find(other => other.id === shown.id);
    if (place) shown.name = place.name; // to name it by, should it go
    if (place && !place.visited) {
      return { kind: 'place', place, shown, left: !inSet(place, shown.set) };
    }
    const set = chosen();
    const open = openIn(places, set).length;
    if (!shown.id && open) return null; // one can come up again
    return {
      kind: place ? 'visited' : shown.id ? 'gone' : 'none',
      name: place ? place.name : shown.name,
      open,
      set,
      every: !open && places.some(other => inSet(other, set)),
      wider: !open && openIn(places, ALL).length > 0
    };
  }

  function draw() {
    const now = view(library.places() || []);
    if (!now) shown = null;
    const text = JSON.stringify(now);
    if (text === drawn) return;
    drawn = text;
    redrawn = performance.now();
    const focused = card.contains(document.activeElement);
    message.replaceChildren();
    say(heard, '');
    card.hidden = !now;
    body.replaceChildren();
    if (now?.kind === 'place') drawPlace(now);
    else if (now) drawRest(now);
    // What had focus in here may have gone with the redraw.
    const { activeElement } = document;
    if (focused && (card.hidden || another.hidden || !card.contains(activeElement))) focusShown();
  }

  function drawPlace({ place, left }) {
    why.replaceChildren(
      ...whyOf(shown.count, shown.set),
      ...(left ? [' It is no longer ', ...within(shown.set), '.'] : [])
    );
    another.hidden = false;
    const name = literal('h3', 'saved-links-title', place.name);
    name.tabIndex = -1;
    name.setAttribute('aria-describedby', why.id);
    body.append(name);
    if (place.area) body.append(literal('p', 'saved-links-hint', place.area));
    if (place.note) body.append(literal('p', 'saved-links-note', place.note));
    body.append(waysTo(place));
    if (place.postLinks.length) body.append(postsOf(place));
    body.append(markButton('Mark visited', true));
  }

  function markButton(text, on) {
    const node = button(
      text,
      event => {
        if (event.detail < 2) void setVisited(on, node);
      },
      'secondary'
    );
    node.addEventListener('keydown', event => event.repeat && event.preventDefault());
    return node;
  }

  // Sets the Visited mark of the place shown, and nothing else. What was put
  // back or taken out is then drawn from the reply, like any other change.
  async function setVisited(on, press) {
    if (waiting) return;
    const turn = shown;
    // Held, not disabled: a disabled button loses focus, and Escape with it.
    waiting = true;
    from.disabled = true;
    const held = [go, another, press];
    held.forEach(node => node.setAttribute('aria-disabled', 'true'));
    const reply = await send('PUT', pathOf(turn.id, '/marks/visited'), { on });
    if (reply.ok) library.put(reply);
    const gone = reply.code === 'place_not_found' && (await library.reload());
    waiting = false;
    from.disabled = false;
    held.forEach(node => node.removeAttribute('aria-disabled'));
    // Focus stays with someone who has gone on to something else.
    const { activeElement } = document;
    const free = activeElement === press || activeElement?.contains(section);
    if (shown !== turn) {
      if (free && section.hidden) title.focus({ preventScroll: true });
      return;
    }
    if (reply.ok || gone) {
      if (free) focusShown();
      return;
    }
    const unsure = 'Ori couldn’t confirm that. Try again: nothing else changes.';
    tell(true, failureText(reply.code, unsure));
    if (free) press.focus({ preventScroll: true });
  }

  // The place that came up can’t be suggested any more, or none could be.
  function drawRest({ kind, name, open, set, every, wider }) {
    const parts = [];
    if (kind === 'visited') parts.push(quoted(name), ' is marked Visited, so it doesn’t come up. ');
    if (kind === 'gone') parts.push(quoted(name), ' was removed, or joined with another place. ');
    if (every) parts.push('Every place ', ...within(set), ' is marked Visited.');
    why.replaceChildren(...parts);
    another.hidden = !open;
    if (kind === 'visited') body.append(markButton('Undo', false));
    if (wider) {
      const all = () => {
        if (waiting) return;
        from.value = valueOf(ALL);
        pick(true);
      };
      body.append(button('Pick from all of My Places', all, 'secondary'));
    } else if (every) {
      body.append(
        el('p', 'saved-links-hint', 'To have one come up again, turn off Visited on its card.')
      );
    }
  }

  function focusShown() {
    if (card.hidden) {
      (section.hidden ? title : go).focus({ preventScroll: true });
      return;
    }
    (body.querySelector('h3') || why).focus({ preventScroll: true });
    card.scrollIntoView({ block: 'nearest' });
  }

  // `arrive` takes focus to the place, which is then read out with why.
  function pick(arrive) {
    if (waiting) return;
    const set = chosen();
    const open = openIn(library.places() || [], set);
    const place = pickFrom(open, last);
    const again = place && shown?.id === place.id;
    shown = place ? { set, id: place.id, name: place.name, count: open.length } : { set };
    if (place) last = place.id;
    draw();
    message.replaceChildren();
    if (again) {
      const only = 'There is no other one to try. This is the only place ';
      tell(false, only, ...within(set), ' not marked Visited.');
    }
    if (arrive || !place) focusShown();
    else if (!again) {
      say(heard, [place.name, place.area, why.textContent].filter(Boolean).join('. '));
    }
  }

  /** Follows what is loaded now. */
  function refresh() {
    const places = library.places() || [];
    const focused = section.contains(document.activeElement);
    drawSets(places);
    section.hidden = places.length === 0;
    if (section.hidden) shown = null;
    draw();
    if (focused && section.hidden) title.focus({ preventScroll: true });
  }

  /** Forgets what came up. The dialog calls it when it closes. */
  function leave() {
    shown = null;
    last = '';
    draw();
  }

  // A redraw moves what is below it. The second click of a double click would
  // land on something the person did not aim at, such as a link that opens, or
  // take focus from what the first one showed. On Try another it would pick
  // again, and of two places bring the first one straight back.
  const settle = event => {
    if (event.detail < 2 || performance.now() - redrawn > 500) return;
    event.preventDefault();
    event.stopPropagation();
  };
  pane.addEventListener('mousedown', settle, true);
  pane.addEventListener('click', settle, true);
  from.addEventListener('change', () => {
    shown = null;
    draw();
  });
  refresh();
  return { refresh, leave };
}
