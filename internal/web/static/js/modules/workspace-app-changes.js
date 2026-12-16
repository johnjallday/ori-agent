// Private, disposable form models. Text can suggest field values but can
// never choose a server operation outside this set or press Confirm.
import {
  localDay,
  recordLabel,
  matchingAccounts,
  calendarPeriod
} from './workspace-app-queries.js';
import { account, format } from './workspace-app-reports.js';

const expenseFields = [
  { name: 'merchant', label: 'Merchant or description' },
  { name: 'amount', label: 'Amount' },
  { name: 'date', label: 'Transaction date', kind: 'date' },
  { name: 'category', label: 'Category' }
];
const statement = r => `${r.values.Account} · ${r.values.Period} · ${r.source}`;
const manual =
  'Manual transaction · not issuer evidence. Check the statement, date and description.';
const money = text => text.match(/(?:^|\s)\$?(\d+(?:\.\d{1,2})?)(?:\s|$)/)?.[1];
const display = value => (value ? value[0].toUpperCase() + value.slice(1) : '');

function expense(state, text, selected, query) {
  const bills = (state.records || []).filter(r => r.values.Balance && r.evidence);
  if (!bills.length) return { message: 'Enter a statement first, then add a manual transaction.' };
  const choices = bills.filter(
    r => query?.filter === account(r) && query.month === r.values.Period
  );
  const target = bills.find(r => r.id === selected) || (choices.length === 1 && choices[0]);
  const description = text.match(/\d\s+([\p{L} -]+?)\s+(?:transaction|expense)/iu)?.[1] || '';
  return {
    title: 'Add a manual transaction',
    mode: 'expense',
    note: manual,
    fields: expenseFields,
    parents: bills.map(r => [r.id, statement(r)]),
    parent: target?.id || '',
    values: {
      amount: money(text) || '',
      date: localDay(new Date()),
      merchant: display(description),
      category: /^grocer(y|ies)$/i.test(description) ? 'Groceries' : ''
    }
  };
}

function categorize(state, record, text) {
  const category = text.match(/\b(?:as|to) (.+)$/i)?.[1];
  const options = [];
  for (const item of record.manual || []) {
    const amount = format(BigInt(item.cents));
    options.push({
      title: `Manual · ${item.merchant} · ${item.date} · $${amount} · ${item.id.slice(0, 8)}`,
      note: manual,
      mode: 'expense',
      parent: record.id,
      id: item.id,
      fields: expenseFields,
      values: {
        merchant: item.merchant,
        amount,
        date: item.date,
        category: category ?? item.category ?? ''
      }
    });
  }
  for (const p of state.facts[record.id].postings || []) {
    if (!['Not linked', 'Linked'].includes(p.status)) continue;
    options.push({
      title: `Posted · ${p.merchant} · ${p.date} · ${p.ref} · $${format(BigInt(p.cents))}`,
      note: 'Include this posting as distinct in local spending. Issuer data will not change.',
      mode: 'link-charge',
      id: record.id,
      fields: [{ name: 'category', label: 'Category' }],
      values: { ref: p.ref, category: category ?? p.category ?? '' }
    });
  }
  return options.length
    ? { title: `Choose a transaction · ${statement(record)}`, options }
    : {
        message:
          'No eligible transactions here. Add a manual transaction or resolve posting issues in the statement.'
      };
}

