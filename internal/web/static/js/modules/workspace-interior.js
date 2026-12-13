import { chromeText as text } from './workspace-command-chrome.js';
import { readDownloads } from './downloads-answer.js';
import { matchPlace, downloadRequest } from './downloads-inbox.js';
import { openMailroom } from './downloads-mailroom.js';

// Never infer a room from a title, a path, the first link or the selected agent.
export function interiorFor(page) {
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
  const link = ws.shared_data?.anchor_directory_reference_id;
  const dir = page.directories?.find(d => d.id === link && d.source === 'reference');
  if (!link || !dir || dir.internal || dir.on_map || dir.missing) return null;
  const { kind, manager } = dir.overview_room || {};
  if (kind !== 'downloads' || !manager || !page.isWorkspaceEntryAgent?.(manager)) return null;
  return { kind, manager, dir, id: page.workspaceId };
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

async function mailroomSummary({ id, dir }, page, initial) {
  // Ordinary anchors already have a Files-owned read. Quick setup never
  // subscribes to that poll: its first listing requires the button press.
  const answers = dir.downloads && page.linkedLooks?.downloads;
  const answer = answers
    ? initial
      ? answers.get(dir.id)
      : await answers.refresh(dir.id)
    : await readDownloads(id, dir.id);
  if (answer === undefined) return undefined;
  const places =
    answer?.count && !answer.readOnly
      ? await downloadRequest(
          `/api/workspaces/${encodeURIComponent(id)}/directories/${encodeURIComponent(dir.id)}/suggest-places`
        ).catch(() => null)
      : { places: [] };
  return incoming(answer, places?.places);
}

const rooms = {
  downloads: {
    title: 'Mailroom',
    art: 'mailroom',
    action: 'Review inbox',
    read: mailroomSummary,
    open(c, room, opener, back) {
      openMailroom({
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
  const room = interiorFor(c.page);
  if (!room) return '';
  const { title, art } = rooms[room.kind];
  const face = c.agentCharacterHTML({ name: room.manager, tone: 'idle' }, 'roster');
  return `<section class="ws-interior" data-interior="${room.kind}" aria-labelledby="interior-title">
    <img class="wi-scene" src="/icons/interiors/${art}.svg" alt="">
    <header>${face}<div><h2 id="interior-title">${title}</h2><span>${text(room.manager)}</span></div>
      <button type="button" data-interior-action="chat" hidden aria-label="Chat with ${text(room.manager)}"><i class="bi bi-chat-dots" aria-hidden="true"></i> Chat</button></header>
    <div class="wi-desk"><div role="status"></div><div class="wi-controls"></div></div>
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
  host.querySelector('.wi-controls').innerHTML =
    `<button type="button" class="wi-primary" data-interior-action="open" ${view.disabled ? 'disabled' : ''}>${text(view.action || rooms[kind].action)}</button>
    ${!view.first ? '<button type="button" data-interior-action="refresh" aria-label="Refresh folder" title="Refresh"><i class="bi bi-arrow-clockwise" aria-hidden="true"></i></button>' : ''}`;
}

// A command repaint replaces the DOM, not the current read. Leave the tab or
// replace the reference and late replies (including dialog returns) go inert.
export function bindInterior(c) {
  const host = c.container?.querySelector?.('.ws-interior');
  const next = host && c.viewMode === 'details' && interiorFor(c.page);
  let room = c.interior;
  if (
    room &&
    (!next || room.dir !== next.dir || room.manager !== next.manager || room.id !== next.id)
  ) {
    room.dispose();
    c.interior = room = null;
  }
  if (!next) return;
  if (!room) c.interior = room = mount(c, next);
  else if (room.dir.downloads && room.answer !== c.page.linkedLooks?.downloads?.get(room.dir.id))
    room.sync();
  room.host = host;
  paint(host, room);
  room.chat();
  host.addEventListener('click', event => {
    const button = event.target.closest('[data-interior-action]');
    if (button && !button.disabled) room.activate(button.dataset.interiorAction);
  });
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
    room.opening = action === 'open';
    const run = ++generation;
    const valid = () => current() && run === generation;
    try {
      if (action !== 'initial') {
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
      if (action === 'open' && !room.summary?.first) {
        spec.open(c, room, opener, () => {
          if (current()) void update('return');
        });
        return;
      }
      if (dir.downloads) room.answer = page.linkedLooks?.downloads?.get(dir.id);
      const summary = await spec.read(room, page, action === 'initial');
      if (!valid()) return;
      room.summary = summary;
    } catch {
      if (!valid()) return;
      room.summary = null;
    } finally {
      if (run === generation) room.opening = false;
    }
    const focused =
      room.host.contains(document.activeElement) && document.activeElement.dataset.interiorAction;
    paint(room.host, room);
    if (focused)
      opener(room.summary?.disabled || !room.summary ? 'refresh' : focused)?.focus({
        preventScroll: true
      });
  }
  const refresh = () => {
    if (current() && !room.summary?.first && !document.querySelector('dialog[open]'))
      void update('refresh');
  };
  const stopChat = window.PersonalAssistantRecipient?.onChange?.(chat);
  window.addEventListener('focus', refresh);
  room.dispose = () => {
    window.removeEventListener('focus', refresh);
    stopChat?.();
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
    room.summary = {
      first: true,
      title: 'Incoming files',
      action: 'Show incoming files',
      note: 'List filenames here without starting a first look or giving your manager access.'
    };
  } else void update('initial');
  return room;
}
