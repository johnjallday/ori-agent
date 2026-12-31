import { chromeText as text } from './workspace-command-chrome.js';
import { readDownloads } from './downloads-answer.js';
import { matchPlace, downloadRequest } from './downloads-inbox.js';
import { mailroomRead, openMailroom } from './downloads-mailroom.js';
import { downloadsHelp } from './downloads-help.js';
import {
  desktopDraft,
  desktopOverview,
  openDesktopWorkbench,
  readDesktop
} from './desktop-workbench.js';
import { openDocumentsLibrary } from './documents-library.js';
import { request } from './file-search-api.js';
import { findingTarget } from './away-links.js';
import { openAwayFiles } from './away-file.js';

// Never infer a room from a title, a path, the first link or the selected agent.
export function interiorFor(page, { allowLookOnly = false } = {}) {
  const ws = page?.workspace;
  if (
    !ws ||
    !page.workspaceId ||
    page._destroyed ||
    !page.directoriesLoaded ||
    page.directoriesLoadFailed ||
    ws.kind === 'group' ||
    ws.designation === 'personal_hq'
  )
    return null;
  const librarian = page.documentsManager;
  const anchor = ws.shared_data?.anchor_directory_reference_id;
  const link = librarian?.linkedFolder || anchor;
  if (ws.id && ws.id !== page.workspaceId) return null;
  const dir = page.directories?.find(d => d.id === link && d.source === 'reference');
  if (!link || !dir || dir.internal || dir.on_map || dir.missing) return null;
  // Guided and hired anchors, and a managed workspace's exact linked look,
  // are verified by the Library owner, not the generic folder presentation.
  if (librarian) {
    if (
      !librarian.name ||
      (librarian.libraryUnavailable && !allowLookOnly) ||
      librarian.needsVerification ||
      (dir.overview_room &&
        (dir.overview_room.kind !== 'documents' || dir.overview_room.manager !== librarian.name)) ||
      (librarian.linkedFolder && (anchor || ws.shape !== 'managed')) ||
      !page.isWorkspaceEntryAgent?.(librarian.name)
    )
      return null;
    return { kind: 'documents', manager: librarian.name, dir, id: page.workspaceId };
  }
  const { kind, manager } = dir.overview_room || {};
  if (
    !['downloads', 'documents', 'desktop'].includes(kind) ||
    !manager ||
    !page.isWorkspaceEntryAgent?.(manager)
  )
    return null;
  return { kind, manager, dir, id: page.workspaceId };
}

// Collection references arrive on Map. Quick setup has no guided report
// to handle that link, and must not manufacture one or switch views.
export function openQuickLibraryLink(page) {
  if (page.openedLibraryLink || page.documentsManager) return;
  const room = interiorFor(page);
  if (room?.kind !== 'documents') return;
  page.openedLibraryLink = true;
  openDocumentsLibrary(page, null, {
    quickManager: { name: room.manager },
    room: 'shelves',
    opener: () => document.querySelector('[data-cmd-view-mode][aria-pressed="true"]')
  });
}

export function incoming(answer, places) {
  if (!answer) return null;
  const note = [];
  if (answer.partial) note.push('Only part of Downloads could be listed.');
  if (answer.readOnly) note.push('Read only. Check permissions in Files.');
  else if (!places) note.push('Destination suggestions are unavailable.');
  const count = answer.count;
  return {
    title: count
      ? answer.heading
      : answer.partial
        ? 'Incomplete listing'
        : answer.reviewed
          ? 'No new files'
          : 'No loose files',
    note:
      note.join(' ') ||
      (count
        ? 'Review each file before anything moves.'
        : 'You can still check your review history.'),
    rows: answer.names.slice(0, 4).map(name => {
      const hit = !answer.readOnly && matchPlace(name, places || []);
      return [name, hit ? `Name matches ${hit.name}` : ''];
    }),
    disabled: answer.readOnly
  };
}

// Downloads nobody asked for yet: the button is the asking.
const unasked = note => ({
  first: true,
  title: 'Incoming files',
  action: 'Show incoming files',
  note
});

