// A small, closed vocabulary of local projections. Collection names and field
// values are data, never expressions, selectors, markup or action names.
import {
  account,
  knownAccounts,
  latestStatement,
  localDay,
  collectionPeriod,
  format,
  groupRows,
  previous,
  transactionStatus,
  recurringReport,
  statementPeriod
} from './workspace-app-reports.js';

import { classifiedRows, describeRule } from './workspace-app-private.js';
export { localDay };
const money = cents => `$${format(BigInt(cents))}`;
const monthNames =
  'january february march april may june july august september october november december'.split(
    ' '
  );
const invalidDate = {
  kind: 'unsupported',
  message: 'Choose one valid date (YYYY-MM-DD) or month (YYYY-MM).'
};

// A calendar request never depends on the last import or the prior turn.
// Keep days for dated collections; statement cycles use the month prefix.
export function calendarPeriod(text, now) {
  const day = localDay(now);
  const current = day.slice(0, 7);
  const dates = text.match(/\b\d{4}-\d+(?:-\d+)?\b/g);
  if (dates) {
    const [date] = dates;
    if (dates.length !== 1 || !/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(date)) return null;
    if (date.length === 10) {
      const parsed = new Date(date);
      if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null;
    }
    return date;
  }
  if (/\btoday\b/.test(text)) return day;
  if (/\byesterday\b/.test(text)) return localDay(now, -1);
  if (/\btomorrow\b/.test(text)) return localDay(now, 1);
  if (/\bthis month\b/.test(text)) return current;
  if (/\blast month\b/.test(text)) return previous(current);
  const named = text.match(
    /\b(january|february|march|april|may|june|july|august|september|october|november|december)(?: (\d{4}))?\b/
  );
  if (!named) return '';
  return `${named[2] || day.slice(0, 4)}-${String(monthNames.indexOf(named[1]) + 1).padStart(2, '0')}`;
}

export function matchingAccounts(state, text) {
  const words = s =>
    ` ${s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()} `;
  const input = words(text);
  return [...knownAccounts(state)].filter(([, label]) =>
    input.includes(words(label.split(' · ')[0]))
  );
}
const has = (d, field) => d.fields.some(f => f.name === field);

