// A small, closed vocabulary of local projections. Collection names and field
// values are data, never expressions, selectors, markup or action names.
import {
  account,
  knownAccounts,
  collectionPeriod,
  format,
  groupRows,
  previous,
  statementPeriod
} from './workspace-app-reports.js';

export function localDay(now, offset = 0) {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0'))
    .join('-');
}
const money = cents => `$${format(BigInt(cents))}`;
const lastPeriod = (rows, today) =>
  rows
    .map(r => r.values.Period)
    .sort()
    .at(-1) || today.slice(0, 7);
const has = (d, field) => d.fields.some(f => f.name === field);

export function question(state, text, now = new Date()) {
  const d = state.active;
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '');
  const rows = state.records || [];
  const today = localDay(now);
  const month =
    t.match(/\b\d{4}-(?:0[1-9]|1[0-2])\b/)?.[0] ||
    (t.includes('last month')
      ? previous(d.statements ? lastPeriod(rows, today) : today.slice(0, 7))
      : d.statements
        ? lastPeriod(rows, today)
        : '');
  if (d.statements) {
    if (/\b(owe|owed|outstanding|balances?|deposits?)\b/.test(t))
      return { kind: 'balances', month };
    if (/\b(unreviewed|not reviewed|haven['’]t (?:i )?reviewed|need review|missing)\b/.test(t))
      return { kind: 'review', month, cardsOnly: /\bcards?\b/.test(t) };
    if (/\b(subscriptions?|recurring|more expensive|price increases?)\b/.test(t))
      return { kind: 'recurring', month, increases: /expensive|increase/.test(t) };
    if (/\b(spend|spent|spending|category chart)\b/.test(t)) return { kind: 'spending', month };
  }
  if (/\b(overdue|upcoming|due|next week)\b/.test(t)) {
    return {
      kind: 'dates',
      window: t.includes('overdue')
        ? 'overdue'
        : t.includes('next week')
          ? 'week'
          : t.includes('tomorrow')
            ? 'tomorrow'
            : t.includes('today')
              ? 'today'
              : 'upcoming'
    };
  }
  for (const f of d.fields.filter(f => f.kind === 'text')) {
    const name = f.name.toLowerCase();
    if (t.endsWith(`by ${name}`)) return { kind: 'group', field: f.name };
    for (const prefix of [`filter by ${name} `, `${name} is `, `${name}: `]) {
      if (t.startsWith(prefix))
        return { kind: 'records', field: f.name, value: t.slice(prefix.length) };
    }
  }
  if (has(d, 'Status')) {
    const status =
      t.match(/^(?:filter (?:to|by)|only)\s+(.+)/)?.[1] ||
      rows
        .map(r => r.values.Status?.toLowerCase())
        .find(value => value && t.endsWith(` in ${value}`));
    if (status) return { kind: 'records', field: 'Status', value: status };
  }
  const measure = d.fields.find(f => f.kind === 'number' && t.includes(f.name.toLowerCase()));
  if (!d.statements && /\b(total|sum)\b/.test(t) && measure)
    return { kind: 'total', field: measure.name, month };
  if (
    /^(show|list|how many|summarize|what)\b/.test(t) &&
    (t.includes(d.collection.toLowerCase()) ||
      /\b(records|entries|summary)\b/.test(t) ||
      (has(d, 'Returned') && /\b(books|loans)\b/.test(t)) ||
      (/projects/i.test(d.collection) && t.includes('projects')) ||
      (d.statements && t.includes('statements')))
  )
    return { kind: 'records' };
  return null;
}

// Only stable IDs and a structured projection survive a turn. No transcript,
// prompt concatenation or matching a display label to an arbitrary first row.
export function refine(state, text, context) {
  const { query, selected, ids = [] } = context;
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '');
  const pick = selected || (ids.length === 1 ? ids[0] : '');
  if (/^(?:that one|this one|(?:show me |show )?(?:the |its )?details)$/.test(t)) {
    return pick ? { kind: 'detail', id: pick } : { kind: 'choose', ids };
  }
  const linked = state.active.related?.find(col =>
    t.split(/[^\p{L}]+/u).includes(col.name.toLowerCase())
  );
  if (linked)
    return pick ? { kind: 'linked', id: pick, collection: linked.name } : { kind: 'choose', ids };
  if (/\bsessions\b/.test(t))
    return {
      kind: 'unsupported',
      message: 'Open Design this workspace and request Add linked sessions.'
    };
  if (query?.month) {
    if (/^(?:compare (?:that |this |it )?(?:with |to )?)?last month$/.test(t)) {
      if (t.startsWith('compare')) {
        return query.kind === 'spending'
          ? { ...query, compare: true }
          : {
              kind: 'unsupported',
              message: 'Use spending by category to compare reviewed months.'
            };
      }
      return { ...query, month: previous(query.month), compare: false };
    }
    if (query.kind === 'recurring' && /more expensive|price increase/.test(t))
      return { ...query, increases: true };
    if (state.active.statements && /^(?:just|only) /.test(t)) {
      const name = t.replace(/^(?:just|only) /, '');
      let filter;
      if (name === 'this account' || name === 'that account') {
        const row = state.records?.find(r => r.id === pick);
        filter = row ? account(row) : query.filter;
      } else {
        const matches = [...knownAccounts(state)].filter(
          ([, label]) => label.split(' · ')[0].toLowerCase() === name
        );
        if (matches.length === 1) filter = matches[0][0];
      }
      return filter ? { ...query, filter } : { kind: 'accounts' };
    }
  }
  return question(state, text);
}

export function recordLabel(r) {
  return Object.entries(r.values)
    .filter(([, v]) => v)
    .map(([name, v]) => `${name}: ${v}`)
    .join(' · ');
}
const source = r => ({ id: r.id, label: recordLabel(r) });
function dated(state, rows, query, now) {
  const d = state.active;
  const dates = d.fields.filter(f => f.kind === 'date');
  const key = dates.find(f => f.name === 'Due date')?.name || (dates.length === 1 && dates[0].name);
  if (!key)
    return {
      title: 'Choose a date field',
      note: 'Use Design this workspace to review adding a Due date field.'
    };
  const day = localDay(now);
  const monday = 7 - ((now.getDay() + 6) % 7);
  const [start, end] = {
    overdue: ['', day],
    week: [localDay(now, monday), localDay(now, monday + 7)],
    tomorrow: [localDay(now, 1), localDay(now, 2)],
    today: [day, localDay(now, 1)],
    upcoming: [day, '']
  }[query.window];
  const open = rows.filter(
    r =>
      !r.deposit &&
      r.values.Returned !== 'true' &&
      r.values.Completed !== 'true' &&
      state.facts?.[r.id]?.remaining !== 0
  );
  const items = open
    .filter(r => r.values[key] && r.values[key] >= start && (!end || r.values[key] < end))
    .sort((a, b) => a.values[key].localeCompare(b.values[key]))
    .map(source);
  const missing = open.filter(r => !r.values[key]).length;
  return {
    title: `${key} · ${items.length} matching`,
    note: `${start ? `From ${start}` : ''}${end ? ` before ${end}` : ''} · ${missing} missing dates excluded.`,
    items
  };
}

function ledger(state, query) {
  const { kind, month, filter } = query;
  const scope = query.cardsOnly
    ? {
        ...state,
        records: state.records?.filter(r => !r.deposit),
        setup: { accounts: state.setup?.accounts?.filter(a => a.kind === 'Credit cards') }
      }
    : state;
  const data = statementPeriod(scope, month, filter);
  const rows = new Map((state.records || []).map(r => [r.id, r]));
  const bills = data.evidence.map(e => rows.get(e.id)).filter(Boolean);
  if (kind === 'spending') {
    if (!state.active.analysis) {
      const note = !state.active.transactions
        ? 'Open Design this workspace and request Add linked transactions.'
        : !bills.length
          ? 'Enter a statement, then add a transaction with a category.'
          : !state.categorized
            ? 'Categorize a manual transaction or link a posted charge first. Balances are not spending.'
            : 'Open Still wanted or Design this workspace to review adding a spending chart.';
      return { title: 'Spending by category needs setup', note };
    }
    const prior = statementPeriod(state, previous(month), filter);
    return {
      title: `Spending by category · ${month}`,
      note: `${data.comparable ? 'Reviewed issuer records' : 'Partial coverage'} · Manual entries are not issuer evidence. No balances or payments.`,
      chart: {
        items: data.included,
        prior: query.compare && data.comparable && prior.comparable ? prior.included : null,
        month: query.compare ? month : ''
      },
      items: data.gaps
    };
  }
  if (kind === 'recurring') {
    const items = [];
    let comparable = false;
    for (const bill of bills)
      for (const pair of state.candidates?.[bill.id] || []) {
        comparable = true;
        if (query.increases && pair.after.cents <= pair.before.cents) continue;
        const label = `${bill.values.Account} · ${pair.merchant} · ${money(pair.before.cents)} → ${money(pair.after.cents)}`;
        items.push(
          { id: bill.id, label: `${label} · ${pair.after.date} (${pair.after.ref})` },
          {
            id: pair.prior_id,
            label: `Earlier charge · ${pair.merchant} · ${pair.before.date} (${pair.before.ref})`
          }
        );
      }
    return {
      title: `Recurring-charge candidates${query.increases ? ' · increases' : ''} · ${month}`,
      note: `${items.length ? 'Not confirmed subscriptions.' : comparable ? 'No increase among comparable candidates.' : 'Insufficient evidence for a match.'} Only unique posted charges in adjacent reviewed months.`,
      items
    };
  }
  if (!data.expected)
    return {
      title: 'Unknown · no matching accounts',
      note: 'Configure an account or enter a statement before checking coverage.'
    };
  const missing = data.evidence.filter(e => !rows.get(e.id)?.values.Balance);
  const incomplete = bills.filter(r => r.values.Balance && !r.deposit && !r.values['Due date']);
  const unreviewed = bills.filter(
    r => r.values.Balance && (r.deposit || r.values['Due date']) && r.values.Reviewed !== 'true'
  );
  if (kind === 'review')
    return {
      title: `${month} · ${unreviewed.length} unreviewed · ${missing.length} missing · ${incomplete.length} incomplete`,
      note: 'Payment coverage does not mark a statement reviewed.',
      items: [
        ...unreviewed.map(r => ({
          id: r.id,
          label: `${r.values.Account} · Unreviewed${state.facts[r.id].remaining === 0 ? ' · Statement covered' : ''}`
        })),
        ...incomplete.map(r => ({ id: r.id, label: `Missing due date · ${r.values.Account}` })),
        ...missing
      ]
    };
  const count = data.known - data.depositCount;
  const balance = state.active.deposits_only
    ? ''
    : count
      ? `${money(data.owed)} known outstanding across ${count} ${count === 1 ? 'statement' : 'statements'}`
      : 'Unknown outstanding balance';
  const deposits = data.depositCount
    ? `Deposit balances · ${money(data.deposits)}`
    : state.active.deposits_only
      ? 'Deposit balances unknown'
      : '';
  return {
    title: [balance, deposits].filter(Boolean).join(' · '),
    note: `${month} · ${data.known} of ${data.expected} accounts with balances${!data.known || data.known < data.expected ? ' · Incomplete' : ''}. Only posted payments reduce what’s owed.`,
    items: data.evidence.map(e => ({
      id: e.id,
      label: [
        e.label,
        ...(state.insights?.[e.id] || []).filter(line => !line.startsWith('Still owed ·'))
      ].join(' · ')
    }))
  };
}

export function answer(state, query, now = new Date()) {
  const d = state.active;
  let rows = state.records || [];
  if (query.kind === 'unsupported') return { title: 'Not available here', note: query.message };
  if (query.kind === 'choose')
    return {
      title: 'Which record?',
      note: 'Select one record first, then ask again.',
      items: rows.filter(r => query.ids.includes(r.id)).map(source)
    };
  if (query.kind === 'linked' || query.kind === 'detail') {
    const r = rows.find(row => row.id === query.id);
    if (!r) return { title: 'Select a current record first.' };
    if (query.kind === 'detail')
      return {
        title: `Record · ${r.id.slice(0, 8)}`,
        note: recordLabel(r),
        items: (state.insights?.[r.id] || []).map(label => ({ label }))
      };
    const children = (state.children?.[query.collection] || []).filter(
      child => child.parent === r.id
    );
    return {
      title: `${query.collection} · ${children.length} linked`,
      note: recordLabel(r),
      items: children.map(source)
    };
  }
  if (['spending', 'recurring', 'review', 'balances'].includes(query.kind)) {
    const view = ledger(state, query);
    if (query.filter) view.title += ` · ${knownAccounts(state).get(query.filter)}`;
    return view;
  }
  if (query.kind === 'dates') return dated(state, rows, query, now);
  if (query.kind === 'total' || query.kind === 'group') {
    const total = query.kind === 'total';
    const { items, gaps } = collectionPeriod(rows, {
      month: query.month,
      date: d.fields.find(f => f.kind === 'date')?.name,
      group: total ? '' : query.field,
      measure: total ? query.field : '',
      search: '',
      parents: new Map()
    });
    const { groups, total: value } = groupRows(items);
    return {
      title: total
        ? `${query.field} · ${items.length ? format(value, 4) : 'Unknown'}`
        : `Grouped by ${query.field}`,
      note: total
        ? `${gaps.length} missing dates or values excluded.`
        : [...groups].map(([name, g]) => `${name}: ${g.value}`).join(' · '),
      items: [...items, ...gaps]
    };
  }
  if (query.field) rows = rows.filter(r => r.values[query.field]?.toLowerCase() === query.value);
  return {
    title: `${d.collection} · ${rows.length} matching${query.value ? ' · ' + query.value : ''}`,
    items: rows.map(source)
  };
}
