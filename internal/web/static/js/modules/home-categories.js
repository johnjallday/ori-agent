import { reviewProviderMemory } from './memory-provider.js';
import { firstLook, lookInvitation } from './category-first-look.js';
import { interests, chooseGoal } from './category-goals.js';
import { categoryIdeas } from './category-ideas.js';
import { categoryRequest } from './category-places.js';
import { prepareVisit } from './base-place.js';
import { button, icon, link, node, sheet } from './personal-vault.js';

const locations = ['Documents', 'Desktop', 'Downloads', 'Music'];
function placeIcon(name) {
  if (name === 'Documents') return icon('notebook');
  if (name === 'Downloads') return icon('download');
  const svg = icon('folder');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute(
    'd',
    name === 'Desktop'
      ? 'M3 4h18v12H3z M12 16v4 M8 20h8'
      : 'M9 17V6l11-3v12 M9 10l11-3 M9 17a3 2.5 0 1 1-6 0a3 2.5 0 1 1 6 0 M20 15a3 2.5 0 1 1-6 0a3 2.5 0 1 1 6 0'
  );
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.replaceChildren(path);
  return svg;
}

function check(text, checked, change) {
  const label = node('label');
  const input = node('input');
  input.type = 'checkbox';
  input.checked = checked;
  input.addEventListener('change', () => change(input.checked));
  label.append(input, node('span', text));
  return label;
}

// The final two components are usually the ones people recognize. Keep
// the canonical path inspectable by touch, keyboard and screen readers.
function folderCaption(path, category) {
  const parts = path.split(path.startsWith('/') ? '/' : '\\');
  const name = parts.pop();
  const parent = parts.pop();
  const text = node('span');
  text.append(
    node('strong', name),
    node('small', [parent || path, category].filter(Boolean).join(' · '))
  );
  return text;
}

function folderInfo(path, category) {
  const details = node('details', '', 'hc-folder');
  const title = node('summary');
  title.setAttribute('aria-label', 'Full path for ' + path);
  title.title = path;
  title.append(icon('folder'), folderCaption(path, category), icon('down'));
  details.append(title, node('small', path, 'hc-full-path'));
  return details;
}

function folderCheck(f, checked, change) {
  const label = check('', checked, change);
  const input = label.querySelector('input');
  input.setAttribute('aria-label', f.path);
  label.className = 'hc-folder-choice';
  label.title = f.path;
  const text = folderCaption(f.path);
  text.append(node('small', f.path, 'hc-full-path'));
  label.replaceChildren(input, text);
  return label;
}

