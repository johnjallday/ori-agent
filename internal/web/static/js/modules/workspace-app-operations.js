import { answer, refine, recordLabel } from './workspace-app-queries.js';
import { reportControls, knownAccounts } from './workspace-app-reports.js';

// Loaded only in the private records document. Neither turns nor answers
// participate in chat, inference, history, memory or browser storage.
export function prompts(d) {
  const options = [`Show my ${d.collection}`];
  if (d.statements) {
    if (!d.deposits_only) options.unshift('How much do I owe?');
    options.push('Which statements are unreviewed?');
    if (d.analysis) options.push('Show spending by category');
  } else if (d.fields.some(f => f.kind === 'date')) options.unshift('What’s overdue?');
  if (d.fields.some(f => f.name === 'Status')) options.push('Group by status');
  return options;
}

export function externalAction(text) {
  return /\b(?:pay|transfer|dispute|autopay|auto-pay|withdraw|refund|wire|send money|connect (?:to )?(?:my |the )?bank|cancel (?!change|proposal)|make a payment)\b/i.test(
    text
  );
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
    examples,
    result
  );
  box.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) {
      event.preventDefault();
      void run(() => ask(box.value));
    }
  };
  let context = {};
  let generation = 0;
  function reset() {
    generation++;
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
      result.append(el('h3', 'Which account?'));
      for (const [filter, label] of knownAccounts(state)) {
        result.append(
          button(label, async () => {
            if (await current()) show({ ...context.query, filter });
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
    if (query.id) context.selected = query.id;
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
      const { items, prior, month } = view.chart;
      reportControls({ ...ui, selectRecord }, state).chart(chart, items, 2, prior, month);
      result.append(chart);
      if (view.items.length) result.append(note('Outside spending totals'));
    }
    for (const { id, label } of view.items || []) {
      if (!id || query.kind === 'linked') result.append(note(label));
      else result.append(button(label, () => selectRecord(id)));
    }
    result.append(detail);
  }
  async function ask(text) {
    if (!text.trim() || !(await current())) return;
    box.value = '';
    examples.hidden = true;
    result.replaceChildren();
    const query = refine(state, text, context);
    if (externalAction(text)) {
      result.append(note('I can’t make payments or change external accounts. Nothing changed.'));
    } else if (query) show(query);
    else {
      examples.hidden = false;
      result.append(
        note(
          'Which records would you like to explore? Choose a suggestion or be more specific. Nothing sent to chat.'
        )
      );
    }
    requestAnimationFrame(() => {
      if (!area.isConnected) return;
      window.scrollTo({ top: 0, behavior: 'instant' });
      ui.report('reveal');
      box.focus({ preventScroll: true });
    });
  }
  return { area, ask, reset };
}
