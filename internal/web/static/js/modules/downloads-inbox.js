import { openAwayFiles } from './away-file.js';
import { downloadActions } from './downloads-handoff.js';
import { inboxBatches } from './downloads-batch.js';
import { askDownloads } from './downloads-chat.js';
import { askingRows, downloadsAnswer } from './downloads-answer.js';
import { findAgain, renewSelection, sinceThen } from './downloads-card.js';
import { downloadsHelp } from './downloads-help.js';
import { chooseWhenToHelp, pausedWords } from './downloads-help-view.js';
import { hireDownloadsAgent } from './downloads-hire.js';
import { renderLearned, tallyLines } from './downloads-learned.js';
import { addReader, details, renderInboxList, showPreview } from './downloads-list.js';
import { downloadResultText } from './downloads-report.js';
import { requestFor, sortRequest } from './downloads-intent.js';
import { fileRequests, requestBox } from './downloads-request.js';
import { sendsSinceThen } from './downloads-send.js';
import { savedSteps } from './downloads-suggestions.js';
import { loadLinkedPage } from './home-tree-sources.js';
import { workspaceRootURL } from './workspace-routes.js';
import { stationLink } from './workspace-station-link.js';

const words = text =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const stem = name => name.replace(/\.[^.]+$/, '');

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

// Progress and the final chat result share the original POST. Never retry a
// partial stream: a provider could already have received the question.
export async function readChatStream(response, progress) {
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error('Incomplete chat response');
    pending += value;
    let end;
    while ((end = pending.indexOf('\n')) >= 0) {
      const record = JSON.parse(pending.slice(0, end));
      pending = pending.slice(end + 1);
      if (!record.progress) return record;
      progress(record.progress);
    }
  }
}

export async function downloadRequest(path, body, method = 'POST', progress, signal) {
  const response = await fetch(
    path,
    body
      ? {
          method,
          signal,
          headers: {
            'Content-Type': 'application/json',
            ...(progress ? { Accept: 'application/x-ndjson' } : {})
          },
          body: JSON.stringify(body)
        }
      : { cache: 'no-store' }
  );
  const streaming =
    progress && response.headers.get('Content-Type')?.startsWith('application/x-ndjson');
  const result = streaming ? await readChatStream(response, progress) : await response.json();
  if (!response.ok || (streaming && result.status >= 400)) {
    const error = new Error(
      result.message ||
        result.error?.message ||
        (typeof result.error === 'string' && result.error) ||
        'Refresh Downloads and review again.'
    );
    error.status = streaming ? result.status : response.status;
    if (streaming) error.files = result.files;
    error.code = result.code;
    error.details = result.details;
    if (result.code === 'inbox_model_required') error.modelSetup = result.details;
    throw error;
  }
  return result;
}

