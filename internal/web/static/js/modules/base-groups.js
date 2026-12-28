import { node, button } from './personal-vault.js';

// Use the same ordinal in the room and the review even when the room
// sorts by recency. A selection never renumbers the remaining entries.
export function reviewRows(labels) {
  const sets = new Map();
  const name = row => row.title.trim().toLowerCase();
  for (const row of labels) {
    const key = name(row);
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(row.key);
  }
  const positions = new Map();
  for (const set of sets.values()) set.sort().forEach((id, index) => positions.set(id, index + 1));
  return labels.map(row => {
    const count = sets.get(name(row)).length;
    const detail =
      count > 1 ? row.kind + ' · ' + positions.get(row.key) + ' of ' + count : row.kind;
    return { ...row, detail };
  });
}

// Each selection gets a fresh local proof. The planner sees only the reviewed
// titles. A failed preview or late reply can never re-enable an older Send.
export function reviewBaseGroups({
  header,
  body,
  heading,
  footer,
  manager,
  request,
  active,
  leave,
  status,
  busy,
  refresh
}) {
  let plan;
  let locked = false;
  function screen(title) {
    header.replaceChildren(node('strong', manager + ' · Base manager'));
    heading.textContent = title;
    body.replaceChildren(heading);
    footer.replaceChildren(button('Skip', () => leave()));
    body.scrollTop = 0;
  }
  function primary(label, action) {
    const b = button(label, action);
    b.type = 'submit';
    footer.append(b);
    return b;
  }
  async function run(message, action, focusKey) {
    if (locked || !active()) return;
    locked = true;
    busy(true);
    status(message);
    try {
      await action();
      if (active()) status('');
    } catch (error) {
      if (!active()) return;
      screen('Your collection is still here');
      status(error.message, true);
      body.append(node('p', 'You can close this review and continue using your Base.'));
      // Do not silently reset excluded names or retry a model send.
    } finally {
      locked = false;
      busy(false);
      if (active()) {
        const control = [...body.querySelectorAll('input')].find(el => el.value === focusKey);
        (control || heading).focus();
      }
    }
  }
  const reviewed = () => ({ snapshot: plan.snapshot, selection: plan.selection });
  function preview(organize, focusKey) {
    return run(
      'Checking names and model…',
      async () => {
        const current = await request('group_preview', organize);
        if (!active()) return;
        plan = current;
        screen('Review names');
        if (!plan.labels.length) {
          body.append(
            node(
              'p',
              'No names to share yet. Add a file, a folder, a named link or a note. Path and URL labels stay private.'
            )
          );
          return;
        }
        body.append(
          node(
            'p',
            'Only the checked names go to ' +
              plan.provider +
              ' · ' +
              plan.model +
              '. No paths, web addresses, contents, goals or private drafts.'
          ),
          node(
            'small',
            'Choose up to 20 names. Unchecked items stay in this Base with their current groups.'
          )
        );
        if (plan.codex_cli)
          body.append(
            node(
              'p',
              'Uses your Codex sign-in without tools. Codex controls the connection and may retry. Ori can’t verify the final endpoint or limit generated tokens. Timeout is 45 seconds. Replies up to 16 KiB.'
            )
          );
        const list = node('div', '', 'base-name-list');
        const selected = new Set(plan.selection);
        for (const row of reviewRows(plan.labels)) {
          const label = node('label');
          const check = node('input');
          check.type = 'checkbox';
          check.value = row.key;
          check.checked = selected.has(row.key);
          check.disabled = !check.checked && selected.size >= 20;
          check.onchange = () => {
            if (check.checked) selected.add(row.key);
            else selected.delete(row.key);
            preview(
              {
                snapshot: plan.snapshot,
                selection: plan.labels.filter(item => selected.has(item.key)).map(item => item.key)
              },
              row.key
            );
          };
          label.append(check, node('span', row.title), node('small', row.detail));
          list.append(label);
        }
        body.append(list);
        primary('Send and suggest (' + selected.size + ')', suggest).disabled = !selected.size;
      },
      focusKey
    );
  }
  function suggest() {
    return run('Asking ' + manager + '…', async () => {
      const result = await request('group_suggest', reviewed(), plan.review);
      if (!active()) return;
      screen('Here’s how I’d group these.');
      body.append(
        node(
          'p',
          'Edit the names or skip. Groups only change the view in this Base. Your files stay where they are.'
        )
      );
      const rows = reviewRows(plan.labels);
      const items = plan.selection.map(key => rows.find(row => row.key === key));
      const names = result.groups.map((group, index) => {
        const block = node('div', '', 'guide-summary');
        const input = node('input');
        input.setAttribute('aria-label', 'Name of group ' + (index + 1));
        input.value = group.name;
        input.maxLength = 80;
        block.append(input);
        for (const n of group.items) {
          const row = items[n - 1];
          block.append(node('span', row.title + ' · ' + row.detail));
        }
        body.append(block);
        return input;
      });
      footer.prepend(button('Back', () => preview(reviewed())));
      const apply = primary('Use groups', () =>
        run('Saving groups…', async () => {
          const groups = result.groups.map((group, i) => ({
            ...group,
            name: names[i].value.trim()
          }));
          await request('group_apply', { ...reviewed(), groups, proof: result.proof }, plan.review);
          if (!active()) return;
          await refresh();
          if (active()) leave();
        })
      );
      function checkNames() {
        const keys = names.map(input => input.value.trim().toLowerCase());
        apply.disabled = keys.includes('') || new Set(keys).size !== keys.length;
        status(apply.disabled ? 'Give each group a different name.' : '', apply.disabled);
      }
      for (const input of names) input.oninput = checkNames;
    });
  }
  screen('Review names');
  void preview({});
}
