import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { WorkspaceCommandView } from './workspace-command.js';
import { OverlayCoordinator } from './workspace-overlay-coordinator.js';
import { wireWorkspaceFollowUps } from './workspace-followups.js';
import { HQ_LABELS, tacticalTermsIn } from './hq-labels.js';

// The constructor only reads the DOM (getElementById) and returns early from
// setup() when there's no container — a null-returning stub is enough to build
// an instance whose pure format helpers we can exercise.
globalThis.document = { getElementById: () => null };
globalThis.localStorage = {
  getItem: () => null,
  setItem() {},
  removeItem() {}
};
const view = new WorkspaceCommandView(null);

test('declining a first look in Map or Files discloses model sharing but sends nothing', async () => {
  const previous = globalThis.window;
  const fetcher = globalThis.fetch;
  const folder = { id: 'link', name: 'Notes', lead: 'Milo', review: 'reviewed' };
  const command = new WorkspaceCommandView({
    workspaceId: 'w',
    linkedLookOffer: { look_around: [folder] }
  });
  let message,
    calls = 0;
  try {
    globalThis.window = {
      confirm: copy => {
        message = copy;
        return false;
      }
    };
    globalThis.fetch = async () => {
      calls++;
    };
    await command.runLinkedLook('link');
    assert.match(message, /Milo.*Notes.*names only.*model provider/);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = fetcher;
    globalThis.window = previous;
  }
});

test('anchored header and folder rows show the real root, sidecar and relink state', () => {
  const workspace = {
    shape: 'anchored',
    home_directory: '/Users/test',
    sidecar_path: '/Users/test/Ori Workspaces/client',
    anchor: { directory_reference_id: 'a', path: '/Users/test/Client', missing: true }
  };
  const command = new WorkspaceCommandView({ workspace });
  assert.match(command.anchorDetailsHTML(), /Anchored to ~\/Client/);
  assert.match(command.anchorDetailsHTML(), /Ori’s notes and settings: ~\/Ori Workspaces\/client/);
  assert.match(command.anchorDetailsHTML(), /Folder not found/);
  assert.match(command.anchorDetailsHTML(), /data-cmd-relink-anchor="a"/);
  assert.equal(command.folderRole({ id: 'a' }).label, 'Anchored folder');
  assert.equal(command.folderRole({ id: 'other' }).label, 'Reference');
});

test('the Map header leaves out the folder facts and workflow line unless the folder is missing (map-above-the-fold)', () => {
  const workspace = {
    name: 'Downloads',
    shape: 'anchored',
    home_directory: '/Users/test',
    sidecar_path: '/Users/test/Ori Workspaces/downloads',
    anchor: { directory_reference_id: 'a', path: '/Users/test/Downloads' },
    mcp_bindings: [],
    skill_bindings: []
  };
  const command = new WorkspaceCommandView(null);
  command.page = { workspaceId: 'w', workspace, tasks: [], buildAgentGroups: () => [] };
  const bar = mode => {
    command.viewMode = mode;
    return command.commandBarHTML(workspace, workspace.name, 'Guided', {});
  };
  const overview = bar('details');
  assert.match(overview, /Anchored to ~\/Downloads/);
  assert.match(overview, /Workflow · Guided/);
  assert.doesNotMatch(overview, /ws-cmd-topbar[^"]*is-map/);
  const map = bar('map');
  assert.match(map, /class="ws-cmd-topbar ws-cmd-compact is-map"/);
  assert.doesNotMatch(map, /Anchored to|Ori’s notes and settings|Workflow · Guided/);
  assert.doesNotMatch(map, /id="workspace-command-subtitle"/);
  // A folder Ori cannot find is said on every tab, with its Relink.
  workspace.anchor.missing = true;
  const missing = bar('map');
  assert.match(missing, /Folder not found/);
  assert.match(missing, /data-cmd-relink-anchor="a"/);
});

test('filesystem loadout rows expose alias, escaped root and exact read-only policy', () => {
  const command = new WorkspaceCommandView(null);
  command.page = { workspace: { home_directory: '/Users/test' } };
  const row = {
    bindingId: 'a',
    name: 'filesystem',
    alias: 'anchor-folder',
    roots: ['/Users/test/<Client>'],
    allowedTools: ['read_file'],
    enabled: true
  };
  const html = command.loadoutSectionHTML('mcp', 'MCP Tools', [row], 'Reader');
  assert.match(html, /anchor-folder · ~\/&lt;Client&gt; · read-only/);
  assert.match(html, /Remove MCP server filesystem/);
  assert.doesNotMatch(html, / Locked/);
  const managed = command.loadoutSectionHTML(
    'mcp',
    'MCP Tools',
    [{ ...row, alias: 'workspace-files', allowedTools: null, locked: true }],
    'Reader'
  );
  assert.match(managed, /workspace-files/);
  assert.match(managed, / Locked/);
  assert.doesNotMatch(managed, /read-only/);
});

function makeToggleButton() {
  return {
    attrs: {},
    classList: { toggle() {} },
    setAttribute(name, value) {
      this.attrs[name] = value;
    }
  };
}

function makeListenerRoot() {
  return {
    listener: null,
    addEventListener(type, listener) {
      if (type === 'click') this.listener = listener;
    }
  };
}

function makeSectionClickTarget(section) {
  return {
    closest(selector) {
      if (selector !== '[data-cmd-section]') return null;
      return {
        getAttribute(name) {
          return name === 'data-cmd-section' ? section : '';
        }
      };
    }
  };
}

function makeAttributeClickTarget(attrs) {
  return {
    closest(selector) {
      if (selector.includes('data-cmd-mission-action') && attrs['data-cmd-mission-action']) {
        return {
          getAttribute(name) {
            return attrs[name] || '';
          }
        };
      }
      if (selector.includes('data-cmd-open-task') && attrs['data-cmd-open-task']) {
        return {
          getAttribute(name) {
            return attrs[name] || '';
          }
        };
      }
      if (selector.includes('data-cmd-primary-section') && attrs['data-cmd-primary-section']) {
        return {
          getAttribute(name) {
            return attrs[name] || '';
          }
        };
      }
      if (selector.includes('data-cmd-manage-section') && attrs['data-cmd-manage-section']) {
        return {
          getAttribute(name) {
            return attrs[name] || '';
          }
        };
      }
      const matchedAttr = Object.keys(attrs).find(
        attr =>
          selector === '[' + attr + ']' ||
          selector.startsWith('[' + attr + '=') ||
          selector.includes('][' + attr + ']') ||
          selector.includes('][' + attr + '=')
      );
      if (matchedAttr) {
        return {
          getAttribute(name) {
            return attrs[name] || '';
          }
        };
      }
      if (
        selector.includes('data-cmd-open-section') &&
        selector.includes('data-cmd-item-id') &&
        attrs['data-cmd-open-section'] &&
        attrs['data-cmd-item-id']
      ) {
        return {
          getAttribute(name) {
            return attrs[name] || '';
          }
        };
      }
      return null;
    }
  };
}

test('statusTone maps an agent status to a visual tone', () => {
  assert.equal(view.statusTone('working', ''), 'working');
  assert.equal(view.statusTone('', 'running a task'), 'working');
  assert.equal(view.statusTone('busy', ''), 'working');
  assert.equal(view.statusTone('error', ''), 'alert');
  assert.equal(view.statusTone('failed', ''), 'alert');
  assert.equal(view.statusTone('waiting', ''), 'waiting');
  assert.equal(view.statusTone('needs-input', ''), 'needs-input');
  assert.equal(view.statusTone('completed', ''), 'done');
  assert.equal(view.statusTone('idle', ''), 'idle');
  assert.equal(view.statusTone('', ''), 'idle');
});

test('taskTone maps a task status to a visual tone', () => {
  assert.equal(view.taskTone('pending'), 'pending');
  assert.equal(view.taskTone('in_progress'), 'working');
  assert.equal(view.taskTone('completed'), 'done');
  assert.equal(view.taskTone('done'), 'done');
  assert.equal(view.taskTone('failed'), 'alert');
  assert.equal(view.taskTone('cancelled'), 'alert');
  assert.equal(view.taskTone('anything-else'), 'pending');
});

test('opsModeLabel maps workflow modes to friendly labels', () => {
  const withMode = mode => {
    view.page = { workspace: { workspace_settings: { workflow: { mode } } } };
    return view.opsModeLabel();
  };
  assert.equal(withMode('guided'), 'Guided');
  assert.equal(withMode('direct'), 'Direct');
  assert.equal(withMode('plan_then_execute'), 'Autonomous');
  assert.equal(withMode(''), '');
});

test('computeStats reads counts from the page instance', () => {
  view.page = {
    buildAgentGroups: () => [
      { isWorkspaceAgent: true, isUnassigned: false },
      { isWorkspaceAgent: true, isUnassigned: false },
      { isWorkspaceAgent: false, isUnassigned: true } // unassigned bucket, not an agent
    ],
    tasks: [{ status: 'pending' }, { status: 'in_progress' }, { status: 'completed' }],
    workspace: { mcp_bindings: [{}, {}], skill_bindings: [{}] }
  };
  // No open-task figure: the work count is the server's, never derived from
  // this task list (PRD 760 FR-6).
  assert.deepEqual(view.computeStats(), { agents: 2, mcp: 2, skills: 1, tools: 3 });
});

test('rendered command copy uses detailed-view vocabulary', () => {
  const readoutRoot = makeListenerRoot();
  const garrisonRoot = makeListenerRoot();
  const railRoot = makeListenerRoot();
  const backButton = makeListenerRoot();
  const container = {
    hidden: true,
    innerHTML: '',
    querySelector(selector) {
      if (selector === '[data-ws-cmd-detailed]') return backButton;
      if (selector === '.ws-cmd-readout') return readoutRoot;
      if (selector === '.ws-cmd-garrison') return garrisonRoot;
      if (selector === '.ws-cmd-rail') return railRoot;
      return null;
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container,
    detailedView: { hidden: false },
    toggleBtn: makeToggleButton(),
    active: true,
    page: {
      workspaceId: 'workspace-1',
      workspace: {
        name: 'Demo Workspace',
        description: 'A focused production workspace for launch planning and execution.',
        tags: ['launch', 'ops'],
        workspace_settings: { workflow: { mode: 'guided' } },
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [{ status: 'pending' }],
      files: [],
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      buildAgentGroups: () => [
        {
          name: 'Atlas',
          isWorkspaceAgent: true,
          isUnassigned: false,
          tasks: [{ id: 'task-1', description: 'Draft plan', status: 'pending' }]
        },
        {
          name: 'Builder',
          isWorkspaceAgent: true,
          isUnassigned: false,
          tasks: []
        }
      ],
      isWorkspaceEntryAgent: name => name === 'Atlas',
      getAgentAvatarPresentation: name => ({ initials: name.slice(0, 2), style: '' }),
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: false, model: 'gpt-test' }),
      getAgentSkillSummary: () => ({ count: 0 })
    },
    persist() {}
  });

  commandView.render();

  assert.match(container.innerHTML, /Workflow · Guided/);
  assert.match(container.innerHTML, /workspace-command-mission-card/);
  assert.match(container.innerHTML, /Mission/);
  assert.match(container.innerHTML, /A focused production workspace/);
  assert.match(container.innerHTML, /launch/);
  // The back action points at Home, the canonical workspace overview, and says
  // "Home" rather than leaning on the /workspaces compatibility redirect
  // (PRD FR11/FR12). Workspace-SCOPED links below are unchanged.
  assert.match(
    container.innerHTML,
    /href="\/" aria-label="Back to the workspace map on Home">Home</
  );
  assert.doesNotMatch(container.innerHTML, /href="\/workspaces"/);
  // The workspace canvas is retired: nothing in the header links to it.
  assert.doesNotMatch(container.innerHTML, /\/canvas/);
  assert.match(container.innerHTML, /data-cmd-settings aria-haspopup="dialog"/);
  assert.doesNotMatch(container.innerHTML, /data-cmd-resources|>Resources</);
  assert.doesNotMatch(container.innerHTML, /data-cmd-edit-identity=/);
  // Counts belong to Tickets; workspace tools remain reachable in Settings.
  assert.match(container.innerHTML, /data-cmd-view-mode="tickets"/);
  assert.match(container.innerHTML, /data-cmd-ticket-count/);
  assert.doesNotMatch(container.innerHTML, /ws-cmd-readout/);
  assert.match(container.innerHTML, /data-cmd-settings aria-haspopup="dialog"/);
  // Overview lists past conversations and the stations, Agent memory among
  // them; notes and files are in the Files tab. Team controls stay contextual.
  assert.match(
    container.innerHTML,
    /<section class="ws-cmd-conversations" aria-label="Conversations">/
  );
  assert.match(container.innerHTML, /data-cmd-hq-station="memory">Agent memory</);
  assert.doesNotMatch(container.innerHTML, /data-cmd-resource-section|ws-cmd-resource-access/);
  assert.match(container.innerHTML, /data-cmd-team-agent="Atlas"/);
  assert.doesNotMatch(container.innerHTML, /class="ws-cmd-deck"|<aside class="ws-cmd-rail/);
  commandView.teamExpanded = true;
  commandView.render();
  assert.match(container.innerHTML, /★ Acting Commander/);
  assert.match(container.innerHTML, />Model<\/span>/);
  assert.match(container.innerHTML, /Tickets · 1/);
  assert.match(container.innerHTML, /title="Run"/);
  assert.match(container.innerHTML, /data-cmd-team-toggle aria-expanded="true"/);
  assert.doesNotMatch(
    container.innerHTML,
    /Quest Log|Keeper|Field Unit|Intel|Comms|Supply Lines|Standing Orders|Tools · MCP|Ops mode|Deploy|✦/
  );
});

// --- Non-HQ Details snapshot (PRD 766 FR1) ------------------------------------
// The HQ gets its own Details branch; every other workspace must render the
// markup it rendered before. This pins the whole Details write for an ordinary
// workspace. When a change here is deliberate, regenerate the file with
// UPDATE_SNAPSHOTS=1 and review its diff like code.

const DETAILS_SNAPSHOT = new URL(
  '../../../../../tests/fixtures/workspace-command-details.snapshot.html',
  import.meta.url
);

function ordinaryDetailsMarkup() {
  const container = {
    hidden: false,
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container,
    detailedView: { hidden: false },
    toggleBtn: makeToggleButton(),
    active: true,
    viewMode: 'details',
    page: {
      workspaceId: 'workspace-1',
      workspace: {
        id: 'workspace-1',
        name: 'Demo Workspace',
        description: 'A focused production workspace for launch planning and execution.',
        tags: ['launch', 'ops'],
        workspace_settings: { workflow: { mode: 'guided' } },
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [{ status: 'pending' }],
      files: [{ name: 'brief.md', path: 'brief.md' }],
      notes: [{ id: 'n1', title: 'Launch checklist', content: 'Ship it' }],
      schedules: [],
      sessions: [],
      directories: [],
      buildAgentGroups: () => [
        {
          name: 'Atlas',
          isWorkspaceAgent: true,
          isUnassigned: false,
          tasks: [{ id: 'task-1', description: 'Draft plan', status: 'pending' }]
        },
        { name: 'Builder', isWorkspaceAgent: true, isUnassigned: false, tasks: [] }
      ],
      isWorkspaceEntryAgent: name => name === 'Atlas',
      getAgentAvatarPresentation: name => ({ initials: name.slice(0, 2), style: '' }),
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: false, model: 'gpt-test' }),
      getAgentSkillSummary: () => ({ count: 0 })
    },
    persist() {}
  });
  commandView.render();
  return container.innerHTML;
}

test('an ordinary workspace renders the Details markup it always has (FR1)', () => {
  const markup = ordinaryDetailsMarkup();
  // Rendering is deterministic for the same state; a second render must agree.
  assert.equal(ordinaryDetailsMarkup(), markup);
  assert.doesNotMatch(markup, /ws-cmd-layout is-hq/);
  if (process.env.UPDATE_SNAPSHOTS === '1') {
    writeFileSync(DETAILS_SNAPSHOT, markup);
    return;
  }
  const expected = readFileSync(DETAILS_SNAPSHOT, 'utf8');
  if (markup === expected) return;
  // Name the first difference rather than dumping two 40 KB strings.
  let at = 0;
  while (at < markup.length && markup[at] === expected[at]) at += 1;
  assert.fail(
    'non-HQ Details markup changed at offset ' +
      at +
      '\n  expected: …' +
      expected.slice(Math.max(0, at - 80), at + 120) +
      '\n  actual:   …' +
      markup.slice(Math.max(0, at - 80), at + 120) +
      '\nRun UPDATE_SNAPSHOTS=1 only if the change is deliberate.'
  );
});

// --- Map snapshots (PRD 767 FR1) ----------------------------------------------
// Pin the ordinary map and HQ grounds separately; the switch is tested below.
// Regenerate with UPDATE_SNAPSHOTS=1 only for a deliberate change.

const MAP_SNAPSHOTS = {
  plain: new URL(
    '../../../../../tests/fixtures/workspace-command-map.snapshot.html',
    import.meta.url
  ),
  hqFree: new URL(
    '../../../../../tests/fixtures/workspace-command-map-hq-free.snapshot.html',
    import.meta.url
  )
};

function mapMarkup({ hq = false } = {}) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    selectedAgentKey: '',
    activeMapWindow: '',
    mapInventorySection: '',
    activeSystemTab: 'memory',
    viewMode: 'map',
    mapArrangement: 'free',
    mapArrangementFor: 'workspace-1',
    page: {
      workspaceId: 'workspace-1',
      workspace: {
        id: 'workspace-1',
        slug: 'demo',
        name: 'Demo Workspace',
        ...(hq ? { designation: 'personal_hq' } : {}),
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [{ id: 'task-1', to: 'Atlas', description: 'Draft plan', status: 'pending' }],
      notes: [{ id: 'n1', title: 'Launch checklist', content: 'Ship it' }],
      buildAgentGroups: () => [
        {
          name: 'Atlas',
          isWorkspaceAgent: true,
          isUnassigned: false,
          tasks: [{ id: 'task-1', description: 'Draft plan', status: 'pending' }]
        },
        { name: 'Builder', isWorkspaceAgent: true, isUnassigned: false, tasks: [] }
      ],
      isWorkspaceEntryAgent: name => name === 'Atlas',
      getAgentAvatarPresentation: name => ({ initials: name.slice(0, 2), style: '' }),
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: false, model: 'gpt-test' }),
      getAgentSkillSummary: () => ({ count: 0 })
    }
  });
  return commandView.renderOperationsMap();
}

// The HQ's arrangement control row, cut out so the rest can be compared.
function withoutArrangementRow(markup) {
  return markup.replace(/<div class="ws-cmd-map-arrangement"[\s\S]*?<\/div><\/div>/, '');
}

function assertSnapshot(name, markup) {
  const file = MAP_SNAPSHOTS[name];
  if (process.env.UPDATE_SNAPSHOTS === '1') {
    writeFileSync(file, markup);
    return;
  }
  const expected = readFileSync(file, 'utf8');
  if (markup === expected) return;
  let at = 0;
  while (at < markup.length && markup[at] === expected[at]) at += 1;
  assert.fail(
    name +
      ' map markup changed at offset ' +
      at +
      '\n  expected: …' +
      expected.slice(Math.max(0, at - 80), at + 120) +
      '\n  actual:   …' +
      markup.slice(Math.max(0, at - 80), at + 120) +
      '\nRun UPDATE_SNAPSHOTS=1 only if the change is deliberate.'
  );
}

test('an ordinary workspace renders the Map markup it always has (767 FR1)', () => {
  const markup = mapMarkup();
  assert.equal(mapMarkup(), markup);
  assert.doesNotMatch(markup, /ws-cmd-map-arrangement|is-flow/);
  assertSnapshot('plain', markup);
});

test('the saved Free preference renders the HQ grounds, plus the switch', () => {
  const markup = mapMarkup({ hq: true });
  assert.equal(mapMarkup({ hq: true }), markup);
  assert.doesNotMatch(markup, /is-flow/);
  assert.match(markup, /ws-cmd-map-hq-station/);
  assertSnapshot('hqFree', withoutArrangementRow(markup));
});

test('the HQ opens in Grounds unless Flow was selected; Flow keeps its lanes and switch', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  Object.assign(view, {
    selectedAgentKey: '',
    activeMapWindow: '',
    page: { workspace: { id: 'hq-1', designation: 'personal_hq' }, tasks: [] }
  });
  assert.match(
    view.renderOperationsMap(),
    /data-cmd-map-arrangement="free" aria-pressed="true">Grounds</
  );
  view.mapArrangement = 'flow';
  const html = view.renderOperationsMap();
  assert.match(html, /class="ws-cmd-map-shell is-hq is-flow"/);
  assert.match(html, /role="region" aria-label="Workspace operations map"/);
  assert.match(html, /role="group" aria-label="Map arrangement"/);
  assert.match(html, /data-cmd-map-arrangement="flow" aria-pressed="true">Flow</);
  assert.match(html, /data-cmd-map-arrangement="free" aria-pressed="false">Grounds</);
  const lanes = [
    ...html.matchAll(/<section class="ws-cmd-flow-lane[^"]*" aria-labelledby="([^"]+)"/g)
  ];
  assert.deepEqual(
    lanes.map(match => match[1]),
    ['ws-cmd-flow-sources-title', 'ws-cmd-flow-lead-title', 'ws-cmd-flow-needs-title']
  );
  assert.match(html, />What Ori reads</);
  assert.match(html, />Your lead agent</);
  assert.match(html, />What needs you</);
  // FR15, FR16: no belt, no positioned buildings, nothing to drag.
  assert.doesNotMatch(html, /ws-cmd-map-belt/);
  assert.doesNotMatch(html, /--station-x|--station-y|ws-cmd-map-hq-station|data-station-drag/);
  // Both arrangements use the same shared-header Give work, never a second FAB.
  assert.doesNotMatch(html, /data-cmd-map-give-work/);
  assert.deepEqual(tacticalTermsIn(html), []);
});

test('a group HQ is never Flow, and an ordinary workspace has no switch', () => {
  const group = Object.create(WorkspaceCommandView.prototype);
  Object.assign(group, {
    page: { workspace: { id: 'g', kind: 'group', designation: 'personal_hq' }, tasks: [] }
  });
  assert.equal(group.isHQFlowMap(), false);
  const plain = Object.create(WorkspaceCommandView.prototype);
  Object.assign(plain, { page: { workspace: { id: 'p' }, tasks: [] } });
  assert.equal(plain.isHQFlowMap(), false);
  plain.setMapArrangement('flow');
  assert.equal(plain.mapArrangement, undefined);
});

test('switching the arrangement remembers it and redraws the map alone (767 FR2, FR3)', () => {
  const stored = {};
  const originalStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: key => (key in stored ? stored[key] : null),
    setItem: (key, value) => {
      stored[key] = value;
    },
    removeItem() {}
  };
  try {
    const focused = [];
    const shell = { outerHTML: '<div class="ws-cmd-map-shell is-hq is-flow"></div>' };
    const view = Object.create(WorkspaceCommandView.prototype);
    let rendered = 0;
    let bound = 0;
    Object.assign(view, {
      selectedAgentKey: '',
      activeMapWindow: '',
      page: { workspaceId: 'hq', workspace: { id: 'hq', designation: 'personal_hq' }, tasks: [] },
      render() {
        rendered += 1;
      },
      bindOperationsMap() {
        bound += 1;
      },
      paintMapActivity() {},
      container: {
        querySelector: selector =>
          selector === '.ws-cmd-map-shell' ? shell : { focus: () => focused.push(selector) }
      }
    });
    assert.equal(view.currentMapArrangement(), 'free');
    view.setMapArrangement('free');
    assert.equal(stored['oriWorkspaceMapArrangement:hq'], 'free');
    assert.equal(view.currentMapArrangement(), 'free');
    assert.match(shell.outerHTML, /class="ws-cmd-map-shell is-hq"/);
    assert.match(shell.outerHTML, /ws-cmd-map-hq-station/);
    assert.match(shell.outerHTML, /ws-cmd-map-toolbar/);
    assert.equal(rendered, 0, 'the page is not re-rendered');
    assert.equal(bound, 1);
    assert.match(focused[0], /ws-cmd-map-hq-station/);

    // A fresh view on the same workspace reads Free back (the reload).
    const reloaded = Object.create(WorkspaceCommandView.prototype);
    Object.assign(reloaded, { page: view.page });
    assert.equal(reloaded.currentMapArrangement(), 'free');

    view.setMapArrangement('flow');
    assert.equal(stored['oriWorkspaceMapArrangement:hq'], 'flow');
    assert.match(shell.outerHTML, /is-flow/);
    assert.match(focused[1], /ws-cmd-flow-node/);
  } finally {
    globalThis.localStorage = originalStorage;
  }
});

test('Flow nodes open the surfaces Details already has (767 FR14)', () => {
  const calls = [];
  const view = Object.create(WorkspaceCommandView.prototype);
  Object.assign(view, {
    page: { workspace: { id: 'hq', designation: 'personal_hq' }, tasks: [] },
    activeMapWindow: '',
    container: { querySelector: () => null },
    render: () => calls.push(['render', view.activeMapWindow]),
    runHQJump: key => calls.push(['jump', key]),
    openDailyBriefPanel: trigger => calls.push(['brief', trigger]),
    openStatModal: (section, trigger) => calls.push(['modal', section, trigger])
  });
  const trigger = { id: 'node' };
  view.runFlowNode('needs-you', trigger);
  view.runFlowNode('follow-ups', trigger);
  view.runFlowNode('brief', trigger);
  view.runFlowNode('tasks', trigger);
  view.runFlowNode('lead', trigger);
  view.runFlowNode('nope', trigger);
  assert.deepEqual(calls, [
    ['render', 'needs-you'],
    ['jump', 'followups'],
    ['brief', trigger],
    ['modal', 'tasks', trigger],
    ['modal', 'agents', trigger]
  ]);
  assert.equal(view.flowOpener, 'needs-you');
});

test('Follow-ups with nothing to chase says so instead of scrolling to nothing', () => {
  const originalWindow = globalThis.window;
  const toasts = [];
  globalThis.window = { Toast: { info: message => toasts.push(message) } };
  try {
    const jumps = [];
    const view = Object.create(WorkspaceCommandView.prototype);
    Object.assign(view, {
      container: { querySelector: () => null },
      hqFollowUpsCount: () => 0,
      runHQJump: key => jumps.push(key)
    });
    view.runFlowNode('follow-ups', null);
    assert.deepEqual(toasts, ['Nothing to follow up right now.']);
    assert.deepEqual(jumps, []);
    view.hqFollowUpsCount = () => 2;
    view.runFlowNode('follow-ups', null);
    assert.deepEqual(jumps, ['followups']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Needs you window shows the HQ panel and hands focus back on close', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  Object.assign(view, {
    selectedAgentKey: '',
    mapArrangement: 'flow',
    mapArrangementFor: 'hq',
    activeMapWindow: 'needs-you',
    page: { workspace: { id: 'hq', designation: 'personal_hq' }, tasks: [] }
  });
  const html = view.renderOperationsMap();
  assert.match(html, /class="ws-cmd-map-window ws-cmd-map-window-needs-you" role="dialog"/);
  assert.match(html, /aria-label="Needs you"/);
  assert.match(html, /data-cmd-hq-needs/);
  assert.match(html, /Nothing needs you right now\./);

  // Not on an ordinary workspace, which has no such window.
  const plain = Object.create(WorkspaceCommandView.prototype);
  Object.assign(plain, {
    activeMapWindow: 'needs-you',
    page: { workspace: { id: 'p' }, tasks: [] }
  });
  assert.equal(plain.renderMapWindow(null), '');

  const focused = [];
  const root = {
    querySelector: selector => ({ focus: () => focused.push(selector) })
  };
  view.flowOpener = 'needs-you';
  view.restoreFlowOpenerFocus(root);
  assert.deepEqual(focused, [], 'still open: focus stays in the window');
  view.activeMapWindow = '';
  view.restoreFlowOpenerFocus(root);
  assert.deepEqual(focused, ['[data-cmd-flow-node="needs-you"]']);
  assert.equal(view.flowOpener, '');
});

test('a Flow node rebuilt while its panel was open still gets focus back', () => {
  const fresh = {
    getAttribute: name => (name === 'data-cmd-flow-node' ? 'tasks' : null),
    classList: ['ws-cmd-flow-node']
  };
  const view = Object.create(WorkspaceCommandView.prototype);
  view.container = {
    querySelectorAll: selector => (selector === '[data-cmd-flow-node]' ? [fresh] : [])
  };
  const stale = {
    isConnected: false,
    hasAttribute: name => name === 'data-cmd-flow-node',
    getAttribute: name => (name === 'data-cmd-flow-node' ? 'tasks' : null),
    classList: ['ws-cmd-flow-node']
  };
  assert.equal(view.resolveStatModalTrigger(stale), fresh);
});

test('Flow binds no station drag; Free still does (767 FR16)', () => {
  for (const flow of [true, false]) {
    const root = {
      classList: { contains: name => flow && name === 'is-flow' },
      addEventListener() {}
    };
    const view = Object.create(WorkspaceCommandView.prototype);
    let dragBound = 0;
    Object.assign(view, {
      page: { workspace: { id: 'hq', designation: 'personal_hq' } },
      container: { querySelector: selector => (selector === '.ws-cmd-map-shell' ? root : null) },
      syncDetachmentMap() {},
      bindStationDrag() {
        dragBound += 1;
      }
    });
    view.bindOperationsMap();
    assert.equal(dragBound, flow ? 0 : 1, flow ? 'Flow' : 'Free');
  }
});

test('command subtitle includes mission automation state when mission state is loaded', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    workspaceMission: {
      getSummary: () => ({ label: 'Enabled' })
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    page: {
      workspaceId: 'workspace-1',
      workspace: {
        name: 'Mission Workspace',
        description: '',
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [],
      buildAgentGroups: () => []
    }
  });

  try {
    const html = commandView.commandBarHTML(
      commandView.page.workspace,
      commandView.page.workspace.name,
      'Guided',
      commandView.computeStats()
    );

    assert.match(html, /Workflow · Guided/);
    assert.match(commandView.commandSubtitle('Guided'), /Workflow · Guided · Goal · Enabled/);
    assert.match(html, /data-cmd-settings aria-haspopup="dialog"/);
    assert.match(html, /id="workspace-command-subtitle"/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('project open command is conditional, path-free, and exposes its busy state', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      workspace: {
        project_path: 'secret-project',
        shared_data: { project_entry_path: 'private/song.rpp' }
      },
      hasProjectEntry: () => false,
      projectOpenBusy: false
    }
  });

  assert.equal(commandView.projectOpenActionHTML(), '');

  commandView.page.hasProjectEntry = () => true;
  const readyHTML = commandView.projectOpenActionHTML();
  assert.match(readyHTML, /data-cmd-open-project/);
  assert.match(readyHTML, />Open Project<\/button>/);
  assert.match(readyHTML, /aria-label="Open project using the system default application"/);
  assert.match(readyHTML, /aria-busy="false"/);
  assert.doesNotMatch(readyHTML, /secret-project|private\/song\.rpp/);

  commandView.page.projectOpenBusy = true;
  const busyHTML = commandView.projectOpenActionHTML();
  assert.match(busyHTML, /aria-busy="true"/);
  assert.match(busyHTML, / disabled/);
  assert.match(busyHTML, />Opening Project\.\.\.<\/button>/);
});

test('command bar delegates Open Project through the workspace detail action layer', () => {
  const topbar = makeListenerRoot();
  let openCount = 0;
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector: selector => (selector === '.ws-cmd-topbar' ? topbar : null)
    },
    page: {
      openProject() {
        openCount += 1;
      }
    }
  });

  commandView.bindIdentityControls();
  topbar.listener({
    target: makeAttributeClickTarget({ 'data-cmd-open-project': 'true' })
  });

  assert.equal(openCount, 1);
});

test('mission panel renders loaded goal state and findings link', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    workspaceMission: {
      getSummary: () => ({
        mission: 'Keep launch readiness current.',
        label: 'Enabled',
        className: 'is-enabled',
        title: 'Keep launch readiness current.',
        text: '',
        cadenceLabel: 'Cadence: Daily at 09:00',
        nextLabel: 'Next: in 2h',
        lastLabel: 'Last: 1h ago',
        canRun: true,
        runTitle: 'Run this goal check now',
        findingsHref: '/action-center?workspace=workspace-1',
        findingsLabel: 'Findings (2)',
        actionStatus: ''
      })
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: { workspaceId: 'workspace-1', workspace: { id: 'workspace-1' } }
  });

  try {
    const html = commandView.renderMissionPanel();

    // The goal text is the card's heading, ahead of status and cadence (FR8).
    assert.match(
      html,
      /<h3 id="workspace-command-mission-title" class="ws-cmd-mission-title is-goal">Keep launch readiness current\.<\/h3>/
    );
    assert.match(html, /<span class="ws-cmd-mission-kicker">Goal<\/span>/);
    assert.match(html, /id="workspace-command-mission-text" class="ws-cmd-mission-text" hidden>/);
    assert.match(html, /ws-cmd-mission-status is-enabled/);
    assert.match(html, /Cadence: Daily at 09:00/);
    assert.match(html, /href="\/action-center\?workspace=workspace-1"/);
    assert.match(html, />Findings \(2\)<\/a>/);
    assert.match(html, />Edit Goal<\/button>/);
    assert.doesNotMatch(html, /id="workspace-command-mission-run"[^>]* disabled/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('mission panel disables Run Now when no saved goal is runnable', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    workspaceMission: {
      getSummary: () => ({
        mission: '',
        label: 'Not set',
        className: 'is-empty',
        title: 'No goal yet',
        text: 'Set a goal so your agents can suggest work',
        cadenceLabel: 'Cadence: Manual only',
        nextLabel: 'Next: not scheduled',
        lastLabel: 'Last: never',
        canRun: false,
        runTitle: 'Set a goal before running'
      })
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: { workspaceId: 'workspace-1', workspace: { id: 'workspace-1' } }
  });

  try {
    const html = commandView.renderMissionPanel();

    assert.equal(html, '', 'known unconfigured optional goal is in Settings, not a default card');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('mission panel actions delegate to workspace mission APIs', () => {
  const missionRoot = makeListenerRoot();
  const calls = [];
  const originalWindow = globalThis.window;
  globalThis.window = {
    workspaceMission: {
      openGoalModal() {
        calls.push('edit');
      },
      runNow(button) {
        calls.push(['run', button.getAttribute('data-cmd-mission-action')]);
      }
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-mission' ? missionRoot : null;
      }
    }
  });

  try {
    commandView.bindMissionPanel();
    missionRoot.listener({
      target: makeAttributeClickTarget({ 'data-cmd-mission-action': 'edit' })
    });
    missionRoot.listener({
      target: makeAttributeClickTarget({ 'data-cmd-mission-action': 'run' })
    });

    assert.deepEqual(calls, ['edit', ['run', 'run']]);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('detailed view is deleted; shared hosts and goal modal survive in the template', () => {
  const template = readFileSync(
    new URL('../../../templates/pages/workspace-detail.tmpl', import.meta.url),
    'utf8'
  );

  // The Detailed subtree and its toggle are gone.
  assert.equal(template.includes('id="workspace-detail-view"'), false);
  assert.equal(template.includes('id="workspace-command-toggle"'), false);
  assert.equal(template.includes('workspaceDetailPanelBackdrop'), false);

  // The four live-mounted shared hosts remain, inside the hidden container.
  const hostsStart = template.indexOf('id="workspace-detail-shared-hosts"');
  const hostsEnd = template.indexOf('{{template "session-modals.tmpl" .}}');
  assert.ok(hostsStart > -1);
  for (const id of [
    'id="workspace-detail-tools-card"',
    'id="workspace-detail-settings-panel"',
    'id="workspace-detail-tasks-board"',
    'id="workspace-detail-members-panel"',
    'id="workspaceFollowupMount"'
  ]) {
    const idx = template.indexOf(id);
    assert.ok(
      idx > hostsStart && idx < hostsEnd,
      id + ' must live inside the shared-hosts container'
    );
  }

  // The follow-ups panel is never above the command view (PRD
  // hq-details-landing FR1): it rests in the shared hosts and is moved in.
  assert.ok(
    template.indexOf('id="workspaceFollowupMount"') > template.indexOf('id="workspaceCommandView"')
  );

  // Goal modal is still present with its accessibility hooks.
  assert.match(template, /aria-labelledby="workspace-detail-goal-modal-title"/);
  assert.match(template, /id="workspace-detail-goal-modal-form"/);

  // The page-local floating assistant is gone: this page gets the one universal
  // Ask Ori panel from the navbar instead (Issue #350 FR6/FR76). It must not
  // mount a second composer of its own.
  assert.equal(template.includes('support-chat.tmpl'), false);
  assert.equal(template.includes('hubSupportChat'), false);
  assert.equal(template.includes('id="homeAssistantInput"'), false);
  assert.equal(template.includes('WorkspaceFloatingAssistantEnabled'), false);
});

test('agent model modal layers above the Operations Map Unit Sheet', () => {
  const template = readFileSync(
    new URL('../../../templates/pages/workspace-detail.tmpl', import.meta.url),
    'utf8'
  );

  assert.match(template, /#workspace-detail-agent-model-modal\s*{\s*z-index:\s*10030;/);
  assert.match(
    template,
    /\.modal-backdrop\.workspace-detail-backdrop-agent-model\s*{\s*z-index:\s*10020;/
  );
});

test('command rail renders project_path fallback when no directories are loaded', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'folders',
    page: {
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      workspace: { project_path: '/tmp/smoke-song' }
    }
  });

  const html = commandView.renderRail();

  assert.match(html, /smoke-song/);
  assert.match(html, /Project Folder/);
  assert.match(html, /\/tmp\/smoke-song/);
  assert.doesNotMatch(html, /No linked folders yet\./);
});

test('project-entry actions render only on the Project Folder row with badge and setup state', () => {
  const originalWindow = globalThis.window;
  const actions = [
    {
      key: 'plugin:demo:tidy:project',
      label: 'Project cleanup',
      description: 'Review cosmetic cleanup.',
      enabled: true,
      disabledReason: '',
      setupAvailable: true,
      badge: '1'
    }
  ];
  globalThis.window = {
    WorkspaceSurfaceHost: { projectEntryActions: () => actions }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      getPrimaryDirectoryId: () => 'dir-project',
      isProjectDirectory: dir => dir.id === 'dir-project'
    }
  });
  try {
    const html = commandView
      .folderRailItems([
        { id: 'dir-project', name: 'Project', path: '/tmp/project' },
        { id: 'dir-ref', name: 'Reference', path: '/tmp/reference' }
      ])
      .join('');
    assert.match(html, /ws-cmd-project-entry-row/);
    assert.match(html, /data-cmd-project-action="plugin:demo:tidy:project"/);
    assert.match(html, /ws-cmd-project-action-badge">1</);
    assert.match(html, /data-cmd-project-surface=/);
    assert.equal((html.match(/data-cmd-project-action=/g) || []).length, 1);

    actions[0] = {
      ...actions[0],
      enabled: false,
      badge: '',
      disabledReason: 'Live setup is required.'
    };
    const disabled = commandView
      .folderRailItems([{ id: 'dir-project', name: 'Project', path: '/tmp/project' }])
      .join('');
    assert.match(disabled, /data-cmd-project-action=.* disabled aria-disabled="true"/);
    assert.match(disabled, /title="Live setup is required\."/);
    assert.match(disabled, /data-cmd-project-setup=/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Protection fact sits under the Project Folder row only, in its three states', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      getPrimaryDirectoryId: () => 'dir-project',
      isProjectDirectory: dir => dir.id === 'dir-project'
    }
  });
  const rows = [
    { id: 'dir-project', name: 'Night Drive', path: '/tmp/night-drive' },
    { id: 'dir-ref', name: 'Reference', path: '/tmp/reference' }
  ];
  const render = fact => {
    commandView.workspaceProtection = fact;
    return commandView.folderRailItems(rows);
  };

  const [covered, reference] = render({
    state: 'covered',
    sentence: 'Protected by restic in My Backups, last completed backup 14 h ago',
    route: '/workspaces/my-backups?panel=backup-recovery&tab=overview&section=coverage',
    route_label: 'Open Backup & Recovery'
  });
  assert.match(covered, /ws-cmd-project-entry-row/);
  assert.match(covered, /data-cmd-protection="covered"/);
  assert.match(covered, /Protected by restic in My Backups, last completed backup 14 h ago/);
  assert.match(
    covered,
    /href="\/workspaces\/my-backups\?panel=backup-recovery&amp;tab=overview&amp;section=coverage"/
  );
  assert.doesNotMatch(reference, /ws-cmd-protection-fact/, 'a reference folder carries no fact');

  const [missing] = render({
    state: 'not_covered',
    sentence: 'Not in any backup Ori observes',
    route: '/?create=1&blueprint=backup-and-recovery',
    route_label: 'Check protection'
  });
  assert.match(missing, /is-not-covered/);
  assert.match(missing, />Check protection<\/a>/);

  const [unknown] = render({
    state: 'unknown',
    sentence: 'Protection unknown: backup evidence is unavailable',
    route: 'https://elsewhere.example/'
  });
  assert.match(unknown, /Protection unknown: backup evidence is unavailable/);
  assert.doesNotMatch(unknown, /<a /, 'a foreign route is never linked');

  for (const absent of [null, { state: 'verified', sentence: 'Backed up' }]) {
    assert.doesNotMatch(render(absent)[0], /ws-cmd-protection-fact/);
  }
});

test('command rail badges project and reference directory roles', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'folders',
    page: {
      notes: [],
      schedules: [],
      sessions: [],
      directories: [
        { id: 'dir-project', name: 'Project', path: '/tmp/project', source: 'reference' },
        { id: 'dir-ref', name: 'Reference', path: '/tmp/reference', source: 'reference' }
      ],
      getPrimaryDirectoryId: () => 'dir-project',
      isProjectDirectory: dir => dir.id === 'dir-project'
    }
  });

  const html = commandView.renderRail();

  assert.match(html, /Project Folder/);
  assert.match(html, /Reference/);
  assert.match(html, /data-cmd-item-id="dir-project"/);
  assert.match(html, /data-cmd-item-id="dir-ref"/);
});

test('project-entry controls dispatch run, panel, and setup without opening a generic map station', () => {
  const rail = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: { querySelector: selector => (selector === '.ws-cmd-rail' ? rail : null) },
    runProjectEntryAction(kind, key) {
      calls.push([kind, key]);
    }
  });
  commandView.bindRail();
  for (const [attribute, kind] of [
    ['data-cmd-project-action', 'run'],
    ['data-cmd-project-surface', 'open'],
    ['data-cmd-project-setup', 'setup']
  ]) {
    rail.listener({
      target: makeAttributeClickTarget({ [attribute]: 'plugin:demo:tidy:project' })
    });
    assert.equal(calls.at(-1)[0], kind);
  }
  assert.deepEqual(
    calls.map(call => call[1]),
    Array(3).fill('plugin:demo:tidy:project')
  );
});

test('command bar shows group badge and color accent for group workspaces', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    page: {
      workspaceId: 'grp-1',
      workspace: {
        name: 'Alpha Group',
        kind: 'group',
        color: '#3b82f6',
        description: '',
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [],
      buildAgentGroups: () => []
    }
  });

  const html = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );

  assert.match(html, /ws-cmd-topbar ws-cmd-compact is-group/);
  assert.match(html, /ws-cmd-group-badge/);
  assert.match(html, /--ws-group-accent: #3b82f6/);
  assert.match(html, /ws-cmd-group-badge">Group/);
});

test('group accent color is sourced from the members-panel group node (detail workspace has none)', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    page: {
      workspaceId: 'grp-1',
      // The detail workspace object carries no color; the tree node does.
      workspace: {
        name: 'Alpha Group',
        kind: 'group',
        description: '',
        mcp_bindings: [],
        skill_bindings: []
      },
      membersPanel: { group: { color: '#8b5cf6' } },
      tasks: [],
      buildAgentGroups: () => []
    }
  });

  const html = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );

  assert.match(html, /--ws-group-accent: #8b5cf6/);
});

test('command bar omits group treatment for non-group workspaces', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    page: {
      workspaceId: 'ws-1',
      workspace: {
        name: 'Solo Outpost',
        kind: 'workspace',
        description: '',
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [],
      buildAgentGroups: () => []
    }
  });

  const html = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );

  assert.doesNotMatch(html, /ws-cmd-group-badge/);
  assert.doesNotMatch(html, /is-group/);
  assert.match(html, /Solo Outpost/);
  assert.doesNotMatch(html, /Outpost · Command/);
});

test('detachment rail panel renders only for group workspaces with member count', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'members',
    page: {
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      workspace: { name: 'Alpha Group', kind: 'group' },
      membersPanel: { group: { children: [{ id: 'm1' }, { id: 'm2' }] } }
    }
  });

  const html = commandView.renderRail();

  assert.match(html, /id="ws-cmd-rail-title-members">Detachment</);
  assert.match(html, /ws-cmd-panel-count">2</);
  assert.match(html, /data-cmd-members-host/);
  assert.match(html, /data-cmd-primary-section="members" aria-label="Add member"/);
  assert.match(html, /data-cmd-section-verb="members">Add Member</);
});

test('notes panel exposes tag filter host, multi-select toolbar, and per-note checkboxes when managing', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'notes',
    noteFilterBar: null,
    page: {
      workspaceId: 'ws-1',
      notes: [
        { id: 'n1', name: 'Alpha' },
        { id: 'n2', name: 'Beta' }
      ],
      selectedNoteIds: new Set(['n1'])
    }
  });

  const html = commandView.renderNotesPanel();

  assert.match(html, /data-cmd-note-filter/);
  assert.match(html, /data-cmd-note-action="select-all"/);
  assert.match(html, /data-cmd-note-action="copy"/);
  assert.match(html, /data-cmd-note-action="delete"/);
  assert.match(html, /href="\/workspaces\/ws-1\/notes"/);
  assert.match(html, /data-cmd-note-select="n1" checked/);
  assert.match(html, /data-cmd-note-select="n2"/);
  assert.doesNotMatch(html, /data-cmd-note-select="n2" checked/);
});

test('closed notes panel is a row with no body: no notes, checkboxes or bulk tools', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    noteFilterBar: null,
    page: { notes: [{ id: 'n1', name: 'Alpha' }] }
  });

  const html = commandView.renderNotesPanel();
  assert.match(html, /ws-cmd-panel-count">1</);
  assert.doesNotMatch(html, /ws-cmd-panel-body/);
  assert.doesNotMatch(html, /Alpha/);
  assert.doesNotMatch(html, /data-cmd-note-select/);
  assert.doesNotMatch(html, /data-cmd-note-action/);
});

test('handleNoteAction delegates bulk actions to the page', () => {
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    render() {
      calls.push('render');
    },
    page: {
      toggleSelectAllNotes: () => calls.push('select-all'),
      copySelectedNotesToClipboard: () => calls.push('copy'),
      deleteSelectedNotes: () => calls.push('delete')
    }
  });

  commandView.handleNoteAction('select-all');
  commandView.handleNoteAction('copy');
  commandView.handleNoteAction('delete');

  assert.deepEqual(calls, ['select-all', 'render', 'copy', 'delete']);
});

test('note and task tag filters reuse OriTagFilterBar.filterItems on active tags', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriTagFilterBar: {
      filterItems: (items, active) =>
        items.filter(i => (i.tags || []).some(t => active.includes(t)))
    }
  };
  try {
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, {
      noteFilterBar: { getActiveTags: () => ['urgent'] },
      taskFilterBar: { getActiveTags: () => ['urgent'] },
      taskModalShowAll: true,
      page: {
        notes: [
          { id: 'n1', tags: ['urgent'] },
          { id: 'n2', tags: ['later'] }
        ],
        tasks: [
          { id: 't1', tags: ['urgent'] },
          { id: 't2', tags: [] }
        ]
      }
    });

    assert.deepEqual(
      commandView.visibleNotes(commandView.page.notes).map(n => n.id),
      ['n1']
    );
    assert.deepEqual(
      commandView.taskRowData({ includeAll: true }).map(t => t.id),
      ['t1']
    );
  } finally {
    globalThis.window = originalWindow;
  }
});

test('tasks modal exposes a List/Board view toggle and renders the board host in board mode', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    taskModalShowAll: false,
    taskModalBoardMode: false,
    page: { tasks: [] }
  });

  const listHtml = commandView.statModalHTML('tasks');
  assert.match(listHtml, /data-cmd-modal-action="view-list"/);
  assert.match(listHtml, /data-cmd-modal-action="view-board"/);
  assert.doesNotMatch(listHtml, /data-cmd-board-host/);

  commandView.taskModalBoardMode = true;
  const boardHtml = commandView.statModalHTML('tasks');
  assert.match(boardHtml, /data-cmd-board-host/);
  // The list-only "Show all" filter is hidden while the board is showing.
  assert.doesNotMatch(boardHtml, /data-cmd-modal-action="toggle-task-filter"/);
});

test('view-board / view-list toggle flips board mode and hands the board node back on exit', () => {
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    statModalSection: 'tasks',
    taskModalBoardMode: false,
    page: { setView: v => calls.push(['setView', v]) },
    renderStatModalBody() {
      calls.push(['render']);
    },
    syncBoardSurface(opts) {
      calls.push(['sync', opts && opts.load === true]);
    },
    restoreSharedSurface(key) {
      calls.push(['restore', key]);
    }
  });

  commandView.handleStatModalAction('view-board');
  assert.equal(commandView.taskModalBoardMode, true);
  assert.deepEqual(calls, [['render'], ['sync', true]]);

  calls.length = 0;
  commandView.handleStatModalAction('view-list');
  assert.equal(commandView.taskModalBoardMode, false);
  assert.deepEqual(calls, [['restore', 'board'], ['setView', 'list'], ['render']]);
});

test('detachment rail panel is absent for non-group workspaces', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    page: {
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      workspace: { name: 'Solo', kind: 'workspace' }
    }
  });

  const html = commandView.renderRail();

  assert.doesNotMatch(html, /Detachment/);
});

test('closed rail rows keep their "+" and render no body, empty or not', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    page: {
      notes: [],
      schedules: [],
      sessions: [{ id: 'session-1', title: 'Kickoff' }],
      directories: [],
      workspace: {}
    }
  });

  const html = commandView.renderRail();

  assert.match(html, /data-cmd-primary-section="notes" aria-label="New note" title="New note"/);
  assert.match(html, /data-cmd-primary-section="schedules" aria-label="New schedule"/);
  assert.match(html, /data-cmd-primary-section="sessions" aria-label="New session"/);
  assert.match(html, /data-cmd-primary-section="folders" aria-label="Link folder"/);
  assert.match(html, /data-cmd-primary-section="files" aria-label="Upload file"/);
  // No previews and no empty-state text while closed: a body exists only when open.
  assert.doesNotMatch(html, /ws-cmd-panel-body/);
  assert.doesNotMatch(html, /No notes yet\./);
  assert.doesNotMatch(html, /Kickoff/);
  // Empty rows are dimmed, not hidden; a section with content is not.
  assert.match(html, /<section class="ws-cmd-panel ws-cmd-notes-panel is-empty">/);
  assert.match(html, /<section class="ws-cmd-panel">.*id="ws-cmd-rail-title-sessions"/);

  commandView.activeRailSection = 'notes';
  const managingHtml = commandView.renderRail();
  assert.match(managingHtml, /No notes yet\./);
  assert.equal((managingHtml.match(/class="ws-cmd-panel-body/g) || []).length, 1);
});

test('files rail panel lists workspace files and exposes upload, browse, and drop target', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'files',
    page: {
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      files: [
        {
          id: 'file-1',
          title: 'Launch Plan.pdf',
          created_at: '2026-07-04T05:00:00Z',
          file_meta: { size: 4096, relative_path: 'docs/Launch Plan.pdf' }
        }
      ],
      workspace: {},
      formatFileSize: size => `${size} B`
    }
  });

  const html = commandView.renderRail();

  assert.match(html, /<section class="ws-cmd-panel ws-cmd-files-panel is-managing">/);
  assert.match(html, /data-cmd-manage-section="files" aria-expanded="true"/);
  assert.match(html, /Launch Plan\.pdf/);
  assert.match(html, /4096 B/);
  assert.match(html, /docs\/Launch Plan\.pdf/);
  assert.match(html, /data-cmd-file-drop/);
  assert.match(html, /Browse workspace files/);
  assert.match(html, /data-cmd-primary-section="files"/);
  assert.match(html, /data-cmd-section-verb="files">Upload</);
  assert.match(html, /data-cmd-open-section="files" data-cmd-item-id="file-1"/);

  // Closed, none of it is in the DOM: the drop zone and browse live in the body.
  commandView.activeRailSection = '';
  const closed = commandView.renderRail();
  assert.match(closed, /data-cmd-manage-section="files" aria-expanded="false"/);
  assert.doesNotMatch(closed, /data-cmd-file-drop/);
  assert.doesNotMatch(closed, /Browse workspace files/);
  assert.doesNotMatch(closed, /Launch Plan\.pdf/);
});

test('files rail actions delegate to existing file modal and upload paths', async () => {
  const calls = [];
  const files = { length: 1, 0: { name: 'brief.txt' } };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      showFileModal() {
        calls.push(['modal']);
      },
      async uploadFiles(fileList) {
        calls.push(['upload', fileList]);
      }
    }
  });

  commandView.runRailPrimaryAction('files');
  await commandView.uploadDroppedFiles({ dataTransfer: { files } });

  assert.deepEqual(calls, [['modal'], ['upload', files]]);
});

test('files drop handler owns Command drop zones without duplicate page fallback', () => {
  const listeners = {};
  const files = { length: 1, 0: { name: 'brief.txt' } };
  const dropZone = { classList: { toggle() {} } };
  let prevented = false;
  let stopped = false;
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-rail'
          ? {
              addEventListener(type, listener) {
                listeners[type] = listener;
              }
            }
          : null;
      }
    },
    page: {
      async uploadFiles(fileList) {
        calls.push(['upload', fileList]);
      }
    }
  });

  commandView.bindRail();
  listeners.drop({
    target: { closest: selector => (selector === '[data-cmd-file-drop]' ? dropZone : null) },
    dataTransfer: { files },
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {
      stopped = true;
    }
  });

  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.deepEqual(calls, [['upload', files]]);
});

test('systems rail panel renders Command-native tabs and a shared host', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'systems',
    // A stale "memory" selection from before Memory became a station falls back
    // to the default tab rather than selecting a missing one (FR12).
    activeSystemTab: 'memory'
  });

  const html = commandView.renderSystemsPanel();

  // The wide layout keys off is-managing on this section.
  assert.match(html, /<section class="ws-cmd-panel ws-cmd-systems-panel is-managing">/);
  // Systems keeps only workspace automation now; Memory is a station.
  assert.doesNotMatch(html, /data-cmd-system-tab="memory"/);
  assert.match(html, /data-cmd-system-tab="triggers" aria-selected="true"/);
  assert.match(html, /data-cmd-system-tab="capabilities"/);
  assert.match(html, /data-cmd-system-host/);
  // Capability providers + Find Tools moved to the header Tools stat-box modal.
  assert.doesNotMatch(html, /data-cmd-system-tab="mcp"/);
  assert.doesNotMatch(html, /data-cmd-system-tab="skills"/);
  assert.doesNotMatch(html, /data-cmd-system-tab="plugins"/);
  assert.doesNotMatch(html, /data-cmd-system-tab="tools"/);
  assert.doesNotMatch(html, /data-cmd-system-tab="settings"/);
  assert.doesNotMatch(html, /data-cmd-system-tab="intent"/);
  assert.doesNotMatch(html, /data-cmd-system-tab="mission"/);
});

test('openSystemTab keeps Command active and selects the requested Systems tab', () => {
  const renders = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    activeSystemTab: 'memory',
    render() {
      renders.push([this.activeRailSection, this.activeSystemTab]);
    }
  });

  commandView.openSystemTab('triggers');

  assert.equal(commandView.activeRailSection, 'systems');
  assert.equal(commandView.activeSystemTab, 'triggers');
  assert.deepEqual(renders, [['systems', 'triggers']]);
});

test('systems shared surface mounts config without cloning persistence logic', () => {
  const calls = [];
  const host = { innerHTML: '', appendChild() {} };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    activeRailSection: 'systems',
    activeSystemTab: 'triggers',
    statModalSection: '',
    statModalEl: null,
    container: { querySelector: selector => (selector === '[data-cmd-system-host]' ? host : null) },
    mountSharedSurface(key, selector) {
      calls.push(['mount', key, selector]);
      return { key };
    },
    restoreSharedSurface(key) {
      calls.push(['restore', key]);
    },
    showConfigTab(tab) {
      calls.push(['tab', tab.key]);
    },
    refreshSystemTabData(tab) {
      calls.push(['refresh', tab.key]);
    },
    expandMountedConfig(node) {
      calls.push(['expand', node.key]);
    }
  });

  commandView.syncSharedSurfaces();

  assert.deepEqual(calls, [
    // No follow-ups host in this layout, so the panel stays home.
    ['restore', 'followups'],
    // Nor the HQ's inbox or Notes hosts: those panels stay home too (PRD 766).
    ['restore', 'hq-needs-you'],
    ['restore', 'tools'],
    ['restore', 'capabilities'],
    ['mount', 'config', '#workspace-detail-settings-panel'],
    ['tab', 'triggers'],
    ['refresh', 'triggers'],
    ['expand', 'config'],
    ['restore', 'members']
  ]);
});

test('Systems has no Memory tab and opens on Triggers by default (FR12)', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  assert.deepEqual(
    commandView.systemTabs().map(tab => tab.key),
    ['triggers', 'capabilities']
  );
  assert.equal(commandView.systemTab('memory').key, 'triggers');
  assert.equal(commandView.systemTab('').key, 'triggers');
  assert.equal(new WorkspaceCommandView(null).activeSystemTab, 'triggers');

  const renders = [];
  Object.assign(commandView, {
    activeRailSection: '',
    render() {
      renders.push([this.activeRailSection, this.activeSystemTab]);
    }
  });
  commandView.openSystemTab();
  commandView.openSystemTab('memory');
  assert.deepEqual(renders, [
    ['systems', 'triggers'],
    ['systems', 'triggers']
  ]);
});

test('systems Capabilities tab mounts the shared capability catalog node', () => {
  const calls = [];
  const host = { innerHTML: '', appendChild() {} };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    activeRailSection: 'systems',
    activeSystemTab: 'capabilities',
    statModalSection: '',
    statModalEl: null,
    container: { querySelector: selector => (selector === '[data-cmd-system-host]' ? host : null) },
    mountSharedSurface(key, selector) {
      calls.push(['mount', key, selector]);
      return { key, style: {}, querySelector: () => null };
    },
    restoreSharedSurface(key) {
      calls.push(['restore', key]);
    }
  });

  commandView.syncSystemsSurface();

  // The same node id the Tools modal mounts: one catalog, two entry points.
  assert.deepEqual(calls, [
    ['restore', 'config'],
    ['restore', 'tools'],
    ['mount', 'capabilities', '#workspace-detail-capabilities-card']
  ]);
});

test('tools modal mounts the config surface for MCP/Skills/Plugins and the tools card for Find Tools', () => {
  const calls = [];
  const host = { innerHTML: '', appendChild() {} };
  const base = {
    statModalSection: 'tools',
    statModalEl: {
      hidden: false,
      querySelector: sel => (sel === '[data-cmd-tools-host]' ? host : null)
    },
    mountSharedSurface(key, selector) {
      calls.push(['mount', key, selector]);
      return { key };
    },
    restoreSharedSurface(key) {
      calls.push(['restore', key]);
    },
    showConfigTab(tab) {
      calls.push(['tab', tab.tabId]);
    },
    refreshConfigData(key) {
      calls.push(['refresh', key]);
    },
    expandMountedConfig(node) {
      calls.push(['expand', node.key]);
    }
  };

  const plugins = Object.assign(Object.create(WorkspaceCommandView.prototype), base, {
    activeToolsTab: 'plugins'
  });
  plugins.syncToolsModalSurface();

  const find = Object.assign(Object.create(WorkspaceCommandView.prototype), base, {
    activeToolsTab: 'find'
  });
  calls.length = 0;
  find.syncToolsModalSurface();
  assert.deepEqual(calls, [
    ['restore', 'config'],
    ['restore', 'capabilities'],
    ['mount', 'tools', '#workspace-detail-tools-card']
  ]);

  // The Capabilities tab mounts the catalog node instead, releasing both other
  // shared surfaces first (single-node arbitration).
  const capabilities = Object.assign(Object.create(WorkspaceCommandView.prototype), base, {
    activeToolsTab: 'capabilities',
    mountSharedSurface(key, selector) {
      calls.push(['mount', key, selector]);
      return { key, style: {}, querySelector: () => null };
    }
  });
  calls.length = 0;
  capabilities.syncToolsModalSurface();
  assert.deepEqual(calls, [
    ['restore', 'config'],
    ['restore', 'tools'],
    ['mount', 'capabilities', '#workspace-detail-capabilities-card']
  ]);
});

test('escape closes the active rail manager without leaving Command', () => {
  const renders = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    activeRailSection: 'notes',
    statModalSection: '',
    identityEditMode: '',
    render() {
      renders.push(this.activeRailSection);
    }
  });

  commandView.handleGlobalKeydown({ key: 'Escape' });

  assert.equal(commandView.activeRailSection, '');
  assert.deepEqual(renders, ['']);
});

test('the work tile is tinted when any ticket needs attention', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    page: {
      workspaceId: 'workspace-1',
      workspace: { name: 'Attention Workspace', mcp_bindings: [], skill_bindings: [] },
      tasks: [{ status: 'blocked' }],
      buildAgentGroups: () => []
    }
  });

  const html = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    '',
    commandView.computeStats()
  );

  assert.match(html, /class="ws-cmd-view-btn is-alert" data-cmd-view-mode="tickets"/);
  assert.match(html, /data-cmd-ticket-count>—</, 'unknown counts never become zero');
  assert.doesNotMatch(html, /data-cmd-section="tasks"/, 'the Open Tasks tile is gone');
});

// ---- the one work tile (PRD 760 FR-6, FR-7, FR-11) ----

// Two helpers on purpose: a sync body must fail the test directly, and an async
// body must hold `window` until it has finished.
function withPageWindow(run) {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    return run(globalThis.window);
  } finally {
    globalThis.window = originalWindow;
  }
}

async function withPageWindowAsync(run) {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    return await run(globalThis.window);
  } finally {
    globalThis.window = originalWindow;
  }
}

function workTileView(ticketCounts) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      workspaceId: 'workspace-1',
      workspace: { id: 'workspace-1', name: 'Counted', ticket_counts: ticketCounts },
      // Legacy task rows the tile must ignore: the old tile counted these.
      tasks: [{ status: 'pending' }, { status: 'in_progress' }, { status: 'pending' }],
      buildAgentGroups: () => []
    }
  });
  return commandView;
}

test('the work tile shows the server counts by state', () => {
  withPageWindow(() => {
    const view = workTileView({
      backlog: 5,
      ready: 3,
      in_progress: 2,
      review: 1,
      done: 9,
      cancelled: 1
    });
    const html = view.workTileHTML();
    assert.match(html, /<div class="ws-v">1 in review · 2 in progress · 3 ready<\/div>/);
    assert.match(html, /<div class="ws-l">Tickets<\/div>/);
    assert.match(html, /data-cmd-section="tickets"/);
    assert.match(
      html,
      /aria-label="Open tickets\. 1 ticket in review, 2 tickets in progress, 3 tickets ready"/
    );
  });
});

test('the work tile never reads the browser task list', () => {
  withPageWindow(() => {
    // Three legacy rows would have read "3" on the old tile. The server says
    // there is only one ready ticket, and that is all the tile may say.
    const view = workTileView({ ready: 1 });
    assert.match(view.workTileHTML(), /<div class="ws-v">1 ready<\/div>/);
  });
});

test('the work tile says "No open work" only when the server counted zero', () => {
  withPageWindow(() => {
    const view = workTileView({ backlog: 4, done: 2, cancelled: 1 });
    assert.match(view.workTileHTML(), /<div class="ws-v">No open work<\/div>/);
  });
});

test('the work tile shows a dash, not "No open work", before counts arrive', () => {
  withPageWindow(() => {
    const view = workTileView(undefined);
    const html = view.workTileHTML();
    assert.match(html, /<div class="ws-v">—<\/div>/);
    assert.doesNotMatch(html, /No open work/);
  });
});

test('selecting the work tile opens the ticket board', () => {
  const readoutRoot = makeListenerRoot();
  const modes = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: { querySelector: selector => (selector === '.ws-cmd-readout' ? readoutRoot : null) },
    setCommandViewMode: (mode, options) => modes.push([mode, options]),
    openStatModal: () => assert.fail('the work tile must not open the legacy task modal')
  });
  commandView.bindReadout();
  readoutRoot.listener({ target: makeSectionClickTarget('tickets') });
  assert.deepEqual(modes, [['tickets', { focus: false }]]);
});

test('rendering the command bar makes no ticket request', () => {
  withPageWindow(win => {
    let requests = 0;
    win.WorkspaceHubTickets = {
      api: {
        list: async () => {
          requests += 1;
          return { counts: null };
        }
      }
    };
    const view = workTileView({ ready: 1 });
    for (let i = 0; i < 5; i += 1) {
      view.commandBarHTML(view.page.workspace, 'Counted', '', view.computeStats());
    }
    assert.equal(requests, 0, 'counts come from the loaded workspace, not a fetch per render');
  });
});

test('a ticket change refreshes the counts once and repaints the tile in place', async () => {
  const tile = {
    attrs: {},
    value: { textContent: '' },
    querySelector(selector) {
      return selector === '.ws-v' ? this.value : null;
    },
    setAttribute(name, value) {
      this.attrs[name] = value;
    }
  };
  await withPageWindowAsync(async win => {
    const requests = [];
    win.WorkspaceHubTickets = {
      api: {
        list: async (studioId, options) => {
          requests.push([studioId, options]);
          return { counts: { ready: 0, in_progress: 1, review: 2 } };
        }
      }
    };
    const view = workTileView({ ready: 3 });
    view.container = {
      querySelector: selector => (selector === '[data-cmd-section="tickets"]' ? tile : null)
    };

    await view.refreshTicketCounts();

    assert.deepEqual(requests, [['workspace-1', { limit: 1 }]]);
    assert.equal(view.page.workspace.ticket_counts.review, 2, 'the loaded workspace is updated');
    assert.equal(tile.value.textContent, '2 in review · 1 in progress');
    assert.match(tile.attrs['aria-label'], /2 tickets in review, 1 ticket in progress/);
  });
});

test('a change during a refresh asks for exactly one more pass', async () => {
  await withPageWindowAsync(async win => {
    let calls = 0;
    let releaseFirst;
    win.WorkspaceHubTickets = {
      api: {
        list: () => {
          calls += 1;
          if (calls === 1) {
            return new Promise(resolve => {
              releaseFirst = () => resolve({ counts: { ready: 1 } });
            });
          }
          return Promise.resolve({ counts: { ready: 2 } });
        }
      }
    };
    const view = workTileView({ ready: 0 });
    view.container = { querySelector: () => null };

    const first = view.refreshTicketCounts();
    // Three more changes arrive while the first request is still out.
    await view.refreshTicketCounts();
    await view.refreshTicketCounts();
    await view.refreshTicketCounts();
    assert.equal(calls, 1, 'overlapping changes do not stack requests');
    releaseFirst();
    await first;

    assert.equal(calls, 2, 'one follow-up pass picks up what the first one predates');
    assert.equal(view.page.workspace.ticket_counts.ready, 2);
  });
});

test('a failed refresh keeps the last known counts and clears its in-flight flag', async () => {
  await withPageWindowAsync(async win => {
    let fail = true;
    win.WorkspaceHubTickets = {
      api: {
        list: async () => {
          if (fail) throw new Error('offline');
          return { counts: { ready: 4 } };
        }
      }
    };
    const view = workTileView({ ready: 1 });
    view.container = { querySelector: () => null };

    await view.refreshTicketCounts();
    assert.equal(view.page.workspace.ticket_counts.ready, 1, 'the old count survives a failure');

    fail = false;
    await view.refreshTicketCounts();
    assert.equal(view.page.workspace.ticket_counts.ready, 4, 'a stuck flag would block this');
  });
});

test('a board load hands its counts to the tile without another request', () => {
  const listeners = {};
  withPageWindow(win => {
    win.addEventListener = (name, handler) => {
      listeners[name] = handler;
    };
    const view = workTileView({ ready: 1 });
    view.container = { querySelector: () => null };
    view.bindTicketChangeEvents();
    listeners['ori:ticket-counts']({ detail: { studioId: 'other', counts: { ready: 9 } } });
    assert.equal(view.page.workspace.ticket_counts.ready, 1, 'another workspace is ignored');
    listeners['ori:ticket-counts']({ detail: { studioId: 'workspace-1', counts: { ready: 4 } } });
    assert.equal(view.page.workspace.ticket_counts.ready, 4);
  });
});

test('live events settle into one refresh, through the board when it is open', async () => {
  await withPageWindowAsync(async win => {
    let loads = 0;
    let lists = 0;
    win.WorkspaceHubTickets = {
      load: async () => {
        loads += 1;
      },
      api: {
        list: async () => {
          lists += 1;
          return { counts: { ready: 1 } };
        }
      }
    };
    const view = workTileView({ ready: 1 });
    view.container = { querySelector: () => null };
    const settle = () => new Promise(resolve => setTimeout(resolve, 340));

    view.viewMode = 'details';
    view.noteTicketWorkChanged();
    view.noteTicketWorkChanged();
    view.noteTicketWorkChanged();
    await settle();
    assert.deepEqual([loads, lists], [0, 1], 'a burst is one count refresh');

    view.viewMode = 'tickets';
    view.noteTicketWorkChanged();
    await settle();
    assert.deepEqual([loads, lists], [1, 1], 'an open board reloads instead');
  });
});

test('the tile listens for the ticket client change event and ignores other workspaces', async () => {
  const originalWindow = globalThis.window;
  const listeners = {};
  globalThis.window = {
    addEventListener: (name, handler) => {
      listeners[name] = handler;
    }
  };
  try {
    const view = workTileView({ ready: 1 });
    let refreshes = 0;
    view.refreshTicketCounts = async () => {
      refreshes += 1;
    };

    view.bindTicketChangeEvents();
    view.bindTicketChangeEvents(); // binding twice must not double-fire
    assert.equal(typeof listeners['ori:tickets-changed'], 'function');

    listeners['ori:tickets-changed']({ detail: { studioId: 'another-workspace' } });
    assert.equal(refreshes, 0, "another workspace's change is not this tile's business");

    listeners['ori:tickets-changed']({ detail: { studioId: 'workspace-1' } });
    assert.equal(refreshes, 1);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('stat clicks open the in-place manager modal without leaving Command view', () => {
  const readoutRoot = makeListenerRoot();
  const opened = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    container: {
      hidden: false,
      querySelector(selector) {
        return selector === '.ws-cmd-readout' ? readoutRoot : null;
      }
    },
    detailedView: { hidden: true },
    openStatModal(section) {
      opened.push(section);
    }
  });

  commandView.bindReadout();

  ['agents', 'tasks', 'mcp', 'skills'].forEach(section => {
    readoutRoot.listener({ target: makeSectionClickTarget(section) });
  });

  assert.deepEqual(opened, ['agents', 'tasks', 'mcp', 'skills']);
  // The Command view stays put — no deactivate, no view switch.
  assert.equal(commandView.container.hidden, false);
  assert.equal(commandView.detailedView.hidden, true);
});

// The Plans page's "Open Workspace Settings" link is the only route a user has
// from "structured planning is off" to the toggle that turns it on. It has to
// land on the settings surface, and the modal has to open AFTER render() —
// opening it first mounts the shared config surface into markup render() then
// throws away, which looks identical to the link doing nothing.
test('panel=settings opens Manager Settings, after the view has rendered', () => {
  const sequence = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    viewMode: 'details',
    taskDrawerOpen: false,
    backlogDrawerOpen: false,
    statModalSection: '',
    _urlBootState: { panel: 'settings' },
    page: { workspaceId: 'workspace-1', tasks: [] },
    urlStateContext: () => ({
      validTaskIds: [],
      validBacklogIds: [],
      validAgentKeys: [],
      validRunTaskIds: []
    }),
    applyTicketDeepLink() {},
    render() {
      sequence.push('render');
    },
    openStatModal(section) {
      sequence.push('open:' + section);
      this.statModalSection = section;
    },
    syncURLState() {
      sequence.push('sync');
    }
  });

  commandView.applyBootURLState();

  assert.deepEqual(sequence, ['render', 'open:settings', 'sync']);
  // Nothing was sanitized away, so no "link details were out of date" toast.
  assert.equal(commandView.currentURLState().panel, 'settings');
});

test('rail more toggles command-local management without leaving Command view', () => {
  const railRoot = makeListenerRoot();
  const renders = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    container: {
      hidden: false,
      querySelector(selector) {
        return selector === '.ws-cmd-rail' ? railRoot : null;
      }
    },
    detailedView: { hidden: true },
    render() {
      renders.push(this.activeRailSection);
    }
  });

  commandView.bindRail();

  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-manage-section': 'notes' }) });
  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-manage-section': 'notes' }) });

  assert.deepEqual(renders, ['notes', '']);
  assert.equal(commandView.container.hidden, false);
  assert.equal(commandView.detailedView.hidden, true);
});

test('a row "+" opens its section, then runs the section action', () => {
  const railRoot = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-rail' ? railRoot : null;
      }
    },
    render() {
      calls.push('open:' + this.activeRailSection);
    },
    page: {
      showNoteModal() {
        calls.push('new-note');
      },
      showSchedulesModal() {
        calls.push('open-schedules');
      },
      createNewSession() {
        calls.push('new-session');
      },
      showAddDirectoryModal() {
        calls.push('link-folder');
      }
    }
  });

  commandView.bindRail();

  ['notes', 'schedules', 'sessions', 'folders'].forEach(section => {
    railRoot.listener({
      target: makeAttributeClickTarget({ 'data-cmd-primary-section': section })
    });
  });

  // Opened first, so what the action adds lands in a body that is on screen.
  assert.deepEqual(calls, [
    'open:notes',
    'new-note',
    'open:schedules',
    'open-schedules',
    'open:sessions',
    'new-session',
    'open:folders',
    'link-folder'
  ]);

  // Already open: the action runs without a second render.
  calls.length = 0;
  railRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-primary-section': 'folders' })
  });
  assert.deepEqual(calls, ['link-folder']);
  assert.equal(commandView.activeRailSection, 'folders');
});

test('a body verb runs the section action and leaves the open section alone', () => {
  const railRoot = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: 'notes',
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-rail' ? railRoot : null;
      }
    },
    render() {
      calls.push('render');
    },
    page: {
      showNoteModal() {
        calls.push('new-note');
      },
      showFileModal() {
        calls.push('upload');
      }
    }
  });

  commandView.bindRail();

  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-section-verb': 'notes' }) });
  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-section-verb': 'files' }) });

  assert.deepEqual(calls, ['new-note', 'upload']);
  assert.equal(commandView.activeRailSection, 'notes');
});

test('the Backlog "+" goes to the Tickets create form without opening the Backlog row', () => {
  const railRoot = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-rail' ? railRoot : null;
      }
    },
    render() {
      calls.push('render');
    },
    openBacklogDrawer(_trigger, options) {
      calls.push(['capture', options]);
    }
  });

  commandView.bindRail();
  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-backlog-add': '1' }) });

  assert.deepEqual(calls, [['capture', { openCapture: true }]]);
  assert.equal(commandView.activeRailSection, '');
});

test('a pointer in the rail holds the focus ring back until a real key is pressed', () => {
  const listeners = {};
  const classes = new Set();
  const railRoot = {
    addEventListener(type, listener) {
      listeners[type] = listener;
    },
    classList: {
      toggle(name, on) {
        if (on) classes.add(name);
        else classes.delete(name);
      }
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    activeRailSection: '',
    statModalSection: '',
    identityEditMode: '',
    container: { querySelector: selector => (selector === '.ws-cmd-rail' ? railRoot : null) },
    render() {}
  });
  commandView.bindRail();

  // Focus is restored by script after a click, and WebKit rings script focus.
  listeners.pointerdown();
  assert.equal(commandView.railPointerFocus, true);
  assert.ok(classes.has('is-pointer'));

  // Modifiers and shortcuts are not keyboard navigation.
  commandView.handleGlobalKeydown({ key: 'Shift' });
  commandView.handleGlobalKeydown({ key: 'Meta', metaKey: true });
  commandView.handleGlobalKeydown({ key: '4', metaKey: true, shiftKey: true });
  assert.equal(commandView.railPointerFocus, true);

  // A real key anywhere on the page is: the ring must be back for it.
  commandView.handleGlobalKeydown({ key: 'Tab' });
  assert.equal(commandView.railPointerFocus, false);
  assert.ok(!classes.has('is-pointer'));
});

test('Details replays its entrance fade while arriving, not on later re-renders', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  commandView.viewMode = 'details';

  // The page's data lands in the first moments; those rebuilds are still the entrance.
  assert.equal(commandView.detailsViewSettled(1000), false);
  assert.equal(commandView.detailsViewSettled(1200), false);
  // After that a rebuild (a rail row toggling, a refresh) must not fade the view in again.
  assert.equal(commandView.detailsViewSettled(1500), true);
  assert.equal(commandView.detailsViewSettled(60000), true);

  // Map mode keeps its own behaviour and never reports settled.
  commandView.viewMode = 'map';
  assert.equal(commandView.detailsViewSettled(61000), false);
  assert.equal(commandView.detailsViewSettled(90000), false);

  // Coming back to Details is an arrival again.
  commandView.viewMode = 'details';
  assert.equal(commandView.detailsViewSettled(90100), false);
  assert.equal(commandView.detailsViewSettled(90600), true);
});

test('toggling a rail row puts focus back on the re-rendered toggle', () => {
  const focused = [];
  const railRoot = makeListenerRoot();
  railRoot.querySelector = selector => ({
    focus() {
      focused.push(selector);
    }
  });
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    activeRailSection: '',
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-rail' ? railRoot : null;
      }
    },
    render() {},
    page: { showNoteModal() {} }
  });

  commandView.bindRail();
  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-manage-section': 'files' }) });
  railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-primary-section': 'notes' }) });

  assert.deepEqual(focused, [
    '[data-cmd-manage-section="files"]',
    '[data-cmd-primary-section="notes"]'
  ]);
});

// ---------- remembered rail section and default ----------

const RAIL_KEY = 'ori:command-rail-section:ws-1';

// Swaps the module-wide localStorage stub for one that keeps what is written.
function withRailStorage(initial, run) {
  const original = globalThis.localStorage;
  const values = new Map(Object.entries(initial || {}));
  globalThis.localStorage = {
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
  try {
    return run(values);
  } finally {
    globalThis.localStorage = original;
  }
}

// A Details-mode view over a plain workspace whose lists have loaded. render()
// is the part of the real one these tests are about: choosing the section.
function makeRailView(page, overrides) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    viewMode: 'details',
    activeRailSection: '',
    railSectionSettled: false,
    activeSystemTab: 'memory',
    statModalSection: '',
    identityEditMode: '',
    page: {
      workspaceId: 'ws-1',
      workspace: {},
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      files: [],
      backlogItems: [],
      initialListsLoaded: true,
      ...page
    },
    render() {
      if (this.viewMode === 'details') this.settleRailSection();
    },
    ...overrides
  });
  return commandView;
}

test('presentRailSections lists the rows renderRail draws, in order, with the same counts', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const drawn = html =>
      [...html.matchAll(/data-cmd-manage-section="([^"]+)"[^>]*>(.*?)<\/button>/g)].map(match => ({
        key: match[1],
        count: Number(match[2].match(/ws-cmd-panel-count">(\d+)</)?.[1] || 0)
      }));
    const content = {
      notes: [{ id: 'n1' }, { id: 'n2' }],
      sessions: [{ id: 's1' }],
      directories: [{ id: 'd1', path: '/tmp/d1' }],
      files: [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }],
      backlogItems: [{ task: { id: 'b1' } }]
    };

    const plain = makeRailView(content);
    assert.deepEqual(plain.presentRailSections(), drawn(plain.renderRail()));
    assert.deepEqual(
      plain.presentRailSections().map(section => section.key),
      ['backlog', 'notes', 'schedules', 'sessions', 'folders', 'files', 'systems', 'stations'],
      'no Detachment outside a group; every workspace has its Memory station'
    );

    const group = makeRailView({
      ...content,
      workspace: { kind: 'group' },
      membersPanel: { group: { children: [{ id: 'm1' }, { id: 'm2' }] } }
    });
    assert.deepEqual(group.presentRailSections(), drawn(group.renderRail()));
    assert.deepEqual(
      group.presentRailSections().map(section => section.key),
      [
        'backlog',
        'notes',
        'schedules',
        'sessions',
        'folders',
        'members',
        'files',
        'systems',
        'stations'
      ]
    );

    // The HQ's Details rail (PRD 766 FR20): content rows, then Setup's own
    // accordion rows; Team, Tools, Goal and Portability are not accordion rows.
    const hq = makeRailView({ ...content, workspace: { id: 'hq-1', designation: 'personal_hq' } });
    assert.deepEqual(hq.presentRailSections(), drawn(hq.renderHQRail()));
    assert.deepEqual(
      hq.presentRailSections().map(section => section.key),
      [
        'notes',
        'sessions',
        'files',
        'backlog',
        'folders',
        'hq-capabilities',
        'hq-triggers',
        'schedules'
      ]
    );
    // Map keeps the workspace's ordinary rows.
    hq.viewMode = 'map';
    assert.ok(hq.presentRailSections().some(section => section.key === 'stations'));
  } finally {
    globalThis.window = originalWindow;
  }
});

// A rail with all nine sections, each holding something: a group that is also
// the Personal HQ. Not a workspace anyone has, but the one fixture that puts
// every row and every body under the same assertions.
const ALL_RAIL_SECTIONS = [
  'backlog',
  'notes',
  'schedules',
  'sessions',
  'folders',
  'members',
  'files',
  'systems',
  'stations'
];

function makeFullRailView() {
  return makeRailView({
    workspace: { id: 'hq-1', kind: 'group', designation: 'personal_hq' },
    membersPanel: { group: { children: [{ id: 'm1' }] } },
    backlogItems: [{ task: { id: 'b1', description: 'An idea' } }],
    backlogSync: { last_synced_at: '2026-10-08T09:00:00Z' },
    notes: [{ id: 'n1', name: 'A note' }],
    schedules: [{ id: 'sc1', name: 'A schedule' }],
    sessions: [{ id: 's1', title: 'A session' }],
    directories: [{ id: 'd1', name: 'A folder', path: '/tmp/d1' }],
    files: [{ id: 'f1', title: 'A file' }]
  });
}

// Splits renderRail's HTML into its sections, each as a row and (if open) a body.
function railSections(html) {
  return html
    .split('<section ')
    .slice(1)
    .map(section => {
      const bodyAt = section.indexOf('<div class="ws-cmd-panel-body');
      return {
        key: section.match(/data-cmd-manage-section="([^"]+)"/)[1],
        expanded: section.match(/aria-expanded="(true|false)"/)[1] === 'true',
        row: bodyAt === -1 ? section : section.slice(0, bodyAt),
        body: bodyAt === -1 ? '' : section.slice(bodyAt)
      };
    });
}

test('the rail draws its nine rows in a fixed order, and closed it has no body at all', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const commandView = makeFullRailView();
    const html = commandView.renderRail();
    const sections = railSections(html);

    assert.deepEqual(
      sections.map(section => section.key),
      ALL_RAIL_SECTIONS
    );
    assert.ok(sections.every(section => !section.expanded && section.body === ''));
    // Nothing a body holds leaks into the closed rail: no item rows, no empty
    // or loading text, no sync badge, no drop zone, no tabs, no hosts.
    for (const leaked of [
      'ws-cmd-panel-body',
      'ws-cmd-rail-item',
      'ws-cmd-rail-empty',
      'ws-cmd-panel-sync',
      'data-cmd-file-drop',
      'data-cmd-system-tab',
      'data-cmd-system-host',
      'data-cmd-members-host',
      'data-cmd-hq-station',
      'data-cmd-note-filter',
      'data-cmd-section-verb',
      'data-cmd-open-tickets'
    ]) {
      assert.ok(!html.includes(leaked), `${leaked} must not render while every section is closed`);
    }
    // Each row names the body it controls, whether or not that body exists yet.
    for (const section of sections) {
      assert.match(section.row, new RegExp(`aria-controls="ws-cmd-rail-body-${section.key}"`));
    }
  } finally {
    globalThis.window = originalWindow;
  }
});

test('exactly one rail section is open at a time, and it is the active one', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const commandView = makeFullRailView();
    for (const key of ALL_RAIL_SECTIONS) {
      commandView.activeRailSection = key;
      const sections = railSections(commandView.renderRail());
      const open = sections.filter(section => section.expanded);
      assert.deepEqual(
        open.map(section => section.key),
        [key]
      );
      assert.deepEqual(
        sections.filter(section => section.body).map(section => section.key),
        [key],
        `only ${key} has a body`
      );
      // The body is a region named by its row's title.
      assert.match(
        open[0].body,
        new RegExp(
          `^<div class="ws-cmd-panel-body[^"]*" id="ws-cmd-rail-body-${key}" role="region" aria-labelledby="ws-cmd-rail-title-${key}">`
        )
      );
      assert.match(open[0].row, new RegExp(`id="ws-cmd-rail-title-${key}"`));
      // is-managing marks the open section; the Systems wide layout keys off it.
      assert.match(open[0].row, /^class="ws-cmd-panel[^"]* is-managing[^"]*">/);
    }
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a rail row and its body never share a data-cmd attribute', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const attributes = html => new Set(html.match(/data-cmd-[a-z-]+/g) || []);
    const commandView = makeFullRailView();
    for (const key of ALL_RAIL_SECTIONS) {
      commandView.activeRailSection = key;
      const open = railSections(commandView.renderRail()).find(section => section.expanded);
      const row = attributes(open.row);
      const shared = [...attributes(open.body)].filter(attribute => row.has(attribute));
      // A locator that matches the row's one button must keep matching one
      // while the section is open (Playwright strict mode).
      assert.deepEqual(shared, [], `${key}: row and body both use ${shared.join(', ')}`);
    }
  } finally {
    globalThis.window = originalWindow;
  }
});

test('each row has the "+" its section can use, and each body the full verb', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const expected = {
      backlog: {
        add: /data-cmd-backlog-add aria-label="Add to Backlog" title="Add to Backlog">\+</,
        verb: /data-cmd-open-tickets="backlog">View in Tickets</
      },
      notes: {
        add: /data-cmd-primary-section="notes" aria-label="New note" title="New note">\+</,
        verb: /data-cmd-section-verb="notes">New Note</
      },
      schedules: {
        add: /data-cmd-primary-section="schedules" aria-label="New schedule" title="New schedule">\+</,
        verb: /data-cmd-section-verb="schedules">Open Schedules</
      },
      sessions: {
        add: /data-cmd-primary-section="sessions" aria-label="New session" title="New session">\+</,
        verb: /data-cmd-section-verb="sessions">New Session</
      },
      folders: {
        add: /data-cmd-primary-section="folders" aria-label="Link folder" title="Link folder">\+</,
        verb: /data-cmd-section-verb="folders">Link Folder</
      },
      members: {
        add: /data-cmd-primary-section="members" aria-label="Add member" title="Add member">\+</,
        verb: /data-cmd-section-verb="members">Add Member</
      },
      files: {
        add: /data-cmd-primary-section="files" aria-label="Upload file" title="Upload file">\+</,
        verb: /data-cmd-section-verb="files">Upload</
      },
      // Nothing to create in either, and nothing a verb would do that the
      // toggle has not already done.
      systems: { add: null, verb: null },
      stations: { add: null, verb: null }
    };
    const commandView = makeFullRailView();
    for (const key of ALL_RAIL_SECTIONS) {
      commandView.activeRailSection = key;
      const open = railSections(commandView.renderRail()).find(section => section.expanded);
      const { add, verb } = expected[key];
      if (add) {
        assert.match(open.row, add);
        assert.match(open.body, verb);
      } else {
        assert.doesNotMatch(open.row, /ws-cmd-panel-action/);
        assert.doesNotMatch(open.body, /ws-cmd-panel-toolbar/);
        assert.match(open.row, /ws-cmd-panel-head is-toggle-only/);
      }
    }
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a toggle click remembers the open section for this workspace; closing remembers closed', () => {
  withRailStorage({}, values => {
    const railRoot = makeListenerRoot();
    const commandView = makeRailView(
      {},
      { container: { querySelector: selector => (selector === '.ws-cmd-rail' ? railRoot : null) } }
    );
    commandView.bindRail();

    railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-manage-section': 'notes' }) });
    assert.equal(values.get(RAIL_KEY), 'notes');
    railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-manage-section': 'files' }) });
    assert.equal(values.get(RAIL_KEY), 'files');
    railRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-manage-section': 'files' }) });
    assert.equal(values.get(RAIL_KEY), '', 'closing is remembered as closed, not forgotten');
    assert.equal(values.size, 1);
  });
});

test('opening a section on the user’s behalf, and Escape, leave the remembered section alone', () => {
  withRailStorage({ [RAIL_KEY]: 'files' }, values => {
    const railRoot = makeListenerRoot();
    const commandView = makeRailView(
      { showNoteModal() {} },
      { container: { querySelector: selector => (selector === '.ws-cmd-rail' ? railRoot : null) } }
    );
    commandView.bindRail();

    commandView.openSystemTab('triggers');
    assert.equal(commandView.activeRailSection, 'systems');
    railRoot.listener({
      target: makeAttributeClickTarget({ 'data-cmd-primary-section': 'notes' })
    });
    assert.equal(commandView.activeRailSection, 'notes');
    commandView.runRailPrimaryAction('members');
    assert.equal(commandView.activeRailSection, 'members');
    commandView.handleGlobalKeydown({ key: 'Escape' });
    assert.equal(commandView.activeRailSection, '');

    assert.deepEqual([...values], [[RAIL_KEY, 'files']]);
  });
});

test('a remembered section opens at once, without waiting for the lists', () => {
  withRailStorage({ [RAIL_KEY]: 'files' }, () => {
    const commandView = makeRailView({ initialListsLoaded: false, notes: [{ id: 'n1' }] });
    commandView.settleRailSection();
    assert.equal(commandView.activeRailSection, 'files');
    assert.equal(commandView.railSectionSettled, true);
  });
});

test('a remembered "closed" keeps the rail closed over the default', () => {
  withRailStorage({ [RAIL_KEY]: '' }, () => {
    const commandView = makeRailView({ notes: [{ id: 'n1' }] });
    commandView.settleRailSection();
    assert.equal(commandView.activeRailSection, '');
    assert.equal(commandView.railSectionSettled, true);
  });
});

test('with nothing remembered the default waits for the lists and is then chosen once', () => {
  withRailStorage({}, () => {
    const commandView = makeRailView({ initialListsLoaded: false, sessions: [{ id: 's1' }] });

    // Sessions has arrived but Notes has not: choosing now would open Sessions
    // and then switch to Notes a moment later.
    commandView.settleRailSection();
    assert.equal(commandView.activeRailSection, '');
    assert.equal(commandView.railSectionSettled, false);

    commandView.page.notes = [{ id: 'n1' }];
    commandView.page.initialListsLoaded = true;
    commandView.settleRailSection();
    assert.equal(commandView.activeRailSection, 'notes');

    // Content arriving later (an agent files a backlog idea) does not move it.
    commandView.page.backlogItems = [{ task: { id: 'b1' } }];
    commandView.settleRailSection();
    assert.equal(commandView.activeRailSection, 'notes');
  });
});

test('a remembered Detachment on a workspace that is not a group falls back to the default', () => {
  withRailStorage({ [RAIL_KEY]: 'members' }, () => {
    const commandView = makeRailView({ initialListsLoaded: false, sessions: [{ id: 's1' }] });
    // The saved section is not one of this rail's rows, so it cannot decide
    // early; the default needs the lists.
    commandView.settleRailSection();
    assert.equal(commandView.railSectionSettled, false);

    commandView.page.initialListsLoaded = true;
    commandView.settleRailSection();
    assert.equal(commandView.activeRailSection, 'sessions');
  });
});

test('a workspace’s own project folder does not make Linked Folders the default', () => {
  withRailStorage({}, () => {
    const page = {
      directories: [{ id: 'dir-project', name: 'Project', path: '/tmp/project' }],
      getPrimaryDirectoryId: () => 'dir-project',
      files: [{ id: 'f1' }]
    };
    // Every workspace has its own folder; only what the user linked counts.
    const own = makeRailView(page);
    own.settleRailSection();
    assert.equal(own.activeRailSection, 'files');

    const linked = makeRailView({
      ...page,
      directories: [...page.directories, { id: 'dir-ref', name: 'Reference', path: '/tmp/ref' }]
    });
    linked.settleRailSection();
    assert.equal(linked.activeRailSection, 'folders');
    // The row still counts every folder it lists.
    assert.match(
      linked.renderRail(),
      /id="ws-cmd-rail-title-folders">Linked Folders<\/span><span class="ws-cmd-panel-count">2</
    );

    // The project_path fallback row is the same folder by another route.
    const fallback = makeRailView({ workspace: { project_path: '/tmp/song' } });
    fallback.settleRailSection();
    assert.equal(fallback.activeRailSection, '');
  });
});

test('an HQ with no content opens no section (its stations are the grid); nor does an empty workspace', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    withRailStorage({}, () => {
      const hq = makeRailView({ workspace: { id: 'hq-1', designation: 'personal_hq' } });
      hq.settleRailSection();
      // PRD 766 FR22: the Stations row is gone from the HQ; Team is always open.
      assert.equal(hq.activeRailSection, '');

      const plain = makeRailView({});
      plain.settleRailSection();
      assert.equal(plain.activeRailSection, '');
      assert.equal(plain.railSectionSettled, true);
    });
  } finally {
    globalThis.window = originalWindow;
  }
});

test('returning to Details from another mode chooses the section again', () => {
  withRailStorage({ [RAIL_KEY]: 'files' }, () => {
    const commandView = makeRailView(
      { notes: [{ id: 'n1' }] },
      {
        activeRailSection: 'notes',
        railSectionSettled: true,
        persistCommandViewMode() {},
        restoreSharedSurfaces() {},
        syncURLState() {}
      }
    );

    commandView.setCommandViewMode('map', { focus: false });
    assert.equal(commandView.activeRailSection, '', 'leaving Details closes the rail');

    commandView.setCommandViewMode('details', { focus: false });
    assert.equal(
      commandView.activeRailSection,
      'files',
      'the remembered section, not the last one'
    );
  });
});

test('a section opened while the default is pending is kept, and so is an Escape', () => {
  withRailStorage({}, () => {
    const commandView = makeRailView({ initialListsLoaded: false, notes: [{ id: 'n1' }] });
    commandView.render();
    assert.equal(commandView.railSectionSettled, false);

    // Reached from the Map inventory before the lists have loaded.
    commandView.openSystemTab('memory');
    commandView.page.initialListsLoaded = true;
    commandView.render();
    assert.equal(commandView.activeRailSection, 'systems');

    // Closing it is a decision too: the default must not open Notes behind it.
    commandView.railSectionSettled = false;
    commandView.handleGlobalKeydown({ key: 'Escape' });
    assert.equal(commandView.activeRailSection, '');
    assert.equal(commandView.railSectionSettled, true);
  });
});

test('rail item actions open existing management flows from Command view', () => {
  const railRoot = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-rail' ? railRoot : null;
      }
    },
    page: {
      notes: [{ id: 'note-1', name: 'Launch note' }],
      showNoteModal(note) {
        calls.push(['note', note.id]);
      },
      openSchedule(id) {
        calls.push(['schedule', id]);
      },
      openSession(id) {
        calls.push(['session', id]);
      },
      openDirectoryExplorer(id, source) {
        calls.push(['folder', id, source]);
      }
    }
  });

  commandView.bindRail();

  [
    { 'data-cmd-open-section': 'notes', 'data-cmd-item-id': 'note-1' },
    { 'data-cmd-open-section': 'schedules', 'data-cmd-item-id': 'sched-1' },
    { 'data-cmd-open-section': 'sessions', 'data-cmd-item-id': 'session-1' },
    {
      'data-cmd-open-section': 'folders',
      'data-cmd-item-id': 'dir-1',
      'data-cmd-item-source': 'owned'
    }
  ].forEach(attrs => {
    railRoot.listener({ target: makeAttributeClickTarget(attrs) });
  });

  assert.deepEqual(calls, [
    ['note', 'note-1'],
    ['schedule', 'sched-1'],
    ['session', 'session-1'],
    ['folder', 'dir-1', 'owned']
  ]);
});

test('quest-log task name opens the existing task flow', () => {
  const garrisonRoot = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-garrison' ? garrisonRoot : null;
      }
    },
    page: {
      openTask(id) {
        calls.push(['open', id]);
      },
      executeTask(id) {
        calls.push(['run', id]);
      }
    }
  });

  commandView.bindGarrison();

  garrisonRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-open-task': 'task-1' })
  });

  assert.deepEqual(calls, [['open', 'task-1']]);
});

test('identity saves delegate to the workspace detail save helpers', async () => {
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityEditMode: 'name',
    identitySaving: false,
    renderCalls: 0,
    render() {
      this.renderCalls += 1;
    },
    page: {
      workspace: { name: 'Old Name', description: 'Old description' },
      async saveWorkspaceIdentityField(field, value, options) {
        calls.push([field, value, options.currentValue]);
        this.workspace.name = value;
        return { changed: true, workspace: this.workspace };
      }
    }
  });

  await commandView.saveIdentityField('name', 'New Name');

  assert.deepEqual(calls, [['name', 'New Name', 'Old Name']]);
  assert.equal(commandView.identityEditMode, '');
  assert.equal(commandView.identitySaving, false);
  assert.equal(commandView.renderCalls, 1);
});

test('command tag saves use saveWorkspaceTagList and close the editor', async () => {
  const saved = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityEditMode: 'tags',
    identitySaving: false,
    commandTagDraft: ['alpha', 'beta'],
    commandTagInput: null,
    renderCalls: 0,
    render() {
      this.renderCalls += 1;
    },
    destroyCommandTagInput() {},
    page: {
      async saveWorkspaceTagList(tags) {
        saved.push(tags);
      }
    }
  });

  await commandView.saveCommandTags();

  assert.deepEqual(saved, [['alpha', 'beta']]);
  assert.equal(commandView.identityEditMode, '');
  assert.equal(commandView.identitySaving, false);
  assert.equal(commandView.renderCalls, 1);
});

test('stat modal inerts command background and traps tab focus', () => {
  const topbar = {
    attrs: {},
    inert: false,
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    removeAttribute(name) {
      delete this.attrs[name];
    }
  };
  const layout = {
    attrs: {},
    inert: false,
    setAttribute(name, value) {
      this.attrs[name] = value;
    },
    removeAttribute(name) {
      delete this.attrs[name];
    }
  };
  const modal = {};
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: { children: [topbar, layout, modal] },
    statModalEl: modal
  });

  commandView.setCommandBackgroundInert(true);
  assert.equal(topbar.attrs['aria-hidden'], 'true');
  assert.equal(layout.inert, true);

  commandView.setCommandBackgroundInert(false);
  assert.equal(topbar.attrs['aria-hidden'], undefined);
  assert.equal(layout.inert, false);

  const first = {
    hidden: false,
    focused: 0,
    focus() {
      this.focused += 1;
    }
  };
  const last = {
    hidden: false,
    focused: 0,
    focus() {
      this.focused += 1;
    }
  };
  const originalDocument = globalThis.document;
  globalThis.document = { activeElement: last };
  commandView.statModalEl = {
    querySelector() {
      return {
        querySelectorAll() {
          return [first, last];
        }
      };
    }
  };
  let prevented = 0;
  try {
    commandView.trapStatModalFocus({
      key: 'Tab',
      preventDefault() {
        prevented += 1;
      }
    });
  } finally {
    globalThis.document = originalDocument;
  }

  assert.equal(prevented, 1);
  assert.equal(first.focused, 1);
});

test('mcp manager modal hosts the live config surface with the binding count, no Systems link', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      getWorkspaceMCPBindings: () => [
        { id: 'b1', serverName: 'filesystem', source: 'workspace', enabled: true },
        { id: 'b2', serverName: 'gmail', source: 'synthesized', enabled: false }
      ]
    }
  });

  const html = commandView.statModalHTML('mcp');
  assert.match(html, /MCP Servers/);
  // Mounts the live manager surface instead of a summary list.
  assert.match(html, /data-cmd-config-host/);
  // Binding count still shown in the header.
  assert.match(html, /ws-cmd-modal-count">2</);
  // No "Open Systems" escape hatch and no inline summary rows anymore.
  assert.doesNotMatch(html, /data-cmd-modal-action="detailed"/);
  assert.doesNotMatch(html, /Open Systems/);
  assert.doesNotMatch(html, /data-cmd-modal-action="edit"/);
});

test('skills manager modal hosts the live config surface', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      getWorkspaceSkillBindings: () => [
        { id: 's1', skillName: 'summarize', enabled: true, trusted: true }
      ]
    }
  });

  const html = commandView.statModalHTML('skills');
  assert.match(html, />Skills</);
  assert.match(html, /data-cmd-config-host/);
  assert.match(html, /ws-cmd-modal-count">1</);
  assert.doesNotMatch(html, /Open Systems/);
});

test('manager settings modal hosts the settings surface without a count chip', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  const html = commandView.statModalHTML('settings');
  assert.match(html, /Manager Settings/);
  assert.match(html, /data-cmd-config-host/);
  // Settings/goal/intent carry no list count.
  assert.doesNotMatch(html, /ws-cmd-modal-count/);
  assert.doesNotMatch(html, /Open Systems/);
});

test('agents manager modal locks the entry agent from removal', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      buildAgentGroups: () => [
        { name: 'Atlas', isWorkspaceAgent: true, isUnassigned: false },
        { name: 'Builder', isWorkspaceAgent: true, isUnassigned: false },
        { name: 'Unassigned', isWorkspaceAgent: false, isUnassigned: true }
      ],
      isWorkspaceEntryAgent: name => name === 'Atlas',
      getAgentAvatarPresentation: name => ({ initials: name.slice(0, 2), style: '' }),
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: false, model: 'gpt-test' }),
      getAgentSkillSummary: () => ({ count: 2 })
    }
  });

  const html = commandView.statModalHTML('agents');
  assert.match(html, /Atlas/);
  assert.match(html, /Builder/);
  assert.match(html, /★ Acting Commander/);
  // Builder is removable; Atlas (entry agent) shows a lock, not a delete button.
  assert.match(html, /data-cmd-modal-action="delete" data-cmd-id="Builder"/);
  assert.doesNotMatch(html, /data-cmd-modal-action="delete" data-cmd-id="Atlas"/);
  // The unassigned bucket is not a real agent and should be excluded.
  assert.doesNotMatch(html, /Unassigned/);
});

test('tasks manager modal exposes run / open / delete controls', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: { tasks: [{ id: 't1', description: 'Draft plan', status: 'pending', to: 'Atlas' }] }
  });

  const html = commandView.statModalHTML('tasks');
  assert.match(html, /Draft plan/);
  assert.match(html, /Atlas/);
  assert.match(html, /data-cmd-modal-action="run" data-cmd-id="t1"/);
  assert.match(html, /data-cmd-modal-action="open" data-cmd-id="t1"/);
  assert.match(html, /data-cmd-modal-action="delete" data-cmd-id="t1"/);
});

test('tasks manager modal defaults to open tasks and can show all rows', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    taskModalShowAll: false,
    page: {
      tasks: [
        { id: 't1', description: 'Pending task', status: 'pending' },
        { id: 't2', description: 'Running task', status: 'in_progress' },
        { id: 't3', description: 'Done task', status: 'completed' },
        { id: 't4', description: 'Failed task', status: 'failed' }
      ]
    }
  });

  let html = commandView.statModalHTML('tasks');
  assert.match(html, /Open Tickets/);
  assert.match(html, /<span class="ws-cmd-modal-count">2<\/span>/);
  assert.match(html, /Pending task/);
  assert.match(html, /Running task/);
  assert.doesNotMatch(html, /Done task/);
  assert.doesNotMatch(html, /Failed task/);
  assert.match(html, /Show all/);

  commandView.taskModalShowAll = true;
  html = commandView.statModalHTML('tasks');
  assert.match(html, /<span class="ws-cmd-modal-count">4<\/span>/);
  assert.match(html, /Done task/);
  assert.match(html, /Failed task/);
  assert.match(html, /Show open/);
});

test('tasks manager filter action refreshes visible row count', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    taskModalShowAll: false,
    statModalSection: 'tasks',
    renderCalls: 0,
    renderStatModalBody() {
      this.renderCalls += 1;
    }
  });

  commandView.handleStatModalAction('toggle-task-filter');

  assert.equal(commandView.taskModalShowAll, true);
  assert.equal(commandView.renderCalls, 1);
});

test('agents modal add/edit hand off to page flows and close the modal; delete stays open', () => {
  const calls = [];
  let closed = 0;
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    statModalSection: 'agents',
    closeStatModal() {
      closed += 1;
      this.statModalSection = '';
    },
    page: {
      openAddAgentModal() {
        calls.push(['add']);
      },
      openAgentModelModal(id) {
        calls.push(['edit', id]);
      },
      removeAgentFromWorkspace(id) {
        calls.push(['delete', id]);
      }
    }
  });

  commandView.handleStatModalAction('add');
  commandView.statModalSection = 'agents';
  commandView.handleStatModalAction('edit', 'a1');
  commandView.statModalSection = 'agents';
  commandView.handleStatModalAction('delete', 'a2');

  assert.deepEqual(calls, [['add'], ['edit', 'a1'], ['delete', 'a2']]);
  assert.equal(closed, 2); // add + edit close the modal; delete keeps it open
});

test('mcp/skills CRUD is not routed through handleStatModalAction (lives in the mounted panel)', () => {
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    statModalSection: 'mcp',
    closeStatModal() {
      calls.push(['close']);
    },
    page: {
      openWorkspaceMCPModal() {
        calls.push(['mcp-modal']);
      },
      deleteWorkspaceMCPBinding() {
        calls.push(['mcp-delete']);
      }
    }
  });

  // The mounted Workspace MCP manager owns its own controls, so a stray edit/delete
  // routed to the stat modal handler is a no-op (no page flow, no close).
  commandView.handleStatModalAction('edit', 'b1');
  commandView.handleStatModalAction('delete', 'b1');

  assert.deepEqual(calls, []);
});

test('config-surface stat sections no longer emit an Open Systems footer', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: { getWorkspaceMCPBindings: () => [], getWorkspaceSkillBindings: () => [] }
  });
  for (const section of ['mcp', 'skills', 'settings', 'mission', 'intent']) {
    assert.doesNotMatch(
      commandView.statModalHTML(section),
      /Open Systems|data-cmd-modal-action="detailed"/
    );
  }
  // The removed footer builder is gone entirely.
  assert.equal(typeof commandView.statModalFooterHTML, 'undefined');
});

test('closing a config-surface stat modal restores the shared node and re-syncs the rail', () => {
  const calls = [];
  const node = {
    classList: {
      remove(c) {
        calls.push(['unclass', c]);
      }
    }
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    statModalSection: 'settings',
    statModalTrigger: null,
    taskModalBoardMode: false,
    statModalEl: { hidden: false },
    sharedSurfaceAnchors: { config: { node } },
    restoreSharedSurface(key) {
      calls.push(['restore', key]);
    },
    syncSystemsSurface() {
      calls.push(['syncSystems']);
    },
    setCommandBackgroundInert() {}
  });

  commandView.closeStatModal();

  // Sheds the modal-only chrome class, hands the node home, then re-offers it to the rail.
  assert.deepEqual(calls, [
    ['unclass', 'is-command-modal'],
    ['restore', 'config'],
    ['syncSystems']
  ]);
  assert.equal(commandView.statModalEl.hidden, true);
});

test('syncSystemsSurface yields while a config-surface stat modal holds the config node', () => {
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    statModalSection: 'mcp',
    statModalEl: { hidden: false },
    container: {
      querySelector() {
        calls.push('query');
        return null;
      }
    },
    restoreSharedSurface(key) {
      calls.push(['restore', key]);
    }
  });

  commandView.syncSystemsSurface();

  // Returns before touching the rail host or restoring the shared surface.
  assert.deepEqual(calls, []);
});

test('entry-agent stage exposes manager settings while other agents expose removal', () => {
  const page = {
    isWorkspaceEntryAgent: name => name === 'Atlas',
    getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
    getAgentProfile: () => ({}),
    getAgentModelPresentation: () => ({ empty: false, model: 'gpt-test' }),
    getAgentSkillSummary: () => ({ count: 1 }),
    getEffectiveWorkspaceMCPServerNames: () => []
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page
  });

  const keeperAgent = commandView.agentViewModel({
    key: 'atlas',
    name: 'Atlas',
    isWorkspaceAgent: true,
    isUnassigned: false,
    tasks: []
  });
  const otherAgent = commandView.agentViewModel({
    key: 'builder',
    name: 'Builder',
    isWorkspaceAgent: true,
    isUnassigned: false,
    tasks: []
  });
  const keeper = commandView.agentStageHTML(keeperAgent);
  const other = commandView.agentStageHTML(otherAgent);

  assert.match(keeper, /data-cmd-manager-settings/);
  assert.match(keeper, /Acting Commander/);
  assert.doesNotMatch(keeper, /data-cmd-remove-agent/);
  assert.doesNotMatch(other, /data-cmd-manager-settings/);
  assert.match(other, /data-cmd-remove-agent/);
});

test('command deck defaults to the entry agent and groups same-name instances', () => {
  const groups = [
    {
      key: 'builder',
      name: 'Builder',
      isWorkspaceAgent: true,
      isUnassigned: false,
      instanceCount: 2,
      roles: ['Writer', 'Reviewer'],
      tasks: []
    },
    {
      key: 'atlas',
      name: 'Atlas',
      isWorkspaceAgent: true,
      isUnassigned: false,
      instanceCount: 1,
      roles: ['Coordinator'],
      tasks: []
    }
  ];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    selectedAgentKey: '',
    agentSelectionInitialized: false,
    activeAgentTab: 'overview',
    page: {
      workspaceId: 'workspace-1',
      workspace: { id: 'workspace-1' },
      buildAgentGroups: () => groups,
      isWorkspaceEntryAgent: name => name === 'Atlas',
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle', detail: 'No active tasks' }),
      getAgentGroupRolePresentation: group => ({
        label: group.roles.length > 1 ? 'Multiple roles' : group.roles[0],
        detail: group.roles.join(', '),
        roles: group.roles
      }),
      getAgentSkillSummary: () => ({ count: 0, names: [] }),
      getEffectiveWorkspaceMCPServerNames: () => [],
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: true, label: 'Model not set' })
    },
    applyTaskTagFilter: tasks => tasks || [],
    taskFilterActiveTags: () => []
  });

  const html = commandView.renderGarrison();

  assert.equal(commandView.selectedAgentKey, 'atlas');
  assert.match(html, /data-cmd-select-agent="Atlas"/);
  assert.match(html, /data-cmd-select-agent="Builder"/);
  assert.match(html, /aria-label="2 instances">2×/);
  assert.match(html, /ws-cmd-agent-stage idle/);
  assert.match(html, /role="tab"/);
  assert.doesNotMatch(html, /ws-cmd-unit/);
});

test('persisted command-deck selection wins when the agent still exists and falls back after removal', () => {
  const originalLocalStorage = globalThis.localStorage;
  const saved = new Map([['ori-workspace-command-agent:workspace-1', 'builder']]);
  globalThis.localStorage = {
    getItem: key => saved.get(key) || null,
    setItem: (key, value) => saved.set(key, value)
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    selectedAgentKey: '',
    agentSelectionInitialized: false,
    page: {
      workspaceId: 'workspace-1',
      isWorkspaceEntryAgent: name => name === 'Atlas'
    }
  });
  const atlas = { key: 'atlas', name: 'Atlas' };
  const builder = { key: 'builder', name: 'Builder' };

  try {
    assert.equal(commandView.reconcileAgentSelection([atlas, builder]), 'builder');
    assert.equal(commandView.reconcileAgentSelection([atlas]), 'atlas');
    assert.equal(saved.get('ori-workspace-command-agent:workspace-1'), 'atlas');
  } finally {
    globalThis.localStorage = originalLocalStorage;
  }
});

// Command view receives its resolved face from WorkspaceDetailPage: generated
// agents get the Map stick figure and explicit appearances keep AgentAvatar.
// The status tone stays on the frame and hostile names cannot inject markup.
test('the agent face carries the status tone and does not inject agent markup', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  commandView.page = {}; // no shared renderer available in this harness
  const agent = { key: '<img src=x>', name: '<img src=x>', tone: 'working' };
  const first = commandView.agentCharacterHTML(agent, 'stage');
  const second = commandView.agentCharacterHTML(agent, 'stage');

  assert.equal(first, second);
  assert.match(first, /ws-cmd-character is-stage working/);
  assert.doesNotMatch(first, /<img/);
});

test('the agent face delegates to the workspace detail identity resolver when present', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  const seen = [];
  commandView.page = {
    getAgentAvatarPresentation(name) {
      seen.push(name);
      return {
        markup: className =>
          `<span class="ws-map-av ${className}" data-workspace-portrait="1"></span>`,
        initials: 'AT'
      };
    }
  };

  const html = commandView.agentCharacterHTML(
    { key: 'atlas', name: 'Atlas', tone: 'idle' },
    'roster'
  );

  assert.deepEqual([...seen], ['Atlas']);
  assert.match(html, /data-workspace-portrait="1"/);
  // The frame classes are still applied, so geometry and tone survive.
  assert.match(html, /ws-cmd-character is-roster idle/);
});

test('Workspace Details CSS sizes generated portraits for roster, stage, modal, and themes', () => {
  const css = readFileSync(new URL('../../css/workspace-command.css', import.meta.url), 'utf8');
  const template = readFileSync(
    new URL('../../../templates/pages/workspace-detail.tmpl', import.meta.url),
    'utf8'
  );

  assert.match(
    css,
    /\.ws-cmd-character\.is-roster\.ws-map-av\s*\{[^}]*width:\s*46px[^}]*height:\s*46px/s
  );
  assert.match(css, /\.ws-cmd-character\.is-stage\.ws-map-av\s*\{[^}]*height:\s*auto/s);
  // The name is printed beside every one of these faces, so the figure draws
  // no second, cut-off copy of it (workspace-first-run-polish 2.0).
  assert.match(
    css,
    /\.ws-cmd-character\.ws-map-av \.ws-map-av-label,\s*\.ws-cmd-mrow-av\.ws-map-av \.ws-map-av-label\s*\{\s*display:\s*none;\s*\}/
  );
  assert.doesNotMatch(css, /\.ws-cmd-character\.is-(stage|roster)\.ws-map-av \.ws-map-av-label/);
  // A long Team status wraps in its own column rather than squeezing the name
  // to one letter per line (seen while a hired manager's look runs).
  assert.match(
    css,
    /\.ws-cmd-team-agent > span:nth-child\(3\)\s*\{[^}]*max-width:\s*45%[^}]*white-space:\s*normal/s
  );
  assert.match(css, /\.ws-cmd-mrow-av\.ws-map-av\s*\{[^}]*min-width:\s*34px/s);
  assert.match(css, /\[data-bs-theme="light"\] \.ws-cmd\s*\{[^}]*--ws-portrait-label-bg:/s);
  assert.match(css, /@media \(max-width:\s*640px\)/);
  assert.match(
    css,
    /@media \(max-width:\s*900px\)\s*\{[\s\S]*?\.ws-cmd-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/
  );
  assert.match(template, /\.workspace-detail-agent-avatar\.ws-map-av\s*\{[^}]*width:\s*44px/s);
});

test('recent activity uses attributable persisted timestamps and orders newest first', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      tasks: [
        {
          id: 'old',
          to: 'Atlas',
          description: 'Old task',
          status: 'pending',
          updated_at: '2026-07-01T10:00:00Z'
        },
        {
          id: 'new',
          to: 'Atlas',
          description: 'New task',
          status: 'completed',
          updated_at: '2026-07-03T10:00:00Z'
        },
        { id: 'invalid', to: 'Atlas', description: 'Invalid task', updated_at: 'not-a-date' },
        {
          id: 'other',
          to: 'Builder',
          description: 'Other task',
          updated_at: '2026-07-04T10:00:00Z'
        }
      ],
      sessions: [
        {
          id: 'session-1',
          agent_name: 'Atlas',
          title: 'Planning session',
          created_at: '2026-07-02T10:00:00Z'
        }
      ]
    }
  });

  const items = commandView.recentActivityItems({ key: 'atlas', tasks: [] });

  assert.deepEqual(
    items.map(item => item.id),
    ['new', 'session-1', 'old']
  );
  assert.deepEqual(
    items.map(item => item.kind),
    ['Ticket', 'Session', 'Ticket']
  );
});

test('effective prompt hydration is Loadout-only and retries with force', async () => {
  const calls = [];
  const group = { key: 'atlas', name: 'Atlas', isWorkspaceAgent: true, tasks: [] };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    active: true,
    activeAgentTab: 'overview',
    selectedAgentKey: 'atlas',
    agentPromptLoadingKey: '',
    page: {
      buildAgentGroups: () => [group],
      ensureAgentPromptData: async (name, options) => {
        calls.push([name, options]);
        return { effective_prompt: 'Prompt' };
      },
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
      getAgentSkillSummary: () => ({ count: 0, names: [] }),
      getEffectiveWorkspaceMCPServerNames: () => [],
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: true })
    },
    render() {}
  });

  commandView.hydrateActiveAgentPrompt();
  assert.deepEqual(calls, []);

  commandView.activeAgentTab = 'loadout';
  commandView.hydrateActiveAgentPrompt({ force: true });
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.deepEqual(calls, [['Atlas', { force: true }]]);
});

test('agent tabs support arrow, Home, and End keyboard navigation', () => {
  const calls = [];
  const tabs = ['overview', 'tasks', 'loadout', 'recent'].map(key => ({
    key,
    closest: selector => (selector === '[data-cmd-agent-tab]' ? null : null),
    getAttribute: name => (name === 'data-cmd-agent-tab' ? key : '')
  }));
  tabs.forEach(tab => {
    tab.closest = selector => (selector === '[data-cmd-agent-tab]' ? tab : null);
  });
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector: selector =>
        selector === '.ws-cmd-agent-tabs' ? { querySelectorAll: () => tabs } : null
    },
    setActiveAgentTab(key) {
      calls.push(key);
    }
  });
  const event = (key, target) => ({
    key,
    target,
    preventDefault() {
      calls.push('prevented');
    }
  });

  commandView.handleAgentTabKeydown(event('ArrowRight', tabs[0]));
  commandView.handleAgentTabKeydown(event('Home', tabs[2]));
  commandView.handleAgentTabKeydown(event('End', tabs[1]));

  assert.deepEqual(calls, ['prevented', 'tasks', 'prevented', 'overview', 'prevented', 'recent']);
});

test('retireLegacyViewPreference clears the stored pref and strips ?view= deep links', () => {
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const removed = [];
  const replaceStateCalls = [];
  try {
    globalThis.localStorage = {
      removeItem(key) {
        removed.push(key);
      }
    };
    globalThis.window = {
      location: { search: '?view=detailed&tab=notes', pathname: '/workspaces/abc' },
      history: {
        replaceState(state, title, url) {
          replaceStateCalls.push(url);
        }
      }
    };

    const commandView = Object.create(WorkspaceCommandView.prototype);
    commandView.retireLegacyViewPreference();

    assert.deepEqual(removed, ['oriWorkspaceDetailView']);
    assert.deepEqual(replaceStateCalls, ['/workspaces/abc?tab=notes']);

    // No ?view= param → URL untouched.
    globalThis.window.location.search = '?tab=notes';
    commandView.retireLegacyViewPreference();
    assert.deepEqual(replaceStateCalls, ['/workspaces/abc?tab=notes']);
  } finally {
    globalThis.window = originalWindow;
    globalThis.localStorage = originalLocalStorage;
  }
});

test('setup always activates Command view', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const originalLocalStorage = globalThis.localStorage;
  const container = {
    hidden: true,
    innerHTML: '',
    querySelector() {
      return null;
    },
    appendChild() {}
  };

  try {
    globalThis.document = {
      getElementById(id) {
        if (id === 'workspaceCommandView') return container;
        return null;
      },
      addEventListener() {}
    };
    globalThis.window = {
      location: { search: '', pathname: '/workspaces/abc' },
      history: {
        replaceState() {
          throw new Error('must not rewrite a clean URL');
        }
      }
    };
    globalThis.localStorage = { removeItem() {} };

    const commandView = new WorkspaceCommandView({
      workspace: { name: 'Default Command', mcp_bindings: [], skill_bindings: [] },
      tasks: [],
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      buildAgentGroups: () => []
    });

    assert.equal(commandView.active, true);
    assert.equal(container.hidden, false);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
    globalThis.localStorage = originalLocalStorage;
  }
});

test('command view mode preference defaults to details and persists map globally', () => {
  const originalLocalStorage = globalThis.localStorage;
  const store = new Map();
  try {
    globalThis.localStorage = {
      getItem(key) {
        return store.has(key) ? store.get(key) : null;
      },
      setItem(key, value) {
        store.set(key, String(value));
      }
    };
    const commandView = Object.create(WorkspaceCommandView.prototype);

    assert.equal(commandView.readCommandViewModePreference(), 'details');
    commandView.persistCommandViewMode('map');
    assert.equal(store.get('oriWorkspaceCommandViewMode'), 'map');
    assert.equal(commandView.readCommandViewModePreference(), 'map');

    commandView.persistCommandViewMode('bad-value');
    assert.equal(commandView.readCommandViewModePreference(), 'details');
  } finally {
    globalThis.localStorage = originalLocalStorage;
  }
});

test('Operations Map keeps its dark base and uses crisp light surfaces', () => {
  const css = readFileSync(new URL('../../css/workspace-command.css', import.meta.url), 'utf8');
  const baseRule = css.match(/(?:^|\n)\.ws-cmd-opmap\s*\{([\s\S]*?)\n\}/);
  const lightRule = css.match(/\[data-bs-theme="light"\] \.ws-cmd-opmap\s*\{([\s\S]*?)\n\}/);
  const lightAgentRule = css.match(
    /\[data-bs-theme="light"\] \.ws-cmd-opmap \.ws-cmd-map-agent\s*\{([\s\S]*?)\n\}/
  );
  const landmarkRule = css.match(/(?:^|\n)\.ws-cmd-map-hq-station\s*\{([\s\S]*?)\n\}/);
  const lightBeltRule = css.match(/\[data-bs-theme="light"\] \.ws-cmd-map-belt\s*\{([\s\S]*?)\n\}/);
  const agentFieldRule = css.match(/(?:^|\n)\.ws-cmd-map-agent-field\s*\{([\s\S]*?)\n\}/);
  const controls = readFileSync(new URL('../../css/components.css', import.meta.url), 'utf8');
  const sharedViewControl = controls.match(/\.btn,[\s\S]*?\.ws-cmd-view-btn\s*\{([\s\S]*?)\n\}/);

  assert.ok(baseRule, 'the base Operations Map rule must remain present');
  assert.ok(lightRule, 'light mode must override the Operations Map directly');
  assert.ok(lightAgentRule, 'light mode must give agent cards a dedicated surface');
  assert.ok(landmarkRule, 'stations have their own map target');
  assert.ok(lightBeltRule, 'light mode must give the tool belt a dedicated surface');
  assert.ok(agentFieldRule, 'the Operations Map must define its specialist field');
  assert.ok(sharedViewControl, 'workspace destinations must use the shared control surface');
  assert.match(
    baseRule[1],
    /linear-gradient\(180deg, var\(--ws-panel\), #0c0d11 78%\)/,
    'dark mode keeps its original near-black endpoint'
  );
  assert.match(
    baseRule[1],
    /background-size:\s*auto,\s*auto,\s*42px 42px,\s*42px 42px,\s*auto;/s,
    'the five background layers keep their sizing contract'
  );
  assert.match(lightRule[1], /background-image:/);
  assert.equal(
    (lightRule[1].match(/(?:radial|linear)-gradient\(/g) || []).length,
    5,
    'light mode keeps all five background layers'
  );
  assert.match(
    lightRule[1],
    /linear-gradient\(180deg, var\(--ws-panel-2\), var\(--ws-panel-deep\) 78%\)/,
    'light mode runs from the raised panel to the existing deep-panel token'
  );
  assert.doesNotMatch(
    lightRule[1],
    /(^|\n)\s*background:/,
    'background-image must not reset the inherited background sizes'
  );
  assert.doesNotMatch(lightAgentRule[1], /rgba\(0, 0, 0/, 'agent cards avoid dark scrims');
  assert.match(landmarkRule[1], /background: transparent/, 'no card behind a building');
  assert.match(
    agentFieldRule[1],
    /grid-template-columns: repeat\(auto-fit, minmax\(142px, 176px\)\);/,
    'specialist cards stay bounded and clear of the default HQ station lane'
  );
  assert.match(
    css,
    /@media \(max-width: 767px\)[\s\S]*?\.ws-cmd-map-agent-field\s*\{[\s\S]*?grid-template-columns: repeat\(auto-fit, minmax\(132px, 176px\)\);/,
    'specialist cards remain bounded at the narrow breakpoint'
  );
  assert.match(
    sharedViewControl[1],
    /--bs-btn-bg: var\(--bg-primary\);/,
    'destination controls use the opaque theme surface'
  );
  assert.match(
    sharedViewControl[1],
    /--bs-btn-color: var\(--text-primary\);/,
    'inactive destinations keep theme-paired readable ink'
  );
  assert.match(sharedViewControl[1], /background: var\(--bs-btn-bg\);/);
  assert.match(sharedViewControl[1], /color: var\(--bs-btn-color\);/);
  assert.doesNotMatch(
    css,
    /\[data-bs-theme="light"\] \.ws-cmd-view-btn\s*\{/,
    'feature CSS must not replace the canonical control palette'
  );
  assert.match(
    css,
    /\[data-bs-theme="light"\] \.ws-cmd-opmap \.ws-cmd-map-agent-copy strong\s*\{\s*color: var\(--ws-ink-heading\);/,
    'agent names use dark heading ink on the light cards'
  );
  assert.match(
    css,
    /\[data-bs-theme="light"\] \.ws-cmd-map-quest-composer\s*\{[\s\S]*?--ws-ink-dim: #c5cbd2;/,
    'the dark quest composer restores readable local ink in light mode'
  );
  assert.match(
    lightBeltRule[1],
    /linear-gradient\(180deg, rgba\(255, 255, 255, 0\.97\), rgba\(236, 239, 242, 0\.97\)\)/,
    'the light tool belt uses a neutral raised surface'
  );
  assert.match(
    css,
    /\[data-bs-theme="light"\] \.ws-cmd-map-belt-btn::after\s*\{[\s\S]*?color: #f3f5f7;/,
    'the dark tooltips keep readable local ink'
  );
  assert.match(
    css,
    /\[data-bs-theme="light"\] \.ws-cmd-map-quest-fab\s*\{[\s\S]*?color: var\(--ws-on-accent\);/,
    'the primary map action uses on-accent text'
  );
});

test('Operations Map agent status prioritizes attention states before working', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  const agent = {
    status: { key: 'idle', label: 'Idle', detail: 'No active tasks' },
    tasks: [
      { id: 'task-1', status: 'in_progress' },
      { id: 'task-2', status: 'blocked' }
    ]
  };

  assert.equal(commandView.mapAgentStatus(agent).key, 'blocked');

  agent.tasks = [
    { id: 'task-1', status: 'in_progress' },
    { id: 'task-2', status: 'waiting_for_choice' }
  ];
  assert.equal(commandView.mapAgentStatus(agent).key, 'needs-input');

  agent.tasks = [{ id: 'task-1', status: 'in_progress' }];
  assert.equal(commandView.mapAgentStatus(agent).key, 'working');

  agent.tasks = [{ id: 'task-1', status: 'pending' }];
  assert.equal(commandView.mapAgentStatus(agent).key, 'waiting');
});

test('Operations Map inventory derives counts from existing page data', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      notes: [{ id: 'n1', title: 'Note' }],
      schedules: [{ id: 'sch1', name: 'Daily' }],
      sessions: [{ id: 's1', title: 'Session' }],
      directories: [{ id: 'd1', name: 'Project', path: '/tmp/project' }],
      files: [{ id: 'f1', title: 'Brief.md' }]
    },
    activeSystemTab: 'memory'
  });

  const counts = Object.fromEntries(
    commandView.mapInventoryGroups().map(group => [group.key, group.count])
  );

  assert.equal(counts.notes, 1);
  assert.equal(counts.schedules, 1);
  assert.equal(counts.sessions, 1);
  assert.equal(counts.folders, 1);
  assert.equal(counts.files, 1);
  // Triggers, Capabilities (Memory is a station).
  assert.equal(counts.systems, 2);
});

// The Plans page stays routable for the plans a workspace already has, but the
// header no longer offers it: a workspace with no Plans has no Plans
// destination, and the only item of the old "More views" menu was Plans, so the
// menu is gone with it. Existing plans are reached from Tickets.
test('the workspace view switch offers no Plans link and no empty More views menu', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    viewMode: 'details',
    page: {
      workspaceId: 'workspace-uuid',
      workspaceSlug: 'marketing-site',
      notes: [],
      schedules: [],
      sessions: []
    }
  });

  const switcher = commandView.commandViewSwitchHTML();
  assert.doesNotMatch(switcher, /\/plans|>Plans</);
  assert.doesNotMatch(switcher, /More views|data-cmd-disclosure|<details/);
  // The workspace's own views are untouched.
  for (const mode of ['details', 'map', 'tickets'])
    assert.match(switcher, new RegExp(`data-cmd-view-mode="${mode}"`));
});

const DASHBOARD_SURFACE_KEY = 'user:ori.dashboard:dashboard:main';

// catalogLoaded defaults to true: these tests are about steady state, after the
// surface catalog has answered. The loading window has its own test below.
function withSurfaceHost(surfaces, body, catalogLoaded = true) {
  const originalWindow = globalThis.window;
  globalThis.window = { WorkspaceSurfaceHost: { surfaces, catalogLoaded } };
  try {
    return body();
  } finally {
    globalThis.window = originalWindow;
  }
}

function dashboardCommandView(extra = {}) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    viewMode: 'details',
    page: { workspaceId: 'workspace-uuid', workspaceSlug: 'marketing-site' },
    ...extra
  });
  return commandView;
}

// FR4/FR23: a workspace without a dashboard file must look exactly as it did
// before this feature existed — no tab, no reachable mode.
test('the Dashboard tab appears only when the workspace has a dashboard', () => {
  const commandView = dashboardCommandView();

  withSurfaceHost([], () => {
    assert.equal(commandView.hasCustomDashboard(), false);
    assert.ok(!commandView.commandViewSwitchHTML().includes('data-cmd-view-mode="dashboard"'));
  });

  withSurfaceHost([{ key: DASHBOARD_SURFACE_KEY, available: true }], () => {
    assert.equal(commandView.hasCustomDashboard(), true);
    const switcher = commandView.commandViewSwitchHTML();
    assert.match(switcher, /data-cmd-view-mode="dashboard"/);
    assert.match(switcher, />Dashboard</);
  });

  // FR26: a dashboard the server refused still gets a tab. The user put a file
  // in the folder; hiding the tab would leave them no way to learn what is
  // wrong with it.
  withSurfaceHost([{ key: DASHBOARD_SURFACE_KEY, available: false }], () => {
    assert.equal(commandView.hasCustomDashboard(), true);
    assert.match(commandView.commandViewSwitchHTML(), /data-cmd-view-mode="dashboard"/);
  });
});

// A stored preference or a shared ?mode=dashboard link must not strand the user
// on an empty view after the dashboard file is deleted.
test('the dashboard view mode falls back to details without a dashboard', () => {
  const commandView = dashboardCommandView();

  withSurfaceHost([], () => {
    assert.equal(commandView.normalizeCommandViewMode('dashboard'), 'details');
  });
  withSurfaceHost([{ key: DASHBOARD_SURFACE_KEY, available: true }], () => {
    assert.equal(commandView.normalizeCommandViewMode('dashboard'), 'dashboard');
  });
  // Unrelated modes are unaffected either way.
  withSurfaceHost([], () => {
    assert.equal(commandView.normalizeCommandViewMode('map'), 'map');
    assert.equal(commandView.normalizeCommandViewMode('tickets'), 'tickets');
    assert.equal(commandView.normalizeCommandViewMode('nonsense'), 'details');
  });
});

// Regression: a ?mode=dashboard link is resolved during boot, before the first
// surface-catalog response arrives. Deciding availability then dropped every
// deep link, because an unloaded catalog is indistinguishable from an empty one.
test('a dashboard deep link survives until the surface catalog answers', () => {
  const commandView = dashboardCommandView();

  // Catalog still loading: hold the mode rather than guessing it away.
  withSurfaceHost(
    [],
    () => {
      assert.equal(commandView.surfaceCatalogLoaded(), false);
      assert.equal(commandView.normalizeCommandViewMode('dashboard'), 'dashboard');
      // The tab stays strict while loading, so no Dashboard tab flashes onto a
      // workspace that turns out not to have one.
      assert.ok(!commandView.commandViewSwitchHTML().includes('data-cmd-view-mode="dashboard"'));
    },
    false
  );

  // Catalog answered, dashboard present: the mode resolves.
  withSurfaceHost([{ key: DASHBOARD_SURFACE_KEY, available: true }], () => {
    assert.equal(commandView.normalizeCommandViewMode('dashboard'), 'dashboard');
  });

  // Catalog answered, no dashboard: settle falls back and stops.
  const settling = dashboardCommandView({
    viewMode: 'dashboard',
    persisted: [],
    persistCommandViewMode(mode) {
      this.persisted.push(mode);
    },
    syncURLState() {}
  });
  withSurfaceHost([], () => {
    settling.settleDashboardViewMode();
    assert.equal(settling.viewMode, 'details');
    assert.deepEqual(settling.persisted, ['details']);
  });
});

// FR24: the dashboard frame lives outside the container render() rebuilds, so
// the dashboard mode must contribute nothing to that container's innerHTML. A
// plugin dashboard tab lives in the same region, so it renders nothing either.
test('the dashboard mode renders no body inside the rebuilt command container', () => {
  const commandView = dashboardCommandView({ viewMode: 'dashboard' });
  const source = readFileSync(new URL('./workspace-command.js', import.meta.url), 'utf8');
  assert.match(
    source,
    /\['tickets', 'files', 'dashboard'\]\.includes\(this\.viewMode\) \|\|\s*isPluginDashboardMode\(this\.viewMode\)\s*\?\s*''/,
    'the dashboard modes must render an empty body like Tickets'
  );
  assert.equal(commandView.viewMode, 'dashboard');
});

// FR26/FR27: a refused dashboard shows the host's explanation — which names the
// file — instead of mounting a frame, and never leaves a stale frame behind.
test('a refused dashboard renders the reason instead of a frame', () => {
  const unmounted = [];
  const mounted = [];
  const statusNode = { textContent: '', hidden: true };
  const containerNode = {
    cleared: 0,
    replaceChildren() {
      this.cleared += 1;
    }
  };
  const surfaceNode = {
    hidden: true,
    style: {},
    querySelector(selector) {
      if (selector === '[data-cmd-dashboard-status]') return statusNode;
      if (selector === '[data-cmd-dashboard-host]') return containerNode;
      return null;
    }
  };

  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = {
    getElementById: id => (id === 'workspace-detail-dashboard-surface' ? surfaceNode : null)
  };
  globalThis.window = {
    WorkspaceSurfaceHost: {
      catalogLoaded: true,
      surfaces: [
        {
          key: DASHBOARD_SURFACE_KEY,
          available: false,
          description: 'Ori could not open /ws/.ori/dashboard/index.html. It is empty.'
        }
      ],
      mountInline: key => {
        mounted.push(key);
        return Promise.resolve(true);
      },
      unmountInline: () => {
        unmounted.push(true);
        return Promise.resolve(true);
      }
    }
  };

  try {
    const commandView = dashboardCommandView({ viewMode: 'dashboard' });
    commandView.syncDashboardView();

    assert.equal(surfaceNode.hidden, false, 'the dashboard view was not shown');
    assert.equal(statusNode.hidden, false, 'no explanation was rendered');
    assert.match(statusNode.textContent, /\/ws\/\.ori\/dashboard\/index\.html/);
    assert.match(statusNode.textContent, /empty/);
    assert.deepEqual(mounted, [], 'a refused dashboard was mounted anyway');
    assert.deepEqual(unmounted, [true], 'a previously mounted frame was left behind');
    assert.equal(containerNode.cleared, 1);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

// FR26: a failing dashboard must not take the other view modes down with it.
test('the other view modes are untouched by a failing dashboard', () => {
  const originalDocument = globalThis.document;
  globalThis.document = { getElementById: () => null };
  try {
    withSurfaceHost([{ key: DASHBOARD_SURFACE_KEY, available: false }], () => {
      const commandView = dashboardCommandView({ viewMode: 'details' });
      // syncDashboardView runs on every render, including in Details.
      commandView.syncDashboardView();
      const switcher = commandView.commandViewSwitchHTML();
      for (const mode of ['details', 'map', 'tickets']) {
        assert.match(switcher, new RegExp(`data-cmd-view-mode="${mode}"`));
      }
      assert.equal(commandView.normalizeCommandViewMode('map'), 'map');
      assert.equal(commandView.normalizeCommandViewMode('tickets'), 'tickets');
    });
  } finally {
    globalThis.document = originalDocument;
  }
});

// PRD open question 4: the dashboard view is linkable.
test('the dashboard view mode is carried in the URL', () => {
  assert.deepEqual(
    dashboardCommandView({
      viewMode: 'dashboard',
      taskDrawerOpen: false,
      backlogDrawerOpen: false,
      statModalSection: '',
      selectedAgentKey: '',
      taskDrawerSelectedId: '',
      trackedRunTaskId: ''
    }).currentURLState().mode,
    'dashboard'
  );
  assert.equal(dashboardCommandView({ viewMode: 'map' }).currentURLState().mode, 'map');
  assert.equal(dashboardCommandView({ viewMode: 'details' }).currentURLState().mode, null);
  assert.equal(dashboardCommandView({ viewMode: 'tickets' }).currentURLState().mode, null);
});

test('full task links use the slug while their return target preserves route state', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: { workspaceId: 'workspace-uuid', workspaceSlug: 'marketing-site' },
    currentURLState: () => ({ panel: 'backlog' })
  });

  const href = commandView.taskHrefWithReturn('task/1');
  assert.match(href, /^\/workspaces\/marketing-site\/task\/task%2F1\?return=/);
  assert.match(decodeURIComponent(href), /\/workspaces\/marketing-site\?panel=backlog/);
  assert.doesNotMatch(href, /workspace-uuid/);
});

test('Operations Map controls expose accessible pressed and dialog state', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    viewMode: 'map',
    page: { notes: [], schedules: [], sessions: [], directories: [], files: [] },
    activeMapWindow: 'inventory',
    mapInventorySection: 'notes',
    activeSystemTab: 'memory'
  });

  const switcher = commandView.commandViewSwitchHTML();
  assert.match(switcher, /<nav class="ws-cmd-view-switch" aria-label="Workspace views"/);
  assert.match(switcher, /data-cmd-view-mode="map" aria-pressed="true"/);

  const tray = commandView.renderMapToolTray();
  assert.match(tray, /data-cmd-add-files aria-haspopup="dialog"/);
  assert.doesNotMatch(tray, /Resources/);
  assert.doesNotMatch(tray, /data-cmd-map-window=/);

  const windowHTML = commandView.renderMapWindow(null);
  assert.match(windowHTML, /role="dialog" aria-modal="true" aria-label="Inventory"/);
  assert.match(windowHTML, /ws-cmd-map-inventory-grid/);
  assert.match(windowHTML, /ws-cmd-map-inventory-slot is-empty/);
  assert.match(windowHTML, /ws-cmd-map-slot-type">Note/);
  assert.match(windowHTML, /Open Slot/);
});

// The g6a demo: an upload from the Files tab's own "Add files" was listed but
// not selected, unlike "View in Files" from the Map.
test('a file added from the Files tab is selected there; from elsewhere it is only listed', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  let listener = null;
  view.page = {
    onFilesAdded: fn => {
      listener = fn;
      return () => {};
    },
    onNotesLoaded: () => () => {}
  };
  const calls = [];
  view.filesView = { refreshStored: path => calls.push(path) };
  view.viewMode = 'files';
  view.filesDoors();
  listener({ added: 1, total: 1, paths: ['abc_take.wav'] });
  view.viewMode = 'map';
  listener({ added: 1, total: 1, paths: ['abc_other.wav'] });
  listener({ added: 0, total: 1, paths: [] });
  assert.deepEqual(calls, ['abc_take.wav', '']);
});

// FR-17: "View in Files" lands where the added files are, already open.
test('the Add toast’s View in Files opens Files with Stored in Ori shown', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  const calls = [];
  view.setCommandViewMode = mode => {
    calls.push(['mode', mode]);
    view.filesView = { refreshStored: () => calls.push(['stored']) };
  };
  const toasts = [];
  const previous = globalThis.window;
  globalThis.window = { Toast: { success: (message, options) => toasts.push([message, options]) } };
  try {
    view.announceAdded('Added 2 files.', { viewFiles: true });
    const [[message, options]] = toasts;
    assert.equal(message, 'Added 2 files.');
    assert.equal(options.action.label, 'View in Files');
    options.action.onClick();
    assert.deepEqual(calls, [['mode', 'files'], ['stored']]);
    toasts.length = 0;
    view.announceAdded('Linked Demos.');
    assert.equal(toasts[0][1].action, undefined);
  } finally {
    globalThis.window = previous;
  }
});

test('Operations Map agent command menu delegates to existing workspace flows', () => {
  const mapRoot = makeListenerRoot();
  const calls = [];
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container: {
      querySelector(selector) {
        return selector === '.ws-cmd-map-shell' ? mapRoot : null;
      }
    },
    page: {
      showAddTaskModalForAgent(encodedName) {
        calls.push(['add-task', encodedName]);
      },
      createNewSessionForAgent(encodedName) {
        calls.push(['new-session', encodedName]);
      },
      openSession(id) {
        calls.push(['open-session', id]);
      },
      openTask(id) {
        calls.push(['open-task', id]);
      },
      openAgentModelModal(encodedName) {
        calls.push(['edit-model', encodedName]);
      }
    },
    selectAgent(encodedName, options) {
      calls.push(['select-agent', encodedName, options.focus]);
    },
    setCommandViewMode(mode, options) {
      calls.push(['view-mode', mode, options.focus]);
    },
    setActiveAgentTab(tab) {
      calls.push(['agent-tab', tab]);
    }
  });

  commandView.bindOperationsMap();

  mapRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-edit-model': 'Researcher' })
  });
  mapRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-add-task': 'Researcher' })
  });
  mapRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-map-new-session': 'Researcher' })
  });
  mapRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-open-session': 'session-1' })
  });
  mapRoot.listener({
    target: makeAttributeClickTarget({ 'data-cmd-open-task': 'task-1' })
  });
  mapRoot.listener({
    target: makeAttributeClickTarget({
      'data-cmd-map-agent-tab': 'loadout',
      'data-cmd-agent-name': 'Researcher'
    })
  });

  assert.deepEqual(calls, [
    ['edit-model', 'Researcher'],
    ['add-task', 'Researcher'],
    ['new-session', 'Researcher'],
    ['open-session', 'session-1'],
    ['open-task', 'task-1'],
    ['select-agent', 'Researcher', false],
    ['view-mode', 'details', false],
    ['agent-tab', 'loadout']
  ]);
});

test('Operations Map renders units first and keeps support panels hidden by default', () => {
  const originalLocalStorage = globalThis.localStorage;
  try {
    globalThis.localStorage = { getItem: () => null, setItem() {} };
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, {
      page: {
        workspace: { id: 'ws-1', name: 'Research', mcp_bindings: [], skill_bindings: [] },
        buildAgentGroups() {
          return [
            {
              key: 'researcher',
              name: 'Researcher',
              isWorkspaceAgent: true,
              instanceCount: 1,
              roles: ['Agent'],
              tasks: [
                {
                  id: 'task-1',
                  status: 'in_progress',
                  description: 'Collect sources'
                }
              ]
            }
          ];
        },
        getAgentRosterStatus() {
          return { key: 'working', label: 'Working', detail: 'Task in progress' };
        },
        isWorkspaceEntryAgent(name) {
          return name === 'Researcher';
        },
        getAgentSkillSummary() {
          return { count: 1, names: ['workspace-planning'] };
        },
        getEffectiveWorkspaceMCPServerNames() {
          return ['filesystem'];
        },
        getAgentWorkspaceSkillLoadout() {
          return [{ bindingId: 'sk-1', name: 'workspace-planning', enabled: true, locked: false }];
        },
        getAgentWorkspaceMCPLoadout() {
          return [{ bindingId: 'mcp-1', name: 'filesystem', enabled: true, locked: false }];
        },
        getAgentProfile() {
          return {
            name: 'Researcher',
            role: 'orchestrator',
            source: 'workspace',
            provider: 'codex',
            model: 'gpt-5.3-codex'
          };
        },
        agentAllowsModelEditing(profile) {
          return profile?.source === 'workspace';
        },
        getAgentModelPresentation(profile) {
          return { model: profile.model, label: profile.model, empty: false };
        },
        tasks: [{ id: 'task-1', status: 'in_progress', description: 'Collect sources' }],
        sessions: [
          {
            id: 'session-1',
            title: 'Research chat',
            agent_name: 'Researcher',
            updated_at: '2026-07-09T12:00:00Z'
          }
        ]
      },
      selectedAgentKey: '',
      agentSelectionInitialized: true,
      activeMapWindow: '',
      mapInventorySection: '',
      activeSystemTab: 'memory'
    });

    const html = commandView.renderOperationsMap();

    assert.match(html, /ws-cmd-map-shell/);
    assert.match(html, /data-map-zone="agents"/);
    assert.match(html, /data-cmd-add-files/);
    assert.doesNotMatch(html, /ws-cmd-map-stations/);
    assert.doesNotMatch(html, /ws-cmd-map-station-node/);
    assert.match(html, /Researcher/);
    // The sole entry agent renders as the command node (group 5), not the small
    // entry star badge (which is reserved for a specialist card, never shown
    // here since there is no specialist in this fixture).
    assert.match(html, /is-command-node/);
    assert.match(html, /ws-cmd-map-command-role/);
    assert.match(html, /Commander/);
    assert.doesNotMatch(html, /data-map-zone="mission"/);
    assert.doesNotMatch(html, /data-map-zone="tasks"/);
    assert.doesNotMatch(html, /data-map-zone="tools"/);
    assert.doesNotMatch(html, /role="dialog"/);

    commandView.activeMapWindow = 'objectives';
    const windowHTML = commandView.renderOperationsMap();
    // 'objectives' is the panel KEY (unchanged, FR5a); its user-visible label
    // is now "Tickets" (group 8 terminology sweep, FR4).
    assert.match(windowHTML, /role="dialog" aria-modal="true" aria-label="Tickets"/);
    assert.match(windowHTML, /Collect sources/);

    commandView.activeMapWindow = 'inspector';
    const agentSheetHTML = commandView.renderOperationsMap();
    assert.match(agentSheetHTML, /Unit Sheet/);
    assert.equal((agentSheetHTML.match(/<span>Unit Sheet<\/span>/g) || []).length, 1);
    assert.doesNotMatch(agentSheetHTML, /<span>Class<\/span>/);
    assert.match(agentSheetHTML, /<span>Role<\/span><strong>Commander<\/strong>/);
    assert.match(agentSheetHTML, /data-cmd-edit-model="Researcher"/);
    assert.match(
      agentSheetHTML,
      /aria-label="Change model for Researcher\. Current model: gpt-5\.3-codex"/
    );
    assert.match(agentSheetHTML, /<strong translate="no">gpt-5\.3-codex<\/strong>/);
    assert.match(agentSheetHTML, /Toolbox/);
    assert.match(agentSheetHTML, /workspace-planning/);
    assert.match(agentSheetHTML, /filesystem/);
    assert.match(agentSheetHTML, /ws-cmd-rpg-stat-grid/);
    assert.match(agentSheetHTML, /Current ticket/);
    assert.match(agentSheetHTML, /Command Menu/);
    assert.match(agentSheetHTML, /<strong>Track<\/strong>/);
    assert.match(agentSheetHTML, /Continue Session/);
    assert.match(agentSheetHTML, /Open the Workshop/);
    // The user-facing register is Toolbox/Workshop everywhere (FR-168). The
    // "loadout" tab key survives underneath as an internal identifier.
    assert.doesNotMatch(agentSheetHTML, />Loadout</);
    assert.doesNotMatch(agentSheetHTML, /Configure Loadout/);
    assert.doesNotMatch(agentSheetHTML, /ws-cmd-rpg-loadout-model/);
    assert.doesNotMatch(agentSheetHTML, /ws-cmd-rpg-effects/);
    assert.doesNotMatch(agentSheetHTML, /In progress · In progress/);
  } finally {
    globalThis.localStorage = originalLocalStorage;
  }
});

test('the HQ map opens the existing Workshop for the selected instance, not the Overview tab', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  view.activeMapWindow = 'workshop';
  view.mapWindowOptions = () => [];
  view.isPersonalHQ = () => true;
  view.page = { workspace: { agent_instances: [{ name: 'Atlas', id: 'selected-hire' }] } };
  assert.match(
    view.renderMapWindow({ name: 'Atlas' }),
    /id="workspace-toolbox-panel"[^>]*data-agent-instance-id="selected-hire"/
  );
  assert.equal(view.renderMapWindow(null), '');
  view.isPersonalHQ = () => false;
  assert.equal(view.renderMapWindow({ name: 'Atlas' }), '');
});

function makeLoadoutView(overrides = {}) {
  const view = Object.create(WorkspaceCommandView.prototype);
  Object.assign(
    view,
    {
      loadoutAddOpen: '',
      loadoutAddAgent: '',
      loadoutAddOptions: [],
      loadoutAddLoading: false,
      loadoutAddRequestId: 0,
      loadoutAddPreviewRequestId: 0,
      loadoutAddPreview: WorkspaceCommandView.prototype.emptyLoadoutAddPreviewState(),
      pendingLoadoutAddFocus: '',
      loadoutBusyKey: '',
      loadoutError: '',
      renderCalls: 0,
      render() {
        this.renderCalls += 1;
      }
    },
    overrides
  );
  return view;
}

test('loadout editor shows assigned capabilities with explicit removal and keeps locked rows inspectable', () => {
  const view = makeLoadoutView({
    page: {
      getAgentWorkspaceSkillLoadout() {
        return [
          { bindingId: 'sk-1', name: 'planner', enabled: true, locked: false },
          { bindingId: 'sk-2', name: 'writer', enabled: false, locked: false }
        ];
      },
      getAgentWorkspaceMCPLoadout() {
        return [{ bindingId: 'fs', name: 'filesystem', enabled: true, locked: true }];
      }
    }
  });

  const html = view.renderLoadoutEditor({ name: 'Atlas', encodedName: 'Atlas' });
  assert.match(html, /data-cmd-capability-inspect="skill" data-cmd-loadout-binding="sk-1"/);
  assert.match(html, /data-cmd-loadout-remove="skill"[^>]*data-cmd-loadout-binding="sk-1"/);
  assert.match(html, /aria-label="Inspect skill planner for Atlas"/);
  assert.match(html, /aria-label="Remove skill planner from Atlas"/);
  assert.doesNotMatch(html, /writer/);
  assert.doesNotMatch(html, /role="switch"/);
  assert.match(html, /ws-cmd-loadout-row is-locked/);
  assert.match(html, /data-cmd-capability-inspect="mcp" data-cmd-loadout-binding="fs"/);
  assert.doesNotMatch(html, /data-cmd-loadout-remove="mcp"[^>]*data-cmd-loadout-binding="fs"/);
  assert.match(html, /MCP Servers/);
  assert.match(html, /data-cmd-loadout-add="skill"/);
  assert.match(html, /data-cmd-loadout-add="mcp"/);
  assert.match(html, /aria-haspopup="dialog"/);
});

test('Add Skill and Add Tool render a modal instead of expanding their loadout sections', () => {
  const view = makeLoadoutView({
    loadoutAddOpen: 'skill',
    loadoutAddAgent: 'Atlas',
    loadoutAddOptions: ['reviewer', 'summarizer'],
    page: {
      getAgentWorkspaceSkillLoadout: () => [],
      getAgentWorkspaceMCPLoadout: () => []
    }
  });

  const editorHTML = view.renderLoadoutEditor({ name: 'Atlas', encodedName: 'Atlas' });
  const skillHTML = view.loadoutAddModalHTML('Atlas');
  assert.doesNotMatch(editorHTML, /data-cmd-loadout-add-modal/);
  assert.match(skillHTML, /data-cmd-loadout-add-modal/);
  assert.match(skillHTML, /role="dialog" aria-modal="true"/);
  assert.match(skillHTML, /<h3 id="ws-cmd-loadout-add-title">Add Skill<\/h3>/);
  assert.match(skillHTML, /reviewer/);
  assert.match(skillHTML, /data-cmd-loadout-preview="skill"/);
  assert.doesNotMatch(skillHTML, /data-cmd-loadout-bind="skill"/);
  assert.match(skillHTML, /Choose a workspace skill to assign to <strong>Atlas<\/strong>/);

  view.loadoutAddOpen = 'mcp';
  view.loadoutAddOptions = ['calendar-server'];
  const toolHTML = view.loadoutAddModalHTML('Atlas');
  assert.match(toolHTML, /<h3 id="ws-cmd-loadout-add-title">Add Tool<\/h3>/);
  assert.match(toolHTML, /calendar-server/);
  assert.doesNotMatch(toolHTML, /<h3 id="ws-cmd-loadout-add-title">Add Skill<\/h3>/);
});

test('Add modal previews skill details before exposing the Add action', async () => {
  const calls = [];
  const view = makeLoadoutView({
    loadoutAddOpen: 'skill',
    loadoutAddAgent: 'Atlas',
    loadoutAddOptions: ['reviewer'],
    page: {
      async loadWorkspaceSkillDetails(agent, name, options) {
        calls.push([agent, name, options]);
        return {
          description: 'Reviews changes before delivery.',
          prompt: 'Inspect the diff.',
          source: 'agent',
          trusted: true
        };
      }
    }
  });

  await view.openLoadoutAddPreview('skill', 'Atlas', 'reviewer');

  assert.deepEqual(calls, [['Atlas', 'reviewer', { force: false }]]);
  assert.equal(view.loadoutAddPreview.status, 'loaded');
  const html = view.loadoutAddModalHTML('Atlas');
  assert.match(html, /Reviews changes before delivery/);
  assert.match(html, /Review this skill before assigning it to <strong>Atlas<\/strong>/);
  assert.match(html, /data-cmd-loadout-bind="skill"/);
  assert.match(html, />Add Skill<\/button>/);
  assert.match(html, /ws-cmd-loadout-preview-panel-overview/);

  view.setLoadoutAddPreviewTab('instructions');
  assert.match(view.loadoutAddModalHTML('Atlas'), /Inspect the diff/);
  view.closeLoadoutAddPreview();
  assert.equal(view.loadoutAddPreview.name, '');
  assert.equal(view.pendingLoadoutAddFocus, 'candidate:reviewer');
});

test('Add preview errors are retryable and keep Add disabled until details load', async () => {
  let attempts = 0;
  const view = makeLoadoutView({
    loadoutAddOpen: 'skill',
    loadoutAddAgent: 'Atlas',
    loadoutAddOptions: ['reviewer'],
    page: {
      async loadWorkspaceSkillDetails() {
        attempts += 1;
        if (attempts === 1) throw new Error('detail catalog offline');
        return { description: 'Retry loaded detail.' };
      }
    }
  });

  await view.openLoadoutAddPreview('skill', 'Atlas', 'reviewer');
  const failedHTML = view.loadoutAddModalHTML('Atlas');
  assert.match(failedHTML, /detail catalog offline/);
  assert.match(failedHTML, /data-cmd-loadout-preview-retry/);
  assert.match(failedHTML, /data-cmd-loadout-bind="skill"[^>]* disabled/);

  await view.retryLoadoutAddPreview();
  assert.equal(attempts, 2);
  assert.equal(view.loadoutAddPreview.status, 'loaded');
  assert.match(view.loadoutAddModalHTML('Atlas'), /Retry loaded detail/);
});

test('Add Tool preview stays passive and never offers to start an unbound server', async () => {
  const view = makeLoadoutView({
    loadoutAddOpen: 'mcp',
    loadoutAddAgent: 'Atlas',
    loadoutAddOptions: ['calendar-server'],
    page: {
      async loadWorkspaceMCPDetails(bindingId, name, options) {
        assert.equal(bindingId, '');
        assert.equal(name, 'calendar-server');
        assert.deepEqual(options, { force: false, start: false });
        return { server: name, status: 'stopped', transport: 'stdio', tools: [] };
      }
    }
  });

  await view.openLoadoutAddPreview('mcp', 'Atlas', 'calendar-server');

  const html = view.loadoutAddModalHTML('Atlas');
  assert.match(html, /passive details now/);
  assert.match(html, /data-cmd-loadout-bind="mcp"/);
  assert.doesNotMatch(html, /data-cmd-capability-start/);
});

test('skill capability inspector renders escaped details and restores the Command Menu on Back', () => {
  const view = makeLoadoutView({
    selectedAgentKey: 'atlas',
    capabilityInspector: {
      open: true,
      kind: 'skill',
      bindingId: 'sk-1',
      name: 'planner',
      agent: 'Atlas',
      encodedAgent: 'Atlas',
      activeTab: 'overview',
      status: 'loaded',
      assigned: true,
      locked: false,
      originKey: 'skill%3Ask-1%3AAtlas',
      data: {
        description: '<img src=x onerror=alert(1)> Planning',
        source: 'agent',
        path: '/tmp/<skill>',
        model: 'sonnet',
        prompt: '<script>unsafe()</script>\nDo the work',
        required_mcp_servers: ['filesystem'],
        allowed_tools: ['read_file'],
        disallowed_tools: ['delete_file'],
        has_scripts: true,
        trusted: false,
        validation_errors: ['Missing metadata <bad>']
      }
    }
  });

  const overview = view.renderCapabilityInspector({ key: 'atlas', name: 'Atlas' });
  assert.match(overview, /role="region"/);
  assert.doesNotMatch(overview, /role="dialog"/);
  assert.match(overview, /&lt;img src=x onerror=alert\(1\)&gt; Planning/);
  assert.match(overview, /Required MCP servers/);
  assert.match(overview, /Untrusted scripts/);
  assert.doesNotMatch(overview, /<img src=x/);

  view.capabilityInspector.activeTab = 'instructions';
  const instructions = view.renderCapabilityInspector({ key: 'atlas', name: 'Atlas' });
  assert.match(instructions, /&lt;script&gt;unsafe\(\)&lt;\/script&gt;/);
  assert.match(instructions, /Manage on the Skills page/);

  view.closeCapabilityInspector();
  assert.equal(view.capabilityInspector.open, false);
  assert.equal(view.pendingCapabilityInspectorFocus, 'origin:skill%3Ask-1%3AAtlas');
});

test('MCP capability inspector exposes safe config, schemas, docs, and explicit start only', () => {
  const originalWindow = globalThis.window;
  // A renderer and sanitizer the reply rules do not accept: a marked without
  // its own instances, and a sanitizer that returns a string. Docs then show
  // as escaped plain text, never as that renderer's output. The real rules
  // are exercised in tests/untrusted-markdown.spec.ts.
  globalThis.window = {
    marked: { parse: markdown => `<p>${markdown}</p><script>bad()</script>` },
    DOMPurify: { sanitize: html => html.replace(/<script>[\s\S]*?<\/script>/g, '') }
  };
  try {
    const view = makeLoadoutView({
      capabilityInspector: {
        open: true,
        kind: 'mcp',
        bindingId: 'mcp-1',
        name: 'notes',
        agent: 'Atlas',
        encodedAgent: 'Atlas',
        activeTab: 'overview',
        status: 'loaded',
        assigned: false,
        locked: false,
        data: {
          server: 'notes',
          status: 'stopped',
          command: 'npx',
          args: ['-y', '@ori/notes'],
          transport: 'stdio',
          env_keys: ['NOTES_TOKEN'],
          env: { NOTES_TOKEN: 'secret-value-must-not-render' },
          tools: [],
          server_info: { name: 'notes-server', version: '1.2.3' },
          workspace_binding: { source: 'workspace', alias: 'team_notes', scope: {} },
          readme: {
            markdown: '# Notes docs',
            source_url: 'https://example.com/notes'
          },
          instructions: 'Use **notes** safely.'
        }
      }
    });

    const overview = view.renderCapabilityInspector({ key: 'atlas', name: 'Atlas' });
    assert.match(overview, /Start server &amp; load tools/);
    assert.match(overview, /NOTES_TOKEN/);
    assert.doesNotMatch(overview, /secret-value-must-not-render/);
    assert.match(overview, /npx -y @ori\/notes/);

    view.capabilityInspector.activeTab = 'tools';
    view.capabilityInspector.data.status = 'running';
    view.capabilityInspector.data.tools = [
      {
        name: 'create_note',
        description: 'Create a note',
        inputSchema: {
          properties: {
            title: { type: 'string', description: 'Note title' },
            tags: { type: ['array', 'null'] }
          },
          required: ['title']
        }
      }
    ];
    const tools = view.renderCapabilityInspector({ key: 'atlas', name: 'Atlas' });
    assert.match(tools, /create_note/);
    assert.match(tools, /Required/);
    assert.match(tools, /Optional/);
    assert.doesNotMatch(tools, /data-cmd-capability-start/);

    view.capabilityInspector.activeTab = 'docs';
    const docs = view.renderCapabilityInspector({ key: 'atlas', name: 'Atlas' });
    assert.match(docs, /Notes docs/);
    assert.match(docs, /View source/);
    assert.doesNotMatch(docs, /<script>/);
    assert.match(docs, /<pre># Notes docs<\/pre>/);
    assert.match(docs, /<pre>Use \*\*notes\*\* safely\.<\/pre>/);
    assert.doesNotMatch(docs, /<p># Notes docs<\/p>/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('capability inspector ignores stale detail responses after a second row is selected', async () => {
  let resolveFirst;
  let resolveSecond;
  const first = new Promise(resolve => {
    resolveFirst = resolve;
  });
  const second = new Promise(resolve => {
    resolveSecond = resolve;
  });
  const view = makeLoadoutView({
    viewMode: 'map',
    activeMapWindow: 'inspector',
    selectedAgentKey: 'atlas',
    capabilityInspectorRequestId: 0,
    page: {
      loadWorkspaceSkillDetails(_agent, name) {
        return name === 'first' ? first : second;
      }
    }
  });
  const trigger = name => ({
    getAttribute(attribute) {
      return {
        'data-cmd-capability-inspect': 'skill',
        'data-cmd-loadout-binding': 'sk-' + name,
        'data-cmd-loadout-name': name,
        'data-cmd-loadout-agent': 'Atlas',
        'data-cmd-loadout-enabled': 'true',
        'data-cmd-loadout-locked': 'false',
        'data-cmd-capability-origin': 'origin-' + name
      }[attribute];
    }
  });

  const firstOpen = view.openCapabilityInspector(trigger('first'));
  const secondOpen = view.openCapabilityInspector(trigger('second'));
  resolveSecond({ name: 'second', description: 'Second detail' });
  await secondOpen;
  assert.equal(view.capabilityInspector.name, 'second');
  assert.equal(view.capabilityInspector.data.description, 'Second detail');

  resolveFirst({ name: 'first', description: 'Stale detail' });
  await firstOpen;
  assert.equal(view.capabilityInspector.name, 'second');
  assert.equal(view.capabilityInspector.data.description, 'Second detail');
});

test('capability inspector tabs support ArrowLeft, ArrowRight, Home, and End', () => {
  const view = makeLoadoutView({
    capabilityInspector: {
      ...WorkspaceCommandView.prototype.emptyCapabilityInspectorState(),
      open: true,
      kind: 'mcp',
      activeTab: 'overview'
    }
  });
  const tabs = ['overview', 'tools', 'docs'].map(name => ({
    getAttribute: attribute => (attribute === 'data-cmd-capability-tab' ? name : '')
  }));
  tabs.forEach(tab => {
    tab.closest = selector =>
      selector === '[role="tablist"]' ? { querySelectorAll: () => tabs } : null;
  });
  const event = key => ({
    key,
    target: { closest: () => tabs[1] },
    preventDefault() {}
  });

  view.handleCapabilityInspectorKeydown(event('ArrowRight'));
  assert.equal(view.capabilityInspector.activeTab, 'docs');
  view.handleCapabilityInspectorKeydown(event('ArrowLeft'));
  assert.equal(view.capabilityInspector.activeTab, 'overview');
  view.handleCapabilityInspectorKeydown(event('Home'));
  assert.equal(view.capabilityInspector.activeTab, 'overview');
  view.handleCapabilityInspectorKeydown(event('End'));
  assert.equal(view.capabilityInspector.activeTab, 'docs');
});

test('capability inspector renders retryable errors without removing its tabs or agent context', () => {
  const view = makeLoadoutView({
    capabilityInspector: {
      ...WorkspaceCommandView.prototype.emptyCapabilityInspectorState(),
      open: true,
      kind: 'skill',
      name: 'planner',
      agent: 'Atlas',
      encodedAgent: 'Atlas',
      activeTab: 'overview',
      status: 'error',
      error: 'catalog unavailable'
    }
  });

  const html = view.renderCapabilityInspector({ key: 'atlas', name: 'Atlas' });
  assert.match(html, /catalog unavailable/);
  assert.match(html, /data-cmd-capability-retry/);
  assert.match(html, /role="tabpanel"/);
  assert.match(html, /Not assigned to Atlas/);
});

test('capability inspector resets when the selected agent or command mode changes', () => {
  const view = makeLoadoutView({
    selectedAgentKey: 'atlas',
    agentSelectionInitialized: true,
    capabilityInspectorRequestId: 4,
    capabilityInspector: {
      ...WorkspaceCommandView.prototype.emptyCapabilityInspectorState(),
      open: true,
      agent: 'Atlas'
    },
    persistAgentKey() {},
    persistCommandViewMode() {},
    syncURLState() {},
    viewMode: 'map'
  });

  view.selectAgent('Bolt', { focus: false });
  assert.equal(view.capabilityInspector.open, false);
  assert.equal(view.capabilityInspectorRequestId, 5);

  view.capabilityInspector = {
    ...WorkspaceCommandView.prototype.emptyCapabilityInspectorState(),
    open: true
  };
  view.setCommandViewMode('details', { focus: false });
  assert.equal(view.capabilityInspector.open, false);
});

test('capability inspector Escape closes details before closing the Unit Sheet', () => {
  const view = makeLoadoutView({
    active: true,
    viewMode: 'map',
    activeMapWindow: 'inspector',
    capabilityInspector: {
      ...WorkspaceCommandView.prototype.emptyCapabilityInspectorState(),
      open: true,
      kind: 'skill',
      originKey: 'skill-origin'
    }
  });

  view.handleGlobalKeydown({ key: 'Escape' });
  assert.equal(view.capabilityInspector.open, false);
  assert.equal(view.activeMapWindow, 'inspector');

  view.handleGlobalKeydown({ key: 'Escape' });
  assert.equal(view.activeMapWindow, '');
});

test('removing a loadout capability delegates with the decoded agent and returns focus to Add', async () => {
  const calls = [];
  const view = makeLoadoutView({
    page: {
      async setAgentWorkspaceCapabilityEnabled(kind, agentName, bindingId, enabled) {
        calls.push([kind, agentName, bindingId, enabled]);
        return true;
      }
    }
  });

  await view.removeLoadoutCapability('skill', encodeURIComponent('Atlas Prime'), 'sk-9');

  assert.deepEqual(calls, [['skill', 'Atlas Prime', 'sk-9', false]]);
  assert.equal(view.loadoutBusyKey, '');
  assert.match(view.pendingCapabilityInspectorFocus, /^add:/);
});

test('handleLoadoutClick routes a remove target to removeLoadoutCapability', () => {
  const args = [];
  const view = makeLoadoutView();
  view.removeLoadoutCapability = (...a) => args.push(a);
  const target = {
    closest(selector) {
      if (selector === '[data-cmd-loadout-remove]') {
        return {
          getAttribute(name) {
            return {
              'data-cmd-loadout-remove': 'mcp',
              'data-cmd-loadout-agent': 'Atlas',
              'data-cmd-loadout-binding': 'mcp-3'
            }[name];
          }
        };
      }
      return null;
    }
  };

  const handled = view.handleLoadoutClick({ target });

  assert.equal(handled, true);
  assert.deepEqual(args, [['mcp', 'Atlas', 'mcp-3']]);
});

test('opening a loadout modal loads agent additions; reopening the same kind closes it', async () => {
  const calls = [];
  const view = makeLoadoutView({
    page: {
      async listAgentLoadoutAdditions(kind, agentName) {
        calls.push([kind, agentName]);
        return kind === 'skill' ? ['reviewer', 'summarizer'] : [];
      }
    }
  });

  await view.openLoadoutPicker('skill', 'Atlas');
  assert.equal(view.loadoutAddOpen, 'skill');
  assert.equal(view.loadoutAddAgent, 'Atlas');
  assert.deepEqual(view.loadoutAddOptions, ['reviewer', 'summarizer']);
  assert.deepEqual(calls, [['skill', 'Atlas']]);
  assert.equal(view.loadoutAddLoading, false);

  await view.openLoadoutPicker('skill', 'Atlas');
  assert.equal(view.loadoutAddOpen, '');
  assert.equal(view.loadoutAddAgent, '');
  assert.match(view.pendingLoadoutAddFocus, /^origin:/);
});

test('loadout Add modal closes on Escape before the Unit Sheet and restores the Add button', () => {
  let stopped = false;
  const view = makeLoadoutView({
    active: true,
    viewMode: 'map',
    activeMapWindow: 'inspector',
    loadoutAddOpen: 'mcp',
    loadoutAddAgent: 'Atlas'
  });
  const modal = {
    querySelectorAll: () => [],
    closest: selector => (selector === '[data-cmd-loadout-add-modal]' ? modal : null)
  };

  const handled = view.handleLoadoutAddKeydown({
    key: 'Escape',
    target: modal,
    preventDefault() {},
    stopPropagation() {
      stopped = true;
    }
  });

  assert.equal(handled, true);
  assert.equal(stopped, true);
  assert.equal(view.loadoutAddOpen, '');
  assert.equal(view.activeMapWindow, 'inspector');
  assert.match(view.pendingLoadoutAddFocus, /^origin:/);
});

test('binding a loadout capability delegates to the page and closes the picker on success', async () => {
  const originalWindow = globalThis.window;
  const toasts = [];
  globalThis.window = { Toast: { success: m => toasts.push(m), error() {} } };
  try {
    const calls = [];
    const view = makeLoadoutView({
      loadoutAddOpen: 'mcp',
      loadoutAddAgent: 'Atlas',
      loadoutAddOptions: ['filesystem'],
      page: {
        async addAgentWorkspaceCapability(kind, agentName, name) {
          calls.push([kind, agentName, name]);
          return true;
        }
      }
    });

    await view.bindLoadoutCapability('mcp', encodeURIComponent('Atlas'), 'filesystem');

    assert.deepEqual(calls, [['mcp', 'Atlas', 'filesystem']]);
    assert.equal(view.loadoutAddOpen, '');
    assert.equal(view.loadoutAddAgent, '');
    assert.match(view.pendingLoadoutAddFocus, /^origin:/);
    assert.deepEqual(toasts, ['Tool "filesystem" added']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a failed loadout binding surfaces an error and preserves the picker', async () => {
  const originalWindow = globalThis.window;
  globalThis.window = { Toast: { success() {}, error() {} } };
  try {
    const view = makeLoadoutView({
      loadoutAddOpen: 'skill',
      loadoutAddAgent: 'Atlas',
      loadoutAddOptions: ['reviewer'],
      loadoutAddPreview: {
        name: 'reviewer',
        status: 'loaded',
        activeTab: 'overview',
        data: { description: 'Reviews changes.' },
        error: ''
      },
      page: {
        async addAgentWorkspaceCapability() {
          throw new Error('registry offline');
        }
      }
    });

    await view.bindLoadoutCapability('skill', 'Atlas', 'reviewer');

    assert.equal(view.loadoutAddOpen, 'skill');
    assert.match(view.loadoutError, /could not add reviewer/i);
    assert.match(view.loadoutError, /registry offline/);
    const html = view.loadoutAddModalHTML('Atlas');
    assert.match(html, /role="alert"/);
    assert.match(html, /registry offline/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('objectives panel adds a Start action to pending quest rows only', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  view.openMapTasks = () => [
    { id: 't-pending', status: 'pending', description: 'Draft report' },
    { id: 't-running', status: 'in_progress', description: 'Compile data' }
  ];

  const html = view.renderMapTasksPanel();

  assert.match(html, /data-cmd-map-start-task="t-pending"/);
  assert.match(html, /ws-cmd-map-task-row-wrap/);
  assert.doesNotMatch(html, /data-cmd-map-start-task="t-running"/);
  assert.match(html, /data-cmd-open-task="t-pending"/);
  assert.match(html, /data-cmd-open-task="t-running"/);
});

test('agent command menu offers Start for a pending priority ticket', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  view.priorityTaskForAgent = () => ({ id: 'q1', status: 'pending', description: 'Draft' });
  view.latestAgentSession = () => null;
  const agent = {
    skills: { count: 0 },
    mcpNames: [],
    encodedName: 'Atlas',
    status: { label: 'Idle' }
  };

  const html = view.renderMapAgentCommandMenu(agent, null);

  assert.match(html, /<strong>Start<\/strong>/);
  assert.match(html, /data-cmd-map-start-task="q1"/);
  assert.doesNotMatch(html, /data-cmd-open-task="q1"/);
});

test('agent command menu keeps Track (open) for an in-progress ticket', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  view.priorityTaskForAgent = () => ({ id: 'q2', status: 'in_progress', description: 'Run' });
  view.latestAgentSession = () => null;
  const agent = {
    skills: { count: 0 },
    mcpNames: [],
    encodedName: 'Atlas',
    status: { label: 'Working' }
  };

  const html = view.renderMapAgentCommandMenu(agent, null);

  assert.match(html, /data-cmd-open-task="q2"/);
  assert.doesNotMatch(html, /data-cmd-map-start-task="q2"/);
});

test('startMapQuest executes a pending task via the page with skipConfirm', async () => {
  const calls = [];
  const view = Object.create(WorkspaceCommandView.prototype);
  view.page = {
    tasks: [{ id: 'q1', status: 'pending' }],
    async executeTask(id, options) {
      calls.push([id, options]);
    }
  };

  await view.startMapQuest('q1');

  assert.deepEqual(calls, [['q1', { skipConfirm: true, skipModal: true }]]);
});

test('startMapQuest reports and refreshes when the quest is no longer pending', async () => {
  const originalWindow = globalThis.window;
  const infos = [];
  globalThis.window = { Toast: { info: m => infos.push(m) } };
  try {
    let executed = false;
    let refreshed = false;
    const view = Object.create(WorkspaceCommandView.prototype);
    view.page = {
      tasks: [{ id: 'q1', status: 'in_progress' }],
      async executeTask() {
        executed = true;
      },
      async loadTasks() {
        refreshed = true;
      }
    };

    await view.startMapQuest('q1');

    assert.equal(executed, false);
    assert.equal(refreshed, true);
    assert.match(infos[0], /no longer pending/i);
  } finally {
    globalThis.window = originalWindow;
  }
});

// ---------- HQ station registry (FR8-FR14) ----------

function makeHQCommandView(workspaceOverrides) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      workspace: { designation: 'personal_hq', ...workspaceOverrides },
      tasks: [],
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      files: []
    },
    activeSystemTab: 'memory'
  });
  return commandView;
}

test('isPersonalHQ reads the workspace designation field', () => {
  const hq = makeHQCommandView();
  assert.equal(hq.isPersonalHQ(), true);

  const plain = Object.create(WorkspaceCommandView.prototype);
  Object.assign(plain, { page: { workspace: {} } });
  assert.equal(plain.isPersonalHQ(), false);

  const unknown = Object.create(WorkspaceCommandView.prototype);
  Object.assign(unknown, { page: { workspace: { designation: 'something_else' } } });
  assert.equal(unknown.isPersonalHQ(), false);
});

test('HQ stations are absent from the Stations panel and render on the map surface', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const hq = makeHQCommandView();
    // Stations moved onto the map world (FR6): the panel is back to exactly
    // its two base entries and no longer carries the HQ station buttons.
    const hqPanel = hq.renderMapStationsPanel();
    assert.doesNotMatch(hqPanel, /data-cmd-hq-station/);
    assert.match(hqPanel, /data-cmd-map-open-modal="tools"/);
    assert.match(hqPanel, /data-cmd-map-inventory-action="systems"/);

    // The station structure now renders on the map world surface (FR6/FR8).
    const hqMap = hq.renderMapHQStations();
    assert.match(hqMap, /data-cmd-hq-station="watchtower"/);
    assert.match(hqMap, /data-cmd-hq-station="email"/);
    assert.match(hqMap, /ws-cmd-map-hq-station/);

    // Non-HQ: no station buttons anywhere.
    const plain = Object.create(WorkspaceCommandView.prototype);
    Object.assign(plain, {
      page: { workspace: {}, tasks: [] },
      activeSystemTab: 'memory'
    });
    assert.doesNotMatch(plain.renderMapStationsPanel(), /data-cmd-hq-station/);
    assert.equal(plain.renderMapHQStations(), '');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('Email station portal reflects legacy, loading, CTA, and Email Ops states', () => {
  const originalWindow = globalThis.window;
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });

    // (c) Legacy: this HQ has its own in-place email binding → in-HQ address.
    globalThis.window = {
      OriHQEmailSetup: { isHQ: true, connected: true, address: 'me@example.com' }
    };
    let state = hq.hqEmailStationState();
    assert.equal(state.value, 'me@example.com');
    assert.equal(state.tone, 'clear');

    // No legacy binding → portal states, driven by the Email Ops status cache.
    globalThis.window = {};

    // Loading: cache idle and view inactive, so no fetch is triggered.
    hq.active = false;
    state = hq.hqEmailStationState();
    assert.equal(state.value, '—');
    assert.equal(state.tone, 'loading');

    // (a) No Email Ops workspace → "Set up Email Ops" CTA.
    hq._emailOps = {
      hqWorkspaceID: 'hq-1',
      status: 'ready',
      exists: false,
      workspaceID: '',
      workspaceName: '',
      openFollowupCount: 0,
      error: ''
    };
    state = hq.hqEmailStationState();
    assert.equal(state.value, 'Set up Email Ops');

    // (b) Email Ops exists with open follow-ups → count badge, attention tone.
    hq._emailOps = {
      hqWorkspaceID: 'hq-1',
      status: 'ready',
      exists: true,
      workspaceID: 'workspace-uuid',
      workspaceSlug: 'email-ops',
      workspaceName: 'Email Ops',
      openFollowupCount: 3,
      error: ''
    };
    state = hq.hqEmailStationState();
    assert.equal(state.value, '3 follow-ups');
    assert.equal(state.tone, 'attention');

    // (b) Email Ops exists, no open follow-ups → workspace name, clear tone.
    hq._emailOps.openFollowupCount = 0;
    state = hq.hqEmailStationState();
    assert.equal(state.value, 'Email Ops');
    assert.equal(state.tone, 'clear');

    // Degraded fetch → still renders a neutral badge, never breaks the map.
    hq._emailOps.status = 'error';
    state = hq.hqEmailStationState();
    assert.equal(state.value, 'Email Ops');
    assert.equal(state.tone, 'degraded');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Notes station says whether notes are set up, connected, or missing', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    const notes = secondBrain => {
      hq._notes = { hqWorkspaceID: 'hq-1', status: 'ready', secondBrain };
      return hq.notesStationState();
    };
    assert.deepEqual(notes({ status: 'not_connected' }), {
      value: 'Not set up',
      description: 'set up your notes'
    });
    const setUp = notes({
      status: 'connected',
      source: { name: 'My Brain', origin: 'created_by_ori' },
      inbox_count: 12,
      last_look: { at: new Date(Date.now() - 2 * 3600000).toISOString() }
    });
    assert.deepEqual(setUp, {
      value: '12 in Inbox',
      description: 'set up by Ori · last look 2h',
      tone: 'clear'
    });
    const connected = notes({
      status: 'connected',
      source: { name: 'Second Brain' },
      last_look: { at: new Date(Date.now() - 2 * 3600000).toISOString(), open_items: 14 }
    });
    assert.deepEqual(connected, {
      value: '14 open',
      description: 'connected · last look 2h',
      tone: 'clear'
    });
    assert.deepEqual(notes({ status: 'missing', source: { name: 'Second Brain' } }), {
      value: "Can't find Second Brain",
      description: 'needs attention',
      tone: 'attention'
    });
    hq._notes = { hqWorkspaceID: 'hq-1', status: 'error', secondBrain: null };
    assert.equal(hq.notesStationState().tone, 'degraded');
    hq._notes = { hqWorkspaceID: 'hq-1', status: 'loading', secondBrain: null };
    assert.equal(hq.notesStationState().tone, 'loading');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Details Notes station keeps the notebook and repair destinations', () => {
  const originalWindow = globalThis.window;
  const calls = [];
  globalThis.window = { location: { assign: path => calls.push(path) } };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    for (const status of ['connected', 'missing']) {
      hq._notes = { hqWorkspaceID: 'hq-1', status: 'ready', secondBrain: { status } };
      hq.runHQStationAction('second-brain');
    }
    assert.deepEqual(calls, ['/my-notes', '/my-notes']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('Email station portal routes by state: legacy modal, workspace nav, CTA deep-link', () => {
  const originalWindow = globalThis.window;
  try {
    // (b) Email Ops exists → navigate to the Email Ops workspace.
    const navPaths = [];
    globalThis.window = { location: { assign: p => navPaths.push(p) } };
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq._emailOps = {
      hqWorkspaceID: 'hq-1',
      status: 'ready',
      exists: true,
      workspaceID: 'workspace-uuid',
      workspaceSlug: 'email-ops',
      workspaceName: 'Email Ops',
      openFollowupCount: 0,
      error: ''
    };
    hq.runHQStationAction('email');
    assert.deepEqual(navPaths, ['/workspaces/email-ops']);

    // (a) No Email Ops workspace → deep-link the Construct wizard preselected.
    navPaths.length = 0;
    hq._emailOps = {
      hqWorkspaceID: 'hq-1',
      status: 'ready',
      exists: false,
      workspaceID: '',
      workspaceName: '',
      openFollowupCount: 0,
      error: ''
    };
    hq.runHQStationAction('email');
    assert.deepEqual(navPaths, ['/workspaces?create=1&blueprint=email-ops']);

    // (c) Legacy in-HQ binding → open the in-HQ modal, never navigate.
    navPaths.length = 0;
    const opened = [];
    globalThis.window = {
      location: { assign: p => navPaths.push(p) },
      OriHQEmailSetup: { isHQ: true, connected: true, open: () => opened.push('opened') }
    };
    hq.runHQStationAction('email');
    assert.deepEqual(opened, ['opened']);
    assert.deepEqual(navPaths, []);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('Watchtower station exposes loading, attention, clear, and degraded badge states', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });

  let state = hq.hqWatchtowerStationState();
  assert.deepEqual(state, {
    value: 'Scanning…',
    description: 'loading attention queue',
    tone: 'loading'
  });

  hq._watchtower = {
    workspaceID: 'hq-1',
    status: 'ready',
    items: [{ entity_id: 't1' }, { entity_id: 'o1' }],
    gaps: [],
    error: ''
  };
  state = hq.hqWatchtowerStationState();
  assert.equal(state.value, '2 signals');
  assert.equal(state.tone, 'attention');

  hq._watchtower.items = [];
  state = hq.hqWatchtowerStationState();
  assert.equal(state.value, 'All clear');
  assert.equal(state.tone, 'clear');

  hq._watchtower.status = 'error';
  state = hq.hqWatchtowerStationState();
  assert.equal(state.value, 'Unavailable');
  assert.equal(state.tone, 'degraded');
});

test('Watchtower fetches the HQ-scoped queue and redraws its attention badge', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url);
    return {
      ok: true,
      json: async () => ({
        items: [
          {
            workspace_id: 'alpha',
            workspace_name: 'Alpha',
            entity_id: 'task-1',
            title: 'Need a decision'
          }
        ],
        gaps: []
      })
    };
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.active = true;
    hq.hqWatchtowerStationState();
    assert.equal(hq.watchtowerState().status, 'loading');

    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(calls, ['/api/personal-hq/watchtower?workspace_id=hq-1']);
    assert.equal(hq.watchtowerState().status, 'ready');
    assert.equal(hq.hqWatchtowerStationState().value, '1 signal');
    assert.match(hq.renderMapHQStations(), /ws-cmd-map-hq-station is-attention/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Watchtower panel groups items by workspace and renders empty, gap, and degraded states', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  const recent = new Date(Date.now() - 2 * 60 * 1000).toISOString();
  hq._watchtower = {
    workspaceID: 'hq-1',
    status: 'ready',
    items: [
      {
        workspace_id: 'workspace-uuid-alpha',
        workspace_slug: 'alpha',
        workspace_name: 'Alpha',
        item_type: 'task',
        entity_id: 'task-1',
        title: 'Need a decision',
        description: 'Choose the release channel',
        severity: 'waiting_for_choice',
        timestamp: recent
      },
      {
        workspace_id: 'workspace-uuid-beta',
        workspace_slug: 'beta',
        workspace_name: 'Beta',
        item_type: 'opportunity',
        entity_id: 'opp-1',
        title: 'Critical finding',
        description: '',
        severity: 'critical',
        timestamp: recent
      },
      {
        workspace_id: 'workspace-uuid-alpha',
        workspace_slug: 'alpha',
        workspace_name: 'Alpha',
        item_type: 'scheduled_task',
        entity_id: 'schedule-1',
        title: 'Nightly sync',
        description: 'sync failed',
        severity: 'scheduled_failure',
        timestamp: recent
      }
    ],
    gaps: ["couldn't read workspace Gamma"],
    error: ''
  };
  let html = hq.watchtowerPanelHTML();
  assert.match(html, /Cross-workspace attention queue/);
  assert.match(html, /Alpha/);
  assert.match(html, /Beta/);
  assert.equal((html.match(/ws-cmd-watchtower-group/g) || []).length, 2);
  assert.match(html, /data-cmd-modal-action="open-watchtower-workspace" data-cmd-id="alpha"/);
  assert.match(html, /bi-question-diamond-fill/);
  assert.match(html, /2m ago/);
  assert.match(html, /couldn&#39;t read workspace Gamma/);

  hq._watchtower.items = [];
  hq._watchtower.gaps = [];
  html = hq.watchtowerPanelHTML();
  assert.match(html, /All clear/);

  hq._watchtower.status = 'error';
  html = hq.watchtowerPanelHTML();
  assert.match(html, /Watchtower could not refresh/);
  assert.match(html, /data-cmd-modal-action="refresh-watchtower"/);
});

test('Watchtower row navigation closes the panel and opens the owning workspace', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = { location: { assign: target => opened.push(target) } };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.statModalSection = 'watchtower';
    let closed = 0;
    hq.closeStatModal = () => {
      closed += 1;
    };
    hq.handleStatModalAction('open-watchtower-workspace', 'beta-1');
    assert.equal(closed, 1);
    assert.deepEqual(opened, ['/workspaces/beta-1']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('Calendar Ops station exposes not-set-up, needs-setup, clear, attention, and degraded badge states', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });

  let state = hq.hqCalendarOpsStationState();
  assert.deepEqual(state, {
    value: 'Loading…',
    description: 'loading calendar summary',
    tone: 'loading'
  });

  hq._calendarOpsPortal = {
    workspaceID: 'hq-1',
    status: 'ready',
    hasWorkspace: false,
    calendarWorkspaceID: '',
    state: '',
    nextMeeting: null,
    eventCount: 0,
    conflictCount: 0,
    dataGap: false,
    error: ''
  };
  state = hq.hqCalendarOpsStationState();
  assert.equal(state.value, 'Connect calendar');
  assert.equal(state.tone, 'attention');

  hq._calendarOpsPortal.hasWorkspace = true;
  hq._calendarOpsPortal.calendarWorkspaceID = 'ws-cal';
  hq._calendarOpsPortal.state = 'auth_required';
  state = hq.hqCalendarOpsStationState();
  assert.equal(state.value, 'Finish setup');
  assert.equal(state.tone, 'attention');

  hq._calendarOpsPortal.state = 'ready';
  hq._calendarOpsPortal.eventCount = 0;
  state = hq.hqCalendarOpsStationState();
  assert.equal(state.value, 'Clear');
  assert.equal(state.description, 'no events today');
  assert.equal(state.tone, 'clear');

  hq._calendarOpsPortal.nextMeeting = {
    title: 'Design Review',
    start_time: '2026-07-20T14:30:00Z'
  };
  hq._calendarOpsPortal.conflictCount = 1;
  state = hq.hqCalendarOpsStationState();
  assert.equal(state.value, 'Design Review');
  assert.match(state.description, /1 conflict/);
  assert.equal(state.tone, 'attention');

  hq._calendarOpsPortal.status = 'error';
  state = hq.hqCalendarOpsStationState();
  assert.equal(state.value, 'Unavailable');
  assert.equal(state.tone, 'degraded');
});

test('Calendar Ops fetches the bounded portal summary and redraws its badge', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    calls.push(url);
    return {
      ok: true,
      json: async () => ({
        has_workspace: true,
        workspace_id: 'ws-cal',
        state: 'ready',
        next_meeting: { title: 'Standup', start_time: '2026-07-20T09:00:00Z' },
        event_count: 2,
        conflict_count: 0,
        data_gap: false
      })
    };
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.active = true;
    hq.hqCalendarOpsStationState();
    assert.equal(hq.calendarOpsPortalState().status, 'loading');

    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(calls, ['/api/calendar-ops/home-portal-summary']);
    assert.equal(hq.calendarOpsPortalState().status, 'ready');
    assert.equal(hq.hqCalendarOpsStationState().value, 'Standup');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Calendar Ops panel offers setup/finish-setup/open actions and shows a partial-data gap banner', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  hq._calendarOpsPortal = {
    workspaceID: 'hq-1',
    status: 'ready',
    hasWorkspace: false,
    calendarWorkspaceID: '',
    state: '',
    nextMeeting: null,
    eventCount: 0,
    conflictCount: 0,
    dataGap: false,
    error: ''
  };
  let html = hq.calendarOpsPanelHTML();
  assert.match(html, /data-cmd-modal-action="calendar-ops-setup"/);

  hq._calendarOpsPortal.hasWorkspace = true;
  hq._calendarOpsPortal.state = 'connector_missing';
  html = hq.calendarOpsPanelHTML();
  assert.match(html, /data-cmd-modal-action="calendar-ops-open"/);
  assert.match(html, /Finish setup/);

  hq._calendarOpsPortal.state = 'ready';
  hq._calendarOpsPortal.dataGap = true;
  hq._calendarOpsPortal.eventCount = 1;
  html = hq.calendarOpsPanelHTML();
  assert.match(html, /Some calendars could not be read\./);
  assert.match(html, /Open Calendar Ops/);

  hq._calendarOpsPortal.status = 'error';
  html = hq.calendarOpsPanelHTML();
  assert.match(html, /data-cmd-modal-action="refresh-calendar-ops"/);
});

// The station's own connection to the calendars on this Mac (FR23-FR30).
function macStationFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method || 'GET';
    calls.push(method + ' ' + url + (init.body && init.body !== '{}' ? ' ' + init.body : ''));
    const handler = routes[method + ' ' + url];
    const body = typeof handler === 'function' ? handler(init) : handler;
    if (body === undefined) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => body };
  };
  return { calls, fetch };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

function macPortal(overrides = {}) {
  return {
    workspaceID: 'hq-1',
    status: 'ready',
    hasWorkspace: false,
    calendarWorkspaceID: '',
    calendarWorkspaceSlug: '',
    source: '',
    macOffered: true,
    state: '',
    nextMeeting: null,
    eventCount: 0,
    conflictCount: 0,
    dataGap: false,
    error: '',
    ...overrides
  };
}

test('Calendar station on a Mac: Connect calendar asks once, shows the card, and Use these saves the ticks', async () => {
  const originalFetch = globalThis.fetch;
  let summary = { has_workspace: false, mac_offered: true, event_count: 0, conflict_count: 0 };
  const stub = macStationFetch({
    'POST /api/calendar-ops/setup/mac-access': { access: 'allowed' },
    'GET /api/calendar-ops/mac-calendars': {
      access: 'allowed',
      connected: false,
      calendars: [
        { id: 'home', name: 'Home', account_name: 'iCloud', ticked: true },
        { id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true, ticked: false },
        { id: 'work', name: 'Meetings', account_name: 'Work', ticked: true }
      ]
    },
    'PUT /api/calendar-ops/mac-connection': () => {
      summary = {
        source: 'mac',
        state: 'ready',
        event_count: 3,
        conflict_count: 1,
        next_meeting: { title: 'Standup', start_time: '2026-12-07T09:00:00Z' }
      };
      return { connected: true };
    },
    'GET /api/calendar-ops/home-portal-summary': () => summary
  });
  globalThis.fetch = stub.fetch;
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.statModalSection = 'calendar-ops';
    hq.renderStatModalBody = () => {};
    hq._calendarOpsPortal = macPortal();

    let html = hq.calendarOpsPanelHTML();
    assert.match(html, /<h3 class="ws-cmd-modal-title">Calendar<\/h3>/);
    assert.match(html, /calendar-connect">Connect calendar</);
    assert.doesNotMatch(html, /Calendar Ops/);
    assert.equal(hq.hqStationRegistry().find(s => s.key === 'calendar-ops').label, 'Calendar');

    hq.handleStatModalAction('calendar-connect');
    hq.handleStatModalAction('calendar-connect');
    assert.match(hq.calendarOpsPanelHTML(), /Waiting for your answer in the macOS dialog\./);
    assert.equal(hq.hqCalendarOpsStationState().value, 'Waiting for macOS');
    await settle();
    await settle();
    assert.equal(
      stub.calls.filter(c => c.startsWith('POST /api/calendar-ops/setup/mac-access')).length,
      1,
      'pressed twice, asked once'
    );

    html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori found these calendars on this Mac\./);
    assert.match(html, /data-cmd-id="home" checked/);
    assert.doesNotMatch(html, /data-cmd-id="bdays" checked/);

    hq.handleStatModalAction('calendar-tick', 'home');
    hq.handleStatModalAction('calendar-use-these');
    await settle();
    await settle();
    await settle();
    assert.ok(
      stub.calls.includes('PUT /api/calendar-ops/mac-connection {"calendar_ids":["work"]}'),
      stub.calls.join('\n')
    );
    const state = hq.calendarOpsPortalState();
    assert.equal(state.source, 'mac');
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /Standup/);
    assert.match(html, /calendar-choose">Calendars</);
    assert.match(html, /calendar-disconnect">Disconnect</);
    assert.doesNotMatch(html, /Open Calendar Ops/);
    assert.equal(hq.hqCalendarOpsStationState().value, 'Standup');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Calendar station on a Mac: Disconnect says what macOS keeps and offers Connect calendar again', async () => {
  const originalFetch = globalThis.fetch;
  const stub = macStationFetch({
    'DELETE /api/calendar-ops/mac-connection': { connected: false },
    'GET /api/calendar-ops/home-portal-summary': {
      has_workspace: false,
      mac_offered: true,
      event_count: 0,
      conflict_count: 0
    }
  });
  globalThis.fetch = stub.fetch;
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.statModalSection = 'calendar-ops';
    hq.renderStatModalBody = () => {};
    hq._calendarOpsPortal = macPortal({
      source: 'mac',
      macOffered: false,
      state: 'ready',
      eventCount: 2
    });
    hq.handleStatModalAction('calendar-disconnect');
    await settle();
    await settle();
    await settle();
    assert.deepEqual(stub.calls, [
      'DELETE /api/calendar-ops/mac-connection',
      'GET /api/calendar-ops/home-portal-summary'
    ]);
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Connect calendar/);
    assert.match(html, /macOS still lists Ori under Privacy &amp; Security › Calendars/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Calendar station: when every ticked calendar is gone it says so and opens the card', async () => {
  const originalFetch = globalThis.fetch;
  const stub = macStationFetch({
    'GET /api/calendar-ops/mac-calendars': {
      access: 'allowed',
      connected: true,
      calendars: [{ id: 'work', name: 'Meetings', account_name: 'Work', ticked: true }]
    }
  });
  globalThis.fetch = stub.fetch;
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.statModalSection = 'calendar-ops';
    hq.renderStatModalBody = () => {};
    hq._calendarOpsPortal = macPortal({
      source: 'mac',
      macOffered: false,
      state: 'calendars_gone'
    });
    assert.match(
      hq.calendarOpsPanelHTML(),
      /None of the calendars you chose are on this Mac any more\./
    );
    hq.calendarOpsPanelHTML();
    await settle();
    await settle();
    await settle();
    assert.equal(
      stub.calls.filter(c => c === 'GET /api/calendar-ops/mac-calendars').length,
      1,
      'opened once'
    );
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /None of the calendars you chose are on this Mac any more\./);
    assert.match(html, /Choose the calendars Ori reads\./);
    assert.match(html, /calendar-use-these/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

// --- where do you keep your calendars? (FR43-FR47) -------------------------

// A clock the test moves by hand, for the station's looking.
function lookClock() {
  let now = 0;
  let next = 1;
  const timers = new Map();
  return {
    options: {
      setTimer(fn, ms) {
        const id = next++;
        timers.set(id, { fn, at: now + ms });
        return id;
      },
      clearTimer(id) {
        timers.delete(id);
      }
    },
    pending: () => timers.size,
    async advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) {
        if (t.at <= now) {
          timers.delete(id);
          t.fn();
        }
      }
      for (let i = 0; i < 4; i++) await settle();
    }
  };
}

const LOOK = 5000;
const QUESTION = /I don’t see any calendars on this Mac\. Where do you keep yours\?/;
const looksAt = stub => stub.calls.filter(c => c === 'GET /api/calendar-ops/mac-calendars').length;

// An HQ on a Mac where nothing is connected, with the panel open, whose
// stand-in lists `list.calendars` (change it to add a calendar) and answers
// with `list.access`.
function guideStation(initial = [], extraRoutes = {}) {
  const list = { access: 'allowed', calendars: initial, fail: false };
  const stub = macStationFetch({
    'POST /api/calendar-ops/setup/mac-access': { access: 'allowed' },
    'GET /api/calendar-ops/mac-calendars': () =>
      list.fail ? undefined : { access: list.access, connected: false, calendars: list.calendars },
    ...extraRoutes
  });
  const clock = lookClock();
  const hq = makeHQCommandView({ id: 'hq-1' });
  hq.statModalSection = 'calendar-ops';
  hq.renderStatModalBody = () => {};
  hq.calendarLookerOptions = clock.options;
  hq._calendarOpsPortal = macPortal({ macAccess: 'allowed' });
  return { list, stub, clock, hq };
}

async function connectToQuestion(hq) {
  hq.handleStatModalAction('calendar-connect');
  for (let i = 0; i < 4; i++) await settle();
}

async function withFetch(stub, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stub.fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

test('Calendar station: with no calendar on this Mac it asks where they are kept and shows how to add one', async () => {
  const { list, stub, clock, hq } = guideStation([]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    let html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
    assert.match(html, /calendar-service" data-cmd-id="google"/);
    assert.match(html, /calendar-service" data-cmd-id="elsewhere"/);
    assert.match(html, /Ori looks again every few seconds/);
    assert.doesNotMatch(html, /calendar-use-these/);
    assert.doesNotMatch(html, /calendar-guide-back/, 'nothing to go back to');
    assert.equal(looksAt(stub), 1, 'the card’s read; the first look waits one interval');
    await clock.advance(LOOK);
    assert.equal(looksAt(stub), 2);

    hq.handleStatModalAction('calendar-service', 'google');
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /data-cmd-id="google" aria-pressed="true"/);
    assert.match(
      html,
      /href="x-apple\.systempreferences:com\.apple\.Internet-Accounts-Settings\.extension"/
    );

    await clock.advance(LOOK);
    assert.equal(looksAt(stub), 3, 'it looks again at a steady pace');
    await clock.advance(LOOK - 1);
    assert.equal(looksAt(stub), 3, 'never sooner than the interval');
    assert.match(hq.calendarOpsPanelHTML(), /aria-pressed="true"/, 'the steps stay open');

    // The person adds the account: the card arrives by itself.
    list.calendars = [{ id: 'home', name: 'Home', account_name: 'Google', ticked: true }];
    await clock.advance(1);
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /card-lead" role="status">Ori found these calendars on this Mac\./);
    assert.match(html, /data-cmd-id="home" checked/);
    assert.doesNotMatch(html, QUESTION);
  });
});

test('Calendar station: a Mac with calendars never sees the question and looks no further', async () => {
  const { stub, clock, hq } = guideStation([
    { id: 'home', name: 'Home', account_name: 'iCloud', ticked: true }
  ]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori found these calendars on this Mac\./);
    assert.doesNotMatch(html, QUESTION);
    await clock.advance(LOOK * 10);
    assert.equal(looksAt(stub), 1, 'only the card’s own read');
    assert.equal(clock.pending(), 0);
  });
});

test('Calendar station: with only Birthdays and subscribed calendars the question appears and the card is still there', async () => {
  const { stub, hq } = guideStation(
    [
      { id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true, ticked: false },
      { id: 'holidays', name: 'Holidays', account_name: 'iCloud', subscribed: true, ticked: false }
    ],
    {
      'PUT /api/calendar-ops/mac-connection': { connected: true },
      'GET /api/calendar-ops/home-portal-summary': { source: 'mac', state: 'ready' }
    }
  );
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    let html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
    assert.match(html, /calendar-guide-back">See the calendars Ori found</);

    hq.handleStatModalAction('calendar-guide-back');
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori found these calendars on this Mac\./);
    assert.doesNotMatch(html, /data-cmd-id="bdays" checked/);
    assert.match(html, /calendar-guide-open">Don’t see a calendar\?</);
    assert.equal(hq._calendarLooker.running, false, 'the card does not look');

    hq.handleStatModalAction('calendar-tick', 'bdays');
    hq.handleStatModalAction('calendar-use-these');
    for (let i = 0; i < 4; i++) await settle();
    assert.ok(
      stub.calls.includes('PUT /api/calendar-ops/mac-connection {"calendar_ids":["bdays"]}'),
      stub.calls.join('\n')
    );
  });
});

test('Calendar station: a new Birthdays or subscribed calendar does not move the question on', async () => {
  const { list, stub, clock, hq } = guideStation([]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    list.calendars = [{ id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true }];
    await clock.advance(LOOK);
    let html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
    assert.match(html, /calendar-guide-back/, 'it can be ticked on the card now');
    assert.equal(hq._calendarLooker.running, true, 'still looking');

    list.calendars = [
      ...list.calendars,
      { id: 'news', name: 'News', account_name: 'Subscribed', subscribed: true }
    ];
    await clock.advance(LOOK);
    assert.match(hq.calendarOpsPanelHTML(), QUESTION);

    list.calendars = [...list.calendars, { id: 'work', name: 'Work', account_name: 'Exchange' }];
    await clock.advance(LOOK);
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori found these calendars on this Mac\./);
    assert.match(html, /data-cmd-id="work" checked/);
    assert.doesNotMatch(html, /data-cmd-id="bdays" checked/);
    assert.doesNotMatch(html, /data-cmd-id="news" checked/);
  });
});

test('Calendar station: from the card, Don’t see a calendar? waits for a new calendar and keeps the ticks', async () => {
  const { list, stub, clock, hq } = guideStation([
    { id: 'home', name: 'Home', account_name: 'iCloud', ticked: true },
    { id: 'work', name: 'Work', account_name: 'Exchange', ticked: true }
  ]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    hq.handleStatModalAction('calendar-tick', 'work');
    hq.handleStatModalAction('calendar-guide-open');
    let html = hq.calendarOpsPanelHTML();
    assert.match(html, /Where do you keep the calendar you don’t see\?/);
    assert.match(html, /calendar-guide-back">Back to your calendars</);

    await clock.advance(LOOK * 3);
    assert.match(hq.calendarOpsPanelHTML(), /calendar you don’t see/, 'nothing new, nothing moves');

    list.calendars = [...list.calendars, { id: 'family', name: 'Family', account_name: 'Google' }];
    await clock.advance(LOOK);
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori found these calendars on this Mac\./);
    assert.match(html, /data-cmd-id="home" checked/);
    assert.match(html, /data-cmd-id="family" checked/);
    assert.doesNotMatch(html, /data-cmd-id="work" checked/, 'the person’s untick stays');

    // And the way back, without a new calendar.
    hq.handleStatModalAction('calendar-guide-open');
    hq.handleStatModalAction('calendar-guide-back');
    assert.match(hq.calendarOpsPanelHTML(), /Ori found these calendars on this Mac\./);
    assert.equal(hq._calendarLooker.running, false);
  });
});

test('Calendar station: calendars that arrive one after another all reach the card', async () => {
  const { list, stub, clock, hq } = guideStation([]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    list.calendars = [{ id: 'one', name: 'One', account_name: 'Google' }];
    await clock.advance(LOOK);
    assert.match(hq.calendarOpsPanelHTML(), /data-cmd-id="one" checked/);
    list.calendars = [...list.calendars, { id: 'two', name: 'Two', account_name: 'Google' }];
    await clock.advance(LOOK);
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /data-cmd-id="one" checked/);
    assert.match(html, /data-cmd-id="two" checked/);

    const before = looksAt(stub);
    for (let i = 0; i < 40; i++) await clock.advance(LOOK);
    assert.ok(looksAt(stub) - before <= 12, 'the card stops filling after a minute');
    assert.equal(clock.pending(), 0);
    assert.equal(hq._calendarLooker.running, false);
    assert.match(hq.calendarOpsPanelHTML(), /data-cmd-id="two" checked/, 'the card stays');
  });
});

test('Calendar station: closing the panel stops the looking; reopening looks again with nothing chosen', async () => {
  const { stub, clock, hq } = guideStation([], {
    'GET /api/calendar-ops/home-portal-summary': {
      mac_offered: true,
      mac_access: 'allowed',
      event_count: 0,
      conflict_count: 0
    }
  });
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    hq.handleStatModalAction('calendar-service', 'icloud');
    const station = hq.hqStationRegistry().find(s => s.key === 'calendar-ops');
    hq.statModalSection = '';
    station.onPanelClosed();
    const closedAt = looksAt(stub);
    await clock.advance(LOOK * 20);
    assert.equal(looksAt(stub), closedAt, 'the server receives no looks while the panel is closed');
    assert.equal(clock.pending(), 0);

    hq.openCalendarOpsPanel(null);
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(looksAt(stub), closedAt + 1, 'opened again, it looks at once');
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
    assert.doesNotMatch(html, /aria-pressed="true"/, 'the chosen answer was not kept');
  });
});

test('Calendar station: access lost while the question is open shows “access is off”, not the question', async () => {
  const { list, stub, clock, hq } = guideStation([], {
    'GET /api/calendar-ops/home-portal-summary': () => ({
      mac_offered: true,
      mac_access: list.access,
      event_count: 0,
      conflict_count: 0
    })
  });
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    list.access = 'denied';
    await clock.advance(LOOK);
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Calendar access is off for Ori\./);
    assert.doesNotMatch(html, QUESTION);
    const after = looksAt(stub);
    await clock.advance(LOOK * 5);
    assert.equal(looksAt(stub), after, 'no more looks');
    assert.equal(clock.pending(), 0);
  });
});

test('Calendar station: a summary that says access is off ends the question', async () => {
  const { stub, hq } = guideStation([]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    hq._calendarOpsPortal.macAccess = 'denied';
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Calendar access is off for Ori\./);
    assert.equal(hq._calendarLooker.running, false);
  });
});

test('Calendar station: a look that fails is “temporarily unavailable”, never the question; Retry looks again', async () => {
  const { list, stub, clock, hq } = guideStation([]);
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    list.fail = true;
    await clock.advance(LOOK);
    let html = hq.calendarOpsPanelHTML();
    assert.match(html, /Your calendar is temporarily unavailable\./);
    assert.match(html, /calendar-look-again">Retry/);
    assert.doesNotMatch(html, QUESTION);
    assert.doesNotMatch(html, /calendar-use-these/);
    const failedAt = looksAt(stub);
    await clock.advance(LOOK * 5);
    assert.equal(looksAt(stub), failedAt, 'a failed look stops the looking');
    assert.equal(clock.pending(), 0);

    list.fail = false;
    hq.handleStatModalAction('calendar-look-again');
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(looksAt(stub), failedAt + 1);
    html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
  });
});

test('Calendar station: when the first read fails the station says so, never the question', async () => {
  const { list, stub, hq } = guideStation([]);
  list.fail = true;
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori could not read the calendars on this Mac\. Try again\./);
    assert.doesNotMatch(html, QUESTION);
  });
});

test('Calendar station: after the time limit Ori stops looking and Look again looks again', async () => {
  const { stub, clock, hq } = guideStation([]);
  hq.calendarLookerOptions = { ...clock.options, limit: 3 };
  await withFetch(stub, async () => {
    await connectToQuestion(hq);
    await clock.advance(LOOK);
    await clock.advance(LOOK);
    await clock.advance(LOOK);
    let html = hq.calendarOpsPanelHTML();
    assert.match(html, /Ori stopped looking for new calendars\./);
    assert.match(html, /calendar-look-again">Look again</);
    assert.doesNotMatch(html, /looks again every few seconds/);
    const stoppedAt = looksAt(stub);
    assert.equal(stoppedAt, 1 + 3, 'the card’s read plus the limit');
    await clock.advance(LOOK * 10);
    assert.equal(looksAt(stub), stoppedAt);

    hq.handleStatModalAction('calendar-look-again');
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(looksAt(stub), stoppedAt + 1);
    html = hq.calendarOpsPanelHTML();
    assert.match(html, /looks again every few seconds/);
    assert.doesNotMatch(html, /calendar-look-again/);
  });
});

test('Calendar station: a saved connection whose calendars left the Mac asks the question, with Disconnect', async () => {
  const { stub, clock, hq } = guideStation([]);
  hq._calendarOpsPortal = macPortal({ source: 'mac', macOffered: false, state: 'no_calendars' });
  await withFetch(stub, async () => {
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
    assert.match(html, /calendar-disconnect">Disconnect</);
    for (let i = 0; i < 4; i++) await settle();
    assert.equal(hq._calendarLooker.running, true, 'it looks once the panel is drawn');
    assert.equal(looksAt(stub), 0, 'the summary was just read: the first look waits');
    await clock.advance(LOOK);
    assert.equal(looksAt(stub), 1);
  });
});

test('Calendar station: a card that arrives by itself drops the “none of your calendars” notice', async () => {
  const { list, stub, clock, hq } = guideStation([
    { id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true, ticked: false }
  ]);
  hq._calendarOpsPortal = macPortal({ source: 'mac', macOffered: false, state: 'calendars_gone' });
  await withFetch(stub, async () => {
    hq.calendarOpsPanelHTML();
    for (let i = 0; i < 4; i++) await settle();
    assert.match(hq.calendarOpsPanelHTML(), QUESTION);
    // Back to the card first: there the notice is true.
    hq.handleStatModalAction('calendar-guide-back');
    assert.match(
      hq.calendarOpsPanelHTML(),
      /None of the calendars you chose are on this Mac any more\./
    );

    // From the card's link the first look is at once: the account is added
    // just before it.
    list.calendars = [...list.calendars, { id: 'home', name: 'Home', account_name: 'iCloud' }];
    hq.handleStatModalAction('calendar-guide-open');
    await clock.advance(1);
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Choose the calendars Ori reads\./);
    assert.match(html, /data-cmd-id="home" checked/);
    assert.doesNotMatch(html, /None of the calendars you chose/);
  });
});

test('Calendar station: every ticked calendar gone and only Birthdays left asks the question', async () => {
  const { stub, hq } = guideStation([
    { id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true, ticked: false }
  ]);
  hq._calendarOpsPortal = macPortal({ source: 'mac', macOffered: false, state: 'calendars_gone' });
  await withFetch(stub, async () => {
    hq.calendarOpsPanelHTML();
    for (let i = 0; i < 4; i++) await settle();
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, QUESTION);
    assert.match(html, /calendar-guide-back">See the calendars Ori found</);
  });
});

test('Calendar station: Calendars on a connection that reads only Birthdays shows the card', async () => {
  const { stub, hq } = guideStation([
    { id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true, ticked: true }
  ]);
  hq._calendarOpsPortal = macPortal({ source: 'mac', macOffered: false, state: 'ready' });
  await withFetch(stub, async () => {
    hq.handleStatModalAction('calendar-choose');
    for (let i = 0; i < 4; i++) await settle();
    const html = hq.calendarOpsPanelHTML();
    assert.match(html, /Choose the calendars Ori reads\./);
    assert.match(html, /data-cmd-id="bdays" checked/);
    assert.doesNotMatch(html, QUESTION);
  });
});

test('Calendar station: Allow access on a saved connection reads the station again, no card', async () => {
  const originalFetch = globalThis.fetch;
  const stub = macStationFetch({
    'POST /api/calendar-ops/setup/mac-access': { access: 'allowed' },
    'GET /api/calendar-ops/home-portal-summary': {
      source: 'mac',
      state: 'ready',
      event_count: 2,
      conflict_count: 0,
      next_meeting: { title: 'Standup', start_time: '2026-12-07T09:00:00Z' }
    }
  });
  globalThis.fetch = stub.fetch;
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.statModalSection = 'calendar-ops';
    hq.renderStatModalBody = () => {};
    hq._calendarOpsPortal = macPortal({
      source: 'mac',
      macOffered: false,
      state: 'access_not_asked'
    });
    assert.match(hq.calendarOpsPanelHTML(), /Ori needs calendar access again\./);
    hq.handleStatModalAction('calendar-reallow');
    await settle();
    await settle();
    await settle();
    assert.deepEqual(stub.calls, [
      'POST /api/calendar-ops/setup/mac-access',
      'GET /api/calendar-ops/home-portal-summary'
    ]);
    assert.match(hq.calendarOpsPanelHTML(), /Standup/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Calendar station: access denied before connecting offers Privacy settings, not Connect calendar', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  hq._calendarOpsPortal = macPortal({ macAccess: 'denied' });
  const html = hq.calendarOpsPanelHTML();
  assert.match(html, /Calendar access is off for Ori\./);
  assert.match(html, /href="x-apple\.systempreferences:[^"]*Privacy_Calendars"/);
  assert.doesNotMatch(html, /data-cmd-modal-action="calendar-connect"/);
  assert.equal(hq.hqCalendarOpsStationState().sign, 'Access off');
});

test('Calendar station keeps today’s panel where the Mac connection cannot work and for Calendar Ops', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  hq._calendarOpsPortal = macPortal({ macOffered: false });
  let html = hq.calendarOpsPanelHTML();
  assert.match(html, /<h3 class="ws-cmd-modal-title">Calendar Ops<\/h3>/);
  assert.match(html, /calendar-ops-setup">Connect calendar</);
  assert.doesNotMatch(html, /calendar-connect"/);
  assert.equal(hq.hqStationRegistry().find(s => s.key === 'calendar-ops').label, 'Calendar Ops');

  // A ready Calendar Ops workspace wins even on a Mac: every surface as before.
  hq._calendarOpsPortal = macPortal({
    source: 'calendar_ops',
    hasWorkspace: true,
    calendarWorkspaceSlug: 'calendar-ops',
    state: 'ready',
    eventCount: 1
  });
  html = hq.calendarOpsPanelHTML();
  assert.match(html, /Open Calendar Ops/);
  assert.doesNotMatch(html, /calendar-disconnect/);
});

test('Calendar Ops open action navigates to the resolved workspace with panel=calendar', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = { location: { assign: target => opened.push(target) } };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.statModalSection = 'calendar-ops';
    hq._calendarOpsPortal = {
      workspaceID: 'hq-1',
      calendarWorkspaceID: 'workspace-uuid',
      calendarWorkspaceSlug: 'calendar-ops'
    };
    let closed = 0;
    hq.closeStatModal = () => {
      closed += 1;
    };
    hq.handleStatModalAction('calendar-ops-open');
    assert.equal(closed, 1);
    assert.deepEqual(opened, ['/workspaces/calendar-ops?panel=calendar']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('hqStationDefaultPosition stacks deterministically down the right edge', () => {
  const hq = makeHQCommandView();
  const first = hq.hqStationDefaultPosition(0);
  const second = hq.hqStationDefaultPosition(1);
  // Same right-edge column, stacked downward in registry order (FR7).
  assert.equal(first.x, 0.9);
  assert.equal(second.x, 0.9);
  assert.ok(second.y > first.y, 'later slots stack below earlier ones');
  // Always in-field.
  for (const pos of [first, second]) {
    assert.ok(pos.x >= 0 && pos.x <= 1);
    assert.ok(pos.y >= 0 && pos.y <= 1);
  }
});

test('hqStationPosition uses the saved position, clamps it, and falls back safely', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    // No layout → default slot (FR7).
    const noLayout = makeHQCommandView();
    assert.deepEqual(
      noLayout.hqStationPosition('watchtower'),
      noLayout.hqStationDefaultPosition(0)
    );
    assert.deepEqual(noLayout.hqStationPosition('email'), noLayout.hqStationDefaultPosition(1));

    // Saved in-bounds position is used verbatim.
    const saved = makeHQCommandView({
      layout: { station_positions: { email: { x: 0.42, y: 0.66 } } }
    });
    assert.deepEqual(saved.hqStationPosition('email'), { x: 0.42, y: 0.66 });

    // Out-of-bounds saved position is clamped to [0,1] (FR11).
    const oob = makeHQCommandView({
      layout: { station_positions: { watchtower: { x: 1.8, y: -0.5 } } }
    });
    assert.deepEqual(oob.hqStationPosition('watchtower'), { x: 1, y: 0 });

    // Corrupt (non-finite) saved position falls back to the default (FR13).
    const corrupt = makeHQCommandView({
      layout: { station_positions: { watchtower: { x: 'nope', y: null } } }
    });
    assert.deepEqual(corrupt.hqStationPosition('watchtower'), corrupt.hqStationDefaultPosition(0));
  } finally {
    globalThis.window = originalWindow;
  }
});

test('renderMapHQStations emits fractional coordinates as CSS custom props and ignores unknown keys', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    // Saved email position, plus a stale/unknown key that must be ignored (FR13).
    const hq = makeHQCommandView({
      layout: {
        station_positions: {
          email: { x: 0.5, y: 0.25 },
          journal: { x: 0.1, y: 0.1 }
        }
      }
    });
    const html = hq.renderMapHQStations();
    assert.match(html, /--station-x:50\.00%/);
    assert.match(html, /--station-y:25\.00%/);
    // Every registered station renders (the four HQ stations and Notes); the
    // unknown key contributes nothing.
    assert.doesNotMatch(html, /data-cmd-hq-station="journal"/);
    assert.equal((html.match(/data-cmd-hq-station=/g) || []).length, 5);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Daily Brief station is last, so the other HQ stations keep their default slots', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    assert.deepEqual(
      hq.hqStationRegistry().map(station => station.key),
      ['watchtower', 'email', 'calendar-ops', 'daily-brief']
    );
    // The three stations that existed before still stack from the first slot.
    ['watchtower', 'email', 'calendar-ops'].forEach((key, slot) => {
      assert.deepEqual(hq.hqStationPosition(key), hq.hqStationDefaultPosition(slot));
    });
    // The new one takes the fourth: x 0.9, y 0.22 + 3 × 0.17.
    const brief = hq.hqStationPosition('daily-brief');
    assert.equal(brief.x, 0.9);
    assert.ok(Math.abs(brief.y - 0.73) < 1e-9);

    // It can be dragged like the others: a saved position wins.
    const moved = makeHQCommandView({
      id: 'hq-1',
      layout: { station_positions: { 'daily-brief': { x: 0.3, y: 0.4 } } }
    });
    assert.deepEqual(moved.hqStationPosition('daily-brief'), { x: 0.3, y: 0.4 });
  } finally {
    globalThis.window = originalWindow;
  }
});

test('new HQ membership filters both grounds and Overview, not dispatch or workspace contributions', () => {
  const hq = makeHQCommandView({
    id: 'new',
    shared_data: { hq_built_stations: [] },
    layout: { station_positions: { email: { x: 0.2, y: 0.1 } } }
  });
  hq.workspaceStationRegistry = () => [{ key: 'file-janitor', label: 'Filing', state: () => ({}) }];
  assert.deepEqual(
    hq.visibleStationRegistry().map(s => s.key),
    ['file-janitor', 'second-brain']
  );
  assert.deepEqual(
    hq.hqCards().map(s => s.key),
    ['file-janitor']
  );
  let opened = false;
  hq.openDailyBriefPanel = () => {
    opened = true;
  };
  hq.runHQStationAction('daily-brief');
  assert.ok(opened, 'a valid deep link still dispatches');
  hq.page.workspace.shared_data.hq_built_stations.push('calendar-ops');
  assert.ok(hq.hqCards().some(s => s.key === 'calendar-ops'));
});

test('only the designated Personal HQ has a Daily Brief station', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    assert.ok(hq.mapStationRegistry().some(station => station.key === 'daily-brief'));
    hq.activeRailSection = 'stations';
    assert.match(hq.renderStationsRailPanel(), /data-cmd-hq-station="daily-brief"/);

    const plain = makeHQCommandView({ id: 'ws-1', designation: '' });
    assert.equal(
      plain.mapStationRegistry().some(station => station.key === 'daily-brief'),
      false
    );
    assert.doesNotMatch(plain.renderMapHQStations(), /daily-brief/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Daily Brief station draws the briefing building and names its status', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceBuildingArt: {
      svgForVariant: (variant, options) =>
        '<svg data-building-variant="' + variant + '" data-context="' + options.context + '"></svg>'
    }
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq._dailyBriefStation = {
      workspaceID: 'hq-1',
      status: 'ready',
      generation: 'running',
      revision: null,
      config: null,
      paused: false
    };
    const html = hq.renderMapHQStations();
    assert.match(html, /data-cmd-hq-station="daily-brief" data-station-visual="briefing"/);
    assert.match(html, /data-building-variant="briefing" data-context="station"/);
    assert.match(
      html,
      /aria-label="Daily Brief station, Preparing…, the Daily Brief is being prepared"/
    );
  } finally {
    globalThis.window = originalWindow;
  }
});

test('Daily Brief station status covers loading, each brief state, and a failed read', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  assert.deepEqual(hq.hqDailyBriefStationState(), {
    value: 'Loading…',
    description: 'loading the Daily Brief',
    tone: 'loading'
  });

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date());
  const config = {
    timezone: 'UTC',
    schedule_enabled: true,
    schedule_time: '08:00',
    schedule_days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']
  };
  hq._dailyBriefStation = {
    workspaceID: 'hq-1',
    status: 'ready',
    generation: 'succeeded',
    revision: { id: 'rev-1', local_date: today, generated_at: today + 'T08:02:00Z' },
    config,
    paused: false
  };
  assert.match(hq.hqDailyBriefStationState().value, /^Ready · 8:02\sAM$/);
  assert.equal(hq.hqDailyBriefStationState().tone, 'clear');

  hq._dailyBriefStation.generation = 'running';
  assert.equal(hq.hqDailyBriefStationState().value, 'Preparing…');

  hq._dailyBriefStation.generation = 'failed';
  assert.equal(hq.hqDailyBriefStationState().value, 'Failed');
  assert.equal(hq.hqDailyBriefStationState().tone, 'degraded');

  hq._dailyBriefStation.generation = 'idle';
  hq._dailyBriefStation.revision = null;
  hq._dailyBriefStation.paused = true;
  assert.equal(hq.hqDailyBriefStationState().value, 'Check-ins paused');

  hq._dailyBriefStation.paused = false;
  hq._dailyBriefStation.config = { ...config, schedule_enabled: false };
  assert.equal(hq.hqDailyBriefStationState().value, 'Not scheduled');

  hq._dailyBriefStation.status = 'error';
  assert.equal(hq.hqDailyBriefStationState().value, 'Unavailable');
  assert.equal(hq.hqDailyBriefStationState().tone, 'degraded');
});

test('the Daily Brief station reads the brief status, current brief, schedule, and pause state', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'UTC' }).format(new Date());
  const bodies = {
    '/api/personal-hq/brief/status': { status: 'idle' },
    '/api/personal-hq/brief/current': {
      revision: { id: 'rev-1', local_date: today, generated_at: today + 'T08:02:00Z' }
    },
    '/api/personal-hq/brief/config': { config: { timezone: 'UTC', schedule_enabled: true } },
    '/api/personal-assistant': { personal_assistant: { state: 'paused' } }
  };
  globalThis.fetch = async url => {
    calls.push(url);
    return { ok: true, json: async () => bodies[url] };
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.active = true;
    let renders = 0;
    hq.render = () => {
      renders += 1;
    };
    hq.hqDailyBriefStationState();
    assert.equal(hq.dailyBriefStationData().status, 'loading');

    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(calls.sort(), Object.keys(bodies).sort());
    const data = hq.dailyBriefStationData();
    assert.equal(data.status, 'ready');
    assert.equal(data.paused, true);
    assert.equal(renders, 1);
    assert.match(hq.hqDailyBriefStationState().value, /^Ready · 8:02\sAM$/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a failed brief read degrades the station, and a missing assistant read does not', async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async url =>
      url === '/api/personal-assistant'
        ? { ok: false, status: 503 }
        : { ok: true, json: async () => ({ status: 'idle', revision: null, config: null }) };
    const lenient = makeHQCommandView({ id: 'hq-1' });
    lenient.active = true;
    lenient.render = () => {};
    lenient.hqDailyBriefStationState();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(lenient.dailyBriefStationData().status, 'ready');
    assert.equal(lenient.dailyBriefStationData().paused, false);

    globalThis.fetch = async () => ({ ok: false, status: 500 });
    const failed = makeHQCommandView({ id: 'hq-1' });
    failed.active = true;
    failed.render = () => {};
    failed.hqDailyBriefStationState();
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(failed.dailyBriefStationData().status, 'error');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('activating the Daily Brief station opens its panel', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  const opened = [];
  hq.openStatModal = (section, trigger) => opened.push([section, trigger]);
  hq.requestDailyBriefStationData = () => {};
  const trigger = { id: 'station-button' };
  hq.runHQStationAction('daily-brief', trigger);
  assert.deepEqual(opened, [['daily-brief', trigger]]);
  assert.deepEqual(hq.statSectionMeta('daily-brief'), { title: 'Daily Brief', addLabel: '' });
});

test('?station=daily-brief opens the panel once the workspace has loaded, then leaves the address bar', () => {
  const originalWindow = globalThis.window;
  const replaced = [];
  globalThis.window = {
    location: { href: 'http://ori.local/workspaces/my-hq?mode=map&station=daily-brief' },
    history: { state: { kept: true }, replaceState: (...args) => replaced.push(args) }
  };
  try {
    const hq = makeHQCommandView();
    hq._bootStation = 'daily-brief';
    const opened = [];
    hq.openDailyBriefPanel = trigger => opened.push(trigger);

    // No workspace id yet: nothing opens, and the link is still pending.
    hq.applyStationDeepLink();
    assert.deepEqual(opened, []);
    assert.equal(hq._bootStation, 'daily-brief');

    hq.page.workspace.id = 'hq-1';
    hq.applyStationDeepLink();
    assert.deepEqual(opened, [null]);
    assert.deepEqual(replaced, [[{ kept: true }, '', '/workspaces/my-hq?mode=map']]);

    // Once applied it never opens again.
    hq.applyStationDeepLink();
    assert.equal(opened.length, 1);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('?station=daily-brief on a workspace that is not the Personal HQ opens nothing', () => {
  const originalWindow = globalThis.window;
  const replaced = [];
  globalThis.window = {
    location: { href: 'http://ori.local/workspaces/other?station=daily-brief' },
    history: { state: null, replaceState: (...args) => replaced.push(args) }
  };
  try {
    const plain = makeHQCommandView({ id: 'ws-1', designation: '' });
    plain._bootStation = 'daily-brief';
    const opened = [];
    plain.openDailyBriefPanel = trigger => opened.push(trigger);
    plain.applyStationDeepLink();
    assert.deepEqual(opened, []);
    // The stray parameter is still taken off the address bar.
    assert.deepEqual(replaced, [[null, '', '/workspaces/other']]);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('clicking the Email station opens the HQ email setup modal', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = {
    OriHQEmailSetup: { isHQ: true, connected: true, open: () => opened.push('opened') }
  };
  try {
    const hq = makeHQCommandView();
    hq.runHQStationAction('email');
    assert.deepEqual(opened, ['opened']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('HQ station click delegation dispatches through the registry', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = {
    OriHQEmailSetup: { isHQ: true, connected: true, open: () => opened.push('opened') }
  };
  try {
    const mapRoot = makeListenerRoot();
    const hq = makeHQCommandView();
    Object.assign(hq, {
      container: {
        querySelector(selector) {
          return selector === '.ws-cmd-map-shell' ? mapRoot : null;
        }
      }
    });
    hq.bindOperationsMap();

    mapRoot.listener({
      target: {
        closest(selector) {
          return selector === '[data-cmd-hq-station]'
            ? { getAttribute: name => (name === 'data-cmd-hq-station' ? 'email' : '') }
            : null;
        }
      }
    });

    assert.deepEqual(opened, ['opened']);
  } finally {
    globalThis.window = originalWindow;
  }
});

// ---------- the note inventory: only the map's Notes building opens it ----------

// A station element as the map's click delegation sees it.
function stationElement(key, className) {
  return {
    classList: { contains: name => String(className).split(/\s+/).includes(name) },
    getAttribute: name => (name === 'data-cmd-hq-station' ? key : null)
  };
}

function notesMapClick(hq, element) {
  hq.notesState().secondBrain = { status: 'connected' };
  const mapRoot = makeListenerRoot();
  hq.container = { querySelector: selector => (selector === '.ws-cmd-map-shell' ? mapRoot : null) };
  hq.bindOperationsMap();
  mapRoot.listener({
    target: { closest: selector => (selector === '[data-cmd-hq-station]' ? element : null) }
  });
}

test('the Free Notes building and the Flow Notes node open the inventory; other station rows keep /my-notes', () => {
  const originalWindow = globalThis.window;
  const navigated = [];
  globalThis.window = { location: { assign: path => navigated.push(path) } };
  try {
    for (const className of ['ws-cmd-map-hq-station', 'ws-cmd-flow-node is-clear']) {
      const hq = makeHQCommandView({ id: 'hq-1' });
      const opened = [];
      hq.openNoteInventory = trigger => opened.push(trigger);
      const element = stationElement('second-brain', className);
      notesMapClick(hq, element);
      assert.deepEqual(opened, [element], className + ' opens the inventory with itself as opener');
    }
    assert.deepEqual(navigated, [], 'the map never navigates for Notes');

    // A station row that happens to sit in the map shell is not a building.
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.openNoteInventory = () => assert.fail('only a map building opens the inventory');
    notesMapClick(hq, stationElement('second-brain', 'ws-cmd-resource-row'));
    assert.deepEqual(navigated, ['/my-notes']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('dispatch: only surface "map" takes the Notes mapAction; every other caller goes to /my-notes', () => {
  const originalWindow = globalThis.window;
  const navigated = [];
  globalThis.window = { location: { assign: path => navigated.push(path) } };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    const opened = [];
    hq.notesState().secondBrain = { status: 'connected' };
    hq.openNoteInventory = trigger => opened.push(trigger || 'none');
    hq.runHQStationAction('second-brain', 'tile', { surface: 'map' });
    hq.runHQStationAction('second-brain', 'rail-row');
    hq.runHQStationAction('second-brain', 'card', { surface: '' });
    assert.deepEqual(opened, ['tile']);
    assert.deepEqual(navigated, ['/my-notes', '/my-notes']);
    // A station without a mapAction answers the map with its ordinary action.
    const memory = [];
    hq.mapStationRegistry = () => [{ key: 'memory', action: t => memory.push(t) }];
    hq.runHQStationAction('memory', 'tile', { surface: 'map' });
    assert.deepEqual(memory, ['tile']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('an ordinary workspace has no Notes station, so the map dispatches no inventory', () => {
  const originalWindow = globalThis.window;
  const navigated = [];
  globalThis.window = { location: { assign: path => navigated.push(path) } };
  try {
    const plain = makeHQCommandView({ id: 'ws-1', designation: '' });
    assert.equal(plain.isPersonalHQ(), false);
    plain.openStatModal = () => assert.fail('no inventory outside the Personal HQ');
    plain.runHQStationAction('second-brain', 'tile', { surface: 'map' });
    plain.openNoteInventory('tile');
    assert.ok(!plain.mapStationRegistry().some(entry => entry.key === 'second-brain'));
    assert.deepEqual(navigated, []);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a drag of the Notes building never opens the inventory', () => {
  const hq = makeHQCommandView({ id: 'hq-1' });
  const opened = [];
  hq.openNoteInventory = trigger => opened.push(trigger);
  hq._suppressStationClick = true;
  const element = stationElement('second-brain', 'ws-cmd-map-hq-station');
  notesMapClick(hq, element);
  assert.deepEqual(opened, [], 'the click a completed drag synthesizes is swallowed');
  notesMapClick(hq, element);
  assert.deepEqual(opened, [element], 'a plain click after it still opens');
});

test('the legacy ?station=second-brain link still replaces itself with /my-notes', () => {
  const originalWindow = globalThis.window;
  const replaced = [];
  globalThis.window = {
    location: {
      href: 'http://x/workspaces/hq?station=second-brain',
      replace: p => replaced.push(p)
    },
    history: { replaceState: () => assert.fail('no history entry is rewritten') }
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.openNoteInventory = () => assert.fail('a link is not a map click');
    hq._bootStation = 'second-brain';
    hq.applyStationDeepLink();
    assert.deepEqual(replaced, ['/my-notes']);
  } finally {
    globalThis.window = originalWindow;
  }
});

// The stat modal with a real element tree: open from the map, repaint, close.
function noteInventoryPage({ secondBrain } = {}) {
  const doc = makeTreeDoc();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const building = doc.createElement('button');
  building.className = 'ws-cmd-map-hq-station';
  building.setAttribute('data-cmd-hq-station', 'second-brain');
  container.appendChild(building);
  const hq = makeHQCommandView({ id: 'hq-1' });
  hq.container = container;
  hq._notes = {
    hqWorkspaceID: 'hq-1',
    status: secondBrain ? 'ready' : 'loading',
    secondBrain: secondBrain || null
  };
  // The tree's innerHTML does not parse markup, so the shell is built here.
  hq.ensureStatModal = function () {
    if (this.statModalEl) return this.statModalEl;
    const el = doc.createElement('div');
    el.hidden = true;
    const panel = doc.createElement('div');
    panel.className = 'ws-cmd-modal-panel';
    el.appendChild(panel);
    doc.body.appendChild(el);
    this.statModalEl = el;
    return el;
  };
  const calls = [];
  const root = doc.createElement('section');
  root.setAttribute('data-note-inventory', '');
  hq._noteInventory = {
    hqWorkspaceID: '',
    ensureRoot: () => root,
    open(options) {
      this.hqWorkspaceID = options.hqWorkspaceID;
      calls.push(['open', options]);
    },
    close: () => calls.push(['close'])
  };
  return { doc, container, building, hq, root, calls };
}

test('opening Notes from the map mounts the inventory over it and closing returns to the rebuilt building, URL untouched', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const history = [];
  const coordinator = new OverlayCoordinator({
    setInert() {},
    releaseInert() {},
    trapFocus() {},
    restoreFocus: trigger => trigger.focus()
  });
  const vault = { status: 'connected', source: { name: 'Demo Notes', origin: 'created_by_ori' } };
  const { doc, container, building, hq, root, calls } = noteInventoryPage({ secondBrain: vault });
  globalThis.document = doc;
  globalThis.window = {
    workspaceOverlayCoordinator: coordinator,
    history: {
      pushState: () => history.push('push'),
      replaceState: () => history.push('replace')
    },
    location: { assign: p => history.push(p), replace: p => history.push(p) }
  };
  try {
    hq.runHQStationAction('second-brain', building, { surface: 'map' });
    assert.equal(hq.statModalSection, 'second-brain');
    assert.deepEqual(calls, [['open', { hqWorkspaceID: 'hq-1', known: vault }]]);
    const panel = hq.statModalEl.querySelector('.ws-cmd-modal-panel');
    assert.equal(root.parentNode, panel, 'the inventory is inside the modal');
    assert.equal(panel.getAttribute('aria-label'), 'Note inventory');
    assert.equal(hq.statModalEl.hidden, false);
    assert.equal(coordinator.activeModal()?.id, 'workspace-command-manager', 'one overlay');
    assert.equal(doc.activeElement, panel, 'keyboard focus is inside');

    // A repaint behind it leaves the same inventory element in place.
    hq.renderStatModalBody();
    assert.equal(root.parentNode, panel);

    // The badge re-read rebuilt the building while the inventory was open.
    container.children.splice(container.children.indexOf(building), 1);
    building.parentNode = null;
    building.isConnected = false;
    const rebuilt = doc.createElement('button');
    rebuilt.className = 'ws-cmd-map-hq-station';
    rebuilt.setAttribute('data-cmd-hq-station', 'second-brain');
    container.appendChild(rebuilt);

    hq.closeStatModal();
    assert.equal(hq.statModalSection, '');
    assert.equal(hq.statModalEl.hidden, true);
    assert.deepEqual(calls.at(-1), ['close'], 'closing cancels inventory work');
    assert.equal(doc.activeElement, rebuilt, 'focus is back on the visible Notes building');
    assert.equal(coordinator.modalCount(), 0);
    assert.deepEqual(history, [], 'no navigation and no history entry');
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('without a settled map answer the inventory reads the connection itself', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const { doc, building, hq, calls } = noteInventoryPage();
  globalThis.document = doc;
  globalThis.window = {
    workspaceOverlayCoordinator: new OverlayCoordinator({})
  };
  try {
    hq.openNoteInventory(building);
    assert.deepEqual(calls, [['open', { hqWorkspaceID: 'hq-1', known: null }]]);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

test('an inventory opened for another HQ is closed, not shown, when the page has moved on', () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  const coordinator = new OverlayCoordinator({});
  const { doc, building, hq, root, calls } = noteInventoryPage({
    secondBrain: { status: 'not_connected' }
  });
  globalThis.document = doc;
  globalThis.window = { workspaceOverlayCoordinator: coordinator };
  try {
    hq.openNoteInventory(building);
    assert.equal(hq.statModalSection, 'second-brain');
    hq.page.workspace.id = 'hq-2';
    hq.renderStatModalBody();
    assert.notEqual(root.parentNode, hq.statModalEl.querySelector('.ws-cmd-modal-panel'));
    assert.equal(hq.statModalSection, '');
    assert.equal(hq.statModalEl.hidden, true);
    assert.ok(calls.some(([name]) => name === 'close'));
    assert.equal(coordinator.modalCount(), 0);
  } finally {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  }
});

// ---------- HQ station drag-to-place (FR9-FR11) ----------

test('stationDragExceedsThreshold treats travel past ~5px as a drag', () => {
  const hq = makeHQCommandView();
  assert.equal(hq.stationDragExceedsThreshold(0, 0), false);
  assert.equal(hq.stationDragExceedsThreshold(3, 3), false); // ~4.24px
  assert.equal(hq.stationDragExceedsThreshold(5, 5), true); // ~7.07px
  assert.equal(hq.stationDragExceedsThreshold(6, 0), true);
  assert.equal(hq.stationDragExceedsThreshold(-6, 0), true);
});

test('stationPointToFraction maps a client point to a clamped [0,1] fraction', () => {
  const hq = makeHQCommandView();
  const rect = { left: 100, top: 50, width: 200, height: 400 };
  // Center of the field → (0.5, 0.5).
  assert.deepEqual(hq.stationPointToFraction(200, 250, rect), { x: 0.5, y: 0.5 });
  // Beyond the top-left and bottom-right corners clamps to the edges (FR11).
  assert.deepEqual(hq.stationPointToFraction(-500, -500, rect), { x: 0, y: 0 });
  assert.deepEqual(hq.stationPointToFraction(9999, 9999, rect), { x: 1, y: 1 });
  // Degenerate (zero-size) rect never divides by zero.
  assert.deepEqual(hq.stationPointToFraction(10, 10, { left: 0, top: 0, width: 0, height: 0 }), {
    x: 0,
    y: 0
  });
});

test('a completed drag suppresses the trailing click; a plain click still opens the action', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = {
    OriHQEmailSetup: { isHQ: true, connected: true, open: () => opened.push('opened') }
  };
  try {
    const mapRoot = makeListenerRoot();
    const hq = makeHQCommandView();
    Object.assign(hq, {
      container: {
        querySelector: selector => (selector === '.ws-cmd-map-shell' ? mapRoot : null)
      }
    });
    hq.bindOperationsMap();

    const clickEvent = {
      target: {
        closest: selector =>
          selector === '[data-cmd-hq-station]'
            ? { getAttribute: name => (name === 'data-cmd-hq-station' ? 'email' : '') }
            : null
      }
    };

    // Emulate the flag a completed drag sets: the trailing click is swallowed
    // and the flag is consumed (FR9).
    hq._suppressStationClick = true;
    mapRoot.listener(clickEvent);
    assert.deepEqual(opened, []);
    assert.equal(hq._suppressStationClick, false);

    // The next plain click opens the station action.
    mapRoot.listener(clickEvent);
    assert.deepEqual(opened, ['opened']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('handleStationPointerUp after a real drag flags click-suppression and persists', async () => {
  const originalWindow = globalThis.window;
  const puts = [];
  globalThis.window = { OriHQEmailSetup: { isHQ: true, connected: false } };
  // Capture the persistence PUT rather than hitting the network.
  globalThis.fetch = async (url, opts) => {
    puts.push({ url, body: JSON.parse(opts.body) });
    return { ok: true, status: 200 };
  };
  try {
    const world = {
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 500 })
    };
    const stationEl = {
      classList: { add() {}, remove() {} },
      style: { setProperty() {} },
      setPointerCapture() {},
      releasePointerCapture() {}
    };
    const hq = makeHQCommandView({ id: 'hq-1' });
    let renders = 0;
    Object.assign(hq, {
      container: { querySelector: selector => (selector === '.ws-cmd-map-world' ? world : null) },
      render() {
        renders++;
      }
    });

    // Simulate a press that crosses the threshold and drops at (250, 125) →
    // fractional (0.25, 0.25).
    hq._stationDrag = {
      key: 'email',
      el: stationEl,
      startX: 500,
      startY: 250,
      pointerId: 1,
      moved: false,
      lastFraction: null
    };
    hq.handleStationPointerMove({ clientX: 250, clientY: 125 });
    assert.equal(hq._stationDrag.moved, true, 'crossing the threshold enters drag mode');
    assert.equal(hq._stationDragActive, true);

    hq.handleStationPointerUp({ type: 'pointerup' });
    assert.equal(hq._suppressStationClick, true, 'a completed drag suppresses the click');
    assert.equal(hq._stationDragActive, false);
    assert.ok(renders >= 1, 'the drop re-renders after committing the position');

    // Let the async persist settle.
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(puts.length, 1);
    assert.equal(puts[0].url, '/api/orchestration/workspace/station-layout');
    assert.equal(puts[0].body.workspace_id, 'hq-1');
    assert.deepEqual(puts[0].body.station_positions.email, { x: 0.25, y: 0.25 });
  } finally {
    globalThis.window = originalWindow;
    delete globalThis.fetch;
  }
});

test('an under-threshold press is not a drag and leaves the click to open the action', () => {
  const hq = makeHQCommandView();
  const stationEl = {
    classList: { add() {}, remove() {} },
    style: { setProperty() {} }
  };
  let rendered = false;
  Object.assign(hq, {
    container: { querySelector: () => null },
    render() {
      rendered = true;
    }
  });
  hq._stationDrag = {
    key: 'email',
    el: stationEl,
    startX: 100,
    startY: 100,
    pointerId: 1,
    moved: false,
    lastFraction: null
  };
  // Tiny travel — below threshold — never enters drag mode.
  hq.handleStationPointerMove({ clientX: 102, clientY: 101 });
  assert.equal(hq._stationDrag.moved, false);
  hq.handleStationPointerUp({ type: 'pointerup' });
  assert.equal(hq._suppressStationClick, undefined, 'no drag → no click suppression');
  assert.equal(rendered, false, 'a non-drag never triggers a persist/render');
});

test('mapInventoryGroups never includes an email entry (station is its only home)', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriHQEmailSetup: { isHQ: true, connected: true, address: 'me@example.com' }
  };
  try {
    const hq = makeHQCommandView();
    const keys = hq.mapInventoryGroups().map(group => group.key);
    assert.equal(keys.includes('email'), false);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the HQ calls its workspace notes "Workspace notes"; other workspaces keep "Notes"', () => {
  const hq = makeHQCommandView();
  const hqNotes = hq.mapInventoryGroups().find(group => group.key === 'notes');
  assert.equal(hqNotes.label, 'Workspace notes');

  const plain = Object.create(WorkspaceCommandView.prototype);
  Object.assign(plain, { page: { workspace: {}, notes: [] } });
  const plainNotes = plain.mapInventoryGroups().find(group => group.key === 'notes');
  assert.equal(plainNotes.label, 'Notes');
});

test('the Memory panel says what it is under its title, pointing at Notes only in the HQ', () => {
  const hq = makeHQCommandView();
  const html = hq.statModalHTML('memory');
  assert.ok(
    html.includes(
      '</header><p class="ws-panel-one-liner" data-memory-one-liner>Decisions, preferences, and rules agents should follow in this workspace. Saving something in My Notes does not add it to agent memory.</p>'
    ),
    html
  );
  hq.page.workspace = {};
  const plain = hq.statModalHTML('memory');
  assert.ok(
    plain.includes(
      '>Decisions, preferences, and rules agents should follow in this workspace.</p>'
    ),
    plain
  );
});

test('openRailItem no longer special-cases an "email" section', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = {
    OriHQEmailSetup: { isHQ: true, connected: true, open: () => opened.push('opened') }
  };
  try {
    const hq = makeHQCommandView();
    // No page.workspaceDetail-style handlers wired for 'email' — if this were
    // still special-cased to open the modal, `opened` would be non-empty.
    hq.openRailItem('email', 'hq-email', '');
    assert.deepEqual(opened, []);
  } finally {
    globalThis.window = originalWindow;
  }
});

// ---------- HQ accent styling (FR15/FR16) ----------

test('renderOperationsMap adds is-hq to the map shell only for the designated HQ', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    selectedAgentKey: '',
    activeMapWindow: '',
    mapInventorySection: '',
    activeSystemTab: 'memory',
    page: {
      workspace: { id: 'ws-1', designation: 'personal_hq', mcp_bindings: [], skill_bindings: [] },
      tasks: [],
      buildAgentGroups: () => []
    }
  });
  // With Flow selected, stations are lane nodes, not buildings.
  commandView.mapArrangement = 'flow';
  commandView.mapArrangementFor = 'ws-1';
  const flowHTML = commandView.renderOperationsMap();
  assert.match(flowHTML, /ws-cmd-map-shell is-hq is-flow/);
  assert.match(flowHTML, /class="ws-cmd-flow-node[^"]*" data-cmd-hq-station="email"/);
  assert.doesNotMatch(flowHTML, /ws-cmd-map-hq-station/);

  // In Free, the station structure renders on the map world surface (FR6).
  commandView.mapArrangement = 'free';
  commandView.mapArrangementFor = 'ws-1';
  const hqHTML = commandView.renderOperationsMap();
  assert.match(hqHTML, /ws-cmd-map-shell is-hq"/);
  assert.match(hqHTML, /ws-cmd-map-hq-station/);
  assert.match(hqHTML, /data-cmd-hq-station="email"/);

  commandView.page = {
    workspace: { id: 'ws-2', mcp_bindings: [], skill_bindings: [] },
    tasks: [],
    buildAgentGroups: () => []
  };
  const plainHTML = commandView.renderOperationsMap();
  assert.doesNotMatch(plainHTML, /is-hq/);
  // A non-HQ map gets no HQ stations (FR16), only its own Memory and Notes.
  assert.deepEqual(
    [
      ...plainHTML.matchAll(/class="ws-cmd-map-hq-station[^"]*" data-cmd-hq-station="([^"]+)"/g)
    ].map(match => match[1]),
    ['memory', 'workspace-notes', 'workspace-stored']
  );
});

test('commandBarHTML shows the Personal HQ badge in both Command modes', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    viewMode: 'map',
    page: {
      workspaceId: 'hq-1',
      workspace: {
        name: 'My Personal HQ',
        designation: 'personal_hq',
        description: '',
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [],
      buildAgentGroups: () => []
    }
  });

  const mapHTML = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );
  assert.match(mapHTML, /ws-cmd-hq-badge/);
  assert.match(mapHTML, />Personal HQ</);

  // Details mode now carries HQ surface (the Stations rail panel), so the
  // badge shows there too (FR15).
  commandView.viewMode = 'details';
  const detailsHTML = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );
  assert.match(detailsHTML, /ws-cmd-hq-badge/);
  assert.match(detailsHTML, />Personal HQ</);
});

test('commandBarHTML omits the Personal HQ badge for non-HQ workspaces in both modes', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    identityExpanded: false,
    identityEditMode: '',
    viewMode: 'map',
    page: {
      workspaceId: 'plain-1',
      workspace: { name: 'Regular Project', description: '', mcp_bindings: [], skill_bindings: [] },
      tasks: [],
      buildAgentGroups: () => []
    }
  });

  const mapHTML = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );
  assert.doesNotMatch(mapHTML, /ws-cmd-hq-badge/);

  commandView.viewMode = 'details';
  const detailsHTML = commandView.commandBarHTML(
    commandView.page.workspace,
    commandView.page.workspace.name,
    'Guided',
    commandView.computeStats()
  );
  assert.doesNotMatch(detailsHTML, /ws-cmd-hq-badge/);
});

// ---------- HQ Details-mode Stations rail panel (FR14) ----------

test('renderStationsRailPanel renders one row per station only for HQ payloads', () => {
  const originalWindow = globalThis.window;
  globalThis.window = { OriHQEmailSetup: { isHQ: true, connected: false } };
  try {
    const hq = makeHQCommandView();
    // Portal has resolved: no Email Ops workspace → the CTA state.
    hq._emailOps = {
      hqWorkspaceID: hq.watchtowerWorkspaceID(),
      status: 'ready',
      exists: false,
      workspaceID: '',
      workspaceName: '',
      openFollowupCount: 0,
      error: ''
    };
    // Closed, Stations is a row like any other: a toggle with the count, no
    // "+" (nothing to create), and no station rows in the DOM.
    const closed = hq.renderStationsRailPanel();
    assert.match(closed, /<section class="ws-cmd-panel is-hq-stations">/);
    assert.match(closed, /data-cmd-manage-section="stations" aria-expanded="false"/);
    assert.match(closed, /id="ws-cmd-rail-title-stations">Stations</);
    assert.doesNotMatch(closed, /data-cmd-hq-station/);
    assert.doesNotMatch(closed, /ws-cmd-panel-action/);

    hq.activeRailSection = 'stations';
    const panel = hq.renderStationsRailPanel();
    assert.match(panel, /data-cmd-manage-section="stations" aria-expanded="true"/);
    assert.match(panel, /data-cmd-hq-station="watchtower"/);
    assert.match(panel, /data-cmd-hq-station="email"/);
    // State meta reuses the same state fn as the map structure.
    assert.match(panel, /ws-cmd-rail-m">Set up Email Ops</);
    // One control per station: the old header button that duplicated the
    // first station's row is gone.
    assert.equal((panel.match(/data-cmd-hq-station="watchtower"/g) || []).length, 1);

    // A workspace with no station at all renders nothing: not yet loaded, it
    // has no id and so no Memory station either.
    const plain = Object.create(WorkspaceCommandView.prototype);
    Object.assign(plain, { page: { workspace: {} } });
    assert.equal(plain.renderStationsRailPanel(), '');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the rail click delegation dispatches HQ station rows through the registry action', () => {
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = {
    OriHQEmailSetup: { isHQ: true, connected: true, open: () => opened.push('opened') }
  };
  try {
    const railRoot = makeListenerRoot();
    const hq = makeHQCommandView();
    Object.assign(hq, {
      container: {
        querySelector: selector => (selector === '.ws-cmd-rail' ? railRoot : null)
      }
    });
    hq.bindRail();

    railRoot.listener({
      target: {
        closest: selector =>
          selector === '[data-cmd-hq-station]'
            ? { getAttribute: name => (name === 'data-cmd-hq-station' ? 'email' : '') }
            : null
      }
    });

    assert.deepEqual(opened, ['opened']);
  } finally {
    globalThis.window = originalWindow;
  }
});

// ---------- Memory station (PRD memory-station) ----------

function makeMemoryCommandView(workspaceOverrides, extra) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: {
      workspace: { id: 'ws-1', mcp_bindings: [], skill_bindings: [], ...workspaceOverrides },
      tasks: [],
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      files: [],
      buildAgentGroups: () => []
    },
    selectedAgentKey: '',
    activeMapWindow: '',
    mapInventorySection: '',
    activeSystemTab: 'triggers',
    ...extra
  });
  return commandView;
}

function readyMemory(commandView, summary) {
  commandView._memoryStation = {
    workspaceID: commandView.workspaceId(),
    status: 'ready',
    summary: { count: 0, watching: 0, dropped: 0, overBudget: false, ...summary }
  };
}

const flush = () => new Promise(resolve => setTimeout(resolve, 0));

// Retire-workspace-resources section C: linked folders are buildings, drawn
// from a successful read, after every other building so none of them moves.
test('linked folders become buildings after the others, anchored first, four at most', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const dirs = names =>
      names.map(name => ({
        id: name,
        name,
        path: '/m/' + name,
        source: 'reference',
        access: 'write'
      }));
    const plain = makeMemoryCommandView();
    plain.page.directories = dirs(['Demos']);
    // Not read yet: no folder buildings, and Memory keeps its slot.
    assert.deepEqual(
      plain.mapStationRegistry().map(station => station.key),
      ['memory', 'workspace-notes', 'workspace-stored']
    );
    plain.page.directoriesLoaded = true;
    plain.page.directoriesLoadFailed = true;
    assert.deepEqual(
      plain.mapStationRegistry().map(station => station.key),
      ['memory', 'workspace-notes', 'workspace-stored']
    );
    plain.page.directoriesLoadFailed = false;
    plain.page.directories = [
      { id: 'own', name: 'studio', path: '/w/studio', source: 'reference', internal: true },
      ...dirs(['A', 'B', 'C', 'D', 'E'])
    ];
    assert.deepEqual(
      plain.mapStationRegistry().map(station => station.key),
      [
        'memory',
        'workspace-notes',
        'workspace-stored',
        'folder:A',
        'folder:B',
        'folder:C',
        'folder:D',
        'folders-more'
      ]
    );
    // A linked folder's report says so on its building, and on More folders for
    // a folder behind it; Report ready opens the report (link-folder-look).
    const station = key => plain.mapStationRegistry().find(entry => entry.key === key);
    let reports = [];
    plain.page.workspaceId = plain.workspaceId();
    plain.page.linkedLooks = { views: () => reports };
    assert.equal(station('folders-more').state().sign, '1 more');
    reports = [
      { link: 'A', state: 'looking', agent_name: 'M', folder_name: 'A' },
      { link: 'E', state: 'reported', agent_name: 'M', folder_name: 'E' }
    ];
    assert.equal(station('folder:A').state().sign, 'Looking…');
    assert.equal(station('folders-more').state().sign, 'Report ready');
    reports = [{ link: 'B', state: 'reported', agent_name: 'M', folder_name: 'B' }];
    const reviewed = [];
    plain.page.openLinkedReport = (link, trigger) => reviewed.push([link, trigger]);
    station('folder:B').action('button');
    assert.deepEqual(reviewed, [['B', 'button']]);
    // Each linked folder's row in Files has one look action (PRD 20).
    reports = [
      { link: 'A', state: 'looking' },
      { link: 'B', state: 'kept' }
    ];
    assert.equal(plain.linkedLookActionLabel('A'), 'View progress');
    assert.equal(plain.linkedLookActionLabel('B'), 'View report');
    assert.equal(plain.linkedLookActionLabel('C'), '');
    plain.page.workspace.link_access = { access: 'write', look: true };
    assert.equal(plain.linkedLookActionLabel('C'), 'Look around');
    plain.page.workspace.link_access = null;
    plain.page.linkedLooks = null;
    assert.deepEqual(plain.hqStationPosition('memory'), plain.hqStationDefaultPosition(0));
    const spots = ['folder:A', 'folder:B', 'folders-more'].map(key => plain.hqStationPosition(key));
    assert.ok(spots.every(spot => spot.x <= 0.25 && spot.y <= 0.7));
    // Saved positions win, as for every building (on a narrow ordinary map
    // CSS stands them all in rows under the commander's card instead).
    plain.page.workspace.layout = { station_positions: { 'folder:A': { x: 0.3, y: 0.4 } } };
    assert.deepEqual(plain.hqStationPosition('folder:A'), { x: 0.3, y: 0.4 });
    assert.match(
      plain.renderMapHQStations(plain.mapStationRegistry()),
      /data-cmd-hq-station="folder:A"[^>]*style="--station-x:30\.00%;--station-y:40\.00%"/
    );

    // The lists name stations, not folders.
    assert.deepEqual(
      plain.listedStationRegistry().map(station => station.key),
      ['memory', 'workspace-notes', 'workspace-stored']
    );

    // The anchored folder comes first and says so; a folder that is away keeps
    // its building and offers Relink.
    const anchored = makeMemoryCommandView({ anchor: { directory_reference_id: 'Inbox' } });
    anchored.page.directoriesLoaded = true;
    anchored.page.directories = [
      ...dirs(['Mixes']),
      {
        id: 'Inbox',
        name: 'Inbox',
        path: '/m/Inbox',
        source: 'reference',
        access: 'read',
        missing: true
      }
    ];
    const registry = anchored.mapStationRegistry();
    assert.deepEqual(
      registry.map(station => station.key),
      ['memory', 'workspace-notes', 'workspace-stored', 'folder:Inbox', 'folder:Mixes']
    );
    const relinked = [];
    anchored.page.promptRelinkDirectory = (id, source) => relinked.push([id, source]);
    const inbox = registry.find(station => station.key === 'folder:Inbox');
    assert.equal(inbox.state().sign, 'Folder not found');
    inbox.action({});
    assert.deepEqual(relinked, [['Inbox', 'reference']]);
    const opened = [];
    anchored.setCommandViewMode = mode => opened.push(mode);
    anchored.filesView = { revealLinked: id => opened.push(id) };
    registry.find(station => station.key === 'folder:Mixes').action({});
    assert.deepEqual(opened, ['files', 'Mixes']);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a linked folder’s building says what agents can do there, and to a screen reader', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const view = makeMemoryCommandView();
    view.page.directoriesLoaded = true;
    view.page.directories = [
      { id: 'w', name: 'Demos', path: '/m/Demos', source: 'reference', access: 'write' },
      { id: 'r', name: 'Old', path: '/m/Old', source: 'reference', access: 'read' }
    ];
    const html = view.renderMapHQStations(
      view.mapStationRegistry().filter(station => station.key.startsWith('folder:'))
    );
    assert.match(
      html,
      /data-cmd-hq-station="folder:w"[^>]*aria-label="Demos station, Linked folder"/
    );
    assert.match(
      html,
      /data-cmd-hq-station="folder:r"[^>]*aria-label="Old station, Linked folder · read only"/
    );
    assert.match(html, /ws-cmd-map-hq-station-state">Linked folder</);
    assert.match(html, /ws-cmd-map-hq-station-state">Linked folder · read only</);
  } finally {
    globalThis.window = originalWindow;
  }
});

// FR-16: after a link from the Add dialog, focus lands on the new building.
test('focus goes to the new folder’s building, or More folders past four', () => {
  const node = key => ({
    getAttribute: () => key,
    focus() {
      focused.push(key);
    }
  });
  const focused = [];
  const view = Object.create(WorkspaceCommandView.prototype);
  view.announceAdded = () => {};
  let buildings = [node('memory'), node('folder:d1')];
  view.container = {
    querySelectorAll: () => buildings,
    querySelector: () => node('add-button')
  };
  view.folderLinked({ id: 'd1' }, 'Linked Demos.');
  buildings = [node('memory'), node('folders-more')];
  view.folderLinked({ id: 'd9' }, 'Linked Ninth.');
  buildings = [];
  view.folderLinked({ id: 'd2' }, 'Linked Other.');
  assert.deepEqual(focused, ['folder:d1', 'folders-more', 'add-button']);
});

test('Notes and Stored in Ori stand after Memory and open their homes', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const view = makeMemoryCommandView();
    const station = key => view.mapStationRegistry().find(entry => entry.key === key);
    // Not read yet is not "nothing there".
    assert.equal(station('workspace-stored').state().tone, 'loading');
    assert.equal(station('workspace-notes').state().tone, 'loading');
    view.page.filesLoaded = true;
    assert.equal(station('workspace-stored').state().sign, 'No files yet');
    view.page.files = [{ id: 'f1' }, { id: 'f2' }];
    assert.equal(station('workspace-stored').state().sign, '2 files');
    view.page.filesLoadFailed = true;
    assert.equal(station('workspace-stored').state().tone, 'degraded');
    view.page.notesLoadedFor = 'ws-1';
    view.page.notes = [{ id: 'n1', name: 'Track list' }];
    assert.equal(station('workspace-notes').state().description, '1 note');
    assert.deepEqual(view.hqStationPosition('workspace-stored'), view.hqStationDefaultPosition(2));

    // Stored in Ori opens Files there; it never adds or copies anything.
    const calls = [];
    view.setCommandViewMode = mode => calls.push(['mode', mode]);
    view.filesView = {
      revealStoredFiles: () => calls.push(['stored']),
      revealNotes: () => calls.push(['notes'])
    };
    station('workspace-stored').action();
    assert.deepEqual(calls, [['mode', 'files'], ['stored']]);

    // Neither stands in the Personal HQ (its Notes station is My Notes).
    const hq = makeHQCommandView({ id: 'hq-1' });
    const keys = hq.mapStationRegistry().map(entry => entry.key);
    assert.ok(!keys.includes('workspace-notes') && !keys.includes('workspace-stored'));
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a workspace with a linked folder and no Filing gets its plot; building it opens Filing’s review', async () => {
  const originalWindow = globalThis.window;
  const calls = [];
  let item = { definition: { id: 'file-janitor' }, installed: false };
  let installResult = { ok: true };
  const consoleView = {
    managed: '',
    managedReferenceId: () => consoleView.managed,
    openLinkedSetup: async (id, ref) => {
      calls.push(['review', id, ref]);
      return true;
    },
    open: options => calls.push(['open', options.tab])
  };
  globalThis.window = {
    WorkspaceCapabilities: {
      find: () => item,
      install: async id => {
        calls.push(['install', id]);
        if (installResult.ok) item = { ...item, installed: true };
        return installResult;
      }
    },
    FileJanitorConsole: consoleView
  };
  try {
    const view = makeMemoryCommandView();
    view.railStorage = () => null;
    const keys = () => view.mapStationRegistry().map(entry => entry.key);
    // Folders not read yet: no plot.
    view.page.directories = [
      { id: 'docs', name: 'Documents', path: '/u/Documents', source: 'reference' }
    ];
    assert.ok(!keys().includes('filing-plot'));
    view.page.directoriesLoaded = true;
    // A bare link draws no plot: the plot follows a linked folder's report
    // that recommends Filing (link-folder-look PRD 31).
    let reports = [{ link: 'docs', candidates: [{ kind: 'integration' }] }];
    view.page.workspaceId = view.workspaceId();
    view.page.linkedLooks = { views: () => reports };
    assert.ok(!keys().includes('filing-plot'));
    reports = [{ link: 'docs', candidates: [{ kind: 'file_curator' }] }];
    assert.deepEqual(keys().slice(0, 4), [
      'memory',
      'workspace-notes',
      'workspace-stored',
      'filing-plot'
    ]);
    const plot = view.mapStationRegistry().find(entry => entry.key === 'filing-plot');
    assert.equal(plot.state().sign, 'Not built');
    assert.equal(plot.state().buildPart, 'foundation');
    // Its building draws only the depot's foundation.
    assert.match(
      view.renderMapHQStations(),
      /data-cmd-hq-station="filing-plot" data-station-part="foundation"/
    );

    // An anchored workspace has its Manager's offer instead.
    const anchored = makeMemoryCommandView({ anchor: { directory_reference_id: 'docs' } });
    anchored.railStorage = () => null;
    anchored.page.directories = view.page.directories;
    anchored.page.directoriesLoaded = true;
    assert.ok(!anchored.mapStationRegistry().some(entry => entry.key === 'filing-plot'));

    // The row offers the same, and the anchored folder's row does not.
    assert.equal(view.filingActionLabel('docs'), 'Build a Filing station');
    assert.equal(anchored.filingActionLabel('docs'), '');

    // A failed install keeps the review closed and says why.
    installResult = { ok: false, error: 'Install refused.' };
    assert.deepEqual(await view.buildFilingFor('docs', null), {
      ok: false,
      error: 'Install refused.'
    });
    assert.deepEqual(calls, [['install', 'file-janitor']]);

    // Adding Filing, then its review for exactly that folder.
    installResult = { ok: true };
    calls.length = 0;
    assert.deepEqual(await view.buildFilingFor('docs', null), { ok: true });
    assert.deepEqual(calls, [
      ['install', 'file-janitor'],
      ['review', 'ws-1', 'docs']
    ]);
    assert.ok(!keys().includes('filing-plot'), 'the plot goes once Filing is added');
    assert.equal(view.filingActionLabel('docs'), 'Set up Filing here');

    // Already added: no second install. Filing's own folder just opens.
    calls.length = 0;
    await view.buildFilingFor('docs', null);
    assert.deepEqual(calls, [['review', 'ws-1', 'docs']]);
    consoleView.managed = 'docs';
    assert.equal(view.filingActionLabel('docs'), 'Open Filing station');
    assert.equal(view.filingActionLabel('other'), '');
    calls.length = 0;
    await view.buildFilingFor('docs', null);
    assert.deepEqual(calls, [['open', 'review']]);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('on a narrow ordinary map a press on a building never starts a drag', () => {
  const originalWindow = globalThis.window;
  let narrow = true;
  globalThis.window = {
    matchMedia: query => ({ matches: narrow && query === '(max-width: 767.98px)' }),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  try {
    const view = makeMemoryCommandView();
    let onDown;
    const root = {
      addEventListener: (type, fn) => {
        if (type === 'pointerdown') onDown = fn;
      },
      contains: () => true
    };
    view.bindStationDrag(root);
    const worldOf = classes => ({
      classList: { contains: name => classes.includes(name) }
    });
    const press = world => {
      view._stationDrag = null;
      const el = {
        getAttribute: () => 'workspace-notes',
        closest: selector => (selector === '.ws-cmd-map-world' ? world : el)
      };
      onDown({ button: 0, target: el, clientX: 1, clientY: 1, pointerId: 1 });
      return Boolean(view._stationDrag);
    };
    assert.equal(press(worldOf([])), false, 'ordinary map, narrow: only a press');
    assert.equal(press(worldOf(['is-overlay'])), true, 'a group map keeps dragging');
    assert.equal(press(worldOf(['ws-cmd-grounds'])), true, 'the HQ Grounds keep dragging');
    narrow = false;
    assert.equal(press(worldOf([])), true, 'wide: drag as before');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('every workspace ends its station registry with Memory; the HQ four keep their slots', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const plain = makeMemoryCommandView();
    // The workspace's own Notes come after Memory, so Memory keeps its slot.
    assert.deepEqual(
      plain.mapStationRegistry().map(station => station.key),
      ['memory', 'workspace-notes', 'workspace-stored']
    );
    assert.deepEqual(plain.hqStationPosition('memory'), plain.hqStationDefaultPosition(0));
    assert.deepEqual(plain.hqStationPosition('workspace-notes'), plain.hqStationDefaultPosition(1));

    // A group's map draws its member workspaces: no Notes building there.
    const group = makeMemoryCommandView({ id: 'grp-1', kind: 'group' });
    assert.deepEqual(
      group.mapStationRegistry().map(station => station.key),
      ['memory']
    );

    const hq = makeHQCommandView({ id: 'hq-1' });
    assert.deepEqual(
      hq.mapStationRegistry().map(station => station.key),
      ['watchtower', 'email', 'calendar-ops', 'daily-brief', 'memory', 'second-brain']
    );
    ['watchtower', 'email', 'calendar-ops', 'daily-brief'].forEach((key, slot) => {
      assert.deepEqual(hq.hqStationPosition(key), hq.hqStationDefaultPosition(slot));
    });
    const memory = hq.hqStationPosition('memory');
    assert.equal(memory.x, 0.9);
    assert.ok(Math.abs(memory.y - 0.9) < 1e-9, 'Memory takes the fifth slot');
    // Notes joins after Memory, so no default slot moves, and stands by Email.
    assert.deepEqual(hq.hqStationPosition('second-brain'), { x: 0.76, y: 0.39 });
    assert.equal(hq.hqStationRegistry().length, 4, 'Memory is not an HQ-only station');

    // A capability station keeps its slot; Memory follows it.
    installJanitorStationAdapter(globalThis.window);
    globalThis.window.WorkspaceCapabilities = {
      find: () => installedFileJanitor({ state: 'idle', detail: 'Tidy' })
    };
    assert.deepEqual(
      plain.mapStationRegistry().map(station => station.key),
      ['file-janitor', 'memory', 'workspace-notes', 'workspace-stored']
    );
    assert.deepEqual(plain.hqStationPosition('memory'), plain.hqStationDefaultPosition(1));
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a contributed station gets a neutral building and a distinct loading or error sign', () => {
  const originalWindow = globalThis.window;
  let tone = 'loading';
  globalThis.window = {
    WorkspaceSurfaceHost: {
      stations: () => [{ key: 'imported', label: 'Library', state: () => ({ tone }) }]
    },
    OriWorkspaceBuildingArt: { svgForVariant: key => `<svg data-building-variant="${key}"></svg>` }
  };
  try {
    const view = makeMemoryCommandView();
    assert.match(
      view.renderMapHQStations(),
      /data-cmd-hq-station="imported" data-station-visual="neutral"/
    );
    assert.match(view.renderMapHQStations(), /station-state">Loading…</);
    tone = 'degraded';
    assert.match(view.renderMapHQStations(), /station-state">Unavailable</);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Memory building draws the archive art and reads its badge once', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceBuildingArt: {
      svgForVariant: (variant, options) =>
        '<svg data-building-variant="' + variant + '" data-context="' + options.context + '"></svg>'
    }
  };
  try {
    const plain = makeMemoryCommandView();
    readyMemory(plain, { count: 14, watching: 2 });
    const html = plain.renderMapHQStations(
      plain.mapStationRegistry().filter(station => station.key === 'memory')
    );
    assert.match(html, /data-cmd-hq-station="memory" data-station-visual="archive"/);
    assert.match(html, /data-building-variant="archive" data-context="station"/);
    assert.match(html, /aria-label="Agent memory station, 14 entries, 2 watching"/);
    assert.match(html, /ws-cmd-map-hq-station-label">Agent memory</);
    assert.doesNotMatch(html, /ws-cmd-map-hq-station-state/, 'quiet archive has only a name');

    readyMemory(plain, { count: 5, overBudget: true, dropped: 2 });
    const over = plain.renderMapHQStations();
    assert.match(over, /class="ws-cmd-map-hq-station has-visual is-attention"/);
    assert.match(
      over,
      /aria-label="Agent memory station, Over budget, 2 entries are not shown to agents"/
    );

    // Without the art module the building falls back to its icon.
    globalThis.window = {};
    assert.match(plain.renderMapHQStations(), /bi-journal-bookmark/);

    const hq = makeHQCommandView({ id: 'hq-1' });
    readyMemory(hq, { count: 3 });
    assert.match(
      hq.renderMapHQStations(),
      /aria-label="Agent memory station, global memory, 3 entries"/
    );

    // Every HQ state leads with "global memory" (FR28), and nothing is heard
    // twice: not a "—" placeholder, not the station's own name.
    const memoryLabel = view =>
      /data-cmd-hq-station="memory"[^>]*aria-label="([^"]*)"/.exec(view.renderMapHQStations())[1];
    readyMemory(hq, { count: 0 });
    assert.equal(
      memoryLabel(hq),
      'Agent memory station, global memory, Empty, nothing recorded yet'
    );
    hq._memoryStation.status = 'loading';
    assert.equal(memoryLabel(hq), 'Agent memory station, global memory, loading memory');
    hq._memoryStation.status = 'error';
    assert.equal(memoryLabel(hq), 'Agent memory station, global memory, status unavailable');
    plain._memoryStation.status = 'loading';
    assert.equal(memoryLabel(plain), 'Agent memory station, loading memory');
    plain._memoryStation.status = 'error';
    assert.equal(memoryLabel(plain), 'Agent memory station, status unavailable');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the Stations rail shows the Memory row on an ordinary workspace', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const plain = makeMemoryCommandView({}, { activeRailSection: 'stations' });
    readyMemory(plain, { count: 2 });
    const panel = plain.renderStationsRailPanel();
    assert.match(panel, /<section class="ws-cmd-panel is-hq-stations is-managing">/);
    assert.match(
      panel,
      /data-cmd-hq-station="memory" aria-label="Agent memory station, 2 entries"><span class="ws-cmd-rail-t">Agent memory<\/span><span class="ws-cmd-rail-m">2 entries</
    );
    // Stations opens by itself only in an HQ (rail default-open rule unchanged).
    assert.equal(
      resolveRailSectionForTest(plain),
      '',
      'an ordinary workspace with nothing else opens nothing'
    );
  } finally {
    globalThis.window = originalWindow;
  }
});

function resolveRailSectionForTest(commandView) {
  let resolved = null;
  withRailStorage({}, () => {
    Object.assign(commandView, {
      active: true,
      viewMode: 'details',
      activeRailSection: '',
      railSectionSettled: false
    });
    commandView.page = { ...commandView.page, initialListsLoaded: true, backlogItems: [] };
    commandView.settleRailSection();
    resolved = commandView.activeRailSection;
  });
  return resolved;
}

test('the Memory station reads GET /memory once and drops a response for another workspace', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {};
  const calls = [];
  const pending = [];
  globalThis.fetch = url => {
    calls.push(url);
    return new Promise(resolve => pending.push(resolve));
  };
  const respond = (index, body, status = 200) =>
    pending[index]({ ok: status < 300, status, json: async () => body });
  try {
    const plain = makeMemoryCommandView();
    plain.active = true;
    let renders = 0;
    plain.render = () => {
      renders += 1;
    };
    assert.equal(plain.memoryStationState().value, '—');
    assert.equal(plain.memoryStationData().status, 'loading');
    plain.memoryStationState();
    assert.deepEqual(calls, ['/api/workspaces/ws-1/memory'], 'one request while loading');

    respond(0, {
      entries: [
        { type: 'watch', text: 'a' },
        { type: 'fact', text: 'b' }
      ]
    });
    await flush();
    assert.equal(renders, 1);
    assert.equal(plain.memoryStationState().value, '2 entries');
    assert.equal(plain.memoryStationState().description, '2 entries, 1 watching');
    plain.memoryStationState();
    assert.equal(calls.length, 1, 'a ready badge is not re-read on render');

    // A forced re-read supersedes; the workspace then changes before it lands.
    plain.requestMemoryStationData(true);
    assert.equal(plain.memoryStationData().status, 'ready', 'the old badge stands meanwhile');
    plain.page.workspace = { id: 'ws-2' };
    respond(1, { entries: [] });
    await flush();
    assert.equal(plain.memoryStationData().workspaceID, 'ws-2');
    assert.equal(plain.memoryStationData().status, 'idle');
    assert.equal(renders, 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test('a 404 removes the Memory station and a failed read degrades it', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    globalThis.fetch = async () => ({ ok: false, status: 404 });
    const folderless = makeMemoryCommandView();
    folderless.active = true;
    folderless.render = () => {};
    folderless.memoryStationState();
    await flush();
    assert.equal(folderless.memoryStationData().status, 'absent');
    // Only the Memory building goes; the workspace's notes are not its memory.
    assert.deepEqual(
      folderless.mapStationRegistry().map(station => station.key),
      ['workspace-notes', 'workspace-stored']
    );
    assert.doesNotMatch(folderless.renderMapHQStations(), /data-cmd-hq-station="memory"/);

    const hq = makeMemoryCommandView({
      designation: 'personal_hq',
      shared_data: { hq_built_stations: ['memory'] }
    });
    hq.requestMemoryStationData();
    await flush();
    assert.equal(hq.memoryStationData().status, 'error');
    assert.ok(
      hq.visibleStationRegistry().some(s => s.key === 'memory'),
      'a 404 cannot erase a placed building'
    );

    globalThis.fetch = async () => ({ ok: false, status: 500 });
    const failed = makeMemoryCommandView();
    failed.active = true;
    failed.render = () => {};
    failed.memoryStationState();
    await flush();
    assert.deepEqual(failed.memoryStationState(), {
      value: 'Agent memory',
      description: 'status unavailable',
      tone: 'degraded'
    });
    assert.ok(
      failed.mapStationRegistry().some(station => station.key === 'memory'),
      'a failed read never hides the station'
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test('closing the Memory panel and a finished task re-read the memory (FR6)', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const plain = makeMemoryCommandView();
    readyMemory(plain, { count: 1 });
    const requests = [];
    plain.requestMemoryStationData = force => requests.push(force);
    let renders = 0;
    Object.assign(plain, {
      active: true,
      render() {
        renders += 1;
      },
      statModalSection: 'memory',
      statModalTrigger: null,
      statModalEl: { hidden: false },
      releaseConfigModalSurface() {},
      sharedSurfaceAnchors: {}
    });
    plain.closeStatModal();
    assert.equal(plain.statModalEl.hidden, true);
    assert.deepEqual(requests, [true]);
    assert.equal(renders, 1, 'the building repaints from what was just seen');

    plain.noteMemoryStationActivity({ type: 'task.progress' });
    plain.noteMemoryStationActivity({ type: 'task.completed' });
    plain.noteMemoryStationActivity({ type: 'task.failed' });
    assert.deepEqual(requests, [true, true, true]);

    // A group forwards no map activity, but its memory still refreshes.
    const group = makeMemoryCommandView({ kind: 'group' });
    const groupRequests = [];
    group.requestMemoryStationData = force => groupRequests.push(force);
    assert.equal(group.handleActivityEvent({ type: 'task.completed' }), false);
    assert.deepEqual(groupRequests, [true]);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('opening the Memory station records what was seen and opens the memory modal', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    withRailStorage({}, values => {
      const building = { id: 'memory-building' };
      const manager = { load() {} };
      const plain = makeMemoryCommandView(
        {},
        {
          container: {
            querySelector: selector =>
              selector === '[data-cmd-hq-station="memory"]' ? building : null
          }
        }
      );
      plain.page.memoryManager = manager;
      readyMemory(plain, { count: 3 });
      const opened = [];
      plain.openStatModal = (section, trigger) => opened.push([section, trigger]);

      const trigger = { id: 'rail-row' };
      plain.runHQStationAction('memory', trigger);
      assert.deepEqual(opened, [['memory', trigger]]);
      assert.equal(values.get('ori:memory-station-seen:ws-1'), JSON.stringify({ count: 3 }));
      assert.equal(typeof manager.onPayload, 'function', 'the station follows the manager');

      // A direct link has no opener: focus returns to the building.
      plain.openMemoryPanel(null);
      assert.deepEqual(opened[1], ['memory', building]);

      // The baseline makes later entries read as new until the panel opens.
      readyMemory(plain, { count: 5 });
      assert.equal(plain.memoryStationBadge().value, '+2 new');
      plain.openMemoryPanel(trigger);
      assert.equal(plain.memoryStationBadge().value, '5 entries');
    });
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the manager payload repaints the badge, and while the panel is open it is what was seen', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    withRailStorage({}, values => {
      const chip = { textContent: '' };
      const plain = makeMemoryCommandView();
      let renders = 0;
      Object.assign(plain, {
        active: true,
        render() {
          renders += 1;
        },
        statModalSection: 'memory',
        statModalEl: {
          hidden: false,
          querySelector: selector => (selector === '.ws-cmd-modal-count' ? chip : null)
        }
      });
      plain.noteMemoryStationPayload({ entries: [{ type: 'fact' }, { type: 'watch' }] });
      assert.equal(chip.textContent, '2');
      assert.equal(values.get('ori:memory-station-seen:ws-1'), JSON.stringify({ count: 2 }));
      assert.equal(renders, 0, 'the open panel owns the screen');

      plain.statModalSection = '';
      plain.statModalEl.hidden = true;
      plain.noteMemoryStationPayload({ entries: [{ type: 'fact' }, { type: 'watch' }] });
      assert.equal(renders, 0, 'nothing changed, nothing repaints');
      plain.noteMemoryStationPayload({ entries: [{ type: 'fact' }] });
      assert.equal(renders, 1);
    });
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the memory modal mounts the existing pane through the config surface (FR10, FR11)', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const plain = makeMemoryCommandView();
    readyMemory(plain, { count: 7 });
    assert.deepEqual(plain.statSectionMeta('memory'), { title: 'Agent memory', addLabel: '' });
    assert.equal(plain.sectionUsesConfigSurface('memory'), true);
    assert.equal(plain.configTabIdFor('memory'), 'workspace-detail-config-memory-tab');
    const html = plain.statModalHTML('memory');
    assert.match(html, /<h3 class="ws-cmd-modal-title">Agent memory<\/h3>/);
    assert.match(html, /<span class="ws-cmd-modal-count">7<\/span>/);
    assert.match(html, /data-cmd-config-host/);

    // Mounting runs the pane's own load, not only Bootstrap's lazy tab event.
    const calls = [];
    const host = { innerHTML: '' };
    const config = { classList: { add: name => calls.push(['class', name]) } };
    plain.page.memoryManager = { load: () => calls.push(['load']) };
    Object.assign(plain, {
      statModalSection: 'memory',
      statModalEl: {
        hidden: false,
        querySelector: selector => (selector === '[data-cmd-config-host]' ? host : null)
      },
      mountSharedSurface(key, selector, target) {
        calls.push(['mount', key, target === host ? 'modal' : '?']);
        return config;
      },
      showConfigTab(tab) {
        calls.push(['tab', tab.tabId]);
      },
      expandMountedConfig() {
        calls.push(['expand']);
      }
    });
    plain.syncConfigModalSurface();
    assert.deepEqual(calls, [
      ['mount', 'config', 'modal'],
      ['class', 'is-command-modal'],
      ['tab', 'workspace-detail-config-memory-tab'],
      ['load'],
      ['expand']
    ]);

    // The panel takes its own width class, and only for Memory.
    const toggles = {};
    const panel = {
      classList: { toggle: (name, on) => (toggles[name] = on) },
      setAttribute() {},
      set innerHTML(value) {
        this.html = value;
      },
      querySelector: () => null
    };
    Object.assign(plain, {
      statModalEl: {
        hidden: false,
        querySelector: selector => (selector === '.ws-cmd-modal-panel' ? panel : null)
      },
      syncConfigModalSurface() {},
      syncToolsModalSurface() {},
      syncBoardSurface() {},
      mountTaskFilterBar() {}
    });
    plain.renderStatModalBody();
    assert.equal(toggles['is-memory'], true);
    assert.equal(toggles['is-config'], true);
    plain.statModalSection = 'mcp';
    plain.renderStatModalBody();
    assert.equal(toggles['is-memory'], false);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('closing the Memory modal hands the config surface back to Systems on Triggers (FR13)', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const calls = [];
    const railHost = { name: 'rail', innerHTML: '' };
    const modalHost = { name: 'modal', innerHTML: '' };
    const configNode = { classList: { add() {}, remove() {} } };
    const plain = makeMemoryCommandView(
      {},
      {
        active: true,
        activeRailSection: 'systems',
        activeSystemTab: 'triggers',
        statModalSection: '',
        statModalTrigger: null,
        statModalEl: null,
        sharedSurfaceAnchors: { config: { node: configNode } },
        container: {
          querySelector: selector => (selector === '[data-cmd-system-host]' ? railHost : null)
        },
        render() {},
        requestMemoryStationData() {},
        mountSharedSurface(key, selector, target) {
          calls.push(['mount', key, target.name]);
          return configNode;
        },
        restoreSharedSurface(key) {
          calls.push(['restore', key]);
        },
        showConfigTab(tab) {
          calls.push(['tab', tab.tabId]);
        },
        refreshConfigData(key) {
          calls.push(['refresh', key]);
        },
        expandMountedConfig() {}
      }
    );

    // Systems is expanded on Triggers.
    plain.syncSystemsSurface();
    assert.deepEqual(calls.slice(-3), [
      ['mount', 'config', 'rail'],
      ['tab', 'workspace-detail-config-triggers-tab'],
      ['refresh', 'triggers']
    ]);

    // The Memory modal borrows the one config node; a background re-render
    // of the rail does not steal it back.
    calls.length = 0;
    plain.statModalSection = 'memory';
    plain.statModalEl = {
      hidden: false,
      querySelector: selector => (selector === '[data-cmd-config-host]' ? modalHost : null)
    };
    plain.syncConfigModalSurface();
    plain.syncSystemsSurface();
    assert.deepEqual(calls, [
      ['mount', 'config', 'modal'],
      ['tab', 'workspace-detail-config-memory-tab'],
      ['refresh', 'memory']
    ]);

    // Closing re-offers it to the rail, still on Triggers.
    calls.length = 0;
    plain.closeStatModal();
    const lastMount = calls.filter(call => call[0] === 'mount').pop();
    const lastTab = calls.filter(call => call[0] === 'tab').pop();
    assert.deepEqual(lastMount, ['mount', 'config', 'rail']);
    assert.deepEqual(lastTab, ['tab', 'workspace-detail-config-triggers-tab']);
    assert.equal(plain.activeSystemTab, 'triggers');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a background repaint re-mounts the open Memory panel without reloading it', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const plain = makeMemoryCommandView();
    let loads = 0;
    plain.page.memoryManager = { load: () => (loads += 1) };
    const host = { innerHTML: '' };
    Object.assign(plain, {
      statModalSection: 'memory',
      statModalEl: {
        hidden: false,
        querySelector: selector => (selector === '[data-cmd-config-host]' ? host : null)
      },
      mountSharedSurface: () => ({ classList: { add() {} } }),
      showConfigTab() {},
      expandMountedConfig() {}
    });
    plain.syncConfigModalSurface();
    plain.syncConfigModalSurface();
    plain.syncConfigModalSurface();
    assert.equal(loads, 1, 'an inline edit survives a task event repainting the view');

    // Opening the panel again loads it again.
    plain.ensureStatModal = () => plain.statModalEl;
    plain.renderStatModalBody = () => plain.syncConfigModalSurface();
    plain.setCommandBackgroundInert = () => {};
    plain.statModalEl.querySelector = selector =>
      selector === '[data-cmd-config-host]' ? host : null;
    plain.openStatModal('memory', null);
    assert.equal(loads, 2);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('focus inside an open stat modal survives a full render', () => {
  const originalDocument = globalThis.document;
  const body = { id: 'body' };
  const calls = [];
  const input = {
    isConnected: true,
    selectionStart: 3,
    selectionEnd: 5,
    focus: () => calls.push('input'),
    setSelectionRange: (start, end) => calls.push(['caret', start, end])
  };
  const panel = { focus: () => calls.push('panel') };
  globalThis.document = { getElementById: () => null, body, activeElement: input };
  try {
    const commandView = makeMemoryCommandView(
      {},
      {
        statModalSection: 'memory',
        statModalEl: {
          contains: el => el === input,
          querySelector: selector => (selector === '.ws-cmd-modal-panel' ? panel : null)
        }
      }
    );
    commandView.captureStatModalFocus();
    globalThis.document.activeElement = body; // the re-render moved the node
    commandView.restoreStatModalFocus();
    assert.deepEqual(calls, ['input', ['caret', 3, 5]]);

    // A control that was rebuilt hands focus to the panel, never to <body>.
    calls.length = 0;
    globalThis.document.activeElement = input;
    commandView.captureStatModalFocus();
    input.isConnected = false;
    globalThis.document.activeElement = body;
    commandView.restoreStatModalFocus();
    assert.deepEqual(calls, ['panel']);

    // Focus outside the modal is not the modal's to restore.
    calls.length = 0;
    globalThis.document.activeElement = { id: 'elsewhere' };
    commandView.captureStatModalFocus();
    commandView.restoreStatModalFocus();
    assert.deepEqual(calls, []);
  } finally {
    globalThis.document = originalDocument;
  }
});

test('?station=memory opens the Memory panel on an ordinary workspace, focus returning to the building (FR24)', () => {
  const originalWindow = globalThis.window;
  const replaced = [];
  globalThis.window = {
    location: { href: 'http://ori.local/workspaces/album-three?station=memory' },
    history: { state: null, replaceState: (...args) => replaced.push(args) }
  };
  try {
    const building = { id: 'memory-building' };
    const plain = makeMemoryCommandView(
      {},
      {
        container: {
          querySelector: selector =>
            selector === '[data-cmd-hq-station="memory"]' ? building : null
        }
      }
    );
    const opened = [];
    plain.openStatModal = (section, trigger) => opened.push([section, trigger]);
    plain._bootStation = 'memory';
    plain.applyStationDeepLink();
    assert.deepEqual(opened, [['memory', building]]);
    assert.deepEqual(replaced, [[null, '', '/workspaces/album-three']]);
    assert.equal(plain._bootStation, '');

    // A station this workspace does not have opens nothing; the parameter
    // still leaves the address bar.
    replaced.length = 0;
    globalThis.window.location.href = 'http://ori.local/workspaces/album-three?station=watchtower';
    plain._bootStation = 'watchtower';
    plain.applyStationDeepLink();
    assert.equal(opened.length, 1);
    assert.deepEqual(replaced, [[null, '', '/workspaces/album-three']]);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the HQ Memory badge counts the Profile review queue; an ordinary workspace never asks (FR29)', async () => {
  const originalFetch = globalThis.fetch;
  const originalWindow = globalThis.window;
  globalThis.window = {};
  const calls = [];
  const item = (id, state) => ({ id, version: 1, state, text: id });
  let knowledge = {
    status: 200,
    body: {
      items: [
        item('a', 'candidate'),
        item('b', 'needs_review'),
        item('c', 'approved'),
        item('d', 'rejected')
      ]
    }
  };
  globalThis.fetch = async url => {
    calls.push(url);
    if (url === '/api/personal-assistant/knowledge') {
      return {
        ok: knowledge.status < 300,
        status: knowledge.status,
        json: async () => knowledge.body
      };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ entries: [{ type: 'fact', text: 'x' }] })
    };
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.active = true;
    let renders = 0;
    hq.render = () => {
      renders += 1;
    };
    const shared = [];
    hq.page.memoryManager = { setReviewQueue: count => shared.push(count) };
    hq.memoryStationState();
    await flush();
    assert.ok(calls.includes('/api/personal-assistant/knowledge'));
    assert.deepEqual(hq.memoryStationState(), {
      value: '2 to review',
      description: 'global memory, 2 to review, 2 proposals waiting on Profile',
      tone: 'attention'
    });
    assert.deepEqual(shared, [2], 'the panel links the waiting proposals');
    assert.ok(renders >= 1);

    // Over budget still wins.
    hq._memoryStation.summary = { ...hq._memoryStation.summary, overBudget: true, dropped: 1 };
    assert.equal(hq.memoryStationBadge().value, 'Over budget');

    // No assistant or HQ (503): no review state, the rest of the badge stands.
    hq._memoryStation.summary = { ...hq._memoryStation.summary, overBudget: false, dropped: 0 };
    knowledge = { status: 503, body: {} };
    hq.requestHQReviewQueue(true);
    await flush();
    assert.equal(hq.memoryStationBadge().value, '1 entry');

    // An ordinary workspace never requests the queue.
    calls.length = 0;
    const plain = makeMemoryCommandView({}, { active: true, render() {} });
    plain.memoryStationState();
    plain.requestHQReviewQueue(true);
    await flush();
    assert.equal(calls.includes('/api/personal-assistant/knowledge'), false);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.window = originalWindow;
  }
});

test('?station= reads any station-shaped key at boot', () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: { search: '?mode=map&station=memory' } };
  try {
    assert.equal(new WorkspaceCommandView(null)._bootStation, 'memory');
    globalThis.window.location.search = '?station=%3Cscript%3E';
    assert.equal(new WorkspaceCommandView(null)._bootStation, '');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a dragged Memory building keeps its saved, clamped position on an ordinary workspace (FR3)', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const saved = makeMemoryCommandView({
      layout: { station_positions: { memory: { x: 0.4, y: 0.55 } } }
    });
    assert.deepEqual(saved.hqStationPosition('memory'), { x: 0.4, y: 0.55 });
    const oob = makeMemoryCommandView({
      layout: { station_positions: { memory: { x: 1.4, y: -2 } } }
    });
    assert.deepEqual(oob.hqStationPosition('memory'), { x: 1, y: 0 });
    const corrupt = makeMemoryCommandView({
      layout: { station_positions: { memory: { x: 'left', y: 0.2 } } }
    });
    assert.deepEqual(corrupt.hqStationPosition('memory'), corrupt.hqStationDefaultPosition(0));
  } finally {
    globalThis.window = originalWindow;
  }
});

// A Downloads Janitor workspace awaiting setup used to look identical to a
// finished one on the map: the setup card lives in the page body, so a user
// working on the map surface had no way to know a folder was still needed.
// The File Janitor station is derived from the persisted install record in the
// capability catalog — never from the workspace's name, template, folder, or
// agents (FR-93, FR-94). `catalogItem` is the catalog entry this workspace
// would get back from GET /api/workspaces/{id}/capabilities.
function installJanitorStationAdapter(target) {
  target.WorkspaceBuiltinStationAdapters = [
    {
      key: 'file-janitor',
      station() {
        const item = target.WorkspaceCapabilities?.find?.('file-janitor');
        if (!item?.installed || item.available === false) return null;
        const status = item.status || {};
        const folder = status.folder_display_name || '';
        return {
          key: 'file-janitor',
          label: 'Filing',
          location: folder || 'No folder approved',
          icon: 'bi-folder-symlink',
          visualVariant: 'depot',
          defaultX: 0.87,
          state: () =>
            target.FileJanitorConsole?.stationState?.() || {
              applies: true,
              value: status.detail || '',
              description: status.detail || '',
              tone: status.state === 'needs_attention' ? 'degraded' : ''
            },
          action: trigger => {
            if (target.FileJanitorConsole?.open) {
              target.FileJanitorConsole.open({ source: 'map-station', trigger });
            } else {
              target.WorkspaceCapabilities?.onOpen?.('file-janitor', trigger);
            }
          }
        };
      }
    }
  ];
}

function janitorCommandView(catalogItem) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    selectedAgentKey: '',
    activeMapWindow: '',
    mapInventorySection: '',
    activeSystemTab: 'memory',
    page: {
      workspace: { id: 'ws-1', mcp_bindings: [], skill_bindings: [] },
      tasks: [],
      buildAgentGroups: () => []
    }
  });
  globalThis.window = {
    WorkspaceCapabilities: {
      find: id => (id === 'file-janitor' ? catalogItem : null)
    },
    OriWorkspaceBuildingArt: {
      svgForVariant: (variant, options) =>
        `<svg class="ws-cmd-map-station-art" data-building-variant="${variant}" data-context="${options?.context}"></svg>`
    }
  };
  installJanitorStationAdapter(globalThis.window);
  return commandView;
}

function installedFileJanitor(status) {
  return {
    definition: { id: 'file-janitor', display: { name: 'Filing' } },
    installed: true,
    available: true,
    status
  };
}

test('an installed File Janitor awaiting setup says so on the map', () => {
  const originalWindow = globalThis.window;
  try {
    const commandView = janitorCommandView(
      installedFileJanitor({ state: 'setup_needed', detail: 'Choose a folder to manage.' })
    );
    const html = commandView.renderOperationsMap();
    assert.match(html, /data-cmd-hq-station="file-janitor"/);
    assert.match(html, /Filing/);
    // The state is carried as text, not only as a colour tone (FR-96).
    assert.match(html, /Choose a folder to manage\./);
    // It is not the HQ, and must not be styled as one.
    assert.doesNotMatch(html, /ws-cmd-map-shell is-hq/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a configured File Janitor station shows its folder and derived status', () => {
  const originalWindow = globalThis.window;
  try {
    const commandView = janitorCommandView(
      installedFileJanitor({
        state: 'review_ready',
        detail: '12 ready for review',
        folder_display_name: 'Downloads',
        configured: true
      })
    );
    const html = commandView.renderOperationsMap();
    assert.match(html, /data-cmd-hq-station="file-janitor"/);
    assert.match(html, /data-station-visual="depot"/);
    assert.match(html, /--station-x:87\.00%/);
    assert.match(html, /data-building-variant="depot"/);
    assert.match(html, /data-context="station"/);
    assert.match(html, /ws-cmd-map-hq-station-label">Filing/);
    assert.match(html, /title="Downloads"/);
    assert.match(html, /managed folder Downloads, 12 ready for review/);
    assert.match(html, /12 ready for review/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a workspace without the capability installed gets no station', () => {
  const originalWindow = globalThis.window;
  try {
    // Not installed: the catalog lists the capability, but there is no install
    // record. A station here would be inferred rather than derived (FR-94).
    const commandView = janitorCommandView({
      definition: { id: 'file-janitor', display: { name: 'Filing' } },
      installed: false,
      available: true
    });
    const html = commandView.renderOperationsMap();
    assert.doesNotMatch(html, /file-janitor/);
    // The only building is the Memory station every workspace has.
    assert.match(html, /data-cmd-hq-station="memory"/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('an install this build cannot resolve renders no station', () => {
  const originalWindow = globalThis.window;
  try {
    // Installed but unavailable: visible in the catalog as metadata, but there
    // is nothing to activate, so it must not offer a Map entry point (FR-14).
    const commandView = janitorCommandView({
      definition: { id: 'file-janitor', display: { name: 'Filing' } },
      installed: true,
      available: false,
      unavailable: 'not available in this version'
    });
    const html = commandView.renderOperationsMap();
    assert.doesNotMatch(html, /data-cmd-hq-station="file-janitor"/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('pressing the File Janitor station opens the console in place', () => {
  const originalWindow = globalThis.window;
  try {
    const opens = [];
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, {
      page: { workspace: { id: 'ws-1', mcp_bindings: [], skill_bindings: [] }, tasks: [] }
    });
    const trigger = { id: 'the-station-button' };
    globalThis.window = {
      WorkspaceCapabilities: {
        find: () => installedFileJanitor({ state: 'setup_needed', detail: 'Choose a folder.' }),
        onOpen: () => false
      },
      FileJanitorConsole: {
        open: options => opens.push(options)
      }
    };
    installJanitorStationAdapter(globalThis.window);
    commandView.runHQStationAction('file-janitor', trigger);
    assert.equal(opens.length, 1, 'the station must lead somewhere, not just report state');
    assert.equal(
      opens[0].trigger,
      trigger,
      'the console must know which control opened it so focus can return there'
    );
  } finally {
    globalThis.window = originalWindow;
  }
});

// The station used to fall back to DownloadsJanitorPanel.focusSetup(), which
// scrolled the page to an inline mount. From the Map that mount is not on
// screen, so the press scrolled a surface the user could not see and appeared
// to do nothing. The behavior is gone, not merely superseded.
test('the File Janitor station never scrolls to an inline mount', () => {
  const originalWindow = globalThis.window;
  try {
    let focusedInline = 0;
    let openedViaCatalog = 0;
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, {
      page: { workspace: { id: 'ws-1', mcp_bindings: [], skill_bindings: [] }, tasks: [] }
    });
    globalThis.window = {
      WorkspaceCapabilities: {
        find: () => installedFileJanitor({ state: 'setup_needed', detail: 'Choose a folder.' }),
        onOpen: id => {
          if (id === 'file-janitor') openedViaCatalog += 1;
          return true;
        }
      },
      // The old inline panel, still present. It must not be reached.
      DownloadsJanitorPanel: {
        focusSetup: () => {
          focusedInline += 1;
        }
      }
    };
    installJanitorStationAdapter(globalThis.window);
    commandView.runHQStationAction('file-janitor', null);
    assert.equal(focusedInline, 0, 'the scroll-to-inline behavior must be gone');
    assert.equal(openedViaCatalog, 1, 'the station must never be a dead end');
  } finally {
    globalThis.window = originalWindow;
  }
});

// The catalog is fetched once per page load. The console re-reads on every
// scan, approval, and pause, so it — not the snapshot — is what can say "3
// files ready for review" while the user is looking at the map.
test('the File Janitor station shows live console state over the catalog snapshot', () => {
  const originalWindow = globalThis.window;
  try {
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, {
      page: { workspace: { id: 'ws-1', mcp_bindings: [], skill_bindings: [] }, tasks: [] }
    });
    globalThis.window = {
      WorkspaceCapabilities: {
        find: () => installedFileJanitor({ state: 'ready', detail: 'Watching' })
      },
      FileJanitorConsole: {
        stationState: () => ({
          applies: true,
          value: '3 files ready for review',
          description: 'files are waiting for your decision',
          tone: 'attention'
        })
      }
    };
    installJanitorStationAdapter(globalThis.window);
    const station = commandView.workspaceStationRegistry()[0];
    assert.equal(station.state().value, '3 files ready for review');
  } finally {
    globalThis.window = originalWindow;
  }
});

// With the console module absent the snapshot is all there is; the station
// still reports something rather than rendering blank.
test('the File Janitor station falls back to the catalog snapshot', () => {
  const originalWindow = globalThis.window;
  try {
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, {
      page: { workspace: { id: 'ws-1', mcp_bindings: [], skill_bindings: [] }, tasks: [] }
    });
    globalThis.window = {
      WorkspaceCapabilities: {
        find: () => installedFileJanitor({ state: 'needs_attention', detail: 'Folder missing.' })
      }
    };
    installJanitorStationAdapter(globalThis.window);
    const station = commandView.workspaceStationRegistry()[0];
    assert.equal(station.state().value, 'Folder missing.');
    assert.equal(station.state().tone, 'degraded');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('plugin stations are consumed from the generic surface host without name conditionals', () => {
  const originalWindow = globalThis.window;
  try {
    const opens = [];
    globalThis.window = {
      WorkspaceSurfaceHost: {
        stations: () => [
          {
            key: 'plugin:weather-tools:forecast:main',
            label: 'Forecast',
            icon: 'bi-cloud-sun',
            state: () => ({ applies: true, value: 'Clear', description: 'Clear skies' }),
            action: trigger => opens.push(trigger)
          }
        ]
      }
    };
    const commandView = Object.create(WorkspaceCommandView.prototype);
    Object.assign(commandView, { page: { workspace: { id: 'ws-plugin' }, tasks: [] } });
    const station = commandView
      .workspaceStationRegistry()
      .find(item => item.key === 'plugin:weather-tools:forecast:main');
    assert.ok(station);
    assert.equal(station.label, 'Forecast');
    const trigger = { id: 'forecast-station' };
    commandView.runHQStationAction(station.key, trigger);
    assert.deepEqual(opens, [trigger]);
  } finally {
    globalThis.window = originalWindow;
  }
});

function groupTemplateCommandView(status, kind = 'group') {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    page: { workspaceId: 'home-1', workspace: { name: 'Studio Portfolio', kind } },
    groupTemplateStatus: status
  });
  return commandView;
}

const managedStatus = overrides => ({
  kind: 'managed_home',
  template: { name: 'Research <Program> Home' },
  provider: { kind: 'plugin', plugin_id: 'fixture', plugin_version: '1.0.0' },
  group: { state: 'created' },
  team: {
    state: 'incomplete',
    actions: ['open_group_roles'],
    required_home_roles: {
      verification: 'verified',
      required: 1,
      filled: 0,
      missing: 1,
      roles: [{ role_id: 'coordinator', label: 'Portfolio Coordinator', state: 'empty' }]
    },
    optional_home_roles: [{ role_id: 'curator', label: 'Archive Curator' }],
    project_roles_note: ['Research Lead']
  },
  integration: { state: 'available' },
  ...overrides
});

test('group template status keeps group, coordinator, and integration as separate facts', () => {
  const incomplete = groupTemplateCommandView(managedStatus()).groupTemplateStatusHTML();
  assert.match(incomplete, /Research &lt;Program&gt; Home/);
  assert.match(incomplete, /Plugin: fixture 1\.0\.0/);
  assert.match(incomplete, /<li class="is-ready"><span>Group<\/span> Created<\/li>/);
  assert.match(
    incomplete,
    /is-incomplete"><span>Coordinator<\/span> Incomplete — 0 of 1 required set up \(Portfolio Coordinator\)/
  );
  assert.match(incomplete, /is-ready"><span>Integration<\/span> Available/);
  assert.match(
    incomplete,
    /data-cmd-group-template-setup="coordinator">Set up Portfolio Coordinator</
  );
  assert.match(incomplete, /Optional: Archive Curator · Project-local: Research Lead/);

  const staffedButOffline = groupTemplateCommandView(
    managedStatus({
      team: {
        state: 'ready',
        required_home_roles: {
          verification: 'verified',
          required: 1,
          filled: 1,
          missing: 0,
          roles: [{ role_id: 'coordinator', label: 'Portfolio Coordinator', state: 'filled' }]
        }
      },
      integration: {
        state: 'unavailable',
        reason: 'plugin_enable_required',
        actions: ['manage_plugins']
      }
    })
  ).groupTemplateStatusHTML();
  assert.match(
    staffedButOffline,
    /is-ready"><span>Coordinator<\/span> Ready — 1 of 1 required set up/
  );
  assert.match(
    staffedButOffline,
    /is-unavailable"><span>Integration<\/span> Unavailable — its plugin is disabled/
  );
  assert.match(staffedButOffline, /href="\/plugins">Manage plugins/);
  assert.ok(
    !staffedButOffline.includes('data-cmd-group-template-setup'),
    'a staffed Home offers no setup'
  );

  const unverified = groupTemplateCommandView(
    managedStatus({
      team: { state: 'unverified', required_home_roles: { verification: 'unavailable' } }
    })
  ).groupTemplateStatusHTML();
  assert.match(unverified, /is-unknown"><span>Coordinator<\/span> Could not be verified/);
  assert.ok(
    !unverified.includes('data-cmd-group-template-setup'),
    'no count is fabricated from unverified evidence'
  );

  assert.equal(groupTemplateCommandView({ kind: 'ordinary_group' }).groupTemplateStatusHTML(), '');
  assert.equal(
    groupTemplateCommandView(managedStatus(), 'workspace').groupTemplateStatusHTML(),
    ''
  );
  assert.equal(groupTemplateCommandView(null).groupTemplateStatusHTML(), '');
});

// ---------- Detachment map zone (group-map-build FR-1 – FR-6) ----------

function detachmentCommandView(
  kind = 'group',
  members = [{ id: 'm1', name: 'Mixing' }],
  { agents = [], entry = '' } = {}
) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  const group = { id: 'g', name: 'Studio', kind: 'group', children: members };
  const agentGroups = () =>
    agents.map(name => ({
      key: name.toLowerCase(),
      name,
      isWorkspaceAgent: true,
      instanceCount: 1,
      roles: ['Agent'],
      tasks: []
    }));
  Object.assign(commandView, {
    viewMode: 'map',
    selectedAgentKey: '',
    activeMapWindow: '',
    mapInventorySection: '',
    activeSystemTab: 'memory',
    detachmentPickerOpen: false,
    detachmentMountedKey: '',
    pendingDetachmentSelectionId: '',
    detachmentMapEl: null,
    page: {
      workspaceId: 'g',
      workspace: { id: 'g', name: 'Studio', kind, mcp_bindings: [], skill_bindings: [] },
      tasks: [],
      buildAgentGroups: agentGroups,
      isWorkspaceEntryAgent: name => name === entry,
      getAgentRosterStatus: name =>
        name === entry
          ? { key: 'working', label: 'Working', detail: 'Task in progress' }
          : { key: 'idle', label: 'Idle', detail: 'No active tasks' },
      membersPanel: { group, tree: [group, { id: 'other', name: 'Office', kind: 'group' }] }
    }
  });
  return commandView;
}

test('a group’s Map mode is one combined surface: the map slot, agents over it, and the toolbar', () => {
  const groupHTML = detachmentCommandView('group').renderOperationsMap();
  assert.match(groupHTML, /ws-cmd-map-shell is-group/);
  assert.match(groupHTML, /class="ws-cmd-opmap is-combined" role="region" aria-label="Group map"/);
  assert.equal(
    (groupHTML.match(/class="ws-cmd-opmap/g) || []).length,
    1,
    'one map, not an agent map plus a second zone'
  );
  // The map mounts into an empty slot inside the combined surface.
  assert.match(
    groupHTML,
    /is-combined"[^>]*><div class="ws-cmd-detachment-slot" data-cmd-detachment-slot><\/div>/
  );
  // Agents and stations share the overlay layer the station drag measures.
  assert.match(
    groupHTML,
    /<section class="ws-cmd-map-world is-overlay" data-map-zone="agents"[^>]*><div class="ws-cmd-map-command-post">/
  );
  assert.match(groupHTML, /Studio Group Manager|ws-cmd-map-empty|ws-cmd-map-command-row/);
  // Shared destinations replace the tool belt without removing the actual map.
  assert.match(
    groupHTML,
    /data-map-zone="detachment" role="toolbar" aria-label="Group map controls"/
  );
  // The Add door is the group toolbar's first control, before Find on map.
  assert.match(
    groupHTML,
    /aria-label="Group map controls"><button[^>]*data-cmd-add-files[^>]*>[\s\S]*?<\/button><button[^>]*data-find-on-map/
  );
  assert.match(groupHTML, /data-cmd-add-workspace/);
  assert.doesNotMatch(groupHTML, /class="ws-cmd-map-belt"/);
  assert.match(groupHTML, /ws-cmd-map-quest-dock/);
  assert.match(groupHTML, /data-cmd-detachment-picker hidden/);
  assert.doesNotMatch(groupHTML, /ws-map-tile/, 'the view draws no member tiles itself');

  // An ordinary workspace's Map mode is untouched: no toolbar, so no map and
  // no layout request (FR-2).
  const plainHTML = detachmentCommandView('workspace').renderOperationsMap();
  assert.doesNotMatch(plainHTML, /detachment|is-combined|is-overlay|is-group/);
  assert.match(
    plainHTML,
    /class="ws-cmd-opmap" role="region" aria-label="Workspace operations map"/
  );
  assert.match(plainHTML, /<section class="ws-cmd-map-world" data-map-zone="agents"/);
});

test('a group’s agents stand on the map; only a state needing action docks a card', () => {
  const staffed = detachmentCommandView('group', undefined, {
    agents: ['Boss', 'Scout'],
    entry: 'Boss'
  });
  const html = staffed.renderOperationsMap();
  assert.doesNotMatch(
    html,
    /ws-cmd-map-command-post/,
    'no docked column once there is a Commander'
  );
  assert.doesNotMatch(html, /data-cmd-map-select-agent/, 'the agents are units on the map instead');
  assert.match(html, /<section class="ws-cmd-map-world is-overlay" data-map-zone="agents"/);

  const units = staffed.detachmentUnits();
  assert.deepEqual(
    units.map(unit => [unit.id, unit.selectKey, unit.commander, unit.working]),
    [
      ['agent:g:boss', 'Boss', true, true],
      ['agent:g:scout', 'Scout', false, false]
    ]
  );
  assert.match(units[0].role, /Commander/);
  assert.equal(units[0].status, 'Working');
  assert.equal(units[1].role, 'Agent');
  assert.match(units[0].portraitHTML, /ws-cmd-character is-roster/);
  assert.equal(units.filter(unit => unit.selected).length, 1, 'the selected agent is marked');

  const leaderless = detachmentCommandView('group', undefined, { agents: ['Scout'] });
  const repair = leaderless.renderOperationsMap();
  assert.match(
    repair,
    /<div class="ws-cmd-map-command-post"><div class="ws-cmd-map-command-repair">/
  );
  assert.doesNotMatch(
    repair,
    /ws-cmd-map-agent-field/,
    'specialists stand on the map, not the card'
  );
  assert.equal(leaderless.detachmentUnits().length, 1);

  const empty = detachmentCommandView('group', undefined, { agents: [] }).renderOperationsMap();
  assert.match(empty, /ws-cmd-map-command-post"><div class="ws-cmd-map-empty is-agent-empty">/);
});

test('group map units request canonical avatars without changing other Command portrait defaults', () => {
  const view = detachmentCommandView('group', undefined, {
    agents: ['Boss', 'Scout'],
    entry: 'Boss'
  });
  const seen = [];
  view.page.getAgentAvatarPresentation = (name, options) => {
    seen.push({ name, options });
    return { markup: className => `<span class="agent-avatar ${className}"></span>` };
  };
  const units = view.detachmentUnits();
  assert.deepEqual(seen, [
    { name: 'Boss', options: { useAgentAvatar: true } },
    { name: 'Scout', options: { useAgentAvatar: true } }
  ]);
  assert.match(units[0].portraitHTML, /agent-avatar ws-cmd-character is-roster/);
  assert.equal(units[0].commander, true);
  assert.equal(units[0].status, 'Working');
  assert.equal(units[1].commander, false);
  assert.equal(units[1].working, false);
  for (const variant of ['roster', 'stage']) {
    view.agentCharacterHTML({ name: 'Boss', tone: 'idle' }, variant);
    assert.equal(seen.at(-1).options, undefined);
  }
});

test('an agent name too long for an anchor id falls back to a stable hashed key', () => {
  const longName = 'Agent ' + 'with a very long name '.repeat(20);
  const view = detachmentCommandView('group', undefined, { agents: [longName], entry: longName });
  const [unit] = view.detachmentUnits();
  assert.ok(unit.id.length <= 256, 'fits the server’s node id limit');
  assert.match(unit.id, /^agent:g:h[0-9a-f]{8}$/);
  assert.equal(view.detachmentUnits()[0].id, unit.id, 'stable across renders');
  assert.equal(unit.selectKey, encodeURIComponent(longName));
});

test('the toolbar offers Build and Add existing, enabled even when the layout is read-only', () => {
  const html = detachmentCommandView('group').renderOperationsMap();
  assert.match(html, /data-cmd-group-create>Create new<\/button>/);
  assert.match(html, /data-cmd-group-link>Add existing<\/button>/);
  // Neither touches the layout until the workspace exists (FR-4, FR-11).
  assert.doesNotMatch(html, /data-cmd-group-(create|link)[^>]*disabled/);
  assert.match(html, /data-cmd-add-workspace/);
  // Nothing else: the group page draws no district of its own to resize or
  // restyle, so no layout menu rides along (PRD §10).
  assert.doesNotMatch(html, /data-cmd-detachment-layout/);
});

test('zone Build opens the shared creator with this group locked, and clears any pending site', () => {
  const commandView = detachmentCommandView('group');
  const opened = [];
  let cancelled = 0;
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: { cancelBuild: () => (cancelled += 1) },
    sessionManager: { showAddWorkspaceModal: options => opened.push(options) }
  };
  try {
    const button = { id: 'build' };
    commandView.openDetachmentBuild(button);
    assert.equal(cancelled, 1, 'a header Build holds no coordinate (FR-13)');
    assert.equal(opened.length, 1);
    assert.equal(opened[0].parentId, 'g');
    assert.equal(opened[0].parentLocked, true);
    assert.equal(opened[0].entryPoint, 'group_command_build');
    assert.equal(opened[0].mapOrigin, true, 'the page stays on the group after create');
    assert.equal(opened[0].invoker, button);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the scoped mount wires delete and Group selected to the shared bulk actions', () => {
  const commandView = detachmentCommandView('group', [
    { id: 'm1', name: 'Mixing' },
    { id: 'm2', name: 'Mastering' }
  ]);
  const mounts = [];
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = {
    appendChild: node => {
      node.parentNode = slot;
    }
  };
  commandView.container = {
    querySelector: sel => (sel.includes('data-cmd-detachment-slot') ? slot : null)
  };
  commandView.detachmentMapEl = host;
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: {
      mount: (el, state) => mounts.push(state),
      scopeWorkspacesToGroup: (rows, id) =>
        rows.filter(row => row.id === id || row.parent_id === id)
    }
  };
  try {
    commandView.syncDetachmentMap();
  } finally {
    globalThis.window = originalWindow;
  }
  assert.equal(mounts.length, 1);
  for (const name of ['onDeleteWorkspace', 'onDeleteWorkspaces', 'onGroupWorkspaces']) {
    assert.equal(typeof mounts[0][name], 'function', name + ' is passed to the map');
  }
  const ctx = commandView.detachmentBulkContext();
  assert.deepEqual(
    ctx.rows.map(row => row.id),
    ['g', 'm1', 'm2', 'other'],
    'the whole tree is the row set, so a nested member or the group itself resolves'
  );
  assert.deepEqual(
    [...ctx.verifyMembership({ groupId: 'g', memberIds: ['m1', 'other', 'missing'] })],
    ['m1'],
    'membership is verified against the reloaded tree by parent'
  );
});

test('Group selected on a group page builds a nested group from the checked members', async () => {
  const commandView = detachmentCommandView('group', [
    { id: 'm1', name: 'Mixing' },
    { id: 'm2', name: 'Mastering' },
    { id: 'm3', name: 'Stems' }
  ]);
  const opened = [];
  const adopted = [];
  const patches = [];
  const changes = [];
  commandView.handleWorkspacesChanged = async event => {
    changes.push(event);
  };
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  globalThis.window = {
    OriWorkspaceMap: {
      captureGroupingAnchors: ids => Object.fromEntries(ids.map(id => [id, { x: 1, y: 2 }])),
      adoptNewGroup: (groupId, pinned) => {
        adopted.push({ groupId, pinned });
        return Promise.resolve();
      }
    },
    sessionManager: { showAddWorkspaceModal: options => opened.push(options) }
  };
  globalThis.fetch = (url, init) => {
    patches.push({ url, body: JSON.parse(init.body) });
    return Promise.resolve({ ok: true });
  };
  try {
    assert.equal(commandView.groupDetachmentSelection(['m1', 'm2']), true);
    assert.equal(opened.length, 1);
    const options = opened[0];
    assert.equal(options.kind, 'group');
    assert.equal(options.fixedKind, 'group', 'the choice is fixed: this operation makes a group');
    assert.deepEqual(options.selection, { ids: ['m1', 'm2'], names: ['Mixing', 'Mastering'] });
    assert.equal(options.parentId, 'g', 'the new group nests inside this group');
    assert.equal(options.parentLocked, true);
    assert.equal(options.entryPoint, 'group_command_group_selected');

    const outcome = await options.onCreated({ groupId: 'sub', folder: { name: 'Stems' } });
    assert.deepEqual(
      patches.map(p => p.url),
      ['/api/workspaces/m1', '/api/workspaces/m2'],
      'members move only after the durable group POST'
    );
    assert.deepEqual(patches[0].body, { parent_id: 'sub', order_index: 1 });
    assert.deepEqual(outcome.placed, ['m1', 'm2']);
    assert.equal(outcome.partial, false);
    assert.deepEqual(adopted, [
      { groupId: 'sub', pinned: { m1: { x: 1, y: 2 }, m2: { x: 1, y: 2 } } }
    ]);
    assert.equal(
      commandView.pendingDetachmentSelectionId,
      'sub',
      'the map lands on the new district once the members have moved'
    );
    assert.ok(changes.length >= 1, 'the members tree reloads after the move');

    // Nothing checked: nothing to group, and no creator opens.
    assert.equal(commandView.groupDetachmentSelection([]), false);
    assert.equal(opened.length, 1);
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test('group creator returns to the live shared menu only after a real close', () => {
  const c = detachmentCommandView('group');
  c.active = true;
  const events = new Map();
  let focused = 0;
  const modal = {
    dataset: {},
    addEventListener: (key, handler) => events.set(key, handler),
    removeEventListener: key => events.delete(key)
  };
  const oldDocument = globalThis.document;
  globalThis.document = { getElementById: () => modal, querySelector: () => null };
  c.container = { querySelector: () => ({ focus: () => focused++ }) };
  try {
    c.bindGroupCreatorReturn();
    const closed = events.get('hidden.bs.modal');
    modal.dataset.suspendedForAgentSetup = '1';
    closed();
    assert.equal(focused, 0, 'child setup is not cancellation');
    delete modal.dataset.suspendedForAgentSetup;
    closed();
    assert.equal(focused, 1);
    assert.equal(events.size, 0);
    c.bindGroupCreatorReturn();
    c.page._destroyed = true;
    events.get('hidden.bs.modal')();
    assert.equal(focused, 1, 'a retired workspace cannot steal focus');
  } finally {
    globalThis.document = oldDocument;
  }
});

test('Add existing renders the members panel’s own picker into the toolbar', () => {
  const commandView = detachmentCommandView('group');
  const host = { hidden: true, innerHTML: '' };
  const addButton = { attrs: {}, setAttribute: (k, v) => (addButton.attrs[k] = v) };
  commandView.container = {
    querySelector: sel =>
      sel.includes('data-cmd-detachment-picker')
        ? host
        : sel.includes('data-cmd-detachment-add')
          ? addButton
          : null
  };
  const calls = [];
  commandView.page.membersPanel.renderAddPickerInto = (target, hooks) => {
    calls.push({ target, hooks });
    return true;
  };
  assert.equal(commandView.openDetachmentPicker(), true);
  assert.equal(calls[0].target, host);
  assert.equal(calls[0].hooks.focus, true, 'a deliberate open moves focus into the picker');
  assert.equal(host.hidden, false);
  assert.equal(commandView.detachmentPickerOpen, true);
  assert.equal(addButton.attrs['aria-expanded'], 'true');

  // A cancelled picker closes; an added workspace is selected on the re-mount.
  calls[0].hooks.onCancel();
  assert.equal(host.hidden, true);
  assert.equal(commandView.detachmentPickerOpen, false);
  assert.equal(addButton.attrs['aria-expanded'], 'false');

  commandView.page.membersPanel.reload = async () => {};
  commandView.render = () => {};
  commandView.openDetachmentPicker();
  calls[0].hooks.onAdded('stale-result');
  calls[0].hooks.onCancel();
  assert.equal(
    commandView.detachmentPickerOpen,
    true,
    'an old callback cannot close a newer picker'
  );
  assert.notEqual(commandView.pendingDetachmentSelectionId, 'stale-result');
  calls[1].hooks.onAdded('ws-moved');
  assert.equal(commandView.pendingDetachmentSelectionId, 'ws-moved');
  assert.equal(commandView.detachmentPickerOpen, false);
});

test('frame insets reserve the top band and, when it fits, the agent column', () => {
  const rect = (left, top, width, height) => ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height
  });
  const viewWith = rects => {
    const commandView = detachmentCommandView('group');
    commandView.container = {
      querySelector: sel => {
        const key = Object.keys(rects).find(name => sel.includes(name));
        return key ? { getBoundingClientRect: () => rects[key] } : null;
      }
    };
    return commandView;
  };

  const desktop = viewWith({
    'ws-cmd-opmap': rect(32, 100, 1436, 560),
    'ws-cmd-map-group-bar': rect(32, 31, 1436, 57),
    'ws-cmd-map-toolbar': rect(32, 30, 1436, 58),
    'ws-cmd-map-command-post': rect(51, 172, 212, 184)
  });
  // Toolbar is above the canvas; only the in-canvas repair post reserves space.
  assert.deepEqual(desktop.detachmentFrameInsets(), { top: 0, left: 243 });

  // A phone still reserves its narrower column, so no building opens under it.
  const narrow = viewWith({
    'ws-cmd-opmap': rect(0, 0, 360, 560),
    'ws-cmd-map-group-bar': rect(0, -56, 360, 44),
    'ws-cmd-map-command-post': rect(16, 144, 132, 180)
  });
  assert.deepEqual(narrow.detachmentFrameInsets(), { top: 0, left: 160 });

  // A column covering most of the map leaves nothing to frame into; float it.
  const cramped = viewWith({
    'ws-cmd-opmap': rect(0, 0, 300, 560),
    'ws-cmd-map-command-post': rect(16, 144, 200, 180)
  });
  assert.deepEqual(cramped.detachmentFrameInsets(), { top: 0, left: 0 });

  // Before layout (or under Node) there is nothing to reserve.
  assert.deepEqual(viewWith({}).detachmentFrameInsets(), { top: 0, left: 0 });
});

test('an open picker survives a re-render without taking focus', () => {
  const commandView = detachmentCommandView('group');
  const picker = { hidden: true, innerHTML: '' };
  const slot = { appendChild: node => (node.parentNode = slot) };
  commandView.container = {
    querySelector: sel =>
      sel.includes('data-cmd-detachment-slot')
        ? slot
        : sel.includes('data-cmd-detachment-picker')
          ? picker
          : null
  };
  commandView.detachmentMapEl = { parentNode: null, addEventListener() {} };
  commandView.detachmentPickerOpen = true;
  const calls = [];
  commandView.page.membersPanel.renderAddPickerInto = (target, hooks) => {
    calls.push(hooks);
    return true;
  };
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    commandView.syncDetachmentMap();
  } finally {
    globalThis.window = originalWindow;
  }
  assert.equal(calls.length, 1, 'the rebuilt toolbar gets its picker back');
  assert.equal(calls[0].focus, false, 'a background re-render never steals focus');
  assert.equal(picker.hidden, false);
});

test('the member count in the toolbar follows the members panel', () => {
  const empty = detachmentCommandView('group', []);
  assert.match(empty.renderOperationsMap(), /aria-label="0 members">0</);
  // With nothing in the group, the two actions are the point of the map.
  assert.match(empty.renderOperationsMap(), /ws-cmd-map-group-bar is-empty/);
  assert.doesNotMatch(detachmentCommandView('group').renderOperationsMap(), /is-empty/);
  assert.match(detachmentCommandView('group').renderOperationsMap(), /aria-label="1 member">1</);
  const many = detachmentCommandView('group', [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }]);
  assert.match(many.renderOperationsMap(), /aria-label="3 members">3</);
});

test('the scoped map re-mounts only when membership changes, and unmounts off Map mode', () => {
  const commandView = detachmentCommandView('group');
  const mounts = [];
  const unmounts = [];
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = {
    appendChild: node => {
      node.parentNode = slot;
    }
  };
  commandView.container = {
    querySelector: sel => (sel.includes('data-cmd-detachment-slot') ? slot : null)
  };
  commandView.detachmentMapEl = host;
  const selections = [];
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: {
      mount: (el, state) => mounts.push({ el, state }),
      unmount: el => unmounts.push(el),
      setSelectedId: (el, rows, id) => selections.push(id),
      scopeWorkspacesToGroup: (rows, id) =>
        rows.filter(row => row.id === id || row.parent_id === id)
    }
  };
  try {
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1, 'the first sync mounts');
    assert.equal(mounts[0].el, host);
    assert.equal(mounts[0].state.scopeGroupId, 'g');
    assert.equal(mounts[0].state.selectOnly, true);
    assert.equal(mounts[0].state.hideChrome, true);
    assert.equal(mounts[0].state.noAutoSelect, true);
    assert.equal(mounts[0].state.economy, undefined, 'a group map draws no Farm badges');
    assert.deepEqual(
      mounts[0].state.workspaces.map(row => row.id),
      ['g', 'm1', 'other']
    );

    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1, 'a plain re-render must not re-mount the map');
    assert.deepEqual([...selections], [], 'nothing is selected without a request');

    // A just-built or just-moved member is selected explicitly, because mount
    // keeps a still-valid existing selection.
    commandView.pendingDetachmentSelectionId = 'm1';
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 2, 'a selection request re-mounts');
    assert.deepEqual([...selections], ['m1']);
    assert.equal(commandView.pendingDetachmentSelectionId, '');

    commandView.page.membersPanel.group.children.push({ id: 'm2', name: 'Mastering' });
    commandView.page.membersPanel.tree[0] = commandView.page.membersPanel.group;
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 3, 'a new member re-mounts');

    commandView.unmountDetachmentMap();
    assert.deepEqual(unmounts, [host]);
    assert.equal(commandView.detachmentMountedKey, '');

    // No slot in the DOM (any non-Map render) unmounts rather than leaking.
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 4);
    commandView.container = { querySelector: () => null };
    commandView.syncDetachmentMap();
    assert.equal(unmounts.length, 2, 'leaving Map mode unmounts the map');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a group map’s member buildings wear their agents’ faces, re-mounted once when the faces are known', () => {
  const commandView = detachmentCommandView('group', [
    {
      id: 'm1',
      name: 'Mixing',
      agents: ['REAPER Assistant'],
      entry_agent_name: 'REAPER Assistant'
    }
  ]);
  const mounts = [];
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = {
    appendChild: node => {
      node.parentNode = slot;
    }
  };
  commandView.container = {
    querySelector: sel => (sel.includes('data-cmd-detachment-slot') ? slot : null)
  };
  commandView.detachmentMapEl = host;
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: {
      mount: (el, state) => mounts.push(state),
      unmount() {},
      scopeWorkspacesToGroup: (rows, id) =>
        rows.filter(row => row.id === id || row.parent_id === id)
    },
    OriWorkspaceAgentPortrait: { markup: name => '<i>' + name + '</i>' },
    AgentAvatar: { markup: input => '<b>' + input.name + ':' + input.appearance.mode + '</b>' },
    CharacterCatalog: { get: () => null }
  };
  try {
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1);
    // Until the agent catalog answers the slot is empty: never a face that is
    // not the agent's.
    const early = mounts[0].agentPortraitHTML('REAPER Assistant', true);
    assert.match(early, /home-agent-face-slot/);
    assert.doesNotMatch(early, /<i>|<b>/);
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1, 'a plain re-render must not re-mount the map');

    commandView.page.agentCatalogLoaded = true;
    commandView.page.getAgentProfile = name =>
      name === 'REAPER Assistant'
        ? { name, appearance: { mode: 'character', character: { catalog_id: 'c1' } } }
        : null;
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 2, 'the faces becoming known re-mounts once');
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 2, 'and not again while they stay the same');

    const portrait = mounts[1].agentPortraitHTML;
    assert.match(portrait('REAPER Assistant', true), /<b>REAPER Assistant:character<\/b>/);
    assert.doesNotMatch(
      portrait('REAPER Assistant', true, { href: '/agents/REAPER%20Assistant' }),
      /href=|<a /,
      'a member’s agent is never a link here'
    );
    // An agent the catalog lacks falls back to its name's own figure.
    assert.equal(portrait('Stranger', false), '<i>Stranger</i>');

    // A changed appearance is a new face: one more mount.
    commandView.page.getAgentProfile = name => ({ name, appearance: { mode: 'uploaded' } });
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 3);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a group with no agents in its members keeps one mount as the catalog arrives', () => {
  const commandView = detachmentCommandView('group');
  const mounts = [];
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = {
    appendChild: node => {
      node.parentNode = slot;
    }
  };
  commandView.container = {
    querySelector: sel => (sel.includes('data-cmd-detachment-slot') ? slot : null)
  };
  commandView.detachmentMapEl = host;
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: { mount: (el, state) => mounts.push(state), unmount() {} }
  };
  try {
    commandView.syncDetachmentMap();
    commandView.page.agentCatalogLoaded = true;
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('agents reach the map as units; a status change patches them, a roster change re-mounts', () => {
  const agents = ['Boss', 'Scout'];
  const commandView = detachmentCommandView('group', undefined, { agents, entry: 'Boss' });
  const mounts = [];
  const updates = [];
  let updateResult = true;
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = {
    appendChild: node => {
      node.parentNode = slot;
    }
  };
  commandView.container = {
    querySelector: sel => (sel.includes('data-cmd-detachment-slot') ? slot : null)
  };
  commandView.detachmentMapEl = host;
  const selected = [];
  commandView.selectAgent = (key, options) => selected.push({ key, options });
  const originalWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: {
      mount: (el, state) => mounts.push(state),
      unmount() {},
      updateUnits: (el, units) => {
        updates.push(units);
        return updateResult;
      },
      scopeWorkspacesToGroup: (rows, id) =>
        rows.filter(row => row.id === id || row.parent_id === id)
    }
  };
  try {
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1);
    assert.deepEqual(
      mounts[0].units.map(unit => unit.id),
      ['agent:g:boss', 'agent:g:scout']
    );

    // Clicking a unit opens that agent's Unit Sheet.
    mounts[0].onSelectUnit({ id: 'agent:g:scout', selectKey: 'Scout', name: 'Scout' });
    assert.equal(commandView.activeMapWindow, 'inspector');
    assert.deepEqual(selected, [{ key: 'Scout', options: { focus: false } }]);

    commandView.syncDetachmentMap();
    assert.equal(updates.length, 0, 'nothing changed: no patch, no mount');

    // A status change is patched in place.
    commandView.page.getAgentRosterStatus = () => ({ key: 'working', label: 'Working' });
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 1, 'no re-mount for a status change');
    assert.equal(updates.length, 1);
    assert.equal(updates[0][1].status, 'Working');

    // If the map cannot patch (it saw a different roster), the view re-mounts.
    updateResult = false;
    commandView.page.getAgentRosterStatus = () => ({ key: 'waiting', label: 'Queued' });
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 2);

    // A hired agent is structure: straight to a re-mount.
    agents.push('Scribe');
    commandView.syncDetachmentMap();
    assert.equal(mounts.length, 3);
    assert.equal(mounts[2].units.length, 3);
    assert.equal(updates.length, 2, 'no patch attempt when the roster itself changed');
  } finally {
    globalThis.window = originalWindow;
  }
});

// --- a Home's own map: song facts on tiles and the selected song's card ------
// (song-card PRD FR9, FR10)

function songCardSlot() {
  const doc = {
    createElement: tag => songNode(tag, doc),
    createTextNode: value => ({ textContent: String(value), children: [] })
  };
  return songNode('div', doc);
}

function songNode(tag, doc) {
  const attributes = {};
  return {
    tagName: tag.toUpperCase(),
    ownerDocument: doc,
    children: [],
    className: '',
    hidden: true,
    _text: '',
    get textContent() {
      return this.children.length ? this.children.map(c => c.textContent).join('') : this._text;
    },
    set textContent(value) {
      this.children = [];
      this._text = String(value);
    },
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = nodes;
      this._text = '';
    },
    setAttribute(k, v) {
      attributes[k] = String(v);
    },
    getAttribute(k) {
      return attributes[k] ?? null;
    }
  };
}

test('hiding a song card returns focus to its real selected tile, with the Add button as fallback', () => {
  const c = Object.create(WorkspaceCommandView.prototype);
  const focused = [];
  const tile = { getAttribute: () => 'song', focus: () => focused.push('tile') };
  c.container = {
    querySelectorAll: () => [tile],
    querySelector: () => ({ focus: () => focused.push('add-files') })
  };
  c.paintDetachmentSongCard = () => {};
  c.detachmentSongCardId = 'song';
  c.hideDetachmentSongCard();
  assert.equal(c.detachmentSongCardHidden, 'song');
  assert.equal(c.detachmentSongCardId, '');
  assert.deepEqual(focused, ['tile']);
  c.container.querySelectorAll = () => [];
  c.hideDetachmentSongCard();
  assert.deepEqual(focused, ['tile', 'add-files']);
});

test('initial group framing reserves installed upper stations without moving them', () => {
  const c = Object.create(WorkspaceCommandView.prototype);
  const station = { getBoundingClientRect: () => ({ top: 168, bottom: 260, height: 92 }) };
  const root = {
    getBoundingClientRect: () => ({ top: 100, left: 0, width: 390, height: 680 }),
    querySelectorAll: () => [station]
  };
  c.container = {
    querySelector: selector => (selector === '.ws-cmd-opmap.is-combined' ? root : null)
  };
  assert.deepEqual(c.detachmentFrameInsets(), { top: 172, left: 0 });
});

test('a child folder view needs verified context and drops a read after leaving the group', async t => {
  const c = detachmentCommandView('group');
  const owner = c.page.membersPanel;
  owner.workspaceId = c.workspaceId();
  assert.doesNotMatch(c.renderDetachmentToolbar(), /data-cmd-by-folder/);
  owner.sourceFolders = new Map();
  assert.match(c.renderDetachmentToolbar(), /data-cmd-by-folder/);
  let finish;
  const prior = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = prior;
  });
  globalThis.fetch = () =>
    new Promise(resolve => {
      finish = resolve;
    });
  const panel = { textContent: 'Loading', replaceChildren: () => assert.fail('old page painted') };
  c.musicFolders = panel;
  const pending = c.drawMusicFolders(panel);
  c.workspaceId = () => 'other';
  finish({ ok: false });
  await pending;
  assert.equal(panel.textContent, 'Loading');
});

test('an unreadable group tree is unavailable, not a zero-member map', () => {
  const c = detachmentCommandView('group');
  c.page.membersPanel.tree = [];
  c.page.membersPanel.readFailed = true;
  const toolbar = c.renderDetachmentToolbar();
  assert.match(toolbar, /Workspace count unavailable/);
  assert.doesNotMatch(toolbar, /is-empty/);
  const slot = {};
  const host = { parentNode: slot, innerHTML: '' };
  c.container = {
    querySelector: selector => (selector.includes('data-cmd-detachment-slot') ? slot : null)
  };
  c.ensureDetachmentHost = () => host;
  const oldWindow = globalThis.window;
  globalThis.window = {
    OriWorkspaceMap: { mount: () => assert.fail('must not draw an empty lot') }
  };
  try {
    c.syncDetachmentMap();
    assert.match(host.innerHTML, /Workspace map is loading or unavailable/);
  } finally {
    globalThis.window = oldWindow;
  }
});

test('a populated map keeps its mount key on a count-only change and shows only the shelf remainder', () => {
  const c = detachmentCommandView('group');
  c.groupTemplateStatus = { kind: 'managed_home' };
  c.homeMapFolders = {
    homeID: 'g',
    folders: [{ workspace_id: 'm1', name: 'Mixing', songs: 2, to_set_up: 3, root_id: 'root' }],
    remainder: 1
  };
  c.libraryEmptyState = { shelf: 6, toSetUp: 4 };
  const rows = c.detachmentSnapshot().workspaces;
  const before = c.detachmentMountKey(rows);
  assert.match(c.renderDetachmentToolbar(), /<b>1<\/b> to put on the map/);
  c.libraryEmptyState.toSetUp = 3;
  c.homeMapFolders.remainder = 0;
  assert.equal(c.detachmentMountKey(rows), before);
  assert.doesNotMatch(c.renderDetachmentToolbar(), /to put on the map · Put on the map/);
  c.page.membersPanel.readFailed = true;
  assert.doesNotMatch(c.renderDetachmentToolbar(), /data-cmd-frame-folder/);
});

test('Add folder requires the writable owner read for this managed Home', () => {
  const c = detachmentCommandView('group');
  const hasButton = () =>
    /Add workspace<\/summary>(?:(?!<\/details>).)*data-cmd-home-feed="">From a folder…/.test(
      c.renderDetachmentToolbar()
    );
  c.groupTemplateStatus = { kind: 'managed_home' };
  assert.equal(hasButton(), false);
  c.homeMapFolders = { can_add_folder: true, homeID: 'other' };
  assert.equal(hasButton(), false);
  c.homeMapFolders.homeID = 'g';
  assert.equal(hasButton(), true);
  c.homeMapFolders.can_add_folder = false;
  assert.equal(hasButton(), false);
  c.homeMapFolders.can_add_folder = true;
  c.groupTemplateStatus = { kind: 'ordinary' };
  assert.equal(hasButton(), false);
});

test('a Home with members sets up its shelf projects from its own map', () => {
  const c = detachmentCommandView('group', [{ id: 'albums', name: 'Albums' }]);
  c.groupTemplateStatus = { kind: 'managed_home' };
  // Nothing waiting on the shelf: an empty slot, but the menu still offers it.
  let toolbar = c.renderDetachmentToolbar();
  assert.match(toolbar, /data-cmd-setup-projects-slot><\/span>/);
  assert.match(toolbar, /data-cmd-setup-projects>Put projects on the map…/);
  c.libraryEmptyState = { shelf: 6, toSetUp: 4 };
  toolbar = c.renderDetachmentToolbar();
  assert.match(toolbar, /<b>4<\/b> to put on the map · Put on the map…/);

  // The count arriving later fills the slot in place.
  const slot = { innerHTML: '' };
  c.container = {
    querySelector: selector => (selector === '[data-cmd-setup-projects-slot]' ? slot : null)
  };
  c.libraryEmptyState = { shelf: 6, toSetUp: 2 };
  c.syncSetupProjectsChip();
  assert.match(slot.innerHTML, /<b>2<\/b> to put on the map/);
  c.libraryEmptyState = null;
  c.syncSetupProjectsChip();
  assert.equal(slot.innerHTML, '');

  // A button already shown keeps its element; only its number changes, so a
  // sheet placed beside it and focus stay where they are.
  const number = { textContent: '5' };
  const kept = {
    innerHTML: 'untouched',
    querySelector: selector => (selector === '[data-cmd-setup-projects] b' ? number : null)
  };
  c.container = {
    querySelector: selector => (selector === '[data-cmd-setup-projects-slot]' ? kept : null)
  };
  c.libraryEmptyState = { shelf: 6, toSetUp: 1 };
  c.syncSetupProjectsChip();
  assert.equal(number.textContent, '1');
  assert.equal(kept.innerHTML, 'untouched');

  // After a run the members count follows in place.
  const badge = {
    textContent: '1',
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
  };
  const removed = [];
  const bar = {
    classList: { remove: name => removed.push(name) },
    querySelector: selector => (selector === '.ws-cmd-map-zone-count' ? badge : null)
  };
  c.container = {
    querySelector: selector => (selector === '[data-map-zone="detachment"]' ? bar : null)
  };
  c.page.membersPanel.group.children.push(
    { id: 'a1', name: 'Album-1' },
    { id: 'a2', name: 'Album-2' }
  );
  c.syncDetachmentToolbarCount();
  assert.equal(badge.textContent, '3');
  assert.equal(badge.attributes['aria-label'], '3 members');
  assert.deepEqual(removed, ['is-empty']);

  // Either control opens the same setup sheet, closing the menu it sat in.
  const opened = [];
  const root = makeListenerRoot();
  c.container = { querySelector: selector => (selector === '.ws-cmd-map-shell' ? root : null) };
  c.syncDetachmentMap = () => {};
  c.bindStationDrag = () => {};
  c.openLibrarySetupSheet = (element, beside) => opened.push([element, beside]);
  c.bindOperationsMap();
  const toolbarRow = { name: 'toolbar row' };
  const summary = { name: 'summary' };
  const menu = { open: true, querySelector: () => summary };
  const inMenu = {
    closest: selector =>
      selector === 'details'
        ? menu
        : selector === '[data-map-zone="detachment"]'
          ? toolbarRow
          : null
  };
  root.listener({
    target: { closest: selector => (selector === '[data-cmd-setup-projects]' ? inMenu : null) }
  });
  assert.equal(menu.open, false);
  const chip = {
    closest: selector => (selector === '[data-map-zone="detachment"]' ? toolbarRow : null)
  };
  root.listener({
    target: { closest: selector => (selector === '[data-cmd-setup-projects]' ? chip : null) }
  });
  // Focus returns to what opened it; the sheet sits beside the toolbar row,
  // which a run leaves in place.
  assert.deepEqual(opened, [
    [summary, toolbarRow],
    [chip, toolbarRow]
  ]);
});

test('a Home’s own map shows its songs’ facts and the selected linked song’s card', async () => {
  const commandView = detachmentCommandView('group', [
    { id: 'm1', name: 'Night Drive' },
    { id: 'sub', name: 'Stems', kind: 'group', children: [] }
  ]);
  commandView.active = true;
  commandView.groupTemplateStatus = { kind: 'managed_home' };
  const mounts = [];
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = { appendChild: node => (node.parentNode = slot) };
  const cardSlot = songCardSlot();
  commandView.container = {
    querySelector: sel =>
      sel.includes('data-cmd-detachment-slot')
        ? slot
        : sel.includes('data-cmd-song-card-slot')
          ? cardSlot
          : null
  };
  commandView.detachmentMapEl = host;
  let selected = '';
  const requests = [];
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  const originalWarn = console.warn;
  console.warn = () => {};
  globalThis.window = {
    OriWorkspaceMap: {
      mount: (el, state) => mounts.push(state),
      unmount() {},
      getSelectedId: () => selected,
      scopeWorkspacesToGroup: (rows, id) =>
        rows.filter(row => row.id === id || row.parent_id === id)
    }
  };
  let cardStatus = 200;
  globalThis.fetch = async url => {
    requests.push(String(url));
    if (String(url).endsWith('/library/roster')) {
      return {
        ok: true,
        json: async () => ({
          rows: [
            { workspace_id: 'm1', facts: { tempo_bpm: 92, length_seconds: 221, track_count: 14 } }
          ],
          // The Home's package words ride the roster response (PRD #792 FR7).
          words: {
            source: 'package',
            noun: 'Song',
            noun_plural: 'Songs',
            roster_title: 'Songs and assistants',
            facts: [
              { kind: 'track_count', unit: 'tracks', unit_one: 'track' },
              { kind: 'tempo', unit: 'BPM' },
              { kind: 'length' }
            ],
            fields: []
          }
        })
      };
    }
    return {
      ok: cardStatus === 200,
      status: cardStatus,
      json: async () => ({
        linked: true,
        home_name: 'Studio',
        title: 'Night Drive',
        facts: { tempo_bpm: 92, length_seconds: 221, track_count: 14 },
        facts_state: 'on',
        keeper_agent_name: 'Studio Keeper',
        status_line: '14 tracks · 92 BPM · 3:41; no open work',
        words: {
          source: 'package',
          noun: 'Song',
          noun_plural: 'Songs',
          roster_title: 'Songs and assistants',
          facts: [],
          fields: []
        }
      })
    };
  };
  try {
    await commandView.loadDetachmentSongFacts();
    assert.equal(mounts.length, 1, 'new facts re-mount the map');
    assert.deepEqual(mounts[0].songFacts, { m1: '92 BPM · 3:41' }, 'tempo · length on the tile');
    assert.equal(requests[0], '/api/workspaces/g/assistant-program/library/roster');

    // The same facts again: no re-mount.
    await commandView.loadDetachmentSongFacts();
    assert.equal(mounts.length, 1);

    // Selecting the song reads its card into the dock.
    selected = 'm1';
    mounts[0].onSelect('m1', { id: 'm1', parent_id: 'g', kind: 'workspace' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.at(-1), '/api/workspaces/m1/song-card');
    assert.equal(cardSlot.hidden, false);
    assert.match(cardSlot.textContent, /Night Drive/);
    assert.match(cardSlot.textContent, /Kept by Studio Keeper/);

    // A re-render repaints it from the last read, without a fetch.
    const before = requests.length;
    cardSlot.replaceChildren();
    cardSlot.hidden = true;
    commandView.syncDetachmentMap();
    assert.equal(requests.length, before);
    assert.equal(cardSlot.hidden, false);

    // A failed re-read keeps the last good card.
    cardStatus = 500;
    mounts[0].onSelect('m1', { id: 'm1', parent_id: 'g', kind: 'workspace' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(cardSlot.hidden, false);

    // A group member, a workspace elsewhere, or nothing: no card, no fetch.
    const reads = requests.length;
    for (const [id, row] of [
      ['sub', { id: 'sub', parent_id: 'g', kind: 'group' }],
      ['other', { id: 'other', parent_id: 'x', kind: 'workspace' }],
      ['', null]
    ]) {
      mounts[0].onSelect(id, row);
      assert.equal(cardSlot.hidden, true, `no card for ${id || 'no selection'}`);
    }
    assert.equal(requests.length, reads);

    // A shown card carries "Hide song card"; hiding keeps the selection, and
    // a click on the tile (even the same one) brings the card back.
    cardStatus = 200;
    mounts[0].onSelect('m1', { id: 'm1', parent_id: 'g', kind: 'workspace' });
    await new Promise(resolve => setImmediate(resolve));
    const hideButton = cardSlot.children.find(
      node => node.getAttribute?.('data-cmd-song-card-hide') === ''
    );
    assert.ok(hideButton, 'the card has a hide button');
    assert.equal(hideButton.getAttribute('aria-label'), 'Hide song card');
    commandView.hideDetachmentSongCard();
    assert.equal(cardSlot.hidden, true);
    // A re-mount that kept the hidden song selected leaves the card hidden.
    commandView.detachmentMountedKey = '';
    commandView.syncDetachmentMap();
    assert.equal(cardSlot.hidden, true, 'a hidden card stays hidden through a re-mount');
    mounts.at(-1).onSelect('m1', { id: 'm1', parent_id: 'g', kind: 'workspace' });
    assert.equal(cardSlot.hidden, false, 'choosing the tile again shows it');

    // Map → Details → Map: the map kept the song selected, so its card returns.
    commandView.unmountDetachmentMap();
    commandView.container = { querySelector: () => null };
    commandView.syncDetachmentMap(); // Details: no slots
    commandView.container = {
      querySelector: sel =>
        sel.includes('data-cmd-detachment-slot')
          ? slot
          : sel.includes('data-cmd-song-card-slot')
            ? cardSlot
            : null
    };
    cardSlot.replaceChildren();
    cardSlot.hidden = true;
    commandView.syncDetachmentMap();
    assert.equal(cardSlot.hidden, false, 'the still-selected song has its card back');
    // A re-mount whose selection is gone takes the card with it.
    selected = '';
    commandView.detachmentMountedKey = '';
    commandView.syncDetachmentMap();
    assert.equal(cardSlot.hidden, true);

    // Not a managed Home: no roster read and no card.
    commandView.groupTemplateStatus = { kind: 'custom' };
    // The map re-mounts when the facts clear, and every mount reads the folder
    // agent listing; selection also reads ordinary folder facts. Neither is a
    // roster or song-card read, which is what this step is about.
    const songReads = () =>
      requests.filter(
        url => url.endsWith('/song-card') || url.endsWith('/assistant-program/library/roster')
      ).length;
    const plain = songReads();
    await commandView.loadDetachmentSongFacts();
    mounts.at(-1).onSelect('m1', { id: 'm1', parent_id: 'g', kind: 'workspace' });
    assert.equal(songReads(), plain);
    assert.equal(cardSlot.hidden, true);
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
    console.warn = originalWarn;
  }
});

test('only a managed Home’s Map dock retains the selected song card slot', () => {
  const home = detachmentCommandView('group');
  home.groupTemplateStatus = { kind: 'managed_home' };
  assert.match(
    home.renderOperationsMap(),
    /ws-cmd-map-quest-dock[\s\S]*?<div class="song-card-mount ws-cmd-map-song-card" data-cmd-song-card-slot hidden><\/div><\/div>/
  );
  assert.doesNotMatch(
    detachmentCommandView('group').renderOperationsMap(),
    /data-cmd-song-card-slot/
  );
});

// --- the task-run show on the Operations map (task-run-show §4.5) ------------

function showCommandView(kind = '') {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  const layerCalls = [];
  Object.assign(commandView, {
    active: true,
    viewMode: 'map',
    container: null,
    page: { workspaceId: 'ws-1', workspace: { id: 'ws-1', name: 'Lab', kind } },
    mapActivity: {
      handleRealtimeEvent: event => layerCalls.push(['event', event.type]) && true,
      paint: () => layerCalls.push(['paint']),
      loadParcels: () => layerCalls.push(['load']),
      openParcel: id => layerCalls.push(['open', id])
    }
  });
  return { commandView, layerCalls };
}

test('the page forwards its realtime events to the Operations map, not to a group map', () => {
  const own = showCommandView();
  assert.equal(own.commandView.handleActivityEvent({ type: 'task.started' }), true);
  assert.deepEqual(own.layerCalls, [['event', 'task.started']]);

  const group = showCommandView('group');
  assert.equal(group.commandView.handleActivityEvent({ type: 'task.started' }), false);
  assert.deepEqual(group.layerCalls, [], "a group's scoped map follows the shared feed instead");
});

test('a card from this map opens a task result or the janitor review', () => {
  const { commandView } = showCommandView();
  const shown = [];
  commandView.page.showTaskResult = id => shown.push(id);
  const originalWindow = globalThis.window;
  const opened = [];
  globalThis.window = {
    location: { href: '/workspaces/lab' },
    FileJanitorConsole: { open: options => opened.push(options) }
  };
  try {
    commandView.followMapParcel({ kind: 'task', ref_id: 't1' });
    commandView.followMapParcel({ kind: 'file_janitor', ref_id: 'batch-1' });
    assert.deepEqual(shown, ['t1']);
    assert.deepEqual(opened, [{ tab: 'review' }]);
    assert.equal(globalThis.window.location.href, '/workspaces/lab');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a Daily Brief card on My HQ opens the station panel in place', () => {
  const originalWindow = globalThis.window;
  globalThis.window = { location: { href: '/workspaces/my-hq' } };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    const opened = [];
    hq.openDailyBriefPanel = trigger => opened.push(trigger);
    hq.followMapParcel({ kind: 'daily_brief', ref_id: 'rev-1' });
    assert.deepEqual(opened, [null]);
    assert.equal(globalThis.window.location.href, '/workspaces/my-hq', 'no navigation');
  } finally {
    globalThis.window = originalWindow;
  }
});

test('a Daily Brief card anywhere else goes to the station in the current HQ, or Home with none', async () => {
  const originalWindow = globalThis.window;
  const originalFetch = globalThis.fetch;
  try {
    const { commandView } = showCommandView();
    globalThis.window = { location: { href: '/workspaces/lab' } };
    const asked = [];
    globalThis.fetch = async url => {
      asked.push(url);
      return {
        ok: true,
        json: async () => ({ status: { valid: true, workspace: { folder_slug: 'my-hq' } } })
      };
    };
    await commandView.goToDailyBriefStation();
    assert.deepEqual(asked, ['/api/personal-hq/status']);
    assert.equal(globalThis.window.location.href, '/workspaces/my-hq?station=daily-brief');

    // No HQ, an unusable slug, or a failed read all fall back to Home.
    for (const reply of [
      async () => ({ ok: true, json: async () => ({ status: { valid: false } }) }),
      async () => ({
        ok: true,
        json: async () => ({ status: { workspace: { folder_slug: '../x' } } })
      }),
      async () => ({ ok: false, status: 500 }),
      async () => {
        throw new Error('offline');
      }
    ]) {
      globalThis.window = { location: { href: '/workspaces/lab' } };
      globalThis.fetch = reply;
      await commandView.goToDailyBriefStation();
      assert.equal(globalThis.window.location.href, '/');
    }

    // The card's action on a page that is not the HQ takes that route.
    let went = 0;
    commandView.goToDailyBriefStation = async () => {
      went += 1;
    };
    commandView.followMapParcel({ kind: 'daily_brief', ref_id: 'rev-1' });
    assert.equal(went, 1);
  } finally {
    globalThis.window = originalWindow;
    globalThis.fetch = originalFetch;
  }
});

test('the panel showing a brief clears the map cards and tells the server it was seen', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options = {}) => {
    calls.push([options.method || 'GET', url, options.body || '']);
    return { ok: true, status: 200, json: async () => ({ opened: 1, seen: true }) };
  };
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    let reloaded = 0;
    hq.mapActivity = {
      loadParcels: () => {
        reloaded += 1;
      }
    };
    hq.noteDailyBriefSeen('hq-1');
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.deepEqual(calls.map(call => call.slice(0, 2)).sort(), [
      ['POST', '/api/personal-hq/brief/seen'],
      ['POST', '/api/workspace-map/parcels/open-by-ref']
    ]);
    const openBody = calls.find(call => call[1].endsWith('open-by-ref'))[2];
    assert.deepEqual(JSON.parse(openBody), { kind: 'daily_brief', workspace_id: 'hq-1' });
    assert.equal(reloaded, 1, 'the map reloads its cards once one was opened');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('each render repaints the working units, and parcels load once per workspace', () => {
  const { commandView, layerCalls } = showCommandView();
  commandView.paintMapActivity();
  commandView.paintMapActivity();
  assert.deepEqual(layerCalls, [['paint'], ['load'], ['paint']]);

  commandView.page = { workspaceId: 'ws-2', workspace: { id: 'ws-2' } };
  commandView.paintMapActivity();
  assert.deepEqual(layerCalls.slice(3), [['paint'], ['load']]);
});

test('the layer only paints onto a workspace map that is on screen', () => {
  const { commandView } = showCommandView();
  commandView.mapActivity = null;
  const opmap = { id: 'opmap' };
  commandView.container = {
    querySelector: selector => (selector === '.ws-cmd-opmap' ? opmap : null)
  };
  const layer = commandView.mapActivityLayer();
  assert.equal(layer.rootFn(), opmap);
  commandView.viewMode = 'details';
  assert.equal(layer.rootFn(), null, 'Details mode has no map to paint');
  commandView.viewMode = 'map';
  commandView.page.workspace.kind = 'group';
  assert.equal(layer.rootFn(), null);
});

test('a parcel opens the result card, and a blocked bubble opens its question before the unit sheet', () => {
  const mapRoot = makeListenerRoot();
  const { commandView, layerCalls } = showCommandView();
  const calls = [];
  Object.assign(commandView, {
    container: {
      querySelector: selector => (selector === '.ws-cmd-map-shell' ? mapRoot : null)
    },
    syncDetachmentMap() {},
    bindStationDrag() {},
    handleLoadoutClick: () => false,
    selectAgent: name => calls.push(['select-agent', name])
  });
  commandView.page.openTaskAssistModal = id => calls.push(['assist', id]);
  commandView.bindOperationsMap();

  mapRoot.listener({ target: makeAttributeClickTarget({ 'data-cmd-map-parcel': 'p1' }) });
  assert.deepEqual(layerCalls, [['open', 'p1']]);

  mapRoot.listener({
    target: makeAttributeClickTarget({
      'data-cmd-activity-open-task': 't9',
      'data-cmd-map-select-agent': 'Theo'
    })
  });
  assert.deepEqual(calls, [['assist', 't9']], 'the question, not the unit sheet');
});

test('How this was set up shows the assistant, the request, and each reason, escaped', () => {
  assert.equal(view.buildSummaryHTML({}), '', 'a workspace built on the form shows nothing');
  const html = view.buildSummaryHTML({
    build_summary: {
      assistant_name: 'Luna',
      created_at: '2026-09-27T07:50:00Z',
      user_request: 'a newsletter <b>every</b> monday',
      decisions: [
        { section: 'blueprint', text: 'It already has a drafting flow.' },
        { section: 'team', text: 'Luna leads, as you asked.' },
        { section: 'team', text: '' }
      ]
    }
  });
  assert.match(html, /<details class="ws-cmd-build-summary">/);
  assert.match(html, /<summary>How this was set up<\/summary>/);
  assert.match(html, /Built with Luna · /);
  assert.match(html, /a newsletter &lt;b&gt;every&lt;\/b&gt; monday/);
  assert.equal((html.match(/<li>/g) || []).length, 2, 'blank reasons are left out');
  assert.match(html, /<strong>Blueprint<\/strong> It already has a drafting flow\./);
  // What Create did with an attached folder or link is labelled too.
  const attached = view.buildSummaryHTML({
    build_summary: {
      assistant_name: 'Luna',
      decisions: [
        { section: 'folder', text: 'Linked the folder “Elite School” you attached.' },
        {
          section: 'link',
          text: 'Bound this workspace to acme/widgets, the repository you attached.'
        }
      ]
    }
  });
  assert.match(attached, /<strong>Folder<\/strong> Linked the folder/);
  assert.match(attached, /<strong>Link<\/strong> Bound this workspace to acme\/widgets/);
});

// --- Parent group link (workspace-parent-group-navigation) -------------------
//
// The page resolves `parentGroup` from its tree read; these tests cover what
// the shared header does with it. Ids, names, and slugs are all distinct.

const MEMBER_UUID = '2d5b7c10-member-uuid';
const STUDIO = {
  workspaceId: MEMBER_UUID,
  id: '8e04a1f3-group-uuid',
  name: 'Studio Sessions',
  slug: 'studio-sessions'
};

function parentNavView(parentGroup, { viewMode = 'details', kind = 'workspace' } = {}) {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    viewMode,
    page: {
      workspaceId: MEMBER_UUID,
      workspaceSlug: 'drum-tracking',
      workspace: { id: MEMBER_UUID, name: 'Drum Tracking', kind, folder_slug: 'drum-tracking' },
      parentGroup,
      tasks: []
    }
  });
  return commandView;
}

function parentNavOf(commandView) {
  const html = commandView.commandBarHTML(commandView.page.workspace, 'Drum Tracking', '', {
    agents: 0,
    openTasks: 0,
    tools: 0
  });
  return html.slice(
    html.indexOf('<div class="ws-cmd-nav">'),
    html.indexOf('<div class="ws-cmd-crest">')
  );
}

test("a member's header links to its parent group right after Home, by the group's slug", () => {
  const nav = withSurfaceHost([], () => parentNavOf(parentNavView(STUDIO)));
  assert.match(
    nav,
    /aria-label="Back to the workspace map on Home">Home<\/a><a class="ws-cmd-nav-btn ws-cmd-nav-parent" data-cmd-parent-group href="\/workspaces\/studio-sessions" title="Open the group Studio Sessions"><span class="ws-cmd-nav-parent-arrow" aria-hidden="true">←<\/span><span class="ws-cmd-nav-parent-label">Group: <span class="ws-cmd-nav-parent-name">Studio Sessions<\/span><\/span><\/a><\/div>/
  );
  assert.ok(!nav.includes(STUDIO.id), 'the route uses the slug, never the group UUID');
  assert.equal((nav.match(/data-cmd-parent-group/g) || []).length, 1);
});

test("the group link never carries the member's query, task, or hash", () => {
  const originalWindow = globalThis.window;
  globalThis.window = {
    location: {
      pathname: '/workspaces/drum-tracking/task/task-42',
      search: '?mode=map&task=task-42&panel=tools',
      hash: '#run-7'
    }
  };
  try {
    const nav = parentNavOf(parentNavView(STUDIO));
    assert.match(nav, /data-cmd-parent-group href="\/workspaces\/studio-sessions" /);
    assert.doesNotMatch(nav, /studio-sessions[?#]/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('the group slug is encoded and its name escaped in text and tooltip', () => {
  const nav = withSurfaceHost([], () =>
    parentNavOf(
      parentNavView({
        ...STUDIO,
        name: `<img src=x onerror="alert(1)"> Mix & 'Master'`,
        slug: 'mix & master/2'
      })
    )
  );
  assert.match(nav, /href="\/workspaces\/mix%20%26%20master%2F2"/);
  const escapedName = '&lt;img src=x onerror=&quot;alert(1)&quot;&gt; Mix &amp; &#39;Master&#39;';
  assert.ok(nav.includes('title="Open the group ' + escapedName + '"'));
  assert.ok(nav.includes('<span class="ws-cmd-nav-parent-name">' + escapedName + '</span>'));
  assert.ok(!nav.includes('<img'), 'no markup from the name survives');
});

test('no group link without a parent descriptor for this workspace', () => {
  for (const [label, parentGroup] of [
    ['not resolved yet, ungrouped, or cleared', null],
    ['never set', undefined],
    ['no slug', { ...STUDIO, slug: '' }],
    ['a blank slug', { ...STUDIO, slug: '  ' }],
    ['resolved for another workspace', { ...STUDIO, workspaceId: 'another-member-uuid' }],
    ['the workspace itself', { ...STUDIO, id: MEMBER_UUID }]
  ]) {
    const nav = withSurfaceHost([], () => parentNavOf(parentNavView(parentGroup)));
    assert.doesNotMatch(nav, /data-cmd-parent-group|Group:/, label);
    assert.match(nav, /href="\/" aria-label="Back to the workspace map on Home">Home</, label);
    assert.doesNotMatch(nav, /href="#"/, label);
  }
});

test('a nested group gets the same link one level up', () => {
  const label = {
    ...STUDIO,
    id: '1f9e33c2-label-uuid',
    name: 'Label Releases',
    slug: 'label-releases'
  };
  const nav = withSurfaceHost([], () => parentNavOf(parentNavView(label, { kind: 'group' })));
  assert.match(nav, /data-cmd-parent-group href="\/workspaces\/label-releases"/);
  assert.match(nav, /Group: <span class="ws-cmd-nav-parent-name">Label Releases</);
});

test('Overview, Map, Files, Tickets, and Dashboard share the same group link', () => {
  for (const viewMode of ['details', 'map', 'files', 'tickets', 'dashboard']) {
    const nav = withSurfaceHost([{ key: DASHBOARD_SURFACE_KEY, available: true }], () =>
      parentNavOf(parentNavView(STUDIO, { viewMode }))
    );
    assert.match(nav, /data-cmd-parent-group href="\/workspaces\/studio-sessions"/, viewMode);
  }
});

// A minimal nav for syncParentGroupLink: elements keyed by attribute, in order.
function decodeAttribute(value) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function makeParentNav() {
  const items = [];
  const element = (attrs, html = '') => ({
    attrs,
    html,
    getAttribute: name => (name in attrs ? attrs[name] : null),
    hasAttribute: name => name in attrs,
    remove() {
      items.splice(items.indexOf(this), 1);
    },
    focus() {
      globalThis.document.activeElement = this;
    },
    insertAdjacentHTML(position, markup) {
      assert.equal(position, 'afterend');
      const tag = markup.slice(0, markup.indexOf('>'));
      const parsed = {};
      for (const [, name, value] of tag.matchAll(/ ([a-z-]+)(?:="([^"]*)")?/g)) {
        parsed[name] = value === undefined ? '' : decodeAttribute(value);
      }
      items.splice(items.indexOf(this) + 1, 0, element(parsed, markup));
    }
  });
  items.push(
    element({ 'data-cmd-nav-home': '', href: '/' }),
    element({ href: '/workspaces/drum-tracking/plans' })
  );
  const nav = {
    items,
    querySelector: selector => items.find(item => selector.slice(1, -1) in item.attrs) || null
  };
  return nav;
}

function withParentNav(parentGroup, body) {
  const nav = makeParentNav();
  const commandView = parentNavView(parentGroup);
  commandView.container = { querySelector: selector => (selector === '.ws-cmd-nav' ? nav : null) };
  const previousActive = globalThis.document.activeElement;
  try {
    return body({ commandView, nav, link: () => nav.querySelector('[data-cmd-parent-group]') });
  } finally {
    globalThis.document.activeElement = previousActive;
  }
}

test('a resolved parent is patched in after Home without rebuilding the header', () => {
  withParentNav(null, ({ commandView, nav, link }) => {
    let renders = 0;
    commandView.render = () => renders++;
    commandView.syncParentGroupLink();
    assert.equal(link(), null);

    commandView.page.parentGroup = STUDIO;
    commandView.syncParentGroupLink();
    assert.deepEqual(
      nav.items.map(item => item.getAttribute('href')),
      ['/', '/workspaces/studio-sessions', '/workspaces/drum-tracking/plans']
    );
    assert.equal(link().getAttribute('title'), 'Open the group Studio Sessions');

    // The same parent again leaves the very same element in place.
    const first = link();
    commandView.page.parentGroup = { ...STUDIO };
    commandView.syncParentGroupLink();
    assert.equal(link(), first);
    assert.equal(renders, 0, 'only the link is touched');
  });
});

test('a renamed or moved parent replaces the link, and focus follows it', () => {
  withParentNav(STUDIO, ({ commandView, link }) => {
    commandView.syncParentGroupLink();
    link().focus();
    commandView.page.parentGroup = { ...STUDIO, name: 'Studio B', slug: 'studio-b' };
    commandView.syncParentGroupLink();
    assert.equal(link().getAttribute('href'), '/workspaces/studio-b');
    assert.equal(link().getAttribute('title'), 'Open the group Studio B');
    assert.equal(globalThis.document.activeElement, link());
  });
});

test('a removed parent takes its link away; focus on it returns to Home, other focus stays', () => {
  withParentNav(STUDIO, ({ commandView, nav, link }) => {
    commandView.syncParentGroupLink();
    link().focus();
    commandView.page.parentGroup = null;
    commandView.syncParentGroupLink();
    assert.equal(link(), null);
    assert.equal(globalThis.document.activeElement, nav.querySelector('[data-cmd-nav-home]'));
  });
  withParentNav(STUDIO, ({ commandView, nav, link }) => {
    commandView.syncParentGroupLink();
    const plans = nav.items[2];
    plans.focus();
    commandView.page.parentGroup = null;
    commandView.syncParentGroupLink();
    assert.equal(link(), null);
    assert.equal(globalThis.document.activeElement, plans, 'focus elsewhere is not moved');
  });
});

test('syncing before the header exists is a no-op', () => {
  const commandView = parentNavView(STUDIO);
  commandView.container = null;
  assert.doesNotThrow(() => commandView.syncParentGroupLink());
  commandView.container = { querySelector: () => null };
  assert.doesNotThrow(() => commandView.syncParentGroupLink());
});

// render() rebuilds the whole header. Everything but its focus bookkeeping is
// stubbed here, and each innerHTML write builds a fresh nav from the markup.
function renderFocusView(parentGroup) {
  const commandView = parentNavView(parentGroup);
  for (const name of Object.getOwnPropertyNames(WorkspaceCommandView.prototype)) {
    if (['constructor', 'render', 'restoreParentGroupFocus'].includes(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(WorkspaceCommandView.prototype, name);
    if (typeof descriptor.value === 'function') commandView[name] = () => '';
  }
  commandView.commandBarHTML = () =>
    '<div class="ws-cmd-nav">' +
    parentNavView(commandView.page.parentGroup).parentGroupLinkHTML() +
    '</div>';
  let nav = makeParentNav();
  commandView.container = {
    set innerHTML(html) {
      nav = makeParentNav();
      if (html.includes('data-cmd-parent-group')) {
        nav.items[0].insertAdjacentHTML('afterend', html.slice(html.indexOf('<a')));
      }
    },
    get innerHTML() {
      return '';
    },
    querySelector: selector => (selector === '.ws-cmd-nav' ? nav : null),
    querySelectorAll: () => []
  };
  return { commandView, nav: () => nav };
}

test('a full render keeps focus on the group link, or hands it to Home if the link is gone', () => {
  const previousActive = globalThis.document.activeElement;
  try {
    const kept = renderFocusView(STUDIO);
    kept.commandView.render();
    kept.nav().querySelector('[data-cmd-parent-group]').focus();
    kept.commandView.render();
    assert.equal(
      globalThis.document.activeElement,
      kept.nav().querySelector('[data-cmd-parent-group]')
    );

    const gone = renderFocusView(STUDIO);
    gone.commandView.render();
    gone.nav().querySelector('[data-cmd-parent-group]').focus();
    gone.commandView.page.parentGroup = null;
    gone.commandView.render();
    assert.equal(
      globalThis.document.activeElement,
      gone.nav().querySelector('[data-cmd-nav-home]')
    );

    const elsewhere = renderFocusView(STUDIO);
    elsewhere.commandView.render();
    const other = { hasAttribute: () => false, getAttribute: () => null };
    globalThis.document.activeElement = other;
    elsewhere.commandView.page.parentGroup = null;
    elsewhere.commandView.render();
    assert.equal(globalThis.document.activeElement, other, 'focus elsewhere is left alone');
  } finally {
    globalThis.document.activeElement = previousActive;
  }
});

// ── Follow-ups panel relocation (PRD hq-details-landing FR1-FR5) ──────────
//
// A small tree DOM: nodes have real parents, so a moved node leaves its old
// place, and moving a focused node blurs it the way a browser does. render()
// runs for real; every other method is stubbed except the shared-surface
// machinery and the follow-ups surface.

function makeTreeDoc() {
  const doc = { activeElement: null };
  class TreeNode {
    constructor(tag, nodeType = 1) {
      this.tagName = tag;
      this.nodeType = nodeType;
      this.id = '';
      this.className = '';
      this.textContent = '';
      this.type = '';
      this.href = '';
      this.hidden = false;
      this.dataset = {};
      this.attributes = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = {};
    }
    detach() {
      if (!this.parentNode) return;
      const siblings = this.parentNode.children;
      siblings.splice(siblings.indexOf(this), 1);
      this.parentNode = null;
      // Leaving the tree blurs a focused descendant.
      if (doc.activeElement && this.contains(doc.activeElement)) doc.activeElement = doc.body;
    }
    appendChild(child) {
      child.detach();
      this.children.push(child);
      child.parentNode = this;
      return child;
    }
    append(...nodes) {
      nodes.forEach(node => this.appendChild(node));
    }
    insertBefore(child, ref) {
      child.detach();
      const index = ref ? this.children.indexOf(ref) : -1;
      if (index < 0) this.children.push(child);
      else this.children.splice(index, 0, child);
      child.parentNode = this;
      return child;
    }
    contains(node) {
      for (let at = node; at; at = at.parentNode) if (at === this) return true;
      return false;
    }
    set innerHTML(html) {
      [...this.children].forEach(child => child.detach());
      if (this.onHTML) this.onHTML(String(html));
    }
    get innerHTML() {
      return '';
    }
    setAttribute(name, value) {
      this.attributes[name] = String(value);
    }
    getAttribute(name) {
      return name in this.attributes ? this.attributes[name] : null;
    }
    hasAttribute(name) {
      return name in this.attributes;
    }
    removeAttribute(name) {
      delete this.attributes[name];
    }
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    }
    click() {
      return this.listeners.click && this.listeners.click();
    }
    focus() {
      doc.activeElement = this;
    }
    scrollIntoView(options) {
      this.scrolledWith = options;
    }
    getClientRects() {
      for (let at = this; at; at = at.parentNode) {
        if (at.hidden) return [];
        if (at === doc.body) return [{}];
      }
      return [];
    }
    matches(selector) {
      if (selector.startsWith('#')) return this.id === selector.slice(1);
      if (selector.startsWith('.')) return this.className.split(/\s+/).includes(selector.slice(1));
      if (selector.startsWith('[')) {
        const [, name, value] = selector.slice(1, -1).match(/^([^=]+)(?:="([^"]*)")?$/) || [];
        return value === undefined ? this.hasAttribute(name) : this.getAttribute(name) === value;
      }
      return false;
    }
    querySelectorAll(selector) {
      const out = [];
      const walk = node =>
        node.children.forEach(child => {
          if (child.nodeType === 1 && child.matches(selector)) out.push(child);
          walk(child);
        });
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }
  doc.createElement = tag => new TreeNode(tag);
  doc.createComment = () => new TreeNode('#comment', 8);
  doc.body = new TreeNode('body');
  doc.getElementById = id => doc.body.querySelector('#' + id);
  doc.querySelector = selector => doc.body.querySelector(selector);
  doc.activeElement = doc.body;
  return doc;
}

const FOLLOW_UPS_KEEP = new Set([
  'constructor',
  'render',
  'renderFollowUpsHost',
  'parkFollowUpsSurface',
  'syncFollowUpsSurface',
  'syncSharedSurfaces',
  'ensureSharedSurfaceAnchor',
  'mountSharedSurface',
  'restoreSharedSurface',
  'restoreSharedSurfaces',
  'setCommandViewMode',
  'normalizeCommandViewMode'
]);

async function followUpsPage({ followups, search = '' } = {}) {
  const doc = makeTreeDoc();
  const container = doc.createElement('div');
  container.id = 'workspaceCommandView';
  // Each render writes fresh markup; only the follow-ups host matters here.
  container.onHTML = html => {
    if (!html.includes('data-cmd-followups-host')) return;
    const host = doc.createElement('div');
    host.setAttribute('data-cmd-followups-host', '');
    container.appendChild(host);
  };
  const sharedHosts = doc.createElement('div');
  sharedHosts.id = 'workspace-detail-shared-hosts';
  sharedHosts.hidden = true;
  const mount = doc.createElement('div');
  mount.id = 'workspaceFollowupMount';
  mount.hidden = true;
  doc.body.append(container, sharedHosts);
  sharedHosts.appendChild(mount);

  const posted = [];
  const controller = await wireWorkspaceFollowUps({
    doc,
    workspaceId: 'hq-1',
    mount,
    locationSearch: search,
    storage: null,
    now: () => new Date(2026, 10, 2, 15),
    fetchImpl: async () => ({ ok: true, json: async () => ({ followups }) }),
    postImpl: async (url, body) => posted.push([url, body.id])
  });

  const commandView = new WorkspaceCommandView(null);
  for (const name of Object.getOwnPropertyNames(WorkspaceCommandView.prototype)) {
    if (FOLLOW_UPS_KEEP.has(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(WorkspaceCommandView.prototype, name);
    if (typeof descriptor.value === 'function') commandView[name] = () => '';
  }
  Object.assign(commandView, {
    container,
    active: true,
    viewMode: 'details',
    page: { workspace: {} },
    sharedSurfaceAnchors: {}
  });
  const count = () => doc.body.querySelectorAll('#workspaceFollowupMount').length;
  const host = () => container.querySelector('[data-cmd-followups-host]');
  return { doc, commandView, mount, sharedHosts, posted, controller, count, host };
}

function withFollowUpsGlobals(doc, api, run) {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = doc;
  globalThis.window = api ? { WorkspaceFollowUps: api } : {};
  return Promise.resolve()
    .then(run)
    .finally(() => {
      globalThis.document = originalDocument;
      globalThis.window = originalWindow;
    });
}

const HQ_FOLLOW_UPS = [
  {
    id: 'f1',
    title: 'Master track 7',
    category: 'i_owe',
    status: 'active',
    due_at: new Date(2026, 10, 5, 23, 59, 59).toISOString(),
    source: { type: 'note_item' },
    presentation: { source_label: 'Second Brain', source_name: 'Album Release', link: '' }
  },
  {
    id: 'f2',
    title: 'Ask Marco which one the label prefers',
    category: 'needs_decision',
    status: 'active',
    source: { type: 'note_item' }
  }
];

test('follow-ups: render, re-render and every mode switch leave one live panel in the right place', async () => {
  const page = await followUpsPage({ followups: HQ_FOLLOW_UPS });
  const { doc, commandView, mount, sharedHosts, posted, count, host } = page;
  await withFollowUpsGlobals(doc, null, async () => {
    const inHost = label => {
      assert.equal(count(), 1, label + ': exactly one panel node');
      assert.ok(host(), label + ': the layout has a follow-ups host');
      assert.equal(mount.parentNode, host(), label + ': the panel sits in the host');
      assert.equal(mount.hidden, false, label + ': the panel shows');
    };
    const atHome = label => {
      assert.equal(count(), 1, label + ': exactly one panel node');
      assert.equal(mount.parentNode, sharedHosts, label + ': the panel is back home');
    };

    commandView.render();
    inHost('first render');
    commandView.render();
    inHost('re-render');
    commandView.setCommandViewMode('map', { focus: false });
    inHost('map');
    commandView.setCommandViewMode('details', { focus: false });
    inHost('back to details');
    commandView.setCommandViewMode('tickets', { focus: false });
    atHome('tickets');
    assert.equal(host(), null, 'tickets renders no host');
    commandView.setCommandViewMode('dashboard', { focus: false });
    atHome('dashboard');
    commandView.setCommandViewMode('details', { focus: false });
    inHost('details again');

    // The node kept its listeners through every move: Done still posts.
    const done = mount
      .querySelectorAll('.modern-btn-primary')
      .find(button => button.textContent === 'Done');
    await done.click();
    assert.deepEqual(posted, [
      ['/api/personal-hq/followups/complete', done.parentNode.parentNode.dataset.followupId]
    ]);

    // Leaving the page's command view puts the panel home too.
    commandView.restoreSharedSurfaces();
    atHome('restoreSharedSurfaces');
  });
});

test('follow-ups: a focused control keeps focus through a background re-render', async () => {
  const page = await followUpsPage({ followups: HQ_FOLLOW_UPS });
  const { doc, commandView, mount } = page;
  await withFollowUpsGlobals(doc, null, async () => {
    commandView.render();
    const toggle = mount.querySelector('.workspace-followups-toggle');
    toggle.focus();
    commandView.render();
    assert.equal(doc.activeElement, toggle);
    commandView.setCommandViewMode('map', { focus: false });
    assert.equal(doc.activeElement, toggle);
  });
});

test('follow-ups: a workspace without follow-ups renders nothing (FR5)', async () => {
  const page = await followUpsPage({ followups: [] });
  const { doc, commandView, mount, count, host } = page;
  await withFollowUpsGlobals(doc, null, async () => {
    commandView.render();
    assert.equal(count(), 1);
    assert.equal(mount.parentNode, host());
    assert.equal(mount.hidden, true, 'mounting does not unhide an empty panel');
    assert.equal(mount.children.length, 0);
  });
});

test('follow-ups: a deep-linked card rendered while parked is scrolled into view once it has a place (FR4)', async () => {
  const page = await followUpsPage({ followups: HQ_FOLLOW_UPS, search: '?follow_up=f2' });
  const { doc, commandView, mount, controller } = page;
  const card = mount
    .querySelectorAll('.hq-followup-card')
    .find(node => node.dataset.followupId === 'f2');
  assert.match(card.className, /is-deep-linked/);
  card.scrolledWith = null;
  const api = { refocus: () => controller.refocus() };
  await withFollowUpsGlobals(doc, api, async () => {
    doc.activeElement = doc.body;
    commandView.render();
    assert.deepEqual(card.scrolledWith, { block: 'center' });
    assert.equal(doc.activeElement, card);

    // Later re-renders keep focus on the card but never scroll again.
    card.scrolledWith = null;
    commandView.render();
    commandView.setCommandViewMode('map', { focus: false });
    assert.equal(card.scrolledWith, null);
    assert.equal(doc.activeElement, card);
  });
});

// --- HQ Details hosts (PRD 766 FR3/FR4) ---------------------------------------
// Overview mounts only the quick capture; the Daily Brief and Memory
// continue to use their existing stat modal.

const HQ_PANELS_KEEP = new Set([
  ...FOLLOW_UPS_KEEP,
  'renderHQDetails',
  'renderHQNotesHost',
  'hqNotesHost',
  'parkHQPanels',
  'syncHQPanels',
  'notesState',
  'mountDailyBriefPanel'
]);

// A present notebook Ori set up.
const CONNECTED_VAULT = {
  status: 'connected',
  source: { name: 'Second Brain', origin: 'created_by_ori' }
};

function hqPanelsPage({ secondBrain = CONNECTED_VAULT } = {}) {
  const doc = makeTreeDoc();
  const container = doc.createElement('div');
  container.id = 'workspaceCommandView';
  container.onHTML = html => {
    for (const [attr, value] of [
      ['data-cmd-followups-host', ''],
      ['data-cmd-hq-host', 'notes']
    ]) {
      if (!html.includes(attr)) continue;
      const host = doc.createElement('div');
      host.setAttribute(attr, value);
      container.appendChild(host);
    }
  };
  const sharedHosts = doc.createElement('div');
  sharedHosts.id = 'workspace-detail-shared-hosts';
  sharedHosts.hidden = true;
  const followups = doc.createElement('div');
  followups.id = 'workspaceFollowupMount';
  const config = doc.createElement('div');
  config.id = 'workspace-detail-settings-panel';
  doc.body.append(container, sharedHosts);
  sharedHosts.append(followups, config);

  const commandView = new WorkspaceCommandView(null);
  for (const name of Object.getOwnPropertyNames(WorkspaceCommandView.prototype)) {
    if (HQ_PANELS_KEEP.has(name)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(WorkspaceCommandView.prototype, name);
    if (typeof descriptor.value === 'function') commandView[name] = () => '';
  }
  const loads = [];
  Object.assign(commandView, {
    container,
    active: true,
    viewMode: 'details',
    page: { workspace: { id: 'hq-1', designation: 'personal_hq' } },
    sharedSurfaceAnchors: {},
    isPersonalHQ: () => true,
    watchtowerWorkspaceID: () => 'hq-1',
    hqQuickCapture: { mount: (host, view) => loads.push({ host, view }) },
    _notes: { hqWorkspaceID: 'hq-1', status: 'ready', secondBrain }
  });
  return { doc, container, sharedHosts, config, commandView, loads };
}

test('HQ Overview attaches just quick capture to its Notes slot', () => {
  const { doc, container, commandView, loads } = hqPanelsPage();
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    commandView.render();
    const host = container.querySelector('[data-cmd-hq-host="notes"]');
    assert.ok(host);
    assert.deepEqual(loads.at(-1), { host, view: CONNECTED_VAULT });
    // Rendering Overview opens nothing: the inventory belongs to the map.
    assert.ok(!commandView.statModalSection, 'no panel opened by Overview');
  } finally {
    globalThis.document = originalDocument;
  }
});

test('HQ Details: the Daily Brief and Memory panels survive a re-render in the stat modal', () => {
  const page = hqPanelsPage();
  const { doc, config, commandView } = page;
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    const modal = doc.createElement('div');
    const panel = doc.createElement('div');
    panel.className = 'ws-cmd-modal-panel';
    modal.appendChild(panel);
    const briefRoot = doc.createElement('div');
    commandView.statModalEl = modal;
    commandView.ensureDailyBriefPanel = () => ({ root: briefRoot });
    // The modal's repaint, reduced to the two live surfaces it attaches.
    commandView.renderStatModalBody = function () {
      if (this.statModalSection === 'daily-brief') this.mountDailyBriefPanel(panel);
      if (this.statModalSection === 'memory')
        this.mountSharedSurface('config', '#workspace-detail-settings-panel', panel);
    };

    commandView.statModalSection = 'daily-brief';
    commandView.render();
    assert.equal(
      modal.parentNode,
      doc.body,
      'the manager lives outside replaceable Command markup'
    );
    assert.equal(briefRoot.parentNode, panel, 'with the brief root inside');
    commandView.render();
    assert.equal(briefRoot.parentNode, panel, 'the same brief root after a second render');

    commandView.statModalSection = 'memory';
    commandView.render();
    assert.equal(config.parentNode, panel, 'Memory shows the config surface');
    commandView.render();
    assert.equal(config.parentNode, panel, 'still the same node after a re-render');
    assert.equal(doc.body.querySelectorAll('#workspace-detail-settings-panel').length, 1);
  } finally {
    globalThis.document = originalDocument;
  }
});

// --- HQ Details header and attention strip (PRD 766 FR5–FR13) -----------------

// The whole HQ Details write, through the real render(), for the same state as
// the ordinary snapshot but designated the Personal HQ.
function hqDetailsMarkup({
  document: doc = { getElementById: () => null },
  window: win = {}
} = {}) {
  const originals = {
    document: globalThis.document,
    window: globalThis.window,
    fetch: globalThis.fetch
  };
  globalThis.document = doc;
  globalThis.window = win;
  // No network in a unit test: the station reads degrade instead.
  globalThis.fetch = undefined;
  const container = {
    hidden: false,
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const commandView = Object.create(WorkspaceCommandView.prototype);
  Object.assign(commandView, {
    container,
    detailedView: { hidden: false },
    toggleBtn: makeToggleButton(),
    active: true,
    viewMode: 'details',
    page: {
      workspaceId: 'hq-1',
      workspace: {
        id: 'hq-1',
        name: 'My HQ',
        description: 'Where my day starts.',
        designation: 'personal_hq',
        tags: ['home'],
        workspace_settings: { workflow: { mode: 'guided' } },
        ticket_counts: { review: 1, in_progress: 2, ready: 3, done: 4 },
        mcp_bindings: [],
        skill_bindings: []
      },
      tasks: [],
      files: [],
      notes: [],
      schedules: [],
      sessions: [],
      directories: [],
      buildAgentGroups: () => [
        { name: 'Builder', isWorkspaceAgent: true, isUnassigned: false, tasks: [] },
        { name: 'Atlas', isWorkspaceAgent: true, isUnassigned: false, tasks: [] }
      ],
      isWorkspaceEntryAgent: name => name === 'Atlas',
      getAgentAvatarPresentation: name => ({ initials: name.slice(0, 2), style: '' }),
      getAgentRosterStatus: () => ({ key: 'idle', label: 'Idle' }),
      getAgentProfile: () => ({}),
      getAgentModelPresentation: () => ({ empty: false, model: 'gpt-test' }),
      getAgentSkillSummary: () => ({ count: 0 })
    },
    persist() {}
  });
  try {
    commandView.render();
  } finally {
    globalThis.document = originals.document;
    globalThis.window = originals.window;
    globalThis.fetch = originals.fetch;
  }
  return { html: container.innerHTML, commandView };
}

test('HQ Overview: the header keeps identity and Settings, without facts or a workflow subtitle', () => {
  const { html } = hqDetailsMarkup({
    window: {
      workspaceMission: { getSummary: () => ({ mission: 'Keep my week on track' }) },
      WorkspaceContinuityStatus: {
        view: { state: 'ready', label: 'Ready to move as of 11/3/2026, 9:00:00 AM' }
      }
    }
  });
  assert.ok(
    html.startsWith('<header class="ws-cmd-topbar ws-cmd-compact ws-hq-header"'),
    'header is first'
  );
  assert.match(html, /<h2>My HQ<\/h2>/);
  assert.match(html, /ws-cmd-hq-badge">Personal HQ<\/span>/);
  assert.doesNotMatch(html, /id="workspace-command-subtitle"/);
  assert.match(html, /Where my day starts\./);
  assert.match(html, /data-cmd-settings aria-haspopup="dialog"/);
  assert.doesNotMatch(html.split('</header>')[0], /data-cmd-edit-identity=/);
  assert.doesNotMatch(html, /ws-hq-facts|data-cmd-hq-goal-edit/);
  assert.match(html, /ws-hq-team-name[^>]*>Atlas</);
  assert.match(html, /data-cmd-hq-rail="goal"[\s\S]*Keep my week on track/);
  assert.match(html, /ws-hq-portability[\s\S]*data-cmd-continuity-mount/);
  // The complete portability status is in the rail, not the header.
  assert.doesNotMatch(html.split('</header>')[0], /as of|data-cmd-continuity-mount/);
  // The agent-first composition is gone from the HQ (FR2).
  assert.doesNotMatch(html, /ws-cmd-garrison|ws-cmd-work-first|data-cmd-admin|ws-cmd-mission"/);
});

test('HQ Overview uses the shared primary views and Settings, with no Plans link or More views menu', () => {
  const { html } = hqDetailsMarkup();
  const nav = html.match(/<nav class="ws-cmd-view-switch"[^>]*>(.*?)<\/nav>/)[1];
  for (const mode of ['details', 'map', 'tickets'])
    assert.match(nav, new RegExp('data-cmd-view-mode="' + mode + '"'));
  assert.match(nav, />Overview<\/button>/);
  assert.doesNotMatch(nav, /<details|data-cmd-disclosure|More views/);
  assert.doesNotMatch(nav, /\/plans|>Plans</);
  assert.doesNotMatch(nav, /\/canvas|>Canvas</);
  assert.doesNotMatch(nav, /Diagnostics|Orchestration Skills/);
  assert.match(html, /data-cmd-settings aria-haspopup="dialog"/);
  assert.doesNotMatch(nav, /\/diagnostics/);
});

// The Personal HQ has its own More views menu, separate from the shared header
// disclosure above. The workspace canvas is retired, so it lists two items.
test('the Personal HQ More views menu lists Diagnostics and Orchestration Skills, no Canvas', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  Object.assign(view, {
    hqMoreViewsOpen: true,
    workspaceRoute: path => '/workspaces/my-hq' + path,
    workflowHref: () => '/workflows'
  });
  const html = view.hqMoreViewsHTML();
  const items = [
    ...html.matchAll(/<a role="menuitem" class="ws-hq-menu-item" href="([^"]*)">([^<]*)<\/a>/g)
  ].map(match => [match[2], match[1]]);
  assert.deepEqual(items, [
    ['Diagnostics', '/workspaces/my-hq/diagnostics'],
    ['Orchestration Skills', '/workflows']
  ]);
  assert.doesNotMatch(html, /canvas/i);
});

test('HQ Overview keeps counts with Tickets and the specialized content instead of stat tiles', () => {
  const { html, commandView } = hqDetailsMarkup();
  assert.doesNotMatch(html, /ws-cmd-readout/);
  assert.match(html, /data-cmd-ticket-count>6</);
  assert.match(html, /data-cmd-hq-needs/);
  assert.match(html, /data-cmd-followups-host/);
  assert.match(html, /ws-hq-team-title/);
  // Existing source semantics remain: unknown follow-ups is not zero.
  assert.equal(commandView.hqTilesValues().followups.value, '—');
});

test('HQ Overview has one Needs you panel, including the no-model setup action', () => {
  const quiet = hqDetailsMarkup().html;
  assert.doesNotMatch(quiet, /data-cmd-hq-attention|Needs your attention/);
  assert.match(quiet, /Nothing needs you right now\./);
  const { html, commandView } = hqDetailsMarkup({
    window: {
      workspaceMission: {
        getSummary: () => ({ mission: '' }),
        getState: () => ({ needs_attention: 'Set up a model to get suggestions.' })
      }
    }
  });
  assert.equal((html.match(/data-cmd-hq-needs /g) || []).length, 1);
  assert.match(html, /<span class="ws-hq-chip is-setup">Setup<\/span>/);
  assert.match(html, /data-cmd-hq-needs-action="setup:goal#0">Set up a model</);
  assert.equal(commandView._hqNeedsYouRows.length, 1);
  assert.doesNotMatch(html, /data-cmd-hq-attention/);
});

function fakeMount({ text, buttons = [], hidden = false }) {
  const controls = buttons.map(label => ({
    nodeType: 1,
    tagName: 'BUTTON',
    textContent: label,
    hidden: false,
    disabled: false,
    childNodes: [],
    clicks: 0,
    closest: () => null,
    click() {
      this.clicks += 1;
    }
  }));
  return {
    nodeType: 1,
    tagName: 'DIV',
    hidden,
    childNodes: [{ nodeType: 3, nodeValue: text }, ...controls],
    querySelectorAll: () => controls,
    controls
  };
}

test('HQ Details: setup rows retain both actions, delegated to their existing mount', () => {
  const wizard = fakeMount({ text: 'Setup · 2 of 4 steps done', buttons: ['Continue setup'] });
  const email = fakeMount({ text: 'Connect your inbox', buttons: ['Connect', 'Later', 'Help'] });
  const janitorLike = fakeMount({ text: 'Hidden one', hidden: true });
  const mounts = {
    setupWizardBanner: wizard,
    workspaceEmailConnectMount: email,
    workspaceGroupRequirementStatus: janitorLike
  };
  const doc = { getElementById: id => mounts[id] || null };
  const { html, commandView } = hqDetailsMarkup({ document: doc });
  assert.deepEqual(
    commandView._hqNeedsYouRows.map(entry => [entry.key, entry.category, entry.sentence]),
    [
      ['setup:wizard', 'Setup', 'Setup · 2 of 4 steps done'],
      ['setup:email', 'Email', 'Connect your inbox']
    ]
  );
  // At most two actions per line.
  assert.match(html, /data-cmd-hq-needs-action="setup:email#1">Later</);
  assert.doesNotMatch(html, />Help</);

  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    commandView.runHQNeedsYouAction('setup:email#1');
    commandView.runHQNeedsYouAction('setup:wizard#0');
  } finally {
    globalThis.document = originalDocument;
  }
  assert.equal(email.controls[1].clicks, 1, 'the mount’s own Later button ran');
  assert.equal(wizard.controls[0].clicks, 1, 'and the wizard’s Continue setup');
});

test('HQ Needs you merges waiting and Review tickets, caps at five, and opens the specific ticket', () => {
  const mounts = {
    setupWizardBanner: fakeMount({ text: 'Finish setup', buttons: ['Continue'] }),
    blueprintIntakePending: fakeMount({ text: '2 changes', buttons: ['Review changes'] })
  };
  const doc = { getElementById: id => mounts[id] || null };
  const { commandView } = hqDetailsMarkup({ document: doc });
  commandView.page.tasks = [
    { id: 't1', status: 'waiting_for_choice', description: 'Approve the plan', to: 'Atlas' },
    ...['r1', 'r2', 'r3'].map(id => ({
      id,
      ticket_state: 'review',
      status: 'completed',
      description: id
    })),
    { id: 'done', ticket_state: 'done', status: 'completed', description: 'Already accepted' }
  ];
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    const inner = commandView.hqNeedsYouInnerHTML();
    assert.match(inner, /Show all \(6\)/);
    assert.equal(commandView._hqNeedsYouRows.length, 5);
    assert.equal((inner.match(/class="ws-hq-needs-row"/g) || []).length, 5);
    assert.match(inner, /Atlas \(Lead\) is waiting on you: Approve the plan\./);
    assert.match(inner, /Ready for review: r1\./);
    assert.doesNotMatch(inner, /Already accepted/);
    const opened = [];
    commandView.runWorkAction = (...args) => opened.push(args);
    commandView.runHQNeedsYouAction('ticket:r1#0', 'review-button');
    assert.deepEqual(opened, [['open', 'r1', 'review-button']]);
    commandView.hqNeedsYouExpanded = true;
    const all = commandView.hqNeedsYouInnerHTML();
    assert.equal((all.match(/class="ws-hq-needs-row"/g) || []).length, 6);
    assert.doesNotMatch(all, /Show all/);
  } finally {
    globalThis.document = originalDocument;
  }
});

test('on-demand suggestions never suppress a ready brief; the Needs you panel still updates live', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.hqAttentionState = () => ({ brief: { readyToday: true } });
  commandView.firstVisit = {
    view: () => ({
      card: 'full',
      steps: [{ key: 'brief', resolved: false }],
      layout: { hideEmptyNeeds: true }
    })
  };
  assert.equal(commandView.hqNeedsYou().total, 1);
  assert.doesNotMatch(commandView.hqNeedsYouHTML(), /data-cmd-hq-needs[^>]* hidden>/);
  const needs = { innerHTML: '', hidden: false };
  commandView.container = {
    querySelector: selector => (selector === '[data-cmd-hq-needs]' ? needs : null)
  };
  commandView.active = true;
  commandView.rememberHQFocus = () => {};
  commandView.restoreHQFocus = () => {};
  commandView.paintHQLive();
  assert.equal(needs.hidden, false);
  commandView.hqAttentionState = () => ({ goal: { reason: 'Set up a model' } });
  commandView.paintHQLive();
  assert.equal(needs.hidden, false);
  assert.match(needs.innerHTML, /Set up a model/);
  commandView.hqAttentionState = () => ({ brief: { readyToday: true } });
  commandView.firstVisit.view = () => ({ card: 'bar', steps: [], layout: {} });
  assert.equal(commandView.hqNeedsYou().total, 1);
});

test('Flow keeps its own ticket and brief nodes, without adding those rows to Needs you', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.hqMailRows = () => [{ index: 0, subject: 'Reply please' }];
  commandView.hqAttentionState = () => ({
    waiting: [{ taskId: 'answer' }],
    review: [{ taskId: 'review' }],
    brief: { readyToday: true },
    goal: { reason: 'Set up a model' }
  });
  assert.equal(commandView.hqNeedsYou().total, 5);
  commandView.viewMode = 'map';
  assert.equal(commandView.hqNeedsYou().total, 1);
  assert.deepEqual(
    commandView.hqFlowModel([]).needs.map(node => node.key),
    ['needs-you', 'follow-ups', 'brief', 'tasks']
  );
});

test('HQ Details main column: Needs you, Notes, Follow-ups, then the stations grid (FR14–FR18)', () => {
  const { html } = hqDetailsMarkup();
  const main = html.match(/<main class="ws-cmd-main ws-hq-main">(.*)<\/main>/)[1];
  const at = marker => main.indexOf(marker);
  assert.ok(main.startsWith('<section class="ws-hq-panel ws-hq-needs"'), 'Needs you is first');
  assert.ok(at('data-cmd-hq-needs') < at('data-cmd-hq-host="notes"'));
  assert.ok(at('data-cmd-hq-host="notes"') < at('data-cmd-followups-host'));
  assert.ok(at('data-cmd-followups-host') < at('ws-hq-stations'));
  // No agent deck on the HQ (FR18).
  assert.doesNotMatch(html, /ws-cmd-garrison|data-cmd-agent-tab|ws-cmd-roster/);
});

test('HQ Details: configured and checking stations are cards; Notes remains its own panel', () => {
  const { html } = hqDetailsMarkup();
  const grid = html.match(/<ul class="ws-hq-station-grid">(.*?)<\/ul>/)[1];
  const cards = [...grid.matchAll(/data-cmd-hq-card="([^"]+)"/g)].map(match => match[1]);
  for (const key of ['watchtower', 'email', 'calendar-ops', 'daily-brief']) {
    assert.ok(cards.includes(key), key);
  }
  assert.ok(!cards.includes('second-brain'), 'Notes is its own panel');
  for (const card of grid.split('</li>').filter(Boolean)) {
    assert.match(
      card,
      /<span class="ws-hq-station-state">(Ready|Needs you|Running|Checking|Error)<\/span>/
    );
    assert.match(card, /<button type="button" class="ws-hq-station /, 'the whole card is a button');
    assert.match(card, /<span class="ws-hq-station-action" aria-hidden="true">[^<]+<\/span>/);
  }
});

test('HQ Details: the grid orders Needs you first and folds Not set up into setup buttons', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.mapStationRegistry = () => [
    { key: 'email', label: 'Email', state: () => ({ value: 'Set up Email Ops' }) },
    {
      key: 'watchtower',
      label: 'Watchtower',
      state: () => ({ value: 'All clear', tone: 'clear' })
    },
    {
      key: 'calendar-ops',
      label: 'Calendar Ops',
      state: () => ({ value: '2 conflicts', description: 'tomorrow', tone: 'attention' })
    },
    { key: 'second-brain', label: 'Notes', state: () => ({ value: '3 open', tone: 'clear' }) }
  ];
  const grid = commandView.hqStationsGridHTML();
  assert.deepEqual(
    [...grid.matchAll(/data-cmd-hq-card="([^"]+)"/g)].map(match => match[1]),
    ['calendar-ops', 'watchtower', 'email']
  );
  assert.doesNotMatch(grid, /ws-hq-station is-not-set-up/);
  assert.match(grid, /Not in use yet/);
  assert.match(
    grid,
    /class="ws-hq-unused-action" data-cmd-hq-card="email" aria-label="Set up Email">Email<\/button>/
  );
  assert.match(grid, /Set them up when you want them\./);

  // The station asking for the user is a Needs you row whose action is the
  // station's own (FR14).
  const ran = [];
  commandView.runHQStationAction = (key, trigger) => ran.push([key, trigger]);
  commandView.notesState = () => ({ secondBrain: null });
  const needs = commandView.hqNeedsYouInnerHTML();
  assert.match(needs, /<span class="ws-hq-chip is-calendar">Calendar<\/span>/);
  assert.match(needs, /Calendar Ops: 2 conflicts · Tomorrow/);
  assert.match(needs, /<span class="ws-hq-panel-count">1<\/span>/);
  commandView.runHQNeedsYouAction('station:calendar-ops', 'btn');
  assert.deepEqual(ran, [['calendar-ops', 'btn']]);

  commandView.mapStationRegistry = () => [];
  assert.match(
    commandView.hqNeedsYouInnerHTML(),
    /<p class="ws-hq-empty">Nothing needs you right now\.<\/p>/
  );
});

test('HQ Details: only unused stations still have setup actions; no stations means no section', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.mapStationRegistry = () => [
    { key: 'email', label: 'Email', state: () => ({ value: 'Set up Email Ops' }) }
  ];
  const html = commandView.hqStationsGridHTML();
  assert.doesNotMatch(html, /<ul/);
  assert.match(html, /data-cmd-hq-card="email"/);
  commandView.mapStationRegistry = () => [
    { key: 'email', label: 'Email', state: () => ({ value: 'All clear', tone: 'clear' }) }
  ];
  assert.doesNotMatch(commandView.hqStationsGridHTML(), /ws-hq-unused|Not in use yet/);
  commandView.firstVisit = { view: () => ({ layout: { stationKeys: [], foldedStations: false } }) };
  assert.equal(
    commandView.hqStationsGridHTML(),
    '',
    'unrevealed stations stay absent during guidance'
  );
  commandView.firstVisit = null;
  commandView.mapStationRegistry = () => [];
  assert.equal(commandView.hqStationsGridHTML(), '');
});

test('HQ Details: a focused station card keeps focus through a re-render', () => {
  const page = hqPanelsPage();
  const { doc, container, commandView } = page;
  const originalOnHTML = container.onHTML;
  container.onHTML = html => {
    originalOnHTML(html);
    const fresh = doc.createElement('button');
    fresh.setAttribute('data-cmd-hq-card', 'watchtower');
    container.appendChild(fresh);
  };
  for (const name of ['rememberHQFocus', 'restoreHQFocus', 'syncHQNeedsYouSurface']) {
    commandView[name] = WorkspaceCommandView.prototype[name];
  }
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    commandView.render();
    const first = container.querySelector('[data-cmd-hq-card="watchtower"]');
    first.focus();
    commandView.render();
    const second = container.querySelector('[data-cmd-hq-card="watchtower"]');
    assert.notEqual(second, first, 'the card was rebuilt');
    assert.equal(doc.activeElement, second, 'and focus moved to its replacement');
  } finally {
    globalThis.document = originalDocument;
  }
});

// --- First-visit tips on the Overview (hq-part-tips.js, hq-tip-layer.js) ---------
// A pending first visit marks each explainable card with an outline and a `?`;
// a done one, and an HQ built before the feature, draws none of it.

function withTipGlobals(commandView, firstVisit, fn) {
  const originals = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { getElementById: () => null };
  globalThis.window = {};
  commandView.firstVisit = firstVisit;
  try {
    return fn();
  } finally {
    globalThis.document = originals.document;
    globalThis.window = originals.window;
  }
}

const pendingVisit = (state = 'pending') => ({
  state,
  view: () => ({ layout: { notes: true } }),
  ensure() {},
  bind() {}
});

function stationCell(grid, key) {
  return grid.split('</li>').find(cell => cell.includes('data-cmd-hq-card="' + key + '"'));
}

test('first-visit tips: a pending visit marks the Daily Brief card with an outline and a ? beside it', () => {
  const { commandView } = hqDetailsMarkup();
  withTipGlobals(commandView, pendingVisit(), () => {
    const grid = commandView.hqStationsGridHTML();
    const cell = stationCell(grid, 'daily-brief');
    assert.match(cell, /<button type="button" class="ws-hq-station [^"]*is-tip-marked"/);
    assert.match(cell, /data-hq-tip-part="daily-brief"/);
    assert.match(
      cell,
      /<button type="button" class="ws-hq-tip-mark" data-hq-tip-mark="daily-brief" aria-label="What is Daily Brief\?" aria-expanded="false" aria-controls="hq-part-tip"><span aria-hidden="true">\?<\/span><\/button>/
    );
    // The card is a button, so the ? sits beside it inside the same cell, never in it.
    assert.equal((cell.match(/<button/g) || []).length, 2);
    const card = cell.slice(0, cell.indexOf('</button>'));
    assert.doesNotMatch(card, /data-hq-tip-mark|ws-hq-tip-mark/);
    assert.ok(cell.indexOf('</button>') < cell.indexOf('ws-hq-tip-mark'));
    // The delegated station click handlers must not see the ?.
    const mark = cell.slice(cell.indexOf('ws-hq-tip-mark'));
    assert.doesNotMatch(mark, /data-cmd-hq-card|data-cmd-flow-node|data-cmd-hq-station/);
    // One ? per part, and the tip's words never land in the page markup.
    assert.equal((grid.match(/data-hq-tip-mark="daily-brief"/g) || []).length, 1);
    assert.doesNotMatch(grid, /A short read of your day/);
  });
});

test('first-visit tips: a part that has nothing to say gets no mark, and a done visit draws none', () => {
  const { commandView } = hqDetailsMarkup();
  withTipGlobals(commandView, pendingVisit(), () => {
    const grid = commandView.hqStationsGridHTML();
    // Email and Calendar Ops here are connected cards, and their sentences say "off".
    for (const key of ['email', 'calendar-ops']) {
      const cell = stationCell(grid, key);
      assert.ok(cell, key + ' is drawn');
      assert.doesNotMatch(cell, /data-hq-tip|tip-mark|is-tip-marked/, key);
    }
  });
  for (const state of ['done', '']) {
    withTipGlobals(commandView, pendingVisit(state), () => {
      assert.doesNotMatch(
        commandView.hqStationsGridHTML(),
        /data-hq-tip|tip-mark|is-tip-marked|hq-part-tip/,
        'state ' + JSON.stringify(state)
      );
    });
  }
  // No first-visit state at all (an HQ built before the feature).
  withTipGlobals(commandView, null, () => {
    assert.doesNotMatch(commandView.hqStationsGridHTML(), /data-hq-tip|tip-mark|is-tip-marked/);
  });
  // The whole page, as the pinned specs see it, is unchanged when not pending.
  assert.doesNotMatch(
    hqDetailsMarkup().html,
    /data-hq-tip|tip-mark|is-tip-marked|ws-hq-tip-cell|hq-part-tip/
  );
});

test('first-visit tips: they run on the Details view and the Flow Map of the HQ while the visit is pending', () => {
  const { commandView } = hqDetailsMarkup();
  const scope = (state, patch = {}) => {
    const saved = Object.fromEntries(Object.keys(patch).map(key => [key, commandView[key]]));
    Object.assign(commandView, patch);
    try {
      return withTipGlobals(commandView, pendingVisit(state), () => commandView.hqTipScope());
    } finally {
      Object.assign(commandView, saved);
    }
  };
  assert.equal(scope('pending'), 'overview');
  assert.equal(scope('done'), '');
  assert.equal(scope(''), '');
  assert.equal(scope('pending', { viewMode: 'map', isHQFlowMap: () => true }), 'flow');
  assert.equal(scope('done', { viewMode: 'map' }), '');
  assert.equal(
    scope('pending', { viewMode: 'map', isHQFlowMap: () => false }),
    '',
    'the Free arrangement gets nothing'
  );
  assert.equal(scope('pending', { viewMode: 'tickets' }), '');
  assert.equal(scope('pending', { active: false }), '');
  assert.equal(scope('pending', { isPersonalHQ: () => false }), '');
});

test('first-visit tips: the tip speaks in the lead agent’s name, with a face and the part’s sentence', () => {
  const { commandView } = hqDetailsMarkup();
  withTipGlobals(commandView, pendingVisit(), () => {
    const content = commandView.hqTipContent('daily-brief');
    assert.equal(content.sentence, 'A short read of your day, on the schedule you chose.');
    assert.equal(content.name, 'Atlas', 'the lead, not the first agent');
    assert.match(content.faceHTML, /ws-cmd-character is-roster idle/);
    assert.doesNotMatch(content.faceHTML, /working|alert|waiting/, 'no status ring on a tip');
    assert.equal(commandView.hqTipContent('nope'), null);
    assert.equal(commandView.hqTipContent('email'), null, 'a connected part has no tip');
  });
  withTipGlobals(commandView, pendingVisit('done'), () => {
    assert.equal(commandView.hqTipContent('daily-brief'), null);
  });
});

test('first-visit tips: the layer follows the visit and is gone once it is done', () => {
  const { commandView } = hqDetailsMarkup();
  withTipGlobals(commandView, pendingVisit(), () => {
    commandView.syncHQTips();
    assert.ok(commandView.hqTipLayer, 'created while pending');
    commandView.firstVisit.state = 'done';
    commandView.syncHQTips();
    assert.equal(commandView.hqTipLayer, null, 'destroyed when the visit is done');
    commandView.syncHQTips();
    assert.equal(commandView.hqTipLayer, null, 'and not made again');
  });
  // A visit that was never pending never builds one.
  const fresh = hqDetailsMarkup().commandView;
  withTipGlobals(fresh, pendingVisit(''), () => {
    fresh.syncHQTips();
    assert.equal(fresh.hqTipLayer ?? null, null);
  });
});

const TIP_NOTES = {
  created: { status: 'connected', source: { origin: 'created_by_ori' } },
  own: { status: 'connected', source: { origin: 'obsidian_vault' } },
  unset: { status: 'unset' }
};

function tipStore(seed = {}) {
  const data = new Map(Object.entries(seed));
  return {
    data,
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  };
}

test('first-visit tips: the Notes panel gets a ? beside its host, never inside it', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.notesState = () => ({ secondBrain: TIP_NOTES.created });
  withTipGlobals(commandView, pendingVisit(), () => {
    const host = commandView.renderHQNotesHost();
    assert.equal(
      host,
      '<div class="ws-hq-tip-cell"><div class="ws-hq-panel-host is-tip-marked" data-cmd-hq-host="notes" data-hq-tip-part="notes" data-hq-tip-trigger="mark"></div>' +
        '<button type="button" class="ws-hq-tip-mark" data-hq-tip-mark="notes" aria-label="What is Notes?" aria-expanded="false" aria-controls="hq-part-tip"><span aria-hidden="true">?</span></button></div>',
      'the host is empty and closed before the ?, which the panel move cannot erase'
    );
  });
  // Not pending: exactly the markup the pinned specs know.
  for (const state of ['done', '']) {
    withTipGlobals(commandView, pendingVisit(state), () => {
      assert.equal(
        commandView.renderHQNotesHost(),
        '<div class="ws-hq-panel-host" data-cmd-hq-host="notes"></div>'
      );
    });
  }
  // The sentence depends on which Notes there are, so it waits until they are read.
  commandView.notesState = () => ({ secondBrain: null });
  withTipGlobals(commandView, pendingVisit(), () => {
    assert.equal(
      commandView.renderHQNotesHost(),
      '<div class="ws-hq-panel-host" data-cmd-hq-host="notes"></div>'
    );
  });
});

test('first-visit tips: the Notes sentence follows the Notes the first visit reads', () => {
  const { commandView } = hqDetailsMarkup();
  const sentence = notes => {
    commandView.notesState = () => ({ secondBrain: notes });
    return withTipGlobals(
      commandView,
      pendingVisit(),
      () => commandView.hqTipContent('notes')?.sentence
    );
  };
  assert.match(sentence(TIP_NOTES.created), /^A folder you own\. I write there/);
  assert.match(sentence(TIP_NOTES.own), /^Your own vault\. I read it and never write there/);
  assert.match(sentence(TIP_NOTES.unset), /^Off for now\. Set it up and I keep what I learn/);
});

test('first-visit tips: a looked-at part loses its mark, but not while its tip is open or its ? has focus', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.notesState = () => ({ secondBrain: TIP_NOTES.created });
  const storage = tipStore();
  commandView.railStorage = () => storage;
  withTipGlobals(commandView, pendingVisit(), () => {
    const marks = () =>
      [...commandView.hqStationsGridHTML().matchAll(/data-hq-tip-mark="([^"]+)"/g)]
        .map(match => match[1])
        .sort();
    assert.deepEqual(marks(), ['daily-brief', 'memory', 'watchtower']);

    commandView.hqTipShown('daily-brief');
    assert.deepEqual(marks(), ['memory', 'watchtower'], 'looked at: the ? goes');
    const grid = commandView.hqStationsGridHTML();
    const cell = stationCell(grid, 'daily-brief');
    assert.doesNotMatch(cell, /is-tip-marked/, 'and so does the outline');
    assert.match(cell, /data-hq-tip-part="daily-brief"/, 'the card can still show its tip');
    assert.match(cell, /<button type="button" class="ws-hq-station /, 'it is still a plain card');

    // The tip showing now keeps its mark through a repaint.
    commandView.hqTipLayer = { currentKey: () => 'daily-brief' };
    assert.deepEqual(marks(), ['daily-brief', 'memory', 'watchtower']);
    commandView.hqTipLayer = null;
    assert.deepEqual(marks(), ['memory', 'watchtower']);

    // So does a ? that holds focus: dropping it would drop the person's place.
    globalThis.document.activeElement = {
      getAttribute: name => (name === 'data-hq-tip-mark' ? 'daily-brief' : null)
    };
    commandView.container.contains = () => true;
    assert.deepEqual(marks(), ['daily-brief', 'memory', 'watchtower']);
    globalThis.document.activeElement = null;
    assert.deepEqual(marks(), ['memory', 'watchtower']);
  });
});

test('first-visit tips: a part looked at EARLIER does not get its mark back when its tip opens', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.notesState = () => ({ secondBrain: TIP_NOTES.created });
  const storage = tipStore({
    'ori:hq-tips-looked:hq-1': JSON.stringify(['daily-brief'])
  });
  commandView.railStorage = () => storage;
  withTipGlobals(commandView, pendingVisit(), () => {
    const marks = () =>
      [...commandView.hqStationsGridHTML().matchAll(/data-hq-tip-mark="([^"]+)"/g)]
        .map(match => match[1])
        .sort();
    assert.deepEqual(marks(), ['memory', 'watchtower']);
    // Its tip opens on hover or focus (the layer reports it as shown again):
    // there was no mark to keep, so a repaint must not draw one.
    commandView.hqTipLayer = { currentKey: () => 'daily-brief' };
    commandView.hqTipShown('daily-brief');
    assert.deepEqual(marks(), ['memory', 'watchtower']);
    // A part looked at for the first time keeps the mark it has until its tip closes.
    commandView.hqTipLayer = { currentKey: () => 'watchtower' };
    commandView.hqTipShown('watchtower');
    assert.deepEqual(marks(), ['memory', 'watchtower']);
    commandView.hqTipLayer = null;
    assert.deepEqual(marks(), ['memory'], 'and loses it once the tip is gone');
  });
});

test('first-visit tips: a ? kept by focus is settled once focus leaves it', () => {
  const { commandView } = hqDetailsMarkup();
  const storage = tipStore();
  commandView.railStorage = () => storage;
  const removed = [];
  const classes = [];
  let onFocusOut = null;
  let listeners = 0;
  const mark = {
    getAttribute: () => 'daily-brief',
    remove: () => removed.push('daily-brief'),
    addEventListener: (type, fn, options) => {
      assert.equal(type, 'focusout');
      assert.deepEqual(options, { once: true });
      listeners += 1;
      onFocusOut = fn;
    }
  };
  const part = { classList: { remove: name => classes.push(name) } };
  const timers = [];
  const originalSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = fn => timers.push(fn);
  try {
    withTipGlobals(commandView, pendingVisit(), () => {
      commandView.container = {
        querySelectorAll: () => [mark],
        querySelector: () => part,
        contains: () => true
      };
      commandView.hqTipShown('daily-brief');
      globalThis.document.activeElement = {
        getAttribute: name => (name === 'data-hq-tip-mark' ? 'daily-brief' : null)
      };
      // The tip closed (Escape) but the ? still has focus: it stays, and waits.
      commandView.settleHQTipMarks();
      commandView.settleHQTipMarks();
      assert.deepEqual(removed, []);
      assert.equal(listeners, 1, 'one watcher, however often it is asked');
      // Focus leaves: after the browser has settled it, the mark goes.
      globalThis.document.activeElement = null;
      onFocusOut();
      assert.equal(timers.length, 1);
      timers.shift()();
      assert.deepEqual(removed, ['daily-brief']);
      assert.deepEqual(classes, ['is-tip-marked']);
    });
  } finally {
    globalThis.setTimeout = originalSetTimeout;
  }
});

test('first-visit tips: a blocked store only means the mark shows again, and nothing throws', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.notesState = () => ({ secondBrain: TIP_NOTES.created });
  const refusing = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    }
  };
  for (const storage of [refusing, null]) {
    commandView.railStorage = () => storage;
    withTipGlobals(commandView, pendingVisit(), () => {
      commandView.hqTipShown('daily-brief');
      assert.match(commandView.hqStationsGridHTML(), /data-hq-tip-mark="daily-brief"/);
    });
  }
});

test('first-visit tips: the looked-at store is never read to decide the visit is pending', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.notesState = () => ({ secondBrain: TIP_NOTES.created });
  // Everything looked at, yet a done visit draws nothing and a pending one is decided by the server.
  const storage = tipStore({
    'ori:hq-tips-looked:hq-1': JSON.stringify(['watchtower', 'daily-brief', 'memory', 'notes'])
  });
  commandView.railStorage = () => storage;
  withTipGlobals(commandView, pendingVisit('done'), () => {
    assert.equal(commandView.hqTipScope(), '');
    assert.doesNotMatch(commandView.hqStationsGridHTML(), /data-hq-tip/);
  });
  withTipGlobals(commandView, pendingVisit(), () => {
    assert.equal(commandView.hqTipScope(), 'overview', 'pending stays pending');
    assert.doesNotMatch(commandView.hqStationsGridHTML(), /tip-mark/, 'but nothing is marked');
    assert.match(commandView.hqStationsGridHTML(), /data-hq-tip-part="watchtower"/);
  });
});

test('first-visit tips: finishing the visit forgets what was looked at', () => {
  const { commandView } = hqDetailsMarkup();
  const storage = tipStore();
  commandView.railStorage = () => storage;
  let destroyed = 0;
  withTipGlobals(commandView, pendingVisit(), () => {
    commandView.hqTipShown('notes');
    assert.equal(storage.data.size, 1);
    commandView.hqTipLayer = { refresh() {}, destroy: () => (destroyed += 1) };
    commandView.syncHQTips();
    assert.equal(storage.data.size, 1, 'still pending: remembered');
    commandView.firstVisit.state = 'done';
    commandView.syncHQTips();
    assert.equal(storage.data.size, 0, 'done: forgotten');
    assert.equal(destroyed, 1);
    assert.equal(commandView.hqTipLayer, null);
  });
});

test('first-visit tips: when a tip closes, a looked-at part drops its mark at once, unless the ? has focus', () => {
  const { commandView } = hqDetailsMarkup();
  const storage = tipStore();
  commandView.railStorage = () => storage;
  const removed = [];
  const classes = [];
  const mark = key => ({
    getAttribute: () => key,
    remove: () => removed.push(key)
  });
  const part = { classList: { remove: name => classes.push(name) } };
  withTipGlobals(commandView, pendingVisit(), () => {
    commandView.container = {
      querySelectorAll: () => [mark('daily-brief'), mark('memory')],
      querySelector: () => part,
      contains: () => false
    };
    commandView.hqTipShown('daily-brief');
    commandView.settleHQTipMarks();
    assert.deepEqual(removed, ['daily-brief'], 'only the part that was looked at');
    assert.deepEqual(classes, ['is-tip-marked']);

    removed.length = 0;
    globalThis.document.activeElement = {
      getAttribute: name => (name === 'data-hq-tip-mark' ? 'daily-brief' : null)
    };
    commandView.container.contains = () => true;
    commandView.settleHQTipMarks();
    assert.deepEqual(removed, [], 'a focused ? stays until focus leaves');
  });
});

test('first-visit tips: a focused ? keeps focus through a re-render', () => {
  const page = hqPanelsPage();
  const { doc, container, commandView } = page;
  const originalOnHTML = container.onHTML;
  container.onHTML = html => {
    originalOnHTML(html);
    const fresh = doc.createElement('button');
    fresh.setAttribute('data-hq-tip-mark', 'daily-brief');
    container.appendChild(fresh);
  };
  for (const name of ['rememberHQFocus', 'restoreHQFocus', 'syncHQNeedsYouSurface']) {
    commandView[name] = WorkspaceCommandView.prototype[name];
  }
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    commandView.render();
    const first = container.querySelector('[data-hq-tip-mark="daily-brief"]');
    first.focus();
    commandView.render();
    const second = container.querySelector('[data-hq-tip-mark="daily-brief"]');
    assert.notEqual(second, first, 'the ? was rebuilt');
    assert.equal(doc.activeElement, second, 'and focus moved to its replacement');
  } finally {
    globalThis.document = originalDocument;
  }
});

// --- The assistant's greeting: what the page tells the drawer ---------------------

const GREETING_MISSIONS = [
  { id: 'pa-capture-first-note', status: 'open' },
  { id: 'pa-first-brief', status: 'open' },
  { id: 'pa-show-folder', status: 'open' },
  { id: 'pa-second-brain', status: 'completed' }
];

function greetingView(patch = {}) {
  const { commandView } = hqDetailsMarkup();
  commandView.notesState = () => ({ secondBrain: TIP_NOTES.created });
  commandView.hqStationLayout = () => ({
    cards: [
      { label: 'Watchtower', stateWord: 'Ready' },
      { label: 'Daily Brief', stateWord: 'Ready' },
      { label: 'Agent memory', stateWord: 'Checking' }
    ],
    folded: [{ label: 'Email' }, { label: 'Calendar Ops' }]
  });
  commandView.firstVisit = {
    state: 'pending',
    missions: GREETING_MISSIONS,
    resolvedOnLoad: false,
    error: '',
    view: () => ({ layout: { notes: true } }),
    ensure() {},
    bind() {},
    ...patch
  };
  return commandView;
}

test('the greeting view: null until the page knows, { show: false } when there is nothing to greet', () => {
  const view = greetingView();
  withTipGlobals(view, view.firstVisit, () => {
    const greeting = view.hqGreetingView();
    assert.equal(greeting.show, true);
    assert.deepEqual(greeting.running, ['Notes', 'Watchtower', 'Daily Brief']);
    assert.deepEqual(greeting.off, ['Email', 'Calendar Ops']);
    assert.deepEqual(
      greeting.steps.map(step => [step.key, step.action]),
      [
        ['folder', 'folder'],
        ['brief', 'brief'],
        ['note', 'note']
      ]
    );
    // The missions are not read yet: not known, so the drawer waits.
    view.firstVisit.missions = null;
    assert.equal(view.hqGreetingView(), null);
    // They could not be read: nothing to greet.
    view.firstVisit.error = HQ_LABELS.firstVisitLoadError;
    assert.deepEqual(view.hqGreetingView(), { show: false });
    view.firstVisit.error = '';
    view.firstVisit.missions = GREETING_MISSIONS;
    // The Notes have not been read: not known.
    view.notesState = () => ({ secondBrain: null });
    assert.equal(view.hqGreetingView(), null);
    view.notesState = () => ({ secondBrain: TIP_NOTES.created });
    // Done, or all three resolved: nothing.
    view.firstVisit.state = 'done';
    assert.deepEqual(view.hqGreetingView(), { show: false });
    view.firstVisit.state = 'pending';
    view.firstVisit.missions = GREETING_MISSIONS.map(mission => ({
      ...mission,
      status: 'completed'
    }));
    assert.deepEqual(view.hqGreetingView(), { show: false });
  });
});

test('the greeting view is null with no workspace and { show: false } off the HQ', () => {
  const view = greetingView();
  withTipGlobals(view, view.firstVisit, () => {
    view.isPersonalHQ = () => false;
    assert.deepEqual(view.hqGreetingView(), { show: false });
    const bare = Object.create(WorkspaceCommandView.prototype);
    bare.page = {};
    assert.equal(bare.hqGreetingView(), null);
  });
});

test('a greeting choice runs the owner the suggestions use, and nothing is completed or skipped by it', () => {
  const view = greetingView();
  const calls = [];
  Object.assign(view, {
    openDailyBriefPanel: trigger => calls.push(['brief', trigger]),
    openNotesStation: trigger => calls.push(['notes', trigger]),
    focusHQNoteCapture: trigger => calls.push(['note', trigger, view.viewMode]),
    setCommandViewMode: (mode, options) => {
      calls.push(['mode', mode, options]);
      view.viewMode = mode;
    }
  });
  const trigger = { focus() {} };
  withTipGlobals(view, view.firstVisit, () => {
    assert.equal(view.runHQGreetingChoice('brief', trigger), true);
    assert.equal(view.runHQGreetingChoice('note', null), true);
    assert.deepEqual(calls, [
      ['brief', trigger],
      ['note', null, 'details']
    ]);

    // "Save an idea" is drawn on Details: from the Map the page goes there first.
    calls.length = 0;
    view.viewMode = 'map';
    assert.equal(view.runHQGreetingChoice('note', null), true);
    assert.deepEqual(calls, [
      ['mode', 'details', { focus: false }],
      ['note', null, 'details']
    ]);

    // A finished folder step opens Home through a link; the unset Notes opens Notes setup.
    calls.length = 0;
    assert.equal(view.runHQGreetingChoice('folder', trigger), false, 'a link, not a run');
    assert.equal(view.runHQGreetingChoice('home', trigger), false);
    assert.equal(view.runHQGreetingChoice('nope', trigger), false);
    view.notesState = () => ({ secondBrain: TIP_NOTES.unset });
    assert.equal(view.runHQGreetingChoice('notes', trigger), false);
    assert.deepEqual(calls, [], 'first-time Notes setup is a quest, not a greeting choice');
    assert.equal(
      view.runHQGreetingChoice('note', trigger),
      false,
      'the note step became "notes" here'
    );

    // Not greeting: no choice runs.
    calls.length = 0;
    view.firstVisit.state = 'done';
    assert.equal(view.runHQGreetingChoice('brief', trigger), false);
    assert.deepEqual(calls, []);
  });
});

test('Save an idea focuses quick capture when writable, otherwise navigates to the notebook', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  const calls = [];
  view.openNotesStation = () => calls.push('notes');
  view.hqQuickCapture = { focus: () => calls.push('focus') > 0 };
  view.focusHQNoteCapture(null);
  assert.deepEqual(calls, ['focus']);
  view.hqQuickCapture = { focus: () => false };
  view.focusHQNoteCapture(null);
  assert.deepEqual(calls, ['focus', 'notes']);
});

test('the drawer is told only when the greeting changes, never about a page that never had one', () => {
  const view = greetingView();
  const events = [];
  const originalCustomEvent = globalThis.CustomEvent;
  withTipGlobals(view, view.firstVisit, () => {
    globalThis.document.dispatchEvent = event => events.push(event.type);
    view.notifyHQGreeting();
    assert.deepEqual(events, ['ori:hq-first-visit'], 'the first answer');
    view.notifyHQGreeting();
    view.notifyHQGreeting();
    assert.equal(events.length, 1, 'a repaint that changes nothing says nothing');
    view.firstVisit.missions = GREETING_MISSIONS.map((mission, index) =>
      index === 0 ? { ...mission, status: 'completed' } : mission
    );
    view.notifyHQGreeting();
    assert.equal(events.length, 2, 'a suggestion was resolved');
    view.firstVisit.state = 'done';
    view.notifyHQGreeting();
    assert.equal(events.length, 3, 'Hide suggestions ends the greeting');
    view.notifyHQGreeting();
    assert.equal(events.length, 3);
  });
  // An HQ whose visit was never pending: no signature, no event, no work.
  const quiet = greetingView({ state: 'done' });
  const quietEvents = [];
  withTipGlobals(quiet, quiet.firstVisit, () => {
    globalThis.document.dispatchEvent = event => quietEvents.push(event.type);
    quiet.notifyHQGreeting();
    quiet.notifyHQGreeting();
    assert.deepEqual(quietEvents, []);
  });
  assert.equal(globalThis.CustomEvent, originalCustomEvent);
});

// --- First-visit tips on the Flow Map ----------------------------------------------

function flowTipView({ store = tipStore(), notes = TIP_NOTES.created, free = false } = {}) {
  const view = Object.create(WorkspaceCommandView.prototype);
  Object.assign(view, {
    selectedAgentKey: '',
    activeMapWindow: '',
    active: true,
    viewMode: 'map',
    page: { workspace: { id: 'hq-1', designation: 'personal_hq' }, tasks: [] },
    notesState: () => ({ secondBrain: notes }),
    railStorage: () => store,
    // The station reads the Flow model starts finish later and repaint the
    // page; this fixture has no page to repaint.
    render() {}
  });
  Object.assign(view, { mapArrangement: free ? 'free' : 'flow', mapArrangementFor: 'hq-1' });
  return view;
}

const flowHTML = (view, state = 'pending') =>
  withTipGlobals(view, pendingVisit(state), () => view.renderOperationsMap());
const NO_TIP_MARKUP =
  /data-hq-tip|tip-mark|is-tip-marked|data-hq-flow-hint|ws-cmd-flow-hint|hq-part-tip/;

test('first-visit tips: on the Flow Map each node has a part, an outline and a ? beside it', () => {
  const html = flowHTML(flowTipView());
  const parts = [...html.matchAll(/data-hq-tip-part="([^"]+)"/g)].map(match => match[1]);
  for (const key of ['needs-you', 'follow-ups', 'daily-brief', 'tickets'])
    assert.ok(parts.includes(key), key + ' has a part');
  const marks = [...html.matchAll(/data-hq-tip-mark="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual([...marks].sort(), [...parts].sort(), 'one ? per part');
  assert.equal(new Set(parts).size, parts.length, 'one anchor per key');
  // Each Flow cell on its own (the first chunk would also hold the buttons before the list).
  const cells = html
    .split('</li>')
    .filter(chunk => chunk.includes('data-hq-tip-part'))
    .map(chunk => chunk.slice(chunk.lastIndexOf('<li class="ws-cmd-flow-cell">')));
  assert.ok(cells.length >= 4);
  for (const cell of cells) {
    // The ? sits beside the node's button, inside the same cell the Map clips to.
    assert.match(
      cell,
      /<li class="ws-cmd-flow-cell"><button type="button" class="ws-cmd-flow-node [^"]*is-tip-marked"/
    );
    assert.match(
      cell,
      /<\/button><button type="button" class="ws-hq-tip-mark" data-hq-tip-mark="[a-z-]+" aria-label="What is [^"]+\?" aria-expanded="false" aria-controls="hq-part-tip"><span aria-hidden="true">\?<\/span><\/button>$/
    );
    assert.equal((cell.match(/<button/g) || []).length, 2, 'never a button in a button');
    // The delegated Map click handlers must not see the ?.
    assert.doesNotMatch(
      cell.slice(cell.indexOf('ws-hq-tip-mark')),
      /data-cmd-hq-station|data-cmd-flow-node|data-cmd-hq-card/
    );
  }
  assert.match(html, /aria-label="What is Needs you\?"/);
  assert.deepEqual(tacticalTermsIn(html), []);
  // The lead card is not a part: it gets the hint instead.
  assert.doesNotMatch(html, /ws-cmd-flow-lead[^>]*data-hq-tip/);
  assert.doesNotMatch(html, /data-hq-tip-mark="lead"|data-hq-tip-part="lead"/);
});

test('first-visit tips: the Map hint sits in the lead slot, before the card, with a Close button', () => {
  const html = flowHTML(flowTipView());
  assert.match(
    html,
    /<div class="ws-cmd-flow-lead-slot"><div class="ws-cmd-flow-hint" data-hq-flow-hint><span class="ws-cmd-flow-hint-text">Point at any part of the map and I(?:'|&#39;|&#x27;)ll tell you what it does\.<\/span><button type="button" class="ws-cmd-flow-hint-close" data-hq-flow-hint-close aria-label="Close the hint">Close<\/button><\/div><button type="button" class="ws-cmd-flow-lead/
  );
  assert.equal((html.match(/data-hq-flow-hint>/g) || []).length, 1);
});

test('first-visit tips: nothing is drawn on the Map when the visit is done, absent, or the map is Free', () => {
  for (const state of ['done', '']) {
    assert.doesNotMatch(flowHTML(flowTipView(), state), NO_TIP_MARKUP, JSON.stringify(state));
  }
  assert.doesNotMatch(
    withTipGlobals(flowTipView(), null, () => flowTipView().renderOperationsMap()),
    NO_TIP_MARKUP,
    'no first-visit state at all'
  );
  const free = flowHTML(flowTipView({ free: true }));
  assert.match(free, /ws-cmd-map-hq-station/, 'it is the Free map');
  assert.doesNotMatch(free, NO_TIP_MARKUP, 'and it gets nothing');
});

test('first-visit tips: a part looked at on the Overview has no mark on the Map, and a part still waits for Notes', () => {
  const store = tipStore({ 'ori:hq-tips-looked:hq-1': JSON.stringify(['daily-brief']) });
  const html = flowHTML(flowTipView({ store }));
  assert.doesNotMatch(html, /data-hq-tip-mark="daily-brief"/);
  assert.match(html, /data-hq-tip-part="daily-brief"/, 'the node keeps its tip');
  assert.doesNotMatch(
    html.split('</li>').find(cell => cell.includes('data-hq-tip-part="daily-brief"')),
    /is-tip-marked/
  );
  assert.match(html, /data-hq-tip-mark="needs-you"/, 'the others keep theirs');
  // Notes not read yet: no Notes part at all (its sentence would be a guess).
  const waiting = flowHTML(flowTipView({ notes: null }));
  assert.doesNotMatch(waiting, /data-hq-tip-part="notes"/);
});

test('first-visit tips: the Map content comes from the Flow nodes, with the Notes sentence for these Notes', () => {
  const view = flowTipView();
  withTipGlobals(view, pendingVisit(), () => {
    assert.equal(
      view.hqTipContent('tickets').sentence,
      'Work handed to an agent. Open one to run it or review it.'
    );
    assert.equal(
      view.hqTipContent('needs-you').sentence,
      'Anything waiting on your answer or review lands here.'
    );
    assert.equal(view.hqTipContent('nope'), null);
    assert.equal(view.hqTipContent('map-hint'), null, 'the hint is page markup, not a tip');
  });
});

test('first-visit tips: the Map hint opens once, closes three ways, and is remembered', () => {
  const store = tipStore();
  const hintNodes = [];
  const lead = { focused: 0, focus: () => (lead.focused += 1) };
  const container = () => ({
    querySelector: selector => {
      if (selector === '[data-hq-flow-hint]') {
        const node = { remove: () => hintNodes.push('removed') };
        return node;
      }
      return selector === '[data-cmd-flow-node="lead"]' ? lead : null;
    }
  });
  const hints = html => (html.match(/data-hq-flow-hint>/g) || []).length;
  const view = flowTipView({ store });
  view.container = container();
  withTipGlobals(view, pendingVisit(), () => {
    assert.equal(hints(view.renderOperationsMap()), 1, 'open the first time the Map shows');
    assert.equal(hints(view.renderOperationsMap()), 1, 'a repaint keeps it while it is open');
    assert.deepEqual(JSON.parse(store.data.get('ori:hq-tips-looked:hq-1')), ['map-hint']);

    // Its own Close button: closed, focus goes to the lead card beside it.
    assert.equal(view.closeHQMapHint({ focusLead: true }), true);
    assert.deepEqual(hintNodes, ['removed']);
    assert.equal(lead.focused, 1);
    assert.equal(view.closeHQMapHint(), false, 'already closed');
    assert.equal(hints(view.renderOperationsMap()), 0, 'and it does not come back');
  });

  // A reload: remembered, so it is not offered again.
  const reloaded = flowTipView({ store });
  assert.equal(hints(flowHTML(reloaded)), 0);

  // Any Map tip taking over closes it, and so does Escape; neither moves focus.
  for (const close of ['tip', 'escape']) {
    const fresh = flowTipView({ store: tipStore() });
    fresh.container = container();
    hintNodes.length = 0;
    lead.focused = 0;
    withTipGlobals(fresh, pendingVisit(), () => {
      assert.equal(hints(fresh.renderOperationsMap()), 1);
      if (close === 'tip') fresh.hqTipShown('memory');
      else fresh.handleGlobalKeydown({ key: 'Escape' });
      assert.deepEqual(hintNodes, ['removed'], close);
      assert.equal(fresh.hqMapHintOpen, false, close);
      assert.equal(lead.focused, 0, close + ' never moves focus');
    });
  }
});

test('first-visit tips: stacked, a tip showing leaves the hint where it is, and its own Close moves an open tip', () => {
  const view = flowTipView({ store: tipStore() });
  const removed = [];
  view.container = {
    querySelector: selector =>
      selector === '[data-hq-flow-hint]' ? { remove: () => removed.push(1) } : null
  };
  withTipGlobals(view, pendingVisit(), () => {
    // Below the Map's 900px breakpoint the hint is a line in the page flow:
    // removing it would move the part the person is pointing at.
    globalThis.window = {
      matchMedia: query => ({ matches: query === '(max-width: 900px)' })
    };
    assert.equal(view.hqMapIsStacked(), true);
    view.renderOperationsMap();
    view.hqTipShown('memory');
    assert.deepEqual(removed, [], 'the hint stays');
    assert.equal(view.hqMapHintOpen, true);
    // Its own Close removes it; a tip that is open follows its part.
    let refreshed = 0;
    view.hqTipLayer = { refresh: () => (refreshed += 1), currentKey: () => '' };
    assert.equal(view.closeHQMapHint(), true);
    assert.deepEqual(removed, [1]);
    assert.equal(refreshed, 1);

    // Wide, the hint is an overlay and a tip showing does take it away.
    const wide = flowTipView({ store: tipStore() });
    wide.firstVisit = pendingVisit();
    wide.container = view.container;
    globalThis.window = { matchMedia: () => ({ matches: false }) };
    assert.equal(wide.hqMapIsStacked(), false);
    wide.renderOperationsMap();
    removed.length = 0;
    wide.hqTipShown('memory');
    assert.deepEqual(removed, [1]);
  });
});

test('first-visit tips: Escape closes a Map window before it closes the hint, and the hint only on the Map', () => {
  const removed = [];
  const view = flowTipView();
  view.container = {
    querySelector: selector =>
      selector === '[data-hq-flow-hint]' ? { remove: () => removed.push(1) } : null
  };
  withTipGlobals(view, pendingVisit(), () => {
    view.renderOperationsMap();
    let rendered = 0;
    view.render = () => (rendered += 1);
    view.resetCapabilityInspector = () => {};
    view.activeMapWindow = 'needs-you';
    view.handleGlobalKeydown({ key: 'Escape' });
    assert.equal(view.activeMapWindow, '', 'the window closed');
    assert.equal(rendered, 1);
    assert.deepEqual(removed, [], 'the hint stayed');
    view.handleGlobalKeydown({ key: 'Escape' });
    assert.deepEqual(removed, [1], 'the next Escape closes the hint');
    view.handleGlobalKeydown({ key: 'Escape' });
    assert.equal(removed.length, 1, 'and nothing else');
  });
});

test('first-visit tips: switching the Map arrangement closes the tip and gives Flow its layer', () => {
  const store = tipStore();
  const shell = { outerHTML: '<div class="ws-cmd-map-shell is-hq is-flow"></div>' };
  const focused = [];
  const view = flowTipView({ store });
  Object.assign(view, {
    bindOperationsMap() {},
    paintMapActivity() {},
    container: {
      querySelector: selector =>
        selector === '.ws-cmd-map-shell' ? shell : { focus: () => focused.push(selector) }
    }
  });
  const hidden = [];
  withTipGlobals(view, pendingVisit(), () => {
    view.hqTipLayer = {
      hide: reason => hidden.push(reason),
      refresh() {},
      destroy() {},
      currentKey: () => ''
    };
    view.setMapArrangement('free');
    assert.deepEqual(hidden, ['arrangement'], 'closed before the part is replaced');
    assert.match(shell.outerHTML, /ws-cmd-map-hq-station/);
    assert.doesNotMatch(shell.outerHTML, NO_TIP_MARKUP, 'Free gets nothing');

    // A page that loaded in Free has no layer yet; going to Flow must make one,
    // because no render() runs to do it.
    view.hqTipLayer = null;
    view.setMapArrangement('flow');
    assert.match(shell.outerHTML, /data-hq-tip-part=/);
    assert.ok(view.hqTipLayer, 'the layer exists for the marks that were just drawn');
  });
});

test('HQ Details says no tactical word, in text or aria-labels (FR23)', () => {
  const { html } = hqDetailsMarkup({
    window: {
      workspaceMission: { getSummary: () => ({ mission: 'Keep my week on track' }) }
    }
  });
  assert.deepEqual(tacticalTermsIn(html), []);
  // The ordinary Details still speaks its own vocabulary; only the HQ changed.
  assert.deepEqual(
    tacticalTermsIn(ordinaryDetailsMarkup()),
    [],
    'shared chrome is quieter on ordinary workspaces too'
  );
});

test('HQ Details rail: Team first and open, the lead marked, Give work for each agent (FR19)', () => {
  const { html } = hqDetailsMarkup();
  const rail = html.match(/<aside class="ws-cmd-rail ws-hq-rail">(.*)<\/aside>/)[1];
  assert.ok(rail.startsWith('<section class="ws-hq-team"'), 'Team is first');
  assert.match(
    rail,
    /<h3 class="ws-hq-rail-group-title" id="ws-hq-team-title">Team <span class="ws-hq-panel-count">2<\/span><\/h3>/
  );
  const rows = [...rail.matchAll(/<li class="ws-hq-team-row([^"]*)">(.*?)<\/li>/g)];
  assert.deepEqual(
    rows.map(row => [row[1].trim(), row[2].match(/class="ws-hq-team-name"[^>]*>([^<]+)</)[1]]),
    [
      ['is-lead', 'Atlas'],
      ['', 'Builder']
    ],
    'the lead first'
  );
  assert.match(rows[0][2], /<span class="ws-hq-chip is-lead">Lead<\/span>/);
  assert.doesNotMatch(rows[1][2], /is-lead/);
  assert.match(rows[0][2], /data-cmd-add-task="Atlas" aria-label="Give work to Atlas">Give work</);
  assert.match(rows[1][2], /data-cmd-add-task="Builder"/);
  // Team is not a toggle: it has no accordion button.
  assert.doesNotMatch(rail, /data-cmd-manage-section="team"/);
});

function hqRailNames(html) {
  return [
    ...html.matchAll(
      /<span class="ws-cmd-panel-name"[^>]*>([^<]+)<\/span>|<span class="ws-hq-link-label">([^<]+)<\/span>/g
    )
  ].map(match => match[1] || match[2]);
}

test('HQ Details rail: empty rows fold in order, without zero counters or empty headings', () => {
  const { html } = hqDetailsMarkup();
  const rail = html.match(/<aside class="ws-cmd-rail ws-hq-rail">(.*)<\/aside>/)[1];
  const [visible, folded] = rail.split('<section class="ws-hq-rail-more">');
  assert.deepEqual(hqRailNames(visible), ['Portability']);
  assert.doesNotMatch(visible, /aria-label="Workspace"/);
  assert.deepEqual(hqRailNames(folded), [
    'Workspace notes',
    'Sessions',
    'Files',
    'Backlog',
    'Linked folders',
    'Tools',
    'Capabilities',
    'Triggers and automation',
    'Schedules',
    'Goal'
  ]);
  assert.match(folded, /aria-expanded="false" aria-controls="hq-rail-more-rows"/);
  assert.match(folded, /Workspace notes, Sessions, Files and 7 more/);
  assert.match(folded, /id="hq-rail-more-rows" hidden/);
  assert.doesNotMatch(rail, /panel-count">0<|data-cmd-manage-section="(stations|systems)"/);
  assert.match(visible, /ws-hq-portability[\s\S]*data-cmd-continuity-mount/);
  assert.match(folded, /data-cmd-hq-rail="tools"/);
  assert.match(folded, /data-cmd-hq-rail="goal"/);
});

test('HQ Details rail: populated rows stay outside More; guided visits fold them too', () => {
  const { commandView } = hqDetailsMarkup();
  Object.assign(commandView.page, {
    notes: [{ id: 'n1' }],
    files: [{ id: 'f1' }],
    schedules: [{ id: 's1' }],
    directories: [{ id: 'd1', path: '/sandbox/project' }]
  });
  commandView.computeStats = () => ({ tools: 2 });
  commandView.missionSummary = () => ({ mission: 'Keep work small' });
  const rail = commandView.renderHQRail();
  const [visible, folded] = rail.split('<section class="ws-hq-rail-more">');
  assert.deepEqual(hqRailNames(visible), [
    'Workspace notes',
    'Files',
    'Linked folders',
    'Tools',
    'Schedules',
    'Goal',
    'Portability'
  ]);
  assert.deepEqual(hqRailNames(folded), [
    'Sessions',
    'Backlog',
    'Capabilities',
    'Triggers and automation'
  ]);
  assert.match(folded, /Sessions, Backlog, Capabilities and 1 more/);
  assert.doesNotMatch(rail, /panel-count">0</);
  const ids = [...rail.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size, 'split Setup groups have distinct heading IDs');
  commandView.firstVisit = { view: () => ({ layout: { guided: true, railAllUnderMore: true } }) };
  const [guided, more] = commandView.renderHQRail().split('<section class="ws-hq-rail-more">');
  assert.match(guided, /ws-hq-team/);
  assert.deepEqual(hqRailNames(guided), []);
  assert.doesNotMatch(guided, /aria-label="Workspace"|ws-hq-setup-title/);
  assert.equal(hqRailNames(more).length, 11);
  assert.match(more, /Workspace notes, Sessions, Files and 8 more/);
});

test('HQ Details rail: remembered folded sections open More, but guidance has no default', () => {
  for (const guided of [false, true]) {
    withRailStorage({ [RAIL_KEY]: 'notes' }, () => {
      const view = makeRailView({ workspace: { designation: 'personal_hq' } });
      view.firstVisit = { view: () => ({ layout: { guided, railAllUnderMore: guided } }) };
      view.settleRailSection();
      assert.equal(view.activeRailSection, 'notes');
      const html = view.renderHQRail();
      assert.match(html, /data-cmd-hq-rail-more aria-expanded="true"/);
      assert.match(html, /data-cmd-manage-section="notes" aria-expanded="true"/);
    });
  }
  withRailStorage({}, () => {
    const view = makeRailView({ workspace: { designation: 'personal_hq' }, notes: [{ id: 'n1' }] });
    view.firstVisit = { view: () => ({ layout: { guided: true, railAllUnderMore: true } }) };
    view.settleRailSection();
    assert.equal(view.activeRailSection, '');
    assert.match(view.renderHQRail(), /data-cmd-hq-rail-more aria-expanded="false"/);
  });
});

test('HQ Details rail: closing More collapses its child; an explicit open reveals it again', () => {
  const { commandView } = hqDetailsMarkup();
  commandView.activeRailSection = 'notes';
  let html = commandView.renderHQRail();
  let click;
  commandView.container = {
    querySelector: selector =>
      selector === '.ws-hq-rail'
        ? {
            addEventListener: (_type, handler) => {
              click = handler;
            }
          }
        : null
  };
  commandView.watchHQSources = () => {};
  commandView.syncHQGitHubSurface = () => {};
  commandView.render = () => {
    html = commandView.renderHQRail();
  };
  commandView.bindHQDetails();
  click({ target: { closest: selector => (selector === '[data-cmd-hq-rail-more]' ? {} : null) } });
  assert.equal(commandView.activeRailSection, '');
  assert.match(html, /id="hq-rail-more-rows" hidden/);
  commandView.toggleRailManager('hq-triggers');
  assert.equal(commandView.activeRailSection, 'hq-triggers');
  assert.match(html, /data-cmd-hq-rail-more aria-expanded="true"/);
  assert.match(html, /data-cmd-manage-section="hq-triggers" aria-expanded="true"/);
});

test('HQ Details: Capabilities and Triggers rows open the Systems surface on their tab', () => {
  const commandView = Object.create(WorkspaceCommandView.prototype);
  commandView.activeSystemTab = 'capabilities';
  for (const [section, tab] of [
    ['hq-triggers', 'triggers'],
    ['hq-capabilities', 'capabilities'],
    ['systems', 'capabilities'],
    ['notes', null],
    ['', null]
  ]) {
    commandView.activeRailSection = section;
    assert.equal(commandView.systemsRailTab(), tab, section);
  }
});

test('HQ Details: closing a station panel returns focus to its card, even one rebuilt meanwhile', () => {
  const doc = makeTreeDoc();
  const container = doc.createElement('div');
  doc.body.appendChild(container);
  const fresh = doc.createElement('button');
  fresh.className = 'ws-hq-station';
  fresh.setAttribute('data-cmd-hq-card', 'memory');
  container.appendChild(fresh);
  const gone = doc.createElement('button');
  gone.className = 'ws-hq-station';
  gone.setAttribute('data-cmd-hq-card', 'memory');
  gone.isConnected = false;
  const commandView = Object.create(WorkspaceCommandView.prototype);
  commandView.container = container;
  assert.equal(commandView.resolveStatModalTrigger(gone), fresh);
  // A trigger still in the page is itself.
  fresh.isConnected = true;
  assert.equal(commandView.resolveStatModalTrigger(fresh), fresh);
});

test('HQ Details: follow-ups made elsewhere show at once; the last one gone hides the panel', () => {
  const doc = makeTreeDoc();
  const host = doc.createElement('div');
  host.setAttribute('data-cmd-followups-host', '');
  const mount = doc.createElement('div');
  mount.hidden = true;
  host.appendChild(mount);
  const commandView = Object.create(WorkspaceCommandView.prototype);
  commandView.sharedSurfaceAnchors = { followups: { node: mount } };
  const panel = doc.createElement('section');
  panel.className = 'workspace-followups';
  mount.appendChild(panel);
  commandView.settleFollowUpsVisibility();
  assert.equal(mount.hidden, false);
  panel.detach();
  commandView.settleFollowUpsVisibility();
  assert.equal(mount.hidden, true);
  // At home (another mode), nothing is decided here.
  const home = doc.createElement('div');
  home.appendChild(mount);
  mount.appendChild(panel);
  commandView.settleFollowUpsVisibility();
  assert.equal(mount.hidden, true);
});

test('HQ Details: the Team tile scrolls Team clear of the fixed top bar, however tall', () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const scrolls = [];
  let focused = null;
  const control = { focus: () => (focused = 'give') };
  const team = {
    getBoundingClientRect: () => ({ top: 900 }),
    querySelector: () => control
  };
  globalThis.window = { scrollY: 400, scrollTo: options => scrolls.push(options) };
  globalThis.document = {
    // A phone: the navigation wraps and the bar is 169 px tall.
    querySelector: selector =>
      selector === 'nav.navbar' ? { getBoundingClientRect: () => ({ bottom: 169 }) } : null
  };
  try {
    const commandView = Object.create(WorkspaceCommandView.prototype);
    commandView.container = {
      querySelector: selector => (selector === '.ws-hq-team' ? team : null)
    };
    commandView.runHQJump('team');
    assert.deepEqual(scrolls, [{ top: 400 + 900 - 169 - 12 }]);
    assert.equal(focused, 'give');
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
  }
});

test('HQ Details: opening a Setup row keeps it where it was on screen', () => {
  const originalWindow = globalThis.window;
  const scrolled = [];
  globalThis.window = { scrollBy: (x, y) => scrolled.push([x, y]) };
  try {
    withRailStorage({}, () => {
      // Before the render the Triggers row is at 413; after it, with the
      // Capabilities body above it closed, it would be at 84.
      let top = 413;
      const toggle = { getBoundingClientRect: () => ({ top }) };
      const commandView = makeRailView(
        { workspace: { id: 'hq-1', designation: 'personal_hq' } },
        {
          activeRailSection: 'hq-capabilities',
          container: {
            querySelector: selector =>
              selector === '.ws-cmd-rail [data-cmd-manage-section="hq-triggers"]' ? toggle : null
          },
          render() {
            top = 84;
          }
        }
      );
      commandView.toggleRailManager('hq-triggers');
      assert.equal(commandView.activeRailSection, 'hq-triggers');
      assert.deepEqual(scrolled, [[0, -329]], 'scrolled back by what the row moved');

      // An ordinary workspace keeps the rail's own behaviour.
      scrolled.length = 0;
      commandView.page.workspace = { id: 'ws-1' };
      top = 413;
      commandView.toggleRailManager('notes');
      assert.deepEqual(scrolled, []);
    });
  } finally {
    globalThis.window = originalWindow;
  }
});

test('HQ Details: a ticket change repaints Open tickets as a number, not the Tickets phrase', () => {
  const { commandView } = hqDetailsMarkup();
  const value = { textContent: '6' };
  const attrs = {};
  const tile = {
    querySelector: selector => (selector === '.ws-v' ? value : null),
    setAttribute: (name, text) => {
      attrs[name] = text;
    }
  };
  commandView.container = {
    querySelector: selector => (selector === '[data-cmd-section="tickets"]' ? tile : null)
  };
  commandView.page.workspace.ticket_counts = { review: 0, in_progress: 1, ready: 2, done: 9 };
  commandView.paintWorkTile();
  assert.equal(value.textContent, '3');
  assert.equal(attrs['aria-label'], 'Open tickets: 3');
});

test('HQ Details marks the page so the top mounts hide, and only in Details (FR13)', () => {
  const body = { dataset: { hqDetails: '1' } };
  const doc = { getElementById: () => null, body };
  const { commandView } = hqDetailsMarkup({ document: doc });
  const originalDocument = globalThis.document;
  globalThis.document = doc;
  try {
    commandView.publishWorkspaceViewMode();
    assert.equal(body.dataset.hqDetails, '1');
    commandView.viewMode = 'map';
    commandView.publishWorkspaceViewMode();
    assert.equal(body.dataset.hqDetails, undefined, 'Map keeps its mounts');
    commandView.viewMode = 'details';
    commandView.page.workspace.designation = '';
    commandView.publishWorkspaceViewMode();
    assert.equal(body.dataset.hqDetails, undefined, 'not an HQ after all');
    // Before the workspace has loaded, the server's mark stands.
    body.dataset.hqDetails = '1';
    commandView.page.workspace = {};
    commandView.publishWorkspaceViewMode();
    assert.equal(body.dataset.hqDetails, '1');
  } finally {
    globalThis.document = originalDocument;
  }
});

test('manager focus returns only after its body-level inertness is released', () => {
  const c = Object.create(WorkspaceCommandView.prototype);
  const oldWindow = globalThis.window;
  const events = [];
  let inert = false;
  const coordinator = new OverlayCoordinator({
    setInert: () => {
      inert = true;
      events.push('inert');
    },
    releaseInert: () => {
      inert = false;
      events.push('release');
    },
    trapFocus() {},
    restoreFocus: trigger => trigger.focus()
  });
  globalThis.window = { workspaceOverlayCoordinator: coordinator };
  c.ensureStatModal = () => ({ hidden: true, querySelector: () => null });
  c.renderStatModalBody = () => {};
  c.setCommandBackgroundInert = () => {};
  c.mapStationRegistry = () => [];
  c.resolveStatModalTrigger = () => ({
    focus: () => {
      assert.equal(inert, false);
      events.push('focus');
    }
  });
  try {
    c.openStatModal('memory', {});
    coordinator.close('workspace-command-manager');
    assert.deepEqual(events, ['inert', 'release', 'focus']);
  } finally {
    globalThis.window = oldWindow;
  }
});

// The first-visit `?` is found again by its own attribute, like the nodes.
for (const attribute of ['data-cmd-hq-station', 'data-cmd-flow-node', 'data-hq-tip-mark']) {
  test(`a map building/Flow node keeps focus through repaint (${attribute})`, () => {
    const originalDocument = globalThis.document;
    const originalWindow = globalThis.window;
    try {
      globalThis.window = {};
      const marker = {
        'data-cmd-hq-station': 'ws-cmd-map-hq-station',
        'data-cmd-flow-node': 'ws-cmd-flow-node',
        'data-hq-tip-mark': 'data-hq-tip-mark'
      }[attribute];
      const building = key => {
        const node = {
          key,
          focused: 0,
          getAttribute: name => (name === attribute ? key : null),
          closest: selector => (selector.includes(marker) ? node : null),
          focus: () => {
            node.focused += 1;
            globalThis.document.activeElement = node;
          }
        };
        return node;
      };
      const before = building('second-brain');
      globalThis.document = { activeElement: before };
      const hq = makeHQCommandView({ id: 'hq-1' });
      let buildings = [building('memory'), before];
      hq.container = { contains: () => true, querySelectorAll: () => buildings };
      hq.rememberMapStationFocus();
      // The repaint replaced every building; focus sits on the old, detached one.
      const after = building('second-brain');
      buildings = [building('memory'), after];
      hq.restoreMapStationFocus();
      assert.equal(after.focused, 1);
      assert.equal(globalThis.document.activeElement, after);
      // Nothing remembered, nothing moved.
      hq.restoreMapStationFocus();
      assert.equal(after.focused, 1);
    } finally {
      globalThis.document = originalDocument;
      globalThis.window = originalWindow;
    }
  });
}

test('the Notes station turns to attention for a stale or came-due look, and the rail row says why', () => {
  const originalWindow = globalThis.window;
  globalThis.window = {};
  try {
    const hq = makeHQCommandView({ id: 'hq-1' });
    const at = new Date(Date.now() - 8 * 24 * 3600000).toISOString();
    const notes = nudge => {
      hq._notes = {
        hqWorkspaceID: 'hq-1',
        status: 'ready',
        secondBrain: {
          status: 'connected',
          source: { name: 'Second Brain' },
          last_look: { at, open_items: 12 },
          ...(nudge ? { nudge } : {})
        }
      };
      return hq.notesStationState();
    };
    assert.deepEqual(notes({ stale: true, days: 8, came_due: 0 }), {
      value: 'looked 8d ago',
      description: '12 open · looked 8d ago',
      tone: 'attention'
    });
    assert.deepEqual(notes({ stale: false, days: 0, came_due: 3 }), {
      value: '3 came due',
      description: '12 open · 3 came due',
      tone: 'attention'
    });
    // Not now (or a fresh look) leaves no nudge in the status: calm again.
    assert.equal(notes(null).tone, 'clear');

    notes({ stale: true, days: 8, came_due: 0 });
    hq.mapStationRegistry = () => [hq.notesStation()];
    hq.activeRailSection = 'stations';
    const rail = hq.renderStationsRailPanel();
    assert.match(rail, /aria-label="Notes station, 12 open · looked 8d ago"/);
    assert.match(rail, /<span class="ws-cmd-rail-m">looked 8d ago<\/span>/);
  } finally {
    globalThis.window = originalWindow;
  }
});

test('one second-brain announcement re-reads only the HQ notes status, not the notebook', async () => {
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const originalFetch = globalThis.fetch;
  try {
    globalThis.window = {};
    const listeners = {};
    globalThis.document = {
      getElementById: () => null,
      addEventListener: (name, fn) => (listeners[name] = listeners[name] || []).push(fn)
    };
    const reads = [];
    globalThis.fetch = async url => {
      reads.push(url);
      return {
        ok: true,
        json: async () =>
          url.endsWith('/look')
            ? { look: { state: 'finished', look_id: 'look-2', result: { id: 'look-2' } } }
            : { second_brain: { status: 'connected', source: { name: 'Second Brain' } } }
      };
    };
    const hq = makeHQCommandView({ id: 'hq-1' });
    hq.active = false;
    hq.requestNotesData();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(listeners['personal-assistant:second-brain'].length, 1);
    reads.length = 0;

    listeners['personal-assistant:second-brain'][0]();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reads, ['/api/personal-assistant/second-brain']);
  } finally {
    globalThis.window = originalWindow;
    globalThis.document = originalDocument;
    globalThis.fetch = originalFetch;
  }
});

// ---------------------------------------------------------------------------
// Members' folder agents on a group's map (waiting-agents-on-parent-map)
// ---------------------------------------------------------------------------

// A mounted group page whose map is a recording stub: what the page hands it on
// mount, and what it patches in place afterwards. `listing` is what the folder
// agent read returns; the timers are captured so a poll can be seen and run.
function memberAgentsPage({ members, listing = [] } = {}) {
  const commandView = detachmentCommandView(
    'group',
    members || [
      { id: 'm1', name: 'Albums' },
      { id: 'm2', name: 'Beats' }
    ]
  );
  const host = { className: '', parentNode: null, addEventListener() {} };
  const slot = { appendChild: node => (node.parentNode = slot) };
  commandView.container = {
    querySelector: sel => (sel.includes('data-cmd-detachment-slot') ? slot : null)
  };
  commandView.detachmentMapEl = host;
  const log = { mounts: [], waits: [], lines: [], reads: 0, timers: [] };
  const state = { listing };
  commandView.readFolderAgentListing = async () => {
    log.reads += 1;
    return state.listing.slice();
  };
  const map = {
    mount: (el, mountState) => log.mounts.push(mountState),
    unmount() {},
    scopeWorkspacesToGroup: (rows, id) => rows.filter(row => row.id === id || row.parent_id === id),
    folderAgentWaits: { update: (el, waits) => log.waits.push({ el, waits }) },
    folderAgentLines: { update: (el, lines) => log.lines.push({ el, lines }) }
  };
  const view = (id, overrides = {}) => ({
    workspace_id: id,
    workspace_name: id,
    folder_name: id,
    agent_name: `${id} Manager`,
    state: 'reported',
    ...overrides
  });
  const original = {
    window: globalThis.window,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout
  };
  globalThis.window = { OriWorkspaceMap: map };
  globalThis.setTimeout = (fn, ms) => {
    const timer = { fn, ms, cleared: false };
    log.timers.push(timer);
    return timer;
  };
  globalThis.clearTimeout = timer => {
    if (timer) timer.cleared = true;
  };
  const restore = () => {
    globalThis.window = original.window;
    globalThis.setTimeout = original.setTimeout;
    globalThis.clearTimeout = original.clearTimeout;
  };
  const settle = async () => {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  };
  const live = () => log.timers.filter(timer => !timer.cleared);
  return { commandView, host, log, state, view, restore, settle, live };
}

test('a group page reads its members’ agents when the map mounts and patches the marks in place, not through a re-mount', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, host, log, state, view, settle } = page;
    state.listing = [
      view('m1', {
        state: 'set_up',
        setup: { status: 'done', lines: [] },
        songs_offer: { count: 5, noun: 'songs', ask: 'Want me to learn the 5 songs?' }
      }),
      // The group's own agent and a stranger's are not this map's members.
      view('g', { state: 'reported' }),
      view('stranger', { state: 'reported' })
    ];
    commandView.syncDetachmentMap();
    assert.equal(log.mounts.length, 1);
    // The first draw knows nothing yet; the read that follows tells the map.
    assert.deepEqual(log.mounts[0].folderAgentWaits, {});
    assert.deepEqual(log.mounts[0].folderAgentLines, {});
    await settle();
    assert.equal(log.reads, 1);
    assert.equal(log.mounts.length, 1, 'a wait appearing does not re-mount the map');
    assert.equal(log.waits.length, 1);
    assert.equal(log.waits[0].el, host);
    assert.deepEqual(log.waits[0].waits, {
      m1: {
        status: 'Has a question for you',
        text: 'm1 Manager asks to learn the songs',
        action: 'Answer',
        phase: 'songs',
        agent: 'm1 Manager'
      }
    });
    assert.deepEqual(log.lines[0].lines, {});

    // A later re-mount (a member added) is drawn with what the page already knows.
    commandView.page.membersPanel.group.children.push({ id: 'm3', name: 'Mastering' });
    commandView.page.membersPanel.tree[0] = commandView.page.membersPanel.group;
    commandView.syncDetachmentMap();
    assert.equal(log.mounts.length, 2);
    assert.deepEqual(Object.keys(log.mounts[1].folderAgentWaits), ['m1']);
  } finally {
    page.restore();
  }
});

test('a wait appearing or clearing never changes the map’s mount key, so it can never re-mount it', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, state, view, settle } = page;
    commandView.syncDetachmentMap();
    await settle();
    const rows = commandView.detachmentSnapshot().workspaces;
    const key = commandView.detachmentMountKey(rows, []);
    state.listing = [view('m2', { state: 'reported' })];
    commandView.handleFolderAgentChanged();
    await settle();
    assert.deepEqual(Object.keys(log.waits.at(-1).waits), ['m2']);
    assert.equal(commandView.detachmentMountKey(rows, []), key);
    commandView.syncDetachmentMap();
    assert.equal(log.mounts.length, 1, 'still the one mount');
    // The wait is answered: the next read clears it, again in place.
    state.listing = [view('m2', { state: 'kept' })];
    commandView.handleFolderAgentChanged();
    await settle();
    assert.deepEqual(log.waits.at(-1).waits, {});
    assert.equal(commandView.detachmentMountKey(rows, []), key);
    assert.equal(log.mounts.length, 1);
  } finally {
    page.restore();
  }
});

test('a folder agent that changed anywhere on the page is read again; nothing reads without a mounted map', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, settle } = page;
    // No map yet: the event reads nothing.
    commandView.handleFolderAgentChanged();
    await settle();
    assert.equal(log.reads, 0);
    commandView.syncDetachmentMap();
    await settle();
    assert.equal(log.reads, 1);
    commandView.handleFolderAgentChanged();
    await settle();
    assert.equal(log.reads, 2);
    // The page registers for the event when it is shown.
    const listeners = [];
    globalThis.window.addEventListener = (type, fn) => listeners.push([type, fn]);
    const originalDocument = globalThis.document;
    globalThis.document = { addEventListener() {} };
    try {
      commandView.render = () => {};
      commandView.applyBootURLState = () => {};
      commandView.consumeUpdateArrival = () => Promise.resolve();
      for (const name of [
        'ensureCapabilityStations',
        'ensureSurfaceStations',
        'ensureRoleRoster',
        'ensureGroupTemplateStatus',
        'ensureWorkspaceProtection'
      ]) {
        commandView[name] = () => {};
      }
      commandView.container = { hidden: true, querySelector: () => null };
      commandView.activate();
    } finally {
      globalThis.document = originalDocument;
    }
    const registered = listeners.filter(([type]) => type === 'ori:folder-agent-changed');
    assert.equal(registered.length, 1);
    assert.equal(registered[0][1], commandView.boundFolderAgentChanged);
  } finally {
    page.restore();
  }
});

test('the listing is read every two seconds only while a member works, and the timer ends with the map', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, state, view, settle, live } = page;
    state.listing = [view('m1', { state: 'looking', progress_line: 'Looking around…' })];
    commandView.syncDetachmentMap();
    await settle();
    assert.deepEqual(log.lines.at(-1).lines, { m1: 'Looking around…' });
    assert.equal(live().length, 1, 'one timer while a member looks');
    assert.equal(live()[0].ms, 2000);

    // The timer fires: the line moves, the poll goes on.
    state.listing = [view('m1', { state: 'setting_up' })];
    live()[0].fn();
    await settle();
    assert.deepEqual(log.lines.at(-1).lines, { m1: 'Setting up…' });
    assert.equal(live().length, 1);

    // The work ends and the agent waits: the line goes, the mark comes, and the
    // polling stops. A wait needs no timer.
    state.listing = [view('m1', { state: 'reported' })];
    live()[0].fn();
    await settle();
    assert.deepEqual(log.lines.at(-1).lines, {});
    assert.deepEqual(Object.keys(log.waits.at(-1).waits), ['m1']);
    assert.equal(live().length, 0, 'no timer once nothing works');

    // Work starts again, then the map goes away: the timer is cleared and a
    // later event reads nothing.
    state.listing = [view('m1', { state: 'looking' })];
    commandView.handleFolderAgentChanged();
    await settle();
    assert.equal(live().length, 1);
    const reads = log.reads;
    const updates = log.lines.length;
    commandView.unmountDetachmentMap();
    assert.equal(live().length, 0, 'unmounting stops the timer');
    commandView.handleFolderAgentChanged();
    await settle();
    assert.equal(log.reads, reads, 'and nothing reads without a map');
    assert.equal(log.lines.length, updates);
  } finally {
    page.restore();
  }
});

test('an answer that arrives after the map was unmounted or replaced is dropped', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, view, settle } = page;
    const releases = [];
    commandView.readFolderAgentListing = () =>
      new Promise(resolve => {
        releases.push(() => resolve([view('m1', { state: 'reported' })]));
      });
    commandView.syncDetachmentMap();
    commandView.unmountDetachmentMap();
    releases[0]();
    await settle();
    assert.equal(log.waits.length, 0, 'an unmounted map is not patched');

    // A newer read wins over an older one that answers late.
    commandView.syncDetachmentMap();
    commandView.handleFolderAgentChanged();
    assert.equal(releases.length, 3);
    releases[2]();
    await settle();
    const patched = log.waits.length;
    assert.equal(patched, 1, 'the newer read patched the map');
    releases[1]();
    await settle();
    assert.equal(log.waits.length, patched, 'the older answer changed nothing');
  } finally {
    page.restore();
  }
});

test('an empty listing is not believed at once after members were seen, so a failed read cannot wipe a mark or end the polling', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, state, view, settle, live } = page;
    state.listing = [view('m1', { state: 'looking' })];
    commandView.syncDetachmentMap();
    await settle();
    assert.equal(log.lines.length, 1);
    assert.equal(live().length, 1);

    // The read fails (an empty list): nothing is patched, and it is read again.
    state.listing = [];
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      live()[0].fn();
      await settle();
      assert.equal(log.lines.length, 1, `empty read ${attempt} patched nothing`);
      assert.equal(live().length, 1, `and read ${attempt} was retried`);
    }
    // The fourth empty answer is believed: the agent is really gone.
    live()[0].fn();
    await settle();
    assert.equal(log.lines.length, 2);
    assert.deepEqual(log.lines.at(-1).lines, {});
    assert.equal(live().length, 0);

    // A good read resets the count.
    state.listing = [view('m1', { state: 'looking' })];
    commandView.handleFolderAgentChanged();
    await settle();
    state.listing = [];
    live()[0].fn();
    await settle();
    assert.equal(commandView.memberFolderAgentEmpties, 1);
    state.listing = [view('m1', { state: 'looking' })];
    live()[0].fn();
    await settle();
    assert.equal(commandView.memberFolderAgentEmpties, 0);
  } finally {
    page.restore();
  }
});

test('an agent that waits shows its mark without the page opening anything or moving focus (D4)', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, state, view, settle } = page;
    const calls = [];
    commandView.selectDetachmentMember = () => calls.push('select');
    commandView.openDetachmentMember = () => calls.push('open');
    commandView.navigateTo = () => calls.push('navigate');
    commandView.announceDetachment = () => calls.push('announce');
    const originalDocument = globalThis.document;
    globalThis.document = { activeElement: null, getElementById: () => null };
    try {
      commandView.syncDetachmentMap();
      await settle();
      state.listing = [view('m1', { state: 'reported' }), view('m2', { state: 'failed' })];
      commandView.handleFolderAgentChanged();
      await settle();
      assert.deepEqual(Object.keys(log.waits.at(-1).waits).sort(), ['m1', 'm2']);
      assert.deepEqual(calls, [], 'nothing was selected, opened, navigated or announced');
      assert.equal(globalThis.document.activeElement, null, 'focus did not move');
    } finally {
      globalThis.document = originalDocument;
    }
  } finally {
    page.restore();
  }
});

// What the host does with the member balloon set. The set has its own tests
// (member-commanders.test.js); here it is a recording stand-in, so these pin only
// the host's side: when it is asked, with what, and in what order.
function fakeMemberSet({ takes = true } = {}) {
  const calls = [];
  return {
    calls,
    show: (detail, state) => {
      calls.push(['show', detail, state]);
      return takes;
    },
    sync: state => calls.push(['sync', state]),
    syncMarks: () => calls.push(['syncMarks']),
    closeAll: () => calls.push(['closeAll']),
    shownId: () => ''
  };
}

test('the map host hears a mark’s activation, takes it only when the balloon set did, and re-marks after a mount', async () => {
  const page = memberAgentsPage();
  const originalDocument = globalThis.document;
  const listeners = {};
  const hostEl = {
    className: '',
    parentNode: null,
    addEventListener: (type, fn) => (listeners[type] = fn)
  };
  globalThis.document = { createElement: () => hostEl, getElementById: () => null };
  try {
    const { commandView, state, view, settle } = page;
    commandView.detachmentMapEl = null;
    assert.equal(commandView.ensureDetachmentHost(), hostEl);
    assert.equal(typeof listeners['ori:map-wait-show'], 'function');
    assert.equal(typeof listeners['ori:map-mounted'], 'function');
    const set = fakeMemberSet({ takes: true });
    commandView.memberCommanders = set;
    commandView.detachmentMapEl = hostEl;
    commandView.syncDetachmentMap();
    state.listing = [view('m1', { state: 'reported' })];
    commandView.handleFolderAgentChanged();
    await settle();
    set.calls.length = 0;

    // A taken activation is prevented, so the map does not open the page; the
    // set is handed the detail and what the page last read.
    let prevented = 0;
    const detail = { workspaceId: 'm1', placeId: 'm1', count: 1 };
    listeners['ori:map-wait-show']({ detail, preventDefault: () => (prevented += 1) });
    assert.equal(prevented, 1);
    assert.equal(set.calls[0][0], 'show');
    assert.equal(set.calls[0][1], detail);
    assert.deepEqual(Object.keys(set.calls[0][2].waits), ['m1']);
    assert.equal(set.calls[0][2].views[0].workspace_id, 'm1');

    // One it could not take is left to the map's own fallback.
    commandView.memberCommanders = fakeMemberSet({ takes: false });
    listeners['ori:map-wait-show']({ detail, preventDefault: () => (prevented += 1) });
    assert.equal(prevented, 1, 'not taken: not prevented, so the map opens the member’s page');

    // A mount draws the marks without aria-expanded; the set puts it back.
    const again = fakeMemberSet();
    commandView.memberCommanders = again;
    listeners['ori:map-mounted']();
    assert.deepEqual(again.calls, [['syncMarks']]);
    // Before any balloon exists the listener is harmless.
    commandView.memberCommanders = null;
    assert.doesNotThrow(() => listeners['ori:map-mounted']());
  } finally {
    globalThis.document = originalDocument;
    page.restore();
  }
});

test('each read tells the balloon set after the map was patched, and the map going away closes it', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, log, state, view, settle } = page;
    const order = [];
    const set = fakeMemberSet();
    set.sync = next => order.push(['sync', Object.keys(next.waits), next.views.length]);
    set.closeAll = () => order.push(['closeAll']);
    commandView.memberCommanders = set;
    globalThis.window.OriWorkspaceMap.folderAgentWaits.update = (el, waits) => {
      log.waits.push({ el, waits });
      order.push(['waits']);
    };
    globalThis.window.OriWorkspaceMap.folderAgentLines.update = (el, lines) => {
      log.lines.push({ el, lines });
      order.push(['lines']);
    };
    state.listing = [view('m1', { state: 'reported' }), view('m2', { state: 'looking' })];
    commandView.syncDetachmentMap();
    await settle();
    // Marks and lines are patched first; then the set draws from the same read.
    assert.deepEqual(order, [['waits'], ['lines'], ['sync', ['m1'], 2]]);
    assert.equal(log.mounts.length, 1, 'no re-mount');

    // The map goes away (leaving the Map tab): no balloon outlives it.
    order.length = 0;
    commandView.unmountDetachmentMap();
    assert.deepEqual(order, [['closeAll']]);
    assert.deepEqual(commandView.currentMemberFolderAgents().waits, {});
  } finally {
    page.restore();
  }
});

test('a finished member setup reloads the members tree once and the page never navigates by itself', async () => {
  const page = memberAgentsPage();
  try {
    const { commandView, state, view, settle, live } = page;
    const calls = [];
    commandView.handleWorkspacesChanged = async detail => calls.push(['reload', detail]);
    commandView.navigateTo = url => calls.push(['navigate', url]);
    commandView.openDetachmentMember = id => calls.push(['open', id]);
    commandView.memberCommanders = fakeMemberSet();
    const setUp = (at, extra = {}) =>
      view('m1', {
        state: 'set_up',
        setup: { status: 'done', lines: [], finished_at: at },
        ...extra
      });
    // The first read has no past, so an old finished run is not replayed.
    state.listing = [setUp('2026-11-19T08:00:00Z')];
    commandView.syncDetachmentMap();
    await settle();
    assert.deepEqual(calls, []);
    // A run in progress, then done with a new finish time: one reload.
    state.listing = [view('m1', { state: 'setting_up' })];
    commandView.handleFolderAgentChanged();
    await settle();
    assert.equal(live().length, 1, 'the setup is polled while it runs');
    assert.deepEqual(calls, []);
    state.listing = [setUp('2026-11-19T09:00:00Z')];
    live()[0].fn();
    await settle();
    assert.deepEqual(calls, [['reload', {}]]);
    // The same finish time again is not a second run.
    commandView.handleFolderAgentChanged();
    await settle();
    assert.deepEqual(calls, [['reload', {}]], 'one reload, no navigation, nothing opened');
    // Leaving the map forgets what it saw, so the next mount replays nothing.
    commandView.unmountDetachmentMap();
    assert.equal(commandView.memberFolderAgentSetups, null);
  } finally {
    page.restore();
  }
});

// ---------- plugin dashboards (tasks/prd-plugin-dashboards.md) ----------

const PLUGIN_DASHBOARD_SURFACE = Object.freeze({
  key: 'plugin:dashboard-demo:dashboard:main',
  label: 'Releases',
  placement: 'workspace_view',
  available: true,
  plugin: { id: 'dashboard-demo', version: '0.1.0', generation: '4', kind: 'plugin' }
});

// PRD 4 and 6: the catalog decides which plugin dashboards are attached; the
// page only turns the plugin-owned full-page surfaces into tabs.
test('plugin dashboard tabs come only from attached plugin full-page surfaces', () => {
  const commandView = dashboardCommandView();
  withSurfaceHost(
    [
      {
        key: DASHBOARD_SURFACE_KEY,
        available: true,
        placement: 'workspace_view',
        plugin: { kind: 'user' }
      },
      {
        ...PLUGIN_DASHBOARD_SURFACE,
        key: 'plugin:zeta:dashboard:main',
        label: 'Zeta',
        plugin: { ...PLUGIN_DASHBOARD_SURFACE.plugin, id: 'zeta' }
      },
      PLUGIN_DASHBOARD_SURFACE,
      {
        key: 'plugin:demo:tools:main',
        placement: 'map_modal',
        plugin: { id: 'demo', kind: 'plugin' }
      },
      { key: 'builtin:x:y:z', placement: 'workspace_view', plugin: { id: 'x', kind: 'builtin' } }
    ],
    () => {
      const entries = commandView.pluginDashboardEntries();
      assert.deepEqual(
        entries.map(entry => [entry.mode, entry.label]),
        [
          ['plugin:dashboard-demo', 'Releases'],
          ['plugin:zeta', 'Zeta']
        ]
      );
      const switcher = commandView.commandViewSwitchHTML();
      const order = Array.from(switcher.matchAll(/data-cmd-view-mode="([^"]+)"/g), m => m[1]);
      assert.deepEqual(order.slice(-3), ['dashboard', 'plugin:dashboard-demo', 'plugin:zeta']);
    }
  );
  // A workspace with no plugin dashboard has no plugin tab.
  withSurfaceHost([], () => {
    assert.deepEqual(commandView.pluginDashboardEntries(), []);
    assert.doesNotMatch(commandView.commandViewSwitchHTML(), /data-cmd-plugin-dashboard/);
  });
});

test('a plugin dashboard mode is held while loading and dropped once the catalog lacks it', () => {
  const commandView = dashboardCommandView();
  withSurfaceHost(
    [],
    () => {
      assert.equal(
        commandView.normalizeCommandViewMode('plugin:dashboard-demo'),
        'plugin:dashboard-demo'
      );
    },
    false
  );
  withSurfaceHost([], () => {
    assert.equal(commandView.normalizeCommandViewMode('plugin:dashboard-demo'), 'details');
  });
  withSurfaceHost([PLUGIN_DASHBOARD_SURFACE], () => {
    assert.equal(
      commandView.normalizeCommandViewMode('plugin:dashboard-demo'),
      'plugin:dashboard-demo'
    );
    assert.equal(commandView.normalizeCommandViewMode('plugin:not-installed'), 'details');
  });
});

// PRD 5: a plugin never changes which view opens first.
test('a plugin dashboard tab never becomes the landing preference', () => {
  withRailStorage({}, values => {
    withSurfaceHost([PLUGIN_DASHBOARD_SURFACE], () => {
      const commandView = dashboardCommandView();
      commandView.persistCommandViewMode('plugin:dashboard-demo');
      assert.equal(values.has('oriWorkspaceCommandViewMode'), false);
      commandView.persistCommandViewMode('map');
      assert.equal(values.get('oriWorkspaceCommandViewMode'), 'map');
      commandView.viewMode = 'plugin:dashboard-demo';
      assert.equal(commandView.currentURLState().mode, 'plugin:dashboard-demo');
    });
  });
});

class DashboardRegionNode {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.hidden = false;
    this.style = {};
    this.textContent = '';
    this.className = '';
    this.type = '';
  }
  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }
  getAttribute(name) {
    return this.attributes.has(name) ? this.attributes.get(name) : null;
  }
  hasAttribute(name) {
    return this.attributes.has(name);
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  append(...children) {
    this.children.push(...children);
  }
  insertBefore(child) {
    this.children.unshift(child);
    return child;
  }
  get firstChild() {
    return this.children[0] || null;
  }
  addEventListener(type, listener) {
    this.listeners.set(type, listener);
  }
  all() {
    return this.children.flatMap(child => [child, ...child.all()]);
  }
  querySelectorAll(selector) {
    const name = selector.replace(/^\[|\]$/g, '');
    return this.all().filter(node => node.hasAttribute(name));
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }
}

function withDashboardRegion(surfaces, mountInline, body) {
  const region = new DashboardRegionNode();
  const userHost = new DashboardRegionNode();
  userHost.setAttribute('data-cmd-dashboard-host', '');
  const userStatus = new DashboardRegionNode();
  userStatus.setAttribute('data-cmd-dashboard-status', '');
  region.append(userStatus, userHost);
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;
  globalThis.document = {
    getElementById: id => (id === 'workspace-detail-dashboard-surface' ? region : null),
    createElement: tag => new DashboardRegionNode(tag)
  };
  const host = {
    surfaces,
    catalogLoaded: true,
    mountInline,
    unmountInline: () => Promise.resolve(true),
    loadCatalog: () => Promise.resolve(surfaces),
    setInlineVisible(key) {
      this.visible = key;
    }
  };
  globalThis.window = { WorkspaceSurfaceHost: host };
  return Promise.resolve(body({ region, userHost, host })).finally(() => {
    globalThis.document = originalDocument;
    globalThis.window = originalWindow;
  });
}

const flushDashboard = () => new Promise(resolve => setTimeout(resolve, 0));

// PRD 15: a plugin page that cannot open never leaves a blank panel. Ori names
// the plugin and offers Retry; a background re-render does not retry on its own.
test('a plugin dashboard that cannot open shows Ori’s message naming the plugin, with Retry', async () => {
  const mounts = [];
  let succeed = false;
  await withDashboardRegion(
    [PLUGIN_DASHBOARD_SURFACE],
    (key, container, options) => {
      mounts.push({ key, container, options });
      return Promise.resolve(succeed);
    },
    async ({ region, userHost, host }) => {
      const commandView = dashboardCommandView({ viewMode: 'plugin:dashboard-demo', active: true });
      commandView.render = () => commandView.syncDashboardView();
      commandView.syncDashboardView();
      await flushDashboard();

      assert.equal(region.hidden, false);
      assert.equal(userHost.hidden, true, 'the user dashboard host stayed on screen');
      assert.equal(host.visible, PLUGIN_DASHBOARD_SURFACE.key);
      assert.equal(region.getAttribute('aria-label'), 'Releases');
      assert.equal(mounts.length, 1);
      assert.equal(mounts[0].key, PLUGIN_DASHBOARD_SURFACE.key);
      assert.deepEqual(mounts[0].options, { probe: true });
      const status = region.querySelector('[data-cmd-plugin-dashboard-status]');
      assert.equal(status.hidden, false, 'no message was shown');
      const message = region.querySelector('[data-cmd-plugin-dashboard-message]').textContent;
      assert.match(message, /Releases/);
      assert.match(message, /dashboard-demo plugin/);
      const retry = region.querySelector('[data-cmd-plugin-dashboard-retry]');
      assert.equal(retry.textContent, 'Retry');

      // A background re-render shows the same failure without retrying.
      commandView.syncDashboardView();
      await flushDashboard();
      assert.equal(mounts.length, 1, 'a re-render retried a broken page');

      // Retry tries again; a successful mount hides the message.
      succeed = true;
      await retry.listeners.get('click')();
      await flushDashboard();
      assert.equal(mounts.length, 2);
      assert.equal(status.hidden, true);
      assert.equal(mounts[1].container.hidden, false);
    }
  );
});

// A view switcher that lays its visible children out left to right and wraps
// at `rowWidth`, so offsetTop says which row each one is on.
function wrappingSwitcher(rowWidth, entries) {
  const nodes = [];
  const layoutTop = target => {
    let x = 0;
    let row = 0;
    for (const node of nodes) {
      if (node.hidden) continue;
      if (x + node.width > rowWidth && x > 0) {
        row += 1;
        x = 0;
      }
      if (node === target) return row * 40;
      x += node.width;
    }
    return 0;
  };
  const element = (attributes, width, extra = {}) => {
    const node = {
      attributes: new Map(Object.entries(attributes)),
      hidden: Object.prototype.hasOwnProperty.call(attributes, 'hidden'),
      width,
      offsetParent: {},
      classList: {
        values: new Set(extra.classes || []),
        contains(name) {
          return this.values.has(name);
        },
        toggle(name, on) {
          if (on) this.values.add(name);
          else this.values.delete(name);
        }
      },
      hasAttribute(name) {
        return this.attributes.has(name);
      },
      getAttribute(name) {
        return this.attributes.has(name) ? this.attributes.get(name) : null;
      },
      get offsetTop() {
        return layoutTop(this);
      },
      querySelector(selector) {
        return selector === '[data-cmd-plugin-more]' ? extra.toggle || null : null;
      }
    };
    return node;
  };
  const own = ['details', 'map', 'files', 'tickets', 'dashboard'].map(mode =>
    element({ 'data-cmd-view-mode': mode }, 100)
  );
  const plugins = entries.map(([mode, width, active]) =>
    element({ 'data-cmd-view-mode': mode, 'data-cmd-plugin-dashboard': '' }, width, {
      classes: active ? ['is-active'] : []
    })
  );
  const toggle = element({ 'data-cmd-plugin-more': '' }, 0);
  const wrap = element({ 'data-cmd-plugin-more-wrap': '', hidden: '' }, 80, { toggle });
  const items = entries.map(([mode]) =>
    element({ 'data-cmd-plugin-more-item': mode, hidden: '' }, 0)
  );
  nodes.push(...own, ...plugins, wrap);
  const nav = {
    querySelectorAll(selector) {
      if (selector === '[data-cmd-plugin-dashboard]') return plugins;
      if (selector === '[data-cmd-plugin-more-item]') return items;
      if (selector === '[data-cmd-view-mode]') return [...own, ...plugins];
      return [];
    },
    querySelector(selector) {
      return selector === '[data-cmd-plugin-more-wrap]' ? wrap : null;
    }
  };
  return { nav, plugins, wrap, items, toggle, own };
}

// PRD 7: plugin tabs that would start a new row move into "More", from the
// end; Ori's own views never move.
test('plugin tabs that do not fit move into the More menu', () => {
  const fit = (rowWidth, entries) => {
    const layout = wrappingSwitcher(rowWidth, entries);
    const commandView = dashboardCommandView({
      container: {
        querySelector: selector => (selector === '.ws-cmd-view-switch' ? layout.nav : null)
      }
    });
    commandView.fitPluginTabs();
    return layout;
  };

  // Wide: everything inline, no More.
  let layout = fit(2000, [
    ['plugin:a', 120],
    ['plugin:b', 120]
  ]);
  assert.deepEqual(
    layout.plugins.map(p => p.hidden),
    [false, false]
  );
  assert.equal(layout.wrap.hidden, true);
  assert.ok(layout.own.every(button => !button.hidden));

  // Room for Ori's views, one plugin tab and More: the last tab moves.
  layout = fit(720, [
    ['plugin:a', 120],
    ['plugin:b', 120],
    ['plugin:c', 120, true]
  ]);
  assert.deepEqual(
    layout.plugins.map(p => p.hidden),
    [false, true, true]
  );
  assert.deepEqual(
    layout.items.map(i => i.hidden),
    [true, false, false]
  );
  assert.equal(layout.wrap.hidden, false);
  assert.equal(
    layout.toggle.classList.contains('is-active'),
    true,
    'More must show the open tab is inside it'
  );
  assert.ok(
    layout.own.every(button => !button.hidden),
    "Ori's own views moved"
  );

  // No room at all beside Ori's views: every plugin tab is in More.
  layout = fit(500, [['plugin:a', 120]]);
  assert.deepEqual(
    layout.plugins.map(p => p.hidden),
    [true]
  );
  assert.deepEqual(
    layout.items.map(i => i.hidden),
    [false]
  );
});

test('the More menu opens, closes on Escape, and its items switch tabs', () => {
  const listeners = new Map();
  const originalDocument = globalThis.document;
  globalThis.document = {
    addEventListener: (type, listener) => listeners.set(type, listener)
  };
  try {
    const toggle = {
      attributes: new Map([['aria-expanded', 'false']]),
      setAttribute(name, value) {
        this.attributes.set(name, value);
      },
      getAttribute(name) {
        return this.attributes.get(name);
      },
      focus() {
        this.focused = true;
      }
    };
    const item = { focus() {} };
    const menu = { hidden: true, querySelector: () => item };
    const wrap = {
      querySelector: selector =>
        selector === '[data-cmd-plugin-more]'
          ? toggle
          : selector === '[data-cmd-plugin-more-menu]'
            ? menu
            : null,
      contains: () => false
    };
    const commandView = dashboardCommandView({
      container: {
        querySelector: selector => (selector === '[data-cmd-plugin-more-wrap]' ? wrap : null)
      }
    });
    commandView.togglePluginMoreMenu(true);
    assert.equal(menu.hidden, false);
    assert.equal(toggle.getAttribute('aria-expanded'), 'true');
    listeners.get('keydown')({ type: 'keydown', key: 'Escape' });
    assert.equal(menu.hidden, true);
    assert.equal(toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(toggle.focused, true, 'focus returns to More after Escape');
    commandView.togglePluginMoreMenu(true);
    listeners.get('click')({ type: 'click', target: {} });
    assert.equal(menu.hidden, true, 'an outside click closes the menu');
  } finally {
    globalThis.document = originalDocument;
  }
});

// When More starts a row, a menu hanging from its right edge would leave the
// window; it hangs from the left edge instead.
test('the More menu stays on screen when More starts a row', () => {
  const originalDocument = globalThis.document;
  globalThis.document = { addEventListener() {} };
  try {
    const classes = new Set();
    const menu = {
      hidden: true,
      left: -90,
      classList: {
        add: name => classes.add(name),
        remove: name => classes.delete(name)
      },
      getBoundingClientRect() {
        return { left: classes.has('is-start') ? 0 : this.left };
      },
      querySelector: () => null
    };
    const toggle = { setAttribute() {}, getAttribute: () => 'false' };
    const wrap = {
      querySelector: selector =>
        selector === '[data-cmd-plugin-more]'
          ? toggle
          : selector === '[data-cmd-plugin-more-menu]'
            ? menu
            : null
    };
    const commandView = dashboardCommandView({
      container: {
        querySelector: selector => (selector === '[data-cmd-plugin-more-wrap]' ? wrap : null)
      }
    });
    commandView.togglePluginMoreMenu(true);
    assert.ok(classes.has('is-start'), 'a menu off the left edge was not moved back');
    commandView.togglePluginMoreMenu(false);
    menu.left = 600;
    commandView.togglePluginMoreMenu(true);
    assert.ok(!classes.has('is-start'), 'a menu with room kept the left anchor');
  } finally {
    globalThis.document = originalDocument;
  }
});

test('the user dashboard tab hides plugin dashboard frames and messages', async () => {
  await withDashboardRegion(
    [
      { key: DASHBOARD_SURFACE_KEY, available: true, plugin: { kind: 'user' } },
      PLUGIN_DASHBOARD_SURFACE
    ],
    () => Promise.resolve(false),
    async ({ region, userHost, host }) => {
      const commandView = dashboardCommandView({ viewMode: 'plugin:dashboard-demo' });
      commandView.syncDashboardView();
      await flushDashboard();
      const pluginHost = region.querySelector('[data-cmd-plugin-dashboard-host]');
      assert.ok(pluginHost);

      commandView.viewMode = 'dashboard';
      commandView.syncDashboardView();
      await flushDashboard();
      assert.equal(host.visible, DASHBOARD_SURFACE_KEY);
      assert.equal(userHost.hidden, false);
      assert.equal(pluginHost.hidden, true);
      assert.equal(region.querySelector('[data-cmd-plugin-dashboard-status]').hidden, true);
    }
  );
});

// home-songs-first: the map's stored-files building names the section it
// opens: "Home files and notes" on a Home whose Files lists its songs first,
// decided by the Files view once it has read the marks, and "Stored in Ori"
// everywhere else.
test('the stored-files building names the section Files opens it at', () => {
  const command = Object.create(WorkspaceCommandView.prototype);
  command.page = {};
  command.fileRowData = () => [];
  assert.equal(command.storedFilesStation().label, 'Stored in Ori');
  command.fileTreeHome = true;
  assert.equal(command.storedFilesStation().label, 'Base files and notes');
  // The plugin turned off since the page loaded: the Files view's marks say so.
  command.filesView = { songsFirst: () => false };
  assert.equal(command.storedFilesStation().label, 'Stored in Ori');
});
