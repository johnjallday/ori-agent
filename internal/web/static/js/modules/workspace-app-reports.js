// Trusted private document only. No queries, templates, expressions or actions
// supplied by the designer. Use integer units through aggregation and display.
function format(value, scale = 2) {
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
function previous(month) {
  if (!month) return '';
  const [y, m] = month.split('-').map(Number);
  return `${String(m === 1 ? y - 1 : y).padStart(4, '0')}-${String(m === 1 ? 12 : m - 1).padStart(2, '0')}`;
}
const account = r => JSON.stringify([r.source, r.values.Account]);
const accountName = r => `${r.values.Account} · ${r.source}`;
const months = dates => [...new Set(dates.filter(Boolean))].sort().reverse();

export function statementPeriod(state, month, source = '') {
  const rows = (state.records || []).filter(r => !source || source === account(r));
  const expected = new Set(rows.map(account));
  const bills = rows.filter(r => r.values.Period === month);
  const included = [],
    gaps = [],
    evidence = [];
  let owed = 0n,
    deposits = 0n,
    depositCount = 0,
    known = 0;
  let comparable = bills.length > 0 && bills.length === expected.size;
  for (const r of bills) {
    const { remaining, postings = [] } = state.facts[r.id];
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
    evidence.push({
      id: r.id,
      label: `${accountName(r)} · ${month} · ${balance} · ${reviewed ? 'Reviewed' : 'Unreviewed'}`
    });
    if (!reviewed || remaining == null || !postings.some(p => p.status === 'Linked'))
      comparable = false;
    for (const p of postings) {
      const amount = BigInt(p.cents);
      const label = `${accountName(r)} · ${p.date || month} · ${p.merchant} (${p.ref})${p.date ? ' · ' + format(amount) : ''}`;
      if (p.status === 'Linked') {
        included.push({ id: r.id, group: p.category || 'Uncategorized', amount, label });
        if (!p.category) comparable = false;
      } else {
        gaps.push({ id: r.id, label: `${p.status} · ${label}` });
        if (p.status !== 'Excluded') comparable = false;
      }
    }
  }
  for (const key of expected) {
    if (!bills.some(r => account(r) === key)) {
      const [issuer, name] = JSON.parse(key);
      evidence.push({ label: `${name} · ${issuer} · ${month} · No statement` });
    }
  }
  return {
    owed,
    deposits,
    depositCount,
    known,
    expected: expected.size,
    comparable,
    evidence,
    included,
    gaps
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

export function reportControls({ el, field, row, note, button, details, input, select }, state) {
  function trace(target, items) {
    for (const { id, label } of items) {
      if (!id) target.append(note(label));
      else
        target.append(
          button(label, () => {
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
  function chart(target, items, scale, prior, month) {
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
    else if (month)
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
      trace(part, rows);
      target.append(part);
    }
    if (old) {
      const earlier = details(`Sources · ${previous(month)}`);
      trace(earlier, prior);
      target.append(earlier);
    }
  }
  function statements() {
    const panel = el('div', null, 'ledger-report');
    const rows = state.records || [];
    if (!rows.length) return panel;
    const accounts = new Map(rows.map(r => [account(r), accountName(r)]));
    const period = select(months(rows.map(r => r.values.Period)).map(m => [m, m]));
    const source = select([['', 'All recorded accounts'], ...accounts]);
    const result = el('div');
    panel.append(
      row(field('Statement month', period), field('Account and source', source)),
      result
    );
    const update = () => {
      const month = period.value;
      const data = statementPeriod(state, month, source.value);
      const coverage = `${data.known} of ${data.expected} recorded accounts`;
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
          `${data.known} statements with balances · ${coverage}${data.known < data.expected ? ' · Incomplete' : ''}.${state.active.deposits_only ? '' : ' Posted payments only. Scheduled payments do not reduce this total.'}`
        ),
        detail
      );
      if (!state.active.transactions) return;
      if (!state.active.analysis) {
        result.append(
          note(
            'Link and categorize posted transactions below. Then review a category spending chart with your assistant.'
          )
        );
        return;
      }
      const prior = statementPeriod(state, previous(month), source.value);
      result.append(
        el('h3', 'Spending by category'),
        note(
          'Linked postings only, by statement month. Not balances or payments. Compare adjacent reviewed months for the same accounts with all observed postings resolved and categorized.'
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
        month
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
      ...months(rows.map(r => r.values[date]?.slice(0, 7))).map(m => [m, m])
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
  return { grouped, statements };
}
