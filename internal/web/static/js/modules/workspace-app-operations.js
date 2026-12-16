import { revealPrivate, revealSource } from './workspace-app-private.js';
import { answer, refine, recordLabel } from './workspace-app-queries.js';
import { reportControls, knownAccounts, latestStatement } from './workspace-app-reports.js';
import { editProposal, proposal } from './workspace-app-changes.js';

// Loaded only in the private records document. Neither turns nor answers
// participate in chat, inference, history, memory or browser storage.
export function prompts(d) {
  const options = [`Show my ${d.collection}`];
  if (d.statements) {
    if (!d.deposits_only) {
      options.unshift('How much do I owe?');
      options.push('Anything unusual this month?', 'Show subscriptions', 'My preferences');
    }
    options.push('Which statements are unreviewed?');
    if (d.analysis) options.push('Show spending by category');
  } else if (d.fields.some(f => f.kind === 'date')) options.unshift('What’s overdue?');
  if (d.fields.some(f => f.name === 'Status')) options.push('Group by status');
  return options;
}

export function externalAction(text) {
  text = text.replace(/^how much did i pay (?:in |for )?(?=interest|fees?\b)/i, '');
  return /\b(?:pay|transfer|dispute|autopay|auto-pay|withdraw|refund|wire|send money|connect (?:to )?(?:my |the )?bank|cancel (?!change|proposal)|(?:schedule|make|send|submit|execute|initiate|arrange)\b.*\bpayment)\b/i.test(
    text
  );
}

export function connectionIntent(text) {
  const q = text
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/, '');
  if (/^(?:please )?(?:update|refresh) (?:all )?(?:my |the )?(?:accounts|cards)$/.test(q))
    return 'refresh';
  if (/^which (?:of my )?accounts need attention$/.test(q)) return 'attention';
  if (/^when (?:was this|were (?:my |the )?(?:accounts|cards)) last refreshed$/.test(q))
    return 'history';
  return '';
}

