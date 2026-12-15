// This renderer receives a projection, never a workspace, model or command
// dispatcher. The draft passes invented rows and the app passes local values.
function text(tag, value) {
  const n = document.createElement(tag);
  n.textContent = value;
  return n;
}
function amount(value, money) {
  if (!money) return String(value);
  const digits = String(value).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
export function dateWindow(rows, start, days) {
  const first = Date.parse(start);
  const end = first + days * 86400000;
  const byDate = new Map();
  let missing = 0,
    overdue = 0,
    total = 0n;
  for (const r of rows) {
    if (r.value === 0) continue;
    const date = Date.parse(r.date);
    if (!Number.isFinite(date) || r.value == null) {
      missing++;
      continue;
    }
    if (date < first) {
      overdue++;
      continue;
    }
    if (date >= end) continue;
    const group = byDate.get(r.date) || { rows: [], total: 0n };
    group.rows.push(r);
    group.total += BigInt(r.value);
    total += BigInt(r.value);
    byDate.set(r.date, group);
  }
  return { byDate, missing, overdue, total };
}
export function windowDescription(c) {
  const source =
    c.metric === 'remaining'
      ? 'Account, period, due date, balance and posted payments. Scheduled payments and review status do not reduce debt.'
      : `Record label and ${c.date}. Counts all dated entries, regardless of completion.`;
  return `${c.days}-day ${c.view} with expandable daily totals. Reads ${source} Missing inputs are flagged, not counted. Local only; no new access or actions.`;
}
export function windowView(c, rows, example = false) {
  const money = c.metric === 'remaining';
  const panel = text('div', '');
  panel.className = 'ledger-report design-window';
  const today = new Date();
  const start = document.createElement('input');
  start.type = 'date';
  start.value = example
    ? '2030-06-01'
    : `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const label = text('label', 'Starting on');
  label.append(start);
  const result = text('div', '');
  panel.append(
    text('h3', money ? 'Upcoming payments' : 'Upcoming dates'),
    text('small', windowDescription(c)),
    label,
    result
  );
  const render = () => {
    result.replaceChildren();
    if (!start.value) {
      result.append(text('p', 'Choose a start date.'));
      return;
    }
    const { byDate, missing, overdue, total } = dateWindow(rows, start.value, c.days);
    result.append(
      text(
        'p',
        `${byDate.size ? 'Known in window · ' + amount(total, money) : 'No known entries in this window'} · ${missing} incomplete · ${overdue} earlier`
      )
    );
    for (const date of [...byDate.keys()].sort()) {
      const group = byDate.get(date);
      const part = text('details', '');
      const heading = text('summary', `${date} · ${amount(group.total, money)}`);
      if (c.view === 'chart') {
        const bar = document.createElement('meter');
        bar.max = Number(total);
        bar.value = Number(group.total);
        bar.setAttribute('aria-label', date);
        heading.append(bar);
      }
      part.append(heading);
      for (const r of group.rows) part.append(text('p', `${r.label} · ${amount(r.value, money)}`));
      result.append(part);
    }
  };
  start.oninput = render;
  render();
  return panel;
}
export function exampleWindow(c) {
  return windowView(
    c,
    [
      { date: '2030-06-01', label: 'Example A', value: c.metric === 'remaining' ? 12000 : 1 },
      { date: '2030-06-04', label: 'Example B', value: c.metric === 'remaining' ? 8000 : 1 },
      { date: '', label: 'Example C', value: null }
    ],
    true
  );
}
