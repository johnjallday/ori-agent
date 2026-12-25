// Bringing Google Maps lists into My Places. The person chooses one Takeout
// file. It is read here, in the page: Ori's server gets the rows of the lists
// they tick, never the file. The server says what each row would do, they
// choose, and one save keeps the choice or nothing. This makes no request to
// any site, and holds nothing of the file once the review ends. Errors are
// never logged, because they could carry the file's text.

import {
  PLACES,
  address,
  browserHost,
  button,
  el,
  failureText,
  linkName,
  literal,
  say,
  send,
  statusLine,
  tooLong
} from './saved-links-parts.js';
import { isMapsLink } from './maps-links.js';
import { STARRED, isStarredFile, readStarred } from './takeout-starred.js';
import { ArchiveError, openArchive } from './zip-entries.js';
import {
  LIST_LIMITS,
  ListError,
  csvListName,
  isLaterPart,
  mergeLists,
  readList,
  savedListName
} from './takeout-lists.js';

const PAGE = 50;
const ANOTHER = 'another';
const ORDER = ['ask', 'new', 'place', 'link', 'out', 'done'];

const EXPORT_AGAIN =
  'In Google Takeout, export Saved or Maps (your places) as one ZIP. Nothing was read or saved.';
const ARCHIVE_PROBLEMS = {
  too_big: `This archive, or a list in it, is bigger than Ori reads or than it says it is. ${EXPORT_AGAIN}`,
  parts: `This is one part of an export that was split. ${EXPORT_AGAIN}`,
  tgz: `Ori doesn’t read .tgz files. ${EXPORT_AGAIN}`,
  unsafe: `This archive has a file name that isn’t safe. ${EXPORT_AGAIN}`,
  encrypted: `This archive is locked with a password. ${EXPORT_AGAIN}`,
  unreadable: `This archive is damaged or incomplete. ${EXPORT_AGAIN}`,
  changed: 'This file was moved or changed since you chose it. Nothing was saved. Choose it again.'
};
const NO_LISTS =
  'Ori found no Saved list or Starred places here. In Google Takeout, choose Saved for lists or Maps (your places) for stars. Ori needs an export made in English.';
const LIST_PROBLEMS = {
  too_big: 'it is bigger than Ori reads',
  too_many: `it has more than ${LIST_LIMITS.rows.toLocaleString('en')} rows`,
  encoding: 'its text isn’t UTF-8',
  empty: 'it is empty',
  malformed: 'too many of its rows can’t be read',
  not_stars: 'it isn’t a Starred places export with named Google Maps links',
  not_a_list:
    'it isn’t a Saved list from Google Takeout. Ori looks for the columns Title, Note and URL, as an export made in English has them',
  name: 'its name is longer than the 60 characters a collection can have, or isn’t plain text. Rename the CSV and choose it by itself'
};
const OUT = {
  unsafe_address:
    'Ori can’t keep this link. It isn’t a full public web address, or it has a password or key in it.',
  long_address: 'This link is longer than Ori keeps.',
  name: 'This name is longer than the 200 characters Ori keeps, or isn’t plain text.',
  note: 'This note is longer than the 4,000 characters Ori keeps, or isn’t plain text.',
  no_name: 'The file has no name for it. You can add it by hand, with Add a place.',
  full: 'A place or link can be in 20 collections, and this would be more.'
};
const WHY = {
  held: 'It has this link among its saved links.',
  feature: 'Google’s own number for the place is the same in both links.',
  name: 'It has the same name.'
};

const listed = names => new Intl.ListFormat('en').format([...new Set(names)]);
const many = (n, one, more) => `${n.toLocaleString('en')} ${n === 1 ? one : more}`;
const titled = place => `“${place.name}”${place.area ? ` · ${place.area}` : ''}`;
const refused = list => `“${list.name}” can’t be read: ${LIST_PROBLEMS[list.code]}.`;