export function paymentDraft(state, text, selected, now = new Date()) {
  const bills = (state.records || []).filter(r => !r.deposit && r.evidence && r.values.Balance);
  if (!bills.length) return { message: 'Enter a card statement first. Nothing saved.' };
  const matches = matchingAccounts(state, text);
  // The payment date is not the statement cycle. In particular, yesterday
  // may be in a different month than the bill being paid.
  const cycle = text.match(/\b(\d{4}-\d{2})(?!-\d)\b/)?.[1];
  // A stale selection must never fill in an unknown account nickname.
  const useSelected = !text || /\b(?:that|this) (?:card|account|statement)\b/i.test(text);
  const candidates = bills.filter(
    r =>
      (!cycle || cycle === r.values.Period) &&
      (matches.length
        ? matches.length === 1 && matches[0][0] === account(r)
        : useSelected && selected === r.id)
  );
  const parent = candidates.length === 1 ? candidates[0].id : '';
  const date = calendarPeriod(text.toLowerCase().replace(cycle || '', ''), now);
  const scheduled = /\bscheduled\b/i.test(text);
  return {
    title: parent ? 'Record payment history' : 'Which account and statement month?',
    mode: 'payment',
    parent,
    parents: bills.map(r => [r.id, statement(r)]),
    note: 'History only. Ori will not send or schedule a payment. Only an issuer posting reduces what’s owed. Use the same reference to match evidence.',
    fields: [
      {
        name: 'status',
        label: 'Owner observation',
        options: [
          ['reported', 'Reported paid'],
          ['scheduled', 'Already scheduled']
        ]
      },
      { name: 'amount', label: 'Payment amount' },
      { name: 'date', label: 'Payment date', kind: 'date' },
      { name: 'ref', label: 'Payment reference (optional)' }
    ],
    values: {
      status: scheduled ? 'scheduled' : 'reported',
      amount: money(text) || '',
      date: date?.length === 10 ? date : date === null || scheduled ? '' : localDay(now),
      ref: ''
    }
  };
}

