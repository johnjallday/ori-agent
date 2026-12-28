// A room gives existing controls a place. One instance of each panel stays
// mounted, with the original handlers, on both the desk and the small screen.
import { chromeText as text } from './workspace-command-chrome.js';
import { isGroupWorkspace } from './workspace-map-snapshot.js';

export function baseKind(c) {
  const panel = c.page?.membersPanel;
  const group = !panel?.readFailed && panel?.group;
  if (!isGroupWorkspace(group) || group.id !== c.workspaceId()) return '';
  if (group.navigation_kind === 'base' && c.page.interestBase) return 'study';
  return group.navigation_kind === 'music' ? 'studio' : '';
}

const selectors = {
  records: '.music-base-library',
  record: '.music-base-shortlist',
  console: '.music-console',
  guitar: '.music-base-collected',
  shelf: '.base-shelf',
  desk: '.base-focus',
  board: '.music-base-collected',
  cabinet: '.ws-cmd-linked-workspaces'
};

export const studioObjects = [
  ['records', 'Record shelf', 'Song library', 23, 55],
  ['record', 'Wall record', 'Shortlist', 14, 34],
  ['console', 'Console', 'Active songs', 56, 45],
  ['guitar', 'Guitar', 'Ideas & links', 73, 68]
];

export const studyObjects = [
  ['board', 'Pinboard', 'Ideas & links', 67, 29],
  ['shelf', 'Bookshelf', 'Resources', 20, 43],
  ['desk', 'Desk', 'Current focus', 51, 62],
  ['cabinet', 'Cabinet', 'Projects', 83, 59]
];

export const travelObjects = studyObjects.map(([key, object, , x, y]) => [
  key,
  object,
  { board: 'Trip ideas & links', shelf: 'Saved places', desk: 'Current focus', cabinet: 'Trips' }[
    key
  ],
  x,
  y
]);

// Only host-owned labels travel to the map, never a note, folder or song.
export function baseLandmarks(c) {
  const kind = baseKind(c);
  if (!kind) return [];
  const travel =
    c.baseCollection?.id === c.workspaceId() && c.baseCollection.collected?.appearance === 'travel';
  const objects = kind === 'studio' ? studioObjects : travel ? travelObjects : studyObjects;
  const keys = kind === 'studio' ? ['records', 'guitar'] : ['shelf', 'board'];
  return keys.map(key => ({ key, label: objects.find(o => o[0] === key)[2] }));
}

export function roomHTML({ objects, title, actions, art, markers = true }) {
  function control([key, object, name, x, y], kind) {
    const spot = kind === 'spot';
    return `<button type="button" data-room-open="${key}" data-room-control="${kind}-${key}"
      aria-pressed="false" ${spot ? `style="left:${x}%;top:${y}%"` : ''}>
      ${spot ? `<span>${text(object)}</span>` : text(name)}
      </button>`;
  }
  return `<section class="base-room" aria-label="${text(title)}">
    <header><h2>${text(title)}</h2>${actions}</header>
    <div class="base-room-layout">
      <div class="base-room-scene">
        <div class="base-room-viewport">
          <div class="base-room-picture">${art}${markers ? objects.map(o => control(o, 'spot')).join('') : ''}</div>
        </div>
        <div class="base-room-zoom" role="group" aria-label="Room view">
          <button type="button" data-room-control="out" aria-label="Zoom out of room">−</button>
          <button type="button" data-room-control="reset" aria-label="Recenter room">100%</button>
          <button type="button" data-room-control="in" aria-label="Zoom into room">+</button>
        </div>
        <div class="base-room-choices" role="group" aria-label="Room contents">
          ${objects.map(o => control(o, 'link')).join('')}
        </div>
      </div>
      <aside class="base-room-side"></aside>
    </div>
    <dialog class="base-room-sheet"><button type="button" data-room-control="close">Close</button></dialog>
  </section>`;
}

