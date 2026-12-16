// Trusted private document only. The server resolves exact matches and
// precedence; neither a question nor a design proposal can create a rule.
const fields = {
  merchant: 'Merchant alias',
  category: 'Category',
  recurring: 'Recurring expense',
  classification: 'Classification'
};
export function describeRule(state, p) {
  const scope = p.record
    ? `Only ${p.ref || p.record.slice(0, 8)}`
    : p.account
      ? state.reminder_accounts?.[p.account] || 'Unavailable account'
      : `Workspace · ${p.collection || 'all cards'}`;
  return `${scope} · “${p.match}” · ${p.paused ? 'Paused · ' : ''}${p.effect === 'apply' ? 'Apply' : 'Suggest'} ${fields[p.field]}: ${p.value}`;
}

// Project labels only in the private read view. Editors and imports keep
// the original field value, so pausing a rule removes the default at once.
export function classifiedRows(state, rows) {
  return rows.map(r => {
    const p = state.labels?.[r.id];
    if (p?.effect !== 'apply' || r.values.Category) return r;
    const field = Object.hasOwn(r.values, 'Category') ? 'Category' : 'Classification';
    if (r.values[field]) return r;
    return { ...r, values: { ...r.values, [field]: p.value } };
  });
}

export function revealPrivate(target, report) {
  if (!target) return;
  for (let node = target; node; node = node.parentElement) {
    if (node.tagName === 'DETAILS') node.open = true;
    node.hidden = false;
    node.classList.remove('other-direction');
  }
  target.tabIndex = -1;
  requestAnimationFrame(() => {
    target.focus({ preventScroll: true });
    // The records iframe can be taller than the phone viewport. Align its
    // top as well without passing any selection or record data to the host.
    target.scrollIntoView({ block: report ? 'start' : 'center' });
    report?.('reveal');
  });
}

export function revealSource({ id, ref }, report) {
  const record = [...document.querySelectorAll('article[data-decision]')].find(
    n => n.dataset.decision === id
  );
  if (!record) return;
  const entry = ref && [...record.querySelectorAll('[data-ref]')].find(n => n.dataset.ref === ref);
  revealPrivate(entry || record, report);
}

export function findingControls(ui, state) {
  const { el, note, button, row, details } = ui;
  const findings = state.findings || [];
  const pane = details(`Activity review · ${findings.filter(f => !f.status).length} open`);
  pane.id = 'activity-review';
  pane.append(
    note(
      'Signals to check, not proof of wrongdoing. Open a source to correct its details. Acknowledging or dismissing never changes a record.'
    )
  );
  const records = new Map(
    [...(state.records || []), ...Object.values(state.children || {}).flat()].map(r => [r.id, r])
  );
  const name = id => {
    const r = records.get(id);
    return r?.evidence
      ? `${r.values.Account} · ${r.values.Period}`
      : r?.values.Name || r?.values.Title || id.slice(0, 8);
  };
  const history = details('Previous decisions');
  for (const f of findings) {
    const entry = details(`${f.kind} · ${name(f.sources[0].id)} · ${f.status || 'Open'}`);
    entry.dataset.finding = f.id;
    if (state.decision_links?.[f.id]) entry.dataset.decision = state.decision_links[f.id];
    entry.append(el('p', f.why));
    const decide = async status => {
      const snapshot = { mode: 'finding', id: f.id, values: { status } };
      const { review } = await ui.request('check-record', snapshot);
      if (entry.isConnected) await ui.change('confirm-record', { ...snapshot, review });
    };
    for (const source of f.sources)
      entry.append(
        row(button(`${name(source.id)} · ${source.label}`, () => revealSource(source, ui.report)))
      );
    if (f.status) {
      entry.append(button('Reopen decision', () => decide('open')));
      history.append(entry);
    } else {
      entry.append(
        row(
          button('Acknowledge', () => decide('acknowledged')),
          button('Dismiss finding', () => decide('dismissed'))
        )
      );
      pane.append(entry);
    }
  }
  for (const [id, reason] of Object.entries(state.history_gaps || {}))
    pane.append(note(`${name(id)} · ${reason}`));
  if (!findings.length) pane.append(note('No signals from the available evidence.'));
  if (history.childElementCount > 1) pane.append(history);
  return pane;
}

