// A private, disposable worksheet. Only the selected typed values are submitted
// for review. Never put source names, rows or mapping examples in shared UI.
const normalize = text => text.trim().toLowerCase().replace(/[_-]/g, ' ');
const aliases = {
  'Source ID': ['id', 'loan id', 'session id'],
  Reference: ['ref', 'transaction id', 'id'],
  Date: ['transaction date', 'purchase date'],
  Merchant: ['description', 'payee'],
  Period: ['statement month', 'cycle'],
  Balance: ['statement balance', 'new balance'],
  Minimum: ['minimum payment', 'minimum payment due'],
  Name: ['title', 'session']
};
export function suggestedMapping(sheet) {
  if (sheet.mapping) return sheet.mapping;
  const headers = sheet.headers.map(normalize);
  const mapping = new Map();
  const used = new Set();
  for (const exact of [true, false]) {
    for (const key of sheet.targets) {
      if (mapping.has(key)) continue;
      const choices = exact ? [normalize(key)] : Object.hasOwn(aliases, key) ? aliases[key] : [];
      const index = headers.findIndex((h, i) => !used.has(i) && choices.includes(h));
      if (index >= 0) {
        mapping.set(key, index);
        used.add(index);
      }
    }
  }
  return Object.fromEntries(mapping);
}

