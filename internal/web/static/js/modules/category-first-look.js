import { awayInvitation, awayLimits, ticketDetails } from './category-away.js';
import { relatedWorkspaces } from './category-places.js';
import { prepareVisit } from './base-place.js';
import { button, node, icon } from './personal-vault.js';
import { goalOutcome } from './goal-ideas.js';
import { guideLook } from './category-look-guide.js';

const categoryKey = name => name.toLowerCase().trim().replace(/\s+/g, ' ');

function invitationCopy(name, reviewed) {
  if (!name)
    return [
      'What would you like to explore?',
      'Pick one category. Then choose which folders to look through.'
    ];
  if (reviewed) return ['Your review is ready', 'Open your saved findings without a new scan.'];
  switch (categoryKey(name)) {
    case 'music production':
      return [
        'What are you working on in the studio?',
        'I’ll look for recording sessions and mixes, then suggest a way to track your projects.'
      ];
    case 'music':
      return [
        'Looking for music projects?',
        'I’ll look for recordings and mixes, then suggest a way to track your songs.'
      ];
    case 'video':
    case 'video production':
      return [
        'How do your videos come together?',
        'I’ll look for footage, edits and exports, then suggest a way to follow each video through production.'
      ];
    case 'software development':
    case 'software':
      return [
        'Which folders belong to the same project?',
        'I’ll look for repositories and development tools, then suggest a way to track your projects.'
      ];
    case 'photos':
    case 'photography':
      return [
        'What happens after a shoot?',
        'I’ll look for shoots and edits, then suggest a way to organize your photos.'
      ];
    case 'finance':
    case 'tax':
      return [
        'Which records do you need to find again?',
        'I’ll use folder names and file types to suggest how to group records without opening documents.'
      ];
    case 'travel':
      return [
        'Planning a trip or keeping memories?',
        'I’ll look for travel plans and maps, then suggest a way to group them by trip.'
      ];
    case 'writing':
      return [
        'What are you writing?',
        'I’ll look for manuscripts and notes, then suggest how to keep drafts and research connected.'
      ];
    case 'gardening':
      return [
        'What are you growing?',
        'I’ll check your folders for clues and help you decide what to track in the garden.'
      ];
    default:
      return [
        'What would you like to keep track of?',
        'I’ll look for related material, ask about your goals and suggest a way to organize it.'
      ];
  }
}

export function portraitFor(hq) {
  const portrait = node('span', '', 'hc-portrait');
  portrait.setAttribute('aria-hidden', 'true');
  const assistant = window.PersonalAssistantPanel?._state?.personalAssistant;
  if (assistant?.hq_workspace_id === hq && window.AgentAvatar?.markup) {
    const appearance = assistant.appearance;
    portrait.innerHTML = window.AgentAvatar.markup(
      {
        name: assistant.display_name,
        appearance,
        character: window.CharacterCatalog?.get?.(appearance?.character?.catalog_id)
      },
      { size: 40 }
    );
  } else portrait.append(icon('search'));
  return portrait;
}

// Only the person can pick which category to open. Rendering the invitation
// and choosing among categories never start a scan or a model turn.
export function planAway(options, current, cancel) {
  return awayInvitation(
    options,
    // Each ticket starts with an empty picker. Foreground goals, hints and
    // approvals have no meaning for a different interest.
    (name, back, queue) =>
      firstLook(
        { ...options, back, goal: undefined, hints: undefined, plan: undefined },
        name,
        queue
      ),
    current,
    cancel
  );
}

