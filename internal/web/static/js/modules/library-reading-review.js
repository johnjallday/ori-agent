// A linked folder's waiting reading, reviewed as pictures (home-songs-habits):
// a bar of where the songs sit, one picture for each thing found, one tick
// each, and how many songs the list will show afterwards. Ori drew every
// picture from the saved listing; names are folder names from the owner's disk
// or a manager's note, set as text and never parsed. Branches and entries are
// named by IDs the server issued, never by a path.
import { lowerNoun } from './library-open.js';

const REASONS = {
  template: 'templates',
  backup_or_older_version: 'backups or older versions',
  duplicate: 'duplicates',
  not_for_this_home: 'not for this Home',
  other: 'other reasons'
};

// A tile draws one square a song up to this many; the rest is a number.
export const MAX_SQUARES = 30;
// More groups than this show as "and N more".
export const MAX_TILES = 11;

const text = value => (typeof value === 'string' ? value.trim() : '');
// A rule is one line: runs of spaces and line breaks become one space, as
// the rule check saves it.
const oneLine = value => text(value).split(/\s+/).filter(Boolean).join(' ');
const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
const ids = value => (Array.isArray(value) ? value.filter(id => typeof id === 'string') : []);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const noun = (words, n) => lowerNoun(words, { plural: n !== 1 });
const songs = (words, n) => `${n} ${noun(words, n)}`;

export function reasonWords(reason) {
  return REASONS[reason] || REASONS.other;
}

function where(picture) {
  const name = text(picture?.name) || 'Unnamed folder';
  const inside = text(picture?.inside);
  return inside ? `${inside} / ${name}` : name;
}

/** A picture's title and its one-line count, as the owner reads them. */
export function pictureTitle(picture, words) {
  const n = count(picture?.count);
  switch (picture?.kind) {
    case 'groups': {
      const tiles = (picture.tiles || []).filter(tile => text(tile?.name)).length;
      const groups = tiles + count(picture.more_tiles);
      return {
        title: where(picture),
        detail: groups
          ? `${songs(words, n)} in ${plural(groups, 'group', 'groups')}`
          : songs(words, n)
      };
    }
    case 'left_out': {
      const folders = (picture.folders || []).length + count(picture.more_folders);
      const parts = [`${songs(words, n)} in ${plural(folders, 'folder', 'folders')}`];
      const stays = count(picture.stays);
      if (stays)
        parts.push(
          stays === 1
            ? '1 has its own workspace and stays'
            : `${stays} have their own workspaces and stay`
        );
      return { title: `Left out: ${reasonWords(picture.reason)}`, detail: parts.join(' · ') };
    }
    case 'loose':
      return {
        title: `Loose ${lowerNoun(words, { plural: true })} by the year they were last saved`,
        detail: songs(words, n)
      };
    case 'pairs': {
      const pairs = (picture.pairs || []).length;
      return {
        title: 'Older versions',
        detail: `${plural(n, 'folder looks', 'folders look')} like an older version of another ${noun(words, 1)} · ${plural(pairs, 'pair', 'pairs')}`
      };
    }
    default:
      return { title: 'Something else', detail: songs(words, n) };
  }
}

/** The ID of the folder of a pair that stays by default, "" for every one. */
export function pairDefault(pair) {
  return text(pair?.keep);
}

/** The folders of a pair that leave the list under a choice of what stays. */
export function pairLeaving(pair, keep) {
  if (!keep) return [];
  return (pair?.members || []).filter(member => text(member.id) !== keep && !member.set_up);
}

function savedDate(value) {
  const at = typeof value === 'string' && value ? new Date(value) : null;
  if (!at || Number.isNaN(at.getTime())) return 'no save date';
  return `saved ${at.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}`;
}

/** Why a pair keeps every folder until the owner chooses, in one sentence. */
export function pairWhy(pair) {
  const members = pair?.members || [];
  switch (pair?.why) {
    case 'same_time':
      return 'Both were saved at the same time, so Ori can’t tell which is older. Choose one to leave out, or keep both.';
    case 'several':
      return `${members.length} folders share one name. Choose the one to keep, or keep them all.`;
    case 'set_up': {
      const older = members.find(member => member.set_up);
      return `${text(older?.name) || 'The older one'} has its own workspace, so it stays.`;
    }
    default:
      return '';
  }
}

