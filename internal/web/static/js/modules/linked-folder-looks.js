// A folder linked to an ordinary workspace gets its lead's look
// (link-folder-look): the building, the Commander's card and balloon, and the
// Next action strip say what it is doing in one set of words, and Review opens
// the report card over the Map. Each linked folder has its own report, served
// under /folder-agent/<workspace>/links.
import {
  FOLDER_AGENT_ENDPOINT,
  folderAgentLive,
  folderAgentOpeningLine,
  folderAgentRecordPath,
  folderAgentReportView,
  followFolderAgent,
  mountFolderAgentChoice,
  openFolderAgentPlace,
  postFolderAgentAction,
  renderFolderAgentReport
} from './folder-agent-card.js';

import { downloadMoveTitle, mountDownloadsReport } from './downloads-report.js';
import { asksAboutDownloads, downloadNames, downloadsAnswers } from './downloads-answer.js';

const POLL_MS = 1500;

/** The list of a workspace's linked-folder reports. */
export function linkedLooksPath(workspaceID) {
  return `${FOLDER_AGENT_ENDPOINT}/${encodeURIComponent(workspaceID)}/links`;
}

/** Reads the reports, oldest first; null when they could not be read. */
export async function fetchLinkedLooks(workspaceID, fetchImpl = globalThis.fetch) {
  if (!workspaceID || typeof fetchImpl !== 'function') return null;
  try {
    const response = await fetchImpl(linkedLooksPath(workspaceID), {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    return Array.isArray(payload?.folder_agents) ? payload.folder_agents : null;
  } catch {
    return null;
  }
}

// A report that waits on the person: the look ended with something to read.
const waits = view => view?.state === 'reported' || view?.state === 'failed';

/** The first sentence of the report, for the balloon. */
export function linkedReportSentence(view) {
  const text = String(view?.what_it_is || view?.failure || view?.facts_line || '').trim();
  if (!text) return '';
  const end = text.search(/[.!?](\s|$)/);
  return end === -1 ? text : text.slice(0, end + 1);
}

/**
 * The words for one linked folder's look, from one source: the Commander's
 * card status, the balloon's line, and the Next action strip's title, detail
 * and button. null when the look has nothing to say (kept, set up, none).
 */
export function linkedLookWords(view) {
  if (!view?.link) return null;
  const agent = String(view.agent_name || 'The agent');
  const folder = String(view.folder_name || 'the folder');
  // A run sets up the workspace the folder is linked to, as the card says.
  const workspace = String(view.workspace_name || folder);
  if (view.state === 'looking' && view.waiting)
    // Another folder here is being looked at first (PRD 12).
    return {
      phase: 'waiting',
      text: `${agent} will look around ${folder} next`,
      detail: 'One folder is looked at at a time.',
      balloon: `${folder} is waiting to be looked at.`,
      status: 'Waiting to look',
      action: 'Open ticket',
      sign: 'Waiting to look',
      waiting: false
    };
  switch (view.state) {
    case 'looking': {
      const folders = Math.max(0, Number(view.progress?.opened) || 0);
      const sofar = folders ? `${folders} folder${folders === 1 ? '' : 's'} so far.` : '';
      return {
        phase: 'looking',
        text: `${agent} is looking around ${folder}`,
        detail: ['Names only.', sofar].filter(Boolean).join(' '),
        balloon: [`Looking around ${folder}…`, sofar].filter(Boolean).join(' '),
        status: `Looking around ${folder}`,
        action: 'Open ticket',
        sign: 'Looking…',
        waiting: false
      };
    }
    case 'setting_up':
      return {
        phase: 'running',
        text: `Setting up ${workspace}`,
        detail: 'Working through the steps you confirmed.',
        balloon: `Setting up ${workspace}…`,
        status: `Setting up ${workspace}`,
        action: 'Review',
        sign: 'Setting up…',
        waiting: false
      };
    case 'reported':
    case 'failed': {
      const failed = view.state === 'failed';
      return {
        phase: failed ? 'failed' : 'report',
        text: failed
          ? `${agent} could not finish looking around ${folder}`
          : `${agent} looked around ${folder}`,
        detail: String((failed ? view.failure : view.facts_line) || ''),
        balloon: linkedReportSentence(view) || `${agent} looked around ${folder}.`,
        status: 'Waiting for you',
        action: 'Review',
        sign: 'Report ready',
        waiting: true
      };
    }
    default:
      return null;
  }
}

/**
 * Whether a linked folder's report recommends Filing: the unbuilt Filing plot
 * follows the reports, not the bare links (PRD 31).
 */
export function linkedLooksRecommendFiling(views) {
  return (Array.isArray(views) ? views : []).some(
    view =>
      Boolean(view?.link) &&
      (view.candidates || []).some(candidate => candidate?.kind === 'file_curator')
  );
}

/**
 * The building's sign while its folder's look has something to say, or once
 * the folder has a workspace of its own ("Has its own workspace",
 * linked-folder-becomes-place PRD 24), or ''.
 */
export function linkedLookSign(view, answers) {
  if (answers && asksAboutDownloads(view)) {
    const answer = answers.get(view.link);
    if (answer === undefined) return ''; // still reading, not a Report ready flash
    if (answer?.count) return answer.heading;
  }
  if (view?.link && view.state === 'set_up' && view.setup?.receipt?.place)
    return 'Has its own workspace';
  return linkedLookWords(view)?.sign || '';
}

/**
 * The look the workspace speaks of now: the oldest report waiting on the
 * person, else the oldest look or setup in progress. `more` counts the other
 * reports that wait (PRD 19). null when none has anything to say.
 */
export function currentLinkedLook(views) {
  const list = (Array.isArray(views) ? views : []).filter(view => linkedLookWords(view));
  const waiting = list.filter(waits);
  // A waiting report first, then the look or run in progress, then a folder
  // waiting its turn.
  const view =
    waiting[0] || list.find(item => !(item.state === 'looking' && item.waiting)) || list[0];
  if (!view) return null;
  return { view, words: linkedLookWords(view), more: waiting.length > 1 ? waiting.length - 1 : 0 };
}

// Only the band speaks about files. The lead's status and balloon keep the
// look's own words, and another folder's older waiting report still wins.
function downloadsAction(view, workspaceId, answers, more = 0) {
  if (!answers || !asksAboutDownloads(view)) return null;
  const answer = answers.get(view.link);
  if (answer === undefined)
    return {
      kind: 'linked_look',
      pending: true,
      tone: 'neutral',
      title: 'Checking workspace work',
      description: '',
      action: null
    };
  if (!answer || (!answer.count && !answer.recentMove)) return null;
  const action = (kind, label) => ({
    owner: 'downloads',
    kind,
    label,
    id: view.link,
    key: `downloads:${kind}:${workspaceId}:${view.link}`
  });
  const result = !answer.count;
  const left = answer.lastReview?.left;
  return {
    kind: 'linked_look',
    ticketId: view.ticket_id,
    tone: 'neutral',
    title: result
      ? downloadMoveTitle(answer.lastReview, answer.sourceName)
      : `${answer.heading} in ${answer.sourceName}`,
    description: [
      result
        ? left
          ? `${left} left in ${answer.sourceName} as you reviewed ${left === 1 ? 'it' : 'them'}.`
          : ''
        : downloadNames(answer, 3),
      more ? `${more} more report${more === 1 ? '' : 's'} wait.` : ''
    ]
      .filter(Boolean)
      .join(' '),
    action: result
      ? { ...action('undo_in_files', 'Undo in Files'), secondary: true }
      : action('suggest', 'Suggest folders…'),
    reportAction: waits(view) ? action('read', 'Read the report') : null
  };
}

function firstDownloadsAction(views, workspaceId, answers, more = 0) {
  let recent = null;
  for (const view of views) {
    const entry = downloadsAction(view, workspaceId, answers, more);
    if (entry?.action?.kind === 'undo_in_files') recent ??= entry;
    else if (entry) return entry;
  }
  return recent;
}

export function quietDownloadsNextAction(views, workspaceId, answers) {
  return firstDownloadsAction(
    views.filter(view => !waits(view)),
    workspaceId,
    answers
  );
}

/** The Next action strip's entry for the current linked look, or null. */
export function linkedLookNextAction(views, workspaceId, answers) {
  const current = currentLinkedLook(views);
  if (!current) return null;
  const { view, words, more } = current;
  if (asksAboutDownloads(view) && answers) {
    // The waiting position belongs to Downloads. If several Downloads
    // reports wait, prefer the first with files, then a recent result.
    const waiting = views.filter(item => waits(item) && asksAboutDownloads(item));
    const downloads = firstDownloadsAction(waiting, workspaceId, answers, more);
    if (downloads) return downloads;
  }
  const reviewing = words.waiting;
  const detail = [words.detail, more ? `${more} more report${more === 1 ? '' : 's'} wait.` : '']
    .filter(Boolean)
    .join(' ');
  return {
    kind: 'linked_look',
    ticketId: String(view.ticket_id || ''),
    title: words.text,
    description: detail,
    tone: reviewing ? 'attention' : 'neutral',
    action:
      reviewing || view.ticket_id
        ? {
            owner: 'linked_look',
            kind: reviewing || words.phase === 'running' ? 'review' : 'ticket',
            id: reviewing || words.phase === 'running' ? String(view.link) : String(view.ticket_id),
            key: `linked-look:${words.phase}:${workspaceId}:${view.link}`,
            label: words.action
          }
        : null
  };
}

/**
 * The Commander card's status for the named agent while one of its linked
 * looks has something to say, or null.
 */
export function linkedLookStatus(views, agentName) {
  const name = String(agentName || '')
    .trim()
    .toLowerCase();
  const current = currentLinkedLook(
    (Array.isArray(views) ? views : []).filter(
      view =>
        String(view.agent_name || '')
          .trim()
          .toLowerCase() === name
    )
  );
  if (!name || !current) return null;
  const { words } = current;
  return {
    key: words.waiting ? 'needs-you' : 'working',
    label: words.status,
    detail: words.text
  };
}

/**
 * The balloon's item for the current linked look (commander-map.js queue):
 * the line and, for a report, its first sentence with Review.
 */
export function linkedLookCue(views, { review } = {}) {
  const current = currentLinkedLook(views);
  if (!current) return null;
  const { view, words, more } = current;
  const said = more ? `${words.balloon} (${more} more waiting)` : words.balloon;
  // Folded, a waiting report reads as the other waiting moments do:
  // "<words> · Review", and pressing it opens the report.
  const line = words.waiting ? `${said} · ${words.action}` : said;
  const activate = words.waiting ? () => review?.(view.link) : null;
  return {
    kind: words.waiting ? 'report' : 'live',
    agent: String(view.agent_name || ''),
    line,
    headline: said,
    announce: words.text,
    activate,
    signature: `linked|${view.link}|${view.state}|${line}`,
    body(doc) {
      const p = doc.createElement('p');
      p.className = 'linked-look-cue';
      const text = doc.createElement('span');
      text.textContent = words.waiting ? linkedReportSentence(view) || words.text : words.detail;
      p.append(text);
      if (words.waiting) {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = 'btn btn-sm btn-primary';
        button.textContent = 'Review';
        button.dataset.linkedLookReview = view.link;
        button.addEventListener('click', () => review?.(view.link, button));
        p.append(' ', button);
      }
      return p;
    }
  };
}

/**
 * Follows a workspace's linked looks: reads them now, polls while one is in
 * progress, and tells onChange(views) whenever what they say changed. Returns
 * {refresh, views, stop}.
 */
export function watchLinkedLooks(
  workspaceID,
  { onChange, onDownloadsChange, fetchImpl, pollMs = POLL_MS } = {}
) {
  const downloads = downloadsAnswers(workspaceID, fetchImpl, onDownloadsChange);
  let views = [];
  let signature = '';
  let timer = 0;
  let stopped = false;
  const live = () => views.some(view => folderAgentLive(view));
  const schedule = () => {
    if (timer) clearTimeout(timer);
    timer = 0;
    if (!stopped && live()) timer = setTimeout(refresh, pollMs);
  };
  async function refresh() {
    if (stopped) return views;
    const next = await fetchLinkedLooks(workspaceID, fetchImpl);
    if (stopped) return views;
    if (next) {
      const nextSignature = JSON.stringify(
        next.map(view => [
          view.link,
          view.state,
          view.updated_at,
          view.progress?.opened,
          view.asks_where
        ])
      );
      views = next;
      if (nextSignature !== signature) {
        signature = nextSignature;
        downloads.sync(views);
        onChange?.(views);
      }
    }
    schedule();
    return views;
  }
  void refresh();
  return {
    refresh,
    views: () => views,
    downloads,
    stop() {
      stopped = true;
      downloads.clear();
      if (timer) clearTimeout(timer);
      timer = 0;
    }
  };
}

/** Asks the host for the hire card of a linked folder's place of its own. */
export async function fetchPlaceCard(view, fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl(`${folderAgentRecordPath(view)}/place`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: '{}'
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload?.card) return { card: payload.card };
    return {
      error: String(
        payload?.error || 'Its own workspace could not be prepared. Nothing was created.'
      )
    };
  } catch {
    return { error: 'Its own workspace could not be prepared right now. Nothing was created.' };
  }
}

/**
 * Makes the linked folder the workspace's work folder (linked-folder-becomes-
 * place PRD 7). The request names the report and whether to rename; the folder
 * and the names are the host's. With `then` (the plan the card showed for the
 * workspace after it: its digest, the steps left ticked, the faces and the
 * agents as edited) the same press starts that plan. {view} is the workspace's
 * own report on success; {error, view} on a refusal, with the report as it now
 * is when the host sent one (a second folder linked since: redrawn with the
 * hand-off, PRD 5). A plan that changed since it was shown changes nothing
 * and is redrawn on the owner's own choice of steps, not on Ori's default.
 */
export async function postBecomePlace(
  view,
  { rename = false, then = null } = {},
  fetchImpl = globalThis.fetch
) {
  try {
    const response = await fetchImpl(`${folderAgentRecordPath(view)}/become`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ rename: Boolean(rename), ...(then ? { then } : {}) })
    });
    const payload = await response.json().catch(() => ({}));
    if (response.ok && payload?.folder_agent) return { view: payload.folder_agent };
    const refused = payload?.folder_agent || null;
    if (payload?.plan_changed && then && Array.isArray(then.selected) && refused?.plan?.after) {
      try {
        const again = await fetchImpl(`${folderAgentRecordPath(view)}/plan`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            after: true,
            rename: Boolean(rename),
            selected: then.selected,
            ...(then.hire_edits ? { hire_edits: then.hire_edits } : {})
          })
        });
        const replanned = await again.json().catch(() => ({}));
        if (again.ok && replanned?.plan) refused.plan = { ...refused.plan, after: replanned.plan };
      } catch {
        // keep the host's view
      }
    }
    return {
      error: String(payload?.error || 'This folder could not become the work folder.'),
      view: refused
    };
  } catch {
    return { error: 'This folder could not become the work folder right now.' };
  }
}