// Match the hints in savedlinks.featureOf for new destinations in this
// same review. Different links never authorize a merge or an automatic tick.
export function flagPossibleDuplicates(rows, outcomes) {
  const seen = new Map();
  rows.forEach((row, index) => {
    row.possibleDuplicate = '';
    if (outcomes[index].do !== 'new') return;
    let raw = row.url;
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // As on the server, keep the original address if decoding fails.
    }
    const ids = new Set();
    for (const hit of raw.matchAll(/(?:!1s|[?&]ftid=)0x[0-9a-f]{1,16}:(0x[0-9a-f]{1,16})\b/gi)) {
      ids.add(BigInt(hit[1]));
    }
    for (const hit of raw.matchAll(/[?&]cid=(\d{1,20})\b/gi)) ids.add(BigInt(hit[1]));
    ids.delete(0n);
    if (ids.size !== 1) return;
    const [key] = ids;
    const other = seen.get(key);
    if (!other) seen.set(key, row);
    else {
      other.possibleDuplicate = row.title;
      row.possibleDuplicate = other.title;
    }
  });
}

/** Whether a row will be saved, as the person has it now. */
export const isChosen = row =>
  row.outcome.do === 'ask' ? row.answer !== '' : row.ticked && canTick(row);
const canTick = row => ['new', 'place', 'link'].includes(row.outcome.do);

/**
 * Gives a row its outcome. The first time, what is a place starts ticked and
 * a question has no answer. Later the person's own choice stays, as long as it
 * is still a choice for what the row does now: "it is that place" does not
 * become a new place because that place is gone.
 */
export function withOutcome(row, outcome) {
  const before = row.outcome;
  if (!before || !(canTick(row) || before.do === 'ask')) {
    return {
      ...row,
      outcome,
      ticked: !row.possibleDuplicate && ['new', 'place'].includes(outcome.do),
      answer: ''
    };
  }
  const same = JSON.stringify(outcome) === JSON.stringify(before);
  const meant =
    before.do !== 'ask'
      ? (outcome.do === before.do && outcome.place === before.place) ||
        (before.do === 'new' && outcome.do === 'place')
      : row.answer === ANOTHER
        ? outcome.do === 'new'
        : outcome.do === 'place' && outcome.place === row.answer;
  return { ...row, outcome, ticked: isChosen(row) && meant, answer: same ? row.answer : '' };
}

/** The save of the chosen rows. It names what the review showed for each. */
export function importBody({ id, lists, rows }) {
  return {
    id,
    lists: lists.map(list => list.name),
    rows: rows.filter(isChosen).map(({ url, title, note, lists: within, outcome, answer }) => ({
      url,
      title,
      note,
      lists: within,
      expect: outcome,
      ...(outcome.do !== 'ask' ? {} : answer === ANOTHER ? { another: true } : { same: answer })
    }))
  };
}

/** What the rows would do, in numbers, and how many places and links are new. */
export function tally({ rows, left }) {
  const counts = {
    places: 0,
    added: 0,
    paired: 0,
    links: 0,
    asked: 0,
    done: 0,
    out: left,
    newLinks: 0
  };
  for (const row of rows) {
    const { do: what, saved } = row.outcome;
    if (what === 'done') counts.done++;
    else if (!isChosen(row)) counts[what === 'ask' ? 'asked' : 'out']++;
    else {
      if (what === 'new' || row.answer === ANOTHER) counts.places++;
      else counts[{ place: 'added', ask: 'paired', link: 'links' }[what]]++;
      if (!saved) counts.newLinks++;
    }
  }
  counts.chosen = counts.places + counts.added + counts.paired + counts.links;
  return counts;
}

function inWords(counts) {
  return [
    [counts.places, 'new place', 'new places'],
    [counts.added, 'place gets a list', 'places get a list'],
    [counts.paired, 'place gets a link', 'places get a link'],
    [counts.links, 'link for Saved', 'links for Saved']
  ]
    .filter(([n]) => n)
    .map(([n, one, more]) => many(n, one, more));
}