/**
 * The buttons a pair offers under a choice: the other way round and keep
 * both for two folders, keep only one for more. Each is {label, keep}.
 */
export function pairOptions(pair, keep) {
  const members = pair?.members || [];
  const named = member => text(member.name) || 'Unnamed folder';
  if (members.length === 2) {
    const [a, b] = members;
    if (keep) {
      // The other way round leaves out the one that stays now: never a
      // folder with its own workspace.
      const [kept, other] = keep === text(a.id) ? [a, b] : [b, a];
      const options = [];
      if (!kept.set_up) options.push({ label: 'The other way round', keep: text(other.id) });
      options.push({ label: 'Keep both', keep: '' });
      return options;
    }
    const options = [];
    if (!b.set_up) options.push({ label: `Leave out ${named(b)}`, keep: text(a.id) });
    if (!a.set_up) options.push({ label: `Leave out ${named(a)}`, keep: text(b.id) });
    return options;
  }
  const options = members
    .filter(member => text(member.id) !== keep)
    .map(member => ({ label: `Keep only ${named(member)}`, keep: text(member.id) }));
  if (keep) options.push({ label: 'Keep them all', keep: '' });
  return options;
}

/** One bar segment a picture: its words say where those songs sit. */
export function barParts(review, words) {
  const parts = [];
  for (const picture of review?.pictures || []) {
    const n = count(picture?.count);
    if (!n) continue;
    let label = '';
    switch (picture.kind) {
      case 'groups':
        label = `${n} in ${where(picture)}`;
        break;
      case 'left_out':
        label = `${n} left out, ${reasonWords(picture.reason)}`;
        break;
      case 'loose':
        label = `${n} loose`;
        break;
      case 'pairs':
        label = `${n} older ${n === 1 ? 'version' : 'versions'}`;
        break;
      default:
        label = `${n} other`;
    }
    parts.push({ id: text(picture.id), kind: picture.kind, count: n, label });
  }
  return { parts, total: parts.reduce((sum, part) => sum + part.count, 0), noun: noun(words, 2) };
}

/**
 * The loose songs by the year they were last saved, in the owner's own zone
 * (as Group by Year reads it), oldest first; songs with no save date last.
 */
export function looseYears(saved) {
  const years = new Map();
  let none = 0;
  for (const value of Array.isArray(saved) ? saved : []) {
    const at = typeof value === 'string' && value ? new Date(value) : null;
    if (!at || Number.isNaN(at.getTime())) {
      none++;
      continue;
    }
    const year = String(at.getFullYear());
    years.set(year, (years.get(year) || 0) + 1);
  }
  const out = [...years.entries()]
    .sort((a, b) => Number(a[0]) - Number(b[0]))
    .map(([year, n]) => ({ year, count: n }));
  if (none) out.push({ year: '', count: none });
  return out;
}

/** Every picture's facts in words, for a screen reader and a narrow window. */
export function pictureWords(picture, words) {
  switch (picture?.kind) {
    case 'groups': {
      const tiles = (picture.tiles || []).map(
        tile => `${text(tile.name) || 'Not in a group folder'}: ${songs(words, count(tile.count))}`
      );
      const more = count(picture.more_tiles);
      if (more) tiles.push(`and ${plural(more, 'more group', 'more groups')}`);
      return tiles.join(' · ');
    }
    case 'left_out': {
      const folders = (picture.folders || []).map(folder => {
        const parts = [`${where(folder)}: ${songs(words, count(folder.count))}`];
        if (folder.out_of_date) parts.push('changed since it was suggested');
        return parts.join(', ');
      });
      const more = count(picture.more_folders);
      if (more) folders.push(`and ${plural(more, 'more folder', 'more folders')}`);
      return folders.join(' · ');
    }
    case 'loose':
      return looseYears(picture.saved)
        .map(year => `${year.year || 'No save date'}: ${songs(words, year.count)}`)
        .join(' · ');
    default:
      return '';
  }
}

