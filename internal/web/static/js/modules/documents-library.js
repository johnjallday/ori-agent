import { request } from './file-search-api.js';
import { libraryCollection } from './documents-library-folders.js';
import { libraryBoard } from './documents-library-board.js';
import { libraryShelves } from './documents-library-shelves.js';
import { libraryDesk } from './documents-library-desk.js';

// Only static room furniture is markup. All user, document and model text
// goes through textContent. Nothing from the desk enters history or storage.
const furniture = {
  desk: [
    'Reading desk',
    'Search & ask',
    '<path d="M6 48h68v6H6zM12 54h5v16h-5zm51 0h5v16h-5z" fill="#ad7046"/><path d="M51 46h18m-9-1V24" /><path d="M46 26l6-15h15l6 15z" fill="#d59838"/><path d="M12 33q8-2 17 3 8-5 17-3v14q-9-3-17 1-8-4-17-1z" fill="#fff6d9"/><path d="M29 36v11"/>'
  ],
  shelves: [
    'Shelves',
    'Collections',
    '<path d="M10 11h60v57H10z" fill="#b87c4b"/><path d="M15 16h50v20H15zm0 25h50v22H15z" fill="#ffe9bc"/><path d="M19 19h7v17h-7zm9 4h7v13h-7zm9-4h6v17h-6zM19 46h9v17h-9zm11-1h7v18h-7z" fill="#569589"/><path d="M46 21l6-2 7 15-6 2zm-3 30h18v6H43zm-2 6h18v6H41z" fill="#d77f5f"/>'
  ],
  cabinet: [
    'Filing cabinet',
    'Review & undo',
    '<rect x="16" y="10" width="48" height="59" rx="3" fill="#679488"/><path d="M21 16h38v21H21zm0 26h38v21H21z" fill="#a9c9b4"/><path d="M33 21h14v6H33zm0 26h14v6H33z" fill="#fff6d9"/><path d="M35 32h10m-10 26h10"/>'
  ],
  board: [
    'Notice board',
    'Follow-ups',
    '<path d="M23 19L40 7l17 12"/><rect x="6" y="19" width="68" height="46" rx="2" fill="#c58b54"/><path d="M15 26l25 3-3 28-25-3z" fill="#fff6d9"/><path d="M44 34l21-3 3 22-21 3z" fill="#f2c462"/><path d="M19 36l14 2m-15 4 10 1m24 1 3 3 6-8"/><circle cx="28" cy="29" r="3" fill="#d65c48"/>'
  ]
};

export function libraryRoom() {
  return Object.entries(furniture)
    .map(
      ([key, [name, hint, art]]) =>
        `<button type="button" data-room="${key}"><svg aria-hidden="true" viewBox="0 0 80 80" fill="none" stroke="#49392e" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">${art}</svg><strong>${name}</strong><span>${hint}</span></button>`
    )
    .join('');
}