export function fileControls(ui, state, d, parents) {
  const { el, field, row, note, button, input, select, request, change } = ui;
  const pane = el('div', null, 'file-import');
  const collection = d.name || '';
  const accounts = d.statements ? state.setup?.accounts || [] : [];
  const choices = collection ? parents : accounts.map(a => [a.id, `${a.name} · ${a.kind}`]);
  const parent = select([['', 'Choose destination'], ...choices]);
  const picker = input('', 'file');
  picker.accept = d.statements ? '.pdf,.csv' : '.csv';
  const checkbox = () => input('', 'checkbox');
  function start() {
    picker.value = '';
    pane.replaceChildren(el('h3', 'Import from a file'));
    if (collection || accounts.length)
      pane.append(field(collection ? 'Link imported rows to' : 'Import into account', parent));
    pane.append(
      note(
        d.statements
          ? 'One statement per file. Labelled PDF (4 MiB) or UTF-8 CSV (256 KiB). Up to 250 purchases. Use YYYY-MM and YYYY-MM-DD dates. Files cannot confirm payments.'
          : 'UTF-8 CSV with headers · up to 250 rows, 256 KiB. Include a stable ID for repeat exports. Links need manual review.'
      ),
      note(
        'Only this file will be read locally. Review before saving. Ori does not keep the file.'
      ),
      row(field('Choose a local file', picker), button('Read for review', read))
    );
  }
  function show(...items) {
    pane.replaceChildren(...items);
    pane.scrollIntoView({ block: 'start' });
  }
  async function read() {
    const file = picker.files[0];
    if ((collection || accounts.length) && !parent.value)
      throw Error('Choose a destination first.');
    const mode = file?.name.split('.').at(-1).toUpperCase();
    if (
      !file ||
      !picker.accept.includes('.' + mode.toLowerCase()) ||
      !['PDF', 'CSV'].includes(mode) ||
      file.size > (mode === 'PDF' ? 4194304 : 262144)
    )
      throw Error('Choose a supported file within the size limit.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!pane.isConnected) return;
    let binary = '';
    for (let i = 0; i < bytes.length; i += 16384)
      binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
    const destination = { collection, parent: parent.value };
    const sheet = await request('read-file', {
      ...destination,
      mode,
      file: { data: btoa(binary) }
    });
    picker.value = '';
    const { origin, receipt, headers, targets, rows } = sheet;
    const account = accounts.find(a => a.id === destination.parent);
    const deposit = d.deposits_only || (account && account.kind !== 'Credit cards');
    const summary = d.statements
      ? d.fields
          .filter(
            f => f.name !== 'Reviewed' && !(deposit && ['Minimum', 'Due date'].includes(f.name))
          )
          .map(f => f.name)
      : [];
    const title = el(
      'h3',
      `${mode} → ${d.collection}${parent.value ? ' · ' + parent.selectedOptions[0].textContent : ''}`
    );
    const coverage = note(
      `${origin.partial ? 'Incomplete · ' : ''}${origin.coverage} · Verify every value. Unrecognized data is not imported.`
    );
    const cancel = button('Cancel import', start);
    const suggest = suggestedMapping(sheet);
    const pickers = new Map();
    const grid = el('div', null, 'grid');
    for (const key of targets) {
      if (deposit && !summary.includes(key)) continue;
      const box = select(
        [
          ['', 'Skip column'],
          ...headers.map((h, i) => [String(i), `${h} · ${rows[0][i].slice(0, 40) || '—'}`])
        ],
        String(suggest[key] ?? '')
      );
      pickers.set(key, box);
      grid.append(field(`Map ${key}`, box));
    }
    const remember = checkbox();
    function mapColumns() {
      show(
        title,
        coverage,
        el(
          'strong',
          sheet.mapping ? 'Saved mapping · verify again' : 'Match columns · first row shown'
        ),
        grid,
        field('Remember this column order in this Vault', remember),
        row(button('Review values', edit, true), cancel)
      );
    }
    function edit() {
      const mapping = Object.fromEntries(
        [...pickers].filter(([, v]) => v.value !== '').map(([k, v]) => [k, Number(v.value)])
      );
      const indexes = Object.values(mapping);
      if (!indexes.length || new Set(indexes).size !== indexes.length)
        throw Error('Map at least one column. Use each column only once.');
      const value = (cells, key) => cells[mapping[key]] || '';
      const form = el('div');
      const statement = new Map();
      if (d.statements) {
        const fields = el('div', null, 'grid');
        for (const k of summary) {
          const unique = new Set(rows.map(cells => value(cells, k)).filter(Boolean));
          if (unique.size > 1)
            throw Error(
              'Conflicting statement values. Check mapping or split the file by account and cycle.'
            );
          const observed = [...unique][0] || '';
          const box = input(observed);
          if (k === 'Account' && account) {
            box.value = account.name;
            box.readOnly = true;
            if (observed && observed !== account.name)
              form.append(
                el(
                  'strong',
                  `Check destination · file says ${observed}, saving to ${account.name}.`
                )
              );
          }
          fields.append(
            field(
              `${k}${!observed || observed.includes('?') ? ' · check missing or uncertain value' : ''}`,
              box
            )
          );
          statement.set(k, box);
        }
        form.append(
          fields,
          note(
            'Use a distinct nickname per account. Clear optional fields to omit them. Select purchases only, never payments or credits. Use a stable reference; without one, exact date, merchant and amount count as the same purchase.'
          )
        );
      }
      const selected = [];
      const fields = d.statements ? targets.filter(k => !summary.includes(k)) : targets;
      const list = el('div', null, 'file-rows');
      if (!deposit)
        rows.forEach((cells, i) => {
          if (d.statements && !fields.some(k => value(cells, k))) return;
          const include = checkbox();
          const controls = new Map();
          const line = el('div', null, 'grid');
          line.append(field(`Include row ${i + 1}`, include));
          for (const key of fields) {
            const raw = value(cells, key);
            let control = input(raw);
            if (d.statements && key === 'Status')
              control = select(
                [
                  ['', 'Check status'],
                  ['pending', 'Pending'],
                  ['posted', 'Posted']
                ],
                normalize(raw)
              );
            if (!d.statements && d.fields.find(f => f.name === key)?.kind === 'check') {
              const text = normalize(raw);
              control = select(
                [
                  ['', 'Check value'],
                  ['true', 'Yes'],
                  ['false', 'No']
                ],
                ['yes', 'true', '1', 'returned'].includes(text)
                  ? 'true'
                  : ['no', 'false', '0', 'outstanding'].includes(text)
                    ? 'false'
                    : ''
              );
            }
            controls.set(key, control);
            line.append(field(key, control));
          }
          if (controls.has('Reference')) {
            const saved = state.records?.find(
              r =>
                r.parent === destination.parent &&
                r.values.Period === statement.get('Period')?.value
            );
            const feed = saved?.evidence?.feed;
            const options = saved?.evidence?.charges?.filter(c => feed?.[c.ref]);
            if (options?.length) {
              const ref = controls.get('Reference');
              const original = ref.value;
              const choice = select([
                ['', 'Keep file reference'],
                ['distinct', 'Different purchase · keep separate'],
                ...options.map(c => [
                  c.ref,
                  `${c.date} · ${c.merchant} · $${(c.cents / 100).toFixed(2)} · ${c.ref}`
                ])
              ]);
              choice.onchange = () => {
                ref.value =
                  choice.value === 'distinct'
                    ? `distinct-${original || i + 1}`
                    : choice.value || original;
              };
              line.append(field('Match a Bridge purchase', choice));
            }
          }
          list.append(line);
          selected.push({ include, controls });
        });
      const values = controls =>
        Object.fromEntries([...controls].map(([k, box]) => [k, box.value.trim()]));
      if (selected.length) {
        const all = checkbox();
        all.onchange = () => selected.forEach(item => (item.include.checked = all.checked));
        form.append(field(`Select all ${selected.length} rows`, all), list);
      } else if (d.statements)
        form.append(note('No mapped purchases. Only statement fields will be reviewed.'));
      const actions = row(
        button(
          'Check selected information',
          async () => {
            const file = {
              origin,
              receipt,
              mapping,
              remember: remember.checked,
              statement: values(statement),
              rows: selected.filter(x => x.include.checked).map(x => values(x.controls))
            };
            if (!d.statements)
              for (const item of file.rows)
                for (const f of d.fields) if (f.kind === 'link') item[f.name] = '';
            const batch = { ...destination, file };
            const checked = await request('check-file', batch);
            const lines = el('div', null, 'file-rows');
            for (const text of checked.changes) lines.append(el('p', text));
            show(
              title,
              coverage,
              el('strong', 'Final review · nothing saved yet'),
              lines,
              row(
                button(
                  'Import selected',
                  () => change('save-file', { ...batch, review: checked.review }),
                  true
                ),
                button('Back to values', review),
                cancel
              )
            );
          },
          true
        ),
        button('Change mapping', mapColumns),
        cancel
      );
      function review() {
        show(title, coverage, form, actions);
      }
      review();
    }
    mapColumns();
  }
  start();
  return pane;
}
