// base-fill-screen.js — Ori's own question about filling in a Base's songs,
// shown over the Base's plugin page when that page asks for it from a press
// (page-asks-to-learn, the `home.fill` screen; docs/plugin-dashboards.md
// "Filling in a Base's projects").
//
// The page only asks. Every word here is Ori's, from the Base's summary: a
// Base that was never asked gets the switch's question with Allow and Not now,
// exactly as Team and settings asks it; any other Base gets Team and settings'
// own line about its fills and that line's one action. Allow is the grant and
// fill the lead's chip makes (learnTheSongs); Not now records nothing. The page
// is never told the answer: when the person closes this, the surface host tells
// the page it is in view again, and the page reads how the filling stands.
//
// A consent never comes from the page's press. The focus leaves the page's
// frame before the dialog opens (so it cannot return there), the dialog opens
// with the focus on its words rather than on Allow, and a held key's repeats
// are ignored inside it.
import { FILL_CLOSED_EVENT, OPEN_FILL_EVENT } from './base-fill-events.js';
import { BASE_ANSWERED_EVENT, learnTheSongs } from './base-learning.js';
import { leaveFrame } from './home-songs.js';
import { libraryFillQuestionView, libraryFillView } from './library-fill.js';
import { lowerNoun } from './library-open.js';
import { songDetailsQuestion } from './song-details-question.js';
import { workspacePageURL } from './workspace-routes.js';

const count = value => (Number.isInteger(value) && value > 0 ? value : 0);
const ANSWERED_ELSEWHERE = 'This was answered somewhere else, so nothing was changed here.';

/**
 * baseFillScreenView is what Ori's question says for a Base's summary, or null
 * when the summary could not be read: `ask` (the switch's question, Allow and
 * Not now), `line` (Team and settings' line and its one action), or `none`.
 */
export function baseFillScreenView(summary, { assistantPage = '' } = {}) {
  if (!summary || typeof summary !== 'object') return null;
  const words = summary.words;
  const many = lowerNoun(words, { plural: true });
  const rows = count(summary.fill_offer?.rows);
  if (!summary.fill && rows) {
    return {
      kind: 'ask',
      title: `Read details for ${rows} ${lowerNoun(words, { plural: rows !== 1 })}?`,
      text: songDetailsQuestion({ reader_name: summary.fill_reader }),
      action: null
    };
  }
  const role = String(summary.fill_role || '').trim() || 'assistant';
  const view = libraryFillView(summary.fill, { words, role });
  // The Overview's words: "Song details" (music-base-active-songs).
  const noun = lowerNoun(words);
  const title = `${noun[0].toUpperCase()}${noun.slice(1)} details`;
  if (!view)
    return {
      kind: 'none',
      title,
      text: `There are no ${many}’ details to read now.`,
      action: null
    };
  return {
    kind: 'line',
    title,
    text: view.text,
    status: view.status,
    action: screenAction(view.action, assistantPage)
  };
}

/**
 * overviewAsk is the same question as the Overview asks it
 * (music-base-active-songs): how many songs the reader reads, what it reads
 * and keeps, what it never changes or opens, which songs it cannot read, and
 * that choosing songs goes on while it reads. Allow and Not now are its two
 * answers; Not now stops the Overview asking.
 */
export function overviewAsk(view, scope, words) {
  const rows = count(scope?.rows);
  return {
    ...view,
    title: `Read details for ${rows} ${lowerNoun(words, { plural: rows !== 1 })}?`,
    text: [
      view.text,
      scope?.notRead,
      `You can choose active ${lowerNoun(words, { plural: true })} while it reads.`
    ]
      .filter(Boolean)
      .join(' '),
    allow: 'Allow reading'
  };
}

