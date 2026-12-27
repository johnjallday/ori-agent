// An empty workspace roster offers a hire instead of naming what is missing:
// the blueprint's first open role when there is one, else the Add Agent modal.
//   node --test internal/web/static/js/modules/workspace-command-hire-offer.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { WorkspaceCommandView } from './workspace-command.js';
import { interestBaseHTML } from './interest-base.js';

// The roster component is a classic script; load the real one so the offer
// reads rows exactly as the roster itself draws them.
function loadRoleRoster() {
  const source = readFileSync(new URL('./workspace-role-roster.js', import.meta.url), 'utf8');
  const sandbox = { window: {}, Object, Array, String, Number, Boolean, JSON };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return sandbox.window.WorkspaceRoleRoster;
}

globalThis.window = { WorkspaceRoleRoster: loadRoleRoster() };
globalThis.document = { getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };

function role(over = {}) {
  return {
    role_id: 'dev-assistant',
    label: 'Development Assistant',
    description: 'Writes the code.',
    scope: 'project',
    required: true,
    primary: true,
    state: 'empty',
    ...over
  };
}

function makeView({ roles = null, agents = [] } = {}) {
  const view = Object.create(WorkspaceCommandView.prototype);
  const calls = { addAgent: 0, roleCreate: [] };
  Object.assign(view, {
    selectedAgentKey: '',
    activeAgentTab: 'overview',
    roleRoster: roles ? { total_count: roles.length, filled_count: 0, roles } : null,
    page: {
      buildAgentGroups: () => agents,
      openAddAgentModal: () => {
        calls.addAgent += 1;
      }
    }
  });
  view.openRoleCreateModal = (roleId, row) => calls.roleCreate.push({ roleId, label: row.label });
  return { view, calls };
}

// Pulls the empty-state button out of rendered HTML.
function hireButton(html) {
  const match = html.match(/<button[^>]*data-cmd-add-agent[^>]*>([^<]*)<\/button>/);
  assert.ok(match, 'the empty roster renders its hire button');
  const role = match[0].match(/data-cmd-hire-role="([^"]*)"/);
  return { label: match[1], roleId: role ? role[1] : '' };
}

test('empty roster with an open blueprint role names that role and opens its Create', () => {
  const { view, calls } = makeView({
    roles: [
      role({ role_id: 'reviewer', label: 'Reviewer', required: false, primary: false }),
      role()
    ]
  });

  // The Map has no roster beside it: it offers the first open role.
  const map = view.renderMapAgentUnits([]);
  assert.match(map, /No one works here yet\./);
  assert.doesNotMatch(map, /Hire someone for this workspace\.|<span><\/span>/);
  assert.doesNotMatch(map, /No agents/);
  // The required role sorts first, as the roster lists it.
  assert.deepEqual(hireButton(map), {
    label: 'Hire for Development Assistant',
    roleId: 'dev-assistant'
  });

  // Manage team draws the roster beside the offer. With two open roles each
  // row carries its own two actions, so no button there repeats one of them
  // (workspace-first-run-polish 1.0).
  const garrison = view.renderGarrison();
  assert.match(garrison, /No one works here yet\./);
  assert.doesNotMatch(garrison, /data-cmd-add-agent/);
  assert.equal(view.rosterHireOffer(), null);

  view.requestHire('dev-assistant');
  assert.deepEqual(calls.roleCreate, [{ roleId: 'dev-assistant', label: 'Development Assistant' }]);
  assert.equal(calls.addAgent, 0);
});

// workspace-first-run-polish 1.0: one open role beside the roster gets one
// primary hire button, marked so the roster's row for it drops its Create.
test('beside the roster, the only open role gets the one primary hire button', () => {
  const { view, calls } = makeView({
    roles: [role({ role_id: 'manager', label: 'Manager' })]
  });
  for (const html of [view.renderGarrison(), view.emptyRosterHireHTML({ besideRoster: true })]) {
    assert.deepEqual(hireButton(html), { label: 'Hire a manager', roleId: 'manager' });
    assert.match(html, /class="ws-cmd-agent-action is-primary" data-cmd-add-agent/);
    assert.match(html, /data-cmd-roster-offer/);
  }
  // Elsewhere (the Map) the button is not the roster's stand-in.
  assert.doesNotMatch(view.renderMapAgentUnits([]), /data-cmd-roster-offer/);
  view.requestHire('manager');
  assert.deepEqual(calls.roleCreate, [{ roleId: 'manager', label: 'Manager' }]);

  // A role the person cannot fill from here is no repeat: the plain Add Agent
  // stays, unmarked.
  const locked = makeView({ roles: [role({ read_only: true })] }).view;
  const html = locked.emptyRosterHireHTML({ besideRoster: true });
  assert.deepEqual(hireButton(html), { label: 'Hire an agent', roleId: '' });
  assert.doesNotMatch(html, /data-cmd-roster-offer/);
});

