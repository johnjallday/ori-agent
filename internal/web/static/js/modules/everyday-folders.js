import { assistantIdeas } from './assistant-ideas.js';
import { discoveryView, openWorkspaceDraft, workspaceIdeas } from './workspace-discovery.js';
import { deferDiscovery } from './project-discovery.js';
import { playEveryday, walkFromHQ } from './everyday-map.js';
import { openRoles, portrait, renderTeam, roleOf, teamDraft } from './everyday-team.js';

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

export function setupLabel(count, verb = 'Set up') {
  return `${verb} ${count} workspace${count === 1 ? '' : 's'}`;
}

// A found folder has its own name; the three have theirs here. Text only.
export function nameOf(row) {
  return folders[row.key]?.[0] || row.name || 'This folder';
}

// A hire answers from the saved workspaces, so what only the scan knew about a
// place comes from the list on the card. A place the answer leaves out keeps its
// line, except one whose open role is gone with its workspace.
export function hiredRows(answered, places) {
  const known = new Map(places.map(row => [row.key, row]));
  const rows = answered.map(row => {
    const { name, holds, note, suggested, label, why } = known.get(row.key) || {};
    return { ...row, name: row.name || name, holds, note, suggested, label, why };
  });
  const keys = new Set(rows.map(row => row.key));
  return [...rows, ...places.filter(row => !keys.has(row.key) && !row.hire_review)];
}

// Whose first look waits for the person here. Downloads has its own button.
export function waitingLooks(rows) {
  return rows.filter(row => !folders[row.key] && row.workspace_id && row.look_review);
}

export function lookLine(state, waiting = false) {
  if (!state) return '';
  return (
    {
      looking: waiting ? 'Waiting to look.' : 'First look in progress.',
      failed: 'The first look didn’t finish. Open the workspace to see why.'
    }[state] || 'The first look’s report is in the workspace.'
  );
}

// What became of a press on Allow. `now` is the place's row read afterwards, {}
// when it is no longer one and null when nothing could be read: an answer can be
// lost after the ticket is saved, and a look can fail after it was accepted.
export function lookOutcome(name, ok, now) {
  const state = now?.look_state;
  if (state === 'failed') return ['The first look didn’t finish', lookLine(state)];
  if (state)
    return [
      now.look_waiting ? 'The first look waits its turn' : 'First look started',
      state === 'looking'
        ? `Its ticket is in the ${name} workspace. The report will be there too.`
        : `Its report is in the ${name} workspace.`
    ];
  if (now && !ok)
    return [
      'The first look didn’t start',
      `Nothing was listed. Check the ${name} folder and its manager, then try again.`
    ];
  return [
    ok ? 'First look started' : 'Couldn’t confirm the first look',
    `Check the ${name} workspace for the saved ticket before trying again.`
  ];
}

// What a place's row says of its role and its look. A later offer has to name
// the manager and folder it is for now, not the ones it opened with.
export function freshRole(row, now) {
  // A place that is gone, or could not be read, keeps its line and offers nothing.
  row.look_review = row.look_state = '';
  if (!now?.key) return;
  const fields =
    'manager character path hire_review manager_name brief existing look_review look_state look_waiting';
  for (const field of fields.split(' ')) row[field] = now[field];
}

// What a scan's list shows and where. A tick is only recommended by the server;
// a refused or connected place stays in sight, the rest wait under More found.
// What the assistant suggested has its own section, whatever became of it.
export function foundPlaces(rows) {
  const found = rows.filter(row => !folders[row.key] && !row.suggested);
  const near = row => row.ticked || row.workspace_id || (row.problem && !row.holds);
  return {
    main: found.filter(near),
    more: found.filter(row => !near(row)),
    suggested: rows.filter(row => row.suggested)
  };
}

// What the question says is read, sent and never done. `model` is the one the
// folder names would go to; without one nothing is said about an AI.
export function questionParts(model) {
  return [
    [
      'What Ori reads',
      [
        'Folder names, and how many projects of each kind are inside.',
        'The names of apps Ori knows.'
      ]
    ],
    model && [
      'What is sent to the AI',
      [
        `Folder names from the top two levels, and how many projects of each kind they hold, go to ${model}, so your assistant can suggest what to add.`
      ]
    ],
    [
      'What never happens',
      [
        model
          ? 'No file is opened. File names and what is inside files are never sent.'
          : 'No file is opened.',
        'Nothing is added until you choose it.'
      ]
    ]
  ].filter(Boolean);
}