/** A picture can be ticked when it holds a ruling that has not changed. */
export function tickable(picture) {
  if (picture?.kind === 'loose' || picture?.kind === 'pairs') return true;
  return !picture?.out_of_date && ids(picture?.rulings).length > 0;
}

// choices maps a pair's ID to the folder that stays, "" for every one; a pair
// with no entry keeps its default.
function pairKeep(pair, choices) {
  return choices?.has(pair.id) ? choices.get(pair.id) : pairDefault(pair);
}

/**
 * How many songs the list shows after saving with these pictures ticked and
 * these pairs chosen: what a ticked picture leaves out goes, what it brings
 * back comes, and an unticked left-out picture keeps what it holds.
 */
export function shownAfter(review, ticked, choices = new Map()) {
  const leaves = new Set();
  const returns = new Set();
  for (const picture of review?.pictures || []) {
    if (!tickable(picture)) continue;
    if (picture.kind === 'pairs') {
      if (!ticked.has(picture.id)) continue;
      for (const pair of picture.pairs || [])
        for (const member of pairLeaving(pair, pairKeep(pair, choices)))
          if (text(member.leaves)) leaves.add(member.leaves);
      continue;
    }
    if (ticked.has(picture.id)) {
      for (const id of ids(picture.leaves)) leaves.add(id);
      for (const id of ids(picture.returns)) returns.add(id);
    } else {
      for (const id of ids(picture.kept_back)) returns.add(id);
    }
  }
  for (const id of leaves) returns.delete(id);
  return Math.max(0, count(review?.shown) - leaves.size + returns.size);
}

// A rule is one line of at most this many characters (workspace rules).
export const RULE_MAX = 300;

/**
 * The sentence a picture starts with: the manager's, as it wrote it, for what
 * it suggested; Ori's for what Ori found. "" when the read wrote none.
 */
export function pictureSentence(picture, words) {
  switch (picture?.kind) {
    case 'pairs':
      return `A folder named like another ${noun(words, 1)} with a version mark added (v2, old, copy, a date) and saved before it is that ${noun(words, 1)}’s older version.`;
    case 'loose': {
      const many = lowerNoun(words, { plural: true });
      return `${many.charAt(0).toUpperCase()}${many.slice(1)} that are not in a group folder stay loose; they are grouped by the year they were last saved.`;
    }
    default:
      return text(picture?.sentence);
  }
}

/**
 * The sentences saving makes the Home's rules: each ticked picture's, as it
 * now reads, and the one the owner typed. Empty ones are not sentences.
 */
export function ruleSentences(review, ticked, sentences = new Map(), typed = '') {
  const out = [];
  for (const picture of review?.pictures || []) {
    if (!tickable(picture) || !ticked.has(picture.id)) continue;
    const sentence = oneLine(
      sentences.has(picture.id) ? sentences.get(picture.id) : picture.sentence
    );
    if (sentence) out.push(sentence);
  }
  if (oneLine(typed)) out.push(oneLine(typed));
  return out;
}

/** The line under the pictures that says what Save does to the Home's rules. */
export function rulesWords(rules, adding) {
  const max = count(rules?.max) || 20;
  const now = Number.isInteger(rules?.approved) ? rules.approved : 0;
  const has = `This Home has ${now} of its ${max} rules.`;
  if (!adding) return `${has} No sentence is ticked, so saving adds none.`;
  const after = now + adding;
  if (after > max)
    return `${has} These ${adding} sentences would make ${after}, more than it holds: the reading is still saved, and the sentences wait until you make room.`;
  return `${has} Saving adds ${plural(adding, 'sentence', 'sentences')} as ${adding === 1 ? 'a rule' : 'rules'}, each exactly as written above.`;
}

/**
 * What saving sends: the ticked pictures' rulings, the loose songs drawn, the
 * choice for every pair shown with the tick of their picture, and the
 * sentences to make rules with the Memory revision the page read.
 */