// All names, paths and server messages are text nodes. Each view owns a
// generation so a response arriving after Back cannot replace a newer view.
export function openInbox({
  away,
  dialog,
  workspaceId,
  link,
  slug,
  anchored,
  room,
  backLabel,
  desk,
  report,
  files,
  answers,
  summaryRow,
  arrivals = false, // opened from the notice: go straight to its files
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
  // Native dialog cancel isn't always cancelable after repeated navigation.
  // Handle the key here so one Escape always pops just the current view.
  dialog.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    dialog.oncancel?.(event);
  });
  let revision = 0;
  let readNumber = 0;
  let page, places, state, learned;
  // Who leads this workspace: null is nobody, undefined not known yet.
  let lead;
  let staffed = null; // redraws what the open view says or offers about the lead
  let guard = null; // the open view's say before it is left
  // The Inbox's word on paused browser help; it stops with the room.
  let pausedWatch = null;
  dialog.addEventListener('close', () => pausedWatch?.(), { once: true });
  const typed = new Map(); // requests still in their cards, by path
  const done = new Map(); // what the last of them became
  const place = anchored ? 'Downloads workspace' : 'Linked Downloads';
  const unavailable =
    'Downloads unavailable. Check access on your Mac or relink the folder in Files.';
  const batchRequest = body => downloadRequest(base + '/download-batch', body);
  let returnTo;
  const actions = downloadActions({
    base,
    node,
    button,
    view,
    request: downloadRequest,
    complete,
    reload: load,
    reloadIfClosed: () => refresh().catch(() => {}),
    async renew(row, current) {
      const now = await find(row, current);
      // A file that was not listed again has only its expired proof.
      if (!now || now.unlisted) return null;
      return now.row?.meta.ticket?.key === row.meta.ticket.key ? now.row : null;
    },
    // A file with a ticket has been dealt with. It stays new in the Inbox.
    ticketed(row) {
      if (!row.meta.arrival) return;
      void downloadsHelp.leave(downloadsHelp.status()?.notice, [row.meta.arrival]).catch(() => {});
      delete row.meta.arrival;
    }
  });
  // A card's own reviews go back to it, not to the list.
  function batches({ back = list, view: open = view } = {}) {
    return inboxBatches({
      node,
      button,
      view: open,
      request: batchRequest,
      chat: (rows, hidden, prompt) =>
        askDownloads(
          { base, workspaceId, slug, request: downloadRequest, node, button, view, refresh },
          rows,
          hidden,
          prompt
        ),
      back,
      load,
      refresh: () => {
        page = null;
        return refresh();
      },
      link,
      places: places || [],
      ticketButton: actions.ticketButton,
      hasLead: () => lead !== null,
      workspaceId
    });
  }
  async function complete(row, message) {
    const { panel, status, current, footer } = view(row.label, () => load());
    // Back and History can run before the post-move read finishes.
    page = null;
    status.textContent = message;
    actions.ticketButton(row, panel);
    footer.prepend(button('Back to inbox', () => load()));
    try {
      await refresh();
    } catch {
      if (current()) status.textContent = message + ' Refresh to check the latest listing.';
    }
  }
  function view(title, back = list, backText = '← Inbox') {
    const id = ++revision;
    staffed = guard = null;
    const leaving = action => () => (guard ? guard(action) : action());
    const leave = leaving(back);
    const header = node('header');
    const allFiles = button('All files ↗', leaving(files));
    allFiles.dataset.files = '';
    header.append(button(back === room ? backLabel : backText, leave), allFiles);
    const panel = node('section', '', 'dm-panel');
    const heading = node('h2', title);
    heading.tabIndex = -1;
    const status = node('p');
    status.setAttribute('role', 'status');
    panel.append(heading, status);
    const footer = node('footer');
    footer.append(
      button('When to help', () => helpView()),
      button('History', historyView),
      button('Learned in Downloads', () => learnedView())
    );
    dialog.replaceChildren(header, panel, footer);
    dialog.onkeydown = null;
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
      if (!panel.inert) leave();
    };
    // A view that would lose something is asked before any way out of it.
    const holds = ask => {
      if (current()) guard = ask;
    };
    return { panel, heading, status, footer, current, busy, leave, guard: holds };
  }
  // The desk stands beside a view's title, with its lead named in words too.
  function atDesk({ panel, status }, place, arrival = false) {
    const title = node('div');
    const where = node('small');
    const who = node('span', lead?.lead || '', 'dm-who');
    where.append(node('span', place), who);
    title.append(where, panel.querySelector('h2'), status);
    const summary = node('div', '', 'dm-summary');
    desk.arrival(arrival);
    summary.append(desk.scene, title);
    panel.append(summary);
    title.querySelector('h2').focus({ preventScroll: true });
    return title;
  }
  function staff(next) {
    const before = lead;
    lead = next;
    desk.staff(next);
    const who = dialog.querySelector('.dm-who');
    if (who) who.textContent = next?.lead || '';
    if (before?.lead !== next?.lead || (before === null) !== (next === null)) staffed?.(next);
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
  // The linked folders a file can move to, null when they cannot be read.
  const linkedPlaces = () =>
    downloadRequest(base + '/suggest-places')
      .then(found => (found.places || []).filter(place => !place.read_only))
      .catch(() => null);
  async function load(message = '') {
    const { current, status, panel, footer } = view('Inbox', room);
    footer.replaceChildren();
    status.textContent = 'Checking Downloads…';
    try {
      const [listing, destinations, learnedNow, sends] = await Promise.all([
        refresh(),
        linkedPlaces(),
        batchRequest({ action: 'learned' }).catch(() => null),
        // How sends ended while no page watched them.
        sendsSinceThen({ base, request: downloadRequest, store: globalThis.localStorage }).catch(
          () => ({ lines: [], seen() {} })
        )
      ]);
      if (!current()) return;
      message = [...sends.lines, typeof message === 'string' && message].filter(Boolean).join(' ');
      if (!summaryRow) sends.seen();
      page = listing;
      learned = learnedNow;
      state = { selected: new Set(), expanded: new Set() };
      returnTo = null;
      places = destinations || [];
      const missing = destinations ? '' : 'Linked destinations are unavailable.';
      // Ideas can prepare one summary review. Never transfer consent or
      // silently pick a newer version of the same name.
      if (summaryRow) {
        const manager = summaryRow.manager;
        const [pdf] = renewSelection([summaryRow], askingRows(listing.rows));
        summaryRow = null;
        if (!pdf || listing.readOnly)
          return list('That PDF changed or is unavailable. Choose again.');
        // A normal file card previews its contents. Go straight to the
        // permission screen and return to chat on Cancel without a read.
        const back = note => (note ? list(note) : room());
        const requests = requestsFor(back, batches({ back }), 'chat', manager);
        return requests.ask(pdf, 'summary', requestFor('summary', ''));
      }
      // Straight from the notice, once: its one file, or a choice of several.
      if (arrivals) {
        arrivals = false;
        const fresh = waiting();
        const said = [message, missing].filter(Boolean).join(' ');
        if (fresh.length === 1)
          return void card(fresh, 0, { back: room, listed: true, message: said });
        if (fresh.length) return chooseArrival(said);
        message = [message, 'What was new has left Downloads or was already reviewed.']
          .filter(Boolean)
          .join(' ');
      }
      list([message, missing].filter(Boolean).join(' '));
    } catch {
      if (!current()) return;
      onChange?.(null);
      status.textContent = unavailable;
      panel.append(button('Try again', () => load()));
    }
  }
  function list(message = '') {
    // Back controls can pass their click event.
    if (!page) return void load();
    const { panel, status, footer, current } = view('Inbox', room);
    const answer = downloadsAnswer(page);
    atDesk({ panel, status }, place, answer.reviewed && answer.count > 0);
    status.textContent = [
      typeof message === 'string' && message,
      !answer.count && !answer.reviewed && !answer.partial ? 'No loose files' : answer.heading,
      page.partial && 'Some items could not be listed.'
    ]
      .filter(Boolean)
      .join(' · ');
    if (page.readOnly) panel.append(node('p', 'Read-only. Check folder permissions in Files.'));
    // Help when the browser finishes, paused while Chrome can't be heard: said
    // as long as the Inbox is open, and gone once Chrome is back.
    const paused = node('p', '', 'dm-paused');
    paused.hidden = true;
    panel.append(paused);
    // One listener for the Inbox on screen, never one per visit.
    pausedWatch?.();
    pausedWatch = downloadsHelp.subscribe(next => {
      if (!current()) return;
      paused.textContent = pausedWords(next, 'mailroom');
      paused.hidden = !paused.textContent;
    });
    if (!answer.count && !page.partial) panel.append(node('h3', 'All caught up'));
    const tools = node('div', '', 'dm-tools');
    tools.append(
      button('Refresh', () => load()),
      ...footer.children
    );
    if (anchored)
      tools.append(button('Away findings', () => openAwayFiles('downloads', workspaceId)));
    if (report) tools.append(button('View report', report));
    panel.append(tools, ...tallyLines(node, learned?.tally));
    const batch = page.readOnly ? null : batches();
    if (answer.count)
      renderInboxList({
        node,
        button,
        panel,
        footer,
        page,
        state,
        selectionActions: batch?.controls,
        compare: batch?.compare,
        preview(row, visible) {
          returnTo = { row, scroll: dialog.scrollTop };
          void card(visible, visible.indexOf(row));
        }
      });
    if (returnTo) {
      const trigger = [...panel.querySelectorAll('.dm-item')].find(
        el => el.firstChild.textContent === returnTo.row.label
      );
      trigger?.focus({ preventScroll: true });
      dialog.scrollTop = returnTo.scroll;
      returnTo = null;
    }
  }
  // The files of the open notice, as the last listing marked them.
  const waiting = () => askingRows(page.rows).filter(row => row.meta.arrival);
  const helpButton = back => button('When to help', () => helpView(back));

  // Several new downloads: choose one, or leave them all where they are.
  function chooseArrival(message = '') {
    const rows = waiting();
    if (!rows.length) return list(message);
    const several = rows.length > 1;
    const screen = view(`${rows.length} new download${several ? 's' : ''}`, room);
    const { panel, status, footer, busy, current } = screen;
    atDesk(screen, place, true);
    const said = typeof message === 'string' ? message : '';
    const words = () => {
      status.textContent = [
        said,
        lead
          ? `Choose a file. ${lead.lead} will ask before reading it.`
          : 'Choose a file to preview, organize or link to a ticket.'
      ]
        .filter(Boolean)
        .join(' ');
    };
    staffed = words;
    words();
    const picks = node('div', '', 'dm-picks');
    for (const [index, row] of rows.entries()) {
      const pick = button(
        '',
        () => void card(rows, index, { back: chooseArrival, backText: '← New downloads' }),
        'dm-pick'
      );
      pick.append(node('strong', row.label), node('span', details(row)));
      picks.append(pick);
    }
    const tools = node('div', '', 'dm-tools');
    tools.append(button('Open the inbox', () => list()));
    panel.append(picks, tools);
    footer.className = 'dm-split';
    footer.replaceChildren(
      helpButton(chooseArrival),
      button(several ? 'Leave all in Downloads' : 'Leave in Downloads', async () => {
        busy(true);
        try {
          // Only the files this listing showed. A later one keeps its notice.
          await downloadsHelp.leave(
            downloadsHelp.status()?.notice,
            rows.map(row => row.meta.arrival)
          );
          if (current()) room();
        } catch (error) {
          if (current()) status.textContent = notSaved(error);
        } finally {
          busy(false);
        }
      })
    );
  }
  const notSaved = error =>
    error.status ? error.message : 'Couldn’t save that. Check that Ori is running.';

  // Lists Downloads again and finds the file there, with what became of it.
  // Null says Downloads could not be read.
  async function find(asked, current) {
    const next = await refresh().catch(() => null);
    if (!next || !current()) return null;
    page = next;
    state.selected = renewSelection(state.selected, page.rows);
    const found = findAgain(asked, page.rows, page.partial);
    // What was typed for this file stays with it, under its new name too.
    const said = typed.get(asked.meta.path);
    if (said && found.row) typed.set(found.row.meta.path, said);
    return { ...found, readOnly: page.readOnly === true };
  }

  function requestsFor(back, reviews, origin = 'file', manager) {
    return fileRequests({
      manager,
      base,
      workspaceId,
      slug,
      node,
      button,
      view,
      atDesk,
      request: downloadRequest,
      find,
      back,
      origin,
      finished: ({ meta }, intent, said) => done.set(meta.path, { intent, said }),
      onStaff: redraw => {
        staffed = redraw;
      },
      ticket: actions.ticket,
      organize: found => void reviews.organize([found])
    });
  }

  // One file's card, the same from the Inbox and from the notice. Unless its
  // rows were listed just now it lists Downloads first: selections expire, and
  // the file may have moved, changed or been replaced since. After a review the
  // linked folders are read again too: one may have been unlinked meanwhile.
  async function card(
    rows,
    index,
    { back = list, backText, listed = false, relink = false, message = '' } = {}
  ) {
    const asked = rows[index];
    const screen = view(asked.label, back, backText);
    const { panel, heading, status, footer, current, busy } = screen;
    atDesk(screen, asked.meta.arrival ? 'New download' : 'Downloads');
    const reopen = more => said =>
      card(rows, index, {
        back,
        backText,
        message: typeof said === 'string' ? said : '',
        ...more
      });
    const again = reopen();
    const reviewed = reopen({ relink: true });
    let row = asked;
    let note = '';
    if (!listed) {
      status.textContent = 'Checking the file…';
      const [found, linked] = await Promise.all([find(asked, current), relink && linkedPlaces()]);
      if (!current()) return;
      if (linked) places = linked;
      if (!found) {
        onChange?.(null);
        status.textContent = unavailable;
        panel.append(button('Try again', again));
        return;
      }
      note = sinceThen(found, asked.label);
      if (!found.row) {
        status.textContent = note;
        panel.append(button('Back to inbox', () => list()));
        return;
      }
      row = found.row;
      rows = rows
        .map(other => (other === asked ? row : findAgain(other, page.rows, page.partial).row))
        .filter(Boolean);
      index = rows.indexOf(row);
      heading.textContent = row.label;
    }
    const match = page.readOnly ? null : matchPlace(row.label, places);
    const step = to => void card(rows, to, { back, backText });
    const nav = node('div', '', 'dm-tools');
    const previous = button('Previous', () => step(index - 1));
    const next = button('Next', () => step(index + 1));
    previous.disabled = index === 0;
    next.disabled = index === rows.length - 1;
    if (rows.length > 1) nav.append(previous, node('span', `${index + 1} of ${rows.length}`), next);
    addReader({ base, request: downloadRequest, row, host: nav, node, button, current });
    if (nav.childElementCount) panel.append(nav);
    dialog.onkeydown = e => {
      if (
        e.defaultPrevented ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        e.shiftKey ||
        e.target.closest('input, select, textarea, .dm-more, [contenteditable]')
      )
        return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      e.stopPropagation();
      (e.key === 'ArrowLeft' ? previous : next).click();
    };
    status.textContent = [
      message,
      note,
      page.readOnly
        ? 'Read-only. Check folder permissions in Files.'
        : match
          ? 'Name matches the linked folder “' + match.name + '”.'
          : !note && !message && 'Choose what happens to this file.'
    ]
      .filter(Boolean)
      .join(' ');
    void showPreview({ base, request: downloadRequest, row, panel, node, current });
    const acts = node('section', '', 'dm-acts');
    panel.append(acts);
    const toFile = '← Back to file';
    const reviews = batches({
      back: reviewed,
      view: (title, leave, text) =>
        leave ? view(title, leave, text) : view(title, reviewed, toFile)
    });
    // A review opens on the file as it is now. When that is no longer the file
    // this card showed, the card says so first.
    const readOnly = page.readOnly === true;
    async function latest(open) {
      if (acts.inert) return;
      acts.inert = true;
      const found = await find(row, current);
      if (!current()) return;
      const since = found?.row && !found.unlisted && sinceThen(found, row.label);
      if (!found?.row || since || found.readOnly !== readOnly) return void reviewed();
      open([found.row]);
    }
    const move = place =>
      void latest(([row]) => actions.preview(row, place, () => reviewed(), toFile));
    const toTicket = () =>
      void latest(([row]) => actions.ticket(row, { back: () => reviewed(), from: toFile }));
    const requests = requestsFor(again, reviews);
    const ask = (intent, text, extra) => requests.ask(row, intent, text, extra);
    // Draft an email as its button asks it, with To filled in or not.
    const draftEmail = extra => {
      const { path } = row.meta;
      ask('draft', requestFor('draft', typed.get(path) || '', done.get(path)), extra);
    };
    // Neither needs the agent. The words choose the review and nothing in it.
    const own = { organize: () => void latest(reviews.organize), ticket: toTicket };
    const pressed = (label, intent) =>
      button(label, () => {
        const { path } = row.meta;
        ask(intent, requestFor(intent, typed.get(path) || '', done.get(path)));
      });
    // Drawn again when the workspace gains or loses its lead.
    staffed = () => {
      const held = acts.contains(document.activeElement) && document.activeElement;
      const helps = lead !== null && !page.readOnly;
      acts.replaceChildren(
        helps
          ? requestBox({
              node,
              lead: lead?.lead,
              text: typed.get(row.meta.path) || '',
              typed: text => typed.set(row.meta.path, text),
              go: text => {
                const kind = sortRequest(text);
                if (own[kind] && (kind !== 'ticket' || row.meta.ticket)) own[kind]();
                else ask(kind === 'ticket' ? 'question' : kind, text);
              }
            })
          : node('h3', 'What would you like to do?')
      );
      const ticket = actions.ticketAction(row, toTicket);
      if (page.readOnly) {
        // Nothing here can move. A ticket changes no file.
        if (ticket) acts.append(ticket);
      } else {
        if (!helps) actions.suggested({ row, match, move }, acts);
        const controls = node('div', '', 'dm-selection dm-actions');
        reviews.controls(controls, [row], [row], 0, {
          asks: [button('Draft an email', () => draftEmail()), pressed('Summarize', 'summary')],
          organize: 'Organize',
          between: ticket ? [ticket] : [],
          latest: open => void latest(open)
        });
        acts.append(controls);
        // The steps the person chose to have offered again for files like
        // this one, for the agent assigned now. Never with no agent.
        if (helps) {
          const steps = node('div', '', 'dm-saved-steps');
          acts.append(steps);
          void savedSteps({
            node,
            button,
            base,
            request: downloadRequest,
            name: row.meta.path.split('/').pop(),
            host: steps,
            current: () => current() && steps.isConnected,
            use: to => draftEmail({ to }),
            said: text => {
              status.textContent = text;
            }
          });
        }
        if (helps) actions.suggested({ row, match, move }, acts);
        actions.folders({ row, match, move }, acts, places);
      }
      if (lead === null) acts.append(hireHint(again));
      // Somebody typing keeps their place in the new box.
      const box = held?.id && acts.querySelector('#' + held.id);
      if (held) (box || heading).focus({ preventScroll: true });
      if (box) box.setSelectionRange(held.selectionStart, held.selectionEnd);
    };
    staffed();
    footer.firstChild.replaceWith(helpButton(again));
    if (!row.meta.arrival) return;
    footer.className = 'dm-split';
    footer.replaceChildren(
      helpButton(again),
      button('Leave in Downloads', async () => {
        busy(true);
        try {
          await downloadsHelp.leave(downloadsHelp.status()?.notice, [row.meta.arrival]);
          if (!current()) return;
          delete row.meta.arrival;
          // Back to where it was opened: the Inbox, or what is left of the notice.
          const stays = `“${row.label}” stays in Downloads.`;
          if (back === list) list(stays);
          else if (waiting().length) chooseArrival(stays);
          else room();
        } catch (error) {
          if (current()) status.textContent = notSaved(error);
        } finally {
          busy(false);
        }
      })
    );
  }
  // Set apart from the file's own actions: none of them needs an agent.
  function hireHint(again) {
    const hint = node('div', '', 'dm-hire');
    const words = node('div');
    words.append(
      node('strong', 'No Downloads agent assigned'),
      node('p', 'Hire an agent to ask about your files. You choose what it can read.')
    );
    const link = downloadsHelp.status()?.links?.find(item => item.workspace_id === workspaceId);
    hint.append(
      words,
      button('Hire an agent', () =>
        hireDownloadsAgent({
          workspaceId,
          quick: link?.quick_setup === true,
          team: () => window.location.assign(workspaceRootURL(slug)),
          node,
          button,
          view,
          back: again,
          request: downloadRequest,
          async hired(name) {
            await downloadsHelp.refresh();
            await again(`${name} is hired for Downloads.`);
          }
        })
      )
    );
    return hint;
  }
  function helpView(back = list) {
    chooseWhenToHelp({
      node,
      button,
      view,
      back,
      lead: lead?.lead,
      suggestions: { base, request: downloadRequest }
    });
  }
  // Learned in Downloads: the tally, the rules (edited in Memory), the
  // earlier decisions with Forget, Forget all and the switch. Forget never
  // undoes a move.
  function learnedView() {
    const { panel, status, footer } = view('Learned in Downloads', () => load());
    footer.replaceChildren(button('Back to inbox', () => load()));
    status.textContent =
      'What Suggest folders keeps from your moves here and sends with each ask. Nothing in it moves a file.';
    const host = node('div', '', 'dm-learned');
    panel.append(host);
    void renderLearned({
      host,
      request: batchRequest,
      memoryHref: stationLink(slug, 'memory'),
      onChange: next => {
        learned = next;
      }
    });
  }
  async function historyView() {
    const { panel, status, footer, current, busy } = view('History', () => load());
    footer.replaceChildren(button('Back to inbox', () => load()));
    void batches().history({ panel, status, current, busy });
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
    if (undo && latest.moved && !listing.readOnly) {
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
  if (away && anchored) {
    // A link to saved evidence is not a request to list or preview downloads.
    const { panel, footer } = view('Mailroom', room);
    footer.replaceChildren();
    panel.append(
      button('Show incoming files', () => load()),
      button('Away findings', () => openAwayFiles('downloads', workspaceId))
    );
    openAwayFiles('downloads', workspaceId, away.ref, null, { peer: away.peer });
  } else void load();
  return { staff };
}
