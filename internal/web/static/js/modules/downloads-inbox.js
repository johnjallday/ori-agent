import { downloadActions } from './downloads-handoff.js';
import { askingRows, downloadsAnswer } from './downloads-answer.js';
import { downloadResultText } from './downloads-report.js';
import { loadLinkedPage } from './home-tree-sources.js';

const large = 100 * 1024 * 1024;
const words = text =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const stem = name => name.replace(/\.[^.]+$/, '');
const version =
  /(?:[ _.-]+(?:v\d{1,4}|version[ _.-]*\d{1,4}|copy(?:[ _.-]*\d{1,4})?)| ?\(\d{1,4}\))$/i;
function family(name) {
  const base = stem(name);
  return (base.replace(version, '') + name.slice(base.length)).normalize('NFKC').toLowerCase();
}

// Only an unambiguous word match earns a recommendation. Never select by
// position in the server's list, infer a path or inspect archive contents.
export function matchPlace(name, places) {
  const text = ' ' + words(stem(name)) + ' ';
  const hits = places.filter(place => {
    const term = words(place.name);
    return term.length >= 3 && text.includes(' ' + term + ' ');
  });
  return hits.length === 1 ? hits[0] : null;
}

export function inboxGroups(page, places = []) {
  const rows = askingRows(page.rows);
  const families = new Map();
  for (const row of rows) {
    const key = family(row.label);
    families.set(key, (families.get(key) || 0) + 1);
  }
  const groups = [
    { title: 'Decisions', items: [] },
    { title: 'Organize', items: [] },
    { title: 'Possible copies', note: 'Similar names only. No duplicates verified.', items: [] },
    { title: 'Large files', note: '100 MiB or larger', items: [] }
  ];
  for (const row of rows) {
    const match = matchPlace(row.label, places);
    const similar = families.get(family(row.label)) > 1;
    const group = match
      ? 0
      : similar
        ? 2
        : row.meta.size >= large
          ? 3
          : /\.(zip|tar|gz|7z|rar|dmg|pkg)$/i.test(row.label)
            ? 0
            : 1;
    groups[group].items.push({ row, match, similar });
  }
  return groups.filter(group => group.items.length);
}

function sizeText(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 ** 2) return Math.ceil(n / 1024) + ' KiB';
  return (n / 1024 ** 2).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' MiB';
}

export async function downloadRequest(path, body) {
  const response = await fetch(
    path,
    body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        }
      : { cache: 'no-store' }
  );
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(
      result.message ||
        result.error?.message ||
        (typeof result.error === 'string' && result.error) ||
        'Refresh Downloads and review again.'
    );
    error.status = response.status;
    throw error;
  }
  return result;
}

