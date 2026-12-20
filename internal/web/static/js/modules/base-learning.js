// base-learning.js — the Base's lead asks to learn the songs from its corner
// chip (lead-asks-to-learn) when the Map's set-up card is closed: a Base set up
// before the card asked, or whose card was dismissed first. It is the same
// question as the card's, the Base's own offer from its summary, with the same
// two answers and the same result. One question per Base: the server stops it
// once either place answers, a Base whose details were switched off is never
// asked, and a folder fed into the Base that asks in its own words is the one
// question (fill_question is then absent).
//
// watchBaseLearning reads the Base (is its set-up card open; its summary) and
// keeps reading while a fill runs; baseLearningCue turns that into the chip's
// balloon item. Every word is the host's or the Base's declared words.
import { fillRunning, libraryFillQuestionView, libraryFillView } from './library-fill.js';
import { lowerNoun } from './library-open.js';
import { songDetailsQuestion } from './song-details-question.js';
import { workspacePageURL } from './workspace-routes.js';

const POLL_MS = 2500;
// Sent on document by whoever answered (the card or the chip), so the other
// reads the Base again; and by a watcher whose state changed, for the chip.
export const BASE_ANSWERED_EVENT = 'ori:base-learning-answered';
export const BASE_LEARNING_EVENT = 'ori:base-learning-changed';

const watchers = new Map();

/** The watcher for a Base on this page, or null. */
export function baseLearning(workspaceId) {
  return watchers.get(String(workspaceId || '')) || null;
}

function requestKey(action) {
  return `library-${action}-${globalThis.crypto.randomUUID()}`;
}

/**
 * learnTheSongs is the owner's yes to the Base's own offer: its grant, in the
 * switch's words the owner was shown, then one fill for every song that needs
 * it. `call(path, body)` posts under the Base's library route. The lead's chip
 * and Ori's question over a plugin page (base-fill-screen.js) both answer with
 * it. A fill that fails after the grant is rethrown with `granted` set.
 */
export async function learnTheSongs(call) {
  await call('/song-details', {
    request_id: requestKey('learn'),
    enabled: true,
    names: true,
    learn: true
  });
  try {
    return await call('/fill', { request_id: requestKey('fill') });
  } catch (error) {
    error.granted = true;
    throw error;
  }
}

/**
 * watchBaseLearning follows one Base: whether its set-up card is open, and its
 * summary. It reads now, again while a fill runs, when the page becomes visible
 * and after either place answers. Returns {state, refresh, answer, stop}.
 */
