import { playEveryday, walkFromHQ } from './everyday-map.js';
import { openRoles, portrait, renderTeam, roles, teamDraft } from './everyday-team.js';

// A host-written chat card, never a message or an attachment. Only the
// server's opaque reviews go back on confirmation; paths are display only.
const folders = {
  documents: ['Documents', 'Library', 'Find projects and records'],
  downloads: ['Downloads', 'Mailroom', 'Sort new arrivals'],
  desktop: ['Desktop', 'Workbench', 'Organize screenshots and loose files']
};

export function welcomeAllowed({ hq, welcome, seen, search, hash, busy, draft, conversation }) {
  if (!hq || hq !== welcome || seen || hash || busy || draft || conversation) return false;
  const params = new URLSearchParams(search);
  return [...params.keys()].every(
    key =>
      key === 'home' ||
      (key === 'view' && params.get(key) === 'map') ||
      (key === 'quest' && params.get(key) === 'build-hq')
  );
}

export function selectedReviews(rows, checked) {
  return Object.fromEntries(
    rows
      .filter(row => row.review && !row.workspace_id && !row.problem && checked.has(row.key))
      .map(row => [row.key, row.review])
  );
}

export function setupLabel(count) {
  return `Set up ${count} workspace${count === 1 ? '' : 's'}`;
}

// Retry only the original witnesses that still lack a verified workspace.
// A replacement at the same location must never inherit the old selection.
export function setupResult(rows, selected, additions = new Set()) {
  const retry = {};
  const added = [];
  const existing = [];
  const problems = [];
  const next = new Set(additions);
  for (const row of rows) {
    const name = folders[row.key][0];
    if (row.workspace_id) {
      if (row.added) next.add(row.workspace_id);
      (next.has(row.workspace_id) ? added : existing).push(name);
    } else if (selected[row.key]) {
      retry[row.key] = selected[row.key];
      problems.push(`${name}: ${row.problem || 'Not confirmed.'}`);
    }
  }
  const summary = [
    added.length && `Added: ${added.join(', ')}.`,
    existing.length && `Already connected: ${existing.join(', ')}.`,
    ...problems
  ]
    .filter(Boolean)
    .join(' ');
  return { summary, retry, additions: next };
}

async function request(hq, action, extra = {}) {
  const response = await fetch('/api/personal-assistant/everyday-folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hq, action, ...extra })
  });
  if (!response.ok) throw new Error('Quick setup unavailable');
  const result = await response.json();
  if (!Array.isArray(result.folders)) throw new Error('Could not check folders');
  return result.folders.map(row => ({ ...row, models: result.models || [] }));
}

