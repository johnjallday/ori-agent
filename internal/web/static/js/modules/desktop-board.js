// The desk is a view over Files, not a new filesystem. A displayed name in
// history or a missing member is never used to reconstruct a selection.
export function deskSections(view) {
  const groups = (view.work || []).map(group => ({
    ...group,
    rows: view.rows.filter(row => row.work_id === group.id)
  }));
  const previous = Date.parse(view.last_visit);
  return {
    active: groups.filter(group => !group.finished),
    finished: groups.filter(group => group.finished),
    kept: view.rows.filter(row => row.kept),
    loose: view.rows.filter(row => !row.folder && !row.kept && !row.work_id),
    changed: view.rows.filter(row => !row.folder && Date.parse(row.modified) > previous).length
  };
}

export const itemsOf = rows => rows.map(({ name, selection }) => ({ path: name, selection }));

export function paintBoard({
  view,
  panel,
  actions,
  add,
  button,
  reset,
  summary,
  apply,
  confirm,
  captures,
  linkTo,
  choosePlace
}) {
  const { active, finished, kept, loose, changed } = deskSections(view);
  const back = () => summary();
  const decide = (action, rows = [], extra = {}) =>
    apply({ action, revision: view.revision, items: itemsOf(rows), ...extra });
  const insight = view.insight;
  if (view.last_visit) {
    const previous = new Date(view.last_visit).toLocaleString(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short'
    });
    add(panel, 'div', `Last visit · ${previous} · ${changed} files changed since`, 'desktop-note');
  }
  if (insight?.members?.length) {
    const note = add(panel, 'div', null, 'desk-idea');
    add(note, 'h3', insight.observation);
    const controls = add(note, 'div', null, 'desk-tools');
    button(
      controls,
      'Review group',
      () => edit(null, insight.members, insight.name),
      'desktop-primary'
    );
    button(controls, 'Leave separate', () => decide('dismiss'));
  } else if (insight?.observation && !active.length && !finished.length && loose.length) {
    add(panel, 'p', insight.observation);
  }
  const lanes = add(panel, 'div', null, 'desk-lanes');
  for (const [label, groups] of [
    ['Working on', active],
    ['Keeping visible', kept],
    ['Ready to put away', finished]
  ]) {
    const lane = add(lanes, 'div');
    add(lane, 'h3', label);
    if (!groups.length)
      add(
        lane,
        'p',
        label === 'Working on'
          ? 'Group related files below.'
          : label === 'Keeping visible'
            ? 'Pin a reminder here.'
            : 'Finish a group to review it here.',
        'desktop-note'
      );
    for (const group of groups) {
      if (group.kept) {
        button(lane, group.name, () => keptItem(group));
      } else {
        button(lane, group.title, () => detail(group));
        add(
          lane,
          'div',
          `${group.rows.length} files${group.missing?.length ? ` · ${group.missing.length} unavailable` : ''}`,
          'desktop-note'
        );
      }
    }
  }
  const tools = add(panel, 'div', null, 'desk-tools');
  if (loose.length) button(tools, `Ungrouped files (${loose.length})`, () => edit(null, [], ''));
  const shots = view.rows.filter(row => row.capture);
  if (shots.length) button(tools, `Screenshots (${shots.length})`, captures);
  if (view.shortcuts?.length)
    button(tools, `Shortcuts (${view.shortcuts.length})`, () => {
      reset();
      add(panel, 'h3', 'Shortcuts');
      for (const { id, target, names, missing } of view.shortcuts) {
        const line = add(panel, 'div', null, 'desktop-count');
        const info = add(line, 'div');
        if (target) {
          const a = add(info, 'a', target.label);
          a.href = `/workspaces/${encodeURIComponent(target.slug)}${target.ticket ? `?ticket=${encodeURIComponent(target.ticket)}` : ''}`;
        } else add(info, 'b', 'Shortcut unavailable');
        for (const name of names || []) add(info, 'div', name);
        if (missing)
          add(info, 'p', `${missing} originals moved, missing or replaced.`, 'desktop-note');
        button(line, 'Remove shortcut', () => decide('unlink', [], { work_id: id }));
      }
      button(actions, 'Back', back);
    });
  if (view.preference) button(tools, 'Cleanup preferences', preferences);
  if (view.history?.length)
    button(tools, 'Decision history', () => {
      reset();
      add(panel, 'h3', 'Decision history');
      for (const event of view.history) {
        const line = add(panel, 'div', event.text, 'desktop-count');
        add(line, 'time', new Date(event.at).toLocaleString(), 'desktop-note');
        if (event.outcomes?.length) {
          const list = add(panel, 'ul');
          for (const row of event.outcomes)
            add(list, 'li', `${row.name} · ${row.result}${row.message ? ` · ${row.message}` : ''}`);
        }
      }
      button(actions, 'Back', back);
    });

  function preferences() {
    reset();
    add(panel, 'h3', 'When should I suggest screenshots?');
    const pref = view.preference;
    if (pref.unavailable) {
      add(
        panel,
        'p',
        'I couldn’t verify the preference in Memory. Screenshot cleanup is paused. Check Memory for conflicts or missing access.'
      );
    } else {
      add(
        panel,
        'p',
        `${pref.saved ? 'Saved in workspace Memory' : 'Default'} · ${pref.days} days since the last change. This only affects suggestions. No monitoring, rules or automatic moves.`
      );
      const label = add(panel, 'label', 'Wait before suggesting cleanup: ', 'desk-tools');
      const select = add(label, 'select');
      for (const days of [7, 30]) {
        const option = add(select, 'option', `${days} days`);
        option.value = String(days);
      }
      select.value = String(pref.days);
      const save = button(
        actions,
        'Save in Memory',
        () => decide('preference', [], { days: Number(select.value) }),
        'desktop-primary'
      );
      select.onchange = () => {
        save.disabled = pref.saved && Number(select.value) === pref.days;
      };
      select.onchange();
      if (pref.saved) button(actions, 'Forget preference', () => decide('forget'));
    }
    button(actions, 'Cancel', back);
  }

  function reminder(rows, cancel) {
    reset();
    add(panel, 'h3', 'Create a reminder ticket?');
    add(
      panel,
      'p',
      'Add these names to one backlog ticket in this workspace. No attachment, access change or automatic run.'
    );
    const list = add(panel, 'ul');
    for (const row of rows) add(list, 'li', row.name);
    button(actions, 'Create reminder ticket', () => decide('reminder', rows), 'desktop-primary');
    button(actions, 'Cancel', cancel);
  }
  function keptItem(row) {
    reset();
    add(panel, 'h3', row.name);
    add(panel, 'p', 'Kept out of cleanup. No reminder ticket is created unless you choose one.');
    if (row.selection) {
      if (!row.folder) button(actions, 'Add reminder…', () => reminder([row], () => keptItem(row)));
      button(actions, 'Stop keeping', () => confirm('unkeep', [row], () => keptItem(row)));
    }
    button(actions, 'Back', back);
  }
  function detail(group) {
    reset();
    add(panel, 'h3', group.title);
    const rows = group.rows;
    const again = () => detail(group);
    add(
      panel,
      'p',
      group.finished
        ? 'Finished in Ori. Leave these files here or review where to put them.'
        : 'These files stay out of cleanup. Finishing changes only Ori.'
    );
    for (const row of rows) add(panel, 'div', row.name, 'desktop-count');
    for (const name of group.missing || [])
      add(panel, 'p', `${name} · Original unavailable, moved or replaced.`, 'desktop-note');
    const change = action => decide(action, [], { work_id: group.id });
    if (rows.length) {
      if (group.finished) {
        if (view.writable)
          button(actions, 'Move to…', () => choosePlace(rows, again), 'desktop-primary');
        button(actions, 'Resume work', () => change('resume'));
        button(actions, 'Link to…', () => linkTo(rows, again));
      } else button(actions, 'Mark finished', () => change('finish'), 'desktop-primary');
      button(actions, 'Add reminder…', () => reminder(rows, again));
    }
    button(actions, 'Edit group', () =>
      edit(
        group,
        rows.map(row => row.name),
        group.title
      )
    );
    button(actions, 'Dissolve group', () => change('dissolve'));
    button(actions, 'Back', back);
  }
  function edit(group, initial, title) {
    reset();
    add(panel, 'h3', group ? 'Edit group' : initial.length ? 'Review group' : 'Ungrouped files');
    add(
      panel,
      'p',
      'Only checked files join the group. Their names and locations on Desktop won’t change.'
    );
    if (group?.missing?.length)
      add(panel, 'p', 'Saving also removes unavailable originals from this group.');
    const name = add(panel, 'input', null, 'desk-name');
    name.type = 'text';
    name.maxLength = 80;
    name.value = title;
    name.placeholder = 'Name this group';
    name.setAttribute('aria-label', 'Group name');
    const choices = [...(group?.rows || []), ...loose];
    const chosen = new Set(choices.filter(row => initial.includes(row.name)));
    const cancel = () => (group ? detail(group) : back());
    const save = button(
      actions,
      'Save group',
      () => decide('group', [...chosen], { title: name.value.trim(), work_id: group?.id }),
      'desktop-primary'
    );
    const pin =
      !group && button(actions, 'Keep visible', () => confirm('keep', [...chosen], cancel));
    const count = add(actions, 'span');
    const update = () => {
      count.textContent = chosen.size > 200 ? 'Select up to 200 files' : `${chosen.size} selected`;
      save.disabled = !chosen.size || chosen.size > 200 || !name.value.trim();
      if (pin) pin.disabled = !chosen.size || chosen.size > 200;
    };
    name.oninput = update;
    for (const row of choices) {
      const line = add(panel, 'label', null, 'desktop-row');
      const check = add(line, 'input');
      check.type = 'checkbox';
      check.disabled = !row.selection;
      check.checked = chosen.has(row);
      check.onchange = () => {
        if (check.checked) chosen.add(row);
        else chosen.delete(row);
        update();
      };
      add(line, 'bdi', row.name);
    }
    update();
    button(actions, 'Cancel', cancel);
  }

  // Re-resolve a request from chat against the freshly opened workbench.
  // Only navigate. The workbench still owns all selection and consent.
  return target => {
    const group = active.find(g => g.id === target.group && target.group);
    const pin = kept.find(r => r.name === target.kept && target.kept);
    if (group) detail(group);
    else if (pin) keptItem(pin);
    else if (target.captures && shots.length) captures();
    else if (
      target.members?.length &&
      insight?.members?.length === target.members.length &&
      target.members.every((n, i) => n === insight.members[i])
    )
      edit(null, insight.members, insight.name);
    else return false;
    return true;
  };
}
