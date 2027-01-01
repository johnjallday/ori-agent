import { relatedWorkspaces } from './category-places.js';
import { prepareVisit } from './base-place.js';
import { button, node, icon } from './personal-vault.js';
import { guideLook } from './category-look-guide.js';

// One instance per visit. A previous selection can be reviewed again, but
// only Start or Refresh launches a new look. Git consent is never reused.
export function firstLook(
  {
    hq,
    dialog,
    body,
    actions,
    error,
    screen,
    saved,
    request,
    refresh,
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
  const included = path =>
    selected.has(path) ||
    (covered(path) &&
      ![...excluded.keys()].some(skip => covered(skip) && (path === skip || under(path, skip))));
  function toggle(row, checked) {
    options.set(row.path, row);
    if (checked) {
      // Checking a folder inside an exclusion selects only that folder.
      // Never silently add its excluded parent or its siblings.
      if ([...excluded.keys()].some(skip => under(row.path, skip) && covered(skip))) {
        error.textContent =
          'Uncheck the selected parent before choosing a folder inside an exclusion.';
        return;
      }
      excluded.delete(row.path);
      if (!covered(row.path)) {
        for (const path of selected.keys()) if (under(path, row.path)) selected.delete(path);
        selected.set(row.path, row.id);
      }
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
  let hasSnapshot = false;
  let tree = [];
  function accept(data) {
    if (!data.look_revision) return;
    saved.revision = data.look_revision;
    hasSnapshot = !!data.look;
    selected.clear();
    excluded.clear();
    options = new Map(data.choices.map(row => [row.path, row]));
    for (const row of data.picked || []) {
      selected.set(row.path, row.id);
      options.set(row.path, row);
    }
    for (const row of data.excluded || []) {
      excluded.set(row.path, row.id);
      options.set(row.path, row);
    }
  }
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
  // Aborting fetch cannot roll back a write that already committed.
  // Keep the picks only while the original revision is still current.
  async function stopped(cancel) {
    screen('First Look', 'Checking the saved review…');
    try {
      const latest = await request('open');
      if (!dialog.open) return;
      if (latest.revision === saved.revision) {
        cancel();
        error.textContent = 'Review stopped. Check your selection before trying again.';
        return;
      }
    } catch {
      // The regular Categories recovery screen owns connection retries.
    }
    dialog.removeEventListener('close', stop);
    await refresh(
      'The saved review may have changed before Stop. Reopen First Look to check the latest findings.'
    );
  }
  async function load(action, fields, done, cancel, guidance) {
    stop();
    const current = new AbortController();
    pending = current;
    const scanning = action === 'look-start';
    if (guidance) guidance.progress();
    else
      screen(
        scanning ? 'Looking through ' + category + '…' : 'First Look',
        scanning ? 'This review ends if you stop or close this window.' : 'Checking your choices…'
      );
    actions.append(
      button(scanning || action === 'look-guide' ? 'Stop' : 'Cancel', () => {
        stop();
        if (scanning) void stopped(cancel);
        else cancel(action === 'look-guide' ? 'Review stopped. Nothing else will be sent.' : '');
      })
    );
    try {
      const data = await request(
        action,
        { revision: saved.revision, review: guidance?.review, look: { category, ...fields } },
        current.signal
      );
      // Resolve navigation from the same visible workspace tree as Places.
      // No workspace information is stored with the snapshot.
      if (data.look && !current.signal.aborted && dialog.open) {
        // The server completed the review. Stop must no longer appear to
        // cancel a committed change while navigation is still loading.
        accept(data);
        screen('First Look · ' + category, 'Checking related workspaces…');
        actions.append(button('Back to categories', leave));
        tree = [];
        try {
          const response = await fetch('/api/workspaces?tree=true', {
            cache: 'no-store',
            signal: current.signal
          });
          if (response.ok) tree = (await response.json()).folders || [];
        } catch {
          // The local review remains usable without workspace navigation.
        }
      }
      if (!current.signal.aborted && dialog.open) {
        if (!data.look) accept(data);
        done(data);
      }
    } catch (e) {
      if (!current.signal.aborted && dialog.open) {
        if (guidance) cancel(e.message);
        else if (action === 'look-browse') {
          cancel();
          error.textContent = e.message;
        } else {
          stop();
          dialog.removeEventListener('close', stop);
          await refresh(e.message);
        }
      }
    }
  }
  function explore({ look }) {
    guideLook({
      look,
      category,
      screen,
      body,
      actions,
      load,
      folderInfo,
      check,
      finish,
      local: message => {
        void load(
          'look-open',
          {},
          data => {
            if (data.look) show(data);
            else choose();
            error.textContent = message || '';
          },
          leave
        );
      }
    });
  }
  function open(name) {
    category = name;
    selected.clear();
    excluded.clear();
    options.clear();
    void load('look-open', {}, data => (data.look ? show(data) : choose()), leave);
  }
  function choose() {
    screen(
      'First Look',
      'Scan locally without a model, or explore with your Assistant. Both start with a local scan. You decide which findings the Assistant can examine before anything is sent.'
    );
    focus();
    const bar = node('div', '', 'hc-bar');
    const browse = button('Browse Home', () => browseAt([]));
    browse.prepend(icon('folder'));
    bar.append(node('h3', 'Folders to review'), browse);
    const list = node('section');
    list.append(bar);
    let verify = false;
    const start = next => load('look-start', { ...picks(), check_git: verify }, next, choose);
    const local = button(hasSnapshot ? 'Refresh findings' : 'Scan locally', () => start(show));
    const assisted = button('Explore with my Assistant', () => start(explore), true);
    const count = node('small');
    const update = () => {
      local.disabled = assisted.disabled = !selected.size || selected.size > 12;
      count.textContent = selected.size + ' selected · Choose up to 12 separate folders';
      for (const input of list.querySelectorAll('input')) {
        const path = input.getAttribute('aria-label');
        input.checked = included(path);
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
        folderCheck(row, included(row.path), checked => {
          toggle(row, checked);
          update();
        })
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
    const backToCategories = button('Back to categories', leave);
    backToCategories.className = 'hc-link';
    body.append(backToCategories);
    actions.append(
      hasSnapshot ? button('Cancel', () => open(category)) : button('Skip for now', finish),
      local,
      assisted
    );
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
          for (const input of body.querySelectorAll('.hc-folder-choice input'))
            input.checked = included(input.getAttribute('aria-label'));
        };
        for (const row of choices) {
          const item = node('div', '', 'hc-row');
          const inside = button('Open', () => browseAt([...trail, row]));
          inside.setAttribute('aria-label', 'Open ' + row.path);
          item.append(
            folderCheck(row, included(row.path), checked => {
              toggle(row, checked);
              update();
            }),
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
      look.reviewed && !look.rows.length
        ? 'You dismissed all findings.'
        : look.omitted
          ? look.rows.length
            ? 'Partial results. Some items were skipped.'
            : 'No folders were accessible.'
          : look.rows.length
            ? total(look.rows.length, 'folder') + ' · Saved on this device.'
            : 'No findings left to show.'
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
    const tools = node('div', '', 'hc-bar hc-overview');
    const forget = button('Forget findings', () => {
      screen(
        'Forget this First Look?',
        'This removes the saved review for ' +
          category +
          '. Your corrections, categories and files stay in place.'
      );
      actions.append(
        button('Cancel', () => open(category)),
        button('Forget findings', () => load('look-forget', {}, choose, leave), true)
      );
    });
    forget.className = 'hc-link';
    if (look.rows.length)
      tools.append(button('Explore with my Assistant', () => explore({ look })));
    tools.append(node('small', 'Refresh only when you choose.'), forget);
    body.append(tools);
    function visit(row, workspace) {
      void load(
        'look-open',
        {},
        data => {
          const current = data.look?.rows.find(f => f.id === row.id && f.path === row.path);
          const match =
            current &&
            (current.git !== 'pointer' || current.main) &&
            relatedWorkspaces(tree, hq, [current]).find(
              w => w.id === workspace.id && w.url === workspace.url
            );
          if (!match) {
            if (data.look) show(data);
            else choose();
            error.textContent =
              'This folder or workspace changed. The link is no longer available.';
            return;
          }
          prepareVisit(match.id);
          window.location.assign(match.url);
        },
        leave
      );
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
      if (row.git || row.reasons?.length) {
        const tools = node('div', '', 'hc-bar hc-finding-tools');
        if (row.git !== 'pointer' || row.main) {
          for (const workspace of relatedWorkspaces(tree, hq, [row])) {
            tools.append(button('Open ' + workspace.name, () => visit(row, workspace)));
          }
        }
        const dismiss = button('Not a match', () =>
          load('look-dismiss', { finding: row.id }, show, leave)
        );
        dismiss.className = 'hc-link';
        dismiss.setAttribute('aria-label', 'Not a match for ' + row.path);
        tools.append(dismiss);
        entry.append(tools);
      }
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
      button('Review & refresh', choose),
      button('Done', finish, true)
    );
  }
  open(initial);
}