export function savePayload(
  review,
  ticked,
  choices = new Map(),
  { sentences = new Map(), typed = '', rules = null } = {}
) {
  const rulings = [];
  const payload = { suggestion_id: text(review?.suggestion_id), ruling_ids: rulings };
  const said = ruleSentences(review, ticked, sentences, typed);
  if (said.length) payload.rules = { revision: text(rules?.revision), sentences: said };
  for (const picture of review?.pictures || []) {
    if (picture.kind === 'pairs') {
      payload.pairs = (picture.pairs || []).map(pair => ({
        id: pair.id,
        keep: pairKeep(pair, choices)
      }));
      payload.pairs_ticked = ticked.has(picture.id);
      continue;
    }
    if (picture.kind === 'loose' || !tickable(picture) || !ticked.has(picture.id)) continue;
    rulings.push(...ids(picture.rulings));
  }
  const loose = text(review?.loose_digest);
  if (loose) payload.loose_digest = loose;
  return payload;
}

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value != null) element.textContent = String(value);
  return element;
}

function button(label, className = 'modern-btn modern-btn-secondary') {
  const element = node('button', className, label);
  element.type = 'button';
  return element;
}

function hidden(element) {
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function drawBar(review, words) {
  const { parts, total } = barParts(review, words);
  const box = node('div', 'reading-review-bar-box');
  if (!total) return box;
  const bar = hidden(node('div', 'reading-review-bar'));
  const key = node('ul', 'reading-review-bar-key');
  key.setAttribute('aria-label', `Where the ${songs(words, total)} sit`);
  parts.forEach((part, index) => {
    const segment = node('span', `reading-review-bar-part reading-hue-${part.kind}`);
    segment.dataset.picture = part.id;
    segment.dataset.hue = String(index % 4);
    segment.style.flexGrow = String(part.count);
    segment.title = part.label;
    bar.append(segment);
    const item = node('li');
    const swatch = hidden(node('span', `reading-review-swatch reading-hue-${part.kind}`));
    swatch.dataset.hue = String(index % 4);
    item.append(swatch, node('span', '', part.label));
    key.append(item);
  });
  box.append(bar, key);
  return box;
}

function drawTiles(picture, words) {
  const grid = hidden(node('div', 'reading-review-tiles'));
  const tiles = picture.tiles || [];
  const shown = tiles.length > MAX_TILES + 1 ? tiles.slice(0, MAX_TILES) : tiles;
  for (const tile of shown) {
    const n = count(tile.count);
    const box = node('div', 'reading-review-tile');
    if (!text(tile.name)) box.classList?.add?.('reading-review-tile-loose');
    box.append(
      node('span', 'reading-review-tile-name', text(tile.name) || 'Not in a group folder')
    );
    const squares = node('span', 'reading-review-squares');
    for (let i = 0; i < Math.min(n, MAX_SQUARES); i++) squares.append(node('i'));
    if (n > MAX_SQUARES) squares.append(node('span', 'reading-review-more', `+${n - MAX_SQUARES}`));
    box.append(squares, node('span', 'reading-review-tile-count', songs(words, n)));
    grid.append(box);
  }
  const more = tiles.length - shown.length + count(picture.more_tiles);
  if (more)
    grid.append(
      node(
        'div',
        'reading-review-tile reading-review-tile-more',
        `and ${plural(more, 'more group', 'more groups')}`
      )
    );
  return grid;
}

function drawFolders(picture, words) {
  const list = hidden(node('ul', 'reading-review-folders'));
  for (const folder of picture.folders || []) {
    const item = node('li', folder.out_of_date ? 'reading-review-folder-stale' : '');
    item.append(
      node('span', 'reading-review-folder-name', where(folder)),
      node('span', 'reading-review-folder-count', songs(words, count(folder.count)))
    );
    list.append(item);
  }
  const more = count(picture.more_folders);
  if (more) list.append(node('li', '', `and ${plural(more, 'more folder', 'more folders')}`));
  return list;
}

function drawYears(picture, words) {
  const years = looseYears(picture.saved);
  const chart = hidden(node('div', 'reading-review-years'));
  const most = Math.max(1, ...years.map(year => year.count));
  for (const year of years) {
    const column = node('div', 'reading-review-year');
    // The bar is a share of its own track, so the labels above and below it
    // never squeeze the bars to one height.
    const track = node('span', 'reading-review-year-track');
    const bar = node('span', 'reading-review-year-bar');
    bar.style.height = `${Math.max(8, Math.round((year.count / most) * 100))}%`;
    track.append(bar);
    column.append(
      node('span', 'reading-review-year-count', String(year.count)),
      track,
      node('span', 'reading-review-year-label', year.year || 'No date')
    );
    chart.append(column);
  }
  chart.dataset.noun = noun(words, 2);
  return chart;
}

// One pair, the folder that would leave beside the ones that stay, with the
// buttons that change which. The rows are words, not a drawing, so a screen
// reader hears them as they are.
function drawPair(pair, { readOnly, choices, onChoose }) {
  const item = node('li', 'reading-review-pair');
  item.dataset.pair = text(pair.id);
  const draw = () => {
    const keep = pairKeep(pair, choices);
    const leaving = new Set(pairLeaving(pair, keep).map(member => text(member.id)));
    const members = node('div', 'reading-review-pair-members');
    for (const member of pair.members || []) {
      const leaves = leaving.has(text(member.id));
      const row = node(
        'span',
        `reading-review-pair-member ${leaves ? 'reading-review-pair-leaves' : 'reading-review-pair-stays'}`
      );
      const status = leaves
        ? 'leaves the list'
        : member.set_up
          ? 'has its own workspace, stays'
          : 'stays';
      row.append(
        node('strong', 'reading-review-pair-name', where(member)),
        node('small', '', `${savedDate(member.saved)} · ${status}`)
      );
      members.append(row);
    }
    const parts = [members];
    const why = pairWhy(pair);
    if (why) parts.push(node('p', 'reading-review-pair-why', why));
    if (!readOnly) {
      const actions = node('div', 'reading-review-pair-actions');
      for (const option of pairOptions(pair, keep)) {
        const press = button(option.label, 'modern-btn modern-btn-secondary modern-btn-sm');
        press.dataset.pairKeep = option.keep;
        press.addEventListener('click', () => {
          choices.set(pair.id, option.keep);
          draw();
          onChoose();
          item.querySelector?.('button')?.focus?.();
        });
        actions.append(press);
      }
      parts.push(actions);
    }
    item.replaceChildren(...parts);
  };
  draw();
  return item;
}

let fieldSerial = 0;

// A picture's sentence, in full and exactly as it will be saved. The owner
// can edit it; the count says when it is longer than a rule may be.
function drawSentence(picture, { words, readOnly, sentences, onSentence }) {
  const value = sentences.has(picture.id) ? sentences.get(picture.id) : picture.sentence;
  const box = node('div', 'reading-review-sentence');
  if (readOnly) {
    if (text(value)) box.append(node('p', 'reading-review-note', text(value)));
    return box;
  }
  const id = `readingSentence${++fieldSerial}`;
  const label = node(
    'label',
    'reading-review-sentence-label',
    'Sentence saved as a rule when ticked'
  );
  label.setAttribute('for', id);
  const field = document.createElement('textarea');
  field.id = id;
  field.className = 'form-control reading-review-sentence-field';
  // Tall enough for a full sentence without a scrollbar.
  field.rows = Math.min(5, Math.max(2, Math.ceil([...text(value)].length / 60) + 1));
  field.value = text(value);
  field.placeholder = 'No sentence. Type one to save it as a rule.';
  field.dataset.readingSentence = text(picture.id);
  const counter = node('small', 'reading-review-sentence-count');
  counter.id = `${id}Count`;
  field.setAttribute('aria-describedby', counter.id);
  const recount = () => {
    const n = [...text(field.value)].length;
    counter.textContent =
      n > RULE_MAX
        ? `${n} of ${RULE_MAX} characters: too long to be a rule. Shorten it.`
        : `${n} of ${RULE_MAX} characters`;
    counter.dataset.over = String(n > RULE_MAX);
  };
  field.addEventListener('input', () => {
    onSentence(picture.id, field.value);
    recount();
  });
  // Leaving the field shows the sentence as one line, exactly as it is saved.
  field.addEventListener('change', () => {
    field.value = oneLine(field.value);
    onSentence(picture.id, field.value);
    recount();
  });
  recount();
  box.append(label, field, counter);
  box.dataset.noun = noun(words, 1);
  return box;
}

function drawPicture(
  picture,
  { words, readOnly, ticked, onTick, choices, onChoose, sentences, onSentence }
) {
  const box = node('section', `reading-review-picture reading-hue-${picture.kind}`);
  box.dataset.picture = text(picture.id);
  box.dataset.kind = picture.kind;
  const { title, detail } = pictureTitle(picture, words);
  const head = node('div', 'reading-review-picture-head');
  const heading = node('span', 'reading-review-picture-title');
  heading.append(node('strong', '', title), node('span', '', detail));
  if (readOnly) {
    head.append(heading);
  } else {
    const label = node('label', 'reading-review-tick');
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.className = 'form-check-input';
    tick.dataset.readingPicture = text(picture.id);
    tick.disabled = !tickable(picture);
    tick.checked = ticked.has(picture.id);
    tick.addEventListener('change', () => {
      box.dataset.ticked = String(tick.checked);
      onTick(picture.id, tick.checked);
    });
    box.dataset.ticked = String(tick.checked);
    label.append(tick, heading);
    head.append(label);
  }
  box.append(head);
  if (picture.kind === 'groups') box.append(drawTiles(picture, words));
  if (picture.kind === 'left_out') box.append(drawFolders(picture, words));
  if (picture.kind === 'loose') box.append(drawYears(picture, words));
  if (picture.kind === 'pairs') {
    const list = node('ul', 'reading-review-pairs');
    for (const pair of picture.pairs || [])
      list.append(drawPair(pair, { readOnly, choices, onChoose }));
    box.append(list);
  }
  const facts = pictureWords(picture, words);
  if (facts) box.append(node('p', 'reading-review-words', facts));
  if (!picture.out_of_date)
    box.append(drawSentence(picture, { words, readOnly, sentences, onSentence }));
  if (picture.out_of_date)
    box.append(
      node(
        'p',
        'reading-review-stale',
        'This changed since it was suggested, so it can’t be confirmed. A later read looks again.'
      )
    );
  if (picture.kind === 'loose')
    box.append(
      node(
        'p',
        'reading-review-hint',
        `Saving counts these ${lowerNoun(words, { plural: true })} as read, so later reads don’t ask about them again.`
      )
    );
  return box;
}

/** The sentence under the pictures: how many songs the list will show. */
export function afterWords(review, ticked, words, choices = new Map()) {
  const n = shownAfter(review, ticked, choices);
  const now = count(review?.shown);
  if (n === now) return `Afterwards the list still shows ${songs(words, n)}.`;
  return `Afterwards the list will show ${songs(words, n)} (now ${now}).`;
}

const LIMITS = new Set(['time_limit', 'token_limit', 'step_limit']);

/**
 * Who a review is from, in one sentence: the manager's suggestion, what Ori
 * found, and how the owner's last asked read ended when it bears on it.
 */
export function reviewIntro(folder, { several, asked } = {}) {
  const review = folder?.review || {};
  const by = text(review.suggested_by);
  const place = several ? text(folder.folder) : '';
  const ended = asked && asked.status !== 'started' ? asked : null;
  const stopped = ended && LIMITS.has(ended.reason);
  if (by) {
    const intro = `Suggested by ${by}${place ? ` for ${place}` : ''}.`;
    return stopped ? `${intro} Its read stopped at its limit; this is what it found.` : intro;
  }
  if (ended) {
    const manager = text(ended.agent_name) || 'Your manager';
    return stopped
      ? `${manager}’s read stopped at its limit before it suggested anything. Here is what Ori found${place ? ` in ${place}` : ''}.`
      : `${manager} read your folders and suggested nothing new. Here is what Ori found${place ? ` in ${place}` : ''}.`;
  }
  return `What Ori found${place ? ` in ${place}` : ''}.`;
}

/**
 * One linked folder's review. options: words, readOnly, several, rules (the
 * Home's rules: approved, max, revision), asked (the owner's last asked
 * read), onSave(rootID, payload, trigger), onNotNow(rootID), onAskAgain(note,
 * trigger).
 */
export function renderReview(
  folder,
  { words, readOnly, several, rules, asked, onSave, onNotNow, onAskAgain }
) {
  const review = {
    ...folder.review,
    // Ori writes the sentences for what Ori found; the page shows them in full.
    pictures: (folder.review.pictures || []).map(picture => ({
      ...picture,
      sentence: pictureSentence(picture, words)
    }))
  };
  const box = node('div', 'project-library-reading-review reading-review');
  box.dataset.readingReview = text(folder.root_id);
  const intro = reviewIntro(folder, { several, asked });
  box.append(
    node(
      'p',
      'project-library-reading-from',
      readOnly
        ? `${intro} This Home can’t be changed here, so nothing can be saved.`
        : `${intro} Tick each picture that is right. Nothing on disk is moved, renamed or deleted.`
    )
  );
  box.append(drawBar(review, words));
  const ticked = new Set(
    (review.pictures || []).filter(picture => tickable(picture)).map(picture => picture.id)
  );
  const choices = new Map();
  const sentences = new Map();
  let typed = '';
  const after = node('p', 'reading-review-after');
  after.setAttribute('role', 'status');
  const rulesLine = node('p', 'reading-review-rules');
  rulesLine.setAttribute('role', 'status');
  const save = button('Save', 'modern-btn modern-btn-primary');
  const relabel = () => {
    after.textContent = afterWords(review, ticked, words, choices);
    const adding = ruleSentences(review, ticked, sentences, typed).length;
    rulesLine.textContent = rulesWords(rules, adding);
    save.textContent = adding ? 'Save these as rules' : 'Save';
  };
  const grid = node('div', 'reading-review-pictures');
  for (const picture of review.pictures || [])
    grid.append(
      drawPicture(picture, {
        words,
        readOnly,
        ticked,
        choices,
        sentences,
        onChoose: relabel,
        onSentence: (id, value) => {
          sentences.set(id, value);
          relabel();
        },
        onTick: (id, on) => {
          if (on) ticked.add(id);
          else ticked.delete(id);
          relabel();
        }
      })
    );
  box.append(grid);
  box.append(after);
  if (readOnly) {
    relabel();
    return box;
  }
  // The owner's own sentence: saved as a rule too.
  const own = node('div', 'reading-review-own');
  const ownID = `readingOwn${++fieldSerial}`;
  const ownLabel = node('label', 'reading-review-own-label', 'Anything it got wrong?');
  ownLabel.setAttribute('for', ownID);
  const ownField = document.createElement('textarea');
  ownField.id = ownID;
  ownField.className = 'form-control';
  ownField.rows = 2;
  ownField.dataset.readingOwn = '';
  ownField.placeholder = 'Say how you keep them, in your words. It is saved as a rule too.';
  ownField.addEventListener('input', () => {
    typed = ownField.value;
    relabel();
  });
  own.append(ownLabel, ownField);
  if (onAskAgain) {
    // Ask again reads once more, with what the owner typed for the manager.
    const again = button('Ask again', 'modern-btn modern-btn-secondary modern-btn-sm');
    again.dataset.readingAskAgain = '';
    again.addEventListener('click', () => onAskAgain(oneLine(typed), again));
    own.append(again);
  }
  box.append(own, rulesLine);
  box.append(
    node(
      'p',
      'reading-review-hint',
      'An unticked picture keeps things as they are, its sentence is not saved, and later suggestions don’t ask about those folders again.'
    )
  );
  relabel();
  const actions = node('div', 'reading-review-actions');
  save.addEventListener('click', () =>
    onSave(folder.root_id, savePayload(review, ticked, choices, { sentences, typed, rules }), save)
  );
  const later = button('Not now');
  later.addEventListener('click', () => onNotNow?.(folder.root_id, later));
  actions.append(save, later);
  box.append(actions);
  return box;
}
