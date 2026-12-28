import { chromeText as text } from './workspace-command-chrome.js';
import { experienceHTML, musicOverview, bindExperience } from './home-experience.js';
import { bindRoom } from './base-room.js';
import { bindInterestBase, interestBaseHTML } from './interest-base.js';
import { directMembers } from './workspace-detail-members.js';
import { linkedAgents, placesLine } from './linked-agents.js';
import { interiorHTML, bindInterior } from './workspace-interior.js';
import { welcomeHTML, bindWelcome } from './workspace-welcome.js';
import { bindFirstTickets } from './workspace-first-tickets.js';
import { bindNoteReviews } from './note-reviews.js';
import { bindFirstLook } from './project-first-look.js';

// Presentation and delegation only. Agent, member, work and resource state stay
// with WorkspaceCommandView and WorkspaceDetailPage's canonical owners.
export function compactTeamHTML(c, title = 'Team', shared = null) {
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
  const assistants = shared?.filter(name => !agents.some(agent => agent.name === name)) || [];
  const sharedRows = assistants
    .map(
      name =>
        `<li class="home-experience-shared"><span aria-hidden="true">${text(Array.from(name)[0])}</span><span><strong>${text(name)}</strong><small>Shared assistant</small></span></li>`
    )
    .join('');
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
        text(shared ? '' : agent.status?.label || 'Unknown') +
        '</span></button></li>'
    )
    .join('');
  return (
    '<section class="ws-cmd-team" aria-labelledby="ws-cmd-team-title"><header><h3 id="ws-cmd-team-title">' +
    text(title) +
    (unknown ? '' : ' <span>' + (agents.length + assistants.length) + '</span>') +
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
      : rows || sharedRows
        ? '<ul class="ws-cmd-team-list">' + rows + sharedRows + '</ul>'
        : c.teamExpanded
          ? ''
          : '<div class="ws-cmd-team-empty">' +
            c.emptyRosterHireHTML({ besideRoster: true }) +
            '</div>') +
    (c.teamExpanded && !unknown
      ? '<section class="ws-cmd-garrison">' + c.renderGarrison() + '</section>'
      : shared && agents.length
        ? ''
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
  const quiet = c.libraryEmptyState?.quiet ? c.libraryEmptyState : null;
  const fromShelf =
    c.groupTemplateStatus?.kind === 'managed_home'
      ? '<button type="button" class="ws-cmd-view-btn" data-cmd-setup-projects>' +
        (quiet ? 'Add ' + text(quiet.noun) + '…' : 'Put projects on the map…') +
        '</button>'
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

/**
 * quietMapState is the Map's state for a Base whose Overview asks which songs
 * the owner works on (music-base-active-songs): no shelf count, the Base's own
 * nouns, whether any song can still be added, and the active songs with no
 * workspace, by id, so one press takes exactly them. Pure.
 */
export function quietMapState(summary, toSetUp, activeIds) {
  const words = summary?.words && typeof summary.words === 'object' ? summary.words : {};
  const one = String(words.noun || '').trim() || 'Song';
  const many = String(words.noun_plural || '').trim() || one + 's';
  const ids = (Array.isArray(activeIds) ? activeIds : []).filter(
    id => typeof id === 'string' && id !== ''
  );
  return {
    quiet: true,
    toSetUp: Number.isInteger(toSetUp) && toSetUp > 0 ? toSetUp : 0,
    active: [...new Set(ids)],
    noun: one.toLowerCase(),
    nouns: many.toLowerCase()
  };
}

/**
 * activeUnmapped reads the Base's active songs that have no workspace yet, by
 * id: the songs the owner chose, never the rest of the library. null when the
 * read fails (never "none"); a page cursor a library write made stale starts
 * the read over once.
 */
export async function activeUnmapped(homeID, fetchImpl = (...args) => globalThis.fetch(...args)) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const ids = await readActiveUnmapped(homeID, fetchImpl);
    if (ids !== 'stale') return ids;
  }
  return null;
}

async function readActiveUnmapped(homeID, fetchImpl) {
  const ids = [];
  let cursor = '';
  try {
    do {
      const query = new URLSearchParams({
        status: 'active',
        connection: 'catalog_only',
        // The library serves at most 50 a page.
        page_size: '50'
      });
      if (cursor) query.set('cursor', cursor);
      const response = await fetchImpl(
        `/api/workspaces/${encodeURIComponent(homeID)}/assistant-program/library/projects?${query}`,
        { headers: { Accept: 'application/json' }, cache: 'no-store' }
      );
      // A later page's cursor goes stale when the library is written.
      if (!response.ok) return cursor && response.status === 409 ? 'stale' : null;
      const page = await response.json();
      for (const row of page?.rows || []) if (row?.status === 'active' && row.id) ids.push(row.id);
      cursor = String(page?.next_cursor || '');
    } while (cursor && ids.length < 500);
  } catch (_) {
    return null;
  }
  return ids;
}

// The quiet buttons: the active songs with no workspace, together, then any
// one song. attr names the press for each place that draws them.
export function quietAddHTML(state, { active, add }) {
  const n = state.active.length;
  return (
    (n
      ? '<button type="button" class="ws-cmd-map-setup-projects is-active-songs" ' +
        active +
        '>Add ' +
        n +
        ' active ' +
        text(n === 1 ? state.noun : state.nouns) +
        ' <span aria-hidden="true">→</span></button>'
      : '') +
    (state.toSetUp
      ? '<button type="button" class="ws-cmd-map-setup-projects is-add" ' +
        add +
        '><span aria-hidden="true">+</span> Add ' +
        text(state.noun) +
        '</button>'
      : '')
  );
}