async function mailroomSummary({ id, dir }, page, action) {
  // Ordinary anchors already have a Files-owned read. Quick setup never
  // subscribes to that poll: its first listing requires the button press.
  const answers = dir.downloads && page.linkedLooks?.downloads;
  // Unless new files are watched, coming back from the Mailroom shows what it
  // just read instead of listing Downloads again.
  const back = action === 'return' && !downloadsHelp.lists();
  // The page has not set up its own read yet. Do not list in its place before
  // the choice is known to allow it: the page paints again when it has.
  if (dir.downloads && !answers && action === 'initial' && !downloadsHelp.lists()) return undefined;
  const answer = answers
    ? action === 'initial' || back
      ? answers.get(dir.id)
      : await answers.refresh(dir.id)
    : (back && mailroomRead(id)) || (await readDownloads(id, dir.id));
  if (answer === undefined) return undefined;
  if (answer?.unread) return unasked('Ori lists Downloads only when you open it.');
  const places =
    answer?.count && !answer.readOnly
      ? await downloadRequest(
          `/api/workspaces/${encodeURIComponent(id)}/directories/${encodeURIComponent(dir.id)}/suggest-places`
        ).catch(() => null)
      : { places: [] };
  return incoming(answer, places?.places);
}

export function librarySummary(view) {
  if (!view || view.unavailable) return null;
  const note = !view.filenames
    ? 'Review filename access at the reading desk. Content search stays off until you approve it.'
    : !view.content
      ? 'Filenames only. Content search is off.'
      : 'Search locally by filename or passage.';
  const folders = view.folder_shelf?.items || [];
  const keys = folders.map((_, i) => (i ? `collection-${i}` : 'collection'));
  return {
    title: 'Search documents',
    note: view.partial ? `Some sources are incomplete. ${note}` : note,
    rows: (view.recent || []).map(name => [name, 'Recently modified']),
    shortcuts: Object.fromEntries(folders.map((item, i) => [keys[i], item.id])),
    links: [
      ...(view.folder_shelf?.pending || view.folder_shelf?.more
        ? [
            [
              'review',
              'Resume discovery',
              [view.folder_shelf.pending ? `${view.folder_shelf.pending} to review` : 'More names']
            ]
          ]
        : []),
      ...folders.map((item, i) => [keys[i], 'Folder collection', [item.title]]),
      ['shelves', 'Collections', view.collections],
      ['board', 'Dates to review', view.dates]
    ]
  };
}

const rooms = {
  desktop: {
    title: 'Workbench',
    art: 'workbench',
    action: 'Open workbench',
    async read({ id, dir }) {
      if (dir.desktopManual) {
        const draft = await desktopDraft(id, dir.id);
        if (draft?.look_state === 'looking')
          return {
            title: draft.look_waiting ? 'Waiting to look' : 'Checking top-level names…',
            note: 'Refresh to see the result. No file contents are opened.'
          };
        if (draft?.look_state === 'failed')
          return {
            title: 'First look didn’t finish',
            note: draft.look_failure || 'Check the folder and manager. Nothing moved.'
          };
        return {
          title: draft?.observation || 'What would you like to pick up?',
          note: draft?.look_link
            ? 'Meet your manager for an optional first look, or browse locally. No files listed yet.'
            : 'Resume work, keep reminders visible or review screenshots. Nothing moves without your approval.'
        };
      }
      // Share the in-flight station read, never a result from an earlier visit.
      return dir.desktopOverview || desktopOverview(await readDesktop(id, dir.id));
    },
    open(c, { id, dir, manager }, opener, back, action, away) {
      openDesktopWorkbench({
        away,
        workspace: id,
        dir,
        overview: true,
        face: c.page.commanderFacePresentation?.(manager)?.markup?.('desktop-manager'),
        files: () => c.openFilesAtFolder(dir.id),
        back(status, leave) {
          if (!opener()) return;
          dir.desktopStatus = status;
          if (leave) return leave();
          opener().focus({ preventScroll: true });
          back();
        }
      });
    }
  },
  documents: {
    title: 'Library',
    art: 'library',
    action: 'Search',
    async read({ id }) {
      const { overview } = await request('library', { workspace: id, action: 'overview' });
      return librarySummary(overview);
    },
    open(c, room, opener, back, action, away) {
      const origin = () => opener(action) || opener();
      openDocumentsLibrary(c.page, origin(), {
        away,
        quickManager: room.dir.overview_room?.kind === 'documents' ? { name: room.manager } : null,
        term: action === 'open' ? room.query?.trim() : '',
        collection: room.summary?.shortcuts?.[action],
        room: action,
        opener: origin,
        onReturn: back
      });
    }
  },
  downloads: {
    title: 'Mailroom',
    art: 'mailroom',
    action: 'Review inbox',
    read: mailroomSummary,
    open(c, room, opener, back, action, away) {
      openMailroom({
        away,
        workspaceId: room.id,
        link: room.dir.id,
        anchored: true,
        slug: c.page.workspaceSlug || c.page.workspace.folder_slug,
        answers: c.page.linkedLooks?.downloads,
        opener,
        openFiles: () => c.openFilesAtFolder(room.dir.id),
        onOverviewReturn: back
      });
    }
  }
};

