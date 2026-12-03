import { chromeText as text } from './workspace-command-chrome.js';
import { linkedAgents, placesLine } from './linked-agents.js';

// Presentation and delegation only. Agent, member, work and resource state stay
// with WorkspaceCommandView and WorkspaceDetailPage's canonical owners.
export function compactTeamHTML(c) {
  let groups;
  try {
    groups = c.agentGroups().agents;
  } catch (_) {
    groups = null;
  }
  const unknown = !groups || (!c.page?.initialListsLoaded && !groups.length);
  // Keep the existing canonical selection/preference reconciliation, even
  // while the full controls are collapsed. This does not hire or reassign.
  if (Array.isArray(groups)) c.selectedAgentGroup(groups);
  const agents = (groups || []).map(group => c.agentViewModel(group)).filter(Boolean);
  // A folder's one staffed lead needs one row in the compact team. Keep the
  // full role controls under Manage team; never hide vacancies or extra staff.
  const onlyRole = c.roleRoster?.roles?.length === 1 && c.roleRoster.roles[0];
  const anchored = Boolean(c.page?.workspace?.shared_data?.anchor_directory_reference_id);
  const entryLabel = anchored ? 'Chat contact · ' : 'Lead · ';
  const compactLead =
    !c.teamExpanded &&
    anchored &&
    agents.length === 1 &&
    onlyRole?.role_id === 'ask-ori' &&
    onlyRole.primary &&
    onlyRole.state === 'filled' &&
    onlyRole.agent?.name === agents[0].name;
  const rows = agents
    .map(
      agent =>
        '<li><button type="button" class="ws-cmd-team-agent" data-cmd-team-agent="' +
        text(agent.encodedName) +
        '">' +
        c.agentCharacterHTML(agent, 'roster') +
        '<span><strong>' +
        text(agent.name) +
        '</strong><small>' +
        text(
          compactLead
            ? 'Project Lead'
            : (agent.entry ? entryLabel : '') + (agent.role?.label || 'Agent')
        ) +
        '</small></span><span>' +
        text(agent.status?.label || 'Unknown') +
        '</span></button></li>'
    )
    .join('');
  return (
    '<section class="ws-cmd-team" aria-labelledby="ws-cmd-team-title"><header><h3 id="ws-cmd-team-title">Team' +
    (unknown ? '' : ' <span>' + agents.length + '</span>') +
    '</h3>' +
    '<button type="button" class="ws-cmd-agent-action" data-cmd-team-toggle aria-expanded="' +
    Boolean(c.teamExpanded && !unknown) +
    '"' +
    (unknown ? ' disabled' : '') +
    '>' +
    (c.teamExpanded && !unknown ? 'Close team controls' : 'Manage team') +
    '</button></header>' +
    (unknown
      ? '<p>Team information is not yet available.</p>'
      : rows
        ? '<ul class="ws-cmd-team-list">' + rows + '</ul>'
        : c.teamExpanded || optionalGroupManagerRole(c)
          ? ''
          : '<div class="ws-cmd-team-empty">' + c.emptyRosterHireHTML() + '</div>') +
    (c.teamExpanded && !unknown
      ? '<section class="ws-cmd-garrison">' + c.renderGarrison() + '</section>'
      : compactLead
        ? '<p>1 of 1 role filled</p>'
        : c.roleRosterHostHTML()) +
    linkedTeamHTML(c) +
    '</section>'
  );
}

// A group's Team also names the agents that work in the workspaces inside it,
// at any depth, once each. They are owned by those workspaces, so a row is
// text with a face: no status, no controls, no link to the agent. The tree is
// the members panel's, already read for Linked workspaces.
export function linkedTeamHTML(c) {
  if (!c.isGroupWorkspace()) return '';
  const agents = linkedAgents(c.page?.membersPanel?.group);
  if (!agents.length) return '';
  return (
    '<section class="ws-cmd-team-linked" aria-labelledby="ws-cmd-team-linked-title">' +
    '<h4 id="ws-cmd-team-linked-title">In linked workspaces <span>' +
    agents.length +
    '</span></h4><ul class="ws-cmd-team-list">' +
    agents
      .map(
        agent =>
          '<li class="ws-cmd-team-agent is-linked">' +
          c.agentCharacterHTML({ name: agent.name, tone: 'idle' }, 'roster') +
          '<span><strong>' +
          text(agent.name) +
          '</strong><small>' +
          text(placesLine(agent.places)) +
          '</small></span></li>'
      )
      .join('') +
    '</ul></section>'
  );
}