/**
 * The import, in its own part of the My Places pane. `library` has places(),
 * replace() for a whole library the server answered with, and reload().
 * `finished` is called with what was saved. leave() ends it, saving nothing.
 */
export function createImport(pane, library, finished) {
  const panel = pane.querySelector('[data-import]');
  const opener = pane.querySelector('[data-import-button]');
  let turn = 0; // whatever began in an earlier turn has nothing to say any more
  let stop = () => {};
  let unconfirmed = false;

  function leave() {
    turn++;
    stop();
    stop = () => {};
    unconfirmed = false;
    panel.replaceChildren();
  }

  function cancel() {
    const reload = unconfirmed;
    leave();
    if (reload) void library.reload();
    opener.focus({ preventScroll: true });
  }

  function show(title, ...parts) {
    const heading = el('h3', 'saved-links-title', title);
    heading.tabIndex = -1;
    panel.replaceChildren(heading, ...parts);
    heading.focus({ preventScroll: true });
    panel.scrollIntoView({ block: 'start' });
    return heading;
  }

  function actions(...nodes) {
    const bar = el('div', 'saved-links-actions');
    bar.append(...nodes);
    return bar;
  }
  const hint = text => el('p', 'saved-links-hint', text);

  // ---- choosing a file ----

  function start(problem = '') {
    leave();
    const message = statusLine();
    const input = el('input', 'modern-input');
    input.type = 'file';
    input.accept = '.csv,.zip,.json,.geojson';
    const label = el('label', 'saved-links-field');
    label.append(
      el('span', 'cockpit-capture-label', 'Takeout ZIP, one list (CSV) or Starred places (JSON)'),
      input
    );
    show(
      'Bring over Google Maps lists',
      hint(
        'In Google Takeout, choose Saved for lists, Maps (your places) for Starred places, or both. Export as a ZIP in English. For stars alone, you can also choose Saved Places.json.'
      ),
      hint(
        'Ori reads only the file you choose, on this device, and contacts no site. It keeps no copy, and changes neither the file nor your lists. Review the places before saving.'
      ),
      hint(
        'This is a snapshot. Importing again adds new places, keeps what you edited and removes nothing.'
      ),
      label,
      message,
      actions(button('Cancel', cancel))
    );
    if (problem) {
      say(message, problem, true);
      input.focus({ preventScroll: true });
    }
    input.addEventListener('change', async () => {
      const [file] = input.files;
      if (!file) return;
      const now = ++turn;
      input.disabled = true;
      say(message, 'Reading the file on this device…');
      let next;
      try {
        next = await take(file);
      } catch (error) {
        next = () => start(problemOf(error, file));
      }
      if (now === turn) next();
    });
  }

  function problemOf(error, file) {
    if (error instanceof ArchiveError) return ARCHIVE_PROBLEMS[error.code];
    if (error instanceof ListError) {
      return `${refused({ name: file.name, code: error.code })} Nothing was saved.`;
    }
    return ARCHIVE_PROBLEMS.changed;
  }

  // Reads what the file is, and returns the step that follows.
  async function take(file) {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head[0] === 0x1f && head[1] === 0x8b) return () => start(ARCHIVE_PROBLEMS.tgz);
    if (head[0] === 0x50 && head[1] === 0x4b) {
      if (isLaterPart(file.name)) throw new ArchiveError('parts');
      const { entries } = await openArchive(file);
      const lists = entries
        .map(entry =>
          isStarredFile(entry.name, true)
            ? { entry, name: STARRED, starred: true }
            : { entry, name: savedListName(entry.name) }
        )
        .filter(list => list.name);
      return () => (lists.length ? chooseLists(lists) : start(NO_LISTS));
    }
    const starred = isStarredFile(file.name);
    const name = starred ? STARRED : csvListName(file.name);
    if (!name)
      return () => start('Choose the ZIP from Google Takeout, a list CSV or Saved Places.json.');
    if (badName(name)) throw new ListError('name');
    if (file.size > LIST_LIMITS.file) throw new ListError('too_big');
    const read = starred ? readStarred : readList;
    const list = { name, ...read(new Uint8Array(await file.arrayBuffer())) };
    return () => review([list], []);
  }

  const badName = name =>
    !name.trim() || Boolean(tooLong({ collection: name })) || /\p{Cc}/u.test(name);

  // ---- choosing lists ----

  function chooseLists(lists) {
    const message = statusLine();
    const items = el('ul', 'my-places-import-lists');
    items.setAttribute('aria-label', 'Saved lists in this file');
    const boxes = lists.map(({ name, starred }) => {
      const box = el('input');
      box.type = 'checkbox';
      box.disabled = badName(name);
      const label = el('label', 'saved-links-check');
      label.append(box, literal('span', '', starred ? 'Starred places · Maps export' : name));
      const item = el('li');
      item.append(label);
      if (box.disabled)
        item.append(literal('p', 'saved-links-hint', refused({ name, code: 'name' })));
      items.append(item);
      return box;
    });
    const all = button('Tick all', () => {
      const on = boxes.some(box => !box.checked && !box.disabled);
      boxes.forEach(box => (box.checked = on && !box.disabled));
      relabel();
    });
    const relabel = () =>
      (all.textContent = boxes.every(box => box.checked || box.disabled)
        ? 'Untick all'
        : 'Tick all');
    items.addEventListener('change', relabel);
    const read = button('Read the ticked lists', readTicked, 'primary');
    show(
      `${many(lists.length, 'list', 'lists')} in this file`,
      hint(
        'Ori has read their names only. Tick the ones you want to look at. Nothing is saved yet.'
      ),
      ...(boxes.length > 1 ? [actions(all)] : []),
      items,
      message,
      actions(read, button('Cancel', cancel))
    );

    async function readTicked() {
      const ticked = lists.filter((_, i) => boxes[i].checked);
      if (!ticked.length) {
        say(message, 'Tick a list first.', true);
        return;
      }
      const now = ++turn;
      const open = [...boxes, all, read].filter(node => !node.disabled);
      const again = text => {
        open.forEach(node => (node.disabled = false));
        say(message, text, true);
        read.focus({ preventScroll: true });
      };
      open.forEach(node => (node.disabled = true));
      say(message, 'Reading the ticked lists on this device…');
      if (ticked.reduce((sum, { entry }) => sum + entry.size, 0) > LIST_LIMITS.total) {
        // One list that is too big by itself refuses the archive, below.
        if (ticked.every(({ entry }) => entry.size <= LIST_LIMITS.file)) {
          again('Together these lists are bigger than Ori reads at once. Tick fewer.');
          return;
        }
      }
      const good = [];
      const failed = [];
      for (const { entry, name, starred } of ticked) {
        try {
          const data = await entry.read();
          if (now !== turn) return;
          good.push({ name, ...(starred ? readStarred(data) : readList(data)) });
        } catch (error) {
          if (now !== turn) return;
          if (!(error instanceof ListError)) {
            start(problemOf(error, { name }));
            return;
          }
          failed.push({ name, code: error.code });
        }
      }
      if (!good.length) again(failed.map(refused).join(' '));
      else if (good.reduce((sum, list) => sum + list.rows.length, 0) > LIST_LIMITS.rows) {
        again(
          `Together these lists have more than ${LIST_LIMITS.rows.toLocaleString('en')} rows. Tick fewer.`
        );
      } else await review(good, failed, again);
    }
  }

  // ---- the review ----

  /** Asks what each row would do, and shows it. `again` is where a failure is told. */
  async function review(lists, failed, again = start) {
    const { rows, bare } = mergeLists(lists);
    const draft = {
      id: '',
      lists: lists.map(({ name, malformed, described, more, starred }) => ({
        name,
        starred,
        malformed,
        described,
        more
      })),
      rows,
      bare,
      failed,
      left: bare.length + lists.reduce((sum, list) => sum + list.malformed.length, 0),
      room: null
    };
    const now = turn;
    const problem = await judge(draft);
    if (now !== turn) return;
    if (problem) again(problem);
    else showReview(draft);
  }

  // Fills in the outcomes. Returns why it could not.
  async function judge(draft) {
    if (!draft.rows.length) return '';
    const abort = new AbortController();
    stop = () => abort.abort();
    const reply = await send(
      'POST',
      `${PLACES}/import/review`,
      {
        lists: draft.lists.map(list => list.name),
        rows: draft.rows.map(({ url, title, note, lists }) => ({ url, title, note, lists }))
      },
      abort.signal
    );
    if (abort.signal.aborted) return 'Stopped.';
    if (!reply.ok) {
      return reply.code === 'invalid'
        ? 'This is more than Ori can look at in one go. Nothing was saved. Choose fewer lists.'
        : failureText(
            reply.code,
            'Ori couldn’t compare this with My Places. Nothing was saved. Try again.'
          );
    }
    // One look at the library is one import, however often its save is sent.
    draft.id = crypto.randomUUID();
    draft.room = { places: reply.places_left, links: reply.links_left };
    if (draft.lists.some(list => list.starred)) flagPossibleDuplicates(draft.rows, reply.rows);
    draft.rows = draft.rows.map((row, i) => withOutcome(row, reply.rows[i]));
    library.replace(reply);
    return '';
  }

  function showReview(draft, note = '') {
    const summary = el('p', 'saved-links-note');
    const message = statusLine();
    const save = button('Save', () => void submit(), 'primary');
    const back = button('Cancel', cancel);
    const body = el('fieldset', 'my-places-import-body');
    const count = () => {
      const counts = tally(draft);
      const rest = [
        [counts.asked, 'question to answer', 'questions to answer'],
        [counts.done, 'already here', 'already here'],
        [counts.out, 'left out', 'left out']
      ];
      summary.textContent = [
        inWords(counts).join(', ') || 'Nothing to save',
        ...rest.filter(([n]) => n).map(([n, one, more]) => many(n, one, more))
      ].join(' · ');
      save.textContent = counts.chosen ? `Save ${counts.chosen.toLocaleString('en')}` : 'Save';
      return counts;
    };
    const places = new Map((library.places() || []).map(place => [place.id, place]));
    draft.lists.forEach((list, index) => body.append(section(draft, list, index, places, count)));
    count();
    const bar = el('div', 'my-places-import-bar');
    bar.append(summary, message, actions(save, back));
    // To the browser a row under the bar is in view, so it would stay there.
    body.addEventListener('focusin', ({ target }) => {
      const under = target.getBoundingClientRect().bottom + 8 - bar.getBoundingClientRect().top;
      if (under > 0) pane.scrollTop += under;
    });
    show(
      'Check what comes over',
      hint('Nothing is saved yet. Only what is ticked or answered is saved, all at once.'),
      ...draft.failed.map(list =>
        literal('p', 'saved-links-hint', `${refused(list)} It is left out.`)
      ),
      body,
      bar
    );
    say(message, note, true);

    let sent = null; // a save that got no answer is sent again as it was
    async function submit() {
      if (!sent) {
        const counts = count();
        if (!counts.chosen) {
          say(message, 'Nothing is ticked or answered. Choose something, or Cancel.', true);
          return;
        }
        const { room } = draft;
        if (counts.places > room.places || counts.newLinks > room.links) {
          const [left, what] =
            counts.places > room.places ? [room.places, 'places'] : [room.links, 'links'];
          say(
            message,
            `Ori has room for ${left.toLocaleString('en')} more ${what}, and this is more than that. Nothing was saved. Untick some.`,
            true
          );
          return;
        }
        sent = { body: importBody(draft), words: inWords(counts) };
      }
      const now = ++turn;
      [body, save, back].forEach(node => (node.disabled = true));
      say(message, 'Saving…');
      const reply = await send('POST', `${PLACES}/import`, sent.body);
      if (reply.ok) library.replace(reply); // also when the dialog was left meanwhile
      if (now !== turn) return;
      if (reply.ok) {
        const { words } = sent;
        leave();
        finished(
          `Saved: ${words.join(', ')}. This is a snapshot. To refresh it, export and bring the lists over again.`
        );
        return;
      }
      if (reply.code === 'changed') {
        const problem = await judge(draft);
        if (now !== turn) return;
        if (!problem) {
          showReview(
            draft,
            'Something here was changed in another window, so nothing was saved. This is how it stands now, with your ticks. Check it, then save again.'
          );
          return;
        }
        fail(`This was changed in another window, and nothing was saved. ${problem}`);
        return;
      }
      if (['limit', 'invalid', 'owner_unavailable'].includes(reply.code)) {
        fail(
          reply.code === 'limit'
            ? 'My Places or Saved is full, or one place would have more links or collections than Ori allows. Nothing was saved. Untick some.'
            : failureText(reply.code)
        );
        return;
      }
      unconfirmed = true;
      save.textContent = 'Try again';
      [save, back].forEach(node => (node.disabled = false));
      say(
        message,
        'Ori couldn’t confirm the save. Try again: it is only saved once. If you Cancel, look in My Places to see whether it was saved.',
        true
      );
      save.focus({ preventScroll: true });
    }
    function fail(text) {
      sent = null;
      [body, save, back].forEach(node => (node.disabled = false));
      say(message, text, true);
      save.focus({ preventScroll: true });
    }
  }

  // One list: its rows, those to decide first. A row that is in several lists
  // is drawn once, in the first of them.
  function section(draft, list, index, places, count) {
    const node = el('section', 'my-places-import-list');
    const heading = literal('h4', 'saved-links-title', list.name);
    heading.id = `my-places-import-${index}`;
    heading.tabIndex = -1;
    node.setAttribute('aria-labelledby', heading.id);
    node.append(heading);
    if (list.starred) {
      node.append(
        hint(
          'Only names and Maps links come over. Stars become a collection. Your Favorite and Visited marks stay as they are.'
        )
      );
    }
    const rows = draft.rows
      .map((row, at) => ({ row, at }))
      .filter(({ row }) => row.lists[0] === index)
      .sort((a, b) => ORDER.indexOf(a.row.outcome.do) - ORDER.indexOf(b.row.outcome.do));
    const above = draft.rows.filter(
      row => row.lists[0] !== index && row.lists.includes(index)
    ).length;
    if (above)
      node.append(
        hint(`${many(above, 'row is', 'rows are')} also in a list above, and shown there.`)
      );
    const kept = [list.described && 'description', list.more && 'tags and comments'].filter(
      Boolean
    );
    if (kept.length) node.append(hint(`Not brought over: its ${kept.join(', and its ')}.`));

    const draws = [
      ...rows.map(
        ({ at }) =>
          () =>
            rowNode(draft, at, places, count)
      ),
      ...draft.bare
        .filter(row => row.list === index)
        .map(
          row => () =>
            lineNode(row.title || `Line ${row.line}`, `Line ${row.line} has no link. Left out.`)
        ),
      ...list.malformed.map(
        line => () =>
          list.starred
            ? lineNode(`Entry ${line}`, 'Missing or invalid name, point or Maps link. Left out.')
            : lineNode(`Line ${line}`, 'Ori can’t read this row, so it is left out.')
      )
    ];
    const items = el('ul', 'saved-links-list');
    items.setAttribute('aria-labelledby', heading.id);
    const more = button(
      'Show more',
      () => {
        const first = items.children.length;
        draw();
        items.children[first]?.querySelector('input, h5')?.focus();
      },
      'secondary'
    );
    function draw() {
      const from = items.children.length;
      items.append(...draws.slice(from, from + PAGE).map(make => make()));
      more.hidden = items.children.length >= draws.length;
      more.textContent = `Show more of ${draws.length.toLocaleString('en')}`;
    }
    const tickable = rows.filter(
      ({ row }) => !row.possibleDuplicate && ['new', 'place'].includes(row.outcome.do)
    );
    if (tickable.length > 1) {
      const word = () =>
        tickable.every(({ at }) => draft.rows[at].ticked) ? 'Untick all places' : 'Tick all places';
      const all = button(word(), () => {
        const on = !tickable.every(({ at }) => draft.rows[at].ticked);
        tickable.forEach(({ at }) => {
          draft.rows[at].ticked = on;
          if (draft.rows[at].box) draft.rows[at].box.checked = on;
        });
        all.textContent = word();
        count();
      });
      items.addEventListener('change', () => (all.textContent = word()));
      node.append(actions(all));
    }
    draw();
    node.append(items, more);
    return node;
  }

  function lineNode(title, text) {
    const node = el('li', 'saved-links-item');
    const name = literal('h5', 'saved-links-title', title);
    name.tabIndex = -1;
    node.append(name, hint(text));
    return node;
  }

  function rowNode(draft, at, places, count) {
    const row = draft.rows[at];
    const { outcome } = row;
    const node = el('li', 'saved-links-item my-places-import-row');
    const title = row.title || browserHost(row.url) || `Line ${row.line}`;
    const about = hint('');
    about.id = `my-places-import-about-${at}`;
    if (canTick(row)) {
      const box = el('input');
      box.type = 'checkbox';
      box.checked = row.ticked;
      box.setAttribute('aria-describedby', about.id);
      box.addEventListener('change', () => {
        row.ticked = box.checked;
        count();
      });
      row.box = box;
      const label = el('label', 'saved-links-check');
      label.append(box, literal('span', 'saved-links-title', title));
      node.append(label);
    } else {
      const name = literal('h5', 'saved-links-title', title);
      name.tabIndex = -1;
      node.append(name);
    }
    node.append(address({ host: browserHost(row.url), url: row.url }));
    const names = row.lists.map(list => draft.lists[list].name);
    if (new Set(names).size > 1)
      node.append(literal('p', 'saved-links-hint', `In ${listed(names)}`));
    if (row.names.length) {
      node.append(
        literal(
          'p',
          'saved-links-hint',
          `The file also calls it ${listed(row.names.map(n => `“${n}”`))}.`
        )
      );
    }
    const place = places.get(outcome.place);
    if (row.note && !place) node.append(literal('p', 'saved-links-note', row.note));
    for (const other of place ? [] : row.unkept) {
      node.append(
        literal(
          'p',
          'saved-links-hint',
          `Another of the lists has a second note for it. The two are longer than one note can be, so this one isn’t brought over: “${other.trim()}”`
        )
      );
    }
    if (row.possibleDuplicate) {
      node.append(
        literal(
          'p',
          'saved-links-hint',
          `Also listed as “${row.possibleDuplicate}” under another link with the same Google ID. Choose which to keep. To attach the other list to the same place, save one now and review the other on a second import.`
        )
      );
    }
    about.textContent = effect(row, place, listed(names));
    about.dir = 'auto';
    node.append(about);
    if (place) node.append(...differences(row, place));
    if (outcome.do === 'ask') node.append(question(row, at, places, listed(names), count));
    return node;
  }

  // What saving this row does, or why it isn't saved.
  function effect(row, place, names) {
    const { do: what, why, saved } = row.outcome;
    const known = saved ? ' Its link is in Saved, on no place, and stays there as it is.' : '';
    switch (what) {
      case 'new':
        return `A new place.${known}`;
      case 'place':
        return `You have this place, as ${titled(place)}. Saving adds it to ${names} and changes nothing else.`;
      case 'link':
        return saved
          ? `Not a Google Maps link, so not a place. It is in Saved already. Tick it to add it to ${names}: its name and note there stay.`
          : 'Not a Google Maps link, so not a place. Tick it to keep it in Saved, as an ordinary link.';
      case 'done':
        return `Already here${place ? `, as ${titled(place)}` : ', in Saved'}. Nothing to add.`;
      case 'ask':
        return why === 'held'
          ? 'This link is on a place you have, but doesn’t lead there. It isn’t saved until you answer.'
          : `This may be a place you already have. It isn’t saved until you answer.${known}`;
      default:
        return `Left out. ${OUT[why]}`;
    }
  }

  function differences(row, place) {
    const lines = [];
    if (row.title && row.title !== place.name) {
      lines.push(`The file calls it “${row.title}”. Your name for it stays “${place.name}”.`);
    }
    if (row.note.trim() && row.note.trim() !== place.note.trim()) {
      lines.push(
        `The file’s note is “${row.note.trim()}”. ${place.note ? `Your reason stays “${place.note}”.` : 'Your place has no reason, and gets none.'}`
      );
    }
    return lines.map(text => literal('p', 'saved-links-hint', text));
  }

  // The places it may be, each beside its own links, and no answer to start.
  function question(row, at, places, names, count) {
    const { offers, more = 0, why } = row.outcome;
    const node = el('fieldset', 'my-places-import-ask');
    // The legend is all that a screen reader says of the row at its answers.
    const name = row.title ? `“${row.title}”` : `line ${row.line}`;
    node.append(literal('legend', 'cockpit-capture-label', `Is ${name} a place you already have?`));
    const option = (value, text, ...details) => {
      const radio = el('input');
      radio.type = 'radio';
      radio.name = `my-places-import-answer-${at}`;
      radio.checked = row.answer === value;
      radio.addEventListener('change', () => {
        row.answer = value;
        count();
      });
      const label = el('label', 'saved-links-check');
      label.append(radio, literal('span', '', text));
      node.append(label);
      if (!details.length) return;
      const about = el('div', 'my-places-link');
      about.id = `${radio.name}-${node.children.length}`;
      radio.setAttribute('aria-describedby', about.id);
      about.append(...details);
      node.append(about);
    };
    option('', 'Leave it out');
    offers.forEach(offer => {
      const place = places.get(offer.place);
      if (!place) return;
      const details = [hint(WHY[offer.why])];
      if (place.note) details.push(literal('p', 'saved-links-hint', `Your reason: ${place.note}`));
      const { destinationLink: to, postLinks: posts } = place;
      if (to) details.push(address(to));
      if (/^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl)\//i.test(to?.url || '')) {
        details.push(hint('That is a short link. Ori doesn’t open it to find out where it leads.'));
      }
      // Another Maps link is part of the answer, so its address is shown.
      details.push(...posts.filter(link => isMapsLink(link.url)).map(address));
      const rest = posts.filter(link => !isMapsLink(link.url)).map(linkName);
      if (rest.length) {
        details.push(literal('p', 'saved-links-hint', `Saved links: ${rest.join(', ')}`));
      }
      details.push(
        literal(
          'p',
          'saved-links-hint',
          offer.why === 'held'
            ? `Saving adds it to ${names} and changes nothing else.`
            : `Saving adds this link${to ? ' to its saved links' : ', which it then leads to'}, and adds it to ${names}. What it has stays.`
        )
      );
      option(offer.place, `Yes, it is ${titled(place)}`, ...details);
    });
    if (more) node.append(hint(`${many(more, 'more place has', 'more places have')} this name.`));
    if (!why) option(ANOTHER, 'No, it is another place. Add it as a new one');
    return node;
  }

  opener.addEventListener('click', () => {
    const open = panel.querySelector('h3');
    if (open) open.focus();
    else start();
  });
  return { leave };
}
