// The folders on this Mac can follow the Songs list's groups
// (home-songs-folders). The Songs list's foot says so when grouped by Year or
// by Folder and something would move; its link opens a picture of one linked
// folder, Now beside After, as a view of the Songs dialog (the list steps
// aside and comes back where it was). The server draws the picture from the
// Home's saved list with no model and no manager; nothing moves until the
// owner presses. Names are text from disk, set as text; no path reaches the
// page.
import { lowerNoun } from './library-open.js';

const text = value => (typeof value === 'string' ? value.trim() : '');
const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
const noun = (words, n) => lowerNoun(words, { plural: n !== 1 });
const songs = (words, n) => `${n} ${noun(words, n)}`;
const folders = n => `${n} ${n === 1 ? 'folder' : 'folders'}`;

/** The groupings under which the foot offers to make the folders match. */
export const FOLDER_GROUPINGS = Object.freeze(['year', 'folder']);

/** Why a linked folder's folders cannot move from here, in the owner's words. */
export function unableText(reason, label = '') {
  const folder = text(label) || 'This linked folder';
  switch (reason) {
    case 'read_only':
      return 'This Base can’t be changed right now, so its folders can’t move.';
    case 'not_this_mac':
      return 'Folders move only from Ori on the Mac that holds them.';
    case 'not_browsable':
      return `Files can’t open ${folder}, so its folders can’t move from here.`;
    case 'away':
      return `${folder} isn’t connected right now, so its folders can’t move.`;
    case 'protected':
      return `${folder} is protected, so its folders can’t move.`;
    default:
      return reason ? 'Its folders can’t move right now.' : '';
  }
}

/**
 * The Songs list's foot line: shown while grouped by Year or by Folder and a
 * linked folder has something to move. The link is disabled, with one line
 * that says why, when no such folder can move from here.
 */
export function foldersLineView(answer, { grouping = '', open = false } = {}) {
  const list = (Array.isArray(answer?.folders) ? answer.folders : []).filter(
    folder => text(folder?.root_id) && count(folder?.moves)
  );
  if (open || !FOLDER_GROUPINGS.includes(grouping) || !list.length) return { visible: false };
  const able = list.filter(folder => !text(folder.unable));
  return {
    visible: true,
    text: 'The folders on this Mac can follow these groups. Nothing moves until you say so.',
    button: 'Make the folders match',
    disabled: !able.length,
    reason: able.length ? '' : unableText(list[0].unable, list[0].label),
    folders: list
  };
}

/** Why one loose song stays where it is. */
export function stayReason(stay, words) {
  const into = text(stay?.into);
  switch (stay?.reason) {
    case 'away':
      return 'its folder wasn’t found at the last scan';
    case 'no_save_date':
      return 'it has no save date, so it has no year';
    case 'pair':
      return `it looks like a version of another ${noun(words, 1)} here; review them first`;
    case 'name_taken':
      return `${into || 'its folder'} already holds a folder with its name`;
    case 'song_named':
      return `a project folder is already named ${into || 'that'}`;
    case 'limit':
      return 'one move takes at most 500 folders; make the folders match again for the rest';
    case 'side_by_side':
      return 'its project sits beside others in one folder, and moving that folder would move them too';
    default:
      return 'it stays where it is';
  }
}

/** What one folder of the move says, ticked or not. */
export function destinationText(dest, ticked, words) {
  const n = Array.isArray(dest?.songs) ? dest.songs.length : 0;
  const older = dest?.kind === 'older';
  const what = older ? `${n} older ${n === 1 ? 'version' : 'versions'}` : songs(words, n);
  const state = dest?.new ? 'new folder' : 'already there';
  return ticked
    ? `${text(dest?.name)} · ${state} · ${what} ${n === 1 ? 'moves' : 'move'} in`
    : `${text(dest?.name)} · not made · ${what} ${n === 1 ? 'stays' : 'stay'} where ${n === 1 ? 'it is' : 'they are'}`;
}