export function interiorHTML(c) {
  if (c.isGroupWorkspace()) return '';
  const room = interiorFor(c.page, { allowLookOnly: true });
  if (!room) return '';
  const manager = c.page.documentsManager;
  const guide = manager?.teach
    ? `<button type="button" data-documents-guide aria-haspopup="dialog"><i class="bi bi-mortarboard" aria-hidden="true"></i> <span class="wi-teach">Teach ${text(manager.name)}</span> <span class="wi-waiting" hidden></span></button>`
    : '';
  const look =
    (manager?.openFirstLook
      ? '<button type="button" data-documents-first-look aria-haspopup="dialog"><i class="bi bi-binoculars" aria-hidden="true"></i> First look</button>'
      : '') + guide;
  // A metadata-only manager can still open the report without a Library.
  if (manager?.libraryUnavailable) return look ? `<div class="wi-look-only">${look}</div>` : '';
  const { title, art } = rooms[room.kind];
  const face = c.agentCharacterHTML({ name: room.manager, tone: 'idle' }, 'roster');
  return `<section class="ws-interior" data-interior="${room.kind}" aria-labelledby="interior-title">
    <img class="wi-scene" src="/icons/interiors/${art}.svg" alt="">
    <header>${face}<div><h2 id="interior-title">${title}</h2><span>${text(room.manager)}</span></div>
      ${room.kind === 'documents' ? look : ''}
      <button type="button" data-interior-action="chat" hidden aria-label="Chat with ${text(room.manager)}"><i class="bi bi-chat-dots" aria-hidden="true"></i> Chat</button></header>
    <div class="wi-desk"><div role="status"></div>
    ${room.kind === 'documents' ? '<input data-interior-search type="search" maxlength="128" aria-label="Search documents" placeholder="Find in Library" title="Collection, filename or passage">' : ''}
    <div class="wi-controls"></div></div>
    <div class="wi-list"></div></section>`;
}

function paint(host, room) {
  const { summary, kind } = room;
  const view =
    summary === undefined
      ? { title: 'Checking…', disabled: true }
      : summary || {
          title: 'Folder unavailable',
          note: 'Check the link and permissions in Files.',
          disabled: true
        };
  host.querySelector('[role=status]').innerHTML =
    `<strong>${text(view.title)}</strong>${view.note ? `<p>${text(view.note)}</p>` : ''}`;
  host.querySelector('.wi-list').innerHTML = view.rows?.length
    ? `<ul>${view.rows
        .map(([name, hint]) => `<li><bdi>${text(name)}</bdi><span>${text(hint)}</span></li>`)
        .join('')}</ul>`
    : '';
  for (const [key, title, items] of view.links || []) {
    if (!items?.length) continue;
    host
      .querySelector('.wi-list')
      .insertAdjacentHTML(
        'beforeend',
        `<button type="button" data-interior-action="${key}">${title} · ${text(items.join(' · '))} →</button>`
      );
  }
  const input = host.querySelector('input');
  if (input) {
    input.disabled = !!view.disabled;
    input.value = room.query || '';
  }
  host.querySelector('.wi-controls').innerHTML =
    `<button type="button" class="wi-primary" data-interior-action="open" ${view.disabled ? 'disabled' : ''}>${text(view.action || rooms[kind].action)}</button>
    ${!view.first ? '<button type="button" data-interior-action="refresh" aria-label="Refresh folder" title="Refresh"><i class="bi bi-arrow-clockwise" aria-hidden="true"></i></button>' : ''}`;
}