export function lookInvitation(options, names, cancel) {
  const { saved, hq, screen, body, actions } = options;
  const name = names.length === 1 ? names[0] : '';
  const hasReview = label => saved.saved_looks?.includes(label);
  const reviewed = name && hasReview(name);
  const [title, copy] = invitationCopy(name, reviewed);
  const invitation = node('div', '', 'hc-invite');
  const message = node('div');
  message.append(node('strong', title), node('small', copy));
  const label = reviewed ? 'View findings' : name ? 'Explore ' + name : 'Explore a category';
  const open = button(label, () => {
    if (name) return firstLook(options, name);
    screen('What should we explore?', 'Choose one category to start with.');
    for (const category of names) {
      const choice = button('', () => firstLook(options, category));
      choice.className = 'hc-choose-category';
      choice.setAttribute('aria-label', category);
      const count = saved.folders.filter(f => f.category === category).length;
      const text = node('span');
      text.append(
        node('strong', category),
        node(
          'small',
          hasReview(category)
            ? 'View findings'
            : count
              ? count + (count === 1 ? ' folder' : ' folders')
              : 'Choose a folder from Home'
        )
      );
      choice.append(text, icon('arrow'));
      body.append(choice);
    }
    actions.append(button('Back', cancel), button('Done', options.finish, true));
  });
  open.append(icon('arrow'));
  invitation.append(portraitFor(hq), message, open);
  const group = node('div');
  group.append(invitation, planAway(options, undefined, cancel));
  return group;
}

