import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactTeamHTML,
  linkedTeamHTML,
  linkedWorkspacesHTML,
  conversationsHTML,
  CONVERSATIONS_SHOWN,
  capabilityAccessHTML,
  bindOverview,
  quietMapState,
  activeUnmapped,
  setupProjectsChipHTML
} from './workspace-overview.js';
import { WorkspaceCommandView } from './workspace-command.js';

function view(count = 1) {
  const c = Object.create(WorkspaceCommandView.prototype);
  c.page = { workspaceId: 'w', workspace: { id: 'w' }, initialListsLoaded: true };
  c.agentGroups = () => ({
    agents: Array.from({ length: count }, (_, i) => ({ name: 'Agent ' + i })),
    unassigned: null
  });
  c.agentViewModel = group => ({
    ...group,
    encodedName: encodeURIComponent(group.name),
    entry: group.name === 'Agent 0',
    role: { label: 'Specialist' },
    status: { label: 'Ready to help' }
  });
  c.agentCharacterHTML = () => '<span aria-hidden="true">Face</span>';
  c.renderGarrison = () => '<div data-real-agent-controls>Existing controls</div>';
  return c;
}

test('Team is compact for zero, one and many agents; existing controls are on demand', () => {
  for (const count of [0, 1, 8]) {
    const c = view(count);
    const html = compactTeamHTML(c);
    assert.doesNotMatch(html, /data-real-agent-controls/);
    assert.equal((html.match(/data-cmd-team-agent=/g) || []).length, count);
    if (!count) assert.match(html, /Hire an agent/);
    else assert.match(html, /Lead · Specialist/);
    c.teamExpanded = true;
    assert.match(compactTeamHTML(c), /data-real-agent-controls/);
  }
});

test('unavailable roster/resource data is not empty, and labels remain literal', () => {
  const c = view();
  c.agentGroups = () => {
    throw new Error('unavailable');
  };
  assert.match(compactTeamHTML(c), /not yet available/);
  assert.doesNotMatch(compactTeamHTML(c), /Hire an agent/);
  c.teamExpanded = true;
  assert.doesNotMatch(compactTeamHTML(c), /data-real-agent-controls|Hire an agent/);
  assert.match(compactTeamHTML(c), /data-cmd-team-toggle aria-expanded="false" disabled/);
  c.page.sessionsLoadFailed = true;
  c.page.sessions = [];
  assert.match(conversationsHTML(c), /ws-cmd-resource-row modern-btn modern-btn-secondary/);
  c.mapStationRegistry = () => [{ key: 'fixture-station', label: 'Declared station' }];
  assert.match(
    capabilityAccessHTML(c),
    /modern-btn modern-btn-secondary" data-cmd-hq-station="fixture-station"/
  );
  assert.match(conversationsHTML(c), /<span>Conversations<\/span><span>Unknown/);
  c.agentGroups = () => ({ agents: [{ name: '<script>team</script>' }] });
  assert.match(compactTeamHTML(c), /&lt;script&gt;team&lt;\/script&gt;/);
  assert.doesNotMatch(compactTeamHTML(c), /<script>/);
});

test('a group’s Team names the agents of the workspaces inside it, once each, as text', () => {
  const c = view();
  const song = n => ({ id: 's' + n, name: 'Album-' + n, agents: ['REAPER Assistant'] });
  const group = {
    id: 'w',
    kind: 'group',
    agents: ['Agent 0'],
    children: [
      {
        id: 'albums',
        name: 'Albums',
        kind: 'group',
        agents: ['Albums Manager'],
        children: [1, 2, 3].map(song)
      }
    ]
  };
  c.page.membersPanel = { group };
  const faces = [];
  c.agentCharacterHTML = agent => {
    faces.push(agent);
    return '<span aria-hidden="true">Face</span>';
  };

  // A leaf workspace shows nothing more, whatever the tree holds.
  assert.equal(linkedTeamHTML(c), '');
  assert.doesNotMatch(compactTeamHTML(c), /In linked workspaces/);

  c.page.workspace.kind = 'group';
  const html = compactTeamHTML(c);
  assert.match(
    html,
    /<h4 id="ws-cmd-team-linked-title">In linked workspaces <span>2<\/span><\/h4>/
  );
  assert.match(html, /<strong>Albums Manager<\/strong><small>Albums<\/small>/);
  assert.match(html, /<strong>REAPER Assistant<\/strong><small>3 workspaces<\/small>/);
  assert.equal((html.match(/REAPER Assistant/g) || []).length, 1, 'a shared agent is listed once');
  // The group's own team keeps its count and its controls; a linked agent has none.
  assert.match(html, /Team <span>1<\/span>/);
  assert.equal((html.match(/data-cmd-team-agent=/g) || []).length, 1);
  const linked = linkedTeamHTML(c);
  assert.doesNotMatch(linked, /<button|<a |href=|data-cmd-team-agent/);
  assert.deepEqual(
    faces.filter(agent => agent.tone).map(agent => agent.name),
    ['Albums Manager', 'REAPER Assistant', 'Albums Manager', 'REAPER Assistant']
  );

  // It stays under the open controls, and survives an unreadable own roster.
  c.teamExpanded = true;
  assert.match(compactTeamHTML(c), /data-real-agent-controls[\s\S]*In linked workspaces/);
  c.agentGroups = () => {
    throw new Error('unavailable');
  };
  assert.match(compactTeamHTML(c), /not yet available[\s\S]*In linked workspaces/);

  // No agents inside, or no tree yet: no heading at all.
  c.page.membersPanel = { group: { id: 'w', children: [{ id: 'm', name: 'Empty' }] } };
  assert.equal(linkedTeamHTML(c), '');
  c.page.membersPanel = { group: null };
  assert.equal(linkedTeamHTML(c), '');
  delete c.page.membersPanel;
  assert.equal(linkedTeamHTML(c), '');

  c.page.membersPanel = {
    group: { id: 'w', children: [{ id: 'm', name: '<b>M</b>', agents: ['<script>x</script>'] }] }
  };
  assert.match(linkedTeamHTML(c), /&lt;script&gt;x&lt;\/script&gt;<\/strong><small>&lt;b&gt;M/);
  assert.doesNotMatch(linkedTeamHTML(c), /<script>|<b>/);
});