export function addWorkspaceMenuHTML(c) {
  if (!c.isGroupWorkspace()) return '';
  // A managed Home also adds workspaces from its own shelf, from here, without
  // going back to Home's map. Always offered for a Home: the same sheet gives
  // projects already on the map the Home's assistant.
  const fromShelf =
    c.groupTemplateStatus?.kind === 'managed_home'
      ? '<button type="button" class="ws-cmd-view-btn" data-cmd-setup-projects>Set up projects from the shelf…</button>'
      : '';
  return (
    '<details class="ws-cmd-disclosure ws-cmd-add-workspace" data-cmd-add-workspace' +
    (c.addWorkspaceOpen ? ' open' : '') +
    '><summary class="ws-cmd-nav-btn">Add workspace</summary>' +
    '<div class="ws-cmd-disclosure-body"><button type="button" class="ws-cmd-view-btn" data-cmd-group-create>Create new</button>' +
    '<button type="button" class="ws-cmd-view-btn" data-cmd-group-link>Add existing</button>' +
    '<span data-cmd-home-feed-slot>' +
    c.homeFeedControlsHTML() +
    '</span>' +
    fromShelf +
    '</div></details>'
  );
}

// setupProjectsChipHTML is the Home map's "N to set up" button: shown once the
// Home has members (an empty Home's lot carries the same button) and its shelf
// has projects that are not on the map yet.
export function setupProjectsChipHTML(state, memberCount) {
  const toSetUp = Number(state?.toSetUp);
  if (!memberCount || !Number.isInteger(toSetUp) || toSetUp < 1) return '';
  return (
    '<button type="button" class="ws-cmd-map-setup-projects" data-cmd-setup-projects>' +
    '<b>' +
    toSetUp +
    '</b> to set up · Set up projects…</button>'
  );
}

export function optionalGroupManagerRole(c) {
  if (c.page?.workspace?.shared_data?.optional_group_manager !== true) return null;
  return c.roleRoster?.roles?.find(
    role =>
      role.role_id === 'group-manager' &&
      role.state === 'empty' &&
      !role.needs_clear &&
      !role.read_only
  );
}

export function groupHireButtonHTML(c) {
  return optionalGroupManagerRole(c)
    ? '<button type="button" class="ws-cmd-nav-btn" data-cmd-add-agent data-cmd-hire-role="group-manager" aria-haspopup="dialog">Hire a group manager</button>'
    : '';
}

export function groupHireScopeHTML(c) {
  const role = optionalGroupManagerRole(c);
  return role ? `<p class="small mb-1">${text(role.description)}</p>` : '';
}

export function linkedWorkspacesHTML(c) {
  if (!c.isGroupWorkspace()) return '';
  return (
    '<section class="ws-cmd-linked-workspaces" aria-label="Linked workspaces"><header><h3>Linked workspaces</h3>' +
    '<div class="ws-cmd-linked-actions"><button type="button" class="ws-cmd-agent-action" data-cmd-member-inventory>Member inventory</button>' +
    addWorkspaceMenuHTML(c) +
    '</div>' +
    '</header>' +
    groupHireButtonHTML(c) +
    groupHireScopeHTML(c) +
    '<div data-cmd-members-host><p>Workspace membership is loading or unavailable.</p></div></section>'
  );
}

// How many past conversations the row lists before "Show all".
export const CONVERSATIONS_SHOWN = 5;

const conversationTime = session =>
  Date.parse(session?.updated_at || session?.last_message_at || session?.created_at || '') || 0;