test('the Base actions offer only its own available manager and leave other teams alone', () => {
  const manager = role({ role_id: 'group-manager', label: 'Group Manager', required: false });
  const { view } = makeView({ roles: [manager] });
  view.page.workspace = { id: 'travel', kind: 'group' };
  view.roleRoster.workspace_id = 'travel';
  assert.equal(interestBaseHTML(view), '');
  assert.equal(view.rosterHireOffer().roleId, 'group-manager');

  view.page.interestBase = true;
  assert.match(interestBaseHTML(view), /data-cmd-hire-role="group-manager".*>Hire a manager</);
  assert.doesNotMatch(view.renderGarrison(), /data-cmd-add-agent/);
  for (const change of [
    { role_id: 'other' },
    { read_only: true },
    { needs_clear: true },
    { state: 'filled', agent: { name: 'Ada' } }
  ]) {
    view.roleRoster.roles = [{ ...manager, ...change }];
    assert.doesNotMatch(interestBaseHTML(view), /Hire a manager/);
  }
  view.roleRoster.roles = [manager];
  view.roleRoster.workspace_id = 'writing';
  assert.doesNotMatch(interestBaseHTML(view), /Hire a manager/);
  view.roleRoster = null;
  assert.doesNotMatch(interestBaseHTML(view), /Hire a manager/);
});

test('the roster is told which row the hire button stands for', () => {
  const { view } = makeView({ roles: [role({ role_id: 'manager', label: 'Manager' })] });
  const rendered = [];
  const offerButton = { getAttribute: name => (name === 'data-cmd-hire-role' ? 'manager' : null) };
  const host = {
    hidden: true,
    parentElement: {
      querySelector: selector => (selector === '[data-cmd-roster-offer]' ? offerButton : null)
    },
    replaceChildren() {}
  };
  view.container = { querySelector: () => host };
  const original = globalThis.window.WorkspaceRoleRoster;
  globalThis.window.WorkspaceRoleRoster = {
    ...original,
    render: (_host, _roster, options) => rendered.push(options.offeredRoleId)
  };
  try {
    view.mountRoleRoster();
    host.parentElement.querySelector = () => null;
    view.mountRoleRoster();
  } finally {
    globalThis.window.WorkspaceRoleRoster = original;
  }
  assert.deepEqual(rendered, ['manager', '']);
});

test('Overview offers Link a folder only while no folder of the person is linked', () => {
  const { view } = makeView({ roles: [role()] });
  view.isPersonalHQ = () => false;
  view.getWorkspaceProjectPath = () => '';
  const own = { id: 'own', name: 'music-production', internal: true };
  Object.assign(view.page, {
    directoriesLoaded: true,
    directories: [own],
    showLinkFolderDialog: () => {}
  });
  assert.match(view.firstFolderHTML(), /data-cmd-first-folder>Link a folder<\/button>/);

  // A linked folder, even one that went missing, ends the offer.
  view.page.directories = [own, { id: 'l1', name: 'Ori Music Demo' }];
  assert.equal(view.firstFolderHTML(), '');
  view.page.directories = [own, { id: 'l1', name: 'Gone', missing: true }];
  assert.equal(view.firstFolderHTML(), '');

  // Unread, failed, the HQ, a page without the link dialog, or a project path:
  // nothing is offered.
  view.page.directories = [own];
  for (const change of [
    () => (view.page.directoriesLoaded = false),
    () => (view.page.directoriesLoadFailed = true),
    () => (view.isPersonalHQ = () => true),
    () => delete view.page.showLinkFolderDialog,
    () => (view.getWorkspaceProjectPath = () => '/Users/me/Song')
  ]) {
    const saved = {
      page: { ...view.page },
      hq: view.isPersonalHQ,
      path: view.getWorkspaceProjectPath
    };
    change();
    assert.equal(view.firstFolderHTML(), '');
    view.page = saved.page;
    view.isPersonalHQ = saved.hq;
    view.getWorkspaceProjectPath = saved.path;
  }
  assert.notEqual(view.firstFolderHTML(), '');

  // The entry opens the Files tab's own dialog and asks for nothing more.
  const opened = [];
  view.page.showLinkFolderDialog = options => opened.push(Object.keys(options));
  view.render = () => {};
  view.openFirstFolderLink();
  assert.deepEqual(opened, [['onLinked']]);
});