function init() {
  const card = document.getElementById('everydayFolders');
  if (!card) return;
  const title = document.getElementById('everydayTitle');
  const status = document.getElementById('everydayStatus');
  const choices = document.getElementById('everydayChoices');
  const access = document.getElementById('everydayAccess');
  const actions = document.getElementById('everydayActions');
  const panel = window.PersonalAssistantPanel;
  const launcher = document.getElementById('cockpitQuickSetup');
  const transition = window.OriCreationTransition;
  const input = document.getElementById('personalAssistantInput');
  let hq = '';
  let welcome = '';
  let pending = false;
  let generation = 0;
  let timer;
  const shown = new Set();
  function seen(id, record = false) {
    const key = `ori.everyday.welcome.${id}`;
    if (record) shown.add(id);
    try {
      if (record) localStorage.setItem(key, '1');
      return shown.has(id) || localStorage.getItem(key) === '1';
    } catch (_) {
      return shown.has(id);
    }
  }

  // The compact HQ receipt itself owns the drawer until finishWelcome.
  // Only that handoff may retire an existing presentation.
  function otherPresentation() {
    return transition?.blocksReveal() && !(welcome === hq && transition.owner() === 'personal-hq');
  }
  function allowed() {
    return welcomeAllowed({
      hq,
      welcome,
      seen: seen(hq),
      search: panel.arrivalSearch(),
      hash: location.hash,
      busy:
        document.hidden ||
        otherPresentation() ||
        panel.conversationLocked() ||
        window.PersonalAssistantRecipient?.current()?.kind !== 'personal' ||
        window.PersonalAssistantFolderContext?.hasFolder?.() ||
        window.PersonalAssistantLink?.hasLink?.() ||
        document.querySelector(
          '.modal.show, #personalAssistantFolderChooser:not([hidden]), #personalAssistantFolderOffer:not([hidden]), #personalAssistantSecondBrain[data-placement="thread"]:not([hidden])'
        ),
      draft: input.value || panel._state.draft,
      conversation:
        window.PersonalAssistantConversation?.currentId?.() ||
        document.querySelector('#homeAssistantConversation [data-message-role]')
    });
  }
  function close() {
    generation++;
    card.hidden = true;
    choices.replaceChildren();
    actions.replaceChildren();
    pending = false;
  }
  function control(label, run, primary = false) {
    const made = document.createElement('button');
    made.type = 'button';
    made.className = `modern-btn modern-btn-sm modern-btn-${primary ? 'primary' : 'secondary'}`;
    made.textContent = label;
    if (run) made.addEventListener('click', run);
    return made;
  }
  function button(label, run, primary = false) {
    const made = control(label, run, primary);
    actions.append(made);
    return made;
  }
  function later() {
    close();
    input.focus();
  }
  function present() {
    card.hidden = false;
    // Let the drawer own scrolling. Following the conversation tail would
    // hide the heading or the first refused hire on short screens.
    const issue = card.querySelector('.everyday-error:not([hidden])')?.closest('.everyday-role');
    const focus = issue?.querySelector('input[type="text"]') || title;
    focus.focus({ preventScroll: true });
    if (window.PersonalAssistantTranscript)
      window.PersonalAssistantTranscript.revealControl(issue || card, true);
    else (issue || card).scrollIntoView({ block: 'start' });
  }
  // `kept` are the folders still chosen when the person looked at Chrome.
  function review(rows, kept) {
    const checked = new Set();
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = false;
    const ready = rows.every(row => row.workspace_id);
    title.textContent = ready
      ? 'All three workspaces are ready'
      : 'Add everyday folders to your map';
    status.textContent = ready
      ? 'Your managers and permissions are unchanged.'
      : 'Choose the folders you want on Home. Your files stay where they are.';
    const selected = () => selectedReviews(rows, checked);
    const submit = button('', () => void confirm(selected()), true);
    submit.hidden = !rows.some(row => row.review && !row.problem && !row.workspace_id);
    const update = () => {
      const count = Object.keys(selected()).length;
      submit.textContent = setupLabel(count);
      submit.disabled = count === 0;
    };
    for (const row of rows) {
      const [name, building, purpose] = folders[row.key];
      const label = document.createElement('label');
      label.className = 'everyday-folder';
      const preview = document.createElement('span');
      preview.innerHTML = window.OriWorkspaceBuildingArt.svgForVariant(row.key, {
        context: 'chat'
      });
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = row.key;
      box.disabled = Boolean(!row.review || row.workspace_id || row.problem);
      box.checked = !box.disabled && (!kept || kept.has(row.key));
      if (box.checked) checked.add(row.key);
      box.addEventListener('change', () => {
        if (box.checked) checked.add(row.key);
        else checked.delete(row.key);
        update();
      });
      const copy = document.createElement('span');
      const heading = document.createElement('strong');
      heading.textContent = `${name} · ${building}`;
      copy.append(heading);
      if (!row.workspace_id && !row.problem) copy.append(document.createElement('br'), purpose);
      const role = row.hire_review ? 'Open role' : row.manager;
      const existing = row.workspace_id && `Already connected${role ? ` · ${role}` : ''}`;
      for (const line of [row.path, row.problem || existing]) {
        if (!line) continue;
        const note = document.createElement('small');
        note.textContent = line;
        copy.append(note);
      }
      label.append(box, preview, copy);
      choices.append(label);
    }
    update();
    const unplaced = rows.filter(
      row => row.hire_review && window.OriWorkspaceMap?.needsPlacement(row.workspace_id)
    );
    if (unplaced.length)
      button(
        'Retry layout',
        () =>
          void place(rows, setupResult(rows, {}, new Set(unplaced.map(row => row.workspace_id))))
      );
    if (openRoles(rows).length) button('Meet your team', () => team(rows), true);
    if (ready) offerNext(rows, () => review(rows));
    else offerChrome(rows, () => review(rows, checked));
    button(ready ? 'Done' : 'Maybe later', later);
    button('Show me a project folder', () => {
      close();
      window.PersonalAssistantFolder?.openChooser?.();
    });
    present();
  }
  function team(rows, previous, outcome) {
    const drafts = teamDraft(rows, previous);
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = false;
    const problem = rows.some(row => row.hire_problem);
    title.textContent = problem ? 'Check your team' : 'Meet your team';
    const filled = rows
      .filter(row => row.manager)
      .map(row => `${folders[row.key][0]}: ${row.manager}.`);
    status.textContent = [
      `${drafts.length} open role${drafts.length === 1 ? '' : 's'}. Choose who to hire now.`,
      ...filled,
      ...rows
        .filter(row => row.hire_problem && !row.hire_review)
        .map(row => `${folders[row.key][0]}: ${row.hire_problem}`)
    ].join(' ');
    const submit = button('', null, true);
    renderTeam(choices, submit, drafts, hires => void hire(hires));
    button('Maybe later', () => summary(rows));
    if (outcome) replayBuild(rows, outcome);
    present();
  }
  async function hire(hires) {
    if (pending) return;
    pending = true;
    const version = generation;
    for (const field of card.querySelectorAll('input, button, select')) field.disabled = true;
    status.textContent = 'Checking names and roles…';
    try {
      const rows = await request(hq, 'hire', { hires });
      if (generation !== version) return;
      await introduce(rows, true);
      if (generation !== version || !panel.isOpen()) return;
      if (rows.some(row => row.hire_problem) && openRoles(rows).length) team(rows, hires);
      else summary(rows);
    } catch (_) {
      if (generation !== version) return;
      status.textContent = 'Couldn’t confirm the hires. Retry to check the same roles.';
      actions.replaceChildren();
      button('Retry hires', () => void hire(hires), true);
      button('Close', later);
      present();
    } finally {
      if (generation === version) pending = false;
    }
  }
  async function introduce(rows, refresh = false) {
    const version = generation;
    const steps = rows
      .filter(row => row.hired && row.manager)
      .map(row => ({
        ...row,
        title: `${row.manager} · ${roles[row.key].title}`,
        detail: `Hi, I’m ${row.manager}. ${roles[row.key].intro}`
      }));
    const map = window.OriWorkspaceMap;
    const ids = steps.map(row => row.workspace_id);
    const animate =
      ids.length &&
      map?.queueManagers &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    try {
      const home = window.OriHomeCockpit;
      // The refresh draws the saved team. Stage just these new arrivals first
      // so no portrait flashes into place before its walk, even on replay.
      if (animate) map.queueManagers(ids);
      if (refresh && !(await home.refreshQuietly())) return;
      if (!animate || version !== generation || !map.canPresentHQCreation() || !panel.isOpen())
        return;
      home.setView('map');
      await playEveryday({
        steps,
        version,
        current: () => generation === version,
        frame: () => map.framePlaced([hq, ...ids]),
        start: (row, index) => {
          if (index) map.queueManagers(ids.slice(index));
          return walkFromHQ(hq, row);
        }
      });
    } catch (_) {
      // The receipt below also works without motion, portraits or a mounted map.
    } finally {
      if (animate) map.queueManagers([]);
    }
  }
  function summary(rows) {
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = true;
    const count = openRoles(rows).length;
    title.textContent = 'Your team';
    status.textContent = count
      ? `${count} open role${count === 1 ? '' : 's'}. Return to Quick setup anytime.`
      : 'Your saved workspaces and managers.';
    for (const row of rows) {
      if (!row.workspace_id && !row.hire_problem) continue;
      const line = document.createElement('div');
      line.className = 'everyday-receipt';
      const heading = document.createElement('strong');
      heading.textContent = `${folders[row.key][0]} · ${row.manager || (row.hire_review ? 'Open role' : 'Check workspace')}`;
      if (row.manager) line.append(portrait(row.manager, row.character));
      line.append(heading);
      if (row.hired || row.hire_problem) {
        const note = document.createElement('small');
        note.textContent = row.hire_problem || roles[row.key].intro;
        line.append(note);
      }
      choices.append(line);
    }
    if (count) button('Meet your team', () => team(rows));
    if (
      rows.some(row => row.hired) &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      button('Replay introductions', async () => {
        await introduce(rows);
        if (!card.hidden) present();
      });
    offerNext(rows, () => summary(rows));
    button('Done', later);
    present();
  }
  function offerNext(rows, back) {
    const downloads = rows.find(row => row.key === 'downloads' && row.look_review);
    if (downloads) button('Review Downloads first look', () => reviewLook(downloads, back));
    offerChrome(rows, back);
    const ids = rows.map(row => row.workspace_id).filter(Boolean);
    if (ids.length)
      button('Explore my map', () => {
        panel.close({ restoreFocus: false });
        window.OriHomeCockpit.setView('map');
        window.OriWorkspaceMap.framePlaced(ids);
        document.getElementById('cockpitMap')?.focus();
      });
  }
  // Chrome is offered as soon as Downloads has its workspace, hired manager or
  // not. The button waits, hidden, for Ori to say there is something to offer.
  let chrome;
  function offerChrome(rows, back) {
    if (!rows.some(row => row.key === 'downloads' && row.workspace_id)) return;
    const entry = button('Connect Chrome to Downloads');
    entry.hidden = true;
    chrome ??= import('./everyday-chrome.js').then(({ chromeOffer }) =>
      chromeOffer({ card, title, status, choices, actions, access, control, present })
    );
    chrome.then(
      offer => offer.offer(entry, back),
      () => (chrome = null) // the card is as it was; the next one tries again
    );
  }
  function reviewLook(row, back) {
    title.textContent = 'Let your manager look around Downloads?';
    status.textContent = `${row.manager} will get listing tools for ${row.path}. A first-look ticket checks names, structure and metadata. A configured model may receive those details. No file contents, indexing, monitoring or changes.`;
    access.hidden = true;
    choices.replaceChildren();
    actions.replaceChildren();
    button(
      'Allow and start first look',
      async () => {
        const version = generation;
        actions.replaceChildren();
        status.textContent = 'Opening the first-look ticket…';
        const response = await fetch(
          `/api/workspaces/${encodeURIComponent(row.workspace_id)}/folder-manager-look`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ agent: row.manager, link: row.look_review })
          }
        ).catch(() => null);
        if (version !== generation) return;
        title.textContent = response?.ok ? 'First look started' : 'Couldn’t confirm the first look';
        status.textContent =
          'Check the Downloads workspace for the saved ticket before trying again.';
        row.look_review = '';
        button('Back to setup', back);
        present();
      },
      true
    );
    button('Not now', back);
    present();
  }
  function replayBuild(rows, outcome) {
    if (outcome.additions.size && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      button(
        'Replay construction',
        () =>
          void construction(
            rows.filter(row => outcome.additions.has(row.workspace_id)),
            true
          )
      );
  }
  function result(rows, outcome, layoutFailed = false) {
    if (!layoutFailed && !Object.keys(outcome.retry).length && openRoles(rows).length)
      return team(rows, null, outcome);
    title.textContent = Object.keys(outcome.retry).length
      ? 'Some folders still need attention'
      : 'Your map is ready';
    choices.replaceChildren();
    actions.replaceChildren();
    status.textContent = outcome.summary;
    access.hidden = true;
    if (Object.keys(outcome.retry).length) {
      button(
        `Retry ${Object.keys(outcome.retry)
          .map(key => folders[key][0])
          .join(', ')}`,
        () => void confirm(outcome.retry, outcome.additions),
        true
      );
    }
    if (layoutFailed) {
      title.textContent = 'Workspaces saved';
      status.textContent += ' Placement couldn’t be confirmed. Retry just the layout.';
      button('Retry layout', () => void place(rows, outcome), true);
    }
    if (!layoutFailed) replayBuild(rows, outcome);
    if (openRoles(rows).length) button('Meet your team', () => team(rows));
    offerNext(rows, () => result(rows, outcome, layoutFailed));
    button('Done', later);
    present();
  }
  async function construction(built, replay = false) {
    const version = generation;
    const map = window.OriWorkspaceMap;
    const ids = built.map(row => row.workspace_id);
    try {
      await playEveryday({
        steps: built.map(row => ({
          ...row,
          title: `Building ${folders[row.key][0]}`,
          detail: folders[row.key][1]
        })),
        version,
        current: () => generation === version,
        frame: () => map.framePlaced([hq, ...ids]),
        start: (row, index) => {
          map.queueBuildings(ids.slice(index + 1));
          return map.playAssembly(row.workspace_id);
        }
      });
    } catch (_) {
      // A missing renderer never changes the saved result.
    } finally {
      map?.queueBuildings([]);
      if (replay && version === generation && panel.isOpen()) present();
    }
  }
  async function place(rows, outcome, built = []) {
    const ids = rows.map(row => row.workspace_id).filter(id => outcome.additions.has(id));
    if (!ids.length) return result(rows, outcome);
    const version = generation;
    const current = () => generation === version && panel.isOpen() && !transition?.blocksReveal();
    const map = window.OriWorkspaceMap;
    const home = window.OriHomeCockpit;
    for (const field of actions.querySelectorAll('button')) field.disabled = true;
    status.textContent = 'Finding room on your map…';
    let saved = false;
    try {
      if (!current() || !map?.canPresentHQCreation()) return;
      home.setView('map');
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        map.queueBuildings(built.map(row => row.workspace_id));
      if (!(await home.refreshQuietly()) || !current()) return;
      saved = await map.placeAdditions(ids, current);
    } catch (_) {
      // Layout and presentation can never turn a confirmed workspace into
      // a second creation request. Retry reads the shared layout first.
    } finally {
      if (saved && current()) await construction(built);
      else map?.queueBuildings([]);
      if (version === generation && panel.isOpen()) result(rows, outcome, !saved);
    }
  }
  async function confirm(selected, additions) {
    if (pending || !Object.keys(selected).length) return;
    pending = true;
    const version = generation;
    for (const field of card.querySelectorAll('input, button')) field.disabled = true;
    status.textContent = 'Checking your selections…';
    try {
      const rows = await request(hq, 'setup', { selected });
      if (version === generation)
        await place(
          rows,
          setupResult(rows, selected, additions),
          rows.filter(row => row.added && !additions?.has(row.workspace_id))
        );
    } catch (_) {
      if (version !== generation) return;
      status.textContent = 'Couldn’t confirm the result. Retry to check these same folders.';
      actions.replaceChildren();
      button('Retry', () => void confirm(selected, additions), true);
      button('Close', later);
      present();
    } finally {
      if (version === generation) pending = false;
    }
  }
  async function open(manual = false) {
    if (pending || !hq || otherPresentation() || (!manual && !allowed())) return;
    void window.CharacterCatalog?.load();
    const version = ++generation;
    pending = true;
    try {
      if (manual) {
        if (welcome === hq) window.PersonalAssistantHQCard.finishWelcome();
        if (!panel.isOpen() && !panel.open(launcher, { focus: false, preserveConversation: true }))
          return;
        title.textContent = 'Quick setup';
        status.textContent = 'Checking your folders…';
        choices.replaceChildren();
        actions.replaceChildren();
        access.hidden = true;
        present();
      }
      const rows = await request(hq, 'review');
      if (version !== generation || (!manual && !allowed())) return;
      if (!manual) window.PersonalAssistantHQCard.finishWelcome();
      if (
        !panel.isOpen() &&
        !panel.open(document.getElementById('personalAssistantLauncher'), {
          focus: false,
          preserveConversation: true
        })
      )
        return;
      seen(hq, true);
      review(rows);
    } catch (_) {
      // The existing HQ welcome remains usable when the review is unavailable.
      if (manual && version === generation) {
        status.textContent =
          'Couldn’t check folders. Open Quick setup on the computer running Ori.';
        button('Retry', () => void open(true));
        button('Close', later);
      }
    } finally {
      if (version === generation) pending = false;
    }
  }
  function schedule() {
    // The Vault handoff now owns the HQ receipt. Quick setup remains an
    // explicit choice; never replace the user's unfinished decision.
    if (document.querySelector('[data-private-start]')) return;
    if (!welcome || welcome !== hq || seen(hq) || timer) return;
    timer = setTimeout(() => {
      timer = null;
      void open();
    }, 1000);
  }
  function relationship(pa) {
    const next = pa?.state === 'active' ? pa.hq_workspace_id : '';
    if (next !== hq) close();
    hq = next;
    schedule();
  }
  document.addEventListener('personal-assistant:hq-receipt', event => {
    welcome = event.detail?.welcome;
    schedule();
  });
  document.addEventListener('personal-assistant:status', event =>
    relationship(event.detail.personalAssistant)
  );
  launcher?.addEventListener('click', () => void open(true));
  for (const event of [
    'personal-assistant:conversation-loading',
    'personal-assistant:sent',
    'personal-assistant:folder-started',
    'personal-assistant:closed'
  ])
    document.addEventListener(event, close);
  relationship(panel?._state.personalAssistant);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
