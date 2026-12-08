// A Home's readings of its fed folders: the owner's review of what the Manager
// suggests, drawn as pictures (library-reading-review.js), and what is left
// out, with a way back. Every name here is a folder name from the owner's disk
// or an agent's note, so it is set as text and never parsed. Branches are named
// by IDs the server issued, never by a path.
import { lowerNoun } from './library-open.js';
import { renderReview } from './library-reading-review.js';

const REASONS = {
  template: 'templates',
  backup_or_older_version: 'backups or older versions',
  duplicate: 'duplicates',
  not_for_this_home: 'not for this Base',
  other: 'other'
};

const text = value => (typeof value === 'string' ? value.trim() : '');
const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

export function reasonLabel(reason) {
  return REASONS[reason] || REASONS.other;
}

/** One ruling as the owner reads it: where it is and what it would do. */
export function rulingView(ruling, words) {
  const name = text(ruling?.name) || 'Unnamed folder';
  const candidates = count(ruling?.candidates);
  const inside = text(ruling?.inside);
  const view = { id: text(ruling?.id), name, inside, outOfDate: ruling?.out_of_date === true };
  const parts = [];
  if (ruling?.verdict === 'left_out') {
    parts.push(
      `${plural(candidates, 'folder', 'folders')} left out, ${reasonLabel(ruling.reason)}`
    );
    const stays = count(ruling?.stays);
    if (stays)
      parts.push(
        stays === 1
          ? '1 has its own workspace and stays'
          : `${stays} have their own workspaces and stay`
      );
  } else {
    const groups = count(ruling?.groups);
    const songs = `${candidates} ${lowerNoun(words, { plural: candidates !== 1 })}`;
    parts.push(groups ? `${songs} in ${plural(groups, 'group', 'groups')}` : songs);
  }
  view.detail = parts.join(' · ');
  view.note = text(ruling?.note);
  return view;
}