/** The ticked folders, and how many folders move into them. */
export function ticked(picture, unticked) {
  const off = unticked instanceof Set ? unticked : new Set(unticked || []);
  const on = (Array.isArray(picture?.destinations) ? picture.destinations : []).filter(
    dest => !off.has(dest.id)
  );
  return {
    destinations: on,
    moves: on.reduce((sum, dest) => sum + (Array.isArray(dest.songs) ? dest.songs.length : 0), 0)
  };
}

/** The button's words: how many folders would move. */
export function moveLabel(n) {
  return `Move ${folders(n)}`;
}

/** One line that says how many go where: "4 into 2025, 4 into 2024 and 6 into Older versions." */
export function planLine(picture, unticked) {
  const on = ticked(picture, unticked).destinations;
  if (!on.length) return 'Every folder is unticked, so nothing would move.';
  const parts = on.map((dest, index) => {
    const n = dest.songs.length;
    return index === 0 ? `${folders(n)} go into ${dest.name}` : `${n} into ${dest.name}`;
  });
  const last = parts.pop();
  return `${parts.length ? `${parts.join(', ')} and ${last}` : last}.`;
}

/** Which scan the picture is drawn from. */
export function scanText(at, locale = undefined) {
  const when = text(at) ? new Date(at) : null;
  if (!when || Number.isNaN(when.getTime()))
    return 'Drawn from what Ori last saved about this folder. Nothing has moved.';
  const date = when.toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' });
  const time = when.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return `Drawn from the scan of ${date} at ${time}. Nothing has moved.`;
}

const quoted = names => {
  const marks = names.map(name => `“${name}”`);
  return marks.length < 2 ? marks.join('') : `${marks.slice(0, -1).join(', ')} and ${marks.at(-1)}`;
};

/**
 * What the view says while folders move: each one moves and is recorded in
 * turn, about fifteen a second, so a long move says it takes a while.
 */
export function workingText(doing, n) {
  const what = n ? `${doing} ${folders(n)}…` : `${doing} the folders…`;
  if (n > 150) return `${what} This can take a minute. Keep this window open.`;
  if (n > 40) return `${what} This takes a few seconds. Keep this window open.`;
  return what;
}

/** The set-up songs that move, for the line about closing them first. */
export function setUpMoving(picture, unticked) {
  return ticked(picture, unticked)
    .destinations.flatMap(dest => dest.songs)
    .filter(song => song?.set_up)
    .map(song => text(song.name))
    .filter(Boolean);
}

/**
 * The line a move in Files shows about a set-up song: close it in its
 * application first, or it may be saved back to the old place.
 */
export function closeFirstLine(names, app = '') {
  if (!names.length) return '';
  return `Close ${quoted(names)}${app ? ` in ${app}` : ''} first, or ${names.length === 1 ? 'it' : 'they'} may be saved back to the old place.`;
}

/** The picture's facts in words, for a screen reader. */
export function pictureSummary(picture, unticked, words) {
  const label = text(picture?.label) || 'This linked folder';
  const now = (picture?.folders || []).map(
    folder => `${folder.name} with ${songs(words, folder.songs)}`
  );
  const loose = count(picture?.loose);
  if (loose) now.push(`${folders(loose)} directly inside`);
  const on = ticked(picture, unticked);
  const after = (picture?.destinations || []).map(dest =>
    destinationText(dest, on.destinations.includes(dest), words)
  );
  const stays = (picture?.stays || []).length;
  return `Now ${label} holds ${now.join(', ') || 'no songs'}. After the move: ${after.join('; ')}.${
    stays ? ` ${songs(words, stays)} stay where they are.` : ''
  }`;
}

function node(tag, className = '', value = '') {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value) element.textContent = value;
  return element;
}

function button(label, className = 'modern-btn modern-btn-secondary') {
  const element = node('button', className, label);
  element.type = 'button';
  return element;
}

function songList(names, words) {
  const list = node('ul', 'folders-songs');
  for (const song of names) {
    const item = node('li', '', text(song?.name) || `Unnamed ${noun(words, 1)}`);
    if (song?.set_up)
      item.append(' ', node('span', 'folders-note', '(set up: its workspace follows)'));
    list.append(item);
  }
  return list;
}