// The line's one action, as this dialog offers it: a fill is pressed here;
// everything else is a link to where Team and settings does it.
function screenAction(action, assistantPage) {
  if (!action?.id) return null;
  switch (action.id) {
    case 'fill':
      return { kind: 'fill', label: action.label };
    case 'assistant':
      return assistantPage
        ? { kind: 'link', label: action.label, href: `${assistantPage}#projectLibrarySharing` }
        : null;
    case 'link': {
      const href = String(action.href || '');
      if (href.startsWith('?'))
        return assistantPage
          ? { kind: 'link', label: action.label, href: assistantPage + href }
          : null;
      return href.startsWith('/') ? { kind: 'link', label: action.label, href } : null;
    }
    case 'rescan':
      return assistantPage
        ? {
            kind: 'link',
            label: 'Rescan in Team and settings',
            href: `${assistantPage}#projectLibraryPanel`
          }
        : null;
    default:
      return null;
  }
}

function requestKey(action) {
  return `library-${action}-${globalThis.crypto.randomUUID()}`;
}

/**
 * mountBaseFillScreen listens, on one Base's page, for the surface host's ask
 * to show the question. Returns { open, close, stop }.
 */
export function mountBaseFillScreen({
  workspaceId,
  workspaceSlug = '',
  fetchImpl = globalThis.fetch,
  doc = globalThis.document
} = {}) {
  const id = String(workspaceId || '').trim();
  if (!id || typeof fetchImpl !== 'function' || !doc) return null;
  const base = `/api/workspaces/${encodeURIComponent(id)}/assistant-program/library`;
  const assistantPage = workspaceSlug ? workspacePageURL(workspaceSlug, ['assistant']) : '';
  const call = async (path, body) => {
    const response = await fetchImpl(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body
        ? { Accept: 'application/json', 'Content-Type': 'application/json' }
        : { Accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(body ? {} : { cache: 'no-store' })
    });
    let result = {};
    try {
      result = await response.json();
    } catch (_) {
      result = {};
    }
    if (!response.ok) {
      const error = new Error(
        typeof result.error === 'string' ? result.error : 'The Base could not be read.'
      );
      error.reason = typeof result.reason === 'string' ? result.reason : '';
      throw error;
    }
    return result;
  };

  let dialog = null;
  let parts = null;
  let busy = false;
  let overview = false;
  let question = null;
  // A dashboard opens the manual switch. Overview answers the same single
  // offer as the Map. Closing either without an answer never decides.
  function currentView(summary) {
    const view = baseFillScreenView(summary, { assistantPage });
    if (!overview || view?.kind !== 'ask') return view;
    const scope = libraryFillQuestionView(summary.fill_question, { words: summary.words });
    if (!scope) return { kind: 'none', title: 'Project details', text: ANSWERED_ELSEWHERE };
    return overviewAsk(view, scope, summary.words);
  }

  const make = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function ensureDialog() {
    if (dialog) return dialog;
    dialog = make('dialog', 'base-fill-screen');
    dialog.setAttribute('aria-labelledby', 'baseFillScreenTitle');
    dialog.setAttribute('aria-describedby', 'baseFillScreenText');
    dialog.dataset.baseFillScreen = '';
    const close = make('button', 'btn-close base-fill-screen__close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', () => dialog.close());
    const title = make('h2', 'base-fill-screen__title', '');
    title.id = 'baseFillScreenTitle';
    title.tabIndex = -1;
    const text = make('p', 'base-fill-screen__text', '');
    text.id = 'baseFillScreenText';
    const note = make('p', 'base-fill-screen__note', '');
    note.setAttribute('role', 'status');
    note.hidden = true;
    const actions = make('div', 'base-fill-screen__actions');
    dialog.append(close, title, text, note, actions);
    parts = { title, text, note, actions };
    // A key held down from the press on the page repeats into whatever has the
    // focus now. Nothing here answers to a repeat.
    dialog.addEventListener(
      'keydown',
      event => {
        if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      true
    );
    dialog.addEventListener('close', () => {
      // Never back into a plugin page's frame: a page is heard only while the
      // focus is in it.
      leaveFrame(doc);
      const EventCtor = globalThis.CustomEvent;
      if (typeof EventCtor === 'function') doc.dispatchEvent?.(new EventCtor(FILL_CLOSED_EVENT));
    });
    doc.body?.append(dialog);
    return dialog;
  }

  function button(label, className, onPress) {
    const node = make('button', `btn btn-sm ${className}`, label);
    node.type = 'button';
    node.disabled = busy;
    node.addEventListener('click', onPress);
    return node;
  }

  function render(view, note = '') {
    const { title, text, actions } = parts;
    title.textContent = view?.title || 'Filling in';
    text.textContent = view ? view.text : 'This Base could not be read. Close this and try again.';
    parts.note.textContent = note;
    parts.note.hidden = !note;
    actions.replaceChildren();
    dialog.dataset.kind = view?.kind || 'error';
    if (view?.kind === 'ask') {
      actions.append(
        button(view.allow || 'Allow', 'btn-primary', () => void answer(true)),
        button('Not now', 'btn-outline-secondary', () =>
          overview ? void answer(false) : dialog.close()
        )
      );
      return;
    }
    const action = view?.action;
    if (action?.kind === 'fill')
      actions.append(button(action.label, 'btn-primary', () => void fill()));
    if (action?.kind === 'link') {
      const link = make('a', 'btn btn-sm btn-primary', action.label);
      link.href = action.href;
      actions.append(link);
    }
    actions.append(button('Close', 'btn-outline-secondary', () => dialog.close()));
  }

  async function read() {
    try {
      return await call('/summary');
    } catch (_) {
      return null;
    }
  }

  function setBusy(value) {
    busy = value;
    for (const each of parts.actions.querySelectorAll?.('button') || []) each.disabled = value;
  }

  // Allow: the Base is read again first, so an answer given elsewhere while
  // this was open is not given twice; then the grant and one fill. The page
  // follows the fill from its own read once this has closed.
  async function answer(allow) {
    if (busy) return;
    setBusy(true);
    try {
      const view = currentView(await read());
      if (!dialog.open) return;
      if (view?.kind !== 'ask' || view.title !== question?.title || view.text !== question?.text) {
        question = view;
        render(view, ANSWERED_ELSEWHERE);
        return;
      }
      try {
        if (allow) await learnTheSongs(call);
        else await call('/song-details/offer', { request_id: requestKey('not-now') });
      } catch (error) {
        const answered =
          !error.granted && ['song_details_not_granted', 'song_details_off'].includes(error.reason);
        render(currentView(await read()), answered ? ANSWERED_ELSEWHERE : error.message);
        return;
      }
      if (overview)
        doc.dispatchEvent?.(new CustomEvent(BASE_ANSWERED_EVENT, { detail: { workspaceId: id } }));
      dialog.close();
    } finally {
      busy = false;
      if (dialog?.open) setBusy(false);
    }
  }

  // The line's fill (Try again, or Learn them for songs a later scan added).
  async function fill() {
    if (busy) return;
    setBusy(true);
    try {
      await call('/fill', { request_id: requestKey('fill') });
      dialog.close();
    } catch (error) {
      render(currentView(await read()), error.message);
    } finally {
      busy = false;
      if (dialog?.open) setBusy(false);
    }
  }

  async function open(fromOverview = false) {
    if (busy || dialog?.open) return;
    overview = fromOverview;
    // First, while the page's press still holds the focus there.
    leaveFrame(doc);
    ensureDialog();
    busy = true;
    render({ kind: 'loading', title: 'Filling in', text: 'Reading this Base…' });
    dialog.showModal?.();
    parts.title.focus?.({ preventScroll: true });
    const view = currentView(await read());
    question = view;
    busy = false;
    if (!dialog.open) return;
    render(view);
    parts.title.focus?.({ preventScroll: true });
  }

  const onOpen = event => {
    if (String(event?.detail?.workspaceId || '') === id) void open(event.detail.overview === true);
  };
  doc.addEventListener?.(OPEN_FILL_EVENT, onOpen);
  return {
    open,
    close: () => dialog?.open && dialog.close(),
    stop() {
      doc.removeEventListener?.(OPEN_FILL_EVENT, onOpen);
    }
  };
}