export function openDocumentsLibrary(page, trigger, options = {}) {
  const manager = page?.documentsManager || options.quickManager;
  if (!manager || !page.workspaceId || page.library?.open) return;
  const id = page.workspaceId;
  const dialog = document.createElement('dialog');
  dialog.className = 'documents-library';
  dialog.setAttribute('aria-labelledby', 'library-title');
  dialog.innerHTML = `
    <header><button type="button" data-librarian></button><button type="button" data-close>Close <span aria-hidden="true">×</span></button></header>
    <h2 id="library-title">Documents Library</h2>
    <form role="search"><input type="search" maxlength="128" aria-label="Search documents" placeholder="Collection, filename or passage" required><button class="library-primary">Search</button></form>
    <p data-overview></p>
    <nav aria-label="Library places">${libraryRoom()}</nav>
    <section aria-label="Library activity"><h3 tabindex="-1"></h3><div data-content></div><p role="status"></p></section>`;
  const $ = selector => dialog.querySelector(selector);
  const body = $('[data-content]'),
    status = $('[role=status]'),
    input = $('input');
  const node = (tag, text) => {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  };
  function button(text, fn) {
    const b = node('button', text);
    b.type = 'button';
    b.onclick = fn;
    return b;
  }
  let revision = 0;
  function show(room, heading = furniture[room][0]) {
    for (const b of dialog.querySelectorAll('[data-room]'))
      b.setAttribute('aria-pressed', String(b.dataset.room === room));
    $('h3').textContent = heading;
    body.replaceChildren();
    status.textContent = '';
    return ++revision;
  }
  const current = n =>
    dialog.open &&
    n === revision &&
    page.workspaceId === id &&
    (page.documentsManager || options.quickManager);
  const origin = () =>
    trigger?.isConnected
      ? trigger
      : options.opener?.() || document.querySelector('[data-cmd-library]');
  let restore = true;
  function handoff(fn) {
    restore = false;
    dialog.close();
    fn(origin());
  }
  dialog.onclose = () => {
    revision++;
    if (page.library === dialog) page.library = null;
    dialog.remove();
    if (restore && !page._destroyed && page.workspaceId === id) {
      origin()?.focus({ preventScroll: true });
      options.onReturn?.();
    }
  };
  $('[data-close]').onclick = () => dialog.close();
  $('[data-librarian]').textContent = `${manager.name} · Librarian`;
  if (!manager.open)
    $('[data-librarian]').replaceWith(node('strong', manager.name + ' · Librarian'));
  else
    $('[data-librarian]').onclick = () =>
      handoff(el => {
        el?.focus({ preventScroll: true });
        page.documentsManager.open();
      });
  const channel =
    typeof BroadcastChannel === 'function' ? new BroadcastChannel('ori-file-search-v1') : null;
  const notify = () => channel?.postMessage('changed');
  const load = (action, data = {}) => request('library', { workspace: id, action, ...data });
  async function run(room, title, read, paint) {
    const n = show(room, title);
    $('h3').focus({ preventScroll: true });
    status.textContent = 'Working…';
    try {
      const result = await read();
      if (!current(n)) return;
      status.textContent = '';
      if (result.folders) desk.update(result);
      paint(result);
    } catch (error) {
      if (!current(n)) return;
      status.textContent = error.message || 'Check access and try again.';
      body.append(button('Return to the desk', desk.desk));
    }
  }
  const ui = {
    page,
    manager,
    dialog,
    id,
    node,
    button,
    body,
    status,
    show,
    run,
    notify,
    load,
    input
  };
  Object.assign(ui, libraryCollection(ui, handoff));
  const desk = libraryDesk(ui);
  function refresh() {
    desk.desk();
    const n = revision;
    load('state')
      .then(result => {
        if (current(n)) desk.update(result);
      })
      .catch(() => {
        if (current(n))
          $('[data-overview]').textContent =
            'Local search unavailable. Check your folder and Manager.';
      });
  }
  channel?.addEventListener('message', refresh);
  dialog.addEventListener('close', () => channel?.close(), { once: true });
  const board = libraryBoard({ ...ui, access: desk.access }, handoff);
  const rooms = {
    desk: desk.desk,
    shelves: libraryShelves(ui),
    cabinet() {
      body.append(
        node(
          'p',
          'Review proposed moves in Filing. History shows what changed and what you can undo.'
        )
      );
      const link = manager.linkedFolder;
      const managed = window.FileJanitorConsole?.managedReferenceId();
      if (managed && (!link || managed === link)) {
        for (const tab of ['review', 'history'])
          body.append(
            button(tab === 'review' ? 'Review filing' : 'History', () =>
              handoff(trigger => window.FileJanitorConsole.open({ tab, trigger }))
            )
          );
      } else if (link)
        body.append(
          button('Review linked folder in Files', () =>
            handoff(() => window.workspaceCommand.openFilesAtFolder(link))
          )
        );
      else
        body.append(
          button('Filing setup', () =>
            handoff(el => window.FileJanitorConsole?.openStationBuild(id, el))
          )
        );
    },
    board: () => board()
  };
  for (const b of dialog.querySelectorAll('[data-room]'))
    b.onclick = () => {
      show(b.dataset.room);
      rooms[b.dataset.room]();
    };
  $('form').onsubmit = event => {
    event.preventDefault();
    desk.search();
  };
  page.library = dialog;
  document.body.append(dialog);
  dialog.showModal();
  if (options.collection || options.room === 'review') ui.collection(options.collection);
  else if (options.room === 'ungrouped') ui.ungrouped();
  else if (options.weekly) board(options.weekly);
  else if (options.access) desk.access();
  else if (options.term) {
    input.value = options.term;
    desk.search();
  } else if (options.room === 'shelves' || options.room === 'board') {
    show(options.room);
    rooms[options.room]();
  } else refresh();
}