/** The chooser when the Home has several linked folders with something to move. */
function renderChooser(section, view, on) {
  section.append(
    node('p', 'folders-note', 'Choose the linked folder to see after the move. Nothing moves yet.')
  );
  const list = node('ul', 'folders-choices');
  for (const folder of view.choices) {
    const item = node('li');
    const pick = button(`${text(folder.label)} · ${folders(count(folder.moves))} would move`);
    pick.dataset.foldersFocus = `choose:${folder.root_id}`;
    pick.disabled = Boolean(view.busy);
    pick.addEventListener('click', () => on.choose(folder.root_id));
    item.append(pick);
    if (text(folder.unable))
      item.append(' ', node('span', 'folders-note', unableText(folder.unable, folder.label)));
    list.append(item);
  }
  section.append(list);
}

/** Now: what the linked folder holds. */
function renderNow(picture, words) {
  const column = node('section', 'folders-column folders-now');
  column.setAttribute('aria-labelledby', 'projectLibraryFoldersNow');
  const title = node('h4', '', 'Now');
  title.id = 'projectLibraryFoldersNow';
  column.append(title);
  const list = node('ul', 'folders-list');
  for (const folder of picture.folders || []) {
    const item = node('li', 'folders-row');
    item.append(node('strong', '', text(folder.name)), ` · ${songs(words, count(folder.songs))}`);
    list.append(item);
  }
  const loose = count(picture.loose) + count(picture.left_out);
  if (loose)
    list.append(node('li', 'folders-row', `${folders(loose)} directly inside, in no folder`));
  if (!list.children.length) list.append(node('li', 'folders-row', 'Nothing Ori lists'));
  column.append(list);
  return column;
}

/** After: the folders that stay, each folder the move fills with its tick, and what stays loose. */
function renderAfter(picture, view, on) {
  const { words } = view;
  const column = node('section', 'folders-column folders-after');
  column.setAttribute('aria-labelledby', 'projectLibraryFoldersAfter');
  const title = node('h4', '', 'After');
  title.id = 'projectLibraryFoldersAfter';
  column.append(title);
  const list = node('ul', 'folders-list');
  for (const folder of picture.folders || []) {
    const item = node('li', 'folders-row folders-stays');
    item.append(node('strong', '', text(folder.name)), ' · stays as it is');
    list.append(item);
  }
  const disabled = Boolean(view.busy || view.unable);
  for (const dest of picture.destinations || []) {
    const on_ = !view.unticked.has(dest.id);
    const item = node('li', `folders-row folders-dest${on_ ? '' : ' is-off'}`);
    const id = `projectLibraryFoldersTick-${dest.id}`;
    const box = node('input');
    box.type = 'checkbox';
    box.id = id;
    box.checked = on_;
    box.disabled = disabled;
    box.dataset.foldersFocus = `tick:${dest.id}`;
    box.addEventListener('change', () => on.tick(dest.id, box.checked));
    const label = node('label', 'folders-dest-label', destinationText(dest, on_, words));
    label.htmlFor = id;
    item.append(box, label);
    if (dest.songs?.length) {
      const more = node('details', 'folders-dest-songs');
      more.append(
        node('summary', '', `Which ${dest.kind === 'older' ? 'older versions' : noun(words, 2)}`),
        songList(dest.songs, words)
      );
      item.append(more);
    }
    list.append(item);
  }
  column.append(list);
  const stays = Array.isArray(picture.stays) ? picture.stays : [];
  const leftOut = count(picture.left_out);
  if (stays.length || leftOut) {
    const box = node('div', 'folders-loose');
    box.append(node('h5', '', 'Stay where they are'));
    const loose = node('ul', 'folders-list');
    for (const stay of stays) {
      const item = node('li', 'folders-row');
      item.append(
        node('strong', '', text(stay.name) || `Unnamed ${noun(words, 1)}`),
        `: ${stayReason(stay, words)}`
      );
      loose.append(item);
    }
    if (leftOut)
      loose.append(
        node(
          'li',
          'folders-row',
          `${folders(leftOut)} this Base leaves out ${leftOut === 1 ? 'stays' : 'stay'} as ${leftOut === 1 ? 'it is' : 'they are'}.`
        )
      );
    box.append(loose);
    if (picture.pairs && view.reviewURL) {
      const review = node('a', 'modern-btn modern-btn-secondary modern-btn-sm', 'Open the review');
      review.href = view.reviewURL;
      box.append(
        node(
          'p',
          'folders-note',
          'Folders that look like versions of one song stay together until you review them.'
        ),
        review
      );
    }
    column.append(box);
  }
  return column;
}