export function preferenceControls(ui, state) {
  const { el, note, row, field, button, input, select, details } = ui;
  async function save(id, values, collection) {
    const snapshot = { mode: 'preference', id, collection, values };
    const { review } = await ui.request('check-record', snapshot);
    await ui.change('confirm-record', { ...snapshot, review });
  }
  const effectSelect = value =>
    select(
      [
        ['suggest', 'Suggest only'],
        ['apply', 'Apply automatically']
      ],
      value
    );
  function valueInput(kind, value) {
    if (kind === 'recurring')
      return select(
        [
          ['Subscription', 'Subscription'],
          ['Not recurring', 'Not recurring']
        ],
        value
      );
    const box = input(value);
    box.maxLength = 80;
    return box;
  }
  function teach(r, charge, collection) {
    const name = collection ? 'Name' : state.active.fields.find(f => f.kind === 'text')?.name;
    const match = charge ? charge.merchant : r.values[name];
    if (!match) return note('Add a name to teach an exact match.');
    const pane = details(charge ? 'Teach a preference' : 'Classify similar entries');
    const kind = select(
      (charge ? ['category', 'recurring', 'merchant'] : ['classification']).map(k => [k, fields[k]])
    );
    // Do not include option text (e.g. Category) in the control name.
    kind.setAttribute('aria-label', 'Preference type');
    const scope = select([
      ...(charge ? [['account', `Only ${r.values.Account}`]] : []),
      ['once', 'This entry only'],
      ['workspace', `Workspace · ${collection || (charge ? 'all cards' : state.active.collection)}`]
    ]);
    const effect = effectSelect();
    let value;
    const editor = el('div');
    const preview = note('');
    function update() {
      const once = scope.value === 'once';
      effect.disabled = once;
      if (once) effect.value = 'apply';
      preview.textContent = `${once ? 'Only this entry' : `Exact match for “${match}” · ${scope.selectedOptions[0].textContent}`} · ${effect.selectedOptions[0].textContent}. Explicit corrections win.${charge ? ' Never links a posting or confirms coverage.' : ''}`;
    }
    kind.onchange = () => {
      value = valueInput(kind.value);
      editor.replaceChildren(field('Preferred value', value));
      const single = scope.querySelector('option[value=once]');
      single.disabled = kind.value === 'merchant';
      if (single.disabled && scope.value === 'once') scope.value = 'account';
      update();
    };
    effect.onchange = scope.onchange = update;
    kind.onchange();
    pane.append(
      row(field('Preference type', kind), editor),
      row(field('Match scope', scope), field('Behavior', effect)),
      preview,
      button(
        'Save preference',
        () =>
          save(
            r.id,
            {
              operation: 'remember',
              field: kind.value,
              scope: scope.value,
              effect: effect.value,
              ref: charge?.ref || '',
              value: value.value
            },
            collection
          ),
        true
      )
    );
    return pane;
  }
  function panel() {
    const pane = details(`Private preferences · ${state.rules?.length || 0}`);
    pane.id = 'private-preferences';
    pane.append(
      note(
        'Teach an exact match from an entry. One-time corrections come first, then account rules, then workspace rules. Suggestions never change a value.'
      )
    );
    for (const p of state.rules || []) {
      const entry = details(describeRule(state, p));
      const value = valueInput(p.field, p.value);
      const effect = effectSelect(p.effect);
      effect.disabled = !!p.record;
      entry.append(
        row(field('Preferred value', value), field('Behavior', effect)),
        row(
          button('Update preference', () =>
            save(p.id, { operation: 'edit', value: value.value, effect: effect.value })
          ),
          button(p.paused ? 'Resume preference' : 'Pause preference', () =>
            save(p.id, { operation: p.paused ? 'resume' : 'pause' })
          ),
          button('Forget preference', () => save(p.id, { operation: 'forget' }))
        )
      );
      pane.append(entry);
    }
    if (state.reminder_accounts) {
      pane.append(
        el('h3', 'Personal HQ reminders'),
        note('Only when the reminder routine runs. Muting does not resolve a decision.')
      );
      for (const [id, name] of Object.entries(state.reminder_accounts)) {
        const muted = state.muted?.[id];
        pane.append(
          row(
            el('strong', name),
            button(muted ? 'Unmute reminders' : 'Mute reminders', () =>
              save(id, { operation: muted ? 'unmute' : 'mute' })
            )
          )
        );
      }
    }
    return pane;
  }
  return { teach, panel };
}