export function question(state, text, now = new Date(), selection = {}) {
  const d = state.active;
  const t = text
    .toLowerCase()
    .trim()
    .replace(/[?.!]+$/, '');
  const rows = state.records || [];
  if (/\b(?:preferences?|learned|remembered|remember about|my rules|aliases)\b/.test(t))
    return { kind: 'preferences' };
  const activity =
    /\b(?:unusual|suspicious|unfamiliar|activity|findings?|inactive|long loans?|new merchants?|duplicates?|interest|fees?)\b/.test(
      t
    );
  if (activity && !d.statements) return { kind: 'activity' };
  const month = calendarPeriod(t, now);
  if (month === null) return invalidDate;
  const matches = d.statements ? matchingAccounts(state, t) : [];
  const filter =
    matches.length === 1
      ? matches[0][0]
      : /\ball (?:accounts|cards)\b/.test(t)
        ? ''
        : selection.filter;
  if (d.statements) {
    const latest = /\b(?:latest|most recent)\b/.test(t);
    if (latest && month)
      return {
        kind: 'unsupported',
        message: 'Choose either the latest available statement or a specific calendar period.'
      };
    const cardsOnly = /\bcards?\b/.test(t);
    const scope = {
      filter,
      cardsOnly,
      latest,
      month: latest
        ? latestStatement(state, filter, cardsOnly)
        : month.slice(0, 7) || selection.month || localDay(now).slice(0, 7)
    };
    let kind;
    if (activity) {
      const types = [];
      if (/\bfees?\b/.test(t)) types.push('Fee');
      if (/\binterest\b/.test(t)) types.push('Interest');
      if (/\bduplicates?\b/.test(t)) types.push('Possible duplicate');
      if (/\b(?:new|unfamiliar) merchants?\b/.test(t)) types.push('Unfamiliar merchant');
      const query = { kind: 'activity', ...scope, types };
      return matches.length > 1 ? { kind: 'accounts', query } : query;
    }
    if (
      /\b(unreviewed|not reviewed|haven['’]t (?:i )?reviewed|need review|missing|incomplete|coverage|pending|duplicates?)\b/.test(
        t
      )
    )
      kind = 'review';
    else if (/\b(subscriptions?|recurring|more expensive|price increases?)\b/.test(t))
      kind = 'recurring';
    else if (/\b(spend|spent|spending|category (?:chart|changes?))\b/.test(t)) kind = 'spending';
    else if (
      /\b(owe|owed|outstanding|balances?|deposits?|payments?|paid)\b/.test(t) ||
      latest ||
      (/\bstatements?\b/.test(t) && !/\bdue\b/.test(t))
    )
      kind = 'balances';
    if (kind) {
      const query = {
        kind,
        ...scope,
        increases: /expensive|increase/.test(t),
        savings: /\b(?:save|savings)\b/.test(t),
        compare: /\b(?:compare|changes?|changed|difference|increase|decrease)\b/.test(t)
      };
      return matches.length > 1 ? { kind: 'accounts', query } : query;
    }
  }
  if (/\b(overdue|upcoming|due|next week)\b/.test(t)) {
    return {
      kind: 'dates',
      month,
      filter,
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
    if (t.includes(`by ${name}`) && !t.startsWith('filter'))
      return { kind: 'group', field: f.name, month };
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
    return { kind: 'records', month };
  return null;
}

// Only stable IDs and a structured projection survive a turn. No transcript,
// prompt concatenation or matching a display label to an arbitrary first row.
export function refine(state, text, context, now = new Date(), selection = {}) {
  const { query, selected, ids = [] } = context;
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[?.!]+$/, '');
  const pick = selected || (ids.length === 1 ? ids[0] : '');
  if (/^(?:that one|this one|(?:show me |show )?(?:the |its )?details)$/.test(t)) {
    return pick ? { kind: 'detail', id: pick } : { kind: 'choose', ids };
  }
  if (/\b(?:preferences?|learned|inactive|unusual|findings?)\b/.test(t))
    return question(state, text, now, selection);
  const linked = state.active.related?.find(col =>
    t.split(/[^\p{L}]+/u).includes(col.name.toLowerCase())
  );
  if (linked) {
    const month = calendarPeriod(t, now);
    if (month === null) return invalidDate;
    return pick
      ? { kind: 'linked', id: pick, collection: linked.name, month }
      : { kind: 'choose', ids };
  }
  if (/\bsessions\b/.test(t))
    return {
      kind: 'unsupported',
      message: 'Open Design this workspace and request Add linked sessions.'
    };
  if (query && 'month' in query) {
    if (
      /^compare (?:that |this |it )?(?:with |to )?(?:last|the previous|the prior) month$/.test(t)
    ) {
      return query.kind === 'spending'
        ? { ...query, compare: true }
        : { kind: 'unsupported', message: 'Use spending by category to compare reviewed months.' };
    }
    const follow = t.replace(/^(?:and |what about |how about |show me )/, '');
    const period = calendarPeriod(follow, now);
    if (period === null) return invalidDate;
    if (
      (period && !follow.includes(' ')) ||
      (/^(?:this month|last month|[a-z]+ \d{4})$/.test(follow) && period) ||
      /^(?:the )?(?:prior|previous) month$/.test(follow)
    ) {
      const date = period || previous(query.month.slice(0, 7));
      return {
        ...query,
        month: state.active.statements && query.kind !== 'dates' ? date.slice(0, 7) : date,
        latest: false,
        compare: false
      };
    }
    if (
      state.active.statements &&
      query.kind !== 'dates' &&
      /^(?:the )?latest(?: available)?$/.test(follow)
    )
      return {
        ...query,
        latest: true,
        month: latestStatement(state, query.filter, query.cardsOnly),
        compare: false
      };
    if (query.kind === 'recurring' && !period && /more expensive|price increase/.test(t))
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
      return filter
        ? {
            ...query,
            filter,
            month: query.latest ? latestStatement(state, filter, query.cardsOnly) : query.month
          }
        : { kind: 'accounts' };
    }
  }
  return question(
    state,
    text,
    now,
    query?.filter && /^(?:and|how about|what about|show (?:the )?latest)\b/.test(t)
      ? { ...selection, filter: query.filter }
      : selection
  );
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
    .filter(
      r =>
        r.values[key] &&
        (query.month
          ? r.values[key].startsWith(query.month)
          : r.values[key] >= start && (!end || r.values[key] < end))
    )
    .sort((a, b) => a.values[key].localeCompare(b.values[key]))
    .map(source);
  const missing = open.filter(r => !r.values[key]).length;
  return {
    title: `${key} · ${items.length} matching`,
    note: `${query.month || (start ? `From ${start}` : '') + (end ? ` before ${end}` : '')} · ${missing} missing dates excluded.`,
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
    const prior = statementPeriod(scope, previous(month), filter);
    return {
      title: `Spending by category · ${month}`,
      note: `${data.comparable ? 'Reviewed transactions · See sources for coverage' : 'Partial coverage'} · Manual entries are not issuer evidence. No balances or payments.`,
      chart: {
        items: data.included,
        prior: query.compare && data.comparable && prior.comparable ? prior.included : null,
        month: query.compare ? month : '',
        blockers: [...data.blockers, ...prior.blockers]
      },
      items: data.gaps
    };
  }
  if (kind === 'recurring') return recurringReport(scope, query);
  if (!data.expected)
    return {
      title: 'Unknown · no matching accounts',
      note: 'Configure an account or enter a statement before checking coverage.'
    };
  const missing = data.evidence.filter(e => !rows.get(e.id)?.values.Balance);
  const incomplete = bills.filter(
    r => r.values.Balance && !r.deposit && !state.facts[r.id].coverage?.basis
  );
  const unreviewed = bills.filter(r => r.values.Balance && r.values.Reviewed !== 'true');
  if (kind === 'review')
    return {
      title: `${month} · ${unreviewed.length} unreviewed · ${missing.length} missing · ${incomplete.length} incomplete`,
      note: 'Inspection, transaction coverage and payment are separate. Counts can overlap.',
      items: [
        ...[...new Set([...unreviewed, ...incomplete])].map(r => ({
          id: r.id,
          label: `${r.values.Account} · ${r.values.Reviewed === 'true' ? 'Reviewed' : 'Unreviewed'}${state.facts[r.id].remaining === 0 ? ' · Statement covered' : ''}${r.deposit ? '' : ' · ' + transactionStatus(state.facts[r.id].coverage)}`
        })),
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
  let rows = d.statements ? state.records || [] : classifiedRows(state, state.records || []);
  if (query.kind === 'preferences') {
    const rules = (state.rules || []).map(p => ({ label: describeRule(state, p) }));
    for (const [id, name] of Object.entries(state.reminder_accounts || {}))
      if (state.muted?.[id]) rules.push({ label: `${name} · Reminders muted` });
    return {
      title: 'Remembered preferences',
      note: rules.length
        ? 'Only explicit choices in this workspace. One-off corrections override account and workspace rules.'
        : 'No saved preferences here. Teach a preference from an entry.',
      items: rules,
      preferences: true
    };
  }
  if (query.kind === 'activity') {
    const scope = rows.filter(
      r =>
        !d.statements ||
        (!r.deposit &&
          r.values.Period === query.month &&
          (!query.filter || account(r) === query.filter))
    );
    const records = new Map(scope.map(r => [r.id, r]));
    if (!d.statements)
      for (const row of Object.values(state.children || {}).flat()) records.set(row.id, row);
    const items = [];
    const charges = new Map();
    for (const f of state.findings || []) {
      const r = records.get(f.sources[0].id);
      if (!r || (query.types?.length ? !query.types.includes(f.kind) : f.status)) continue;
      if (query.types?.length && ['Interest', 'Fee'].includes(f.kind)) {
        const p = state.facts[r.id].postings?.find(p => p.ref === f.sources[0].ref);
        if (p?.status === 'Linked')
          charges.set(f.kind, (charges.get(f.kind) || 0n) + BigInt(p.cents));
      }
      const label = d.statements
        ? r.values.Account
        : r.values.Name || r.values.Title || d.collection;
      items.push({
        finding: f.id,
        label: `${f.kind} · ${label}${f.status ? ' · ' + f.status : ''} · ${f.why} ${f.sources.map(s => s.label).join(' · ')}`
      });
    }
    const title = `Activity review${query.month ? ' · ' + query.month : ''} · ${items.length} matching`;
    if (!query.types?.length || query.types.includes('Unfamiliar merchant')) {
      for (const [id, r] of records)
        if (state.history_gaps?.[id])
          items.push({
            label: `${r.values.Account || r.values.Name || d.collection} · ${state.history_gaps[id]}`
          });
    }
    if (d.statements)
      for (const e of statementPeriod(state, query.month, query.filter).evidence)
        if (!e.id) items.push(e);
    const amounts = [...charges].map(([kind, cents]) => `${kind} · ${money(cents)}`).join(' · ');
    return {
      title,
      note: `${amounts ? `Known linked charges only · ${amounts}. Not proof of payment. ` : ''}${!records.size ? 'Insufficient history. ' : ''}Based on available records, not proof of wrongdoing. Open a finding to review sources.`,
      items
    };
  }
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
    let children = (state.children?.[query.collection] || []).filter(
      child => child.parent === r.id
    );
    let note = recordLabel(r);
    if (query.month) {
      const col = d.related?.find(c => c.name === query.collection);
      const date = col?.fields?.find(f => f.kind === 'date')?.name;
      if (!date) return { title: 'No date field', note: 'Add a date before filtering by period.' };
      note += ` · ${query.month} · ${children.filter(child => !child.values[date]).length} missing dates excluded.`;
      children = children.filter(child => child.values[date]?.startsWith(query.month));
    }
    return {
      title: `${query.collection} · ${children.length} linked`,
      note,
      items: classifiedRows(state, children).map(source)
    };
  }
  if (['spending', 'recurring', 'review', 'balances'].includes(query.kind)) {
    const view =
      query.latest && !query.month ? { title: 'No statement available' } : ledger(state, query);
    if (query.latest && query.month)
      view.title = `Latest available · ${query.month} · ${view.title}`;
    if (query.filter) view.title += ` · ${knownAccounts(state).get(query.filter)}`;
    else view.title += query.cardsOnly ? ' · All cards' : ' · All accounts';
    return view;
  }
  if (query.filter) rows = rows.filter(r => account(r) === query.filter);
  if (query.kind === 'dates') {
    const view = dated(state, rows, query, now);
    if (query.filter) view.title += ` · ${knownAccounts(state).get(query.filter)}`;
    return view;
  }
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
      note: [
        query.month,
        `${gaps.length} missing dates or values excluded.`,
        !total && [...groups].map(([name, g]) => `${name}: ${g.value}`).join(' · ')
      ]
        .filter(Boolean)
        .join(' · '),
      items: [...items, ...gaps]
    };
  }
  if (query.field) rows = rows.filter(r => r.values[query.field]?.toLowerCase() === query.value);
  let note;
  if (query.month) {
    const date = d.fields.find(f => f.kind === 'date')?.name;
    if (!date) return { title: 'No date field', note: 'Add a date before filtering by period.' };
    note = `${query.month} · ${rows.filter(r => !r.values[date]).length} missing dates excluded.`;
    rows = rows.filter(r => r.values[date]?.startsWith(query.month));
  }
  return {
    title: `${d.collection} · ${rows.length} matching${query.value ? ' · ' + query.value : ''}`,
    note,
    items: rows.map(source)
  };
}