/**
 * Draws the folders view into its section. view: { choices, picture,
 * unticked (Set), words, app, busy, message, unable, reviewURL, receipt,
 * restore }; on: { choose(rootID), tick(id, on), press(), close(), back(),
 * undo() }. Keyboard focus comes back to the control that was pressed.
 */
export function renderFolders(section, view, on) {
  const focused =
    view.restore ||
    (section.contains?.(document.activeElement)
      ? document.activeElement?.dataset?.foldersFocus || ''
      : '');
  section.replaceChildren();
  const picture = view.picture;
  const head = node('div', 'folders-head');
  const title = node(
    'h3',
    '',
    picture ? `Make the folders in ${text(picture.label)} match` : 'Make the folders match'
  );
  title.id = 'projectLibraryFoldersTitle';
  title.tabIndex = -1;
  title.dataset.foldersFocus = 'title';
  head.append(title);
  section.append(head);
  const said = node('p', 'folders-result', view.message || '');
  said.setAttribute('role', 'status');
  said.setAttribute('aria-live', 'polite');
  section.append(said);
  if (view.receipt) {
    renderReceipt(section, view, on);
  } else if (!picture && view.choices?.length) {
    renderChooser(section, view, on);
  } else if (picture) {
    const words = view.words;
    const summary = node('p', 'visually-hidden', pictureSummary(picture, view.unticked, words));
    section.append(summary);
    const grid = node('div', 'folders-picture');
    grid.setAttribute('aria-hidden', 'false');
    grid.append(renderNow(picture, words), renderAfter(picture, view, on));
    section.append(grid);
    const plan = ticked(picture, view.unticked);
    section.append(node('p', 'folders-plan', planLine(picture, view.unticked)));
    const close = closeFirstLine(setUpMoving(picture, view.unticked), view.app);
    if (close) section.append(node('p', 'folders-note', close));
    if (view.unable)
      section.append(node('p', 'folders-unable', unableText(view.unable, picture.label)));
    section.append(node('p', 'folders-note', scanText(picture.scanned_at)));
    const actions = node('div', 'folders-actions');
    const move = button(moveLabel(plan.moves), 'modern-btn modern-btn-primary');
    move.dataset.foldersFocus = 'move';
    move.disabled = Boolean(view.busy || view.unable || !plan.moves);
    move.addEventListener('click', () => on.press());
    const leave = button('Leave the folders alone');
    leave.dataset.foldersFocus = 'leave';
    leave.addEventListener('click', () => on.close());
    actions.append(move, leave);
    if (view.choices?.length > 1) {
      const back = button('Another linked folder');
      back.dataset.foldersFocus = 'back';
      back.disabled = Boolean(view.busy);
      back.addEventListener('click', () => on.back());
      actions.append(back);
    }
    section.append(actions);
  } else {
    const actions = node('div', 'folders-actions');
    const leave = button('Back to the list');
    leave.dataset.foldersFocus = 'leave';
    leave.addEventListener('click', () => on.close());
    actions.append(leave);
    section.append(actions);
  }
  const again =
    focused &&
    [...(section.querySelectorAll?.('[data-folders-focus]') || [])].find(
      element => element.dataset.foldersFocus === focused
    );
  if (again && !again.disabled) again.focus();
  else if (focused) title.focus();
}

/** One outcome that did not move, said with its reason. */
function stayedDetail(outcome) {
  const why = text(outcome?.message);
  return `“${text(outcome?.name) || 'A folder'}” stayed where it is${why ? `: ${why.replace(/\.$/, '')}` : ''}.`;
}