export function openCategories(hq, { vaultReady = false, otherSteps, place, ticket } = {}) {
  if (document.querySelector('dialog[open]')) return;
  const { dialog, body, actions, heading, error, run } = sheet(
    'Choose where to look',
    vaultReady
      ? 'Personal Vault ready · Categories'
      : otherSteps
        ? 'First steps · Categories'
        : 'Home · Categories'
  );
  dialog.classList.add('home-categories');
  const close = dialog.querySelector('.pv-close');
  const eyebrow = dialog.querySelector('.pv-eyebrow');
  const defaultEyebrow = eyebrow.textContent;
  close.setAttribute('aria-label', 'Close');
  close.replaceChildren(icon('x'));
  // Defaults belong to a fresh local scan only. Review replaces these with
  // saved roots, and retrying a stopped scan keeps the person's exclusions.
  const selected = new Set(locations.map(name => name.toLowerCase()));
  let homeLocations = [];
  let listedHome = false;
  let controller;
  let saved;
  let focusName = place?.name;
  let createOnOpen = place?.create;
  let findingsOnOpen = place?.findings;
  let foldersOnly = place?.folders;
  let undoHere = false;
  let assistantStatus = '';
  const back = () => review(saved);
  const edit = data => save('edit', { edit: data });
  function finish() {
    dialog.close();
    if (!place && document.getElementById('homeCockpit')?.dataset.view === 'tree')
      document.querySelector('[data-desk-destination="map"]')?.click();
  }
  function offerOtherSteps(parent = body) {
    if (!otherSteps) return;
    const other = button('Other first steps', () => {
      dialog.close();
      void otherSteps();
    });
    other.className = 'hc-link hc-other';
    parent.append(other);
  }
  let assistantID = window.PersonalAssistantPanel?._state?.personalAssistant?.assistant_id;
  const ownerChanged = event => {
    const pa = event.detail?.personalAssistant;
    if (
      pa?.state !== 'active' ||
      pa.hq_workspace_id !== hq ||
      (assistantID && pa.assistant_id !== assistantID)
    )
      dialog.close();
    else assistantID = pa.assistant_id;
  };
  document.addEventListener('personal-assistant:status', ownerChanged);
  dialog.addEventListener('close', () => {
    controller?.abort();
    document.removeEventListener('personal-assistant:status', ownerChanged);
  });

  function screen(title, description, section = defaultEyebrow) {
    dialog.querySelector('.hc-other')?.remove();
    eyebrow.textContent = section;
    heading.textContent = title;
    heading.tabIndex = -1;
    body.replaceChildren();
    if (description) body.append(node('p', description));
    actions.replaceChildren();
    error.textContent = '';
    body.scrollTop = 0;
    dialog.scrollTop = 0;
    heading.focus({ preventScroll: true });
  }

  function choose() {
    screen(
      'Choose where to look',
      'Ori lists the folders directly inside each selected location. You choose which names to send to your Assistant for category ideas.'
    );
    const grid = node('div', '', 'hc-places');
    const assisted = button('Scan with Assistant', () => scan(true), true);
    assisted.append(icon('arrow'));
    const local = button('Scan locally instead', () => scan(false));
    local.className = 'hc-link hc-local-scan';
    local.title = 'Group folders by name and file type without using a model';
    const bar = node('div', '', 'hc-bar');
    const count = node('span', '', 'hc-count');
    count.setAttribute('role', 'status');
    const all = button('Clear all', () => {
      const select = selected.size !== locations.length + homeLocations.length;
      selected.clear();
      if (select) {
        for (const name of locations) selected.add(name.toLowerCase());
        for (const { key } of homeLocations) selected.add(key);
      }
      render();
    });
    all.className = 'hc-link';
    bar.append(count, all);
    function update() {
      count.textContent =
        selected.size + ' of ' + (locations.length + homeLocations.length) + ' selected';
      all.textContent =
        selected.size === locations.length + homeLocations.length ? 'Clear all' : 'Select all';
      all.disabled = reload.disabled;
      assisted.disabled = local.disabled = reload.disabled || !selected.size;
    }
    function location(name, key, art) {
      const place = check(name, selected.has(key), on => {
        if (on) selected.add(key);
        else selected.delete(key);
        update();
      });
      place.prepend(art);
      return place;
    }
    const more = node('div', '', 'hc-home');
    const extra = node('div', '', 'hc-places hc-home-places');
    const header = node('div', '', 'hc-bar');
    const reload = button('Refresh', loadHome);
    reload.className = 'hc-link';
    reload.setAttribute('aria-label', 'Refresh Home folders');
    header.append(node('h3', 'Home folders'), reload);
    const path = node('small', '', 'hc-full-path');
    const hint = node('small');
    hint.setAttribute('role', 'status');
    const render = () => {
      grid.replaceChildren(
        ...locations.map(name => location(name, name.toLowerCase(), placeIcon(name)))
      );
      extra.replaceChildren(
        ...homeLocations.map(({ name, key }) => location(name, key, icon('folder')))
      );
      extra.hidden = !homeLocations.length;
      update();
    };
    async function loadHome() {
      const current = new AbortController();
      controller = current;
      reload.disabled = true;
      update();
      hint.textContent = 'Listing Home folders…';
      try {
        const result = await request('locations', {}, current.signal);
        if (!dialog.open || !body.contains(more)) return;
        const keys = new Set(result.locations.map(item => item.key));
        let removed = false;
        for (const key of selected) {
          if (key.startsWith('home:') && !keys.has(key)) {
            selected.delete(key);
            removed = true;
          }
        }
        // Refreshes and retries must never reselect a folder someone excluded.
        if (!saved.revision && !listedHome) {
          for (const key of keys) selected.add(key);
        }
        listedHome = true;
        homeLocations = result.locations;
        path.textContent = result.home_path;
        render();
        hint.textContent = removed
          ? 'A selected folder changed or disappeared. Review your choices before scanning.'
          : homeLocations.length
            ? ''
            : 'No other available folders in Home.';
      } catch (e) {
        if (!current.signal.aborted) hint.textContent = e.message;
      } finally {
        reload.disabled = false;
        update();
      }
    }
    render();
    more.append(header, path, hint, extra);
    const privacy = node('div', '', 'hc-privacy');
    const privacyText = node('div');
    privacyText.append(
      node('strong', 'Your grouping stays on this device'),
      node(
        'small',
        'Ori won’t open or move files. You decide separately what your Assistant may remember.'
      )
    );
    privacy.append(icon('shield'), privacyText);
    body.append(bar, grid, more, privacy);
    const manual = button('Add categories by hand', () => {
      screen(
        'What interests you?',
        'Add names like Music Production or Travel. No scan or model needed.'
      );
      categoryIdeas(body, actions, error, saved.categories || [], null, choose, labels =>
        saveIdeas(labels)
      );
    });
    manual.className = 'hc-link';
    body.append(manual);
    if (saved?.revision) {
      body.append(
        node(
          'p',
          'A new scan replaces this list and clears Undo. Your corrections follow folders you choose again.'
        )
      );
      actions.append(button('Back', back));
    } else {
      offerOtherSteps();
      actions.append(button('Skip for now', finish));
    }
    actions.append(assisted, local);
    void loadHome();
  }

  async function request(action, data, signal) {
    const result = await categoryRequest(hq, action, data, signal);
    // Reconcile Places after writes and when a lost reply forces a re-read.
    // The signal contains no labels, paths, or permission details.
    if (action === 'open' && saved && saved.revision !== result.revision)
      document.dispatchEvent(new CustomEvent('home-categories:changed', { detail: { hq } }));
    return result;
  }

  // Losing a reply (including Stop) does not mean the write lost the race.
  // Keep the cached review and its permission summary off screen until we
  // have the current local revision. If that read fails, allow only a retry.
  async function refresh(message = '', scanning = false) {
    const previous = saved?.revision;
    screen('Categories', 'Checking for a saved grouping…');
    try {
      saved = await request('open');
    } catch {
      error.textContent =
        'Couldn’t verify saved categories or sharing. Check again before continuing.';
      actions.append(button('Check again', () => run(() => refresh(message, scanning)), true));
      return;
    }
    if (!dialog.open) return;
    if (saved.revision !== previous) {
      assistantStatus = '';
      undoHere = false;
    }
    if (scanning && saved.revision !== previous) {
      review(saved);
      error.textContent = 'The saved grouping changed. Showing the latest results.';
    } else {
      if (saved.revision && !scanning) review(saved);
      else choose();
      error.textContent = message;
    }
    return saved.revision;
  }

  function save(action, data) {
    return run(async () => {
      try {
        const result = await request(action, { revision: saved.revision, ...data });
        if (!dialog.open) return;
        const edit = data.edit;
        if (
          place &&
          (edit?.kind === 'create' || (focusName && ['rename', 'merge'].includes(edit?.kind)))
        )
          focusName = edit.to.trim();
        undoHere = !!focusName && edit?.kind !== 'undo';
        review(result);
      } catch (e) {
        if (dialog.open)
          await refresh(
            'Showing the latest saved categories and sharing. ' +
              (e instanceof TypeError ? 'The connection was interrupted.' : e.message)
          );
      }
    });
  }

  async function scan(withAssistant) {
    assistantStatus = '';
    screen(
      'Looking for folders…',
      'If your computer asks, allow access only to locations you chose.'
    );
    const current = new AbortController();
    controller = current;
    actions.append(
      button('Stop scan', () => {
        current.abort();
        void run(() => refresh('Scan stopped. You can try again.', true));
      })
    );
    try {
      const result = await request(
        withAssistant ? 'scan-discover' : 'scan',
        { revision: saved.revision, roots: [...selected] },
        current.signal
      );
      if (current.signal.aborted || !dialog.open) return;
      const ungrouped = result.folders.some(f => !f.category);
      assistantStatus =
        withAssistant && !ungrouped
          ? 'No ungrouped folders · Nothing sent to the Assistant'
          : 'Local scan · Assistant not used';
      focusName = undefined;
      review(result);
      if (withAssistant && ungrouped) await refine({ fromScan: true });
    } catch (e) {
      if (!current.signal.aborted && dialog.open) {
        await run(() => refresh(e.message, true));
      }
    }
  }

  function pick(names, label) {
    const menu = node('select');
    menu.setAttribute('aria-label', label);
    for (const name of names) {
      const option = node('option', name || 'Ungrouped');
      option.value = name;
      menu.append(option);
    }
    return menu;
  }

  function change(kind, from = '', members = [], cancel = back) {
    const titles = {
      create: 'Create a category',
      rename: 'Rename ' + from,
      merge: 'Merge ' + from,
      split: 'Split ' + from
    };
    screen(
      titles[kind],
      kind === 'split'
        ? 'Choose some folders for the new category. Leave at least one here.'
        : kind === 'merge'
          ? 'All folders in this category will join the one you choose.'
          : 'Choose a distinct name. Your folders won’t move.'
    );
    const field = node('label', kind === 'merge' ? 'Merge into' : 'Category name');
    const input =
      kind === 'merge'
        ? pick(
            saved.categories.filter(n => n !== from),
            'Merge into'
          )
        : node('input');
    if (kind !== 'merge') {
      input.maxLength = 60;
      if (kind === 'rename') input.value = from;
    }
    field.append(input);
    body.append(field);
    const ids = new Set();
    const save = button(
      'Save changes',
      () => edit({ kind, from, to: input.value, ids: [...ids] }),
      true
    );
    const validate = () => {
      save.disabled =
        !input.value.trim() ||
        input.value.trim() === from ||
        (kind === 'split' && (!ids.size || ids.size === members.length));
    };
    input.addEventListener('input', validate);
    if (kind === 'split')
      for (const f of members) {
        body.append(
          folderCheck(f, false, on => {
            if (on) ids.add(f.id);
            else ids.delete(f.id);
            validate();
          })
        );
      }
    validate();
    actions.append(button('Cancel', cancel), save);
    input.focus();
    if (kind === 'rename') input.select();
  }

  function refine({ fromScan = false, matching = false, approved = [], previous = [] } = {}) {
    return run(async () => {
      const action = matching ? 'refine' : 'discover';
      let preview;
      try {
        preview = await request(action + '-preview', { revision: saved.revision });
      } catch (e) {
        await refresh(e.message);
        return;
      }
      const { model, review, options } = preview;
      const { folders, limit, retry_limit: retryLimit, categories = [], examples = [] } = options;
      screen(
        matching ? 'Suggest folder groups' : 'Discover categories',
        matching
          ? 'Review this separate request. Your Assistant will suggest matches only to checked categories. You decide which matches to apply.'
          : 'Choose folder names to send for category ideas. Your Assistant won’t assign any folders.'
      );
      scanIssues(saved);
      const notice = node('div', '', 'hc-provider');
      const destination = node('strong');
      notice.append(
        destination,
        node(
          'div',
          'Only checked names and examples go to the model, up to ' +
            limit +
            ' folders per request. Paths, files and chat history stay private. The provider may retain what you send.'
        ),
        node('small', 'This won’t change Assistant memory.')
      );
      body.append(notice);
      const selection = {
        ids: [],
        categories: false,
        examples: false,
        retry_smaller: false,
        targets: []
      };
      const retry = check('Automatically split large requests if needed', true, update);
      const retryDetail = node('small');
      retry.lastChild.append(retryDetail);
      const allow = button(
        'Allow once',
        () =>
          askAssistant(
            review,
            selection,
            limit,
            action,
            selection.targets.map(i => categories[i])
          ),
        true
      );
      const targets = [];
      if (matching) {
        const section = node('section', '', 'hc-targets');
        section.append(node('h3', 'Categories to use'));
        for (const category of categories) {
          const label = check(category, approved.includes(category), update);
          targets.push(label.firstChild);
          section.append(label);
        }
        body.append(section);
      }
      const list = node('section');
      const bar = node('div', '', 'hc-bar');
      const count = node('span', '', 'hc-count');
      count.setAttribute('role', 'status');
      const all = button('Select all', () => {
        const checked = selection.ids.length !== folders.length;
        for (const input of list.querySelectorAll('input')) input.checked = checked;
        update();
      });
      all.className = 'hc-link';
      bar.append(node('h3', 'Folder names'), count, all);
      list.append(bar);
      const paths = new Map(saved.folders.map(f => [f.id, f.path]));
      const counts = new Map();
      for (const { name } of folders) counts.set(name, (counts.get(name) || 0) + 1);
      const inputs = folders.map(({ id, name }) => {
        const label = check(name, fromScan || previous.includes(id), update);
        // Disambiguate locally without sending paths.
        if (counts.get(name) > 1)
          label.lastChild.append(node('small', 'On this device · ' + paths.get(id)));
        list.append(label);
        return label.querySelector('input');
      });
      function update() {
        selection.ids = folders.filter((_, i) => inputs[i].checked).map(f => f.id);
        selection.targets = targets.flatMap((target, i) => (target.checked ? [i] : []));
        const n = selection.ids.length;
        const requests = Math.ceil(n / limit);
        const tail = n % limit;
        const extra =
          Math.floor(n / limit) * Math.ceil(limit / retryLimit) +
          (tail > retryLimit ? Math.ceil(tail / retryLimit) : 0);
        if (extra && !retry.isConnected) notice.append(retry);
        if (!extra) retry.remove();
        selection.retry_smaller = !!extra && retry.firstChild.checked;
        retryDetail.textContent =
          'Up to ' +
          extra +
          ' extra requests of ' +
          retryLimit +
          ' names or fewer if the model hits a size or time limit.';
        destination.textContent =
          model + ' · ' + requests + (requests === 1 ? ' request' : ' requests');
        allow.textContent = selection.retry_smaller
          ? matching
            ? 'Allow matching'
            : 'Allow discovery'
          : requests > 1
            ? 'Allow ' + requests + ' requests'
            : 'Allow once';
        count.textContent = n + ' selected';
        all.textContent = n === folders.length ? 'Clear all' : 'Select all';
        const tooMany = selection.targets.length > 30;
        allow.disabled = !n || (matching && !selection.targets.length) || tooMany;
        error.textContent = tooMany ? 'Choose up to 30 categories for matching.' : '';
      }
      update();
      body.append(list);
      if ((!matching && categories.length) || examples.length) {
        const context = node('section', '', 'hc-context');
        context.append(node('h3', 'Optional context'));
        const option = (field, title, items) => {
          if (!items.length) return;
          const toggle = check(title, false, on => {
            selection[field] = on;
          });
          const labels = node('span', '', 'hc-examples');
          for (const item of items) labels.append(node('span', item));
          toggle.lastChild.append(labels);
          context.append(toggle);
        };
        if (!matching) option('categories', 'Include category names', categories);
        option(
          'examples',
          'Include examples from my choices',
          examples.map(e => e.name + ' → ' + e.category)
        );
        body.append(context);
      }
      actions.append(button(fromScan ? 'Keep local scan' : 'Cancel', back), allow);
    });
  }

  async function askAssistant(review, selection, limit, action, targets) {
    let total = Math.ceil(selection.ids.length / limit);
    let retries = 0;
    const rows = [];
    const present = failure => {
      if (action === 'discover') {
        screen(
          'Review categories',
          'Edit, combine or remove ideas, or add your own. Saving these names leaves every folder where it is. Matching is optional.'
        );
        body.append(node('small', assistantStatus, 'hc-scan-status'));
        if (failure) body.append(node('p', failure, 'hc-warning'));
        scanIssues(saved);
        categoryIdeas(body, actions, error, saved.categories, rows, back, labels =>
          saveIdeas(labels, selection.ids)
        );
      } else {
        suggestions(rows, targets, failure);
      }
    };
    let completed = 0;
    let reviewed = 0;
    const coverage = () =>
      reviewed +
      ' of ' +
      selection.ids.length +
      (selection.ids.length === 1 ? ' name reviewed' : ' names reviewed');
    screen(
      'Asking your Assistant…',
      'Stop to cancel the remaining requests. The provider may already have received names from the current request.'
    );
    const progress = node('strong', '', 'hc-provider');
    progress.setAttribute('role', 'status');
    body.append(progress);
    const current = new AbortController();
    controller = current;
    actions.append(
      button('Stop', () => {
        current.abort();
        assistantStatus = 'Assistant stopped · ' + coverage();
        void run(() => refresh());
      })
    );
    try {
      let next = review;
      while (completed < total) {
        progress.textContent =
          (retries ? 'Using smaller groups · ' : '') +
          'Request ' +
          (completed + 1) +
          ' of ' +
          total;
        const data = { revision: saved.revision, review: next };
        if (!completed) data.selection = selection;
        const result = await request(completed ? action + '-next' : action, data, current.signal);
        if (current.signal.aborted || !dialog.open) return;
        if (result.retry_count && selection.retry_smaller) {
          total += result.retry_count;
          retries += result.retry_count;
        } else {
          rows.push(...result.suggestions);
          reviewed += result.reviewed;
        }
        completed++;
        next = result.next;
        if (completed < total && !next) throw Error('The Assistant review ended early.');
      }
      assistantStatus =
        'Assistant reviewed ' +
        selection.ids.length +
        (selection.ids.length === 1 ? ' folder name' : ' folder names') +
        ' in ' +
        total +
        (total === 1 ? ' request' : ' requests') +
        (retries ? ' including ' + retries + ' smaller retries' : '');
      present();
    } catch (e) {
      if (current.signal.aborted || !dialog.open) return;
      assistantStatus = 'Assistant review incomplete · ' + coverage();
      // A later provider failure should not lose earlier verified replies.
      // Recheck owner and revision before showing anything from those replies.
      const revision = saved.revision;
      await run(async () => {
        const verified = await refresh(e.message);
        if (dialog.open && rows.length && verified === revision) {
          const message =
            'Request ' +
            (completed + 1) +
            ' failed. You can still review ' +
            (rows.length === 1
              ? 'the earlier suggestion.'
              : 'the ' + rows.length + ' earlier suggestions.');
          present(message);
        }
      });
    }
  }

  function scanIssues(result) {
    const { warnings = [], skipped = [] } = result;
    for (const message of warnings) {
      const old = message === 'Partial results. Some folders or files couldn’t be checked.';
      body.append(
        node(
          'p',
          old ? 'Partial results. Scan again to see what was skipped and why.' : message,
          'hc-warning'
        )
      );
    }
    // Older snapshots store only the display reason. Keep their local
    // sampling details available without treating these as model failures.
    const sampling = issue => ['Depth limit', 'Entry limit'].includes(issue.reason);
    const limits = skipped.filter(sampling);
    const blocked = skipped.filter(issue => !sampling(issue));
    if (blocked.length)
      report(blocked, 'Partial results · ' + blocked.map(issue => issue.reason).join(' · '), true);
    if (limits.length) report(limits, 'Local scan limits · No retry needed', false);

    function report(issues, title, warning) {
      const details = node(
        'details',
        '',
        warning ? 'hc-warning hc-report' : 'hc-results hc-report'
      );
      details.append(node('summary', title));
      if (!warning)
        details.append(
          node(
            'div',
            'Ori sampled file types in large or deep folders. You can still use their names for category ideas.'
          )
        );
      for (const issue of issues) {
        details.append(node('strong', issue.reason), node('div', issue.detail));
        let paths = details;
        if (issue.paths.length > 3) {
          paths = node('details', '', 'hc-results');
          paths.append(
            node(
              'summary',
              'Show ' + (issue.more ? 'first ' : '') + issue.paths.length + ' affected folders'
            )
          );
          details.append(paths);
        }
        for (const path of issue.paths) paths.append(node('div', path, 'hc-full-path'));
      }
      body.append(details);
    }
  }

  function ideaButton(name) {
    const ideas = window.OriAssistantIdeas;
    if (!ideas?.home(hq)) return;
    return button('Ideas for ' + name, () => {
      dialog.close();
      ideas.open(hq, document.getElementById('personalAssistantLauncher'), name);
    });
  }

  function lookOptions() {
    return {
      hq,
      assistantID,
      ideaButton,
      refresh,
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
    };
  }

  function invitation(names, cancel = back) {
    return lookInvitation(lookOptions(), names, cancel);
  }

  function saveIdeas(labels, previous) {
    return run(async () => {
      try {
        saved = await request('add-categories', { revision: saved.revision, labels });
      } catch (e) {
        await refresh(e.message);
        return;
      }
      showSavedIdeas(labels, previous);
    });
  }

  function showSavedIdeas(labels, previous) {
    if (!dialog.open) return;
    const names = labels.filter(name => saved.confirmed?.includes(name));
    if (!names.length) return back();
    const again = () => showSavedIdeas(labels, previous);
    const manage = () => review(saved, { approved: names, previous });
    interests(lookOptions(), names, manage, name =>
      chooseGoal({ ...lookOptions(), hints: previous }, name, again)
    );
  }

  function suggestions(rows, targets, failure = '') {
    screen(
      rows.length ? 'Review matches' : 'No clear matches',
      rows.length
        ? 'Change a category or uncheck a match. Apply saves the checked choices together. Files and Assistant memory stay as they are.'
        : 'Your Assistant left these folders ungrouped. You can still choose categories by hand.'
    );
    body.append(node('strong', assistantStatus, 'hc-provider'));
    if (failure) body.append(node('p', failure, 'hc-warning'));
    scanIssues(saved);
    const proposed = new Set(rows.map(row => row.id));
    const local = saved.folders.filter(f => f.category);
    const remaining = saved.folders.filter(f => !f.category && !proposed.has(f.id));
    const list = (title, folders) => {
      if (!folders.length) return;
      const details = node('details', '', 'hc-results');
      details.append(node('summary', title + ' · ' + folders.length));
      for (const f of folders) details.append(folderInfo(f.path, f.category));
      body.append(details);
    };
    list('Already grouped', local);
    list('Still ungrouped', remaining);
    if (!rows.length) {
      actions.append(button('Back to categories', back, true));
      return;
    }
    body.append(node('h3', 'Assistant suggestions · ' + rows.length));
    const apply = button('Apply selected', () => save('apply', { assignments: chosen() }), true);
    const choices = [];
    const chosen = () =>
      choices
        .filter(row => row.check.checked)
        .map(row => ({ id: row.id, category: row.field.value.trim() }));
    function update() {
      const selected = chosen();
      const invalid = selected.some(
        row => !row.category || /^ungrouped$|^\.{1,2}$|[/\\]/i.test(row.category)
      );
      apply.disabled = !selected.length || invalid;
      error.textContent = invalid
        ? 'Give each checked folder a category name. Avoid paths and the label Ungrouped.'
        : '';
    }
    for (const { id, category, reason } of rows) {
      const f = saved.folders.find(f => f.id === id);
      const group = node('section', '', 'hc-suggestion');
      const field = pick(targets, 'Suggested category for ' + f.path);
      field.value = category;
      field.addEventListener('input', update);
      const folder = node('div', '', 'hc-row');
      const include = node('input');
      include.type = 'checkbox';
      include.checked = true;
      include.setAttribute('aria-label', f.path);
      include.addEventListener('change', () => {
        field.disabled = !include.checked;
        update();
      });
      folder.append(include, folderInfo(f.path));
      choices.push({ id, check: include, field });
      group.append(folder, field, node('small', reason));
      body.append(group);
    }
    update();
    actions.append(button('Discard', back), apply);
  }

  function addFolders(name, folders) {
    screen(
      'Add folders to ' + name,
      'Choose ungrouped folders from your last scan. Files stay in place.' +
        (saved.saved_looks?.includes(name) ? ' Changing this group clears its saved findings.' : '')
    );
    const ids = new Set();
    const add = button(
      'Add folders',
      () => edit({ kind: 'assign', ids: [...ids], to: name }),
      true
    );
    add.disabled = true;
    for (const f of folders) {
      body.append(
        folderCheck(f, false, checked => {
          if (checked) ids.add(f.id);
          else ids.delete(f.id);
          add.disabled = !ids.size;
          add.textContent = ids.size
            ? 'Add ' + ids.size + (ids.size === 1 ? ' folder' : ' folders')
            : 'Add folders';
        })
      );
    }
    actions.append(button('Cancel', back), add);
  }

  function overview(name) {
    const members = saved.folders.filter(f => f.category === name);
    const ungrouped = saved.folders.filter(f => !f.category);
    const related = place.related(members);
    const shared = saved.shared.names?.includes(name);
    screen(
      name,
      shared
        ? 'Your Assistant remembers this category name.'
        : 'Saved locally · Assistant memory is off for this category'
    );
    const status = body.firstElementChild;
    status.className = 'hc-category-status';
    status.prepend(icon(shared ? 'memory' : 'locked'));
    const all = button('All categories', () => {
      focusName = undefined;
      foldersOnly = false;
      back();
    });
    if (!foldersOnly) {
      body.append(invitation([name]));
      const ideas = ideaButton(name);
      if (ideas) body.append(ideas);
    }
    groupRow(name, members, true);
    if (!members.length)
      body.append(
        node(
          'small',
          ungrouped.length
            ? 'No folders yet. Add folders yourself or ask your Assistant to suggest matches.'
            : 'No folders yet. Choose locations to scan or reassign a folder in All categories.',
          'hc-empty'
        )
      );
    const tools = node('div', '', 'hc-bar hc-folder-tools');
    if (ungrouped.length) {
      const add = button('Add folders', () => addFolders(name, ungrouped));
      add.prepend(icon('plus'));
      tools.append(
        add,
        button('Suggest folder groups', () => refine({ matching: true, approved: [name] }))
      );
    } else {
      tools.append(button('Choose locations', choose));
    }
    if (undoHere && saved.can_undo) tools.append(button('Undo', () => edit({ kind: 'undo' })));
    body.append(tools);
    const work = node('section', '', 'hc-related');
    const bar = node('div', '', 'hc-bar');
    bar.append(node('h3', 'Related workspaces'), node('span', String(related.length), 'hc-count'));
    work.append(bar);
    if (!related.length)
      work.append(node('small', 'Workspaces that use these folders will appear here.'));
    for (const { id, name, url } of related) {
      const item = link(name, url);
      item.addEventListener('click', event => {
        if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) prepareVisit(id);
      });
      work.append(item);
    }
    body.append(work);
    if (foldersOnly)
      actions.append(
        button('Category overview', () => {
          foldersOnly = false;
          back();
        })
      );
    actions.append(all, button('Done', finish, true));
  }

  function groupRow(name, members, focused = false, matching) {
    const group = node('section');
    const bar = node('div', '', 'hc-bar');
    bar.append(
      node('h3', focused ? 'Connected folders' : name || 'Ungrouped'),
      node('span', String(members.length), 'hc-count')
    );
    group.append(bar);
    if (focused) {
      group.append(
        node(
          'small',
          'These folders are grouped here on this device. Grouping gives agents no file access.'
        )
      );
      if (members.length && saved.saved_looks?.includes(name))
        group.append(node('small', 'Changing this group clears its saved findings.'));
    }
    if (name) {
      const tools = node('div', '', 'hc-bar hc-edit');
      tools.hidden = true;
      const toggle = button(focused ? 'Edit category' : 'Edit', () => {
        tools.hidden = !tools.hidden;
        toggle.setAttribute('aria-expanded', String(!tools.hidden));
      });
      toggle.className = 'hc-link';
      toggle.setAttribute('aria-label', 'Edit ' + name);
      toggle.setAttribute('aria-expanded', 'false');
      bar.append(toggle);
      group.append(tools);
      const tool = (title, kind) => {
        const b = button(title, () => change(kind, name, members));
        b.setAttribute('aria-label', title + ' ' + name);
        tools.append(b);
      };
      tool('Rename', 'rename');
      if (saved.categories.length > 1) tool('Merge', 'merge');
      if (members.length > 1) tool('Split', 'split');
    }
    if (!name) {
      const assistant = button('Suggest categories', () => refine());
      assistant.className = 'hc-refine';
      bar.append(assistant);
      if (saved.categories.length)
        bar.append(button('Suggest folder groups', () => refine({ matching: true, ...matching })));
      group.append(node('small', 'Where do these belong? You can leave any of them ungrouped.'));
    }
    for (const f of members) {
      const row = node('div', '', 'hc-row');
      const info = folderInfo(f.path);
      const menu = pick([...saved.categories, ''], 'Category for ' + f.path);
      menu.value = name;
      menu.addEventListener('change', () => {
        const to = menu.value;
        menu.value = name;
        void edit({ kind: 'assign', ids: [f.id], to });
      });
      row.append(info, menu);
      group.append(row);
    }
    body.append(group);
  }

  function memory() {
    screen(
      'Assistant memory',
      'Choose names and optional folder locations for later questions. This gives no file or manager access.'
    );
    const names = new Set(saved.shared.names);
    const ids = new Set(saved.shared.locations?.map(f => f.id));
    const note = node(
      'p',
      'Providers allowed in My Memory can receive these details. Revoking stops future sharing here. Past replies stay in your chat.',
      'hc-provider'
    );
    const preview = button('Review provider settings', () => reviewProviderMemory());
    preview.className = 'hc-link';
    note.append(' ', preview);
    body.append(note);
    const share = (names, ids) => save('share', { choices: { names, ids } });
    for (const name of saved.categories) {
      const group = node('section');
      const paths = node('div', '', 'hc-paths');
      const members = saved.folders.filter(f => f.category === name);
      paths.hidden = !names.has(name);
      const toggle = check(name, names.has(name), on => {
        paths.hidden = !on;
        if (on) names.add(name);
        else {
          names.delete(name);
          for (const f of members) ids.delete(f.id);
          paths.querySelectorAll('input').forEach(input => {
            input.checked = false;
          });
        }
      });
      if (members.length) paths.append(node('small', 'Include specific locations (optional)'));
      for (const f of members)
        paths.append(
          folderCheck(f, ids.has(f.id), on => {
            if (on) ids.add(f.id);
            else ids.delete(f.id);
          })
        );
      group.append(toggle, paths);
      body.append(group);
    }
    actions.append(button('Cancel', back));
    if (saved.shared.names?.length) actions.append(button('Revoke all', () => share([], [])));
    actions.append(button('Save sharing', () => share([...names], [...ids]), true));
  }

  function review(result, matching) {
    saved = result;
    homeLocations = result.home_locations || [];
    selected.clear();
    for (const key of result.roots) selected.add(key);
    const { categories, folders, warnings = [] } = result;
    if (ticket) {
      const { category, revision } = ticket;
      ticket = null;
      if (saved.revision === revision && saved.saved_looks?.includes(category)) {
        firstLook(lookOptions(), category);
        return;
      }
      review(result);
      error.textContent = 'These findings changed. Check the latest categories.';
      return;
    }
    if (createOnOpen) {
      createOnOpen = false;
      change('create', '', [], finish);
      return;
    }
    if (focusName && categories.includes(focusName)) {
      if (findingsOnOpen) {
        findingsOnOpen = false;
        firstLook(lookOptions(), focusName);
        return;
      }
      overview(focusName);
      return;
    }
    focusName = undefined;
    screen(
      'Your categories',
      folders.length
        ? folders.length +
            (folders.length === 1 ? ' folder' : ' folders') +
            ' · Saved on this device. Your files stay in place.'
        : !result.roots.length
          ? 'Saved on this device. No folders selected.'
          : warnings.length || result.skipped?.length
            ? 'No folders to show from this scan.'
            : 'No folders found in the selected locations.'
    );
    const statusText =
      assistantStatus ||
      (result.last_refinement_size
        ? 'Last Assistant review · ' + result.last_refinement_size + ' applied'
        : '');
    if (statusText) body.append(node('small', statusText, 'hc-scan-status'));
    scanIssues(result);
    const names = result.shared.names || [];
    const locations = result.shared.locations || [];
    const summary = node('div', '', 'hc-memory');
    summary.setAttribute('role', 'status');
    const status = node(
      'strong',
      names.length ? 'Assistant remembers' : 'Assistant memory sharing is off'
    );
    status.prepend(icon(names.length ? 'memory' : 'locked'));
    summary.append(status);
    if (names.length) {
      summary.append(node('div', names.join(' · ')));
      for (const f of locations) summary.append(folderInfo(f.path, f.category));
      summary.append(node('small', 'Changed names and locations need your approval again.'));
    }
    const tools = node('div', '', 'hc-bar hc-tools');
    if (categories.length && !names.length) tools.append(summary);
    if (names.length) body.append(summary);
    if (categories.length) body.append(invitation(categories));
    if (saved.confirmed?.length)
      tools.append(button('Choose a goal', () => showSavedIdeas(saved.confirmed)));
    tools.append(button('New category', () => change('create')));
    if (result.can_undo) tools.append(button('Undo', () => edit({ kind: 'undo' })));
    body.append(tools);
    const ungrouped = folders.filter(f => !f.category);
    if (ungrouped.length) groupRow('', ungrouped, false, matching);
    for (const name of categories)
      groupRow(
        name,
        folders.filter(f => f.category === name)
      );
    actions.append(button('Choose locations', choose));
    if (categories.length) actions.append(button('Assistant memory', memory));
    actions.append(button('Done', finish, true));
    offerOtherSteps(dialog.querySelector('.pv-eyebrow'));
  }

  void run(() => refresh());
}
