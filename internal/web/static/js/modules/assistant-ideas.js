// Only a saved, staffed Quick Setup workspace can supply a starter. Home's
// projection is a display hint. The receiving review checks access again.
const areas = ['documents', 'downloads', 'desktop'];

export function readyTeam(workspaces = []) {
  const team = new Map();
  for (const area of areas) {
    const matches = workspaces.filter(
      w => w.id && w.everyday_folder === area && w.quick_setup_ready_folder === area
    );
    if (matches.length === 1) team.set(area, matches[0]);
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
    hint: 'Find possible duplicate files.',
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

const illustrations = {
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

export function assistantIdeas({ panel, input, owner, returnToMap }) {
  const card = document.getElementById('assistantIdeas');
  const currentTeam = () => readyTeam(window.OriHomeCockpit?.getState()?.flattened);
  const home = id => Boolean(id && id === owner() && currentTeam().size === areas.length);
  const available = () =>
    owner() &&
    window.PersonalAssistantRecipient?.current()?.kind === 'personal' &&
    !panel.conversationLocked() &&
    !window.PersonalAssistantFolderContext?.hasFolder?.() &&
    !window.PersonalAssistantLink?.hasLink?.() &&
    !window.PersonalAssistantLink?.isPending?.();
  function hide() {
    card.hidden = true;
    card.replaceChildren();
  }
  function show(rows) {
    const team = currentTeam();
    if (!available() || (rows && (!justHired(rows, team) || input.value))) return;
    const heading = node('h3', rows ? 'Your team is ready!' : 'Ideas for you');
    heading.tabIndex = -1;
    const names = areas
      .map(key => rows?.find(row => row.key === key)?.manager || team.get(key)?.entry_agent_name)
      .filter(Boolean);
    const intro =
      names.length === 3
        ? names[0] + ', ' + names[1] + ' and ' + names[2] + ' are here to help. '
        : '';
    card.replaceChildren(
      heading,
      node('p', intro + 'Pick an idea and edit the message before you send it.')
    );
    if (rows) {
      const title = node('h4', 'Ideas for you');
      title.prepend(node('i', '', 'bi bi-lightbulb'));
      card.append(title);
    }
    const list = node('div', '', 'pa-ideas-list');
    for (const idea of starters.filter(i => team.has(i.area))) {
      const row = button('', () => {
        if (!available() || currentTeam().get(idea.area)?.id !== team.get(idea.area).id)
          return hide();
        if (panel.suggestReply(idea.prompt)) {
          for (const b of list.children) b.classList.toggle('chosen', b === row);
        }
      });
      const art = node('span');
      // Static illustrations only. Manager and report text never enter markup.
      art.innerHTML =
        '<svg viewBox="0 0 48 48" aria-hidden="true">' + illustrations[idea.id] + '</svg>';
      const copy = node('span');
      copy.append(node('strong', idea.label), node('small', idea.hint));
      row.append(art, copy, node('i', '', 'bi bi-arrow-up-right'));
      list.append(row);
    }
    const actions = node('div', '', 'pa-ideas-actions');
    actions.append(
      button('Maybe later', () => {
        hide();
        returnToMap([...team.values()].map(w => w.id));
      })
    );
    card.append(list, actions);
    card.hidden = false;
    heading.focus({ preventScroll: true });
    window.PersonalAssistantTranscript?.revealControl(card, true);
  }
  function open(id, trigger) {
    if (!home(id)) return;
    if (!panel.isOpen() && !panel.open(trigger, { focus: false, preserveConversation: true }))
      return;
    show();
  }
  window.OriAssistantIdeas = { home, open };
  return { show, hide };
}