/**
 * What a press did: "14 folders moved", with Undo all while it can be undone,
 * and each folder that stayed by name with why.
 */
export function movedReceipt(answer) {
  const moved = count(answer?.moved);
  const total = count(answer?.total);
  const outcomes = Array.isArray(answer?.outcomes) ? answer.outcomes : [];
  const details = outcomes.filter(outcome => outcome?.result !== 'moved').map(stayedDetail);
  for (const outcome of outcomes)
    if (outcome?.result === 'moved' && text(outcome.message))
      details.push(`“${text(outcome.name)}”: ${text(outcome.message)}`);
  const unmatched = Array.isArray(answer?.unmatched) ? answer.unmatched.filter(text) : [];
  if (unmatched.length)
    details.push(
      `Ori could not match ${quoted(unmatched)} at the new place; ${unmatched.length === 1 ? 'it shows' : 'they show'} as not available until a Rescan finds ${unmatched.length === 1 ? 'it' : 'them'}.`
    );
  const line = answer?.undo;
  const undo =
    line && text(line.workspace_id) && text(line.dir_id) && text(line.move_id) ? line : null;
  let said;
  if (!moved) said = 'Nothing was moved.';
  else if (moved === total) said = `${folders(moved)} moved`;
  else said = `${moved} of ${folders(total)} moved`;
  return { text: said, undo, details };
}

/** What Undo all did: every folder back, or which stayed and why. */
export function undoneReceipt(answer) {
  const back = count(answer?.back);
  const notBack = count(answer?.not_back);
  const outcomes = Array.isArray(answer?.outcomes) ? answer.outcomes : [];
  const details = outcomes
    .filter(outcome => outcome?.result === 'stayed' || outcome?.result === 'kept')
    .map(outcome => (outcome.result === 'kept' ? text(outcome.message) : stayedDetail(outcome)))
    .filter(Boolean);
  let said;
  if (!notBack)
    said = `Undone: ${back === 1 ? 'the folder is' : `all ${back} folders are`} back where ${back === 1 ? 'it was' : 'they were'}`;
  else if (!back) said = 'Nothing was put back.';
  else said = `Undone: ${back} of ${folders(back + notBack)} put back`;
  return { text: said, undo: null, details };
}

/** After the press: what moved, with Undo all, and the way back to the list. */
function renderReceipt(section, view, on) {
  const receipt = view.receipt;
  const box = node('div', 'folders-receipt');
  const line = node('p', 'folders-receipt-line');
  line.append(node('strong', '', receipt.text));
  if (receipt.undo) {
    const undo = button('Undo all');
    undo.dataset.foldersFocus = 'undo';
    undo.disabled = Boolean(view.busy);
    undo.addEventListener('click', () => on.undo());
    line.append(' · ', undo);
  }
  box.append(line);
  for (const detail of receipt.details || []) box.append(node('p', 'folders-note', detail));
  const actions = node('div', 'folders-actions');
  const back = button('Back to the list', 'modern-btn modern-btn-primary');
  back.dataset.foldersFocus = 'leave';
  back.addEventListener('click', () => on.close());
  actions.append(back);
  box.append(actions);
  section.append(box);
}

/**
 * The folders view as the Songs dialog runs it. host: { request(path),
 * post(path, body), words(), app(), timeZone(), section(), reviewURL(),
 * closed(message, changed) }.
 */
export class FoldersView {
  constructor(host) {
    this.host = host;
    this.open = false;
    this.choices = [];
    this.picture = null;
    this.unable = '';
    this.unticked = new Set();
    this.busy = false;
    this.message = '';
    this.receipt = null;
    this.restore = '';
    this.changed = false;
  }

  /** Open on the folders the foot line counted: the picture when there is one, the chooser when several. */
  async begin(choices) {
    this.open = true;
    this.changed = false;
    this.receipt = null;
    this.message = '';
    this.choices = Array.isArray(choices) ? choices : [];
    this.picture = null;
    const able = this.choices.filter(folder => !text(folder.unable));
    if (this.choices.length === 1 || able.length === 1)
      await this.load((able[0] || this.choices[0]).root_id);
    else this.render();
    if (this.open) this.host.section()?.querySelector?.('#projectLibraryFoldersTitle')?.focus();
  }