// Why the assistant's section holds no folder. A scan whose question named no
// model has no such section.
export function suggestionsLine(state) {
  return {
    nothing: 'Your assistant has nothing else to suggest.',
    unavailable: 'Your assistant’s suggestions are not available right now. Look again to retry.',
    stopped: 'You stopped the look before your assistant could suggest anything.',
    full: 'This list is full, so your assistant’s suggestions are not shown.'
  }[state];
}

// The line under a scan's list, one sentence each.
export function scanLines(scan) {
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  return [
    scan.end === 'stopped' && 'You stopped the look early. This is what Ori found until then.',
    scan.end === 'limit' && 'Time ran out before Ori saw everything. This is what it found.',
    scan.nothing && `${plural(scan.nothing, 'folder', 'folders')} held nothing Ori recognises.`,
    scan.more && `${plural(scan.more, 'more place is', 'more places are')} not listed here.`,
    scan.left_out?.length && `Not looked at: ${scan.left_out.join(', ')}.`,
    scan.apps?.length && `Apps found: ${scan.apps.join(', ')}.`
  ].filter(Boolean);
}

// A scan answers one JSON line at a time; the last one is its result.
export async function readLines(response, onLine) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    text += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = text.split('\n');
    text = done ? '' : lines.pop();
    for (const line of lines) if (line.trim()) onLine(JSON.parse(line));
    if (done) return;
  }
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
    const name = nameOf(row);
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

async function send(hq, action, extra = {}, signal) {
  const response = await fetch('/api/personal-assistant/everyday-folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ hq, action, ...extra }),
    signal
  });
  if (!response.ok) throw new Error('Quick setup unavailable');
  return response;
}

// First steps never supplies a reader. Keep only the three known roots'
// availability and identity checks. The optional Music handoff gets an opaque
// token for this survey, never a path or an automatic folder selection.
export const everydayKeys = ['downloads', 'documents', 'desktop'];
export { request as everydayRequest };

export async function scanWorkspaceHints(hq, signal, progress, onScan) {
  let result;
  await readLines(await send(hq, 'scan', {}, signal), line => {
    if (line.progress) progress(line.progress);
    if (line.scan) result = { ...line.scan, folders: line.folders };
  });
  if (!result || (result.hints != null && !Array.isArray(result.hints)))
    throw new Error('No scan result');
  const roots = everydayKeys.flatMap(key => {
    const row = result.folders?.find(item => item.key === key);
    if (!row) return [];
    return [
      {
        key,
        review: row.review,
        problem: row.problem,
        note: row.note,
        linked: !!row.workspace_id,
        ...(!result.end && row.review && !row.problem && !row.workspace_id
          ? {
              observation: {
                key,
                files: row.loose_files || 0,
                shots: row.screenshots || 0,
                projects: row.projects || 0
              }
            }
          : {})
      }
    ];
  });
  if (result.end !== 'stopped' && result.token) onScan?.(result.token);
  return { end: result.end, ideas: workspaceIdeas(result.hints), roots };
}

function rowsOf(result) {
  if (!Array.isArray(result?.folders)) throw new Error('Could not check folders');
  return result.folders.map(row => ({
    ...row,
    models: result.models || [],
    agents: result.agents || []
  }));
}

async function request(hq, action, extra) {
  return rowsOf(await (await send(hq, action, extra)).json());
}

// The three folders, and the model the question has to name, if any.
// Why the question is back. The server also asks again when only its own proof is
// gone, as after a restart: the model is then the one already named.
export function askedAgain(before, now) {
  return before === now
    ? 'Ori has to ask you again. No folder name was sent.'
    : 'Your assistant’s model changed, so no folder name was sent. Choose again.';
}

