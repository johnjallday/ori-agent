import { answer, question, recordLabel } from './workspace-app-queries.js';
import { reportControls } from './workspace-app-reports.js';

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
  function show(query) {
    const view = answer(state, query);
    result.append(el('h3', view.title));
    if (view.note) result.append(note(view.note));
    if (view.chart) {
      const chart = el('div', null, 'ledger-report');
      const { items, prior, month } = view.chart;
      reportControls(ui, state).chart(chart, items, 2, prior, month);
      result.append(chart);
      if (view.items.length) result.append(note('Outside spending totals'));
    }
    const detail = el('div');
    for (const { id, label } of view.items || []) {
      const record = state.records?.find(r => r.id === id);
      if (!record) result.append(note(label));
      else
        result.append(
          button(label, async () => {
            if (!(await verify())) return;
            detail.replaceChildren(
              el('h3', `Record · ${id.slice(0, 8)}`),
              el('p', recordLabel(record)),
              ...(state.insights?.[id] || []).map(note)
            );
            detail.scrollIntoView({ block: 'nearest' });
          })
        );
    }
    result.append(detail);
  }
  async function ask(text) {
    if (!text.trim() || !area.isConnected || !(await verify())) return;
    box.value = '';
    examples.hidden = true;
    result.replaceChildren();
    const query = question(state, text);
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
  return { area, ask };
}