// A command repaint replaces the DOM, not the current read. Leave the tab or
// replace the reference and late replies (including dialog returns) go inert.
export function bindInterior(c) {
  const guide = c.container?.querySelector?.('[data-documents-guide]');
  if (guide && c.viewMode === 'details') {
    const waiting = guide.querySelector('.wi-waiting');
    c.page.documentsManager?.watchQuestions?.(label => {
      waiting.textContent = label;
      waiting.hidden = !label;
    });
    guide.onclick = () => {
      if (
        guide.isConnected &&
        c.viewMode === 'details' &&
        interiorFor(c.page, { allowLookOnly: true })?.kind === 'documents'
      )
        c.page.documentsManager?.teach?.(guide);
    };
  }
  const firstLook = c.container?.querySelector?.('[data-documents-first-look]');
  if (firstLook && c.viewMode === 'details') {
    firstLook.onclick = () => {
      const page = c.page;
      if (
        firstLook.isConnected &&
        c.viewMode === 'details' &&
        interiorFor(page, { allowLookOnly: true })?.kind === 'documents'
      )
        page.documentsManager?.openFirstLook?.(true);
    };
  }
  const host = c.container?.querySelector?.('.ws-interior');
  const next = host && c.viewMode === 'details' && interiorFor(c.page);
  let room = c.interior;
  if (
    room &&
    (!next ||
      room.kind !== next.kind ||
      room.dir !== next.dir ||
      room.manager !== next.manager ||
      room.id !== next.id)
  ) {
    room.dispose();
    c.interior = room = null;
  }
  if (!next) {
    // A revoked anchor has no interior at all. A stale bookmark should
    // explain that refusal, not silently strand the owner on Overview.
    if (
      c.viewMode === 'details' &&
      c.page?.directoriesLoaded &&
      !c.page.openedAwayLink &&
      !c.page._destroyed
    ) {
      const key = Object.keys(rooms).find(k => findingTarget(globalThis.location?.hash, k));
      if (key) {
        c.page.openedAwayLink = true;
        openAwayFiles(key, c.page.workspaceId, null, null, { unavailable: true });
      }
    }
    return;
  }
  if (!room) c.interior = room = mount(c, next);
  else if (room.dir.downloads && room.answer !== c.page.linkedLooks?.downloads?.get(room.dir.id))
    room.sync();
  room.host = host;
  paint(host, room);
  room.chat();
  const target = findingTarget(globalThis.location?.hash, room.kind);
  if (target && !c.page.openedAwayLink) {
    c.page.openedAwayLink = true;
    room.openFinding(target);
  }
  const search = host.querySelector('input');
  if (search) {
    search.oninput = () => {
      room.query = search.value;
    };
    search.onkeydown = event => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        room.activate('open');
      }
    };
  }
  host.addEventListener('click', event => {
    const button = event.target.closest('[data-interior-action]');
    if (button && !button.disabled) room.activate(button.dataset.interiorAction);
  });
}

// The separate first-look owner stays mounted, with its existing consent
// controls. Fold the optional offer above the toolbar only while in a room.
function foldLook(doc) {
  const offer = doc?.getElementById('workspaceAssignedFolderLook');
  if (!offer) return;
  const details = doc.createElement('details');
  details.className = 'wi-first-look';
  const summary = doc.createElement('summary');
  summary.textContent = 'Manager’s first look';
  offer.before(details);
  details.append(summary, offer);
  return () => details.replaceWith(offer);
}