export function bindRoom(c, root) {
  const room = root.querySelector?.('.base-room');
  if (!room) return;
  const id = c.workspaceId();
  if (c.baseRoom?.id !== id) c.baseRoom = { id, zoom: 1 };
  const state = c.baseRoom;
  const side = room.querySelector('.base-room-side');
  const sheet = room.querySelector('dialog');
  const doc = room.ownerDocument;
  const listeners = new AbortController();
  const small = window.matchMedia('(max-width: 900px)');
  const buttons = [...room.querySelectorAll('[data-room-open]')];
  const control = key => room.querySelector(`[data-room-control="${key}"]`);
  const viewport = room.querySelector('.base-room-viewport');
  const art = room.querySelector('.base-room-picture');
  const zoom = value => {
    const x = (viewport.scrollLeft + viewport.clientWidth / 2) / state.zoom;
    const y = (viewport.scrollTop + viewport.clientHeight / 2) / state.zoom;
    state.zoom = Math.min(2, Math.max(1, value));
    art.style.setProperty('--room-zoom', state.zoom);
    control('reset').textContent = state.zoom * 100 + '%';
    control('out').disabled = state.zoom === 1;
    control('in').disabled = state.zoom === 2;
    viewport.scrollLeft = x * state.zoom - viewport.clientWidth / 2;
    viewport.scrollTop = y * state.zoom - viewport.clientHeight / 2;
  };
  zoom(state.zoom);
  control('out').onclick = () => zoom(state.zoom - 0.25);
  control('in').onclick = () => zoom(state.zoom + 0.25);
  control('reset').onclick = () => zoom(1);

  // Return a panel to its usual position whenever another takes its place.
  // This preserves existing IDs, watch visibility, form state and listeners.
  let restore;
  const show = (key, focus = false) => {
    restore?.();
    restore = null;
    const panel = key && selectors[key] && root.querySelector(selectors[key]);
    if (!panel) return;
    state.selected = key;
    const modal = small.matches && state.open;
    for (const button of buttons) {
      button.setAttribute(
        'aria-pressed',
        String(button.dataset.roomOpen === key && (!small.matches || modal))
      );
      if (small.matches) button.setAttribute('aria-haspopup', 'dialog');
      else button.removeAttribute('aria-haspopup');
    }
    if (small.matches && !modal) return;
    const place = document.createComment('room panel');
    panel.before(place);
    restore = () => place.replaceWith(panel);
    const host = modal ? sheet : side;
    host.setAttribute('aria-label', control('link-' + key).textContent.trim());
    host.append(panel);
    if (modal && !sheet.open) {
      // A tab returning to the foreground refreshes Overview, including
      // this sheet. The draft or review outside Overview must stay on top.
      const draft = doc.querySelector('dialog[open]:not(.base-room-sheet)');
      if (draft) {
        draft.addEventListener(
          'close',
          () => {
            if (room.isConnected && state.open && !sheet.open) show(state.selected);
          },
          { once: true, signal: listeners.signal }
        );
        return;
      }
      sheet.showModal();
    }
    if (focus) {
      const heading = panel.querySelector('h3') || panel;
      heading.tabIndex = -1;
      heading.focus();
    }
  };
  for (const button of buttons) {
    button.addEventListener('click', () => {
      state.opener = button.dataset.roomControl;
      state.open = small.matches;
      show(button.dataset.roomOpen, true);
    });
  }
  control('close').onclick = () => sheet.close();
  // Song tools can temporarily close their own review to run a page-level
  // installer. No native modal may leave that Bootstrap surface inert.
  const stepAside = () => {
    state.open = false;
    if (sheet.open) sheet.close();
  };
  doc.addEventListener('show.bs.modal', stepAside, { capture: true, signal: listeners.signal });
  if (doc.querySelector('.modal.show')) stepAside();
  sheet.addEventListener('close', () => {
    if (!room.isConnected) return;
    state.open = false;
    show(state.selected);
    if (!doc.querySelector('.modal.show, dialog[open]')) control(state.opener)?.focus();
  });
  const resize = () => {
    if (!sheet.open) show(state.selected);
    else if (!small.matches) sheet.close();
  };
  small.addEventListener('change', resize);
  c.leaveRoom = () => {
    listeners.abort();
    small.removeEventListener('change', resize);
    if (c.viewMode !== 'details') state.open = false;
  };
  const destination = c.roomDestination;
  c.roomDestination = null;
  if (destination?.id === id && control('link-' + destination.key)) {
    control('link-' + destination.key).click();
    return;
  }
  const selected = buttons.find(b => b.dataset.roomOpen === state.selected) || buttons[0];
  if (selected) show(selected.dataset.roomOpen);
}