/** What the last save did, in one sentence or two. */
export function confirmMessage(result, words) {
  const applied = count(result?.applied);
  const declined = count(result?.declined);
  const outOfDate = count(result?.out_of_date);
  const seen = count(result?.seen);
  const unread = count(result?.unread);
  const parts = [];
  if (applied) parts.push(`${applied} confirmed`);
  if (declined) parts.push(`${declined} kept as ${declined === 1 ? 'it was' : 'they were'}`);
  if (outOfDate) parts.push(`${outOfDate} changed since it was suggested, so it was not applied`);
  const left = count(result?.pairs_left);
  const whole = count(result?.pairs_kept);
  const stalePairs = count(result?.pairs_out_of_date);
  if (left) parts.push(`${plural(left, 'older version', 'older versions')} left out`);
  if (whole) parts.push(`${plural(whole, 'pair', 'pairs')} kept whole`);
  if (stalePairs)
    parts.push(
      `${plural(stalePairs, 'pair', 'pairs')} changed since you opened this, so not touched`
    );
  if (seen) parts.push(`${seen} ${lowerNoun(words, { plural: seen !== 1 })} counted as read`);
  const sentences = parts.length ? [`${parts.join(' · ')}.`] : [];
  if (result?.loose_out_of_date)
    sentences.push(
      'The loose folders changed since you opened this, so none was counted as read; a later read asks about them.'
    );
  if (unread)
    sentences.push(
      `${unread} could not be counted as read: this folder already records as many choices as it can.`
    );
  return sentences.length ? sentences.join(' ') : 'Nothing changed.';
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

// A review the owner put off with Not now: nothing was sent, and it waits here.
function renderWaiting(folder, options, reopen) {
  const box = node('div', 'project-library-reading-review reading-review-later');
  box.dataset.readingReview = text(folder.root_id);
  box.append(
    node(
      'p',
      'project-library-reading-from',
      `Nothing was saved. The review${options.several ? ` of ${text(folder.folder)}` : ''} waits here.`
    )
  );
  const open = button('Open the review');
  open.addEventListener('click', () => reopen(open));
  box.append(open);
  return box;
}

function renderLeftOut(folder, { words, readOnly, several, onPutBack, onClear }) {
  const box = node('div', 'project-library-reading-left');
  if (several) box.append(node('h4', '', text(folder.folder)));
  const kept = (folder.rulings || []).map(ruling => rulingView(ruling, words));
  for (const branch of folder.left_out || []) {
    const view = rulingView(branch, words);
    const card = node('div', 'project-library-reading-branch');
    const head = node('div', 'project-library-reading-branch-head');
    const words_ = node('span', 'project-library-reading-words');
    words_.append(
      node('strong', '', view.inside ? `${view.inside} / ${view.name}` : view.name),
      node('span', '', view.detail)
    );
    head.append(words_);
    if (!readOnly) {
      const back = button('Put back');
      back.setAttribute('aria-label', `Put back ${view.name}`);
      back.addEventListener('click', () => onPutBack(folder.root_id, view.id, view.name, back));
      head.append(back);
    }
    card.append(head);
    const folders = Array.isArray(branch.folders) ? branch.folders : [];
    // A branch that is one folder is already its own line.
    if (folders.length > 1 || (folders.length === 1 && text(folders[0].id) !== view.id)) {
      const list = node('ul', 'project-library-reading-folders');
      for (const item of folders) {
        const row = node('li');
        row.append(node('span', '', text(item.name) || 'Unnamed folder'));
        if (!readOnly) {
          const back = button('Put back');
          back.setAttribute('aria-label', `Put back ${text(item.name)}`);
          back.addEventListener('click', () =>
            onPutBack(folder.root_id, text(item.id), text(item.name), back)
          );
          row.append(back);
        }
        list.append(row);
      }
      const more = count(branch.total) - folders.length;
      if (more > 0) list.append(node('li', '', `and ${more} more`));
      card.append(list);
    }
    box.append(card);
  }
  if (kept.length) {
    const list = node('ul', 'project-library-reading-kept');
    for (const view of kept)
      list.append(
        node('li', '', `${view.inside ? `${view.inside} / ` : ''}${view.name}: ${view.detail}`)
      );
    box.append(list);
  }
  if (folder.can_clear && !readOnly) {
    const clear = button('Clear this reading');
    clear.addEventListener('click', () => onClear(folder.root_id, text(folder.folder), clear));
    box.append(clear);
  }
  return box;
}

/**
 * What a saved review did to the Home's rules, in one sentence or two:
 * rules: the save's rules outcome ({saved, already, refused, approved, max,
 * error}).
 */
export function rulesMessage(rules) {
  if (!rules) return '';
  const max = count(rules.max) || 20;
  const approved = Number.isInteger(rules.approved) ? rules.approved : 0;
  if (text(rules.error)) return `The reading is saved. ${text(rules.error)}`;
  const saved = Array.isArray(rules.saved) ? rules.saved.length : 0;
  const already = Array.isArray(rules.already) ? rules.already.length : 0;
  const refused = Array.isArray(rules.refused) ? rules.refused.length : 0;
  const parts = [];
  if (saved)
    parts.push(
      `Saved ${plural(saved, 'sentence', 'sentences')} as ${saved === 1 ? 'a rule' : 'rules'}.`
    );
  if (already)
    parts.push(
      `${plural(already, 'sentence was', 'sentences were')} already in Memory, so not added twice.`
    );
  if (refused)
    parts.push(`${plural(refused, 'sentence was', 'sentences were')} not saved; see below.`);
  parts.push(`This Base now has ${approved} of its ${max} rules.`);
  return parts.join(' ');
}

// Sentences a saved review could not make rules: shown in full, editable, with
// Save these again. The reading itself is already saved.
function renderPendingRules(rootID, kept, { readOnly, onSaveRules, onDropRules }) {
  const box = node('div', 'project-library-reading-review reading-review-pending');
  box.dataset.readingPending = rootID;
  box.append(
    node(
      'p',
      'project-library-reading-from',
      text(kept.message) || 'These sentences were not saved as rules.'
    )
  );
  const fields = [];
  const list = node('ul', 'reading-review-pending-list');
  for (const [index, sentence] of kept.sentences.entries()) {
    const item = node('li');
    const field = document.createElement('textarea');
    field.className = 'form-control';
    field.rows = 2;
    field.value = sentence;
    field.setAttribute('aria-label', `Sentence ${index + 1} not saved`);
    const why = (kept.refused || []).find(refused => refused.text === sentence);
    item.append(field);
    if (why) item.append(node('small', 'reading-review-stale', text(why.reason)));
    fields.push(field);
    list.append(item);
  }
  box.append(list);
  if (readOnly) return box;
  const actions = node('div', 'reading-review-actions');
  const again = button('Save these again', 'modern-btn modern-btn-primary');
  again.addEventListener('click', () =>
    onSaveRules?.(
      rootID,
      kept.confirmKey,
      fields.map(field => text(field.value)).filter(Boolean),
      again
    )
  );
  const drop = button('Leave them');
  drop.addEventListener('click', () => onDropRules?.(rootID, drop));
  actions.append(again, drop);
  box.append(actions);
  return box;
}

/**
 * Draws the readings into section (its title and body). Hidden when there is
 * nothing waiting, left out, confirmed or to say. options: words, readOnly,
 * onSave, onPutBack, onClear; later (a Set of root IDs put off with Not now,
 * kept by the caller across redraws); notice (what the last save did);
 * pendingRules (root ID -> {confirmKey, sentences, refused, message}), with
 * onSaveRules and onDropRules.
 */
export function renderReadings(section, title, body, view, options) {
  body.replaceChildren();
  const folders = Array.isArray(view?.folders) ? view.folders : [];
  const waiting = folders.filter(folder => folder.review);
  const ruled = folders.filter(
    folder => (folder.left_out || []).length || (folder.rulings || []).length
  );
  const pending = [...(options.pendingRules || new Map()).entries()].filter(
    ([, kept]) => kept?.sentences?.length
  );
  const notice = text(options.notice);
  section.hidden = !waiting.length && !ruled.length && !pending.length && !notice;
  if (section.hidden) return;
  const several = folders.length > 1;
  const many = lowerNoun(options.words, { plural: true });
  title.textContent = waiting.length ? `How your ${many} are organised` : `What counts as ${many}`;
  section.dataset.readingWaiting = String(waiting.length);
  if (notice) {
    const done = node('p', 'reading-review-done', notice);
    done.setAttribute('role', 'status');
    body.append(done);
  }
  for (const [rootID, kept] of pending) body.append(renderPendingRules(rootID, kept, options));
  const later = options.later || new Set();
  for (const folder of waiting) {
    const slot = node('div', 'reading-review-slot');
    const draw = focus => {
      const settings = { ...options, several, rules: view.rules, asked: view.asked };
      const shown = later.has(folder.root_id)
        ? renderWaiting(folder, settings, () => {
            later.delete(folder.root_id);
            draw(true);
          })
        : renderReview(folder, {
            ...settings,
            onNotNow: () => {
              later.add(folder.root_id);
              draw(true);
            }
          });
      slot.replaceChildren(shown);
      if (focus) shown.querySelector?.('button')?.focus?.();
    };
    draw(false);
    body.append(slot);
  }
  if (!ruled.length) return;
  const total = count(view.left_out_total);
  const details = node('details', 'project-library-reading-details');
  details.append(
    node(
      'summary',
      '',
      total ? `Left out: ${plural(total, 'folder', 'folders')}` : 'Nothing is left out'
    )
  );
  for (const folder of ruled) details.append(renderLeftOut(folder, { ...options, several }));
  body.append(details);
}
