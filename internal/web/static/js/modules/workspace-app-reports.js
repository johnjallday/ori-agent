// Trusted private document only. No queries, templates, expressions or actions
// supplied by the designer. Use integer units through aggregation and display.
export function format(value, scale = 2) {
  const digits = (value < 0n ? -value : value).toString().padStart(scale + 1, '0');
  const decimal = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return (
    (value < 0n ? '−' : '') +
    (scale === 4 ? decimal.replace(/0+$/, '').replace(/\.$/, '') : decimal)
  );
}
function units(text) {
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole + fraction.padEnd(4, '0'));
}
export function localDay(now, offset = 0) {
  const date = new Date(now);
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map(n => String(n).padStart(2, '0'))
    .join('-');
}
export function previous(month) {
  if (!month) return '';
  const [y, m] = month.split('-').map(Number);
  return `${String(m === 1 ? y - 1 : y).padStart(4, '0')}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`;
}
// The acquisition channel can change between cycles. Configured IDs win;
// otherwise the host requires a distinct account nickname.
export const account = r =>
  r.parent || JSON.stringify([!!r.deposit, r.values.Account.toLowerCase()]);
const accountName = r => `${r.values.Account} · ${r.source}`;
// Configured identities plus legacy/source records. Discovery targets are
// deliberately not accounts; an absent statement still belongs in coverage.
export function knownAccounts(state) {
  const result = new Map((state.records || []).map(r => [account(r), accountName(r)]));
  for (const a of state.setup?.accounts || []) result.set(a.id, `${a.name} · ${a.kind}`);
  return result;
}
const months = dates => [...new Set(dates.filter(Boolean))].sort().reverse();

export function latestStatement(state, filter, cardsOnly = false) {
  return (
    months(
      (state.records || [])
        .filter(
          r => (!filter || account(r) === filter) && (!cardsOnly || !r.deposit) && r.values.Balance
        )
        .map(r => r.values.Period)
    )[0] || ''
  );
}

export function transactionStatus(coverage) {
  if (coverage?.basis === 'issuer') return 'Transactions · Issuer verified';
  if (coverage?.basis === 'owner') return 'Transactions · Owner confirmed (not issuer verified)';
  return `Transactions incomplete · ${coverage?.issues?.join(' · ') || 'Coverage not confirmed'}`;
}

