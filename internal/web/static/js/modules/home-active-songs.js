// home-active-songs.js — "Choose active songs" on a Base's Overview
// (music-base-active-songs): pick the songs you're working on once, optionally
// give them workspaces, and review everything that saving does in one place.
//
// What it plans is active-songs-plan.js. What it writes is the library's own:
// field writes bound to each song's fields_revision, then workspaces through
// runSetup (library-setup.js), the same reviewed activation and staffing the
// Map's sheet uses. A reading of song details may run meanwhile: it refreshes a
// row's details in place and never throws a draft away (rowChanged). Cancel
// writes nothing; Back keeps the draft; a partial save says what was confirmed
// and Try again reads the songs first, then sends only what is unfinished.
//
// While a save runs, the review's own lines stay on screen and each is marked
// as the save reaches it: a song's choice saved, its workspace made, its
// assistant joined, with a count of the workspaces ready so far.
import {
  STEP_WORDS,
  createOption,
  detailChanges,
  draftChanges,
  failureWords,
  makingStep,
  onMap,
  outcomeMessage,
  pickerOrder,
  reviewSummary,
  rowChanged,
  rowHint,
  saveLabel,
  savingSteps,
  savingSummary,
  savingTally,
  savingTitle,
  staffingLine,
  staffingPlan,
  workspacePlan
} from './active-songs-plan.js';
import { newSave, runSave, saveLines, summarizeSave } from './active-songs-save.js';
import { BASE_LEARNING_EVENT, baseLearning } from './base-learning.js';
import { fillRunning } from './library-fill.js';
import { loadLinkedRoots } from './music-links.js';
import { lowerNoun, songFactsLabel } from './library-open.js';
import { createLibraryClient, loadSetupRows, loadStaffingPlan } from './library-setup.js';

// The library serves at most 50 songs a page (projectlibrary Query).
const PAGE = 50;
const SHOWN = 6;
const CHANGED = 'The Base changed. Close this and check Overview again.';
// How long a finished list of new workspaces stays before the dialog closes.
const FINISHED_BEAT = 900;
const many = (n, one, other = one + 's') => `${n} ${n === 1 ? one : other}`;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// fn over items, a few at a time, results in order.
async function limited(items, fn, width = 6) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return results;
}

/**
 * nextNewPage reads the library's next page after `cursor`. A library write
 * since the last page (a reading of song details, another tab) makes its
 * cursor stale (409): the read then starts over from the first page and goes
 * on until a page holds a song not shown yet, so "Show more" keeps working
 * and nothing the person picked is lost. `seen` answers has(id).
 */
export async function nextNewPage(readPage, cursor, seen, pageSize = PAGE) {
  const at = from => {
    const query = new URLSearchParams({ page_size: String(pageSize) });
    if (from) query.set('cursor', from);
    return readPage(query);
  };
  try {
    return await at(cursor);
  } catch (error) {
    if (!cursor || error?.status !== 409) throw error;
  }
  let next = '';
  for (let pages = 0; pages < 200; pages++) {
    const page = await at(next);
    const fresh = (page?.rows || []).some(row => row?.id && !seen.has(row.id));
    if (fresh || !page?.next_cursor) return page;
    next = String(page.next_cursor);
  }
  throw new Error('More songs could not be read. Close this and try again.');
}

// Stage the remaining pages so a failed read never leaves a partial selection.
export async function remainingSongs(readPage, cursor = '', rows = new Map()) {
  const seen = new Set(rows.keys());
  const added = [];
  const cursors = new Set();
  do {
    if (cursors.has(cursor) || cursors.size >= 200)
      throw new Error('The song list changed. Try selecting all again.');
    cursors.add(cursor);
    const page = await nextNewPage(readPage, cursor, seen);
    if (!Array.isArray(page?.rows)) throw new Error('More songs could not be read.');
    for (const row of page.rows) {
      if (!row?.id || seen.has(row.id)) continue;
      seen.add(row.id);
      added.push(row);
    }
    cursor = String(page.next_cursor || '');
  } while (cursor);
  return added;
}

// Only combine the owner's linked folders and the displayed source, in memory.
export function projectPath(row, roots) {
  const place = row.project_location;
  const root = roots.get(place?.root_id);
  if (!root) return row.folder_label || '';
  if (!place.relative_path) return root;
  const separator = root.includes('/') ? '/' : '\\';
  return root.replace(/[\\/]+$/, '') + separator + place.relative_path;
}

// "Create workspaces" starts as the person last left it on this Base.
const preferenceKey = id => `ori:active-songs-create:${id}`;
function preferCreate(id) {
  try {
    return globalThis.localStorage?.getItem(preferenceKey(id)) !== '0';
  } catch (_) {
    return true;
  }
}
function rememberCreate(id, on) {
  try {
    globalThis.localStorage?.setItem(preferenceKey(id), on ? '1' : '0');
  } catch (_) {
    /* A preference that cannot be kept starts checked next time. */
  }
}

