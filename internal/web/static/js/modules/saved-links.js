// Save to Ori, Saved and My Places, on Home. Links and places live in Ori's own
// records. This module never contacts a saved address, puts no saved value in
// browser storage or a query string, and writes every saved value as text.
// Search runs over the loaded list, here in the page. A press on Fill in details
// asks the server to read one link: see saved-links-details.js. Find pictures on
// the board does that for the saves on screen, one at a time, once the person has
// seen which: see saved-links-picture-run.js. A press on See what's there asks it
// to read one page of the person's own, and the feed that page names: see
// saved-links-pages.js. Bringing in likes reads a file the person chooses, here
// in the page, and contacts no site: see saved-links-likes.js. The one thing kept
// in the browser is the word list or board: see saved-links-board.js.

import {
  LINKS,
  PLACES,
  REFUSED,
  address,
  browserHost,
  button,
  canOpen,
  chips,
  collectionsIn,
  createShelf,
  el,
  failureText,
  field,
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
  steadyButton,
  tooLong
} from './saved-links-parts.js';
import {
  createReader,
  draftDetails,
  editLink,
  findings,
  linkPath,
  nameSuggestion,
  readButton,
  reading
} from './saved-links-details.js';
import { keepView, keptView } from './saved-links-board.js';
import {
  coverOf,
  hasPicture,
  nothingFound,
  offerFound,
  pictureHint,
  pictureIn,
  showAgain,
  takeOffPicture
} from './saved-links-pictures.js';
import { createPictureRun } from './saved-links-picture-run.js';
import { createMarkFilter, markName } from './saved-links-marks.js';
import { createPages } from './saved-links-pages.js';
import { createLikes } from './saved-links-likes.js';
import { createMyPlaces, holdsDraft, placeFailure, savedEarlier } from './my-places.js';

const NO_LINK = 'Paste a link first.';
const TITLES = { save: 'Save to Ori', library: 'Saved', places: 'My Places' };

/** Puts a changed record in its place, or first when it is new. */
export function upsert(list, record) {
  return list.some(old => old.id === record.id)
    ? list.map(old => (old.id === record.id ? record : old))
    : [record, ...list];
}

/**
 * The order Saved is shown in: pinned first, then newest first. What is loaded
 * stays newest first, so a save whose pin is taken off is back in its place.
 */
export function pinnedFirst(links) {
  return [...links.filter(link => link.pinned), ...links.filter(link => !link.pinned)];
}

/**
 * Each link with the places it is on, and each place with its links. A pin, a
 * picture and a mark are for Saved only, so a place's links do not carry them.
 */
export function joinRecords(items, places) {
  const byId = new Map(
    items.map(item => [
      item.id,
      { ...item, pinned: undefined, picture: undefined, mark: undefined, liked_at: undefined }
    ])
  );
  const on = new Map();
  for (const place of places) {
    for (const id of [place.destination, ...place.posts]) {
      if (!byId.has(id)) continue;
      const { name, area } = place;
      const entry = { id: place.id, name, area, destination: place.destination === id };
      on.set(id, [...(on.get(id) || []), entry]);
    }
  }
  return {
    links: items.map(item => ({ ...item, places: on.get(item.id) || [] })),
    places: places.map(place => ({
      ...place,
      destinationLink: byId.get(place.destination) || null,
      postLinks: place.posts.map(id => byId.get(id)).filter(Boolean)
    }))
  };
}