// setupProjectsChipHTML is the Home map's "N to set up" button: shown once the
// Home has members (an empty Home's lot carries the same button) and its shelf
// has projects that are not on the map yet. A quiet Base (quietMapState) has
// no count: "Add N active songs" and "Add song" instead.
export function setupProjectsChipHTML(state, memberCount, hasLandmarks = false) {
  const show = memberCount || hasLandmarks;
  if (state?.quiet)
    return show
      ? quietAddHTML(state, { active: 'data-cmd-setup-active', add: 'data-cmd-setup-projects' })
      : '';
  const toSetUp = Number(state?.toSetUp);
  if (!show || !Number.isInteger(toSetUp) || toSetUp < 1) return '';
  return (
    '<button type="button" class="ws-cmd-map-setup-projects" data-cmd-setup-projects>' +
    '<b>' +
    toSetUp +
    '</b> to put on the map · Put on the map…</button>'
  );
}

export function linkedWorkspacesHTML(c, title = 'Linked workspaces') {
  if (!c.isGroupWorkspace()) return '';
  // Unread or unreadable membership has no count; it is never "0".
  const group = c.page?.membersPanel?.readFailed ? null : c.page?.membersPanel?.group;
  const software =
    c.page?.interestBase &&
    c.baseCollection?.collected?.collection?.interest === 'code' &&
    c.baseCollection.id === c.workspaceId();
  return (
    '<section class="ws-cmd-linked-workspaces" aria-label="Linked workspaces"><header><h3>' +
    text(software ? 'Project workspaces' : title) +
    ' <span data-members-count>' +
    (group ? '(' + directMembers(group).length + ')' : '') +
    '</span></h3>' +
    '<div class="ws-cmd-linked-actions"><button type="button" class="ws-cmd-agent-action" data-cmd-member-inventory>Member inventory</button>' +
    (c.page?.interestBase
      ? '<button type="button" class="ws-cmd-nav-btn" data-cmd-detachment-add aria-expanded="false">Add existing…</button>'
      : addWorkspaceMenuHTML(c)) +
    '</div>' +
    '</header>' +
    (c.page?.interestBase ? '<div data-cmd-detachment-picker hidden></div>' : '') +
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
  // The Music Base shows its workspaces beside its songs, once.
  const music = musicOverview(c);
  const base = c.page?.interestBase === true;
  const main =
    '<main class="ws-cmd-main">' +
    welcomeHTML(c) +
    interiorHTML(c) +
    (base ? linkedWorkspacesHTML(c, 'Projects') : '') +
    c.firstFolderHTML() +
    c.renderMissionPanel() +
    c.renderFollowUpsHost() +
    (music || base ? '' : linkedWorkspacesHTML(c)) +
    '</main>';
  const context = conversationsHTML(c) + capabilityAccessHTML(c);
  // Keep the workspace's canonical controls mounted with their usual owners.
  const experience = experienceHTML(
    c,
    title => compactTeamHTML(c, title, c.homeExperience.shared || []),
    '<div class="ws-cmd-layout home-experience-more">' +
      main +
      '<aside class="ws-cmd-context">' +
      context +
      '</aside></div>',
    music ? linkedWorkspacesHTML(c, 'Workspaces') : ''
  );
  if (experience) return experience;
  return (
    '<div class="ws-cmd-layout ws-cmd-overview">' +
    (base ? interestBaseHTML(c) : '') +
    main +
    '<aside class="ws-cmd-context">' +
    compactTeamHTML(c) +
    context +
    '</aside></div>'
  );
}

export function captureOverview(c) {
  c.leaveRoom?.();
  c.leaveRoom = null;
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
    'data-guide',
    'data-room-control',
    'data-home-press',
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
    'data-cmd-setup-projects',
    'data-cmd-first-folder',
    'data-cmd-mission-action',
    'data-interior-action',
    'data-look-note',
    'data-look-action',
    'data-review-toggle',
    'data-review-link',
    'data-review-retry',
    'data-review-move',
    'data-review-dismiss',
    'data-welcome-note',
    'data-first-checklist',
    'data-welcome-manager',
    'data-edit-focus',
    'data-focus-invite',
    'data-welcome-look',
    'data-decline-look',
    'data-interior-search'
  ]) {
    if (active.hasAttribute?.(attribute))
      c.overviewFocus = { attribute, value: active.getAttribute(attribute) };
  }
  if (menu?.querySelector('summary') === active) c.overviewFocus = { menu: true };
  if (conversations?.querySelector('summary') === active)
    c.overviewFocus = { summary: '[data-cmd-conversations]' };
}

export function bindOverview(c) {
  bindFirstLook(c);
  bindNoteReviews(c);
  if (/^data-(review|look)-/.test(c.overviewFocus?.attribute)) {
    const { attribute, value } = c.overviewFocus;
    Array.from(c.container.querySelectorAll('[' + attribute + ']'))
      .find(node => node.getAttribute(attribute) === value)
      ?.focus?.({ preventScroll: true });
    c.overviewFocus = null;
  }
  bindInterior(c);
  if (c.viewMode !== 'details' || c.isPersonalHQ()) return;
  const root = c.container?.querySelector?.('.ws-cmd-overview');
  if (!root) return;
  bindRoom(c, root);
  bindExperience(c, root);
  if (c.page?.interestBase) bindInterestBase(c, root);
  bindWelcome(c, root);
  bindFirstTickets(c, root);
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
    if (c.page?.interestBase && event.target.closest('[data-cmd-detachment-add]')) {
      if (c.detachmentPickerOpen) c.closeDetachmentPicker();
      else c.openDetachmentPicker();
      return;
    }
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
    if (event.target.closest('[data-cmd-first-folder]')) {
      c.openFirstFolderLink();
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
    const hire = event.target.closest('.ws-cmd-team-empty [data-cmd-add-agent]');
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