function mount(c, room) {
  const { id, dir, kind, manager } = room;
  const spec = rooms[kind];
  const page = c.page;
  const current = () =>
    c.interior === room && !page._destroyed && c.viewMode === 'details' && room.host?.isConnected;
  const opener = (action = 'open') =>
    current() ? room.host.querySelector(`[data-interior-action="${action}"]`) : null;
  const chat = () => {
    const button = opener('chat');
    if (!button) return;
    const entry = window.PersonalAssistantRecipient?.resolution()?.options.find(
      o => o.kind === 'workspace_entry'
    );
    button.hidden = !(
      entry?.available &&
      entry.workspaceId === id &&
      entry.name === manager &&
      window.PersonalAssistantPanel?.openManager
    );
  };
  let generation = 0;
  async function update(action) {
    if (room.opening) return;
    const shortcut = room.summary?.shortcuts?.[action];
    room.opening = ['open', 'shelves', 'board', 'review'].includes(action) || Boolean(shortcut);
    if (room.opening) room.host.setAttribute?.('aria-busy', 'true');
    const run = ++generation;
    const valid = () => current() && run === generation;
    try {
      if (kind !== 'documents' && action !== 'initial') {
        const ws = await downloadRequest(`/api/workspaces/${encodeURIComponent(id)}`);
        if (!valid()) return;
        const ref = ws.directory_references?.find(d => d.id === dir.id);
        if (
          ref?.missing ||
          ref?.overview_room?.kind !== kind ||
          ref.overview_room.manager !== manager
        )
          throw Error();
      }
      if (room.opening && !room.summary?.first) {
        if (kind === 'documents') {
          const fresh = await spec.read(room);
          if (!fresh || (shortcut && fresh.shortcuts?.[action] !== shortcut)) throw Error();
          if (!valid()) return;
        }
        spec.open(
          c,
          room,
          opener,
          () => {
            if (current()) void update('return');
          },
          action
        );
        return;
      }
      if (dir.downloads) room.answer = page.linkedLooks?.downloads?.get(dir.id);
      const summary = await spec.read(room, page, action);
      if (!valid()) return;
      room.summary = summary;
    } catch {
      if (!valid()) return;
      room.summary = null;
    } finally {
      if (run === generation) {
        room.opening = false;
        room.host?.removeAttribute?.('aria-busy');
      }
    }
    const focused =
      room.host.contains(document.activeElement) && document.activeElement.dataset.interiorAction;
    paint(room.host, room);
    if (focused) {
      const target = opener(focused);
      (target && !target.disabled ? target : opener('refresh'))?.focus({ preventScroll: true });
    }
  }
  const refresh = async () => {
    // Ordinary Downloads already refreshes on focus through linkedLooks.
    const wanted = () =>
      current() &&
      !dir.downloads &&
      !room.summary?.first &&
      !document.querySelector('dialog[open]');
    if (!wanted()) return;
    // Another tab may have chosen since this one was last looked at.
    if (kind === 'downloads' && (!(await downloadsHelp.mayList()) || !wanted())) return;
    void update('refresh');
  };
  const channel =
    kind === 'documents' && typeof BroadcastChannel === 'function'
      ? new BroadcastChannel('ori-file-search-v1')
      : null;
  channel?.addEventListener('message', refresh);
  const reportChanged = event => {
    if (kind === 'documents' && event.detail?.workspaceID === id && current())
      void update('refresh');
  };
  const reportHost = kind === 'documents' ? c.container.ownerDocument : null;
  reportHost?.addEventListener('ori:documents-look-changed', reportChanged);
  const restoreLook = !page.documentsManager && foldLook(c.container.ownerDocument);
  const stopChat = window.PersonalAssistantRecipient?.onChange?.(chat);
  window.addEventListener('focus', refresh);
  room.dispose = () => {
    window.removeEventListener('focus', refresh);
    reportHost?.removeEventListener('ori:documents-look-changed', reportChanged);
    channel?.close();
    if (restoreLook) restoreLook();
    stopChat?.();
  };
  room.openFinding = target => {
    if (current()) spec.open(c, room, opener, refresh, 'away', target);
  };
  room.chat = chat;
  room.sync = () => void update('initial');
  room.activate = action => {
    if (!current()) return;
    if (action === 'chat')
      return window.PersonalAssistantPanel?.openManager(opener('chat'), id, manager);
    void update(action);
  };
  if (kind === 'downloads' && !dir.downloads) {
    room.summary = unasked(
      'List filenames here without starting a first look or giving your manager access.'
    );
  } else void update('initial');
  return room;
}
