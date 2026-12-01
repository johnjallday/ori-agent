// A Home's readings of its fed folders: the owner's one-list review of what the
// Manager suggests, and what is left out, with a way back. Every name here is a
// folder name from the owner's disk or an agent's note, so it is set as text and
// never parsed. Branches are named by IDs the server issued, never by a path.
import { lowerNoun } from './library-open.js';

const REASONS = {
  template: 'templates',
  backup_or_older_version: 'backups or older versions',
  duplicate: 'duplicates',
  not_for_this_home: 'not for this Home',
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

/** What the last action did, in one sentence. */
export function confirmMessage(result) {
  const applied = count(result?.applied);
  const declined = count(result?.declined);
  const outOfDate = count(result?.out_of_date);
  const parts = [];
  if (applied) parts.push(`${applied} confirmed`);
  if (declined) parts.push(`${declined} kept as ${declined === 1 ? 'it was' : 'they were'}`);
  if (outOfDate) parts.push(`${outOfDate} changed since it was suggested, so it was not applied`);
  return parts.length ? `${parts.join(' · ')}.` : 'Nothing changed.';
}

export function confirmLabel(ticked, total) {
  if (!total) return 'Dismiss';
  if (!ticked) return 'Keep everything as it is';
  return ticked === total ? 'Confirm' : `Confirm ${ticked} of ${total}`;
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

function renderSuggestion(folder, { words, readOnly, several, onConfirm }) {
  const suggestion = folder.suggestion;
  const box = node('div', 'project-library-reading-review');
  box.append(
    node(
      'p',
      'project-library-reading-from',
      `Suggested by ${text(suggestion.suggested_by) || 'your Manager'}${
        several ? ` for ${text(folder.folder)}` : ''
      }. Tick what you agree with. Nothing is moved or deleted.`
    )
  );
  const list = node('ul', 'project-library-reading-list');
  const boxes = [];
  for (const ruling of suggestion.rulings || []) {
    const view = rulingView(ruling, words);
    const item = node('li', 'project-library-reading-item');
    const label = node('label');
    const tick = document.createElement('input');
    tick.type = 'checkbox';
    tick.className = 'form-check-input';
    tick.checked = !view.outOfDate;
    tick.disabled = view.outOfDate || readOnly;
    tick.dataset.readingRuling = view.id;
    const words_ = node('span', 'project-library-reading-words');
    words_.append(
      node('strong', '', view.inside ? `${view.inside} / ${view.name}` : view.name),
      node('span', '', view.detail)
    );
    if (view.note)
      words_.append(node('small', '', `${text(suggestion.suggested_by)}’s note: ${view.note}`));
    if (view.outOfDate)
      words_.append(
        node('small', '', 'This folder changed since it was suggested, so it can’t be confirmed.')
      );
    label.append(tick, words_);
    item.append(label);
    list.append(item);
    boxes.push({ tick, view });
  }
  box.append(list);
  if (readOnly) return box;
  const open = boxes.filter(entry => !entry.view.outOfDate);
  const confirm = button('', 'modern-btn modern-btn-primary');
  const relabel = () => {
    confirm.textContent = confirmLabel(
      open.filter(entry => entry.tick.checked).length,
      open.length
    );
  };
  for (const entry of open) entry.tick.addEventListener('change', relabel);
  relabel();
  confirm.addEventListener('click', () =>
    onConfirm(
      folder.root_id,
      suggestion.id,
      open.filter(entry => entry.tick.checked).map(entry => entry.view.id),
      confirm
    )
  );
  box.append(confirm);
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
 * Draws the readings into section (its title and body). Hidden when there is
 * nothing waiting, left out or confirmed. options: words, readOnly, onConfirm,
 * onPutBack, onClear.
 */
export function renderReadings(section, title, body, view, options) {
  body.replaceChildren();
  const folders = Array.isArray(view?.folders) ? view.folders : [];
  const waiting = folders.filter(folder => folder.suggestion);
  const ruled = folders.filter(
    folder => (folder.left_out || []).length || (folder.rulings || []).length
  );
  section.hidden = !waiting.length && !ruled.length;
  if (section.hidden) return;
  const several = folders.length > 1;
  const many = lowerNoun(options.words, { plural: true });
  title.textContent = waiting.length ? `Which folders are ${many}?` : `What counts as ${many}`;
  section.dataset.readingWaiting = String(waiting.length);
  for (const folder of waiting) body.append(renderSuggestion(folder, { ...options, several }));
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