/**
 * openActiveSongs opens the picker over the Overview. view is the Overview's
 * fresh experience, offer the press's choose_active offer; current() says the
 * Overview is still this Base's; done(message) runs after a save closes it.
 */
export function openActiveSongs({
  view,
  offer,
  trigger,
  current,
  done,
  fetchImpl,
  reviewTools,
  journey
}) {
  const doc = trigger.ownerDocument;
  if (!current() || doc.querySelector('dialog.home-review[open]')) return null;
  const words = view.words;
  const songs = lowerNoun(words, { plural: true });
  const client = createLibraryClient(view.workspace_id, fetchImpl);
  const stages = view.overview?.stages || [];
  const make = (tag, className = '', words = undefined) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (words !== undefined) node.textContent = words;
    return node;
  };

  const dialog = make('dialog', 'home-review home-active-songs');
  dialog.setAttribute('aria-labelledby', 'active-songs-title');
  const header = make('header');
  const close = make('button', 'btn-close');
  close.type = 'button';
  close.setAttribute('aria-label', 'Cancel');
  const lead = trigger.closest?.('.home-experience')?.querySelector('.home-experience-lead');
  header.append(lead ? lead.cloneNode(true) : 'Base', close);
  const form = make('form');
  const body = make('section');
  const title = make('h2', '', offer.label || 'Choose active songs');
  title.id = 'active-songs-title';
  title.tabIndex = -1;
  const pick = make('div', 'active-songs-pick');
  const review = make('div', 'active-songs-review');
  const progress = make('div', 'active-songs-progress');
  const result = make('div', 'active-songs-result');
  review.hidden = progress.hidden = result.hidden = true;
  const alert = make('p');
  alert.setAttribute('role', 'alert');
  alert.tabIndex = -1;
  body.append(title, pick, review, progress, result, alert);
  const footer = make('footer');
  const back = make('button', '', 'Cancel');
  back.type = 'button';
  const submit = make('button', '', 'Review changes');
  submit.type = 'submit';
  footer.append(back, submit);
  form.append(body, footer);
  dialog.append(header, form);
  const skip = make('button', '', view.library.active ? 'Keep current songs' : 'Skip songs');
  if (journey) {
    journey.header(header, close, 'songs');
    back.textContent = 'Back';
    skip.type = 'button';
    skip.addEventListener('click', () => {
      if (!busy && mode === 'pick') dialog.close('next');
    });
    footer.insertBefore(skip, submit);
    if (journey.message) pick.append(make('p', 'home-review-hint', journey.message));
  }

  // ---- The picker ----------------------------------------------------------
  pick.append(
    make(
      'p',
      '',
      journey
        ? 'Choose your focus for sessions. This won’t create workspaces or open project files.'
        : 'Select what you’re working on. You can change this anytime.'
    )
  );
  const counts = make('div', 'active-songs-count');
  const all = make('input');
  all.type = 'checkbox';
  all.disabled = true;
  const allLabel = make('label');
  const allWords = make('span', '', 'Select all');
  allLabel.append(all, allWords);
  const chosen = make('b');
  chosen.setAttribute('aria-live', 'polite');
  const selectionError = make('small');
  selectionError.setAttribute('role', 'alert');
  counts.append(allLabel, chosen, selectionError);
  const list = make('div', 'active-songs-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-labelledby', 'active-songs-title');
  const more = make('button', 'active-songs-more');
  more.type = 'button';
  more.hidden = true;
  const createBox = make('label', 'active-songs-create');
  const createInput = make('input');
  createInput.type = 'checkbox';
  const createWords = make('span');
  const createTitle = make('b');
  const createHint = make('small');
  createWords.append(createTitle, createHint);
  createBox.append(createInput, createWords);
  createBox.hidden = true;
  const retention = make('p', 'active-songs-note');
  retention.hidden = true;
  const filter = make('input');
  const empty = make('p', '', 'No matches in the songs shown so far.');
  empty.hidden = true;
  if (journey) {
    filter.type = 'search';
    filter.placeholder = 'Filter loaded songs by name, app or path';
    filter.setAttribute('aria-label', 'Filter loaded songs');
    filter.addEventListener('input', showRows);
    pick.append(filter);
  }
  pick.append(counts, empty, list, more, createBox, retention);

  const draft = {
    selected: new Set(),
    edits: new Map(),
    create: !journey && preferCreate(view.workspace_id)
  };
  createInput.checked = draft.create;
  // Each song as it showed, by id, in the order the list shows them.
  const rows = new Map();
  const roots = new Map();
  let librarySize = 0;
  let selecting = false;
  const touched = new Set();
  // Songs found changed (by a refresh or the review's re-read) and not taken
  // in yet; songs gone from the library; songs taken in, whose note stays.
  const changedElsewhere = new Map();
  const gone = new Set();
  const noted = new Set();
  const nodes = new Map();
  let cursor = '';
  let reveal = false;
  let mode = 'pick';
  let busy = false;
  let reviewingTools = false;
  let pending = null;
  let message = '';
  let saveState = null;

  function setAlert(text) {
    alert.textContent = text || '';
    if (text) alert.focus({ preventScroll: true });
  }
  function heading(words) {
    title.textContent = words;
    dialog.scrollTop = 0;
    title.focus({ preventScroll: true });
  }

  // Let long paths wrap at folder boundaries without changing the copied text.
  function showPath(path, row) {
    const text = projectPath(row, roots);
    if (path.textContent === text) return;
    path.replaceChildren();
    for (const part of text.split(/(?<=[/\\])/)) {
      if (path.childNodes.length) path.append(make('wbr'));
      path.append(part);
    }
  }

  function songRow(row) {
    const box = make('div', 'active-song');
    box.dataset.song = row.id;
    const label = make('label');
    const input = make('input');
    input.type = 'checkbox';
    input.dataset.pick = row.id;
    input.checked = draft.selected.has(row.id);
    input.setAttribute('aria-labelledby', `active-song-${row.id}-title`);
    input.setAttribute('aria-describedby', `active-song-${row.id}-hint active-song-${row.id}-path`);
    const name = make('span', 'active-song__name');
    const strong = make('b', '', row.name);
    const hint = make('small');
    hint.id = `active-song-${row.id}-hint`;
    strong.id = `active-song-${row.id}-title`;
    const path = make('small', 'active-song__path');
    path.id = `active-song-${row.id}-path`;
    name.append(strong, hint, path);
    const facts = make('span', 'active-song__facts');
    const stage = make('span', 'active-song__stage');
    label.append(input, name, facts, stage);
    const editor = make('details', 'active-song__edit');
    editor.append(make('summary', '', 'Edit details'));
    // Large selections only need the form controls for editors actually opened.
    editor.addEventListener('toggle', () => editFields(editor, rows.get(row.id)), { once: true });
    const note = make('p', 'active-song__changed');
    note.hidden = true;
    box.append(label, editor, note);
    nodes.set(row.id, { box, input, strong, hint, path, facts, stage, note });
    paint(row);
    return box;
  }

  function editFields(editor, row) {
    const pair = make('div', 'home-review-pair');
    const select = (labelText, field, options, value) => {
      const wrap = make('label', '', labelText);
      const control = make('select');
      control.dataset.field = field;
      for (const [id, text] of options) {
        const option = make('option', '', text);
        option.value = id;
        option.selected = id === value;
        control.append(option);
      }
      wrap.append(control);
      return wrap;
    };
    const stageNow = row.stage && row.stage !== 'unknown' ? row.stage : '';
    const stageOptions = [['', 'None'], ...stages.map(s => [s.id, s.label])];
    if (stageNow && !stageOptions.some(([id]) => id === stageNow))
      stageOptions.push([stageNow, stageNow]);
    pair.append(
      select('Stage', 'stage', stageOptions, stageNow),
      select(
        'Priority',
        'priority',
        [['', 'None'], ...['0', '1', '2', '3', '4', '5'].map(v => [v, v])],
        String(row.priority ?? '')
      )
    );
    const next = make('label', '', 'Next action');
    const nextInput = make('input');
    nextInput.dataset.field = 'next';
    nextInput.maxLength = 240;
    nextInput.value = row.next_action || '';
    next.append(nextInput);
    editor.append(pair, next);
  }

  // A row's words, from the row as it is now; the person's choices stay.
  function paint(row) {
    const node = nodes.get(row.id);
    if (!node) return;
    node.strong.textContent = row.name;
    showPath(node.path, row);
    node.hint.textContent = [rowHint(row), row.app].filter(Boolean).join(' · ');
    node.facts.textContent = songFactsLabel(row.facts, words);
    const label = stages.find(s => s.id === row.stage)?.label || '';
    node.stage.textContent = label;
    const changed = changedElsewhere.has(row.id) || noted.has(row.id);
    node.note.hidden = !changed;
    node.note.textContent = changed
      ? 'Changed since you opened this list. Review shows it as it is now.'
      : '';
  }

  function filterTerm() {
    return filter.value.trim().toLocaleLowerCase();
  }

  function matches(row, term) {
    return (
      !term ||
      [row.name, rowHint(row), row.app, projectPath(row, roots)]
        .join(' ')
        .toLocaleLowerCase()
        .includes(term)
    );
  }

  function updateSelection() {
    const term = filterTerm();
    const matching = term && [...rows.values()].filter(row => matches(row, term));
    const count = term ? matching.length : rows.size;
    const checked = term
      ? matching.filter(row => draft.selected.has(row.id)).length
      : draft.selected.size;
    allWords.textContent = term ? `Select matches (${count})` : 'Select all';
    all.disabled = busy || selecting || count === 0;
    all.checked = count > 0 && checked === count && (Boolean(term) || !cursor);
    all.indeterminate = checked > 0 && !all.checked;
    chosen.textContent = selecting
      ? `Loading all ${songs}…`
      : `${draft.selected.size} of ${Math.max(librarySize, rows.size)} selected`;
    empty.hidden = !term || count > 0;
    list.hidden = !count;
  }

  function updateChoice() {
    const changes = draftChanges([...rows.values()], draft);
    updateSelection();
    const option = !journey && createOption(changes, words);
    createBox.hidden = !option;
    if (option) {
      createTitle.textContent = option.label;
      createHint.textContent = createInput.checked ? option.on : option.off;
    }
    retention.hidden = !changes.held.length;
    retention.textContent = changes.held.length
      ? `Unchecked active ${songs} go on hold. Their workspaces and history stay as they are.`
      : '';
    if (mode === 'pick') submit.disabled = busy || selecting || !changes.changed;
    return changes;
  }

  function showRows() {
    const ordered = pickerOrder([...rows.values()]);
    const term = filterTerm();
    const limit = term || reveal ? ordered.length : Math.max(SHOWN, draft.selected.size);
    updateSelection();
    ordered.forEach((row, index) => {
      if (!nodes.has(row.id)) list.append(songRow(row));
      nodes.get(row.id).box.hidden = !matches(row, term) || index >= limit;
    });
    const hidden = ordered.length - Math.min(limit, ordered.length);
    more.hidden = !hidden && !cursor;
    more.textContent = hidden
      ? `Show ${many(hidden, 'more ' + lowerNoun(words), 'more ' + songs)}`
      : `Show more ${songs}`;
  }

  async function readPage(query) {
    if (!dialog.open || !current()) throw new Error(CHANGED);
    query.set('folder_sections', '1');
    const page = await client.request(`/projects?${query}`);
    if (page?.provider_read_only) throw new Error(CHANGED);
    return page;
  }

  // A saved Select all may span the entire library. Include every active
  // song on reopening, even when most do not appear on the first page.
  function activeRows() {
    return remainingSongs(query => {
      query.set('status', 'active');
      return readPage(query);
    });
  }

  async function loadFirst() {
    const [linked, active] = await Promise.all([
      loadLinkedRoots(client).catch(() => null),
      activeRows()
    ]);
    for (const root of linked?.roots || []) {
      if (!root.needs_review) roots.set(root.id, root.path);
    }
    for (const row of active) take(row, true);
    await loadMore();
  }
  async function loadMore() {
    const page = await nextNewPage(readPage, cursor, rows);
    for (const row of page.rows || []) take(row, false);
    cursor = rows.size === page.total ? '' : String(page.next_cursor || '');
    librarySize = Number(page.total) || Number(view.library?.total) || rows.size;
  }
  function take(row, active) {
    if (!row?.id || rows.has(row.id)) return;
    rows.set(row.id, row);
    if (active || row.status === 'active') draft.selected.add(row.id);
  }

  function choose(id, checked) {
    touched.add(id);
    if (checked) draft.selected.add(id);
    else draft.selected.delete(id);
    nodes.get(id).input.checked = checked;
  }

  all.addEventListener('change', async () => {
    if (busy || selecting || mode !== 'pick') return;
    const checked = all.checked;
    const term = filterTerm();
    selectionError.textContent = '';
    setAlert('');
    if (!term && checked && cursor) {
      selecting = filter.disabled = more.disabled = list.inert = true;
      updateChoice();
      try {
        const added = await remainingSongs(readPage, cursor, rows);
        if (!dialog.open || !current()) return;
        for (const row of added) take(row, false);
        cursor = '';
        librarySize = rows.size;
      } catch (error) {
        selectionError.textContent = error?.message || 'Could not select all songs. Try again.';
        return;
      } finally {
        selecting = filter.disabled = more.disabled = list.inert = false;
        updateChoice();
      }
    }
    reveal = true;
    showRows();
    for (const row of rows.values()) {
      if (matches(row, term) && draft.selected.has(row.id) !== checked) choose(row.id, checked);
    }
    updateChoice();
  });

  function onEdit(event) {
    const target = event.target;
    const id = target.closest?.('[data-song]')?.dataset.song;
    if (!id || !rows.has(id)) return;
    selectionError.textContent = '';
    if (target.dataset.pick) {
      if (event.type !== 'change') return;
      choose(id, target.checked);
    } else if (target.dataset.field) {
      const edit = draft.edits.get(id) || {};
      edit[target.dataset.field] =
        target.dataset.field === 'next'
          ? target.value.trim().replace(/[\r\n\t]+/g, ' ')
          : target.value;
      draft.edits.set(id, edit);
    } else return;
    setAlert('');
    updateChoice();
  }
  list.addEventListener('change', onEdit);
  list.addEventListener('input', onEdit);
  createInput.addEventListener('change', () => {
    draft.create = !journey && createInput.checked;
    updateChoice();
  });
  more.addEventListener('click', async () => {
    if (busy) return;
    selectionError.textContent = '';
    const firstHidden = [...nodes.values()].find(node => node.box.hidden)?.input;
    if (!reveal) {
      reveal = true;
      showRows();
      firstHidden?.focus({ preventScroll: true });
      if (!cursor) return;
    }
    busy = true;
    more.disabled = true;
    updateChoice();
    try {
      const before = rows.size;
      await loadMore();
      showRows();
      [...nodes.values()][before]?.input.focus({ preventScroll: true });
    } catch (error) {
      setAlert(error.message || 'More songs could not be read.');
    } finally {
      busy = false;
      more.disabled = false;
      updateChoice();
    }
  });

  // ---- Details read while the picker is open --------------------------------
  // The lead's watcher follows a reading. When it ends, the loaded songs are
  // read again: details change in place; a changed choice is marked on its row.
  let refreshing = false;
  async function refreshRows() {
    if (refreshing || !dialog.open) return;
    refreshing = true;
    try {
      const fresh = new Map((await activeRows()).map(row => [row.id, row]));
      const pages = Math.ceil(Math.max(0, rows.size - fresh.size) / PAGE) || 1;
      let at = '';
      for (let i = 0; i < pages; i++) {
        const query = new URLSearchParams({ page_size: String(PAGE) });
        if (at) query.set('cursor', at);
        const page = await readPage(query);
        for (const row of page.rows || []) if (!fresh.has(row.id)) fresh.set(row.id, row);
        at = String(page.next_cursor || '');
        if (!at) break;
      }
      for (const [id, before] of rows) {
        const after = fresh.get(id);
        if (!after) continue;
        if (rowChanged(before, after)) changedElsewhere.set(id, after);
        else rows.set(id, { ...before, facts: after.facts, app: after.app });
        paint(rows.get(id));
      }
    } catch (_) {
      /* The rows keep what they showed; review reads each song again. */
    } finally {
      refreshing = false;
    }
  }
  let wasReading = fillRunning(baseLearning(view.workspace_id)?.state()?.summary?.fill);
  const onLearning = event => {
    if (event?.detail?.workspaceId !== view.workspace_id) return;
    const reading = fillRunning(baseLearning(view.workspace_id)?.state()?.summary?.fill);
    if (wasReading && !reading) void refreshRows();
    wasReading = reading;
  };
  doc.addEventListener(BASE_LEARNING_EVENT, onLearning);

  // ---- Review ---------------------------------------------------------------
  // Each song the review names is read again first. A changed choice sends the
  // person back to the list with that song as it is now; a details refresh does
  // not.
  async function settle(changes) {
    const ids = [
      ...new Set([...changes.patches.map(p => p.row.id), ...changes.make.map(r => r.id)])
    ];
    const reads = await limited(ids, id =>
      client
        .request(`/projects/${encodeURIComponent(id)}`)
        .then(detail => {
          if (detail?.provider_read_only) throw new Error(CHANGED);
          return detail?.row || null;
        })
        .catch(error => {
          if (error?.message === CHANGED) throw error;
          // Gone is a change; a read that failed is not: check again later.
          if (error?.status === 404) return null;
          throw new Error(`These ${songs} could not be checked just now. Try again.`);
        })
    );
    ids.forEach((id, i) => {
      const before = rows.get(id);
      const after = reads[i];
      if (rowChanged(before, after)) {
        if (after) changedElsewhere.set(id, after);
        else gone.add(id);
      } else rows.set(id, { ...before, facts: after.facts, app: after.app });
    });
  }
  // A song changed elsewhere is taken as it is now. The person's own tick on
  // it stays; an untouched one follows the song's new status.
  function adopt(id, after) {
    const node = nodes.get(id);
    rows.set(id, after);
    if (!touched.has(id)) {
      if (after.status === 'active') draft.selected.add(id);
      else draft.selected.delete(id);
      if (node) node.input.checked = draft.selected.has(id);
    }
    paint(after);
  }

  async function toReview() {
    let changes = updateChoice();
    if (!changes.changed) {
      setAlert('Choose a change to review.');
      return;
    }
    // Songs a reading's refresh found changed, and any the re-read finds now,
    // are taken as they are and shown before anything is reviewed.
    await settle(changes);
    const stale = changedElsewhere.size + gone.size;
    if (stale) {
      for (const [id, after] of changedElsewhere) {
        adopt(id, after);
        noted.add(id);
        const node = nodes.get(id);
        if (node) node.box.hidden = false;
      }
      changedElsewhere.clear();
      // A song gone from the library leaves the list and the draft.
      for (const id of gone) {
        rows.delete(id);
        draft.selected.delete(id);
        draft.edits.delete(id);
        nodes.get(id)?.box.remove();
        nodes.delete(id);
      }
      librarySize = Math.max(0, librarySize - gone.size);
      gone.clear();
      filter.value = '';
      reveal = true;
      showRows();
      changes = updateChoice();
      setAlert(
        `${many(stale, lowerNoun(words), songs)} changed since you opened this list. Check ${stale === 1 ? 'it' : 'them'}, then review again.`
      );
      return;
    }
    changes = updateChoice();
    const work = changes.make.length
      ? workspacePlan(
          changes.make,
          (await loadSetupRows(client, { entryIDs: changes.make.map(r => r.id) })).rows,
          words
        )
      : { create: [], already: [], excluded: [] };
    const plan = work.create.length ? await loadStaffingPlan(client) : null;
    const teams = staffingPlan(plan, work.create);
    pending = { changes, work, teams, staff: teams.some(t => t.kind !== 'blocked') };
    drawReview();
  }

  function reviewRow(row, actions) {
    const line = make('div', 'active-songs-line');
    const name = make('span', 'active-song__name');
    const path = make('small', 'active-song__path');
    showPath(path, row);
    name.append(make('b', '', row.name), make('small', '', row.app || ''), path);
    const what = make('span', 'active-songs-what');
    for (const action of actions) what.append(make('span', '', action));
    line.append(name, what);
    return { line, what };
  }

  function drawReview() {
    const { changes, work, teams } = pending;
    review.replaceChildren();
    review.append(make('p', '', reviewSummary(changes, work.create, words)));
    const box = make('div', 'active-songs-box');
    const creating = new Set(work.create.map(item => item.row.id));
    // On the Map before or now: a song put on hold keeps its workspace too.
    const keeping = new Set(work.already.map(item => item.row.id));
    for (const row of rows.values()) if (onMap(row)) keeping.add(row.id);
    const named = new Map();
    for (const { row, patch } of changes.patches) named.set(row.id, { row, patch });
    for (const item of work.create)
      if (!named.has(item.row.id)) named.set(item.row.id, { row: item.row });
    // Each song's lines as reviewed; the save marks these same lines (drawSaving).
    pending.songs = [];
    for (const [id, { row, patch }] of named) {
      const fields = [];
      if (patch?.status === 'active') fields.push('Make active');
      if (patch?.status === 'on_hold') fields.push('Put on hold');
      fields.push(...detailChanges(patch, stages));
      const makes = creating.has(id);
      const keep = !makes && keeping.has(id) && Boolean(patch?.status);
      pending.songs.push({ row, fields, keep, creating: makes });
      const workspace = makes ? ['Create workspace'] : keep ? ['Keep workspace'] : [];
      box.append(reviewRow(row, [...fields, ...workspace]).line);
    }
    review.append(box);
    if (work.excluded.length) {
      const left = make('div', 'active-songs-box active-songs-excluded');
      left.append(
        make('h3', '', `No workspace for ${many(work.excluded.length, lowerNoun(words), songs)}`)
      );
      for (const item of work.excluded) {
        const line = make('p');
        line.append(make('b', '', item.row.name + ' · '), item.reason);
        left.append(line);
      }
      left.append(make('small', '', 'They still become active. Nothing else about them changes.'));
      if (
        reviewTools &&
        view.music_tools?.format &&
        work.excluded.some(
          ({ row, setup }) =>
            row.format === view.music_tools.format &&
            row.can_check_tools &&
            ['unsupported_format', 'project_provider_unavailable'].includes(setup?.state)
        )
      ) {
        const tools = make('button', '', `Review ${view.music_tools.display_name} plugin`);
        tools.type = 'button';
        tools.addEventListener('click', reviewForTools);
        left.append(tools);
      }
      review.append(left);
    }
    if (teams.length) {
      const staff = make('div', 'active-songs-box');
      const canStaff = teams.some(t => t.kind !== 'blocked');
      const names = [...new Set(teams.filter(t => t.kind !== 'blocked').map(t => t.name))];
      const lines = make('div');
      const drawLines = () => {
        lines.replaceChildren(
          ...teams.map(team => make('small', '', staffingLine(team, pending.staff, words)))
        );
      };
      if (canStaff) {
        const label = make('label', 'active-songs-create');
        const input = make('input');
        input.type = 'checkbox';
        input.checked = pending.staff;
        input.addEventListener('change', () => {
          pending.staff = input.checked;
          drawLines();
        });
        const text = make('span');
        text.append(make('b', '', `Include ${names.join(' and ')}`), lines);
        label.append(input, text);
        staff.append(label);
      } else {
        staff.append(lines);
      }
      drawLines();
      review.append(staff);
    }
    pending.note = changes.held.length
      ? `${songs[0].toUpperCase() + songs.slice(1)} on hold keep their workspaces and history. Your project files stay unchanged. No tickets start and no AI model runs.`
      : 'Your project files stay unchanged. No tickets start and no AI model runs.';
    review.append(make('p', 'active-songs-note', pending.note));
    mode = 'review';
    skip.hidden = true;
    pick.hidden = true;
    result.hidden = progress.hidden = true;
    review.hidden = false;
    back.textContent = 'Back';
    submit.textContent = saveLabel(work.create);
    submit.disabled = false;
    setAlert('');
    heading('Review changes');
  }

  // The installer is a separate modal. Keep this unsaved draft, then
  // check song availability and staffing again on a fresh review press.
  async function reviewForTools() {
    if (busy || !current()) return;
    busy = reviewingTools = true;
    await new Promise(resolve => {
      dialog.addEventListener('close', resolve, { once: true });
      dialog.close();
    });
    let issue;
    try {
      if (current()) await reviewTools();
    } catch (error) {
      issue = error.message;
    }
    busy = reviewingTools = false;
    if (!current()) {
      doc.removeEventListener(BASE_LEARNING_EVENT, onLearning);
      dialog.remove();
      return;
    }
    dialog.showModal();
    toPick();
    if (issue) setAlert(issue);
  }

  function toPick() {
    mode = 'pick';
    pending = null;
    review.hidden = true;
    result.hidden = progress.hidden = true;
    pick.hidden = false;
    skip.hidden = false;
    back.textContent = journey ? 'Back' : 'Cancel';
    submit.textContent = 'Review changes';
    submit.hidden = false;
    setAlert('');
    heading(offer.label || 'Choose active songs');
    updateChoice();
  }

  // ---- While it saves ---------------------------------------------------------
  // The review's own lines, each marked as the save reaches it, under a count
  // of the workspaces ready so far. Nothing here writes: runSave tells it.
  let saving = null;
  function drawSaving() {
    const { songs, teams, staff, note } = pending;
    const assistantOf = id =>
      (staff &&
        teams.find(t => t.kind !== 'blocked' && t.items.some(item => item.row.id === id))?.name) ||
      '';
    const tally = make('p', 'active-songs-tally');
    tally.setAttribute('role', 'status');
    // The count above says it in words.
    const bar = make('progress', 'active-songs-bar');
    bar.setAttribute('aria-hidden', 'true');
    const box = make('div', 'active-songs-box');
    const lines = new Map();
    for (const song of songs) {
      const { line, what } = reviewRow(song.row, []);
      box.append(line);
      lines.set(song.row.id, {
        plan: {
          fields: song.fields,
          keep: song.keep,
          creating: song.creating,
          assistant: assistantOf(song.row.id)
        },
        line,
        what
      });
    }
    // The count stays in view while the list scrolls to the song being made.
    const head = make('div', 'active-songs-progress-head');
    head.append(tally, bar);
    progress.replaceChildren(head, box, make('p', 'active-songs-note', note));
    saving = { lines, tally, bar, total: songs.filter(song => song.creating).length };
    bar.hidden = !saving.total;
    mode = 'saving';
    pick.hidden = review.hidden = result.hidden = true;
    progress.hidden = false;
    back.textContent = 'Back';
    submit.hidden = false;
    submit.textContent = 'Saving…';
    heading(savingTitle(saving.total));
    paintSaving();
  }

  // One song's lines as they stand now (every song's, with no id), then the
  // count. The song whose workspace or assistant is being made is kept in view.
  function paintSaving(id) {
    if (!saving || !saveState) return;
    const stepsOf = songID =>
      savingSteps(saving.lines.get(songID).plan, saveLines(saveState, songID));
    for (const songID of id && saving.lines.has(id) ? [id] : saving.lines.keys()) {
      const { line, what } = saving.lines.get(songID);
      const steps = stepsOf(songID);
      what.replaceChildren(
        ...steps.map(step => {
          const node = make('span', 'active-songs-step', step.label);
          node.dataset.state = step.state;
          node.append(make('span', 'active-songs-step__state', ` (${STEP_WORDS[step.state]})`));
          return node;
        })
      );
      const now = steps.some(step => makingStep(step) && step.state === 'working');
      const started = now && !line.hasAttribute('data-current');
      line.toggleAttribute('data-current', now);
      if (started) line.scrollIntoView?.({ block: 'nearest' });
    }
    const tally = savingTally([...saving.lines.keys()].map(stepsOf));
    const text = savingSummary(tally);
    if (saving.tally.textContent !== text) saving.tally.textContent = text;
    saving.bar.max = tally.steps || 1;
    saving.bar.value = tally.done;
  }

  // ---- Save -----------------------------------------------------------------
  // The field writes, then each team's workspaces (active-songs-save.js).
  async function save(retry = false) {
    if (busy) return;
    busy = true;
    submit.disabled = back.disabled = close.disabled = true;
    setAlert('');
    let outcome;
    try {
      if (!current() || !dialog.open) throw new Error(CHANGED);
      if (!retry) saveState = newSave({ ...pending, dismissSetup: view.setup === 'result' });
      drawSaving();
      outcome = await runSave(saveState, {
        client,
        retry,
        shouldContinue: () => dialog.open,
        onProgress: paintSaving
      });
    } catch (error) {
      if (saveState) saveState.error = error?.message || CHANGED;
      outcome = saveState
        ? summarizeSave(saveState)
        : {
            complete: false,
            failed: [],
            unsaved: [],
            skipped: [],
            error: error?.message || CHANGED
          };
    } finally {
      busy = false;
      close.disabled = false;
    }
    if (outcome.complete) {
      if (!journey) rememberCreate(view.workspace_id, draft.create);
      message = outcomeMessage(outcome, words);
      // New workspaces stay on screen a moment, so the last one is seen ready.
      // Closing meanwhile is fine: everything is saved.
      if (saving?.total && mode === 'saving') {
        paintSaving();
        await pause(FINISHED_BEAT);
      }
      if (dialog.open) dialog.close('next');
      return;
    }
    drawResult(outcome);
  }

  function drawResult(outcome) {
    mode = 'result';
    result.replaceChildren();
    const done = outcomeMessage(outcome, words);
    result.append(make('p', '', `Confirmed so far: ${done}.`));
    const list = make('ul');
    const add = text => list.append(make('li', '', text));
    if (outcome.skipped.length)
      add(
        `${outcome.skipped.join(', ')} changed somewhere else, so ${outcome.skipped.length === 1 ? 'it was' : 'they were'} not changed here.`
      );
    if (outcome.unsaved.length) add(`Not confirmed yet: ${outcome.unsaved.join(', ')}.`);
    for (const { item, waiting } of outcome.failed) {
      if (waiting) add(`${item.name}: not set up yet.`);
      else if (item.stage === 'staffing')
        add(
          `${item.name}: its workspace is on the Map, but the assistant is not confirmed (${failureWords(item.message)}).`
        );
      else add(`${item.name}: no workspace confirmed yet (${failureWords(item.message)}).`);
    }
    if (outcome.error) add(`Not confirmed: ${failureWords(outcome.error)}.`);
    result.append(list);
    result.append(
      make(
        'p',
        'active-songs-note',
        'Try again reads each song first and sends only what is unfinished. Nothing confirmed is sent twice.'
      )
    );
    pick.hidden = review.hidden = progress.hidden = true;
    result.hidden = false;
    back.textContent = 'Close';
    back.disabled = false;
    const retryable = outcome.unsaved.length || outcome.failed.length || outcome.error;
    submit.textContent = 'Try again';
    submit.hidden = !retryable;
    submit.disabled = !retryable;
    message =
      done === 'nothing yet'
        ? 'Nothing was confirmed. Check the current records before trying again.'
        : `Saved in part: ${done}. Check the current records before trying again.`;
    heading('Some changes were not saved');
  }

  // ---- Wiring ---------------------------------------------------------------
  back.addEventListener('click', () => {
    if (busy) return;
    if (mode === 'review') toPick();
    else dialog.close(mode === 'pick' ? 'back' : '');
  });
  close.addEventListener('click', () => {
    if (!busy) dialog.close();
  });
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('keydown', event => {
    if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (busy || submit.disabled) return;
    if (mode === 'pick') {
      busy = true;
      submit.disabled = true;
      toReview()
        .catch(error => setAlert(error?.message || 'These songs could not be checked. Try again.'))
        .finally(() => {
          busy = false;
          if (mode === 'pick') updateChoice();
        });
    } else if (mode === 'review') void save(false);
    else if (mode === 'result') void save(true);
  });
  dialog.addEventListener('close', () => {
    if (reviewingTools) return;
    doc.removeEventListener(BASE_LEARNING_EVENT, onLearning);
    dialog.remove();
    if (journey) {
      if (dialog.returnValue === 'back') void journey.go('folders');
      else if (dialog.returnValue === 'next') void journey.go('studio', message);
      else void journey.leave(message);
      return;
    }
    if (message) {
      void done(message);
      return;
    }
    // After the dialog's own key handling, so Escape lands here too. The
    // Overview may have drawn itself again meanwhile: the same press, then.
    const press = trigger.dataset?.homePress || '';
    setTimeout(() => {
      const target = trigger.isConnected
        ? trigger
        : (press && doc.querySelector(`.home-experience [data-home-press="${press}"]`)) ||
          doc.querySelector('.home-experience-actions > button');
      target?.focus();
    }, 0);
  });

  doc.body.append(dialog);
  dialog.showModal();
  heading(offer.label || 'Choose active songs');
  submit.disabled = true;
  busy = true;
  chosen.textContent = `Reading your ${songs}…`;
  filter.disabled = true;
  loadFirst()
    .then(() => {
      busy = filter.disabled = false;
      showRows();
      updateChoice();
    })
    .catch(error => {
      busy = false;
      counts.hidden = true;
      setAlert(error?.message || 'Your songs could not be read. Close this and try again.');
    });
  return dialog;
}
