// This module runs only in the unlocked records document. No progress,
// nicknames or field choices are sent to the parent or saved in the browser.
const kinds = new Map([
  ['Credit cards', 'credit card'],
  ['Checking accounts', 'checking account'],
  ['Savings accounts', 'savings account'],
  ['Bank accounts', 'bank account']
]);

export function accountProgress({ scope = [], accounts = [], skipped }) {
  const targets = scope
    .filter(item => kinds.has(item.name))
    .map(item => ({
      ...item,
      saved: accounts.filter(a => a.kind === item.name).length
    }));
  const goal = targets.reduce((n, t) => n + (t.count || 0), 0);
  const done = targets.reduce((n, t) => n + Math.min(t.saved, t.count || 0), 0);
  const required = targets.find(t => t.count > t.saved);
  const optional = targets.find(t => !t.count && !t.saved);
  const next = required || (!skipped && optional);
  return { targets, goal, done, next, complete: targets.length > 0 && !next };
}

export function setupPanel(ui, state) {
  const { el, field, row, note, button, details, input, select, change, entry, edit } = ui;
  const { setup: plan, active, records = [] } = state;
  const panel = el('section', null, 'setup');
  const update = (mode, data) => change('setup', { mode, ...data });
  const progress = accountProgress(plan);
  const focused = plan.skipped || Boolean(plan.focus);
  const complete = active.statements ? progress.complete : Boolean(records.length);
  const title = plan.paused
    ? 'Setup paused'
    : complete
      ? 'Setup complete'
      : 'Set up your workspace';
  const label = active.statements
    ? progress.goal
      ? `${progress.done} of ${progress.goal} configured`
      : `${plan.accounts?.length || 0} configured · No target set`
    : `${complete ? 2 : Number(focused)} of 2 steps`;
  const heading = row(el('h3', title), el('strong', label));
  panel.append(heading);
  const goal = active.statements ? progress.goal : 2;
  if (goal) {
    const bar = el('progress');
    bar.max = goal;
    bar.value = active.statements ? progress.done : complete ? 2 : Number(focused);
    bar.setAttribute('aria-label', label);
    panel.append(bar);
  }
  if (plan.paused) {
    panel.append(button('Resume setup', () => update('resume'), true));
    return panel;
  }
  const context = [plan.timing, ...(plan.priorities || [])].filter(Boolean);
  if (context.length) panel.append(note(context.join(' · ')));
  const actions = row();
  const more = details('Revise plan');
  if (active.statements) {
    const { targets, next } = progress;
    const configure = (kind, account) => {
      const name = input(account?.name);
      name.maxLength = 80;
      const editor = el('div');
      editor.append(
        el('h3', `${account ? 'Edit' : 'Configure'} ${kinds.get(kind)}`),
        field('Account nickname', name),
        note('Use a label, not a number or sign-in. This does not connect an account.'),
        row(
          button(
            'Save account',
            () =>
              update('account', {
                id: account?.id,
                selected: kind,
                values: { name: name.value }
              }),
            true
          ),
          button('Cancel', () => editor.remove())
        )
      );
      panel.querySelector('.setup-editor')?.remove();
      editor.className = 'setup-editor';
      heading.after(editor);
      requestAnimationFrame(() => name.focus());
    };
    for (const item of plan.scope || []) {
      if (!kinds.has(item.name))
        panel.append(note(`${item.name} · Not available as an account. Not counted in setup.`));
    }
    if (next) {
      actions.append(button(`Configure ${kinds.get(next.name)}`, () => configure(next.name), true));
      if (!next.count) actions.append(button('Skip optional accounts', () => update('skip')));
    } else if (!targets.length) {
      actions.append(
        button('Choose account types', () => {
          more.open = true;
        })
      );
    } else if (!records.length && !active.hide_entry) {
      actions.append(button('Enter first statement', () => edit(), true));
    }
    const list = details('Manage accounts');
    for (const { name, count, saved } of targets) {
      list.append(
        row(
          el('strong', `${name} · ${saved}${count ? ` / ${count}` : ''}`),
          button(`Add ${kinds.get(name)}`, () => configure(name))
        )
      );
    }
    for (const account of plan.accounts || []) {
      list.append(
        row(
          el('span', `${account.name} · ${account.kind}`),
          button(`Edit ${account.name}`, () => configure(account.kind, account))
        )
      );
    }
    panel.append(note('Setup counts nicknames only. Statement coverage is separate.'), actions);
    if (targets.length || plan.accounts?.length) panel.append(list);
    more.append(
      note('Choose types and optional targets (1–99). Changes keep all accounts and records.')
    );
    const choices = [];
    for (const name of kinds.keys()) {
      if (active.deposits_only && name === 'Credit cards') continue;
      const target = targets.find(t => t.name === name);
      const check = input('', 'checkbox');
      check.checked = Boolean(target);
      const count = input(target?.count || '', 'number');
      count.min = 1;
      count.max = 99;
      count.disabled = !target;
      check.onchange = () => {
        count.disabled = !check.checked;
      };
      more.append(row(field(name, check), field(`${name} target`, count)));
      choices.push({ name, check, count });
    }
    more.append(
      button('Save plan', () => {
        const answers = [];
        for (const { name, check, count } of choices) {
          if (!check.checked) continue;
          if (!count.reportValidity()) return;
          answers.push({ name, count: Number(count.value) });
        }
        return update('plan', { answers });
      })
    );
  } else {
    const focus = select(
      active.fields.map(f => [f.name, f.name]),
      plan.focus || active.fields.find(f => plan.priorities?.includes(f.name))?.name
    );
    const picker = row(
      field('First field to focus on', focus),
      button('Use this focus', () => update('focus', { selected: focus.value }), true)
    );
    panel.append(
      note(
        `${active.collection} · ${plan.focus ? `Focus: ${plan.focus}` : complete ? 'First entry saved.' : focused ? 'Ready for your first entry.' : 'Choose a field to start with or skip directly to your first entry.'}`
      )
    );
    if (complete || focused) {
      more.append(picker);
      if (!complete && !active.hide_entry)
        actions.append(button(`Start here · ${entry}`, () => edit(), true));
    } else {
      panel.append(picker);
      actions.append(button('Skip optional focus', () => update('skip')));
    }
    panel.append(actions);
  }
  if (!complete) actions.append(button('Finish later', () => update('pause')));
  if (more.childElementCount > 1) panel.append(more);
  return panel;
}