  async load(rootID, { message } = {}) {
    let picture = null;
    try {
      const query = new URLSearchParams({ root: rootID, time_zone: this.host.timeZone() || 'UTC' });
      picture = await this.host.request(`/folders/match/picture?${query}`);
    } catch (error) {
      if (!this.open) return;
      this.message = error?.message || 'The picture could not be drawn. Nothing was moved.';
      this.picture = null;
      this.render();
      return;
    }
    if (!this.open) return;
    if (this.picture?.id !== picture.id) this.unticked = new Set();
    this.picture = picture;
    this.unable = picture.read_only ? 'read_only' : text(picture.unable);
    this.message = message ?? '';
    this.render();
  }

  render() {
    const section = this.host.section();
    if (!this.open || !section) return;
    renderFolders(
      section,
      {
        choices: this.choices,
        picture: this.picture,
        unticked: this.unticked,
        words: this.host.words(),
        app: this.host.app?.() || '',
        busy: this.busy,
        message: this.message,
        unable: this.unable,
        reviewURL: this.host.reviewURL?.() || '',
        receipt: this.receipt,
        restore: this.restore
      },
      {
        choose: rootID => void this.load(rootID),
        tick: (id, on) => {
          if (on) this.unticked.delete(id);
          else this.unticked.add(id);
          this.restore = `tick:${id}`;
          this.render();
          this.restore = '';
        },
        press: () => void this.press(),
        close: () => this.close(''),
        back: () => {
          this.picture = null;
          this.message = '';
          this.render();
        },
        undo: () => void this.undo()
      }
    );
  }

  /** The press: every ticked folder in one move. The picture names what it saw. */
  async press() {
    const picture = this.picture;
    if (this.busy || !picture || this.unable || !ticked(picture, this.unticked).moves) return;
    this.busy = true;
    this.restore = 'move';
    this.message = workingText('Moving', ticked(picture, this.unticked).moves);
    this.render();
    let answer = null;
    try {
      answer = await this.host.post('/folders/match', {
        root_id: picture.root_id,
        picture: picture.id,
        time_zone: this.host.timeZone() || 'UTC',
        unticked: [...this.unticked]
      });
    } catch (error) {
      this.busy = false;
      this.restore = '';
      if (error?.reason === 'picture_changed') {
        await this.load(picture.root_id, { message: error.message });
        return;
      }
      this.message = error?.message || 'Nothing was moved. Try again.';
      this.render();
      return;
    }
    this.busy = false;
    this.changed = this.changed || count(answer?.moved) > 0;
    this.message = '';
    this.receipt = movedReceipt(answer);
    this.restore = this.receipt.undo ? 'undo' : 'leave';
    this.render();
    this.restore = '';
  }

  /** Undo all: the same Undo Files offers for the move. */
  async undo() {
    const line = this.receipt?.undo;
    if (this.busy || !line) return;
    this.busy = true;
    this.restore = 'undo';
    this.message = workingText('Putting back', count(line.count));
    this.render();
    let answer = null;
    try {
      answer = await this.host.undoMove(line);
    } catch (error) {
      this.busy = false;
      this.message = error?.message || 'Undo did not go through. Nothing more was changed.';
      // A later move in this linked folder replaced this Undo: it is not
      // offered again (a folder that is away keeps it, to try when it is back).
      if (error?.status === 409 && /can no longer be undone/.test(error?.message || ''))
        this.receipt = { ...this.receipt, undo: null };
      this.render();
      return;
    }
    this.busy = false;
    this.changed = true;
    this.message = '';
    this.receipt = undoneReceipt(answer);
    this.restore = 'leave';
    this.render();
    this.restore = '';
  }

  close(message = '') {
    if (!this.open) return;
    this.open = false;
    this.busy = false;
    this.host.closed(message, this.changed);
  }
}