test('only a group gets linked-workspace controls, backed by the existing members host', () => {
  const c = view();
  assert.equal(linkedWorkspacesHTML(c), '');
  c.page.workspace.kind = 'group';
  const html = linkedWorkspacesHTML(c);
  assert.match(html, /data-cmd-members-host/);
  assert.match(html, /data-cmd-group-create>Create new/);
  assert.match(html, /data-cmd-group-link>Add existing/);
  assert.match(html, /data-members-count><\/span>/, 'unread membership is not zero');
  c.page.membersPanel = { group: { id: 'w', kind: 'group', children: [{ id: 'm' }] } };
  assert.match(linkedWorkspacesHTML(c, 'Workspaces'), /<h3>Workspaces <span[^>]*>\(1\)/);
});

test('a managed Home adds workspaces from its own shelf; a plain group does not', () => {
  const c = view();
  c.page.workspace.kind = 'group';
  assert.doesNotMatch(linkedWorkspacesHTML(c), /data-cmd-setup-projects/);
  c.groupTemplateStatus = { kind: 'managed_home' };
  assert.match(
    linkedWorkspacesHTML(c),
    /data-cmd-setup-projects>Put projects on the map…<\/button>/
  );
});

// music-base-active-songs: a Base whose Overview asks which songs the owner
// works on counts nothing on its Map. Its active songs with no workspace are
// offered together, by id; any other song is one "Add song" away.
test('a quiet Base’s Map offers its active songs together and Add song, with no count', async () => {
  const words = { noun: 'Song', noun_plural: 'Songs' };
  const state = quietMapState({ words }, 6, ['a', 'b', 'a', '', null]);
  assert.deepEqual(state, {
    quiet: true,
    toSetUp: 6,
    active: ['a', 'b'],
    noun: 'song',
    nouns: 'songs'
  });
  const html = setupProjectsChipHTML(state, 3);
  assert.match(
    html,
    /data-cmd-setup-active>Add 2 active songs <span aria-hidden="true">→<\/span><\/button>/
  );
  assert.match(
    html,
    /data-cmd-setup-projects><span aria-hidden="true">\+<\/span> Add song<\/button>/
  );
  assert.doesNotMatch(html, /to put on the map|on the shelf|<b>/);
  assert.equal(setupProjectsChipHTML(state, 0), '', 'an empty Base’s lot has the buttons');
  assert.doesNotMatch(
    setupProjectsChipHTML(quietMapState({ words }, 0, ['a']), 2),
    /Add song/,
    'nothing left to add'
  );
  assert.match(setupProjectsChipHTML(quietMapState({ words }, 1, ['a']), 2), /Add 1 active song /);
  assert.equal(setupProjectsChipHTML(quietMapState({ words }, 0, []), 2), '');
  // The read names only active songs with no workspace, and fails closed.
  const seen = [];
  const fetchImpl = async url => {
    seen.push(url);
    return {
      ok: true,
      json: async () => ({
        rows: [
          { id: 'x', status: 'active' },
          { id: 'y', status: 'on_hold' }
        ]
      })
    };
  };
  assert.deepEqual(await activeUnmapped('base 1', fetchImpl), ['x']);
  assert.match(
    seen[0],
    /\/api\/workspaces\/base%201\/assistant-program\/library\/projects\?status=active&connection=catalog_only&page_size=50$/
  );
  // A failed read is unknown, never "already on the Map".
  assert.equal(await activeUnmapped('b', async () => ({ ok: false, status: 500 })), null);
  assert.equal(
    await activeUnmapped('b', async () => {
      throw new Error('offline');
    }),
    null
  );
  // A later page made stale by a library write starts the read over once.
  let calls = 0;
  const paged = async url => {
    calls++;
    if (calls === 2) return { ok: false, status: 409 };
    const second = url.includes('cursor=');
    return {
      ok: true,
      json: async () =>
        second
          ? { rows: [{ id: 'z', status: 'active' }] }
          : { rows: [{ id: 'y', status: 'active' }], next_cursor: 'c1' }
    };
  };
  assert.deepEqual(await activeUnmapped('b', paged), ['y', 'z']);
  assert.equal(calls, 4);
});