// One instance per visit. A previous selection can be reviewed again, but
// only Start or Refresh launches a new look. Git consent is never reused.
export function firstLook(settings, initial, queue) {
  const {
    hq,
    ideaButton,
    goal,
    plan,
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
  } = settings;
  let category = initial;
  let options = new Map();
  let selected = new Map();
  let excluded = new Map();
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
  const exclusions = () =>
    [...excluded].filter(
      ([path]) =>
        covered(path) &&
        ![...excluded.keys()].some(parent => covered(parent) && under(path, parent))
    );
  function picks() {
    return {
      picks: [...selected.values()],
      exclude: exclusions().map(([, key]) => key)
    };
  }
  let pending, guide;
  let hasSnapshot = false;
  let hintsSkipped = false;
  let tree = [];
  function accept(data) {
    if (!data.look_revision) return;
    saved.revision = data.look_revision;
    saved.tickets = data.tickets || [];
    guide = data.guide;
    hasSnapshot = !!data.look;
    const reviews = new Set(saved.saved_looks);
    if (hasSnapshot) reviews.add(category);
    else reviews.delete(category);
    saved.saved_looks = [...reviews];
    selected = new Map();
    excluded = new Map();
    hintsSkipped = data.hints_skipped;
    options = new Map(
      data.choices.map((row, i) => [row.path, { ...row, reason: data.hint_reasons?.[i] }])
    );
    for (const row of data.picked || []) {
      selected.set(row.path, row.id);
      options.set(row.path, { ...row, reason: 'Selected in the saved review' });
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
    if (goal || saved.categories.length < 2) return;
    const label = node('label', 'Category');
    const menu = pick(saved.categories, 'Category to explore');
    menu.value = category;
    menu.addEventListener('change', () => open(menu.value));
    label.append(menu);
    body.append(label);
  }
  // Aborting fetch cannot roll back a write that already committed.
  // Keep the picks only while the original revision is still current.
  async function stopped(cancel) {
    screen('Explore ' + category, 'Checking the saved review…');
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
      'The saved review may have changed before Stop. Reopen the category to check the latest findings.'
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
        scanning ? 'Looking through ' + category + '…' : 'Explore ' + category,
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
        {
          revision: saved.revision,
          review: guidance?.review,
          look: { category, goal: goal?.key, hints: goal ? settings.hints : undefined, ...fields }
        },
        current.signal
      );
      // Resolve navigation from the same visible workspace tree as Places.
      // No workspace information is stored with the snapshot.
      if (data.look && !current.signal.aborted && dialog.open) {
        // The server completed the review. Stop must no longer appear to
        // cancel a committed change while navigation is still loading.
        accept(data);
        if (scanning && fields.explore && data.guide?.approved && data.guide.rows?.length) {
          explore(data);
          return;
        }
        screen('Findings for ' + category, 'Checking related workspaces…');
        actions.append(button(goal ? 'Other goals' : 'Back to categories', leave));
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
        } else if (goal) {
          stop();
          screen(
            goal.title,
            'Your review could not be verified. Reopen Categories to check your folders, or use a plan without them.',
            category
          );
          error.textContent = e.message;
          actions.append(
            button('Reopen Categories', () => refresh()),
            button('Start without folders', () => plan())
          );
        } else {
          stop();
          dialog.removeEventListener('close', stop);
          await refresh(e.message);
        }
      }
    }
  }
  function assistantNotice(savedLook) {
    if (!guide)
      return node(
        'small',
        'To explore with your Assistant, choose a compatible model in Settings.',
        'hc-guide-note'
      );
    const notice = node('div', '', 'hc-provider hc-guide');
    notice.id = 'hc-assistant-sharing';
    const scope = savedLook
      ? guide.rows.length +
        (guide.rows.length === 1 ? ' eligible folder' : ' eligible folders') +
        ' in these findings'
      : 'all eligible folders, including subfolders';
    const message = node('div');
    message.append(
      'Explore sends ',
      node('strong', guide.model),
      (goal
        ? ' this category, the goal “' + goal.title + '” and details for '
        : ' this category and details for ') +
        scope +
        '. This includes names (even unrelated ones), structure, counts, file types, project markers and verified links.'
    );
    notice.append(
      message,
      node(
        'small',
        'No full paths, file contents, chat or memory. Up to two requests may use tokens. The provider may retain this data.'
      )
    );
    return notice;
  }
  function explore({ look }) {
    guideLook({
      look,
      category,
      goal: goal?.title,
      portrait: () => portraitFor(hq),
      screen,
      body,
      actions,
      load,
      folderInfo,
      guide,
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
    if (queue) return browseAt([]);
    screen(
      goal?.title || 'Explore ' + category,
      '',
      goal ? 'First steps · ' + category : undefined
    );
    focus();
    const intro = node('div', '', 'hc-speaker');
    const message = node('div');
    if (goal)
      message.append(
        node(
          'p',
          options.size
            ? 'Choose where to look this time. Suggestions use your earlier review and don’t change folder groups.'
            : 'Choose a folder or start with a plan. No suggestions were available from your earlier review.'
        )
      );
    else
      message.append(
        node('strong', 'Where should I look?'),
        node('p', invitationCopy(category)[1])
      );
    intro.append(portraitFor(hq), message);
    body.append(intro);
    const bar = node('div', '', 'hc-bar');
    if (hintsSkipped)
      body.append(
        node(
          'small',
          'Some suggestions changed, were unavailable or could not be shown.',
          'hc-warning'
        )
      );
    const browse = button(goal ? 'Choose another folder' : 'Browse Home', () => browseAt([]));
    browse.prepend(icon('folder'));
    bar.append(node('h3', 'Folders to review'), browse);
    const list = node('section', '', goal ? 'hc-hints' : '');
    list.append(bar);
    let verify = false;
    const start = approval =>
      load(
        'look-start',
        { ...picks(), check_git: verify, explore: approval },
        data => {
          show(data);
          if (approval && !data.guide?.approved)
            error.textContent =
              'The model changed or this review expired. Your scan stayed local. Check the model before exploring again.';
        },
        choose
      );
    const local = button(
      hasSnapshot ? 'Refresh findings' : 'Scan locally',
      () => start(),
      !!goal || !guide
    );
    const assisted = button('Explore with my Assistant', () => start(guide.review), true);
    assisted.setAttribute('aria-describedby', 'hc-assistant-sharing');
    const confirm = button('Review selected folders', reviewScope, true);
    function reviewScope() {
      screen(
        'Review selected folders',
        'One local review of names, file types and project markers. No file contents, grouping, model sharing or ongoing access.',
        category
      );
      body.append(
        ticketDetails({
          category: goal.title,
          roots: [...selected.keys()],
          excluded: exclusions().map(([path]) => path),
          depth: 3
        })
      );
      body.append(
        node(
          'small',
          'Up to 500 folders or 5,000 entries. Hidden folders, links and cloud-only items are skipped.'
        )
      );
      body.append(button('Exclude subfolders', () => browseAt([])));
      if (hasSnapshot)
        body.append(node('small', 'Starting replaces the saved findings for this category.'));
      actions.append(button('Change folders', choose), local);
    }
    const count = node('small');
    const update = () => {
      confirm.disabled = local.disabled = assisted.disabled = !selected.size || selected.size > 12;
      const skipped = picks().exclude.length;
      count.textContent =
        selected.size +
        ' of 12 folders selected' +
        (skipped ? ' · ' + skipped + ' excluded' : '') +
        (goal
          ? '. You can exclude subfolders before starting.'
          : '. Use Browse Home to exclude subfolders.');
      for (const input of list.querySelectorAll('input')) {
        const path = input.getAttribute('aria-label');
        input.checked = included(path);
      }
    };
    if (!options.size && !goal)
      list.append(
        node(
          'small',
          'No matches yet. Browse Home to choose a folder to review. Your category will stay as it is.',
          'hc-empty'
        )
      );
    for (const row of options.values()) {
      const choice = folderCheck(row, included(row.path), checked => {
        toggle(row, checked);
        update();
      });
      if (row.reason && goal) choice.lastChild.append(node('small', row.reason, 'hc-hint-reason'));
      list.append(choice);
    }
    update();
    list.append(count);
    body.append(
      list,
      node(
        'small',
        'Ori checks up to 3 levels, 500 folders or 5,000 entries. Hidden folders, links and cloud-only items are skipped. Local scans use no model.',
        'hc-guide-note'
      )
    );
    if (goal) {
      body.append(button('Start without folders', () => plan()));
      if (hasSnapshot) body.append(button('View saved findings', () => open(category)));
      actions.append(button('Other goals', leave), confirm);
      return;
    }
    if (['software', 'software development'].includes(categoryKey(category))) {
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
    if (guide) actions.append(assistantNotice(false));
    else body.append(assistantNotice(false));
    const backToCategories = button('Back to categories', leave);
    backToCategories.className = 'hc-link';
    body.append(backToCategories, foregroundPlan());
    actions.append(
      hasSnapshot ? button('Cancel', () => open(category)) : button('Skip for now', finish),
      local
    );
    if (guide) actions.append(assisted);
  }
  function foregroundPlan() {
    const before = saved.revision;
    // The user can still edit these choices before opening the planner.
    // accept() allocates fresh maps when we reload the Assistant preview.
    const rows = options;
    const roots = selected;
    const skips = excluded;
    const keys = () => [
      ...new Set([...roots.values(), ...skips.values(), ...[...rows.values()].map(row => row.id)])
    ];
    let expired = false;
    const foreground = {
      fields: () => ({ keep_category: category, keep_keys: expired ? [] : keys() }),
      renew(fresh) {
        if (keys().some(key => !fresh[key])) {
          expired = true;
          return;
        }
        for (const choices of [roots, skips]) {
          for (const [path, key] of choices) choices.set(path, fresh[key]);
        }
        for (const [path, row] of rows) rows.set(path, { ...row, id: fresh[row.id] });
      }
    };
    function resume() {
      const revision = saved.revision;
      if (before === revision) return choose();
      // Refresh the separate Assistant preview, keeping the exact picks
      // only when every key (including exclusions) survived the edit.
      return load(
        'look-open',
        {},
        data => {
          selected.clear();
          excluded.clear();
          if (!expired && data.look_revision === revision) {
            options = rows;
            selected = roots;
            excluded = skips;
          }
          choose();
          if (expired || data.look_revision !== revision)
            error.textContent = 'Your folder choices changed or expired. Choose them again.';
        },
        leave
      );
    }
    return planAway({ ...settings, foreground }, category, resume);
  }
  let depth = 3;
  function reviewTicket() {
    screen(
      'Review ' + category + ' for Away Mode',
      'Queueing does not start a scan. Confirm this one-time look in Away Mode when you head out.'
    );
    const fields = picks();
    const label = node('label', 'Include subfolders');
    const menu = pick(
      ['Top level only', '1 level deep', '2 levels deep', '3 levels deep'],
      'Depth for ' + category
    );
    menu.selectedIndex = depth;
    menu.onchange = () => {
      depth = menu.selectedIndex;
      reviewTicket();
      body.querySelector('select').focus();
    };
    label.append(menu);
    body.append(
      ticketDetails({
        category,
        roots: [...selected.keys()],
        excluded: exclusions().map(([path]) => path),
        depth
      }),
      label,
      node('small', awayLimits)
    );
    if (saved.saved_looks?.includes(category))
      body.append(
        node(
          'small',
          'A completed ticket replaces your saved findings for ' +
            category +
            '. Your corrections stay in place.'
        )
      );
    actions.append(
      button('Change folders', choose),
      button('Cancel', leave),
      button(
        'Queue ticket',
        () => {
          dialog.removeEventListener('close', stop);
          queue({ category, ...fields, depth });
        },
        true
      )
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
          'Checking a folder includes its subfolders. Open it and uncheck any you want to exclude.'
        );
        body.append(node('small', parent?.path || 'Home', 'hc-full-path'));
        const confirm = button('Review selection', queue ? reviewTicket : choose, true);
        const update = () => {
          if (queue) confirm.disabled = !selected.size || selected.size > 12;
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
            parent ? browseAt(trail.slice(0, -1)) : queue ? leave() : choose()
          ),
          confirm
        );
      },
      queue ? leave : choose
    );
  }
  const total = (n, kind) => n + ' ' + kind + (n === 1 ? '' : 's');
  function show({ look, matches: indices }) {
    const matches = new Set((indices || []).map(i => look.rows[i]));
    const count = total(matches.size, 'finding');
    screen(
      'Findings for ' + category,
      look.reviewed && !look.rows.length
        ? 'You dismissed all findings.'
        : look.omitted
          ? look.rows.length
            ? count + ' · Partial results. Some items were skipped.'
            : 'No folders were accessible.'
          : look.rows.length
            ? count + ' · Saved on this device.'
            : 'No findings left to show.'
    );
    focus();
    if (goal) body.prepend(node('strong', goal.title, 'hc-goal-title'));
    if (look.omitted) {
      const gaps = node('details', '', 'hc-warning hc-report');
      gaps.append(node('summary', 'What was skipped · ' + look.omitted));
      for (const message of look.gaps) gaps.append(node('div', message, 'hc-full-path'));
      if (look.omitted > look.gaps.length)
        gaps.append(node('small', 'Showing the first ' + look.gaps.length + ' omissions.'));
      body.append(gaps);
    }
    if (!goal) body.append(planAway(settings, category, () => open(category)));
    const secondary = goal ? node('div') : body;
    const tools = node('div', '', 'hc-bar hc-overview');
    const forget = button('Forget findings', () => {
      screen(
        'Forget these findings?',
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
    if (look.rows.length && guide?.rows?.length) {
      secondary.append(assistantNotice(true));
      const assisted = button('Explore with my Assistant', () => explore({ look }));
      assisted.setAttribute('aria-describedby', 'hc-assistant-sharing');
      tools.append(assisted);
    } else if (look.rows.length) {
      secondary.append(
        guide
          ? node('small', 'These findings can only be reviewed locally.', 'hc-guide-note')
          : assistantNotice(true)
      );
    }
    const ideas = ideaButton(category);
    if (ideas) tools.append(ideas);
    tools.append(node('small', 'Refresh only when you choose.'), forget);
    secondary.append(tools);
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
      else if (!matches.has(row)) other.push(row);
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
    if (matches.size) {
      body.append(
        node('h3', 'What I found'),
        node(
          'small',
          'Each folder has a matching file type or project marker. Folder names alone don’t count.'
        )
      );
      for (const row of matches) render(row, body);
    }
    if (goal) {
      body.append(goalOutcome(settings, category, matches, () => open(category)));
      if (matches.size) body.append(planAway(settings, category, () => open(category)));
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
      rest.open = !goal && !matches.size && !uncertain.length;
      rest.append(node('summary', 'Other folders · ' + other.length));
      for (const row of other) render(row, rest);
      body.append(rest);
    }
    if (goal) body.append(secondary);
    actions.append(
      button(goal ? 'Other goals' : 'Back to categories', leave),
      button(goal ? 'Change folders' : 'Review & refresh', choose),
      button('Done', finish, true)
    );
  }
  if (queue) choose();
  else open(initial);
}