export function statementPeriod(state, month, source = '') {
  const rows = (state.records || []).filter(r => !source || source === account(r));
  const expected = knownAccounts(state);
  if (source) for (const key of expected.keys()) if (key !== source) expected.delete(key);
  const bills = rows.filter(r => r.values.Period === month);
  const included = [],
    gaps = [],
    evidence = [];
  let owed = 0n,
    deposits = 0n,
    depositCount = 0,
    known = 0;
  const blockers = [];
  if (!expected.size) blockers.push(`${month} · No matching accounts`);
  for (const r of bills) {
    const { remaining, postings = [], coverage } = state.facts[r.id];
    const reviewed = r.values.Reviewed === 'true';
    let balance = 'Missing balance';
    if (r.deposit && r.values.Balance) {
      deposits += BigInt(r.values.Balance.replace('.', ''));
      depositCount++;
      known++;
      balance = `${r.values.Balance} deposit balance`;
    } else if (remaining != null) {
      owed += BigInt(remaining);
      known++;
      balance = format(BigInt(remaining)) + ' owed';
    }
    const reasons = [];
    if (r.deposit) reasons.push('Deposit balance is not card spending');
    else {
      if (!reviewed) reasons.push('Statement not reviewed');
      if (remaining == null) reasons.push('Missing balance');
      if (!['owner', 'issuer'].includes(coverage?.basis)) reasons.push(transactionStatus(coverage));
      if (!postings.some(p => p.status === 'Linked')) reasons.push('No linked purchases');
    }
    evidence.push({
      id: r.id,
      label: `${accountName(r)} · ${month} · ${balance}${!r.values.Balance ? '' : reviewed ? ' · Reviewed' : ' · Unreviewed'}${r.deposit ? '' : ' · ' + transactionStatus(coverage)}`
    });
    for (const entry of r.manual || []) {
      // Manual coverage is inherently partial, even on a reviewed statement.
      reasons.push('Manual entries are not source evidence');
      const amount = BigInt(entry.cents);
      const label = `${r.values.Account} · ${month} · Manual${entry.corrected ? ' · Corrected' : ''} · ${entry.date} · ${entry.merchant} · ${format(amount)}`;
      if (entry.category) included.push({ id: r.id, group: entry.category, amount, label });
      else gaps.push({ id: r.id, label: `Needs category · ${label}` });
    }
    for (const p of postings) {
      const amount = BigInt(p.cents);
      const label = `${accountName(r)} · ${p.date || month} · ${p.merchant} (${p.ref})${p.date ? ' · ' + format(amount) : ''}${coverage?.basis ? ' · ' + transactionStatus(coverage) : ''}`;
      if (p.status === 'Linked') {
        included.push({ id: r.id, group: p.category || 'Uncategorized', amount, label });
        if (!p.category) reasons.push(`Needs category · ${p.ref}`);
      } else {
        gaps.push({ id: r.id, label: `${p.status} · ${label}` });
        const reason = `${p.status} · ${p.ref}`;
        if (
          p.status !== 'Excluded' &&
          p.status !== 'Not a purchase' &&
          !coverage?.issues?.includes(reason)
        )
          reasons.push(reason);
      }
    }
    if (reasons.length)
      blockers.push(`${month} · ${r.values.Account} · ${[...new Set(reasons)].join('; ')}`);
  }
  for (const [key, name] of expected) {
    if (!bills.some(r => account(r) === key)) {
      const label = `${name} · ${month} · No statement`;
      evidence.push({ label });
      blockers.push(label);
    }
  }
  return {
    owed,
    deposits,
    depositCount,
    known,
    expected: expected.size,
    comparable: blockers.length === 0 && bills.length === expected.size && included.length > 0,
    blockers,
    evidence,
    included,
    gaps
  };
}

// A repeated description is not a subscription. Only an applied owner
// classification counts, and projections additionally require two complete
// account periods. Keep money in integer cents, including annualization.
export function recurringReport(state, { month, filter, increases, savings }) {
  const items = [];
  const gaps = [];
  let total = 0n;
  let counted = 0;
  let candidates = 0;
  const earlier = previous(month);
  const bills = (state.records || []).filter(
    r => !r.deposit && r.values.Period === month && (!filter || account(r) === filter)
  );
  for (const bill of bills) {
    const facts = state.facts[bill.id];
    const current = statementPeriod(state, month, account(bill));
    const prior = statementPeriod(state, earlier, account(bill));
    const comparable = current.comparable && prior.comparable;
    const confirmed = ref =>
      Object.hasOwn(facts.labels || {}, ref) &&
      facts.labels[ref].some(
        p => p.field === 'recurring' && p.effect === 'apply' && p.value === 'Subscription'
      );
    const pairs = state.candidates?.[bill.id] || [];
    const prefix = bill.values.Account;
    for (const p of facts.postings || []) {
      if (p.status !== 'Linked' || !confirmed(p.ref)) continue;
      total += BigInt(p.cents);
      counted++;
      if (!increases && !pairs.some(pair => pair.after.ref === p.ref))
        items.push({
          id: bill.id,
          ref: p.ref,
          label: `Confirmed subscription · ${prefix} · ${p.merchant} · $${format(BigInt(p.cents))} · ${p.date} (${p.ref})`
        });
    }
    for (const pair of pairs) {
      const { before, after } = pair;
      const delta = BigInt(after.cents) - BigInt(before.cents);
      if (increases && delta <= 0n) continue;
      const subscribed = confirmed(after.ref);
      if (!subscribed) candidates++;
      const kind = subscribed ? 'Confirmed subscription' : 'Candidate';
      const label = `${kind} · ${prefix} · ${pair.merchant} · $${format(BigInt(before.cents))} → $${format(BigInt(after.cents))}`;
      items.push(
        { id: bill.id, ref: after.ref, label: `${label} · ${after.date} (${after.ref})` },
        {
          id: pair.prior_id,
          ref: before.ref,
          label: `Earlier charge · ${pair.merchant} · ${before.date} (${before.ref})`
        }
      );
      if (!subscribed || !comparable) continue;
      if (delta !== 0n) {
        const magnitude = delta > 0n ? delta : -delta;
        const direction = delta > 0n ? 'increase' : 'decrease';
        items.push({
          label: `$${format(magnitude)} monthly ${direction} · Estimated annualized ${direction}: $${format(magnitude * 12n)} if the difference continues for 12 months. Not realized savings.`
        });
      }
      if (savings)
        items.push({
          label: `Estimated potential savings: $${format(12n * BigInt(after.cents))} only if all 12 future monthly charges at this price were avoided with no fees. Nothing has been cancelled.`
        });
    }
    if (!comparable) gaps.push(...current.blockers, ...prior.blockers);
  }
  const missing = statementPeriod(state, month, filter).evidence.filter(e => !e.id);
  const note = [
    counted
      ? `Known linked subscription spending · $${format(total)}`
      : 'No linked subscription spending established.',
    candidates
      ? 'Candidates are possible repeats. Not confirmed subscriptions.'
      : !items.length
        ? 'Insufficient evidence for a match or increase.'
        : '',
    'Compare one posted charge per merchant in adjacent reviewed months. Confirm via Teach a preference → Recurring expense → Apply automatically.',
    gaps.length || missing.length
      ? 'Incomplete coverage · estimates withheld for affected accounts.'
      : ''
  ]
    .filter(Boolean)
    .join(' ');
  return {
    title: `Recurring expenses${increases ? ' · increases' : ''} · ${month}`,
    note,
    items,
    coverageGaps: [...missing.map(e => e.label), ...gaps]
  };
}

