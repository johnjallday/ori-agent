import { openInbox } from './downloads-inbox.js';
import { readDownloads, UNREAD } from './downloads-answer.js';
import { downloadsHelp } from './downloads-help.js';
import { leadOf, sortingDesk } from './downloads-lead.js';
import { workspaceRootURL } from './workspace-routes.js';

export function mailroomSign(answer) {
  if (answer === undefined) return 'Checking…';
  if (!answer) return 'Unavailable';
  if (answer.unread) return 'Open to check';
  if (!answer.count && !answer.partial) return answer.reviewed ? 'No new files' : 'No loose files';
  return answer.heading;
}

export function mailroomStation(answer, anchored) {
  const sign = mailroomSign(answer);
  const kind = anchored ? 'Downloads workspace' : 'Linked Downloads';
  return {
    sign,
    value: `${kind} · ${sign}`,
    description: 'Open mailroom',
    tone: answer === undefined ? 'loading' : !answer ? 'degraded' : answer.count ? 'attention' : ''
  };
}

// Signs on this page that show a workspace's count. The Mailroom can be opened
// from a sign, from the workspace or from the notice; each read reaches all.
const signs = new Set();
// What the Mailroom last read for each workspace, for the modes in which
// nothing else reads it. A new mode starts over.
const lastRead = new Map();
let listed = downloadsHelp.lists();
downloadsHelp.subscribe(() => {
  if (listed !== downloadsHelp.lists()) lastRead.clear();
  listed = downloadsHelp.lists();
});

/** What the person last saw in this workspace's Mailroom, if anything. */
export const mailroomRead = workspaceId => lastRead.get(workspaceId);

export function openMailroom({
  away,
  workspaceId,
  link,
  slug,
  anchored,
  opener,
  openFiles,
  report,
  answers,
  arrivals,
  summaryRow,
  backLabel,
  onOverviewReturn
}) {
  if (document.querySelector('dialog.dm-room[open]')) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'dm-room';
  dialog.setAttribute('aria-label', 'Downloads mailroom');
  document.body.append(dialog);
  const closed = new AbortController();
  function leave(action) {
    closed.abort();
    dialog.close();
    dialog.remove();
    const trigger = opener?.();
    if (action) action(trigger);
    else {
      trigger?.focus({ preventScroll: true });
      onOverviewReturn?.();
    }
  }
  dialog.showModal();
  // Whoever leads the workspace stands at the desk, and a change of lead shows
  // while the room is open.
  const desk = sortingDesk();
  const inbox = openInbox({
    away,
    dialog,
    workspaceId,
    slug,
    anchored,
    link,
    desk,
    room: () => leave(),
    backLabel: backLabel || (onOverviewReturn ? '← Overview' : '← Back to map'),
    files: () => leave(openFiles),
    report: report && (() => leave(report)),
    answers,
    arrivals,
    summaryRow,
    onChange(answer) {
      lastRead.set(workspaceId, answer);
      for (const sign of signs) sign(workspaceId, answer);
    }
  });
  downloadsHelp.subscribe(status => inbox.staff(leadOf(status, workspaceId)), {
    signal: closed.signal
  });
  void downloadsHelp.refresh();
}

// Home and group maps keep their normal selection and camera. Only a
// host-verified anchor has this door. Other links live in the workspace.
export function bindMailroomTile(tile, ws, signal) {
  const link = ws.downloads_directory_id;
  const slot = tile.querySelector('[data-mailroom]');
  if (!slot || !link || signal.aborted) return;
  const opener = () => document.querySelector(`.ws-map-tile[data-ws-id="${CSS.escape(ws.id)}"]`);
  let revision = 0;
  const paint = answer => {
    if (signal.aborted) return;
    slot.textContent = mailroomSign(answer);
    slot.title = 'Open Downloads mailroom (M)';
    tile.setAttribute('aria-keyshortcuts', 'M');
    tile.setAttribute('aria-description', slot.textContent);
  };
  // The 30 seconds, the focus and the first paint are nobody asking.
  const refresh = async () => {
    if (document.hidden || signal.aborted || !downloadsHelp.lists()) return;
    if (!(await downloadsHelp.mayList()) || signal.aborted) return;
    const run = ++revision;
    const answer = await readDownloads(ws.id, link).catch(() => null);
    if (revision === run) paint(answer);
  };
  function open() {
    openMailroom({
      workspaceId: ws.id,
      link,
      slug: ws.folder_slug,
      anchored: true,
      opener,
      openFiles: () =>
        window.location.assign(workspaceRootURL(ws.folder_slug, { search: 'mode=files' }))
    });
  }
  const sign = (workspaceId, answer) => {
    if (workspaceId !== ws.id) return;
    revision++;
    paint(answer);
  };
  signs.add(sign);
  signal.addEventListener('abort', () => signs.delete(sign), { once: true });
  slot.addEventListener(
    'click',
    e => {
      e.stopPropagation();
      open();
    },
    { signal }
  );
  tile.addEventListener(
    'keydown',
    e => {
      if (e.key?.toLowerCase() === 'm' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        open();
      }
    },
    { signal }
  );
  let may;
  downloadsHelp.subscribe(
    () => {
      if (may === downloadsHelp.lists()) return;
      may = downloadsHelp.lists();
      if (may) return void refresh();
      revision++;
      paint(mailroomRead(ws.id) || UNREAD);
    },
    { signal }
  );
  const timer = setInterval(refresh, 30000);
  window.addEventListener('focus', refresh, { signal });
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}
