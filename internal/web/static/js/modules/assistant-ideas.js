import { ideasChannel } from './category-places.js';
import { starterBrowser } from './idea-starters.js';
import { ideaDialog } from './idea-dialog.js';
import { teamReport } from './team-report.js';
import { ideaFinding, reviewIdea } from './assistant-ideas-reviews.js';

// Only a saved, staffed Quick Setup workspace can supply a manager review. Home's
// projection is a display hint. The receiving review checks access again.
const areas = ['documents', 'downloads', 'desktop'];

export function readyTeam(workspaces = []) {
  const team = new Map();
  for (const area of areas) {
    const matches = workspaces.filter(
      w => w.id && w.everyday_folder === area && w.quick_setup_ready_folder === area
    );
    const [ws] = matches;
    if (
      matches.length === 1 &&
      ws.entry_agent_name &&
      ws.quick_setup_manager_id &&
      ws.shared_data?.anchor_directory_reference_id
    )
      team.set(area, ws);
  }
  return team;
}

export function justHired(rows, team) {
  return (
    areas.every(key =>
      rows.some(
        row =>
          row.key === key &&
          row.workspace_id &&
          row.workspace_id === team.get(key)?.id &&
          row.manager &&
          !row.hire_problem
      )
    ) &&
    rows.some(row => areas.includes(row.key) && row.hired) &&
    !rows.some(row => row.hire_problem || row.hire_review)
  );
}

const starters = [
  {
    id: 'tidy',
    area: 'downloads',
    label: 'Help me clean up Downloads',
    hint: 'Compare copies locally and review a cleanup.',
    prompt:
      'Help me clean up my Downloads. Show me files that might be duplicates and let me review them before changing anything.'
  },
  {
    id: 'library',
    area: 'documents',
    label: 'Find related folders in Documents',
    hint: 'Save a collection without moving files.',
    prompt:
      'Which folders in Documents look like they belong together? Suggest a collection I can edit without moving my folders.'
  },
  {
    id: 'resume',
    area: 'desktop',
    label: 'What was I working on?',
    hint: 'Resume a project on your Desktop.',
    prompt:
      'Help me pick up where I left off. Which recently changed files on my Desktop might be part of the same project?'
  },
  {
    id: 'shots',
    area: 'desktop',
    label: 'Help me sort my screenshots',
    hint: 'Review older Desktop captures.',
    prompt: 'Show me older screenshots on my Desktop. I’d like to group the ones I still need.'
  }
];

const more = [
  {
    id: 'together',
    label: 'Find ideas across my folders',
    hint: 'Choose which managers take a first look.',
    prompt:
      'Have my team take a first look and suggest what I could do next. Let me choose the folders to check.'
  },
  {
    id: 'summarize',
    area: 'downloads',
    label: 'Summarize a PDF for me',
    hint: 'Choose a download and get the key points.',
    prompt:
      'Help me choose a PDF in Downloads and summarize the key points. Ask me before reading it.'
  },
  {
    id: 'pin',
    area: 'desktop',
    label: 'Keep a file in sight',
    hint: 'Pin something to your Desktop workbench.',
    prompt:
      'Help me pin a file to my Desktop workbench so I can find it quickly. Leave the original where it is.'
  }
];