export function groupRows(items) {
  const groups = new Map();
  let total = 0n;
  for (const item of items) {
    const group = groups.get(item.group) || { value: 0n, rows: [] };
    group.value += item.amount;
    total += item.amount;
    group.rows.push(item);
    groups.set(item.group, group);
  }
  return { groups, total };
}

export function collectionPeriod(
  rows,
  { month, date, group, measure, search, parents, checks = [] }
) {
  const items = [],
    gaps = [];
  for (const { id, values, source, parent } of rows) {
    const fields = Object.entries(values)
      .filter(([, v]) => v)
      .map(([name, v]) => `${name}: ${checks.includes(name) ? (v === 'true' ? 'Yes' : 'No') : v}`);
    const label = `${fields.join(' · ')} · ${source} · ${id.slice(0, 8)}`;
    if (!label.toLowerCase().includes(search)) continue;
    if (month && values[date] && !values[date].startsWith(month)) continue;
    if (
      (parent && !parents.has(parent)) ||
      (month && !values[date]) ||
      (measure && !values[measure])
    ) {
      gaps.push({ id, label: `Missing link, date or value · ${label}` });
      continue;
    }
    const key = group === '@parent' ? parents.get(parent) : group ? values[group] : source;
    items.push({
      id,
      label,
      group: key || 'Unassigned',
      amount: measure ? units(values[measure]) : 1n
    });
  }
  return { items, gaps };
}