export function watchBaseLearning(
  workspaceId,
  {
    workspaceSlug = '',
    fetchImpl = globalThis.fetch,
    doc = globalThis.document,
    pollMs = POLL_MS
  } = {}
) {
  const id = String(workspaceId || '').trim();
  if (!id || typeof fetchImpl !== 'function') return null;
  baseLearning(id)?.stop();
  const base = `/api/workspaces/${encodeURIComponent(id)}/assistant-program/library`;
  const call = async (path, body) => {
    const response = await fetchImpl(base + path, {
      method: body ? 'POST' : 'GET',
      headers: body
        ? { Accept: 'application/json', 'Content-Type': 'application/json' }
        : { Accept: 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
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
  let state = {
    workspaceSlug,
    setupOpen: false,
    summary: null,
    answered: false,
    lead: null,
    note: ''
  };
  let signature = '';
  let timer = 0;
  let stopped = false;
  const changed = () => {
    const next = JSON.stringify([
      state.setupOpen,
      state.overview,
      state.summary,
      state.answered,
      state.note
    ]);
    if (next === signature) return;
    signature = next;
    doc?.dispatchEvent?.(new CustomEvent(BASE_LEARNING_EVENT, { detail: { workspaceId: id } }));
  };
  const schedule = () => {
    clearTimeout(timer);
    timer = 0;
    if (!stopped && fillRunning(state.summary?.fill)) timer = setTimeout(refresh, pollMs);
  };
  async function refresh() {
    if (stopped) return state;
    let setupOpen = false;
    let overview = false;
    let summary = null;
    try {
      const setup = await call('/base-setup');
      setupOpen = setup?.open === true;
      overview = setup?.overview === true;
    } catch (_) {
      setupOpen = false;
    }
    try {
      summary = await call('/summary');
    } catch (_) {
      summary = null;
    }
    if (stopped) return state;
    state = { ...state, setupOpen, overview, summary };
    changed();
    schedule();
    return state;
  }
  // answer is the owner's answer from the chip: Learn them is the Base's own
  // grant in the words shown, then one fill; Not now only stops the lead
  // asking. The Base is read first, so an answer given elsewhere is not given
  // twice.
  async function answer(learn) {
    await refresh();
    const question = state.summary?.fill_question;
    if (state.setupOpen || state.overview || !question) {
      state = { ...state, note: 'This was answered somewhere else, so nothing was changed here.' };
      changed();
      return state;
    }
    state = { ...state, note: '' };
    try {
      if (learn) {
        const lead = question.lead || null;
        try {
          await learnTheSongs(call);
          state = { ...state, answered: true, lead };
        } catch (error) {
          // Granted, the page follows what the answer came to, fill or not.
          if (error.granted) state = { ...state, answered: true, lead };
          throw error;
        }
      } else {
        await call('/song-details/offer', { request_id: requestKey('not-now') });
      }
    } catch (error) {
      state = { ...state, note: error.message || 'The answer could not be saved. Try again.' };
    }
    // The card reads the Base again; this watcher reads it once, below.
    doc?.dispatchEvent?.(
      new CustomEvent(BASE_ANSWERED_EVENT, { detail: { workspaceId: id, source: token } })
    );
    return refresh();
  }
  const token = {};
  const onAnswered = event => {
    if (event?.detail?.workspaceId === id && event.detail.source !== token) void refresh();
  };
  const onVisible = () => {
    if (doc?.visibilityState === 'visible') void refresh();
  };
  doc?.addEventListener?.(BASE_ANSWERED_EVENT, onAnswered);
  doc?.addEventListener?.('visibilitychange', onVisible);
  const watcher = {
    state: () => state,
    refresh,
    answer,
    stop() {
      stopped = true;
      clearTimeout(timer);
      doc?.removeEventListener?.(BASE_ANSWERED_EVENT, onAnswered);
      doc?.removeEventListener?.('visibilitychange', onVisible);
      if (watchers.get(id) === watcher) watchers.delete(id);
    }
  };
  watchers.set(id, watcher);
  void refresh();
  return watcher;
}

function paragraph(doc, text, className = '') {
  const p = doc.createElement('p');
  if (className) p.className = className;
  p.textContent = text;
  return p;
}

// After a press the focus stays in the balloon, on what it says now, or on
// the chip's line once the balloon has nothing left to say.
function refocus(balloon, doc) {
  const target =
    balloon?.querySelector?.('[data-base-learning-focus]') ||
    doc?.querySelector?.('[data-commander-balloon-line]');
  target?.focus?.({ preventScroll: true });
}

/**
 * baseLearningCue is the chip's balloon item for a Base, or null: the card is
 * open (the card asks), the Base has no question and no fill this page follows,
 * or the lead is missing or paused (no lead, nothing asked from its chip).
 */
export function baseLearningCue(state, { answer, doc: pageDoc = globalThis.document } = {}) {
  // A Base whose Overview asks which songs the owner is working on also asks
  // about their details there, and shows the reading there: the chip stays
  // quiet (music-base-active-songs).
  if (!state || state.setupOpen || state.overview) return null;
  const summary = state.summary || {};
  const words = summary.words;
  const songs = lowerNoun(words, { plural: true });
  const fill = summary.fill;
  const assistantPage = state.workspaceSlug
    ? workspacePageURL(state.workspaceSlug, ['assistant'])
    : '';
  // A fill running now, whoever asked for it: the announcement stays the same
  // word while it runs, so a screen reader is not read every song.
  if (fillRunning(fill)) {
    const lead = String(summary.fill_lead?.name || state.lead?.name || '').trim();
    const view = libraryFillView(fill, { words });
    if (!lead || !view) return null;
    return {
      kind: 'live',
      agent: lead,
      line: view.text,
      headline: '',
      announce: `Learning the ${songs}`,
      signature: `base-learning|running|${fill.request?.id || ''}|${view.text}`,
      body(doc) {
        const box = doc.createElement('div');
        box.className = 'base-learning-cue';
        const status = paragraph(doc, view.text, 'base-learning-cue__status');
        status.tabIndex = -1;
        status.dataset.baseLearningFocus = '';
        box.append(status);
        return box;
      }
    };
  }
  // What this page's answer came to: the same result the card ends on. It is
  // what the owner is following, so it stays in front of other waiting items
  // (a report, not a finished result) until the page is opened again.
  if (state.answered && fill?.request) {
    const lead = String(state.lead?.name || '').trim();
    const view = libraryFillView(fill, {
      words,
      role: String(summary.fill_role || '').trim() || 'assistant'
    });
    if (!lead || !view) return null;
    const ranges = view.status === 'completed' ? String(summary.fill_ranges || '').trim() : '';
    return {
      kind: 'report',
      agent: lead,
      line: view.text,
      headline: '',
      announce: view.text,
      signature: `base-learning|ended|${fill.request?.id || ''}|${view.text}|${ranges}`,
      body(doc) {
        const box = doc.createElement('div');
        box.className = 'base-learning-cue';
        const status = paragraph(doc, view.text, 'base-learning-cue__status');
        status.tabIndex = -1;
        status.dataset.baseLearningFocus = '';
        box.append(status);
        if (ranges) box.append(paragraph(doc, `${ranges}.`, 'base-learning-cue__quiet'));
        const action = view.action;
        const href =
          action?.id === 'assistant'
            ? assistantPage && `${assistantPage}#projectLibrarySharing`
            : action?.id === 'link'
              ? String(action.href || '').startsWith('?')
                ? assistantPage && `${assistantPage}${action.href}`
                : action.href
              : '';
        if (href) {
          const link = doc.createElement('a');
          link.className = 'btn btn-sm btn-outline-secondary';
          link.href = href;
          link.textContent = action.label;
          box.append(link);
        }
        return box;
      }
    };
  }
  const question = libraryFillQuestionView(summary.fill_question, { words });
  if (!question?.lead) return null;
  const asks = `${question.lead} asks to learn the ${songs}`;
  return {
    kind: 'report',
    agent: question.lead,
    line: `${asks} · Answer`,
    headline: asks,
    announce: asks,
    signature: `base-learning|ask|${question.rows}|${question.notRead}|${state.note}`,
    body(doc) {
      const box = doc.createElement('div');
      box.className = 'base-learning-cue';
      const ask = paragraph(doc, question.ask, 'base-learning-cue__question');
      ask.tabIndex = -1;
      ask.dataset.baseLearningFocus = '';
      box.append(
        ask,
        paragraph(
          doc,
          songDetailsQuestion({ reader_name: summary.fill_question?.reader_name }),
          'base-learning-cue__reads'
        )
      );
      if (state.note) {
        const note = paragraph(doc, state.note, 'base-learning-cue__quiet');
        note.setAttribute('role', 'status');
        box.append(note);
      }
      const actions = doc.createElement('div');
      actions.className = 'base-learning-cue__actions';
      const press = (label, learn, className) => {
        const button = doc.createElement('button');
        button.type = 'button';
        button.className = `btn btn-sm ${className}`;
        button.textContent = label;
        button.dataset.baseLearning = learn ? 'learn' : 'not-now';
        button.addEventListener('click', async () => {
          const balloon = button.closest?.('.commander-balloon');
          for (const each of actions.querySelectorAll?.('button') || []) each.disabled = true;
          await answer?.(learn);
          refocus(balloon, pageDoc);
        });
        return button;
      };
      actions.append(
        press('Learn them', true, 'btn-primary'),
        press('Not now', false, 'btn-outline-secondary')
      );
      box.append(actions);
      // Which songs the fill does not reach, under the buttons so they fit the
      // balloon unscrolled; every word of the switch's question is above them.
      if (question.notRead)
        box.append(paragraph(doc, question.notRead, 'base-learning-cue__quiet'));
      return box;
    }
  };
}