export function operations(ui, state) {
  const { el, row, input, button, note, run, verify } = ui;
  const area = el('section', null, 'record-questions');
  area.setAttribute('aria-label', 'Private workspace questions');
  const box = input();
  box.placeholder = prompts(state.active)[0];
  box.setAttribute('aria-label', 'Ask about these records');
  box.spellcheck = false;
  const result = el('div', null, 'record-answer');
  result.setAttribute('aria-live', 'polite');
  const examples = row(...prompts(state.active).map(text => button(text, () => ask(text))));
  area.append(
    el('small', 'PRIVATE / Only in this Vault'),
    row(
      box,
      button('Ask privately', () => ask(box.value), true)
    ),
    result,
    examples
  );
  box.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      void run(() => ask(box.value));
    }
  };
  let context = {};
  let pending;
  let generation = 0;
  function reset() {
    generation++;
    pending = null;
    context = {};
    result.replaceChildren();
    box.value = '';
    examples.hidden = false;
  }
  async function current() {
    const turn = generation;
    return area.isConnected && (await verify()) && turn === generation && area.isConnected;
  }
  function show(query) {
    result.replaceChildren();
    if (query.kind === 'accounts') {
      const previous = query.query || context.query;
      context = {};
      result.append(el('h3', 'Which account?'));
      for (const [filter, label] of knownAccounts(state)) {
        result.append(
          button(label, async () => {
            if (await current())
              show({
                ...previous,
                filter,
                month: previous.latest
                  ? latestStatement(state, filter, previous.cardsOnly)
                  : previous.month
              });
          })
        );
      }
      return;
    }
    const view = answer(state, query);
    const ids = [
      ...new Set(
        [...(view.items || []), ...(view.chart?.items || [])].map(item => item.id).filter(Boolean)
      )
    ];
    if (query.kind === 'linked') context = { query, selected: query.id, ids: [query.id] };
    else if (query.id) context.selected = query.id;
    else if (query.kind !== 'choose') context = { query, ids };
    const detail = el('div');
    const selectRecord = async id => {
      if (!(await current())) return;
      const record = state.records?.find(r => r.id === id);
      if (!record) return;
      context.selected = id;
      detail.replaceChildren(
        el('h3', `Selected · ${id.slice(0, 8)}`),
        el('p', recordLabel(record)),
        ...(state.insights?.[id] || []).map(note)
      );
      detail.scrollIntoView({ block: 'nearest' });
    };
    result.append(el('h3', view.title));
    if (view.note) result.append(note(view.note));
    if (view.chart) {
      const chart = el('div', null, 'ledger-report');
      const { items, prior, month, blockers } = view.chart;
      reportControls({ ...ui, selectRecord }, state).chart(chart, items, 2, prior, month, blockers);
      result.append(chart);
      if (view.items.length) result.append(note('Outside spending totals'));
    }
    if (view.preferences)
      result.append(
        button('Manage preferences', async () => {
          if (await current())
            revealPrivate(document.getElementById('private-preferences'), ui.report);
        })
      );
    for (const { id, ref, finding, label } of view.items || []) {
      if (finding)
        result.append(
          button(label, async () => {
            if (await current())
              revealPrivate(
                [...document.querySelectorAll('[data-finding]')].find(
                  n => n.dataset.finding === finding
                ),
                ui.report
              );
          })
        );
      else if (!id || query.kind === 'linked') result.append(note(label));
      else
        result.append(
          button(label, async () => {
            await selectRecord(id);
            if (ref && detail.isConnected)
              detail.append(
                button('Open supporting charge', async () => {
                  if (await current()) revealSource({ id, ref }, ui.report);
                })
              );
          })
        );
    }
    result.append(detail);
    if (view.coverageGaps?.length) {
      // Keep the selected charge beside its pair, above unrelated account gaps.
      const count = view.coverageGaps.length;
      const reasons = ui.details(
        `Why estimates are unavailable · ${count} ${count === 1 ? 'gap' : 'gaps'}`
      );
      for (const reason of view.coverageGaps) reasons.append(note(reason));
      reasons.open = view.coverageGaps.length <= 2 || !view.items.length;
      result.append(reasons);
    }
  }
  function cancel() {
    reset();
    result.append(note('Cancelled. Nothing saved.'));
  }
  function review(draft) {
    result.replaceChildren();
    if (draft.message) {
      result.append(note(draft.message));
      return;
    }
    if (draft.options) {
      result.append(el('h3', draft.title));
      for (const item of draft.options)
        result.append(
          button(item.title, async () => {
            if (await current()) review(item);
          })
        );
      result.append(button('Cancel change', cancel));
      return;
    }
    const confirm = async snapshot => {
      const turn = generation;
      const { review } = await ui.request('check-record', snapshot);
      if (turn !== generation || !pending?.pane.isConnected) return;
      try {
        await ui.change('confirm-record', { ...snapshot, review });
      } catch {
        // A lost response can mean a committed change. Never rebuild or
        // automatically retry an uncertain write against a fresh revision.
        if (area.isConnected) ui.choose();
      }
    };
    pending = editProposal(ui, state, draft, confirm, cancel);
    result.append(pending.pane);
  }
  function respond(text) {
    if (
      pending &&
      /^(?:cancel|discard|never mind|nevermind)(?: (?:change|proposal|that))?[.!]?$/i.test(text)
    )
      return cancel();
    if (pending?.amend(text)) return;
    if (pending && !externalAction(text)) {
      let hint = pending.pane.querySelector('[role=status]');
      if (!hint) {
        hint = note(
          'Edit the fields and choose Confirm change, or cancel before starting another question.'
        );
        hint.setAttribute('role', 'status');
        pending.pane.prepend(hint);
      }
      return;
    }
    examples.hidden = true;
    result.replaceChildren();
    if (externalAction(text)) {
      context = {};
      pending = null;
      result.append(note('I can’t make payments or change external accounts. Nothing changed.'));
      return;
    }
    const draft = proposal(state, text, context);
    if (draft) return review(draft);
    const query = refine(state, text, context, new Date(), ui.selection());
    if (query) return show(query);
    context = {};
    examples.hidden = false;
    result.append(
      note(
        'Which records would you like to explore? Choose a suggestion or be more specific. Nothing sent to chat.'
      )
    );
  }
  async function ask(text) {
    if (!text.trim() || !(await current())) return;
    box.value = '';
    if (
      !pending &&
      !externalAction(text) &&
      /\b(?:teach|open|show|update|refresh|read)\b.*\bbrowser\b/i.test(text)
    ) {
      reset();
      const panel = document.querySelector('#source-controls .browser-reader');
      if (panel) revealPrivate(panel, ui.report);
      else
        result.append(
          note('Browser reading is unavailable here. Use manual entry or a local file.')
        );
      return;
    }
    const intent = connectionIntent(text);
    if (intent && !pending) {
      reset();
      const panel = document.querySelector('#source-controls .source-connections');
      if (panel?.manage) {
        await panel.manage(intent);
        return;
      }
      result.append(
        note(
          'No connected accounts here. Manual entry and file review are available in Sources & privacy.'
        )
      );
      return;
    }
    respond(text.trim());
    requestAnimationFrame(() => {
      if (!area.isConnected) return;
      window.scrollTo({ top: 0, behavior: 'instant' });
      ui.report('reveal');
      if (!pending && document.activeElement === document.body) box.focus({ preventScroll: true });
    });
  }
  function saved() {
    result.append(note('Saved in this Vault. Your records are up to date.'));
    window.scrollTo({ top: 0, behavior: 'instant' });
    ui.report('reveal');
  }
  return { area, ask, reset, saved };
}
