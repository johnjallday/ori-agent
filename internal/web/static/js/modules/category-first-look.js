import { button, node, icon } from './personal-vault.js';

// One instance per visit. Selection belongs to this screen alone, never to
// discovery, matching, memory, or a later visit.
export function firstLook(
  {
    dialog,
    body,
    actions,
    error,
    screen,
    saved,
    request,
    back,
    finish,
    check,
    folderCheck,
    folderInfo,
    pick
  },
  initial
) {
  let category = initial;
  let options = new Map();
  const selected = new Map();
  const excluded = new Map();
  const under = (path, parent) => path.startsWith(parent + (parent.startsWith('/') ? '/' : '\\'));
  const covered = path => [...selected.keys()].some(root => under(path, root));
  function toggle(row, checked) {
    options.set(row.path, row);
    if (checked) {
      excluded.delete(row.path);
      if (!covered(row.path)) selected.set(row.path, row.id);
    } else {
      selected.delete(row.path);
      excluded.set(row.path, row.id);
    }
  }
  function picks() {
    return {
      picks: [...selected.values()],
      exclude: [...excluded].filter(([path]) => covered(path)).map(([, key]) => key)
    };
  }
  let pending;
  const stop = () => pending?.abort();
  dialog.addEventListener('close', stop, { once: true });
  const leave = () => {
    stop();
    dialog.removeEventListener('close', stop);
    back();
  };
  function focus() {
    const label = node('label', 'Category');
    const menu = pick(saved.categories, 'First Look category');
    menu.value = category;
    menu.addEventListener('change', () => open(menu.value));
    label.append(menu);
    body.append(label);
  }
  async function load(action, fields, done, cancel) {
    stop();
    const current = new AbortController();
    pending = current;
    const scanning = action === 'look-start';
    screen(
      scanning ? 'Looking through ' + category + '…' : 'First Look',
      scanning ? 'This review ends if you stop or close this window.' : 'Checking your choices…'
    );
    actions.append(
      button(scanning ? 'Stop' : 'Cancel', () => {
        stop();
        cancel();
        if (scanning)
          error.textContent = 'Review stopped. Check your selection before trying again.';
      })
    );
    try {
      const data = await request(
        action,
        { revision: saved.revision, look: { category, ...fields } },
        current.signal
      );
      if (!current.signal.aborted && dialog.open) done(data);
    } catch (e) {
      if (!current.signal.aborted && dialog.open) {
        cancel();
        error.textContent = e.message;
      }
    }
  }
  function open(name) {
    category = name;
    selected.clear();
    excluded.clear();
    options.clear();
    void load(
      'look-open',
      {},
      ({ choices }) => {
        options = new Map(choices.map(row => [row.path, row]));
        choose();
      },
      leave
    );
  }
  function choose() {
    screen(
      'First Look',
      'Choose one category to explore with your Assistant. This one-time review stays on this device and uses no model.'
    );
    focus();
    const bar = node('div', '', 'hc-bar');
    const browse = button('Browse Home', () => browseAt([]));
    browse.prepend(icon('folder'));
    bar.append(node('h3', 'Folders to review'), browse);
    const list = node('section');
    list.append(bar);
    let verify = false;
    const start = button(
      'Start First Look',
      () => load('look-start', { ...picks(), check_git: verify }, show, choose),
      true
    );
    const count = node('small');
    const update = () => {
      start.disabled = !selected.size || selected.size > 12;
      count.textContent = selected.size + ' selected · Choose up to 12 separate folders';
      for (const input of list.querySelectorAll('input')) {
        const path = input.getAttribute('aria-label');
        input.checked = selected.has(path) || (covered(path) && !excluded.has(path));
      }
    };
    if (!options.size)
      list.append(
        node(
          'small',
          'No matches yet. Browse Home to choose a folder without adding it to this category.',
          'hc-empty'
        )
      );
    for (const row of options.values())
      list.append(
        folderCheck(
          row,
          selected.has(row.path) || (covered(row.path) && !excluded.has(row.path)),
          checked => {
            toggle(row, checked);
            update();
          }
        )
      );
    update();
    list.append(count);
    body.append(
      list,
      node(
        'div',
        'Only the selected folders and up to 3 levels inside each. Ori checks names, file types and project markers, up to 500 folders or 5,000 entries. It skips hidden folders, links and cloud-only items. Your files and Assistant memory stay unchanged.',
        'hc-provider'
      )
    );
    if (category.toLowerCase() === 'software') {
      const git = check('Verify Git checkouts this time', false, on => {
        verify = on;
      });
      git.lastChild.append(
        node(
          'small',
          'Also read small .git, gitdir and commondir pointers inside these folders to check which checkouts belong together. Leave off to use markers alone.'
        )
      );
      body.append(git);
    }
    actions.append(button('Back to categories', leave), button('Skip for now', finish), start);
  }
  function browseAt(trail) {
    const parent = trail.at(-1);
    void load(
      'look-browse',
      { inside: parent?.id },
      ({ choices, more }) => {
        screen(
          'Choose folders',
          'Open a folder to see names one level down. Checking a folder includes its contents only when you start.'
        );
        body.append(node('small', parent?.path || 'Home', 'hc-full-path'));
        const confirm = button('Review selection', choose, true);
        const update = () => {
          confirm.textContent = 'Review selection (' + selected.size + ')';
        };
        for (const row of choices) {
          const item = node('div', '', 'hc-row');
          const inside = button('Open', () => browseAt([...trail, row]));
          inside.setAttribute('aria-label', 'Open ' + row.path);
          item.append(
            folderCheck(
              row,
              selected.has(row.path) || (covered(row.path) && !excluded.has(row.path)),
              checked => {
                toggle(row, checked);
                update();
              }
            ),
            inside
          );
          body.append(item);
        }
        if (!choices.length) body.append(node('p', 'No eligible folders here.', 'hc-empty'));
        if (more)
          body.append(node('small', 'Only the first available folders are shown.', 'hc-warning'));
        update();
        actions.append(
          button(parent ? 'Up one level' : 'Back', () =>
            parent ? browseAt(trail.slice(0, -1)) : choose()
          ),
          confirm
        );
      },
      choose
    );
  }
  const total = (n, kind) => n + ' ' + kind + (n === 1 ? '' : 's');
  function show({ look }) {
    screen(
      'First Look · ' + category,
      look.omitted
        ? look.rows.length
          ? 'Partial results. Some items were skipped.'
          : 'No folders were accessible.'
        : total(look.rows.length, 'folder') + ' reviewed on this device.'
    );
    focus();
    if (look.omitted) {
      const gaps = node('details', '', 'hc-warning hc-report');
      gaps.append(node('summary', 'What was skipped · ' + look.omitted));
      for (const message of look.gaps) gaps.append(node('div', message, 'hc-full-path'));
      if (look.omitted > look.gaps.length)
        gaps.append(node('small', 'Showing the first ' + look.gaps.length + ' omissions.'));
      body.append(gaps);
    }
    const groups = new Map();
    const uncertain = [];
    const other = [];
    for (const row of look.rows) {
      if (row.main) {
        if (!groups.has(row.main)) groups.set(row.main, []);
        groups.get(row.main).push(row);
      } else if (row.git === 'pointer') uncertain.push(row);
      else if (!row.reasons?.length && !row.git) other.push(row);
    }
    function render(row, parent) {
      const entry = node('section', '', 'hc-finding');
      const summary =
        row.git === 'directory'
          ? 'Git repository marker · .git directory'
          : row.main
            ? 'Verified linked checkout'
            : row.git === 'pointer'
              ? '.git file · Possible worktree or submodule'
              : row.files || row.folders
                ? total(row.files, 'file') + ' · ' + total(row.folders, 'folder')
                : 'No visible items';
      entry.append(folderInfo(row.path, summary));
      if (row.reasons?.length) entry.append(node('small', row.reasons.join(' · '), 'hc-reasons'));
      for (const linked of groups.get(row.id) || []) render(linked, entry);
      parent.append(entry);
    }
    const matches = look.rows.filter(
      row => row.git === 'directory' || (!row.git && row.reasons?.length)
    );
    if (matches.length) {
      body.append(
        node('h3', 'What I found'),
        node(
          'small',
          'Names and markers suggest a fit. They can’t tell me which projects are active.'
        )
      );
      for (const row of matches) render(row, body);
    }
    if (uncertain.length) {
      body.append(
        node('h3', 'Links to review'),
        node('small', 'I couldn’t confirm a shared repository for these folders.')
      );
      for (const row of uncertain) render(row, body);
    }
    if (other.length) {
      const rest = node('details', '', 'hc-results');
      rest.open = !matches.length && !uncertain.length;
      rest.append(node('summary', 'Other folders · ' + other.length));
      for (const row of other) render(row, rest);
      body.append(rest);
    }
    actions.append(
      button('Back to categories', leave),
      button('Choose folders', choose),
      button('Done', finish, true)
    );
  }
  open(initial);
}