export function proposal(state, text, context) {
  const d = state.active;
  const t = text.trim().replace(/[.!?]$/, '');
  const create =
    /^(?:please )?(?:add|create|log|record)\b/i.test(t) &&
    !/\b(?:correct|change|edit|mark|update|categorize)\b/i.test(t);
  const id = context.selected || (context.ids?.length === 1 && context.ids[0]);
  const record = state.records?.find(r => r.id === id);
  const selectFirst = {
    message: 'Select one matching record first, then ask for the change. Nothing saved.'
  };
  if (d.statements) {
    if (
      /^(?:i(?:'ve|’ve| have)? (?:already )?(?:paid|scheduled|made a payment)|(?:record|report|log|add)\b.*\bpayment)\b/i.test(
        t
      )
    )
      return paymentDraft(state, t, context.selected);
    const transaction = /\b(?:categorize|category|transaction|expense|charge)\b/i.test(t);
    if (transaction && (create || /\b(?:correct|edit|categorize|change|update)\b/i.test(t))) {
      if (!d.transactions)
        return {
          message:
            'Open Design this workspace and request Add linked transactions. Review the change before entering spending.'
        };
      if (create) return expense(state, t, id, context.query);
      return record ? categorize(state, record, t) : selectFirst;
    }
    if (/\bmark\b.*\breviewed\b/i.test(t)) {
      if (!record) return selectFirst;
      if (record.values.Reviewed === 'true')
        return { message: 'Already reviewed. Nothing changed.' };
      if (!record.values.Balance || (!record.deposit && !record.values['Due date']))
        return { message: 'Complete the missing statement fields before marking it reviewed.' };
      return {
        mode: 'reviewed',
        title: 'Mark this statement reviewed',
        note: 'This does not record a payment.',
        id,
        fields: [],
        values: {}
      };
    }
    if (/\b(?:correct|change|update|set)\b.*\bdue date\b/i.test(t) && !d.deposits_only) {
      if (!record || record.deposit) return selectFirst;
      return {
        mode: 'due',
        title: 'Correct due date',
        note: 'Changing this date resets review status.',
        id,
        fields: [{ name: 'Due date', kind: 'date' }],
        values: { 'Due date': t.match(/\d{4}-\d{2}-\d{2}/)?.[0] || record.values['Due date'] }
      };
    }
    return null;
  }
  if (/\b(?:transactions?|charges?|statements?|expenses?)\b/i.test(t)) {
    return {
      message:
        'This collection does not support statement review or manual transactions. Open a statement workspace to continue.'
    };
  }
  const returned = /\b(?:mark|set)\b.*\breturned\b/i.test(t);
  const status = t.match(
    /\b(?:change|changing|set|update|move)\b.*?\bstatus\s+to\s+([\p{L} -]+)$/iu
  )?.[1];
  const edit = /^(?:please )?(?:edit|correct|update)\b/i.test(t);
  if (!create && !returned && !status && !edit) return null;
  if (!create && !record) return selectFirst;
  if (create && returned) return selectFirst;
  const values = create
    ? Object.fromEntries(d.fields.map(f => [f.name, f.kind === 'check' ? 'false' : '']))
    : { ...record.values };
  if (returned || status) {
    const name = returned ? 'Returned' : 'Status';
    if (!d.fields.some(f => f.name === name && f.kind === (returned ? 'check' : 'text')))
      return { message: `No ${name} field here. Review adding it in Design this workspace.` };
    values[name] = returned ? 'true' : display(status);
  }
  if (create && d.fields[0]?.kind === 'text')
    values[d.fields[0].name] = t.match(/\b(?:named|called) (.+)$/i)?.[1] || '';
  return {
    mode: 'save',
    title: `${create ? 'Add to' : 'Correct'} ${d.collection}`,
    id: create ? '' : id,
    fields: d.fields,
    values
  };
}

// Keep direct edits through a spoken amendment. The caller discards the
// whole form (including its callbacks) on a new question or scope change.
export function editProposal(ui, state, draft, confirm, cancel) {
  const { el, row, button, field, note, input, select } = ui;
  const pane = el('div', null, 'record-proposal');
  const target = state.records?.find(r => r.id === (draft.parent || draft.id));
  pane.append(el('h3', draft.title), note('Review before saving · Nothing saved yet.'));
  if (target && !draft.parents)
    pane.append(el('p', `Current · ${target.id.slice(0, 8)} · ${recordLabel(target)}`));
  if (draft.note) pane.append(note(draft.note));
  const grid = el('div', null, 'grid');
  let parent;
  if (draft.parents) {
    parent = select([['', 'Choose a statement'], ...draft.parents], draft.parent);
    grid.append(field('Target statement', parent));
    if (draft.mode === 'payment') {
      const targetLabel = note('');
      const updateTarget = () => {
        targetLabel.textContent = parent.value
          ? `Recording against ${parent.selectedOptions[0].textContent}`
          : 'Choose the account and statement month. The payment date does not select the statement.';
      };
      parent.addEventListener('change', updateTarget);
      updateTarget();
      pane.append(targetLabel);
    }
  }
  const fields = new Map();
  for (const f of draft.fields) {
    const value = draft.values[f.name];
    let control;
    if (f.options) control = select(f.options, value);
    else if (f.kind === 'check')
      control = select(
        [
          ['false', 'No'],
          ['true', 'Yes']
        ],
        value
      );
    else if (f.kind === 'link')
      control = select(
        [
          ['', 'None'],
          ...(state.records || [])
            .filter(r => r.id !== draft.id)
            .map(r => [r.id, `${recordLabel(r)} · ${r.id.slice(0, 8)}`])
        ],
        value
      );
    else control = input(value, f.kind === 'date' ? 'date' : 'text');
    control.spellcheck = false;
    fields.set(f.name, control);
    grid.append(field(f.label || f.name, control));
  }
  const save = button(
    'Confirm change',
    async () => {
      if (!pane.isConnected || save.disabled) return;
      const values = { ...draft.values };
      for (const [key, control] of fields) values[key] = control.value.trim();
      save.disabled = true;
      try {
        await confirm({
          mode: draft.mode,
          id: draft.id,
          parent: parent?.value ?? draft.parent,
          values
        });
      } finally {
        if (pane.isConnected) save.disabled = false;
      }
    },
    true
  );
  if (draft.mode === 'payment') {
    const validate = () => {
      save.disabled =
        !parent.value || !fields.get('amount').value.trim() || !fields.get('date').value;
    };
    grid.addEventListener('input', validate);
    validate();
  }
  pane.append(grid, row(save, button('Cancel change', cancel)));
  function amend(text) {
    const amount = text.match(
      /^(?:actually[, ]*|instead[, ]*)?(?:make (?:that|it)|change (?:the )?amount to)\s+\$?(\d+(?:\.\d{1,2})?)[.!]?$/i
    )?.[1];
    if (!amount || !fields.has('amount')) return false;
    fields.get('amount').value = amount;
    fields.get('amount').dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  }
  return { pane, amend };
}