// All names, paths and server messages are text nodes. Each view owns a
// generation so a response arriving after Back cannot replace a newer view.
export function openInbox({
  dialog,
  workspaceId,
  link,
  slug,
  anchored,
  room,
  backLabel = '← Mailroom',
  files,
  answers,
  onChange
}) {
  const base = `/api/workspaces/${encodeURIComponent(workspaceId)}/directories/${encodeURIComponent(link)}`;
  const node = (tag, text = '', cls = '') => {
    const el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const button = (label, action, cls) => {
    const el = node('button', label, cls);
    el.type = 'button';
    el.onclick = action;
    return el;
  };
  let revision = 0;
  let readNumber = 0;
  let page, places;
  let sendID = '';
  const actions = downloadActions({
    workspaceId,
    slug,
    anchored,
    base,
    node,
    button,
    view,
    request: downloadRequest,
    complete,
    reload: load,
    reloadIfClosed: () => refresh().catch(() => {})
  });
  async function complete(row, message, filingID = '') {
    const { panel, status, current, footer } = view(row.label, () => load());
    // Back and History can run before the post-move read finishes.
    page = null;
    status.textContent = message;
    if (filingID) sendID = filingID;
    actions.ticketButton(row, panel);
    footer.prepend(button('Back to inbox', () => load()));
    try {
      await refresh();
    } catch {
      if (current()) status.textContent = message + ' Refresh to check the latest listing.';
    }
  }
  function view(title, back = list) {
    const id = ++revision;
    const header = node('header');
    header.append(
      button(back === room ? backLabel : '← Inbox', back),
      button('All files ↗', files)
    );
    const panel = node('section', '', 'dm-panel');
    const heading = node('h2', title);
    heading.tabIndex = -1;
    const status = node('p');
    status.setAttribute('role', 'status');
    panel.append(heading, status);
    const footer = node('footer');
    footer.append(button('History', historyView));
    dialog.replaceChildren(header, panel, footer);
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
    const current = () => dialog.open && panel.isConnected && revision === id;
    function busy(active) {
      if (!current()) return;
      header.inert = footer.inert = panel.inert = active;
      panel.setAttribute('aria-busy', String(active));
    }
    dialog.oncancel = e => {
      e.preventDefault();
      if (!panel.inert) back();
    };
    return { panel, status, footer, current, busy };
  }
  async function refresh() {
    const read = ++readNumber;
    const reading = loadLinkedPage(
      { workspaceId, meta: { dirId: link, path: '' } },
      { asking: true }
    );
    answers?.fromFiles(link, reading);
    const next = await reading;
    if (read === readNumber && dialog.open && dialog.querySelector('.dm-panel'))
      onChange?.(downloadsAnswer(next));
    return next;
  }
  async function load(message = '') {
    const { current, status, panel, footer } = view('Inbox', room);
    footer.replaceChildren();
    status.textContent = 'Checking Downloads…';
    try {
      const [listing, destinations] = await Promise.all([
        refresh(),
        downloadRequest(base + '/suggest-places').catch(() => null)
      ]);
      if (!current()) return;
      page = listing;
      places = destinations?.places || [];
      list(
        [message, !destinations && 'Linked destinations are unavailable.'].filter(Boolean).join(' ')
      );
    } catch {
      if (!current()) return;
      status.textContent = 'Downloads unavailable. Check the folder in Files.';
      panel.append(button('Try again', () => load()));
    }
  }
  function list(message = '') {
    // Back controls can pass their click event.
    if (!page) return void load();
    const { panel, status, footer } = view('Inbox', room);
    const answer = downloadsAnswer(page);
    status.textContent = [
      typeof message === 'string' && message,
      answer.heading,
      page.partial && 'Some items could not be listed.'
    ]
      .filter(Boolean)
      .join(' · ');
    const groups = inboxGroups(page, places);
    if (!groups.length && !page.partial) panel.append(node('p', 'Nothing waiting for review.'));
    for (const group of groups) {
      const section = node('section', '', 'dm-group');
      section.append(node('h3', group.title + ' · ' + group.items.length));
      if (group.note) section.append(node('p', group.note));
      for (const item of group.items) {
        const { row, match } = item;
        const open = button('', () => review(item), 'dm-item');
        const info = node('span');
        info.append(
          node('strong', row.label),
          node(
            'span',
            [
              sizeText(row.meta.size),
              match && 'Name matches ' + match.name,
              item.similar && match && 'Similar name only'
            ]
              .filter(Boolean)
              .join(' · ')
          )
        );
        open.append(info, node('span', 'Review →'));
        section.append(open);
      }
      panel.append(section);
    }
    footer.prepend(button('Refresh', () => load()));
  }
  function review({ row, match }) {
    const { panel, status, current, busy } = view(row.label);
    status.textContent = match
      ? 'Name matches the linked folder “' + match.name + '”.'
      : 'Choose what happens to this file.';
    actions.choices({ row, match }, panel, current, places);
    const keep = button('Leave in Downloads', async () => {
      keep.disabled = true;
      busy(true);
      try {
        const result = await downloadRequest(base + '/apply-folder-proposal', {
          request_id: crypto.randomUUID(),
          parent_selection: page.destinationSelection,
          items: [{ path: row.meta.path, selection: row.meta.moveSelection }]
        });
        if (
          result.moved !== 0 ||
          result.outcomes?.length !== 1 ||
          result.outcomes[0].path !== row.meta.path ||
          result.outcomes[0].result !== 'stayed'
        )
          throw new Error();
        if (current()) await complete(row, 'Left in Downloads.');
        else void refresh().catch(() => {});
      } catch {
        if (current())
          status.textContent = 'Could not confirm the review. Refresh Downloads and try again.';
      } finally {
        busy(false);
      }
    });
    panel.append(keep);
    panel.append(
      node(
        'p',
        'Leaving it marks this file reviewed. The latest Files review replaces the previous Undo.',
        'dm-note'
      )
    );
  }
  async function historyView() {
    const { panel, status, footer, current, busy } = view('History', () => load());
    footer.replaceChildren(button('Back to inbox', () => load()));
    if (anchored && slug) void actions.filingHistory(sendID, panel, current, busy);
    status.textContent = 'Checking the last Files review…';
    let listing;
    try {
      listing = await refresh();
    } catch {
      if (current()) status.textContent = 'History unavailable. Check the folder in Files.';
      return;
    }
    if (!current()) return;
    const latest = listing.lastReview;
    status.textContent = latest
      ? downloadResultText(latest, listing.sourceName)
      : 'No recent Files review to show.';
    const undo = latest?.undo;
    if (undo && latest.moved) {
      const restore = button('Undo move', async () => {
        restore.disabled = true;
        busy(true);
        try {
          const result = await downloadRequest(base + '/undo-move', { move_id: undo.move_id });
          if (current())
            await load(
              result.message ||
                (result.back ? 'Returned to Downloads.' : 'Check the original in Files.')
            );
          else void refresh().catch(() => {});
        } catch {
          if (current())
            status.textContent = 'Undo could not be confirmed. Check the file in Files.';
        } finally {
          busy(false);
        }
      });
      panel.append(restore);
    }
    panel.append(
      node(
        'p',
        'Files keeps the last review for this folder. Undo does not change tickets.',
        'dm-note'
      )
    );
  }
  void load();
}