function bindSavedLinks(modal) {
  document.body.append(modal);
  const find = selector => modal.querySelector(selector);
  const pane = name => find(`.modal-body[data-pane="${name}"]`);
  const form = find('#savedLinksForm');
  const fields = {
    url: find('#savedLinksUrl'),
    title: find('#savedLinksName'),
    area: find('#savedLinksArea'),
    note: find('#savedLinksNote'),
    collection: find('#savedLinksCollection')
  };
  const isPlace = find('#savedLinksPlace');
  const status = find('#savedLinksStatus');
  const title = find('#savedLinksTitle');

  let items = null; // null until the first load succeeds
  let places = [];
  let pages = []; // the pages of theirs that something was kept from
  let joined = null;
  let loads = 0;
  let saving = false;
  let existing = null; // { item } or { place } that already has the typed link
  let opener = null;

  // ---- what is loaded ----

  const view = () => {
    if (!items) return null;
    if (!joined) {
      joined = joinRecords(items, places);
      joined.saved = pinnedFirst(joined.links);
    }
    return joined;
  };

  function render(failed) {
    joined = null;
    const all = view() || { links: [], places: [] };
    find('#savedLinksCollections').replaceChildren(
      ...collectionsIn([...all.links, ...all.places]).map(c => new Option(c.name))
    );
    find('[data-places-empty-hint]').textContent = all.links.length
      ? 'Add one by its name, or choose Add to a place on a link in Saved.'
      : 'Add one by its name. A Google Maps link is optional.';
    shelves.forEach(shelf => shelf.render(failed));
    mine.refresh();
    posted.refresh(failed === false); // else it is what was loaded before, and a change here
    liked.refresh(failed);
    fitWidth();
  }

  // Says whether what is shown is now what Ori has.
  async function load() {
    const turn = ++loads;
    const loading = 'Loading…';
    if (!items) shelves.forEach(shelf => say(shelf.status, loading));
    const reply = await send('GET', LINKS);
    shelves.forEach(shelf => {
      if (shelf.status.textContent === loading) say(shelf.status, '');
    });
    if (turn !== loads) return false;
    if (reply.ok) ({ items, places, pages = [] } = reply);
    render(!reply.ok);
    return reply.ok;
  }

  // A confirmed change replaces what it names and outdates any load under way.
  function put(reply) {
    loads++;
    if (items) {
      [reply.item, ...(reply.links || [])]
        .filter(Boolean)
        .forEach(item => (items = upsert(items, item)));
      if (reply.place) places = upsert(places, reply.place);
    }
    render();
  }

  // Everything, as the server just answered with it. An import says nothing of
  // pages, because it changes none.
  function replace(reply) {
    loads++;
    ({ items, places, pages = pages } = reply);
    render(false);
  }

  function dropLink(id) {
    loads++;
    items = items && items.filter(item => item.id !== id);
    places = places.map(place => ({
      ...place,
      destination: place.destination === id ? '' : place.destination,
      posts: place.posts.filter(post => post !== id)
    }));
    render();
  }

  function dropPlace(id) {
    loads++;
    places = places.filter(place => place.id !== id);
    render();
  }

  const reader = createReader();
  const marks = createMarkFilter(find('[data-marks]'), () => saved.refilter());
  const saved = createShelf(pane('library'), {
    narrow: marks,
    itemClass: 'saved-links-row',
    all: () => view()?.saved,
    matches: matchesSaved,
    show: showItem,
    count: n => (n === 1 ? '1 save matches.' : `${n} saves match.`),
    title,
    drew() {
      run.drew();
      // It stays while it is at work, so that Stop is there under any search.
      runBar.hidden = !saved.drawn().length && !runBar.hasAttribute('data-active');
    }
  });
  const mine = createMyPlaces(
    pane('places'),
    {
      links: () => view()?.links || [],
      places: () => view()?.places,
      put,
      replace,
      dropPlace,
      reload: load,
      showPlace: (id, text) => mine.shelf.reveal(id, text, showPane('places'))
    },
    title,
    reader
  );
  const shelves = [saved, mine.shelf];
  // What was just kept is shown among the saves, unless the person has gone
  // elsewhere meanwhile.
  function kept(item, text, inHand) {
    if (inHand) void saved.reveal(item.id, text, undefined, true);
    else say(saved.status, text);
  }
  const posted = createPages(find('[data-posted]'), {
    reader,
    items: () => items,
    pages: () => pages,
    load,
    replace,
    dropPage(id) {
      loads++;
      pages = pages.filter(page => page.id !== id);
      render();
    },
    kept
  });
  const liked = createLikes(find('[data-likes]'), {
    bar: posted.bar,
    items: () => items,
    load,
    replace,
    kept
  });

  const runBar = find('[data-run]');
  const run = createPictureRun(runBar, {
    reader,
    drawn: saved.drawn,
    row: id => saved.rows.get(id),
    current: id => items?.find(item => item.id === id),
    inUse(item) {
      const row = saved.rows.get(item.id);
      return Boolean(row?.busy || row?.reading);
    },
    put,
    redraw: drawCover
  });

  // ---- panes ----

  function showPane(name) {
    reader.stop();
    run.leave();
    modal
      .querySelectorAll('[data-pane]')
      .forEach(node => (node.hidden = node.dataset.pane !== name));
    modal
      .querySelectorAll('[data-pane-button]')
      .forEach(node => node.setAttribute('aria-pressed', String(node.dataset.paneButton === name)));
    title.textContent = TITLES[name];
    fitWidth();
    // Saving needs the list too, to suggest the collections already in use.
    return load();
  }

  function focusPane() {
    const coarse = window.matchMedia?.('(pointer: coarse)').matches;
    const open = [fields.url, saved.search, mine.shelf.search].find(node => node.offsetParent);
    // On a touch screen the keyboard would cover the dialog before it is read.
    (coarse || !open ? title : open).focus({ preventScroll: true });
  }

  function reveal(item, text) {
    if (items && !items.some(other => other.id === item.id)) items = [item, ...items];
    joined = null;
    return saved.reveal(item.id, text, showPane('library'));
  }

  // ---- List and Board ----

  // Both views are the same rows, laid out by the stylesheet. Changing the view
  // draws nothing again, so a form, a read under way, the search and how far
  // Show more went are all as they were.
  const library = pane('library');
  const onBoard = () => library.dataset.view === 'board';

  function setView(name) {
    // The list shows no picture to choose from. What was found waits on the board.
    if (name !== 'board') run.stop();
    library.dataset.view = name;
    library
      .querySelectorAll('[data-view-button]')
      .forEach(node => node.setAttribute('aria-pressed', String(node.dataset.viewButton === name)));
    fitWidth();
  }

  // Wide is for tiles. Every other pane, and an empty Saved, reads better narrow.
  function fitWidth() {
    modal.toggleAttribute('data-wide', !library.hidden && onBoard() && items?.length !== 0);
  }

  library.querySelectorAll('[data-view-button]').forEach(node =>
    node.addEventListener('click', () => {
      setView(node.dataset.viewButton);
      keepView(node.dataset.viewButton);
    })
  );
  setView(keptView() || 'list');

  // A tile is short until its More is pressed. Then it shows all a row shows.
  function openTile(row, open) {
    row.open = open;
    row.node.toggleAttribute('data-open', open);
    row.more.textContent = open ? 'Less' : 'More';
    row.more.setAttribute('aria-expanded', String(open));
  }

  // Escape leaves an open tile, and only then the dialog. A form that is open in
  // it stays for the dialog to put aside, as in the list.
  library.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || !onBoard()) return;
    const node = event.target.closest('.saved-links-row');
    const row = [...saved.rows.values()].find(other => other.node === node);
    if (!row?.open || row.busy) return;
    event.stopPropagation();
    openTile(row, false);
    row.more.focus();
  });

  // Opening a form, or leaving one, changes which found pictures are in sight.
  library.addEventListener('click', () => run.drew());

  // ---- one saved link ----

  function done(row, reply, focus) {
    put(reply);
    saved.settle(row, focus);
  }

  // A tile's cover: what a run found and is not kept yet, the kept picture, or
  // the drawing.
  function coverFor(row) {
    const found = run.foundFor(row.item);
    row.cover = found?.cover || coverOf(row.item, () => drawCover(row.item.id));
    row.found = found?.line || null;
    return [row.cover, row.found].filter(Boolean);
  }

  function drawCover(id) {
    const row = saved.rows.get(id);
    if (!row?.cover || row.busy) return; // its form has no cover, and draws one after
    const old = [row.cover, row.found].filter(Boolean);
    row.node.prepend(...coverFor(row));
    old.forEach(node => node.remove());
    if (row.off) row.off.hidden = !hasPicture(row.item);
  }

  function showItem(row, focus = '') {
    const { item } = row;
    row.busy = false;
    row.message = statusLine();
    const heading = literal('h3', 'saved-links-title', linkName(item));
    heading.tabIndex = -1;
    row.pinnedMark = el('p', 'saved-links-pinned', 'Pinned');
    row.pin = steadyButton('Pin', () => setPin(row), 'secondary');
    drawPin(row);
    row.more = button('', () => openTile(row, !row.open));
    row.more.classList.add('saved-links-more');

    const mark = el('p', 'saved-links-mark', markName(item));
    const parts = [...coverFor(row), heading, row.pinnedMark, mark, address(item)];
    if (item.note) parts.push(literal('p', 'saved-links-note', item.note));
    if (item.collections.length) {
      parts.push(
        chips(item.collections, async collection => {
          const reply = await send(
            'DELETE',
            linkPath(item, `/collections/${encodeURIComponent(collection.id)}`)
          );
          if (reply.ok) done(row, reply, 'title');
          else
            say(row.message, failureText(reply.code, 'That didn’t go through. Try again.'), true);
          return reply.ok;
        })
      );
    }
    if (item.places.length) parts.push(placesOf(item));

    const actions = el('div', 'saved-links-actions');
    const hint = openHint();
    actions.append(openLink(item, hint), row.pin, row.more);
    if (canOpen(item)) actions.append(hint);
    parts.push(actions);
    const details = readButton(node => fillIn(row, node));
    if (item.openable) {
      const about = pictureHint(item.host);
      details.setAttribute('aria-describedby', about.id);
      const line = el('div', 'saved-links-actions saved-links-tools');
      line.append(details, about);
      parts.push(line);
    }
    const change = el('div', 'saved-links-actions saved-links-tools');
    const edit = button('Edit', () => showEdit(row));
    const add = button('Add to collection', () => showAdd(row));
    const connect = button('Add to a place', () => showConnect(row));
    const remove = button('Remove', () => showRemove(row));
    change.append(edit, add);
    // A destination is already its place's own link.
    if (!item.places.some(place => place.destination)) change.append(connect);
    row.off = null;
    if (item.picture) {
      row.off = steadyButton('Take off the picture', () => takeOff(row));
      row.off.classList.add('saved-links-off');
      row.off.hidden = !hasPicture(item);
      change.append(row.off);
    }
    change.append(remove);
    row.node.replaceChildren(...parts, change, row.message);
    const target = { title: heading, details, edit, add, connect, remove }[focus];
    // A form begun in the list can end on the board, where its button is put away.
    openTile(row, row.open || (onBoard() && Boolean(target) && target !== heading));
    target?.focus({ preventScroll: focus !== 'title' });
  }

  async function takeOff(row) {
    const reply = await takeOffPicture(row.item);
    const busy = row.busy; // a form opened meanwhile keeps what was typed in it
    if (reply.ok && busy) put(reply);
    else if (reply.ok) done(row, reply, 'title');
    say(
      busy ? saved.status : row.message,
      reply.ok
        ? 'The picture is off, and Ori’s copy is gone.'
        : failureText(reply.code, 'Ori couldn’t confirm that. Try again: twice changes nothing.'),
      !reply.ok
    );
  }

  function drawPin(row) {
    row.pin.setAttribute('aria-pressed', String(row.item.pinned));
    row.pinnedMark.hidden = !row.item.pinned;
  }

  // Each press sets the pin to a value. A confirmed pin changes this row where
  // it stands instead of drawing it again, so a read of Fill in details that is
  // under way here keeps its button, and its answer.
  async function setPin(row) {
    const { id } = row.item;
    const on = !row.item.pinned;
    const reply = await send('PUT', linkPath(row.item, '/pin'), { on });
    const moved = saved.moving(row);
    const focusPin = () => row.pin.focus({ preventScroll: true });
    const back = on ? '' : 'The pin is off. The save is back in its place by date.';
    if (reply.ok) {
      row.item = { ...row.item, pinned: reply.item.pinned };
      drawPin(row);
      put(reply);
      moved(focusPin, back);
      return;
    }
    // It may have landed all the same, so show what Ori has now.
    const loaded = await load();
    const now = loaded && items.find(item => item.id === id);
    if (loaded && !now) {
      moved(focusPin, failureText('not_found'));
      return;
    }
    moved(focusPin, back);
    if (now?.pinned === on) return;
    say(
      row.message.isConnected ? row.message : saved.status, // a form may be open by now
      failureText(
        reply.code,
        loaded
          ? `Ori couldn’t confirm that. This save is ${on ? 'not pinned' : 'still pinned'}. Try again.`
          : 'Ori couldn’t confirm that. Try again: nothing else changes.'
      ),
      true
    );
  }

  // A pin moves its row at once, so the second press of a double click can land
  // on whatever is now under the pointer, even another save. It must not open or
  // change that, nor take the focus from what was pressed.
  let pressed = null;
  function onlyWherePressed(event) {
    if (event.detail > 1 && event.target !== pressed) {
      event.preventDefault();
      event.stopPropagation();
    } else {
      pressed = event.target;
    }
  }
  ['mousedown', 'click'].forEach(type => library.addEventListener(type, onlyWherePressed, true));

  function placesOf(item) {
    const list = el('ul', 'my-places-on');
    list.setAttribute('aria-label', 'My Places');
    item.places.forEach(place => {
      const line = el('li', 'saved-links-hint');
      const go = button('', () => mine.shelf.reveal(place.id, '', showPane('places')));
      go.append(literal('span', '', place.area ? `${place.name} · ${place.area}` : place.name));
      line.append(place.destination ? 'Destination of ' : 'On the place ', go);
      list.append(line);
    });
    // A closed tile names two of them, and says how many more there are.
    const rest = item.places.length - 2;
    if (rest > 0) list.append(el('li', 'saved-links-hint my-places-rest', `and ${rest} more`));
    return list;
  }

  const cancel = (row, focus) => () => saved.settle(row, focus);

  function showConnect(row) {
    mine.placeForm(row, {
      link: row.item,
      heading: linkName(row.item),
      cancel: cancel(row, 'connect')
    });
  }

  function showEdit(row, link = row.item, name = link.title) {
    editLink(row, { link, name, put, done, cancel: cancel(row, 'edit') });
  }

  // A row that was left, or drawn again because it changed, has no use for the
  // answer: its button is gone.
  async function fillIn(row, node) {
    const { item, message } = row;
    if (!run.claim(item.id)) {
      say(message, 'Find pictures is reading this save now.');
      return;
    }
    openTile(row, true); // the press stays in sight if the view is changed now
    say(message, reading(item.host));
    const mine = (row.reading = {});
    const reply = await reader.read(linkPath(item, '/details'), { picture: true });
    if (row.reading === mine) row.reading = null;
    say(message, ''); // also in a row that a search has hidden, which comes back
    if (!reply || !node.isConnected) return;
    const found = findings(reply, item.url);
    const picture = pictureIn(reply);
    if (picture.same && showAgain(item)) drawCover(item.id);
    const offered = offerFound(row, node, {
      link: item,
      found,
      picture,
      put,
      done,
      cancel: cancel(row, 'details'),
      edit: (link, name) => showEdit(row, link, name),
      kept: () => onBoard() || say(row.message, 'The picture is on its tile, on the board.')
    });
    if (offered) run.drew();
    else say(row.message, nothingFound(found, picture), !found.name && !picture.same);
  }

  function showAdd(row) {
    const name = el('input');
    name.setAttribute('list', 'savedLinksCollections');
    name.autocomplete = 'off';
    rowForm(row, {
      heading: linkName(row.item),
      controls: [field('Collection', name)],
      label: 'Add',
      focus: name,
      cancel: cancel(row, 'add'),
      async submit() {
        if (!name.value.trim()) return 'Type a collection name first.';
        const problem = tooLong({ collection: name.value });
        if (problem) return problem;
        const reply = await addTo(row.item, name.value);
        if (!reply.ok) return addFailure(reply.code);
        done(row, reply, 'add');
        return '';
      }
    });
  }

  function showRemove(row) {
    const names = row.item.places.map(place => `“${place.name}”`).join(', ');
    const stays = names
      ? ` ${names} ${row.item.places.length === 1 ? 'stays' : 'stay'} in My Places without this link.`
      : '';
    rowForm(row, {
      heading: linkName(row.item),
      controls: [
        literal(
          'p',
          'saved-links-hint',
          `Remove this from Saved?${stays} The page itself isn’t touched. This can’t be undone.`
        )
      ],
      label: 'Remove',
      cancel: cancel(row, 'remove'),
      async submit() {
        const focus = saved.focusBeside(row);
        const reply = await send('DELETE', linkPath(row.item));
        if (!reply.ok && reply.code !== 'not_found') {
          return failureText(reply.code, 'Ori couldn’t confirm the removal. Try again.');
        }
        row.busy = false;
        dropLink(row.item.id);
        say(saved.status, 'Removed from Saved.');
        focus();
        return '';
      }
    });
  }

  const addTo = (item, name) => send('POST', linkPath(item, '/collections'), { name });

  function addFailure(code) {
    if (code === 'limit') return 'This link is already in as many collections as Ori allows.';
    return failureText(
      code,
      'Ori couldn’t confirm that. Try again: adding it twice changes nothing.'
    );
  }

  // ---- saving ----

  let placeId = crypto.randomUUID(); // one draft is one place, however often sent
  const suggestion = nameSuggestion(fields.title, find('[data-suggested]'));
  const details = draftDetails({
    node: find('[data-details]'),
    reader,
    name: fields.title,
    suggestion,
    forPlace: () => isPlace.checked,
    source() {
      const url = fields.url.value.trim();
      const problem = url ? tooLong({ url }) || (browserHost(url) ? '' : REFUSED) : NO_LINK;
      return problem ? { problem } : { url, path: `${LINKS}/details`, body: { url } };
    }
  });

  function setExisting(found) {
    existing = found;
    find('[data-existing]').hidden = !found;
    if (!found) return;
    const { item, place } = found;
    const { collections } = item || place;
    find('[data-existing-title]').textContent = item ? linkName(item) : place.name;
    find('[data-existing-collections]').textContent = collections.length
      ? `In ${collections.map(c => c.name).join(', ')}`
      : 'Not in a collection';
    find('[data-existing-show]').textContent = item ? 'Show in Saved' : 'Show in My Places';
    offerCollection();
  }

  // Adding to another collection is its own explicit press.
  function offerCollection() {
    const add = find('[data-existing-add]');
    const name = fields.collection.value.trim();
    add.hidden = !existing?.item || !name || inCollection(existing.item, name);
    add.textContent = `Add to “${name}”`;
  }

  function setSaving(on) {
    saving = on;
    [
      ...Object.values(fields),
      isPlace,
      ...modal.querySelectorAll(
        '[data-save], [data-cancel], [data-existing] button, [data-details] button'
      )
    ].forEach(node => (node.disabled = on));
  }

  function showPlaceFields() {
    find('[data-place-area]').hidden = !isPlace.checked;
    find('[data-name-optional]').hidden = isPlace.checked;
    fields.title.setAttribute('aria-required', String(isPlace.checked));
  }

  function resetForm() {
    form.reset();
    placeId = crypto.randomUUID();
    suggestion.reset();
    details.changed();
    setExisting(null);
    say(status, '');
    showHost();
    showPlaceFields();
  }

  function showHost() {
    const host = browserHost(fields.url.value.trim());
    const line = find('[data-form-host]');
    line.hidden = !host;
    line.textContent = host ? `This link goes to ${host}` : '';
  }

  async function save() {
    if (saving) return;
    const url = fields.url.value.trim();
    const place = isPlace.checked;
    details.stop();
    setExisting(null);
    const texts = {
      title: fields.title.value,
      note: fields.note.value,
      collection: fields.collection.value
    };
    const long = tooLong({ url, ...texts, area: place ? fields.area.value : '' });
    if (!url || long || !browserHost(url)) {
      say(status, url ? long || REFUSED : NO_LINK, true);
      fields.url.focus();
      return;
    }
    if (place && !texts.title.trim()) {
      say(status, 'A place needs a name. Type it first.', true);
      fields.title.focus();
      return;
    }
    setSaving(true);
    say(status, 'Saving…');
    const draft = {
      id: placeId,
      name: texts.title,
      area: fields.area.value,
      note: texts.note,
      collection: texts.collection,
      destination: { url }
    };
    const reply = await (place
      ? send('POST', PLACES, draft)
      : send('POST', LINKS, { url, ...texts }));
    setSaving(false);
    if (reply.code === 'taken') {
      say(status, 'A place you have already has this link. Nothing was saved or changed.');
      setExisting({ place: reply.place });
      find('[data-existing-show]').focus();
      return;
    }
    if (!reply.ok) {
      say(
        status,
        (place ? placeFailure : failureText)(
          reply.code,
          'Ori couldn’t confirm the save. What you typed is still here. Try again: the same link is only kept once.'
        ),
        true
      );
      fields.url.focus();
      return;
    }
    if (place && !reply.created && !holdsDraft(reply, draft)) {
      put(reply);
      say(status, savedEarlier(reply.place), true);
      setExisting({ place: reply.place });
      find('[data-existing-show]').focus();
      return;
    }
    if (place) {
      resetForm();
      put(reply);
      mine.shelf.reveal(
        reply.place.id,
        reply.created
          ? 'Saved. Saving didn’t open or read the page.'
          : 'This place was already saved. Check that it says what you want.',
        showPane('places')
      );
      return;
    }
    if (reply.created) {
      resetForm();
      reveal(reply.item, 'Saved. Saving didn’t open or read the page.');
      return;
    }
    say(status, 'This link is already in Saved. Its name, note and collections were not changed.');
    setExisting({ item: reply.item });
    const add = find('[data-existing-add]');
    (add.hidden ? find('[data-existing-show]') : add).focus();
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    void save();
  });
  fields.url.addEventListener('input', () => {
    showHost();
    suggestion.follow(fields.url.value);
    details.changed();
    if (existing) {
      setExisting(null);
      say(status, '');
    }
  });
  isPlace.addEventListener('change', () => {
    showPlaceFields();
    details.refit();
  });
  fields.collection.addEventListener('input', offerCollection);
  // Looking at the existing save keeps what was typed here until Cancel.
  find('[data-existing-show]').addEventListener('click', () => {
    const { item, place } = existing;
    if (item) reveal(item, '');
    else mine.shelf.reveal(place.id, '', showPane('places'));
  });
  find('[data-existing-add]').addEventListener('click', async () => {
    if (saving) return;
    const long = tooLong({ collection: fields.collection.value });
    if (long) {
      say(status, long, true);
      return;
    }
    const { item } = existing;
    setSaving(true);
    const reply = await addTo(item, fields.collection.value);
    setSaving(false);
    if (!reply.ok) {
      say(status, addFailure(reply.code), true);
      return;
    }
    resetForm();
    put(reply);
    reveal(reply.item, 'Added to the collection. Nothing else changed.');
  });

  // ---- the dialog ----

  const dialog = () => window.bootstrap?.Modal?.getOrCreateInstance(modal);
  // Bootstrap ignores a close asked for while the dialog is still fading in, so
  // that request is kept and carried out once the dialog has shown.
  let opening = false;
  let closeOnceShown = false;
  const close = () => {
    closeOnceShown = opening;
    dialog()?.hide();
  };
  const hush = () => shelves.forEach(shelf => say(shelf.status, ''));
  document.addEventListener('keydown', event => {
    if (opening && event.key === 'Escape') close();
  });
  find('[data-bs-dismiss]').addEventListener('click', close);
  // The welcome card is rendered after the toolbar and can be redrawn.
  document.addEventListener('click', event => {
    const trigger = event.target.closest?.('button[data-saved-links]');
    if (!trigger || !Object.hasOwn(TITLES, trigger.dataset.savedLinks)) return;
    opener = trigger;
    hush();
    setView(keptView() || library.dataset.view); // another window may have changed it
    showPane(trigger.dataset.savedLinks);
    dialog()?.show();
  });
  // Cancel throws the draft away. Escape and Close only put it aside.
  find('[data-cancel]').addEventListener('click', () => {
    resetForm();
    close();
  });
  modal.addEventListener('show.bs.modal', event => {
    // Home may put this off until another dialog has closed, then ask again.
    queueMicrotask(() => {
      opening = !event.defaultPrevented;
      closeOnceShown = false;
    });
  });
  modal.addEventListener('shown.bs.modal', () => {
    opening = false;
    if (closeOnceShown) close();
    else if (opener?.dataset.savedLinks === 'places' && !pane('places').hidden) {
      // Wait for Bootstrap's focus trap before the importer focuses its heading.
      find('[data-import-button]').click();
    } else focusPane();
  });
  modal.addEventListener('hide.bs.modal', reader.stop);
  modal.addEventListener('hide.bs.modal', run.leave);
  modal.addEventListener('hide.bs.modal', mine.leave);
  modal.addEventListener('hidden.bs.modal', () => {
    // An assistant status refresh can replace the welcome card during import.
    const target =
      opener?.isConnected && opener.getClientRects().length
        ? opener
        : document.querySelector('[data-home-welcome] [data-saved-links="places"]') ||
          document.querySelector('[data-saved-links="library"]');
    target?.focus({ preventScroll: true });
  });
  modal.querySelectorAll('[data-pane-button]').forEach(node =>
    node.addEventListener('click', () => {
      hush();
      showPane(node.dataset.paneButton);
    })
  );
  find('[data-empty-save]').addEventListener('click', () => {
    showPane('save');
    focusPane();
  });
  modal
    .querySelectorAll('[data-retry]')
    .forEach(node => node.addEventListener('click', () => void load()));
}

if (typeof document !== 'undefined') {
  const modal = document.getElementById('savedLinksModal');
  if (modal) bindSavedLinks(modal);
}