const illustrations = {
  summarize: `<g transform="rotate(-6 24 24)"><path d="M9 9a4 4 0 0 1 4-4h16l10 10v24a4 4 0 0 1-4 4H13a4 4 0 0 1-4-4Z" fill="#ffebbf"/><path d="M29 5v10h10" fill="#e5a85a"/><path stroke="#926537" stroke-width="2.5" stroke-linecap="round" d="M16 17h7M16 23h15M16 29h11M16 35h7"/></g><path fill="#ffd477" d="M39 22q0 10-10 10 10 2 10 11 1-10 10-11-9 0-10-10Z"/>`,
  pin: `<rect x="5" y="9" width="34" height="32" rx="5" fill="#ffe1a1" transform="rotate(-5 22 25)"/><path d="M12 15h15m-15 6h8" stroke="#ae7647" stroke-width="2.2" stroke-linecap="round"/><path stroke="#6d5140" stroke-width="2.7" d="M19 33 33 17"/><path transform="rotate(41 32 15)" fill="#df7856" d="M23 5h18v4l-3 1v9l5 5v2H21v-2l5-5v-9l-3-1z"/>`,
  together: `<g fill="#ffcf74"><path d="M27 2Q27 20 45 20 27 20 27 38 27 20 9 20 27 20 27 2Z"/><path d="M10 22Q10 32 20 32 10 32 10 42 10 32 0 32 10 32 10 22Z"/><path d="M41 31Q41 38 48 38 41 38 41 45 41 38 34 38 41 38 41 31Z"/></g>`,
  tidy: `<g transform="rotate(-5 24 24)"><rect x="9" y="6" width="25" height="31" rx="4" fill="#72bfb9"/><rect x="16" y="4" width="24" height="31" rx="4" fill="#d1faf4"/><path d="M22 11h12m-12 5h8m-8 5h10" fill="none" stroke="#58a69c" stroke-width="2.2" stroke-linecap="round"/></g><path fill="#2f9f91" d="M3 26l5-10 3 10h25l4-9 5 10v11a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><path fill="#7be0c9" d="M3 25h13l3 5h10l3-5h13v12q0 4-5 4H8q-5 0-5-4Z"/><rect x="18" y="34" width="12" height="2.8" rx="1.4" fill="#236453"/>`,
  library: `<path fill="#9776d4" d="M4 12q0-4 4-4h11l5 5h15q4 0 4 4v19H4z"/><rect x="9" y="15" width="30" height="20" rx="2" fill="#ece7ff" transform="rotate(-8 24 28)"/><path fill="#c5b0fb" d="M4 19h40l-2 18q-.3 4-4 4H8q-4 0-4-4z"/><path d="M21 24h15m-15 5h11" stroke="#7559ae" stroke-linecap="round" stroke-width="2.2"/><path fill="#8263b7" d="M9 19h7v15l-3.5-3.5L9 34Z"/>`,
  resume: `<path fill="#c8704b" d="m5 14 5-8h27l6 8v20H5Z"/><rect x="4" y="10" width="39" height="28" rx="4" fill="#ffa979"/><path d="M4 17h39" stroke="#fff4cb" stroke-width="2"/><circle cx="9" cy="13.5" r="1.4" fill="#915133"/><circle cx="14" cy="13.5" r="1.4" fill="#915133"/><path d="M10 24h13m-13 5h7" stroke="#914a2f" stroke-width="2" stroke-linecap="round"/><circle cx="33" cy="32" r="12.5" fill="#fff2cf" stroke="#a35936" stroke-width="2"/><path d="M33 24v8l5 3" fill="none" stroke="#a35936" stroke-width="2.8" stroke-linecap="round"/>`,
  shots: `<rect x="5.5" y="6" width="35" height="30" rx="4" fill="#6596c6" transform="rotate(-10 22 23)"/><g transform="rotate(6 26 26)"><rect x="8" y="12" width="36.5" height="30" rx="4" fill="#c9e8ff"/><rect x="11.5" y="15" width="29.5" height="22" rx="2" fill="#78accf"/><circle cx="32" cy="22" r="4.1" fill="#ffe49e"/><path fill="#355b89" d="M12 35 21 23l12 14H14q-2 0-2-2Z"/><path d="M22 37 34 27l7 8q0 2-2 2Z" fill="#56928b"/></g>`
};
function node(tag, text = '', className = '') {
  return Object.assign(document.createElement(tag), { textContent: text, className });
}

function button(label, action, cls = '') {
  const b = node('button', label, cls);
  b.type = 'button';
  b.onclick = action;
  return b;
}

const catalog = [...starters, ...more];

export function ideasFor(team, tab = 'for', recent = []) {
  const choices =
    tab === 'recent'
      ? recent.map(id => catalog.find(item => item.id === id))
      : tab === 'more'
        ? more
        : starters;
  return choices.filter(item => item && (item.area ? team.has(item.area) : team.size > 0));
}

export function matchIdea(text, team) {
  const normalized = text.trim().toLowerCase();
  return catalog.find(
    item =>
      (item.prompt.toLowerCase() === normalized || item.label.toLowerCase() === normalized) &&
      (item.area ? team.has(item.area) : team.size > 0)
  );
}

function teamKey(team) {
  return JSON.stringify(
    [...team].map(([key, ws]) => [
      key,
      ws.id,
      ws.entry_agent_name,
      ws.quick_setup_manager_id,
      ws.shared_data?.anchor_directory_reference_id
    ])
  );
}

