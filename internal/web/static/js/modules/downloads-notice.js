// One compact notice for finished downloads, on whichever Ori page is open. It
// opens the Mailroom; it never reads, moves or sends a file by itself.
import { BROWSER, downloadsHelp } from './downloads-help.js';
import { inboxPortrait } from './downloads-lead.js';
import { workspaceRootURL } from './workspace-routes.js';

/** What the notice says, or null when there is nothing to say. */
export function noticeWords(status) {
  const notice = status?.notice;
  if (!notice?.count) return null;
  const one = notice.count === 1;
  const lead = status.links?.[0]?.lead || null;
  return {
    lead,
    who: `Ori · ${lead?.lead || 'Downloads'}`,
    // In browser mode every file in the notice is one Chrome reported. Said
    // apart from the name, which a long one may cut short.
    source: status.mode === BROWSER ? 'Browser download' : '',
    title: one ? notice.name : `${notice.count} new downloads`,
    action: !one ? 'Choose a file' : lead ? 'Help with this file' : 'File options'
  };
}

export function mountDownloadsNotice(help = downloadsHelp, doc = document, win = window) {
  const node = (tag, cls = '', text = '') => {
    const el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const host = node('aside', 'dl-notice');
  host.setAttribute('aria-label', 'New downloads');
  host.hidden = true;
  const open = node('button', 'dl-notice-open');
  open.type = 'button';
  const words = node('span', 'dl-notice-words');
  const who = node('small');
  const title = node('strong');
  const action = node('span', 'dl-notice-action');
  const face = node('span', 'dl-notice-face');
  face.setAttribute('aria-hidden', 'true');
  words.append(who, title, action);
  open.append(face, words);
  const dismiss = node('button', 'dl-notice-dismiss', '×');
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', 'Dismiss download help');
  const problem = node('p', 'dl-notice-problem');
  problem.setAttribute('role', 'alert');
  host.append(open, dismiss, problem);
  // Said once for each change, apart from the buttons, which keep their focus.
  const said = node('div', 'visually-hidden');
  said.setAttribute('role', 'status');
  doc.body.prepend(host, said);

  let shown = null;
  let drawn;
  let before = null;
  host.addEventListener('focusin', event => {
    if (!host.contains(event.relatedTarget)) before = event.relatedTarget;
  });
  function paint(status) {
    const next = noticeWords(status);
    const focused = host.contains(doc.activeElement);
    shown = next ? status : null;
    host.hidden = !next;
    if (!next) {
      said.textContent = '';
      problem.textContent = '';
      // The notice went away under the keyboard: go back to where it was.
      if (focused && before?.isConnected) before.focus({ preventScroll: true });
      return;
    }
    if (title.textContent !== next.title) said.textContent = `New in Downloads: ${next.title}`;
    // Redraw the portrait only for another lead or another look.
    const portrait = JSON.stringify(next.lead);
    if (portrait !== drawn) {
      drawn = portrait;
      face.replaceChildren();
      if (next.lead) inboxPortrait(face, next.lead, win);
      else face.append(node('i', 'bi bi-inbox'));
    }
    who.replaceChildren(node('span', 'dl-notice-who', next.who));
    if (next.source) who.append(node('span', 'dl-notice-source', `· ${next.source}`));
    title.textContent = next.title;
    action.textContent = next.action + ' →';
  }
  open.addEventListener('click', async () => {
    const link = shown?.links?.[0];
    if (!link) return;
    const page = win.workspaceCommand?.page;
    const here = page?.workspaceId === link.workspace_id ? page : null;
    const { openMailroom } = await import('./downloads-mailroom.js');
    openMailroom({
      workspaceId: link.workspace_id,
      link: link.directory_id,
      slug: link.slug,
      anchored: link.anchored === true,
      arrivals: true,
      backLabel: '← Back',
      answers: here?.linkedLooks?.downloads,
      opener: () => (host.hidden ? before : open),
      openFiles: () =>
        here
          ? win.workspaceCommand.openFilesAtFolder(link.directory_id)
          : win.location.assign(workspaceRootURL(link.slug, { search: 'mode=files' }))
    });
  });
  dismiss.addEventListener('click', async () => {
    const notice = shown?.notice;
    dismiss.disabled = true;
    problem.textContent = '';
    try {
      await help.leave(notice);
    } catch (error) {
      problem.textContent = error.status
        ? error.message
        : 'Couldn’t dismiss this. Check that Ori is running.';
    } finally {
      dismiss.disabled = false;
    }
  });
  const stop = help.subscribe(paint);
  return () => {
    stop();
    host.remove();
    said.remove();
  };
}

if (globalThis.document?.body && globalThis.window) {
  mountDownloadsNotice();
  downloadsHelp.start();
}