export function reportControls(
  { el, field, row, note, button, details, input, select, selectRecord },
  state
) {
  function trace(target, items) {
    for (const { id, label } of items) {
      if (!id) target.append(note(label));
      else
        target.append(
          button(label, () => {
            if (selectRecord) return selectRecord(id);
            const record = [...document.querySelectorAll('article[data-decision]')].find(
              a => a.dataset.decision === id
            );
            if (!record) return;
            record.hidden = false;
            record.classList.remove('other-direction');
            record.tabIndex = -1;
            requestAnimationFrame(() => {
              record.focus();
              record.scrollIntoView({ block: 'center' });
            });
          })
        );
    }
  }
  function chart(target, items, scale, prior, month, blockers = []) {
    if (month && !prior && blockers.length) {
      const why = details(
        `No comparable prior month · ${blockers.length} ${blockers.length === 1 ? 'period' : 'periods'} to check`
      );
      for (const reason of blockers) why.append(note(reason));
      why.open = true;
      target.append(why);
    }
    if (!items.length) {
      target.append(note('No eligible records. Missing evidence is not zero.'));
      return;
    }
    const { groups, total } = groupRows(items);
    const max = Math.max(1, ...[...groups.values()].map(g => Math.abs(Number(g.value))));
    const old = prior && groupRows(prior);
    const title = el('h3', `Known total · ${format(total, scale)}`);
    target.append(title);
    if (old)
      target.append(
        note(
          `${previous(month)} · ${format(old.total, scale)} → ${month} · ${format(total, scale)} · Change ${format(total - old.total, scale)}`
        )
      );
    else if (month && !blockers.length)
      target.append(note('No comparable prior month. Check dates, coverage and review status.'));
    for (const [name, { value, rows }] of groups) {
      const before = old?.groups.get(name);
      const part = details(
        `${name} · ${format(value, scale)}${before ? ` · previously ${format(before.value, scale)}` : ''}`
      );
      const meter = el('meter');
      meter.setAttribute('aria-label', `${name} · magnitude`);
      meter.max = max;
      meter.value = Math.abs(Number(value));
      part.querySelector('summary').append(meter);
      if (old) {
        part.append(
          note(
            `Category change · ${format(value - (before?.value || 0n), scale)} · ${previous(month)} → ${month}`
          )
        );
        if (before) part.append(note(`Earlier transactions: see Sources · ${previous(month)}`));
      }
      trace(part, rows);
      target.append(part);
    }
    if (old) {
      for (const [name, before] of old.groups) {
        if (groups.has(name)) continue;
        const gone = details(
          `${name} · No current entries · Change ${format(-before.value, scale)}`
        );
        trace(gone, before.rows);
        target.append(gone);
      }
      const earlier = details(`Sources · ${previous(month)}`);
      trace(earlier, prior);
      target.append(earlier);
    }
  }
  function statements(selection, onSelect) {
    const panel = el('div', null, 'ledger-report');
    const rows = state.records || [];
    const accounts = knownAccounts(state);
    if (!accounts.size) return panel;
    const configured = state.setup?.accounts?.length;
    const current = localDay(new Date()).slice(0, 7);
    const period = input(selection.month || current, 'month');
    const source = select(
      [['', configured ? 'All accounts' : 'All recorded accounts'], ...accounts],
      accounts.has(selection.filter) ? selection.filter : ''
    );
    const latest = button('Latest available', () => {
      period.value = latestStatement(state, source.value);
      update();
    });
    const result = el('div');
    panel.append(
      row(field('Statement month', period), field('Account and source', source)),
      row(
        button('This month', () => {
          period.value = localDay(new Date()).slice(0, 7);
          update();
        }),
        latest
      ),
      result
    );
    const update = () => {
      const month = period.value;
      latest.disabled = !latestStatement(state, source.value);
      onSelect({ month, filter: source.value });
      if (!month) {
        result.replaceChildren(note('Choose a statement month.'));
        return;
      }
      const data = statementPeriod(state, month, source.value);
      const coverage = `${data.known} of ${data.expected} ${configured ? 'accounts' : 'recorded accounts'}`;
      const detail = details(`Statement sources · ${coverage}`);
      trace(detail, data.evidence);
      result.replaceChildren(
        ...(!state.active.deposits_only
          ? [
              el(
                'h3',
                `${month} · Known still owed · ${data.known > data.depositCount ? format(data.owed) : 'Unknown'}`
              )
            ]
          : []),
        ...(state.active.deposits_only || data.depositCount
          ? [
              el(
                'h3',
                `${month} · Deposit balances · ${data.depositCount ? format(data.deposits) : 'Unknown'}`
              )
            ]
          : []),
        note(
          `Statement balances · ${coverage}${data.known < data.expected ? ' · Incomplete' : ''}.${state.active.deposits_only ? '' : ' Posted payments only. Scheduled payments do not reduce this total.'}`
        ),
        detail
      );
      if (!state.active.deposits_only) {
        const recurring = recurringReport(state, { month, filter: source.value });
        const subscriptions = details(recurring.title);
        subscriptions.append(note(recurring.note));
        trace(subscriptions, recurring.items);
        for (const reason of recurring.coverageGaps) subscriptions.append(note(reason));
        result.append(subscriptions);
      }
      if (!state.active.transactions) return;
      if (!state.active.analysis) {
        result.append(
          note(
            state.categorized
              ? 'Categorized spending is ready. Open Still wanted on Overview to review your requested chart, or request one in Design this workspace.'
              : rows.length
                ? 'Choose Add manual transaction under a statement and enter a category, or categorize an existing transaction. Balances are not spending.'
                : 'Enter a statement first, then add a manual transaction with a category.'
          )
        );
        return;
      }
      const prior = statementPeriod(state, previous(month), source.value);
      result.append(
        el('h3', 'Spending by category'),
        note(
          'Categorized manual spending and linked postings, by statement month. Manual entries are not issuer evidence. No balances or payments. Changes require reviewed months with owner-confirmed or issuer-verified purchases for every selected account.'
        )
      );
      if (!data.comparable)
        result.append(
          note('Partial coverage · check missing or unreviewed statements, links and categories.')
        );
      chart(
        result,
        data.included,
        2,
        data.comparable && prior.comparable ? prior.included : null,
        month,
        [...data.blockers, ...prior.blockers]
      );
      if (data.gaps.length) {
        const gaps = details(`Outside spending totals · ${data.gaps.length}`);
        trace(gaps, data.gaps);
        result.append(gaps);
      }
    };
    period.onchange = source.onchange = update;
    update();
    return panel;
  }
  function grouped(d, rows, parents) {
    const panel = el('div', null, 'ledger-report');
    const names = kind => d.fields.filter(f => f.kind === kind).map(f => [f.name, f.name]);
    const date = names('date')[0]?.[0];
    const group = select(
      [
        ...names('text'),
        ...names('check'),
        ...(parents.size ? [['@parent', 'Linked record']] : []),
        ['', 'Source']
      ],
      d.fields.some(f => f.name === 'Category') ? 'Category' : undefined
    );
    const measure = select([['', 'Record count'], ...names('number')]);
    const period = select([
      ['', 'All dates'],
      ...months([
        localDay(new Date()).slice(0, 7),
        previous(localDay(new Date()).slice(0, 7)),
        ...rows.map(r => r.values[date]?.slice(0, 7))
      ]).map(m => [m, m])
    ]);
    const search = input('', 'search');
    const result = el('div');
    panel.append(
      el('h3', `${d.collection} · Grouped chart`),
      row(
        field('Group by', group),
        field('Measure', measure),
        ...(date ? [field(`Month · ${date}`, period)] : []),
        field('Filter chart', search)
      ),
      result
    );
    const update = () => {
      const month = period.value;
      const get = m =>
        collectionPeriod(rows, {
          date,
          month: m,
          group: group.value,
          measure: measure.value,
          search: search.value.toLowerCase(),
          parents,
          checks: names('check').map(([name]) => name)
        });
      const { items, gaps } = get(month);
      const prior = month && get(previous(month));
      result.replaceChildren(
        note(
          `${items.length} of ${rows.length} recorded entries · ${month || 'All dates'} · ${measure.value || 'Record count'}`
        )
      );
      chart(
        result,
        items,
        measure.value ? 4 : 0,
        prior && prior.items.length && !prior.gaps.length && !gaps.length ? prior.items : null,
        month
      );
      if (gaps.length) {
        const other = details(`Incomplete records · ${gaps.length}`);
        trace(other, gaps);
        result.append(other);
      }
    };
    group.onchange = measure.onchange = period.onchange = search.oninput = update;
    update();
    return panel;
  }
  return { grouped, statements, chart };
}