test('the Home map’s “to set up” button shows only with members and projects waiting', () => {
  assert.equal(setupProjectsChipHTML(null, 3), '');
  assert.equal(setupProjectsChipHTML({ toSetUp: 4 }, 0), '', 'an empty Home’s lot has the button');
  assert.equal(setupProjectsChipHTML({ toSetUp: 0 }, 3), '');
  assert.equal(setupProjectsChipHTML({ toSetUp: 1.5 }, 3), '');
  assert.match(
    setupProjectsChipHTML({ shelf: 6, toSetUp: 4 }, 1),
    /data-cmd-setup-projects><b>4<\/b> to put on the map · Put on the map…<\/button>/
  );
});

test('opening a team row chooses the same agent and exposes its real controls', () => {
  const c = view();
  const listeners = {};
  c.viewMode = 'details';
  c.container = {
    querySelector: selector =>
      selector === '.ws-cmd-overview'
        ? {
            addEventListener: (name, fn) => {
              listeners[name] = fn;
            }
          }
        : null
  };
  const calls = [];
  c.selectAgent = (...args) => calls.push(args);
  bindOverview(c);
  const agent = { getAttribute: () => 'Agent%200' };
  listeners.click({
    target: { closest: selector => (selector === '[data-cmd-team-agent]' ? agent : null) }
  });
  assert.equal(c.teamExpanded, true);
  assert.deepEqual(calls, [['Agent%200', { focus: false }]]);
});

test('pure Overview mounting does not reload the tree or rollups', async () => {
  const c = view();
  c.page.workspace.kind = 'group';
  c.viewMode = 'details';
  c.active = true;
  const calls = [];
  c.page.membersPanel = {
    syncWorkspace: () => calls.push('tree'),
    loadRollups: () => calls.push('rollups')
  };
  c.container = { querySelector: () => ({}) };
  c.mountSharedSurface = () => ({ removeAttribute() {} });
  await c.syncDetachmentSurface();
  await c.syncDetachmentSurface();
  assert.deepEqual(calls, []);
});

// FR-38 to FR-41: Overview lists past conversations itself, most recent first,
// and never calls an unread list empty.
test('the Conversations row: most recent first, five, then Show all', () => {
  const c = view();
  const at = day => `2026-11-${String(day).padStart(2, '0')}T10:00:00Z`;
  c.page.sessions = Array.from({ length: 7 }, (_, i) => ({
    id: 's' + i,
    title: 'Chat ' + i,
    updated_at: at(i + 1)
  }));
  const html = conversationsHTML(c);
  assert.equal(CONVERSATIONS_SHOWN, 5);
  assert.match(html, /<span>Conversations<\/span><span>7<\/span>/);
  const order = [...html.matchAll(/data-cmd-conversation="(s\d)"/g)].map(match => match[1]);
  assert.deepEqual(order, ['s6', 's5', 's4', 's3', 's2']);
  assert.match(html, /data-cmd-conversations-all>Show all \(7\)/);
  assert.match(html, /data-cmd-conversation-new>New conversation</);
  assert.doesNotMatch(html, /Resources/);
  c.conversationsShowAll = true;
  assert.equal((conversationsHTML(c).match(/data-cmd-conversation="/g) || []).length, 7);
  assert.doesNotMatch(conversationsHTML(c), /Show all/);
});

test('loading, failed and empty conversations each say what they are', () => {
  const c = view();
  c.page.sessions = [];
  assert.match(conversationsHTML(c), /<p>No conversations yet\.<\/p>/);
  for (const state of [
    { initialListsLoaded: false },
    { sessionsLoading: true },
    { sessionsLoadFailed: true }
  ]) {
    Object.assign(
      c.page,
      { initialListsLoaded: true, sessionsLoading: false, sessionsLoadFailed: false },
      state
    );
    const html = conversationsHTML(c);
    assert.match(html, /Conversations are not yet available\./);
    assert.doesNotMatch(html, /No conversations yet/);
    assert.equal(/data-cmd-conversations-retry/.test(html), state.sessionsLoadFailed === true);
  }
});

// FR-42: Agent memory is one of Overview's stations; linked folders are not.
test('Agent memory joins Stations, linked folders stay in Files', () => {
  const c = view();
  c.mapStationRegistry = () => [
    { key: 'memory', label: 'Agent memory' },
    { key: 'folder:d1', label: 'Demos' },
    { key: 'folders-more', label: 'More folders' }
  ];
  const html = capabilityAccessHTML(c);
  assert.match(html, /data-cmd-hq-station="memory">Agent memory</);
  assert.doesNotMatch(html, /Demos|More folders/);
});