/**
 * Opens one linked folder's report card over the Map: the same card the fed
 * path shows, its actions posted to the folder's own report. A run it starts
 * is followed in place. A plan that does something other than a setup run
 * does that instead: becoming the folder's place turns this card into the
 * workspace's own report (linked-folder-becomes-place PRD 15), a place of its
 * own opens the existing hire card here (PRD 26), Filing opens Filing's own
 * review through onFiling(link, trigger) (PRD 24). onChange runs after each
 * action and when a followed run ends. Returns the dialog.
 */
export function openLinkedReport(
  raw,
  {
    doc = document,
    trigger,
    onChange,
    onFiling,
    onDownloads,
    readDownloadsAnswer,
    fetchImpl,
    openPlace = view => openFolderAgentPlace(view)
  } = {}
) {
  const fetcher = fetchImpl || globalThis.fetch;
  doc.querySelector?.('dialog.linked-look-report[open]')?.close();
  const dialog = doc.createElement('dialog');
  dialog.className = 'documents-look linked-look-report';
  dialog.setAttribute(
    'aria-label',
    `${raw.agent_name || 'The agent'} looked around ${raw.folder_name || 'the folder'}`
  );
  dialog.dataset.linkedLook = String(raw.link || '');
  const header = doc.createElement('header');
  header.className = 'documents-look__byline';
  const title = doc.createElement('strong');
  title.textContent = raw.folder_name || 'Linked folder';
  const close = doc.createElement('button');
  close.type = 'button';
  close.className = 'btn btn-sm btn-outline-secondary';
  close.textContent = 'Close';
  close.addEventListener('click', () => dialog.close());
  header.append(title, close);
  const host = doc.createElement('div');
  host.className = 'linked-look-report__card';
  dialog.append(header, host);
  let stopFollow = () => {};
  let acting = false;
  let keepOnClose = null;
  let openingFiles = false;
  // The hire card for a place of its own, in place of the report; Back to the
  // report returns to it unchanged. Nothing is created until Hire & build.
  const showPlace = async (view, current, button) => {
    const opened = await fetchPlaceCard(view, fetcher);
    if (!dialog.isConnected) return;
    if (opened.error) return draw(current, opened.error);
    let active = true;
    const intro = doc.createElement('p');
    intro.className = 'folder-agent-card__note';
    // What the press does, never which screen comes next
    // (linked-folder-becomes-place PRD 22, 30).
    intro.textContent = `Hire & build gives ${view.folder} a workspace of its own. ${view.workspace} keeps a read-only link to it.`;
    const hireHost = doc.createElement('div');
    const back = doc.createElement('button');
    back.type = 'button';
    back.className = 'btn btn-sm btn-outline-secondary';
    back.textContent = 'Back to the report';
    back.addEventListener('click', () => {
      active = false;
      draw(current);
    });
    host.replaceChildren(intro, hireHost, back);
    await mountFolderAgentChoice(hireHost, null, {
      doc,
      fetchImpl: fetcher,
      initialCard: opened.card,
      isActive: () => active && dialog.isConnected,
      onStarting: busy => {
        back.disabled = busy;
      },
      onStarted: created => {
        // The folder has a place of its own: this report is now its receipt,
        // and the person goes to the new workspace at once, its report ready
        // (linked-folder-becomes-place PRD 26).
        active = false;
        back.remove();
        onChange?.();
        const opening = doc.createElement('p');
        opening.className = 'folder-agent-card__opening';
        opening.setAttribute('role', 'status');
        opening.textContent = folderAgentOpeningLine(created);
        host.replaceChildren(opening);
        openPlace(created);
      }
    });
    hireHost.querySelector?.('.folder-agent-card__brief')?.focus?.();
    if (button?.isConnected) button.disabled = false;
  };
  // The folder becomes the work folder: the same card then shows the
  // workspace's own report, at once; nothing is looked at again (PRD 15–17).
  // With the plan that follows it in hand (extra.then) the same press starts
  // that plan, and the card follows the run.
  const become = async (view, current, button, extra) => {
    const rename = Boolean(host.querySelector?.('[data-become-rename]')?.checked);
    const result = await postBecomePlace(view, { rename, then: extra?.then || null }, fetcher);
    if (!dialog.isConnected) return;
    if (result.error) {
      const refused = result.view || current;
      // The same report, redrawn, keeps the owner's faces and planned agents.
      // So does the rename tick as they left it.
      if (result.view && result.view.link) {
        if (view.hireFaces instanceof Map) refused.hireFaces = view.hireFaces;
        if (view.hireDrafts instanceof Map) refused.hireDrafts = view.hireDrafts;
        if (!rename && result.view.plan?.become?.rename_to) refused.becomeRename = false;
      }
      draw(refused, result.error);
      if (button?.isConnected) button.disabled = false;
      onChange?.();
      return;
    }
    const next = result.view;
    dialog.dataset.linkedLook = '';
    // A rename that did not happen, or a plan that could not start after all,
    // is said in one sentence; the folder is the work folder either way
    // (PRD 14).
    draw(next, String(next?.notice || ''));
    follow(next);
    onChange?.(next);
  };
  const handOff = async (view, current, button, extra) => {
    if (view.plan?.handoff === 'become') return become(view, current, button, extra);
    if (view.plan?.handoff === 'place') return showPlace(view, current, button);
    // Filing's review is where the person allows Filing; this report stays.
    dialog.close();
    const result = await onFiling?.(view.link, trigger);
    if (!result?.ok)
      globalThis.window?.Toast?.error?.(result?.error || 'Filing could not be opened here.');
  };
  const draw = (current, error = '') => {
    const view = folderAgentReportView(current);
    if (!view) return;
    // The report is over this workspace's own Map: it offers no "Open" of the
    // workspace it is already in (linked-folder-becomes-place PRD 34). A
    // hand-off's receipt still opens the new workspace.
    view.route = '';
    keepOnClose = view.asksWhere && view.state === 'reported' ? view : null;
    host.replaceChildren(
      renderFolderAgentReport(view, doc, {
        error,
        onAction: async (action, button, extra) => {
          if (acting) return;
          if (action === 'set_up' && view.plan?.handoff) {
            acting = true;
            if (button) button.disabled = true;
            try {
              await handOff(view, current, button, extra);
            } finally {
              acting = false;
            }
            return;
          }
          acting = true;
          if (button) button.disabled = true;
          let result;
          try {
            result = await postFolderAgentAction(view, action, fetcher, extra);
          } catch {
            result = { error: 'That did not go through.' };
          }
          acting = false;
          const next = result.view || current;
          draw(next, result.error || '');
          follow(next);
          onChange?.();
          // Keep the folder as it is closes the report (PRD 21).
          if (action === 'keep' && !result.error) dialog.close();
        }
      })
    );
    const block = host.querySelector?.('.folder-agent-card__downloads');
    if (block)
      void mountDownloadsReport(
        block,
        view,
        fetcher,
        place => {
          if (!dialog.open || acting) return;
          openingFiles = true;
          dialog.close();
          onDownloads?.(view.link, place);
        },
        readDownloadsAnswer
      );
  };
  const follow = current => {
    stopFollow();
    stopFollow = followFolderAgent(current, {
      fetchImpl: fetcher,
      isActive: () => dialog.isConnected,
      onView: next => {
        draw(next);
        if (!folderAgentLive(next)) onChange?.();
      }
    });
  };
  dialog.addEventListener('close', () => {
    stopFollow();
    dialog.remove();
    if (keepOnClose)
      void postFolderAgentAction(keepOnClose, 'keep', fetcher)
        .then(() => onChange?.())
        .catch(() => {});
    if (!openingFiles && trigger?.isConnected) trigger.focus({ preventScroll: true });
  });
  doc.body.append(dialog);
  draw(raw);
  follow(raw);
  dialog.showModal?.();
  return dialog;
}