test('empty roster skips filled, read-only and stale roles when choosing the offer', () => {
  const { view } = makeView({
    roles: [
      role({ role_id: 'lead', label: 'Lead', state: 'filled', agent: { name: 'Ada' } }),
      role({ role_id: 'locked', label: 'Locked', read_only: true }),
      role({ role_id: 'stale', label: 'Stale', needs_clear: true }),
      role({ role_id: 'writer', label: 'Writer', required: false, primary: false })
    ]
  });
  assert.deepEqual(view.hireOffer(), { roleId: 'writer', label: 'Hire for Writer' });
});

test('empty roster without blueprint roles offers Hire an agent and opens Add Agent', () => {
  for (const roles of [null, []]) {
    const { view, calls } = makeView({ roles });
    const html = view.renderGarrison();
    assert.deepEqual(hireButton(html), { label: 'Hire an agent', roleId: '' });
    view.requestHire('');
    assert.equal(calls.addAgent, 1);
    assert.deepEqual(calls.roleCreate, []);
  }
});

test('a role filled since the offer was drawn falls back to Add Agent', () => {
  const { view, calls } = makeView({ roles: [role()] });
  view.roleRoster.roles[0] = role({ state: 'filled', agent: { name: 'Ada' } });
  view.requestHire('dev-assistant');
  assert.equal(calls.addAgent, 1);
  assert.deepEqual(calls.roleCreate, []);
});

test('the agents panel offers the same hire and its action routes through requestHire', () => {
  const { view, calls } = makeView({ roles: [role()] });
  const html = view.agentRowsHTML();
  assert.match(html, /<p>No one works here yet\.<\/p>/);
  assert.match(
    html,
    /data-cmd-modal-action="hire" data-cmd-id="dev-assistant">Hire for Development Assistant</
  );

  view.statModalSection = 'agents';
  view.closeStatModal = () => {
    view.statModalSection = '';
  };
  view.handleStatModalAction('hire', 'dev-assistant');
  assert.equal(view.statModalSection, '');
  assert.deepEqual(calls.roleCreate, [{ roleId: 'dev-assistant', label: 'Development Assistant' }]);
});

test('a roster with agents keeps its rows and draws no hire offer', () => {
  const agents = [
    { key: 'ada', name: 'Ada', isWorkspaceAgent: true, isUnassigned: false, roles: [], tasks: [] }
  ];
  const { view } = makeView({ roles: [role()], agents });
  const rows = view.agentRowsHTML();
  assert.doesNotMatch(rows, /No one works here yet/);
  assert.match(rows, /Ada/);
  const map = view.renderMapAgentUnits([
    {
      key: 'ada',
      name: 'Ada',
      encodedName: 'Ada',
      entry: true,
      tone: 'idle',
      role: { label: 'Agent' },
      status: { label: 'Idle' }
    }
  ]);
  assert.doesNotMatch(map, /No one works here yet/);
  assert.match(map, /data-cmd-map-select-agent="Ada"/);
});

test('filling a role re-reads the workspace so the hired agent replaces the offer', async () => {
  const { view } = makeView({ roles: [role()] });
  const steps = [];
  view.page.workspaceId = 'workspace-1';
  view.page.loadWorkspace = async () => steps.push('loadWorkspace');
  view.workspaceId = () => 'workspace-1';
  view.mountRoleRoster = () => {};
  view.announceRoleChange = () => {};
  view.ensureGroupTemplateStatus = () => {};
  view.render = () => steps.push('render');
  const filled = {
    total_count: 1,
    filled_count: 1,
    roles: [role({ state: 'filled', agent: { name: 'Ada' } })]
  };
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ roles: filled }) });
  try {
    const outcome = await view.fillRole('dev-assistant', { mode: 'create', name: 'Ada' });
    assert.deepEqual(outcome, { ok: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(steps, ['loadWorkspace', 'render']);
  assert.equal(view.firstOpenRole(), null);
});

// workspace-first-run-polish 2.0: the face comes from the saved agent, so a
// hire or an assignment re-reads the agent profiles after the workspace.
test('filling a role re-reads the agent profiles the face is drawn from', async () => {
  for (const mode of ['create', 'assign']) {
    const { view } = makeView({ roles: [role()] });
    const steps = [];
    view.page.loadWorkspace = async () => steps.push('loadWorkspace');
    view.page.refreshAgentProfiles = async () => steps.push('refreshAgentProfiles');
    view.workspaceId = () => 'workspace-1';
    view.mountRoleRoster = () => {};
    view.announceRoleChange = () => {};
    view.ensureGroupTemplateStatus = () => {};
    view.render = () => steps.push('render');
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ roles: { roles: [] } }) });
    try {
      await view.fillRole('dev-assistant', { mode, name: 'Ada' });
    } finally {
      globalThis.fetch = originalFetch;
    }
    assert.deepEqual(steps, ['loadWorkspace', 'refreshAgentProfiles', 'render'], mode);
  }
});

