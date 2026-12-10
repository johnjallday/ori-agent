// workspace-suggest-places.js — the list under Suggest folders….
//
// Pressing Suggest folders… asks nothing yet: it opens a short list of where to
// file the selected downloads. The first entry is the folder they are in
// ("Beside these files, as today"), then each other linked folder Files could
// move them into (the server decides which: GET …/suggest-places), then, when
// the page offers it, Choose a folder…. One press on an entry sends the
// request; the list closes. Folders are named by their link, never by path.

import { escapeHtml as esc } from './note-editor.js';
import { iconHTML } from './home-tree-icons.js';
import { linkedFolderSign } from './workspace-link-folder.js';

const BROWSE_DETAIL = 'Opens the system folder dialog. The folder is linked read-only.';
const FOOT = 'A folder you choose is linked, so it stays in this list.';

let current = null;

// entriesOf is what the list offers, in order: beside the files, the linked
// folders the server listed, then Choose a folder… when browsing is offered.
export function entriesOf(here, places, browse) {
  return [
    { kind: 'here', dirId: '', name: here, detail: 'Beside these files, as today' },
    ...(Array.isArray(places) ? places : []).map(p => ({
      kind: 'place',
      dirId: String(p.dir_id || ''),
      name: String(p.name || ''),
      detail: linkedFolderSign(p.access)
    })),
    ...(browse
      ? [{ kind: 'browse', dirId: '', name: 'Choose a folder…', detail: BROWSE_DETAIL }]
      : [])
  ];
}

export function closeSuggestList({ restore = false } = {}) {
  const open = current;
  if (!open) return;
  current = null;
  open.stop();
  open.list.remove();
  open.trigger?.setAttribute?.('aria-expanded', 'false');
  if (restore && open.trigger?.isConnected) open.trigger.focus();
}

// The workspace rebuilds its band when other sources answer. Keep the actual
// menu (including its in-flight places request) if the same action survives.
export function keepSuggestList(container) {
  const open = current;
  const key = open?.trigger.dataset?.cmdNextAction;
  if (!key || !container.contains(open.trigger)) return null;
  const focused = open.list.ownerDocument.activeElement;
  return trigger => {
    if (current !== open) return;
    if (trigger?.dataset.cmdNextAction !== key) return closeSuggestList();
    open.trigger = trigger;
    trigger.closest('.ws-cmd-update-actions').after(open.list);
    trigger.setAttribute('aria-expanded', 'true');
    if (open.list.contains(focused)) focused.focus({ preventScroll: true });
  };
}

// openSuggestList hangs the list under trigger. onChoose(entry) runs for a
// folder entry once the list has closed; onBrowse(list), when given, adds
// Choose a folder… and runs on its press with the list still open, so the
// dialog's answer can be said in it (list.say). Returns that handle.
export function openSuggestList({ trigger, here, placesUrl, onChoose, onBrowse, fetchImpl }) {
  if (current?.trigger === trigger) {
    closeSuggestList({ restore: true });
    return null;
  }
  closeSuggestList();
  const doc = trigger.ownerDocument;
  const list = doc.createElement('div');
  list.className = 'wf-suggest-list';
  list.setAttribute('role', 'menu');
  list.setAttribute('aria-label', 'Suggest folders in');
  // Under the whole row of buttons the trigger is in, not between two of them.
  let anchor = trigger.closest('.wf-actions, .ws-cmd-update-actions') || trigger;
  while (anchor.nextElementSibling?.matches?.('button.wf-action'))
    anchor = anchor.nextElementSibling;
  anchor.after(list);
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'true');
  let entries = entriesOf(here, [], !!onBrowse);
  let said = '';

  const items = () => [...list.querySelectorAll('[role="menuitem"]')];
  function paint() {
    const focused = items().indexOf(doc.activeElement);
    list.innerHTML = `<span class="wf-kicker" aria-hidden="true">Suggest folders in</span>${entries
      .map(
        (e, i) =>
          `<button type="button" role="menuitem" tabindex="-1" data-entry="${i}">${iconHTML('folder')}<span><strong>${esc(e.name)}</strong><small>${esc(e.detail)}</small></span></button>`
      )
      .join(
        ''
      )}${onBrowse ? `<p class="wf-suggest-foot" role="status">${esc(said || FOOT)}</p>` : ''}`;
    if (focused >= 0) items()[Math.min(focused, entries.length - 1)]?.focus();
  }
  paint();
  items()[0]?.focus();

  const fetcher = fetchImpl || globalThis.fetch;
  void Promise.resolve()
    .then(() => fetcher(placesUrl, { headers: { Accept: 'application/json' }, cache: 'no-store' }))
    .then(r => (r.ok ? r.json() : { places: [] }))
    .catch(() => ({ places: [] }))
    .then(data => {
      if (current?.list !== list) return;
      entries = entriesOf(here, data?.places, !!onBrowse);
      paint();
    });

  function choose(entry) {
    if (current !== handle) return;
    if (entry.kind === 'browse') {
      onBrowse?.(handle);
      return;
    }
    closeSuggestList();
    onChoose?.(entry);
  }
  list.addEventListener('click', e => {
    const button = e.target.closest?.('[data-entry]');
    if (button) choose(entries[Number(button.dataset.entry)]);
  });
  list.addEventListener('keydown', e => {
    const all = items();
    const at = all.indexOf(doc.activeElement);
    const go = i => all[(i + all.length) % all.length]?.focus();
    if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape') closeSuggestList({ restore: true });
    else if (e.key === 'Tab') {
      closeSuggestList();
      return;
    } else return;
    e.preventDefault();
    e.stopPropagation();
  });
  // A press anywhere else closes the list; the trigger toggles it.
  const away = e => {
    if (!list.contains(e.target) && !handle.trigger.contains(e.target)) closeSuggestList();
  };
  doc.addEventListener('pointerdown', away, true);

  const handle = {
    list,
    trigger,
    say(text) {
      said = String(text || '');
      const foot = list.querySelector('.wf-suggest-foot');
      if (foot) foot.textContent = said || FOOT;
    },
    close: () => closeSuggestList(),
    stop: () => doc.removeEventListener('pointerdown', away, true)
  };
  current = handle;
  return handle;
}