// Past conversations, most recent first: the one list of them Overview has
// (FR-39 to FR-41). An unread list is never shown as an empty one.
export function conversationsHTML(c) {
  const p = c.page || {};
  const unknown =
    !p.initialListsLoaded ||
    p.sessionsLoading ||
    p.sessionsLoadFailed ||
    !Array.isArray(p.sessions);
  const sessions = unknown
    ? []
    : [...p.sessions].sort((a, b) => conversationTime(b) - conversationTime(a));
  const shown = c.conversationsShowAll ? sessions : sessions.slice(0, CONVERSATIONS_SHOWN);
  const list = unknown
    ? '<p role="status">Conversations are not yet available.' +
      (p.sessionsLoadFailed
        ? ' <button type="button" class="ws-cmd-agent-action" data-cmd-conversations-retry>Retry</button>'
        : '') +
      '</p>'
    : sessions.length
      ? '<ul class="ws-cmd-conversation-list">' +
        shown
          .map(
            session =>
              '<li><button type="button" class="ws-cmd-conversation" data-cmd-conversation="' +
              text(session.id) +
              '">' +
              text(session.title || session.name || 'Untitled conversation') +
              '</button></li>'
          )
          .join('') +
        '</ul>' +
        (sessions.length > shown.length
          ? '<button type="button" class="ws-cmd-agent-action" data-cmd-conversations-all>Show all (' +
            sessions.length +
            ')</button>'
          : '')
      : '<p>No conversations yet.</p>';
  return (
    '<section class="ws-cmd-conversations" aria-label="Conversations">' +
    '<details data-cmd-conversations' +
    (c.conversationsOpen ? ' open' : '') +
    '><summary class="ws-cmd-resource-row modern-btn modern-btn-secondary"><span>Conversations</span><span>' +
    (unknown ? 'Unknown' : sessions.length) +
    '</span></summary><div class="ws-cmd-conversations-body">' +
    list +
    '<button type="button" class="ws-cmd-nav-btn" data-cmd-conversation-new>New conversation</button>' +
    '</div></details></section>'
  );
}

export function capabilityAccessHTML(c) {
  const entries = c.mapStationRegistry();
  // Agent memory is a station like the others (FR-42); a linked folder is not
  // one here, it is in Files.
  const stations = (Array.isArray(entries) ? entries : []).filter(
    entry => !/^folder:|^folders-more$/.test(String(entry.key || ''))
  );
  return stations.length
    ? '<section class="ws-cmd-capability-access" aria-label="Workspace stations"><h3>Stations</h3>' +
        stations
          .map(
            entry =>
              '<button type="button" class="ws-cmd-resource-row modern-btn modern-btn-secondary" data-cmd-hq-station="' +
              text(entry.key) +
              '">' +
              text(entry.label) +
              '</button>'
          )
          .join('') +
        '</section>'
    : '';
}

export function overviewHTML(c) {
  return (
    '<div class="ws-cmd-layout ws-cmd-overview"><main class="ws-cmd-main">' +
    (c.musicHome ? '<div data-music-dashboard-slot></div>' : '') +
    (optionalGroupManagerRole(c) ? linkedWorkspacesHTML(c) : '') +
    c.renderWorkFirst() +
    c.renderUnstaffedBanner() +
    c.renderMissionPanel() +
    c.renderFollowUpsHost() +
    (optionalGroupManagerRole(c) ? '' : linkedWorkspacesHTML(c)) +
    '</main><aside class="ws-cmd-context">' +
    compactTeamHTML(c) +
    conversationsHTML(c) +
    capabilityAccessHTML(c) +
    '</aside></div>'
  );
}

export function captureOverview(c) {
  const menu = c.container?.querySelector?.('[data-cmd-add-workspace]');
  if (menu) c.addWorkspaceOpen = menu.open;
  const conversations = c.container?.querySelector?.('[data-cmd-conversations]');
  if (conversations) c.conversationsOpen = conversations.open;
  c.overviewFocus = null;
  const active = typeof document === 'undefined' ? null : document.activeElement;
  const picker = c.container?.querySelector?.('[data-cmd-detachment-picker]');
  const choice = picker?.querySelector?.('[data-member-add-select]');
  if (c.detachmentPickerOpen && choice)
    c.detachmentPickerDraft = { value: choice.value, focused: choice === active };
  if (!active || !c.container?.contains?.(active)) return;
  for (const attribute of [
    'data-cmd-team-agent',
    'data-cmd-team-toggle',
    'data-cmd-conversation',
    'data-cmd-conversation-new',
    'data-cmd-conversations-all',
    'data-cmd-conversations-retry',
    'data-cmd-hq-station',
    'data-cmd-group-create',
    'data-cmd-group-link',
    'data-cmd-member-inventory',
    'data-cmd-home-feed',
    'data-cmd-setup-projects'
  ]) {
    if (active.hasAttribute?.(attribute))
      c.overviewFocus = { attribute, value: active.getAttribute(attribute) };
  }
  if (menu?.querySelector('summary') === active) c.overviewFocus = { menu: true };
  if (conversations?.querySelector('summary') === active)
    c.overviewFocus = { summary: '[data-cmd-conversations]' };
}