// hire-starts-look PRD 1, 4: the Map's empty roster, its lead node and the
// agents panel name the folder a hire would look around, from the server's
// answer on the workspace; the hire button is unchanged.
test('an empty roster names the linked folder a hire would look around', () => {
  const { view } = makeView({ roles: [role({ role_id: 'manager', label: 'Manager' })] });
  view.page.linkedLookOffer = { hire_look: [{ id: 'l1', name: 'Ori Music Demo' }] };
  for (const html of [view.renderGarrison(), view.renderMapAgentUnits([]), view.agentRowsHTML()]) {
    assert.match(html, /Ori Music Demo is linked\./);
    assert.match(html, /Hire a manager to look around it\./);
    assert.doesNotMatch(html, /No one works here yet/);
    assert.match(html, />Hire a manager<\/button>/);
  }
  assert.match(view.flowLeadHTML(null, []), /Hire a manager to look around it\./);
  view.page.linkedLookOffer = {
    hire_look: [
      { id: 'l1', name: 'Ori Music Demo' },
      { id: 'l2', name: 'Stems' }
    ]
  };
  assert.match(
    view.renderGarrison(),
    /2 folders are linked\.[\s\S]*Hire a manager to look around them\./
  );
  // A name is text, never markup.
  view.page.linkedLookOffer = { hire_look: [{ id: 'l1', name: '<b>x</b>' }] };
  assert.match(view.renderGarrison(), /&lt;b&gt;x&lt;\/b&gt; is linked\./);
});

// hire-starts-look PRD 6, 23: a hire that started looks re-reads the linked
// looks and the tickets, so the buildings say Looking… with no visit to Files.
test('a hire that started looks re-reads the linked looks and tickets', async () => {
  const { view } = makeView({ roles: [role()] });
  const steps = [];
  view.page.workspaceId = 'workspace-1';
  view.page.loadWorkspace = async () => steps.push('loadWorkspace');
  view.page.linkedLooks = { refresh: async () => steps.push('linkedLooks') };
  view.page.loadTasks = async () => steps.push('loadTasks');
  view.workspaceId = () => 'workspace-1';
  view.mountRoleRoster = () => {};
  view.announceRoleChange = () => {};
  view.ensureGroupTemplateStatus = () => {};
  view.render = () => steps.push('render');
  const sent = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ roles: { roles: [] }, looks_started: 2 }) };
  };
  try {
    await view.fillRole('dev-assistant', { mode: 'create', name: 'Ada', look: true });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.deepEqual(sent, [{ mode: 'create', name: 'Ada', look: true }]);
  assert.deepEqual(steps, ['loadWorkspace', 'linkedLooks', 'loadTasks', 'render']);
});

// library-setup-staffing: the Home's shared assistant is only asked about for a
// project that belongs to a Home. An ordinary workspace (no group), a Home (its
// roster names itself) and a staffed project make no extra request.
test('only a linked project with an empty roster asks whether its Home can staff it', () => {
  const { view } = makeView({ roles: [role()] });
  view.workspaceId = () => 'project-1';
  const withRoster = extra => {
    view.roleRoster = { total_count: 1, filled_count: 0, roles: [role()], ...extra };
    return view.linkedProjectWithEmptyRoster();
  };
  assert.equal(withRoster({ group_workspace_id: 'home-1' }), true, 'a linked project, empty');
  assert.equal(withRoster({}), false, 'an ordinary workspace has no Home');
  assert.equal(withRoster({ group_workspace_id: '' }), false);
  assert.equal(withRoster({ group_workspace_id: 'project-1' }), false, 'a Home names itself');
  assert.equal(withRoster({ group_workspace_id: 'home-1', filled_count: 1 }), false, 'staffed');
  view.roleRoster = null;
  assert.equal(view.linkedProjectWithEmptyRoster(), false, 'no roster read yet');
});