// Store only known, sent idea IDs, never free text, filenames or model responses.
export function recentIdeas(hq, id) {
  const key = 'ori.ideas.' + hq;
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) || '[]');
    const known = new Set(catalog.map(i => i.id));
    const ids = Array.isArray(saved) ? saved.filter(item => known.has(item)) : [];
    if (!known.has(id)) return ids;
    const updated = [id, ...ids.filter(item => item !== id)].slice(0, 5);
    sessionStorage.setItem(key, JSON.stringify(updated));
    return updated;
  } catch {
    return [];
  }
}

function highlight(id) {
  document.querySelector('#cockpitMap .is-idea-target')?.classList.remove('is-idea-target');
  if (id)
    document
      .querySelector('#cockpitMap .ws-map-tile[data-ws-id="' + CSS.escape(id) + '"]')
      ?.classList.add('is-idea-target');
}

// Workspace drawers share the category browser. Only Home owns Quick Setup
// and can supply the manager roster and its review actions.
export function mountWorkspaceIdeas() {
  const panel = window.PersonalAssistantPanel;
  if (!panel || !document.getElementById('assistantIdeas')) return;
  const ideas = assistantIdeas({
    panel,
    input: document.getElementById('personalAssistantInput'),
    owner: () => {
      const pa = panel._state.personalAssistant;
      return pa?.state === 'active' ? pa.hq_workspace_id : '';
    },
    canReview: () => true
  });
  document.addEventListener('personal-assistant:status', ideas.refresh);
  ideas.refresh();
}