export function bindOverview(c) {
  if (c.viewMode !== 'details' || c.isPersonalHQ()) return;
  const root = c.container?.querySelector?.('.ws-cmd-overview');
  if (!root) return;
  const focus = c.overviewFocus;
  if (focus?.menu)
    root.querySelector('[data-cmd-add-workspace] summary')?.focus?.({ preventScroll: true });
  else if (focus?.summary)
    root.querySelector(focus.summary + ' summary')?.focus?.({ preventScroll: true });
  else if (focus)
    Array.from(root.querySelectorAll('[' + focus.attribute + ']'))
      .find(node => node.getAttribute(focus.attribute) === focus.value)
      ?.focus?.({ preventScroll: true });
  root.addEventListener('click', event => {
    const create = event.target.closest('[data-cmd-group-create]');
    const link = event.target.closest('[data-cmd-group-link]');
    if (create || link) {
      const menu = (create || link).closest('details');
      const opener = menu.querySelector('summary');
      menu.open = false;
      if (create) c.openGroupCreator({ entryPoint: 'group_overview', invoker: opener });
      else c.page?.membersPanel?.openAddPicker?.();
      return;
    }
    const folder = event.target.closest('[data-cmd-home-feed]');
    const setup = event.target.closest('[data-cmd-setup-projects]');
    if (folder || setup) {
      const menu = (folder || setup).closest('details');
      menu.open = false;
      if (folder) c.openHomeMapFeed('');
      else c.openLibrarySetupSheet(menu.querySelector('summary'));
      return;
    }
    if (event.target.closest('[data-cmd-member-inventory]')) {
      const owner = c.page?.membersPanel;
      if (owner) {
        owner.rollupsLoaded = true;
        void owner.loadRollups?.();
      }
      return;
    }
    const conversation = event.target.closest('[data-cmd-conversation]');
    if (conversation) {
      c.page?.openSession?.(conversation.getAttribute('data-cmd-conversation'));
      return;
    }
    if (event.target.closest('[data-cmd-conversation-new]')) {
      c.page?.createNewSession?.();
      return;
    }
    if (event.target.closest('[data-cmd-conversations-all]')) {
      c.conversationsShowAll = true;
      c.conversationsOpen = true;
      c.render();
      // The list grew under the button; the next one down takes its place.
      const listed = root.ownerDocument?.querySelectorAll?.('[data-cmd-conversation]') || [];
      listed[CONVERSATIONS_SHOWN]?.focus?.({ preventScroll: true });
      return;
    }
    if (event.target.closest('[data-cmd-conversations-retry]')) {
      void c.page?.loadSessions?.();
      return;
    }
    const station = event.target.closest('[data-cmd-hq-station]');
    if (station) {
      c.runHQStationAction(station.getAttribute('data-cmd-hq-station'), station);
      return;
    }
    const agent = event.target.closest('[data-cmd-team-agent]');
    const toggle = event.target.closest('[data-cmd-team-toggle]');
    if (agent || toggle) {
      c.teamExpanded = agent ? true : !c.teamExpanded;
      if (agent) c.selectAgent(agent.getAttribute('data-cmd-team-agent'), { focus: false });
      else c.render();
      c.container
        .querySelector(c.teamExpanded ? '.ws-cmd-garrison button' : '[data-cmd-team-toggle]')
        ?.focus?.({ preventScroll: true });
      return;
    }
    const shared = event.target.closest('.ws-cmd-team-empty [data-shared-assistant-add]');
    if (shared) {
      void c.addSharedAssistantFromOffer(shared);
      return;
    }
    const hire = event.target.closest(
      '.ws-cmd-team-empty [data-cmd-add-agent], .ws-cmd-linked-workspaces [data-cmd-hire-role]'
    );
    if (hire) c.requestHire(hire.getAttribute('data-cmd-hire-role'));
  });
  root.addEventListener('keydown', event => {
    const menu = event.target.closest('[data-cmd-add-workspace]');
    if (event.key === 'Escape' && menu?.open) {
      event.stopPropagation();
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
}