async function check(hq) {
  const answer = await (await send(hq, 'review')).json();
  return { rows: rowsOf(answer), reader: answer.reader || null };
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
  let receipt = false;
  const ideas = assistantIdeas({
    panel,
    input,
    owner: () => hq,
    returnToMap,
    canReview: () => !pending && (card.hidden || receipt),
    dismissReceipt: () => {
      if (!card.hidden && receipt) close();
    },
    reviewTeam
  });
  let welcome = '';
  let pending = false;
  let generation = 0;
  let timer;
  // The scan under way, its last result, and the places that result listed.
  let looking;
  let scan = null;
  let places = [];
  // What was typed for each open role, until the card closes.
  let drafted = [];
  // The model the question named, with the server's review of it. A scan sends
  // the review back; the server sends folder names to that model or to none.
  let reader = null;
  const computer = /Mac/.test(navigator.platform) ? 'Mac' : 'computer';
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
  // Nothing looks through the home folder while nobody is watching.
  function stopLooking() {
    looking?.abort();
    looking = null;
  }
  function close() {
    ideas.hide();
    generation++;
    stopLooking();
    scan = null;
    places = [];
    drafted = [];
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
  function present(isReceipt = false) {
    receipt = isReceipt;
    ideas.hide();
    card.hidden = false;
    // Let the drawer own scrolling. Following the conversation tail would
    // hide the heading or the first refused hire on short screens.
    const issue = card.querySelector('.everyday-error:not([hidden])')?.closest('.everyday-role');
    const focus =
      issue?.querySelector('details[open] textarea') ||
      issue?.querySelector('input[type="text"]:not([hidden])') ||
      issue?.querySelector('select') ||
      title;
    focus.focus({ preventScroll: true });
    if (window.PersonalAssistantTranscript)
      window.PersonalAssistantTranscript.revealControl(issue || card, true);
    else (issue || card).scrollIntoView({ block: 'start' });
  }
  function element(tag, text, className) {
    const made = document.createElement(tag);
    if (text) made.textContent = text;
    if (className) made.className = className;
    return made;
  }
  const discovery = discoveryView({
    title,
    status,
    choices,
    actions,
    access,
    element,
    control,
    button,
    present,
    close: later,
    owner: () => hq,
    finish: () => panel.close({ restoreFocus: false })
  });
  function discover(rows, selected) {
    const details = scanLines(scan);
    const note = suggestionsLine(scan.suggestions);
    if (note) details.push(note);
    discovery.results({
      ideas: workspaceIdeas(scan.hints, rows),
      survey: scan.end !== 'stopped' ? scan.token : undefined,
      notice: [scan.end && details[0], scan.suggestions === 'unavailable' && note]
        .filter(Boolean)
        .join(' '),
      details,
      folders: () => review(rows, selected),
      again: () => void look()
    });
  }
  // Only an explicit Find my projects opens this question. No consent
  // survives the card. A changed reader must be reviewed again.
  function question(again = '', includeReader = Boolean(reader)) {
    scan = null;
    places = [];
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = true;
    title.textContent = `Let Ori look at your ${computer}?`;
    status.textContent =
      again ||
      'This one-time search checks your home folder and installed apps to suggest workspaces. It won’t link folders or save interests.';
    const include = element('input');
    include.type = 'checkbox';
    include.checked = includeReader && Boolean(reader);
    if (reader) {
      const choice = element('label', '', 'everyday-include');
      choice.append(include, 'Include suggestions from my assistant');
      choices.append(choice);
    }
    const scope = element('div');
    const explain = () => {
      scope.replaceChildren();
      for (const [heading, lines] of questionParts(include.checked && reader?.model)) {
        const list = element('ul');
        list.append(...lines.map(line => element('li', line)));
        scope.append(element('h4', heading), list);
      }
      if (reader && !include.checked)
        scope.append(
          element('small', 'Local search only. No folder names or project counts go to a model.')
        );
    };
    include.addEventListener('change', explain);
    explain();
    choices.append(scope);
    if (computer === 'Mac')
      choices.append(element('small', 'macOS may ask you about Desktop, Documents and Downloads.'));
    button(
      'Allow',
      () => {
        deferDiscovery(hq);
        if (!include.checked) reader = null;
        void look();
      },
      true
    );
    button('Choose interests instead', () => {
      deferDiscovery(hq);
      discovery.choose(() => question(again, include.checked));
    });
    button('Not now', () => {
      deferDiscovery(hq);
      panel.close();
    });
    present();
  }
  async function look(foldersOnly = false) {
    stopLooking();
    const version = ++generation;
    pending = false; // whatever was under way answers to an older generation
    const run = (looking = new AbortController());
    scan = null;
    places = [];
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = true;
    title.textContent = `Looking at your ${computer}…`;
    const reading = 'Names and counts only. No file is opened.';
    status.textContent = reading;
    const bar = element('progress');
    bar.setAttribute('aria-label', 'Folders looked at');
    // Not a live region: it changes too often to be read out.
    const count = element('small');
    choices.append(bar, count);
    // The scan answers a stop with what it found. If the server can't be told,
    // going away ends it as well. Before the scan has started there is nothing
    // there to stop, so an early press waits for its first line.
    let started = false;
    const end = () => void send(hq, 'stop').catch(() => run.abort());
    const stop = button('Stop', () => {
      stop.disabled = true;
      stop.textContent = 'Stopping…';
      if (started) end();
    });
    present();
    let answer;
    try {
      const named = reader ? { reader: reader.review } : {};
      await readLines(await send(hq, 'scan', named, run.signal), line => {
        if (version !== generation) return;
        if (line.started) {
          started = true;
          if (stop.disabled) end();
          return;
        }
        if (line.reading) {
          status.textContent = 'Your assistant is reading the folder names…';
          count.textContent = line.reading;
          bar.setAttribute('aria-label', 'Your assistant is reading');
          // No share of a turn is ever known. Without motion the bar stays full.
          if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) bar.value = bar.max;
          else bar.removeAttribute('value');
          return;
        }
        if (!line.progress) {
          answer = line;
          return;
        }
        const { folder, done, total, waiting } = line.progress;
        if (total) {
          bar.max = total;
          bar.value = done;
        }
        count.textContent = `${total ? `${done} of ${total} · ` : ''}${folder}`;
        const said = waiting
          ? `Waiting for ${folder} to open. If macOS is asking about it, answer there and Ori goes on.`
          : reading;
        if (status.textContent !== said) status.textContent = said;
      });
      if (version !== generation) return;
      if (answer?.ask) {
        const now = await check(hq);
        if (version !== generation) return;
        looking = null;
        const why = askedAgain(reader?.model, now.reader?.model);
        reader = now.reader;
        return question(why);
      }
      const rows = rowsOf(answer);
      scan = answer.scan;
      places = rows.filter(row => !folders[row.key]);
      looking = null;
      if (foldersOnly) review(rows);
      else discover(rows);
    } catch (_) {
      if (version === generation) await fallBack(version);
    }
  }
  // A scan failure still leaves the everyday folders available.
  async function fallBack(version) {
    looking = null;
    const failed = `Ori couldn’t look at your ${computer}.`;
    try {
      const rows = await request(hq, 'review');
      if (version !== generation) return;
      review(rows);
      status.textContent = `${failed} ${status.textContent}`;
      button('Try again', () => question());
      button('Choose interests instead', () => discovery.choose(() => question()));
    } catch (_) {
      if (version !== generation) return;
      choices.replaceChildren();
      actions.replaceChildren();
      status.textContent = `${failed} Open Quick setup on the computer running Ori.`;
      button('Choose interests instead', () => discovery.choose(later));
      button('Retry', () => void look(), true);
      button('Close', later);
      present();
    }
  }
  // A draft carries only the editable words. Neither the folder grants nor
  // the scan's review tokens enter the ordinary creation or note dialogs.
  function previewProject(rows, checked, projects) {
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = true;
    title.textContent = 'Preview a project';
    status.textContent = 'Use these names as a starting point. No folders will be linked or moved.';
    for (const project of projects)
      choices.append(element('small', project.path || nameOf(project)));
    const field = (tag, label, length, value) => {
      const wrap = element('label', label, 'everyday-project-field');
      const input = element(tag);
      input.className = 'form-control';
      input.maxLength = length;
      input.value = value.slice(0, length);
      wrap.append(input);
      choices.append(wrap);
      return input;
    };
    const name = field(
      'input',
      'Workspace name',
      120,
      projects.map(row => row.label || nameOf(row)).join(' & ')
    );
    const goal = field('textarea', 'Goal (optional)', 300, '');
    goal.rows = 2;
    const reviewDraft = button(
      'Review workspace',
      () => {
        if (openWorkspaceDraft(reviewDraft)) panel.close({ restoreFocus: false });
        else
          status.textContent =
            'Your draft is still here. Check for a previous request in Add workspace, or keep this as a note.';
      },
      true
    );
    const note = button('Keep as a note', () => {
      const text = [name.value.trim(), goal.value.trim()].filter(Boolean).join('\n');
      note.dataset.projectNote = text;
      if (!window.OriHomeCockpit?.draftProjectNote?.(note)) {
        status.textContent = 'Finish the note already in Quick note before starting another.';
        return;
      }
      panel.close({ restoreFocus: false });
    });
    const update = () => {
      reviewDraft.disabled = note.disabled = !name.value.trim();
      reviewDraft.dataset.projectName = name.value.trim();
      reviewDraft.dataset.projectGoal = goal.value.trim();
    };
    for (const field of [name, goal]) field.addEventListener('input', update);
    update();
    button('Back to suggestions', () => review(rows, checked));
    present();
  }

  // `kept` are the folders still chosen when the person looked at Chrome.
  function review(rows, kept) {
    const checked = new Set();
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = false;
    const everyday = rows.filter(row => folders[row.key]);
    const ready = everyday.every(row => row.workspace_id);
    const open = rows.some(row => row.review && !row.problem && !row.workspace_id);
    title.textContent = scan
      ? 'Add folders to your map'
      : ready
        ? 'All three workspaces are ready'
        : 'Add everyday folders to your map';
    status.textContent = scan
      ? open
        ? 'Check folders to link them to your map, or preview a project without linking. Your files stay where they are.'
        : 'There is nothing new to add.'
      : ready
        ? 'Your managers and permissions are unchanged.'
        : 'Choose the folders you want on Home. Your files stay where they are.';
    const selected = () => selectedReviews(rows, checked);
    const submit = button('', () => void confirm(selected()), true);
    submit.hidden = !open;
    const projects = () => rows.filter(row => !folders[row.key] && checked.has(row.key));
    const group =
      scan && button('Preview as one project', () => previewProject(rows, checked, projects()));
    const update = () => {
      if (group) group.hidden = projects().length < 2;
      const count = Object.keys(selected()).length;
      submit.textContent = setupLabel(count, scan ? 'Add' : 'Set up');
      submit.disabled = count === 0;
    };
    const add = (row, into) => {
      const [name, building, purpose] = folders[row.key] || [nameOf(row)];
      const label = document.createElement('label');
      label.className = 'everyday-folder';
      const preview = document.createElement('span');
      // A found folder's key and name never choose its art.
      preview.innerHTML = window.OriWorkspaceBuildingArt.svgForVariant(
        building ? row.key : 'neutral',
        { context: 'chat' }
      );
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = row.key;
      box.disabled = Boolean(!row.review || row.workspace_id || row.problem);
      box.checked = !box.disabled && (kept ? kept.has(row.key) : Boolean(building || row.ticked));
      if (box.checked) checked.add(row.key);
      box.addEventListener('change', () => {
        if (box.checked) checked.add(row.key);
        else checked.delete(row.key);
        update();
      });
      const copy = document.createElement('span');
      const heading = document.createElement('strong');
      heading.textContent = [name, building || row.label].filter(Boolean).join(' · ');
      copy.append(heading);
      // The assistant's words, as text and nothing else.
      if (row.why) copy.append(element('span', row.why, 'everyday-why'));
      if (purpose && !row.workspace_id && !row.problem)
        copy.append(document.createElement('br'), purpose);
      const role = row.hire_review ? 'Open role' : row.manager;
      const existing = row.workspace_id && `Already connected${role ? ` · ${role}` : ''}`;
      for (const line of [
        [row.holds, row.note].filter(Boolean).join('. '),
        row.path,
        row.problem || existing
      ]) {
        if (!line) continue;
        const note = document.createElement('small');
        note.textContent = line;
        copy.append(note);
      }
      label.append(box, preview, copy);
      into.append(label);
      if (scan && !building && !box.disabled) {
        const draft = control('Preview project', () => previewProject(rows, checked, [row]));
        draft.classList.add('everyday-preview');
        draft.setAttribute('aria-label', `Preview project · ${name}`);
        into.append(draft);
      }
    };
    if (scan) choices.append(element('h4', 'Everyday folders'));
    for (const row of everyday) add(row, choices);
    if (scan) {
      const { main, more, suggested } = foundPlaces(rows);
      choices.append(element('h4', `Found on this ${computer}`));
      for (const row of main) add(row, choices);
      if (!main.length && !more.length)
        choices.append(element('p', 'No other folder with projects Ori recognises.'));
      if (scan.suggestions) {
        choices.append(element('h4', 'Suggested by your assistant'));
        for (const row of suggested) add(row, choices);
        const why = !suggested.length && suggestionsLine(scan.suggestions);
        if (why) choices.append(element('p', why));
      }
      if (more.length) {
        const rest = element('details', '', 'everyday-more');
        rest.append(element('summary', `More found (${more.length})`));
        for (const row of more) add(row, rest);
        rest.open = !main.length || more.some(row => checked.has(row.key));
        choices.append(rest);
      }
      const foot = element('div', '', 'everyday-scan');
      foot.append(...scanLines(scan).map(line => element('small', line)));
      choices.append(foot);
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
    offerLooks(rows, () => review(rows, checked));
    if (ready) offerNext(rows, () => review(rows, checked));
    else offerChrome(rows, () => review(rows, checked));
    if (scan) {
      button('Back to workspace ideas', () => discover(rows, checked));
      button('Look again', () => void look(true));
    }
    button(ready && !open ? 'Done' : 'Maybe later', later);
    if (!scan && document.querySelector('[data-first-activity]'))
      button('Choose a first activity', () => {
        panel.close({ restoreFocus: false });
        document.querySelector('[data-first-activity]').click();
      });
    button('Show me a project folder', () => {
      close();
      window.PersonalAssistantFolder?.openChooser?.();
    });
    present();
  }
  function team(rows, previous, outcome) {
    const drafts = teamDraft(rows, previous, drafted);
    drafted = drafts;
    choices.replaceChildren();
    actions.replaceChildren();
    access.hidden = false;
    const problem = rows.some(row => row.hire_problem);
    title.textContent = problem ? 'Check your team' : 'Meet your team';
    const filled = rows.filter(row => row.manager).map(row => `${nameOf(row)}: ${row.manager}.`);
    // A list can add many places at once, so the card says here what was added.
    const found = rows.some(row => !folders[row.key] && outcome?.additions.has(row.workspace_id));
    status.textContent = [
      found && outcome.summary,
      `${drafts.length} open role${drafts.length === 1 ? '' : 's'}. Choose who to hire now.`,
      ...filled,
      ...rows
        .filter(row => row.hire_problem && !row.hire_review)
        .map(row => `${nameOf(row)}: ${row.hire_problem}`)
    ]
      .filter(Boolean)
      .join(' ');
    const submit = button('', null, true);
    renderTeam(choices, submit, drafts, hires => void hire(hires, rows));
    button('Maybe later', () => summary(rows));
    if (outcome) replayBuild(rows, outcome);
    present();
  }
  // `listed` are the rows the card was drawn from: they know a place's name when
  // the answer no longer does.
  async function hire(hires, listed) {
    if (pending) return;
    pending = true;
    const version = generation;
    for (const field of card.querySelectorAll('input, button, select, textarea'))
      field.disabled = true;
    status.textContent = 'Checking names and roles…';
    try {
      const known = listed.filter(row => !folders[row.key]);
      const rows = hiredRows(await request(hq, 'hire', { hires }), known);
      if (generation !== version) return;
      places = rows.filter(row => !folders[row.key]);
      await introduce(rows, true);
      if (generation !== version || !panel.isOpen()) return;
      if (rows.some(row => row.hire_problem) && openRoles(rows).length) team(rows, hires);
      else {
        summary(rows);
        ideas.show(rows);
      }
    } catch (_) {
      if (generation !== version) return;
      status.textContent = 'Couldn’t confirm the hires. Retry to check the same roles.';
      actions.replaceChildren();
      button('Retry hires', () => void hire(hires, listed), true);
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
        title: `${row.manager} · ${roleOf(row).title}`,
        detail: `Hi, I’m ${row.manager}. ${roleOf(row).intro}`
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
      heading.textContent = `${nameOf(row)} · ${row.manager || (row.hire_review ? 'Open role' : 'Check workspace')}`;
      if (row.manager) line.append(portrait(row.manager, row.character));
      line.append(heading);
      if (row.hired || row.hire_problem)
        line.append(element('small', row.hire_problem || roleOf(row).intro));
      // Two places can share a name; their folders tell them apart.
      let where = null;
      if (row.path && rows.some(other => other !== row && nameOf(other) === nameOf(row))) {
        where = element('small', row.path);
        where.id = `everyday-${row.key}-where`;
        line.append(where);
      }
      if (!folders[row.key]) lookOffer(row, line, () => summary(rows));
      if (where)
        for (const press of line.querySelectorAll('button, a'))
          press.setAttribute('aria-describedby', where.id);
      choices.append(line);
    }
    exploreMap(rows, true);
    offerTeamLooks(
      button('Have everyone look around', null),
      rows,
      () => summary(rows),
      () => choices.append(element('small', 'Nobody has looked inside a folder yet.'))
    );
    if (count) button('Meet your team', () => team(rows));
    if (
      rows.some(row => row.hired) &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      button('Replay introductions', async () => {
        await introduce(rows);
        if (!card.hidden) present(true);
      });
    offerNext(rows, () => summary(rows), false);
    button('Done', later);
    present(true);
  }
  // Each place offers its own manager's look, whatever became of another's.
  function lookOffer(row, line, back) {
    if (row.look_review) {
      line.append(control(`Review ${nameOf(row)} first look`, () => reviewLook(row, back)));
    } else if (row.look_state) {
      const state = element('small', `${lookLine(row.look_state, row.look_waiting)} `);
      const link = element('a', `Open ${nameOf(row)}`);
      link.href = `/workspaces/${encodeURIComponent(row.workspace_id)}`;
      state.append(link);
      line.append(state);
    }
  }
  function offerLooks(rows, back) {
    offerTeamLooks(button('Have everyone look around'), rows, back);
    if (waitingLooks(rows).length) button('Review first looks', () => summary(rows));
  }
  // One press for every manager who can still look. The button waits, hidden,
  // for Ori to say that one can, or that a line of looks is under way.
  let teamLooks;
  function looksView() {
    teamLooks ??= import('./everyday-looks.js').then(({ looksOffer }) =>
      looksOffer(
        { card, title, status, choices, actions, access, control, present },
        async (action, extra) => (await send(hq, action, extra)).json()
      )
    );
    return teamLooks.catch(() => (teamLooks = null)); // the next card tries again
  }
  // Reuse Quick setup's live consent question. A request from chat only
  // opens the review, even when every manager was already hired.
  async function reviewTeam() {
    if (pending || !hq || otherPresentation()) return;
    close();
    const version = generation;
    pending = true;
    title.textContent = 'Choose folders';
    status.textContent = 'Checking who can take a first look…';
    access.hidden = true;
    present();
    try {
      const view = await looksView();
      if (version !== generation) return;
      if (!view) throw new Error('First looks unavailable');
      const review = await view.review(() => {
        later();
        ideas.show();
      });
      if (version !== generation) return;
      if (review.open) review.open();
      else {
        status.textContent = review.notice;
        button('Back to chat', later);
      }
    } catch {
      if (version !== generation) return;
      status.textContent = 'Couldn’t check first looks. Nothing started.';
      button('Try again', reviewTeam);
      button('Back to chat', later);
    } finally {
      if (version === generation) pending = false;
    }
  }
  const staffed = rows => rows.some(row => row.workspace_id && row.manager);
  function offerTeamLooks(entry, rows, back, none) {
    entry.hidden = true;
    if (!staffed(rows)) return;
    void looksView().then(view => view?.offer(entry, () => void reread(rows, back), none));
  }
  // The looks change what each row offers, so the card behind them is read again.
  async function reread(rows, draw) {
    const version = generation;
    const now = await request(hq, 'review').catch(() => null);
    if (version !== generation) return;
    if (now)
      for (const row of rows)
        freshRole(
          row,
          now.find(fresh => fresh.key === row.key)
        );
    draw();
  }
  function offerNext(rows, back, explore = true) {
    const downloads = rows.find(row => row.key === 'downloads' && row.look_review);
    if (downloads) button('Review Downloads first look', () => reviewLook(downloads, back));
    offerChrome(rows, back);
    if (explore) exploreMap(rows);
  }
  function exploreMap(rows, primary = false) {
    const ids = rows.map(row => row.workspace_id).filter(Boolean);
    if (ids.length) button('Explore my map', () => returnToMap(ids), primary);
  }
  function returnToMap(ids) {
    panel.close({ restoreFocus: false });
    window.OriHomeCockpit.setView('map');
    window.OriWorkspaceMap.framePlaced(ids);
    document.getElementById('cockpitMap')?.focus();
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
    const name = nameOf(row);
    title.textContent = `Let your manager look around ${name}?`;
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
        // An answer can be lost after the ticket is saved. A place's row says
        // what became of the press; Downloads' has never said.
        const now = folders[row.key]
          ? null
          : await request(hq, 'review')
              .then(rows => rows.find(fresh => fresh.key === row.key) || {})
              .catch(() => null);
        if (version !== generation) return;
        [title.textContent, status.textContent] = lookOutcome(name, response?.ok, now);
        freshRole(row, now);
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
        `Retry ${rows
          .filter(row => outcome.retry[row.key])
          .map(nameOf)
          .join(', ')}`,
        () => void confirm(outcome.retry, outcome.additions),
        true
      );
      // A folder that moved, or a list from before Ori restarted.
      if (scan) button('Look again', () => void look());
    }
    if (layoutFailed) {
      title.textContent = 'Workspaces saved';
      status.textContent += ' Placement couldn’t be confirmed. Retry just the layout.';
      button('Retry layout', () => void place(rows, outcome), true);
    }
    if (!layoutFailed) replayBuild(rows, outcome);
    if (openRoles(rows).length) button('Meet your team', () => team(rows));
    offerLooks(rows, () => result(rows, outcome, layoutFailed));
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
          title: `Building ${nameOf(row)}`,
          detail: folders[row.key]?.[1] || row.holds || 'Your new workspace on Home Map.'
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
      const answered = await request(hq, 'setup', {
        selected,
        ...(scan && { scan: scan.token })
      });
      // A place the server no longer holds comes back without its name.
      const known = new Map(places.map(row => [row.key, row]));
      const rows = answered.map(row => ({ ...row, name: row.name || known.get(row.key)?.name }));
      if (version === generation) places = rows.filter(row => !folders[row.key]);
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
  async function open(manual = false, discover = false) {
    if (pending || !hq || otherPresentation() || (!manual && !allowed())) return;
    void window.CharacterCatalog?.load();
    stopLooking();
    scan = null;
    places = [];
    drafted = [];
    reader = null;
    const version = ++generation;
    pending = true;
    try {
      if (manual) {
        if (welcome === hq) window.PersonalAssistantHQCard.finishWelcome();
        const trigger = discover ? document.getElementById('cockpitNewWorkspaceBtn') : launcher;
        if (!panel.isOpen() && !panel.open(trigger, { focus: false, preserveConversation: true }))
          return;
        title.textContent = discover ? 'Find my projects' : 'Quick setup';
        status.textContent = 'Checking your folders…';
        choices.replaceChildren();
        actions.replaceChildren();
        access.hidden = true;
        present();
      }
      const now = await check(hq);
      if (version !== generation || (!manual && !allowed())) return;
      reader = now.reader;
      if (!manual) window.PersonalAssistantHQCard.finishWelcome();
      if (
        !panel.isOpen() &&
        !panel.open(document.getElementById('personalAssistantLauncher'), {
          focus: false,
          preserveConversation: true
        })
      )
        return;
      // A line of looks that runs, or has places left, is where the person was.
      const view = manual && !discover && staffed(now.rows) && (await looksView());
      if (version !== generation) return;
      const line = view && (await view.resume(() => review(now.rows)));
      if (version !== generation) return;
      seen(hq, true);
      if (discover) question();
      else if (line) line();
      else review(now.rows);
    } catch (_) {
      // The existing HQ welcome remains usable when the review is unavailable.
      if (manual && version === generation) {
        status.textContent =
          'Couldn’t check folders. Open Quick setup on the computer running Ori.';
        if (discover) button('Choose interests instead', () => discovery.choose(later), true);
        button('Retry', () => void open(true, discover));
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
    ideas.refresh();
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
  document
    .querySelector('#projectInvitation [data-find-projects]')
    ?.addEventListener('click', () => void open(true, true));
  const create = document.getElementById('nameWorkspaceModal');
  create?.querySelector('[data-find-projects]')?.addEventListener('click', () => {
    const owner = hq;
    const dialog = window.bootstrap.Modal.getInstance(create);
    if (!owner || !dialog || pending || otherPresentation()) return;
    create.addEventListener(
      'hidden.bs.modal',
      () => {
        if (owner === hq) void open(true, true);
      },
      { once: true }
    );
    dialog.hide();
  });
  for (const event of [
    'personal-assistant:new-conversation',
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