export function assistantIdeas({
  panel,
  input,
  owner,
  returnToMap,
  canReview,
  dismissReceipt,
  reviewTeam
}) {
  const card = document.getElementById('assistantIdeas');
  const trigger = document.getElementById('assistantIdeasButton');
  const currentTeam = () =>
    readyTeam(reviewTeam ? window.OriHomeCockpit?.getState()?.flattened : undefined);
  const home = id => Boolean(id && id === owner());
  const personal = () =>
    owner() && window.PersonalAssistantRecipient?.current()?.kind === 'personal';
  const idle = () =>
    !panel.conversationLocked() &&
    !window.PersonalAssistantFolderContext?.hasFolder?.() &&
    !window.PersonalAssistantFolderContext?.current?.()?.picked &&
    !window.PersonalAssistantFolderContext?.isPending?.() &&
    !window.PersonalAssistantLink?.hasLink?.() &&
    !window.PersonalAssistantLink?.isPending?.();
  const available = () => personal() && idle();

  const assistant = () => panel._state.personalAssistant;
  let modal;
  let shownHQ;
  let shownAssistant;
  let shownTeam;
  function hide() {
    shownTeam = null;
    highlight();
    trigger.setAttribute('aria-expanded', 'false');
    card.hidden = true;
    card.replaceChildren();
  }
  function back() {
    hide();
    input.focus();
  }
  function refresh() {
    if (modal && !modal.current()) modal.dialog.close();
    const team = currentTeam();
    trigger.hidden = !personal();
    if (
      !card.hidden &&
      (trigger.hidden ||
        shownHQ !== owner() ||
        shownAssistant !== assistant()?.assistant_id ||
        shownTeam !== teamKey(team))
    )
      hide();
  }
  function updateSelection() {
    if (card.hidden) return;
    const selected = matchIdea(input.value, currentTeam());
    for (const row of card.querySelectorAll('[data-idea]')) {
      const active = selected?.id === row.dataset.idea;
      row.classList.toggle('chosen', active);
      row.querySelector('i').className = active ? 'bi bi-check-lg' : 'bi bi-arrow-up-right';
    }
    highlight(selected && currentTeam().get(selected.area)?.id);
  }
  function choose(idea, team, row) {
    const valid = () =>
      available() &&
      row.isConnected &&
      (idea.area
        ? currentTeam().get(idea.area)?.id === team.get(idea.area).id
        : currentTeam().size > 0);
    const notice = card.querySelector(':scope > .pa-ideas-notice');
    notice.replaceChildren();
    if (!valid()) {
      notice.textContent =
        'Finish the current review or remove the attachment, then reopen Ideas. Your draft is safe.';
      return;
    }
    if (input.value === idea.prompt) return input.focus();
    if (!input.value) return panel.suggestReply(idea.prompt);
    const before = input.value;
    const keep = () => {
      notice.replaceChildren();
      input.focus();
    };
    const replace = button('Replace draft', () => {
      if (valid() && input.value === before && panel.suggestReply(idea.prompt, before))
        notice.replaceChildren();
      else notice.textContent = 'Things changed. Your draft is safe. Choose the idea again.';
    });
    const cancel = button('Keep mine', keep);
    notice.append(
      node('strong', 'Replace your draft with this idea?'),
      node('p', idea.prompt),
      cancel,
      replace
    );
    cancel.focus();
  }

  function show(rows, tab = 'for', category) {
    const team = currentTeam();
    const welcome = Boolean(rows);
    if (!personal() || (welcome && (!available() || !justHired(rows, team) || input.value))) return;
    const heading = node('h3', welcome ? 'Your team is ready!' : 'Ideas');
    heading.tabIndex = -1;
    card.replaceChildren(heading);
    if (welcome) {
      const names = areas.map(key => rows.find(row => row.key === key).manager);
      const title = node('h4', 'Ideas for you');
      title.prepend(node('i', '', 'bi bi-lightbulb'));
      card.append(
        node(
          'p',
          names[0] +
            ', ' +
            names[1] +
            ' and ' +
            names[2] +
            ' are here to help. Pick an idea and edit the message before you send it.'
        ),
        title
      );
    } else {
      const tabs = node('div', '', 'pa-ideas-tabs');
      tabs.setAttribute('role', 'group');
      tabs.setAttribute('aria-label', 'Choose ideas');
      for (const [key, label] of [
        ['for', 'For you'],
        ['saved', 'Saved'],
        ...(team.size
          ? [
              ['more', 'Try something new'],
              ['recent', 'Recent']
            ]
          : [])
      ]) {
        const b = button(label, () =>
          show(null, key, key === 'for' || key === 'saved' ? category : undefined)
        );
        b.setAttribute('aria-pressed', String(tab === key));
        tabs.append(b);
      }
      card.append(tabs);
      if (tab === 'for' || tab === 'saved') {
        const host = node('div', '', 'pa-starters');
        card.append(host);
        const hq = owner();
        const pa = assistant();
        starterBrowser({
          host,
          hq,
          assistant: pa,
          saved: tab === 'saved',
          hide,
          canReview: () => available() && canReview() && !input.value,
          category,
          onCategoryChange: name => {
            category = name;
          },
          current: () =>
            personal() && hq === owner() && pa.assistant_id === assistant()?.assistant_id,
          reveal: el => window.PersonalAssistantTranscript?.revealControl(el, true)
        });
      }
    }
    const list = node('div', '', 'pa-ideas-list');
    for (const idea of tab === 'saved' ? [] : ideasFor(team, tab, recentIdeas(owner()))) {
      const row = button('', () => choose(idea, team, row));
      row.dataset.idea = idea.id;
      const art = node('span');
      // Static illustrations only. Manager and report text never enter markup.
      art.innerHTML =
        '<svg viewBox="0 0 48 48" aria-hidden="true">' + illustrations[idea.id] + '</svg>';
      const copy = node('span');
      copy.append(node('strong', idea.label), node('small', idea.hint));
      row.append(art, copy, node('i'));
      row.onmouseenter = row.onfocus = () => highlight(team.get(idea.area)?.id);
      row.onmouseleave = row.onblur = updateSelection;
      list.append(row);
    }
    if (!welcome && team.size && tab === 'for') void personalize(list, team);
    const actions = node('div', '', 'pa-ideas-actions');
    if (welcome)
      actions.append(
        button('More ideas →', () => show(null, 'more')),
        button('Maybe later', () => {
          hide();
          returnToMap([owner(), ...[...team.values()].map(w => w.id)]);
        })
      );
    else actions.append(button('← Back to chat', back));
    const notice = node('div', '', 'pa-ideas-notice');
    notice.setAttribute('role', 'status');
    card.append(
      ...(list.childElementCount
        ? [list]
        : tab === 'recent'
          ? [node('p', 'Ideas you send in this tab will appear here.')]
          : []),
      notice,
      actions
    );
    shownHQ = owner();
    shownAssistant = assistant()?.assistant_id;
    shownTeam = teamKey(team);
    card.hidden = false;
    trigger.setAttribute('aria-expanded', 'true');
    updateSelection();
    (card.querySelector('[aria-pressed="true"]') || heading).focus({ preventScroll: true });
    window.PersonalAssistantTranscript?.revealControl(card, true);
  }

  async function personalize(list, team) {
    const hq = owner();
    const report = await teamReport().catch(() => null);
    if (!report || !list.isConnected || hq !== owner() || !personal()) return;
    const current = currentTeam();
    for (const idea of ideasFor(team)) {
      const hint = ideaFinding(idea, current, report);
      if (!hint || team.get(idea.area)?.id !== current.get(idea.area)?.id) continue;
      const row = list.querySelector('[data-idea="' + idea.id + '"]');
      row.querySelector('small').textContent = hint;
      row.classList.add('has-finding');
    }
  }

  function open(id, tile, category, tab = 'for') {
    if (!home(id)) return;
    if (category) {
      const pa = assistant();
      const assistantID = pa.assistant_id;
      const current = () => home(id) && assistantID === assistant()?.assistant_id;
      const dialog = ideaDialog({
        hq: id,
        assistant: pa,
        category,
        tab,
        current,
        // A modal decision also invalidates any older list behind the dialog.
        onDecision: () => {
          if (current() && card.querySelector('.pa-starters')) hide();
        },
        canReview: () => idle() && canReview() && !input.value,
        prepareProject: () => {
          if (!personal() && !panel.choosePersonal({ retry: 'Reopen the project review.' }))
            return false;
          return panel.isOpen() || panel.open(tile, { focus: false, preserveConversation: true });
        }
      });
      if (dialog) {
        modal = { dialog, current };
        dialog.addEventListener('close', () => {
          if (modal?.dialog === dialog) modal = null;
        });
      }
      return dialog;
    }
    if (!panel.isOpen() && !panel.open(tile, { focus: false, preserveConversation: true })) return;
    show(null, tab);
  }

  trigger.onclick = () => (card.hidden ? show() : back());
  input.addEventListener('input', updateSelection);
  document.getElementById('personalAssistantAttachMenu').addEventListener('click', hide);
  document.getElementById('personalAssistantPanel').addEventListener('keydown', event => {
    if (
      !card.hidden &&
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      (card.contains(event.target) || event.target === trigger)
    ) {
      event.preventDefault();
      back();
    }
  });
  document.addEventListener('personal-assistant:recipient', refresh);
  function clearStarters() {
    modal?.dialog.close();
    if (card.querySelector('.pa-starters')) hide();
  }
  document.addEventListener('home-categories:changed', clearStarters);
  // Never send labels, paths or draft text between tabs.
  ideasChannel()?.addEventListener('message', clearStarters);
  window.addEventListener('pagehide', () => {
    modal?.dialog.close();
    hide();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearStarters();
  });
  document.addEventListener('personal-assistant:conversation', hide);
  window.OriAssistantIdeas = {
    home,
    canReview: id => home(id) && idle() && canReview() && !input.value,
    clearStarters,
    open,
    refresh,
    request(text) {
      const team = currentTeam();
      const idea = matchIdea(text, team);
      if (!idea) {
        // An exact draft can outlive the workspace that offered it, even across reload.
        // Keep free-form questions (including short labels) on the normal chat path.
        if (catalog.some(item => item.prompt === text.trim()))
          return {
            notice:
              'That idea is no longer available. Your draft is safe. Reopen Ideas to see what’s available.'
          };
        return null;
      }
      const hq = owner();
      const session = window.PersonalAssistantConversation?.currentId?.();
      // Display receipts in the same thread even when the drawer is closed.
      // A new action still needs an open, idle composer without attachments.
      const thread = () =>
        owner() === hq &&
        personal() &&
        (!session || session === window.PersonalAssistantConversation?.currentId?.())
          ? currentTeam()
          : null;
      const current = () => (panel.isOpen() && available() && canReview() ? thread() : null);
      if (!current())
        return {
          notice:
            'Finish the current review or remove the attachment before sending an idea. Your draft is safe.'
        };
      return {
        present() {
          hide();
          dismissReceipt();
          // New threads acquire their first saved ID in place. Switching threads
          // detaches the review row, which is checked again after each await.
          reviewIdea(idea, text, {
            hq,
            team,
            current,
            thread,
            drafting: () => Boolean(input.value),
            reviewTeam
          });
          recentIdeas(hq, idea.id);
        }
      };
    }
  };
  return { show, hide, refresh };
}
