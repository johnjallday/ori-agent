import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { folderBuildings } from './workspace-folder-stations.js';

function escapeHTML(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

global.window = { workspaceDetail: null };
global.document = {
  createElement() {
    return {
      _text: '',
      set textContent(value) {
        this._text = String(value || '');
      },
      get innerHTML() {
        return escapeHTML(this._text);
      }
    };
  }
};

const { WorkspaceDetailPage } = await import('./workspace-detail.js');

function withDocumentElements(elements, fn) {
  const previousDocument = global.document;
  global.document = {
    ...previousDocument,
    getElementById(id) {
      return elements[id] || null;
    }
  };
  try {
    fn();
  } finally {
    global.document = previousDocument;
  }
}

test('anchored directory rendering labels the anchor and offers relink, never unlink or promote', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    shape: 'anchored',
    primary_directory_id: 'a',
    shared_data: { anchor_directory_reference_id: 'a' }
  };
  page.directories = [
    { id: 'a', name: 'Client', path: '/missing', missing: true, source: 'reference' },
    { id: 'extra', name: 'Other', path: '/other', source: 'reference' }
  ];
  page.elements = { directoriesList: { innerHTML: '' } };
  page.renderDirectories();
  const html = page.elements.directoriesList.innerHTML;
  assert.match(html, /Anchored folder/);
  assert.match(html, /Folder not found/);
  assert.match(html, /Relink Client/);
  assert.doesNotMatch(html, /Remove directory Client|Make Project/);
  assert.match(html, /Reference/);
});

test('a linked note is synced only from contents this browser may read', async t => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.notes = [{ id: 'n' }];
  page.loadNotes = async () => {};
  const said = [];
  const previousToast = window.Toast;
  window.Toast = { success: text => said.push(text), error: text => said.push(text) };
  t.after(() => (window.Toast = previousToast));
  t.mock.method(console, 'error', () => {});
  let answer;
  const writes = [];
  const previousFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    if (options.method === 'PATCH') {
      writes.push([url, JSON.parse(options.body)]);
      return Response.json({});
    }
    if (url.includes('/notes/')) {
      return Response.json({ content: 'new text', vault_reference: { record_id: 'r' } });
    }
    return answer();
  };
  t.after(() => (global.fetch = previousFetch));

  for (const [refusal, line] of [
    [
      () => Response.json({ code: 'vault_password_needed' }, { status: 403 }),
      /has not typed that vault’s password. .*choose an item and press Reveal/
    ],
    [
      () =>
        Response.json(
          { code: 'vault_password_needed', details: { contents_ended: 'idle' } },
          { status: 403 }
        ),
      /not been used here for a while.*press Reveal/
    ],
    [
      () => Response.json({ error: 'vault: vault locked' }, { status: 423 }),
      /Unlock this vault in the Vaults page/
    ],
    [() => Response.json({ code: 'vault_contents_withheld' }, { status: 403 }), /Ori uses/],
    [() => Response.json({ id: 'r', label: 'Names only' }), /Could not read/]
  ]) {
    answer = refusal;
    said.length = 0;
    await page.syncVaultNote('n');
    assert.match(said.join(), line);
    assert.deepEqual(writes, []);
  }

  answer = () =>
    Response.json({ id: 'r', payload: { note: 'old', pin: 'kept', attachments: [1] } });
  await page.syncVaultNote('n');
  assert.deepEqual(writes[0], [
    '/api/vault/records/r',
    { payload: { note: 'new text', pin: 'kept' } }
  ]);
});

function makeTabButton() {
  return {
    clickCount: 0,
    click() {
      this.clickCount += 1;
    }
  };
}

test('workspace detail activateWorkspaceConfigTab clicks the requested tab', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const mcpTab = makeTabButton();

  withDocumentElements({ 'workspace-detail-config-mcp-tab': mcpTab }, () => {
    page.activateWorkspaceConfigTab('workspace-detail-config-mcp-tab');
    assert.doesNotThrow(() => page.activateWorkspaceConfigTab('missing-tab'));
  });

  assert.equal(mcpTab.clickCount, 1);
});

test('workspace detail keeps UUID APIs separate from slug page links', async () => {
  const page = new WorkspaceDetailPage('8d8c4de0-uuid', 'marketing-site');
  page.workspace = {
    id: '8d8c4de0-uuid',
    folder_slug: 'marketing-site',
    name: 'Marketing Site',
    agent_instances: []
  };
  page.elements = {
    openDiagnosticsBtn: {}
  };
  page.renderWorkspaceTags = () => {};
  page.renderWorkspaceWorkflowLinks = () => {};
  page.renderWorkspaceIntent = () => {};
  page.loadChildren = async () => {};
  page.renderWorkspaceHealth = () => {};

  await page.renderWorkspaceInfo();

  assert.equal(page.workspaceId, '8d8c4de0-uuid');
  assert.equal(page.elements.openDiagnosticsBtn.href, '/workspaces/marketing-site/diagnostics');
});

test('workspace detail consumes a scoped project-open failure notice once', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const storage = new Map([
    [
      'oriProjectOpenNotice:workspace-1',
      JSON.stringify({
        workspace_id: 'workspace-1',
        message:
          'Workspace created, but the project could not be opened. Use Open Project to try again.'
      })
    ]
  ]);
  const warnings = [];
  const previousWindow = global.window;
  global.window = {
    ...previousWindow,
    sessionStorage: {
      getItem: key => storage.get(key) || null,
      removeItem: key => storage.delete(key)
    },
    Toast: {
      warning: (message, options) => warnings.push({ message, options })
    }
  };

  try {
    assert.equal(page.consumeProjectOpenFailureNotice(), true);
    assert.equal(page.consumeProjectOpenFailureNotice(), false);
  } finally {
    global.window = previousWindow;
  }

  assert.equal(storage.has('oriProjectOpenNotice:workspace-1'), false);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /Use Open Project to try again/);
  assert.equal(warnings[0].options.title, 'Project not opened');
});

test('workspace detail detects project entries only from complete persisted metadata', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const cases = [
    [{}, false],
    [{ project_path: 'song' }, false],
    [{ project_path: 'song', shared_data: {} }, false],
    [{ project_path: 'song', shared_data: { project_entry_path: 42 } }, false],
    [{ project_path: 'song', shared_data: { project_entry_path: '   ' } }, false],
    [{ project_path: '', shared_data: { project_entry_path: 'song.rpp' } }, false],
    [{ project_path: 'song', shared_data: { project_entry_path: 'song.rpp' } }, true]
  ];

  for (const [workspace, expected] of cases) {
    page.workspace = workspace;
    assert.equal(page.hasProjectEntry(), expected);
  }
});

test('workspace detail sends a bodyless project-open request and reports success', async () => {
  const page = new WorkspaceDetailPage('workspace / one');
  page.workspace = {
    project_path: 'song',
    shared_data: { project_entry_path: 'secret/song.rpp' }
  };

  const originalFetch = global.fetch;
  const originalWindow = global.window;
  const requests = [];
  const successes = [];
  let refreshCount = 0;
  global.window = {
    ...originalWindow,
    Toast: { success: message => successes.push(message), error() {} },
    workspaceCommand: { refresh: () => (refreshCount += 1) }
  };
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), options });
    return {
      ok: true,
      json: async () => ({ message: 'Project open request accepted' })
    };
  };

  try {
    assert.equal(await page.openProject(), true);
  } finally {
    global.fetch = originalFetch;
    global.window = originalWindow;
  }

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/workspaces/workspace%20%2F%20one/project/open');
  assert.deepEqual(requests[0].options, { method: 'POST' });
  assert.equal(Object.hasOwn(requests[0].options, 'body'), false);
  assert.equal(requests[0].url.includes('secret'), false);
  assert.equal(refreshCount, 2);
  assert.equal(page.projectOpenBusy, false);
  assert.match(successes[0], /system default application/);
});

test('workspace detail prevents duplicate project-open requests and remains retryable', async () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    project_path: 'song',
    shared_data: { project_entry_path: 'song.rpp' }
  };

  const originalFetch = global.fetch;
  const originalWindow = global.window;
  const originalConsoleError = console.error;
  const errors = [];
  const successes = [];
  let refreshCount = 0;
  let requestCount = 0;
  let releaseFirst;
  const firstResponse = new Promise(resolve => {
    releaseFirst = resolve;
  });
  global.window = {
    ...originalWindow,
    Toast: {
      success: message => successes.push(message),
      error: message => errors.push(message)
    },
    workspaceCommand: { refresh: () => (refreshCount += 1) }
  };
  console.error = () => {};
  global.fetch = async () => {
    requestCount += 1;
    if (requestCount === 1) return firstResponse;
    return { ok: true, json: async () => ({}) };
  };

  try {
    const firstOpen = page.openProject();
    assert.equal(page.projectOpenBusy, true);
    assert.equal(await page.openProject(), false);
    assert.equal(requestCount, 1);

    releaseFirst({
      ok: false,
      json: async () => ({ error: 'Project entry file was not found' })
    });
    assert.equal(await firstOpen, false);
    assert.equal(page.projectOpenBusy, false);
    assert.equal(await page.openProject(), true);
  } finally {
    global.fetch = originalFetch;
    global.window = originalWindow;
    console.error = originalConsoleError;
  }

  assert.equal(requestCount, 2);
  assert.equal(refreshCount, 4);
  assert.match(errors[0], /Project entry file was not found/);
  assert.match(errors[0], /try again/);
  assert.equal(successes.length, 1);
});

test('workspace detail renders reference URL task indicators', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const indicator = page.renderTaskReferenceURLIndicator({
    reference_url: 'https://example.com/spec?version=1&section=intro'
  });

  assert.match(indicator, /workspace-detail-task-reference-indicator/);
  assert.match(indicator, /href="https:\/\/example\.com\/spec\?version=1&amp;section=intro"/);
  assert.match(indicator, /target="_blank"/);
  assert.match(indicator, /rel="noopener noreferrer"/);
  assert.match(indicator, /onclick="event\.stopPropagation\(\);"/);

  const boardIndicator = page.renderTaskReferenceURLIndicator(
    { reference_url: 'https://example.com/board' },
    'board'
  );
  assert.match(boardIndicator, /workspace-detail-task-reference-indicator-board/);

  assert.equal(page.renderTaskReferenceURLIndicator({ reference_url: '   ' }), '');
});

test('snapshot-backed workspace manager is healthy, not a warning', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  // Fresh-workspace shape: the auto-created "<Workspace> Manager" entry agent
  // is referenced and stored as a workspace-local snapshot, but is not present
  // in the global runnable catalog (agentIndex is empty).
  page.workspace = {
    name: 'testjdas',
    entry_agent_name: 'testjdas Manager',
    agents: ['testjdas Manager'],
    agent_instances: [{ name: 'testjdas Manager' }],
    shared_data: {}
  };
  page.agentIndex = new Map();
  page.workspaceAgentSnapshots = new Set(['testjdas manager']);
  page.files = [];
  // summarizeWorkspaceHealth() (asserted below) reports `checking` until both
  // load flags flip true; set them so it can resolve to `healthy`.
  // collectWorkspaceHealthIssues() itself ignores these flags.
  page.agentCatalogLoaded = true;
  page.filesLoaded = true;

  const issues = page.collectWorkspaceHealthIssues();
  assert.equal(issues.length, 0, 'snapshot-backed agent should not raise a health issue');

  const summary = page.summarizeWorkspaceHealth();
  assert.equal(summary.status, 'healthy');
});

test('referenced agent with no global definition and no snapshot is a missing error', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    name: 'testjdas',
    entry_agent_name: 'testjdas Manager',
    agents: ['testjdas Manager'],
    agent_instances: [{ name: 'testjdas Manager' }],
    shared_data: {}
  };
  page.agentIndex = new Map();
  page.workspaceAgentSnapshots = new Set(); // no snapshot available
  page.files = [];
  // No agentCatalogLoaded/filesLoaded here: this case only exercises
  // collectWorkspaceHealthIssues(), which doesn't read those flags.

  const issues = page.collectWorkspaceHealthIssues();
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'error');
  assert.equal(issues[0].title, 'Commander is missing');
});

test('on the Personal HQ the health cards call the slot the lead (PRD 767 FR18)', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    name: 'Personal HQ',
    designation: 'personal_hq',
    entry_agent_name: 'Atlas',
    agents: ['Atlas', 'Beta', 'Gamma'],
    agent_instances: [{ name: 'Atlas', entry_point: true }, { name: 'Beta' }, { name: 'Gamma' }],
    shared_data: {}
  };
  page.agentIndex = new Map([
    ['beta', { role: 'analyzer' }],
    ['gamma', { role: 'specialist' }]
  ]);
  page.workspaceAgentSnapshots = new Set(['beta', 'gamma']);
  page.files = [];

  const issues = page.collectWorkspaceHealthIssues();
  const missing = issues.find(issue => issue.action === 'entry_agent');
  assert.equal(missing.title, 'Lead is missing');
  assert.equal(missing.actionLabel, 'Create lead');
  assert.match(missing.description, /assigned as the workspace lead/);
  assert.equal(
    page.renderWorkspaceAgentRoleBadge('Atlas'),
    '<span class="workspace-detail-agent-role-badge">Lead</span>'
  );
  for (const issue of issues) {
    assert.doesNotMatch(JSON.stringify(issue), /Commander/, issue.title);
  }
  assert.deepEqual(page.entrySlotWords(), {
    name: 'lead',
    title: 'Lead',
    seedName: 'Workspace Lead',
    acting: 'an agent without the lead role'
  });

  page.workspace.designation = '';
  assert.equal(page.entrySlotWords().name, 'Commander');
});

test('3+ agents with no orchestrator role surfaces a non-blocking Commander nudge (FR23)', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    name: 'Trio',
    entry_agent_name: 'Alpha',
    agents: ['Alpha', 'Beta', 'Gamma'],
    agent_instances: [{ name: 'Alpha', entry_point: true }, { name: 'Beta' }, { name: 'Gamma' }],
    shared_data: {}
  };
  page.agentIndex = new Map([
    ['alpha', { role: 'researcher' }],
    ['beta', { role: 'analyzer' }],
    ['gamma', { role: 'specialist' }]
  ]);
  page.workspaceAgentSnapshots = new Set(['alpha', 'beta', 'gamma']);
  page.files = [];

  const issues = page.collectWorkspaceHealthIssues();
  const nudge = issues.find(issue => issue.title === 'This team has no dedicated Commander');
  assert.ok(nudge, 'expected the no-Commander nudge to be present');
  assert.equal(nudge.severity, 'warning', 'the nudge must never be an error (non-blocking)');
  assert.equal(nudge.action, 'assign_commander');
});

test('3+ agents with an orchestrator role has no Commander nudge', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    name: 'Trio',
    entry_agent_name: 'Alpha',
    agents: ['Alpha', 'Beta', 'Gamma'],
    agent_instances: [{ name: 'Alpha', entry_point: true }, { name: 'Beta' }, { name: 'Gamma' }],
    shared_data: {}
  };
  page.agentIndex = new Map([
    ['alpha', { role: 'orchestrator' }],
    ['beta', { role: 'analyzer' }],
    ['gamma', { role: 'specialist' }]
  ]);
  page.workspaceAgentSnapshots = new Set(['alpha', 'beta', 'gamma']);
  page.files = [];

  const issues = page.collectWorkspaceHealthIssues();
  const nudge = issues.find(issue => issue.title === 'This team has no dedicated Commander');
  assert.equal(nudge, undefined, 'a workspace with a Commander role should not get the nudge');
});

test('fewer than 3 agents never gets the no-Commander nudge', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    name: 'Duo',
    entry_agent_name: 'Alpha',
    agents: ['Alpha', 'Beta'],
    agent_instances: [{ name: 'Alpha', entry_point: true }, { name: 'Beta' }],
    shared_data: {}
  };
  page.agentIndex = new Map([
    ['alpha', { role: 'researcher' }],
    ['beta', { role: 'analyzer' }]
  ]);
  page.workspaceAgentSnapshots = new Set(['alpha', 'beta']);
  page.files = [];

  const issues = page.collectWorkspaceHealthIssues();
  const nudge = issues.find(issue => issue.title === 'This team has no dedicated Commander');
  assert.equal(nudge, undefined, 'below the 3-agent threshold, no nudge should appear');
});

test('workspace detail summary chip counts tasks with reference URLs', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const referenceChip = { hidden: true, textContent: '' };
  page.elements = { configReferenceChip: referenceChip };
  page.getWorkspaceMCPBindings = () => [];
  page.getWorkspaceSkillBindings = () => [];
  page.tasks = [
    { id: 'task-1', reference_url: 'https://example.com/one' },
    { id: 'task-2', reference_url: '   ' },
    { id: 'task-3', reference_url: 'https://example.com/two' }
  ];

  page.renderWorkspaceConfigSummary();

  assert.equal(referenceChip.hidden, false);
  assert.equal(referenceChip.textContent, 'Refs: 2');

  page.tasks = [{ id: 'task-4' }];
  page.renderWorkspaceConfigSummary();

  assert.equal(referenceChip.hidden, true);
  assert.equal(referenceChip.textContent, 'Refs: 0');
});

test('workspace detail empty project state offers template creation and folder linking', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = { kind: 'workspace' };

  const markup = page.getUnlinkedProjectEmptyStateMarkup();

  assert.match(markup, /showProjectTemplateModal/);
  assert.match(markup, /Create Project/);
  assert.match(markup, /showAddDirectoryModal/);
  assert.match(markup, /Link Folder/);
});

// Link folder: the picker's answer is passed back for the dialog to read, and a
// typed path is linked by its selection token alone.
async function withLinkFolderStubs(respond, run) {
  const previous = { fetch: global.fetch, setTimeout: global.setTimeout, toast: window.Toast };
  const calls = [];
  const toasts = [];
  const timers = [];
  global.fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method, body: JSON.parse(options.body || '{}') });
    return respond(url);
  };
  global.setTimeout = (fn, delay) => timers.push(delay);
  window.Toast = {
    info: message => toasts.push(['info', message]),
    success: message => toasts.push(['success', message]),
    error: message => toasts.push(['error', message])
  };
  const previousError = console.error;
  console.error = () => {};
  try {
    await run({ calls, toasts, timers });
  } finally {
    console.error = previousError;
    global.fetch = previous.fetch;
    global.setTimeout = previous.setTimeout;
    window.Toast = previous.toast;
  }
}

test('Link folder reports a switched-off dialog as an answer, not a failure', async () => {
  const off = {
    success: false,
    launched: false,
    reason: 'dialog_off',
    note: 'The folder dialog is switched off in this session. Paste a folder path instead.'
  };
  await withLinkFolderStubs(
    () => ({ ok: true, json: async () => off }),
    async ({ calls, toasts }) => {
      const page = new WorkspaceDetailPage('workspace-1');
      assert.deepEqual(await page.launchDirectoryPicker(), off);
      assert.deepEqual(calls, [
        { url: '/api/launch-folder-picker', method: 'POST', body: { workspace_id: 'workspace-1' } }
      ]);
      assert.deepEqual(toasts, []);
    }
  );

  await withLinkFolderStubs(
    () => ({ ok: true, json: async () => ({ success: true }) }),
    async ({ toasts, timers }) => {
      const page = new WorkspaceDetailPage('workspace-1');
      assert.deepEqual(await page.launchDirectoryPicker(), { success: true });
      assert.equal(toasts[0][0], 'info');
      assert.deepEqual(timers, [2000]);
    }
  );

  await withLinkFolderStubs(
    () => ({ ok: false, json: async () => ({ success: false, error: 'not found' }) }),
    async ({ toasts }) => {
      const page = new WorkspaceDetailPage('workspace-1');
      assert.equal(await page.launchDirectoryPicker(), null);
      assert.deepEqual(toasts, [['error', 'Failed to open folder picker']]);
    }
  );
});

test('a typed folder is linked by its selection token, never by a path', async () => {
  await withLinkFolderStubs(
    () => ({ ok: true, json: async () => ({ directory: { id: 'dir-1' } }) }),
    async ({ calls, toasts }) => {
      const page = new WorkspaceDetailPage('workspace 1');
      let reloads = 0;
      page.loadDirectories = async () => {
        reloads++;
      };
      await page.linkSelectedDirectory({
        path: '/Users/riley/Music/REAPER Projects',
        selectionToken: 'tok-1'
      });
      assert.deepEqual(calls, [
        {
          url: '/api/workspaces/workspace%201/directories',
          method: 'POST',
          body: { selection_token: 'tok-1' }
        }
      ]);
      assert.deepEqual(toasts, [['success', 'Folder linked']]);
      assert.equal(reloads, 1);
    }
  );

  await withLinkFolderStubs(
    () => ({
      ok: false,
      json: async () => ({ message: 'That folder selection expired. Paste the path again.' })
    }),
    async ({ toasts }) => {
      const page = new WorkspaceDetailPage('workspace-1');
      let reloads = 0;
      page.loadDirectories = async () => {
        reloads++;
      };
      await assert.rejects(page.linkSelectedDirectory({ selectionToken: 'gone' }), {
        message: 'That folder selection expired. Paste the path again.'
      });
      assert.deepEqual(toasts, []);
      assert.equal(reloads, 0);
    }
  );
});

test('workspace detail renders project_path fallback instead of unlinked empty state', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const list = { innerHTML: '' };
  page.elements = { directoriesList: list };
  page.workspace = { project_path: 'smoke-song' };
  page.directories = [];

  page.renderDirectories();

  assert.match(list.innerHTML, /smoke-song/);
  assert.match(list.innerHTML, /Project Folder/);
  assert.match(list.innerHTML, /Template project/);
  assert.doesNotMatch(list.innerHTML, /No project folder linked yet/);
});

test('workspace detail entity loaders refresh Command view after completion', async () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {};
  page.elements = {};
  page.renderSessions = () => {};
  page.renderNotes = () => {};
  page.renderDirectories = () => {};
  page.renderSchedules = () => {};
  page.refreshHomeAssistantQuickPrompts = () => {};
  page.updateCopyNotesButtonState = () => {};
  page.syncProjectActionState = () => {};
  page.renderWorkspaceMCPBindings = () => {};
  page.renderWorkspaceSkillBindings = () => {};
  page.renderAgentGroups = () => {};

  const originalFetch = global.fetch;
  const originalWindow = global.window;
  let refreshCount = 0;
  global.window = {
    ...originalWindow,
    workspaceCommand: {
      refresh() {
        refreshCount += 1;
      }
    }
  };
  global.fetch = async url => {
    const href = String(url);
    if (href.startsWith('/api/sessions')) {
      return { ok: true, json: async () => ({ sessions: [{ id: 's1' }] }) };
    }
    if (href.endsWith('/notes')) {
      return { ok: true, json: async () => ({ notes: [{ id: 'n1' }] }) };
    }
    if (href.startsWith('/api/orchestration/tasks')) {
      return {
        ok: true,
        json: async () => ({
          tasks: [{ id: 'sched-1', description: 'Scheduled', schedule: '* * * * *' }]
        })
      };
    }
    if (href.startsWith('/api/workspaces/')) {
      return {
        ok: true,
        json: async () => ({
          directory_references: [{ id: 'dir-1', name: 'Project', path: '/tmp/project' }],
          attachments: []
        })
      };
    }
    throw new Error(`unexpected fetch: ${href}`);
  };

  try {
    await page.loadSessions();
    await page.loadNotes();
    await page.loadDirectories();
    await page.loadSchedules();
    await page.loadFiles();
  } finally {
    global.fetch = originalFetch;
    global.window = originalWindow;
  }

  assert.equal(refreshCount, 5);
});

// The g6b demo linked a Home's fed folder and got a second building: the
// payload said on_map, the page's folder list dropped it.
test('a folder the map already draws as a workspace keeps on_map, so it is not drawn twice', async () => {
  const page = new WorkspaceDetailPage('home-1');
  page.workspace = {};
  page.elements = {};
  page.renderDirectories = () => {};
  page.syncProjectActionState = () => {};
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      directory_references: [
        { id: 'fed', name: 'Documents', path: '/music/Documents', access: 'read', on_map: true },
        { id: 'refs', name: 'Refs', path: '/music/Refs', access: 'write' }
      ],
      attachments: []
    })
  });
  try {
    await page.loadDirectories();
  } finally {
    global.fetch = originalFetch;
  }
  assert.deepEqual(
    page.directories.map(dir => [dir.id, dir.on_map]),
    [
      ['fed', true],
      ['refs', false]
    ]
  );
  assert.deepEqual(
    folderBuildings({ directories: page.directories, loaded: true }).shown.map(dir => dir.id),
    ['refs']
  );
});

test('workspace detail reusable identity and tag saves update workspace state', async () => {
  const page = new WorkspaceDetailPage('workspace-1', 'new-name');
  page.workspace = { id: 'workspace-1', name: 'Old Name', description: '', tags: ['old'] };
  page.elements = {};
  page.renderWorkspaceInfo = async () => {};
  page.renderWorkspaceTags = () => {};
  page.loadNotes = async () => {};

  const originalFetch = global.fetch;
  const originalWindow = global.window;
  const requests = [];
  global.window = {
    ...originalWindow,
    Toast: { success() {}, error() {} },
    OriTagInput: { clearTagPoolCache() {} },
    workspaceCommand: { refresh() {} }
  };
  global.fetch = async (url, options = {}) => {
    requests.push({ url: String(url), body: options.body || '' });
    if (String(url).endsWith('/rename')) {
      return {
        ok: true,
        json: async () => ({
          folder: { id: 'workspace-1', name: 'New Name', folder_slug: 'new-name' }
        })
      };
    }
    return {
      ok: true,
      json: async () => ({ folder: { id: 'workspace-1', tags: ['alpha', 'beta'] } })
    };
  };

  try {
    await page.saveWorkspaceIdentityField('name', 'New Name', { currentValue: 'Old Name' });
    const tags = await page.saveWorkspaceTagList(['Alpha', 'beta']);

    assert.equal(page.workspace.name, 'New Name');
    assert.deepEqual(tags, ['alpha', 'beta']);
    assert.deepEqual(page.workspace.tags, ['alpha', 'beta']);
    assert.match(requests[0].url, /\/api\/workspaces\/workspace-1\/rename$/);
    assert.match(requests[1].url, /\/api\/workspaces\/workspace-1$/);
    assert.match(requests[1].body, /"tags":\["alpha","beta"\]/);
  } finally {
    global.fetch = originalFetch;
    global.window = originalWindow;
  }
});

test('workspace detail rename navigates to the returned slug and preserves route state', async () => {
  const page = new WorkspaceDetailPage('workspace-uuid', 'old-name');
  page.workspace = { id: 'workspace-uuid', name: 'Old Name', folder_slug: 'old-name' };
  page.elements = {};
  page.renderWorkspaceInfo = async () => {};
  page.loadNotes = async () => {};

  const originalFetch = global.fetch;
  const originalWindow = global.window;
  const assigned = [];
  global.window = {
    ...originalWindow,
    location: {
      pathname: '/workspaces/old-name',
      search: '?panel=settings',
      hash: '#connections',
      assign: target => assigned.push(target)
    },
    Toast: { success() {}, error() {} },
    workspaceCommand: { refresh() {} }
  };
  global.fetch = async url => {
    assert.match(String(url), /\/api\/workspaces\/workspace-uuid\/rename$/);
    return {
      ok: true,
      json: async () => ({
        folder: { id: 'workspace-uuid', name: 'New Name', folder_slug: 'new-name' }
      })
    };
  };

  try {
    const result = await page.saveWorkspaceIdentityField('name', 'New Name', {
      currentValue: 'Old Name'
    });
    assert.equal(result.navigated, true);
    assert.equal(page.workspaceId, 'workspace-uuid');
    assert.equal(page.workspaceSlug, 'new-name');
    assert.deepEqual(assigned, ['/workspaces/new-name?panel=settings#connections']);
  } finally {
    global.fetch = originalFetch;
    global.window = originalWindow;
  }
});

test('workspace detail protects the managed project directory row', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const list = { innerHTML: '' };
  page.elements = { directoriesList: list };
  page.workspace = {
    project_path: 'song-x',
    primary_directory_id: 'dir-project',
    shared_data: { project_directory_id: 'dir-project' }
  };
  page.directories = [
    { id: 'dir-project', name: 'Song X', path: '/workspaces/song-x/song-x', source: 'reference' },
    { id: 'dir-root', name: 'song-x', path: '/workspaces/song-x', source: 'reference' }
  ];

  page.renderDirectories();

  assert.match(list.innerHTML, /Template project/);
  assert.match(list.innerHTML, /openDirectoryExplorer\('dir-project'/);
  assert.doesNotMatch(list.innerHTML, /promptRelinkDirectory\('dir-project'/);
  assert.doesNotMatch(list.innerHTML, /deleteDirectory\('dir-project'/);
  assert.match(list.innerHTML, /promptRelinkDirectory\('dir-root'/);
});

test('workspace detail disables create-project action for groups and existing projects', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const button = {
    disabled: false,
    title: '',
    attributes: {},
    setAttribute(name, value) {
      this.attributes[name] = value;
    }
  };
  page.elements = { createProjectBtn: button };

  page.workspace = { kind: 'workspace' };
  page.syncProjectActionState();
  assert.equal(button.disabled, false);

  page.workspace = { kind: 'workspace', project_path: 'song-x' };
  page.syncProjectActionState();
  assert.equal(button.disabled, true);
  assert.equal(button.attributes['aria-disabled'], 'true');
  assert.match(button.title, /already has a project/);

  page.workspace = { kind: 'group' };
  page.syncProjectActionState();
  assert.equal(button.disabled, true);
  assert.match(button.title, /Groups cannot hold projects/);
});

test('workspace detail renders reviewed reconnect for the lifecycle action name', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const appended = [];
  page.elements = {
    groupRequirementStatus: { hidden: true, dataset: {} },
    groupRequirementStatusTitle: { textContent: '' },
    groupRequirementStatusSummary: { textContent: '' },
    groupRequirementStatusActions: {
      replaceChildren() {
        appended.length = 0;
      },
      append(...nodes) {
        appended.push(...nodes);
      },
      appendChild(node) {
        appended.push(node);
      }
    }
  };
  page.workspace = {
    group_requirement_status: {
      state: 'group_requirement_unfulfilled',
      summary: 'Reconnect through review.',
      actions: ['open_guided_setup', 'reconnect_project']
    }
  };
  const previousDocument = global.document;
  global.document = {
    ...previousDocument,
    createTextNode(text) {
      return { textContent: text };
    },
    createElement(tag) {
      return {
        tag,
        className: '',
        textContent: '',
        addEventListener(name, listener) {
          this.listener = { name, listener };
        }
      };
    }
  };
  try {
    page.renderGroupRequirementStatus();
  } finally {
    global.document = previousDocument;
  }

  assert.equal(page.elements.groupRequirementStatus.hidden, false);
  const reconnect = appended.find(node => node.textContent === 'Review reconnect');
  assert.ok(reconnect);
  assert.equal(reconnect.listener.name, 'click');
});

test('workspace detail normalizes workspace tag drafts', () => {
  const page = new WorkspaceDetailPage('workspace-1');

  const result = page.normalizeWorkspaceTagList([' Music ', 'music', 'Client:Acme', '']);

  assert.deepEqual(result, { tags: ['music', 'client:acme'], error: '' });

  const overlong = page.normalizeWorkspaceTagList(['x'.repeat(65)]);
  assert.match(overlong.error, /64 character limit/);

  const tooMany = page.normalizeWorkspaceTagList(
    Array.from({ length: 21 }, (_, index) => `tag-${index}`)
  );
  assert.match(tooMany.error, /at most 20 tags/);
});

test('workspace detail renders escaped read-only workspace tags', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const container = { hidden: true };
  const list = { innerHTML: '' };
  page.elements = {
    workspaceTagsContainer: container,
    workspaceTagsList: list
  };
  page.workspace = { tags: ['music', '<script>', 'Client & Research'] };

  page.renderWorkspaceTags();

  assert.equal(container.hidden, false);
  assert.match(list.innerHTML, /title="music">music<\/span>/);
  assert.match(list.innerHTML, /title="&lt;script&gt;">&lt;script&gt;<\/span>/);
  assert.match(list.innerHTML, /title="Client &amp; Research">Client &amp; Research<\/span>/);
});

test('workspace detail aggregates agent group roles for roster cards', () => {
  const page = new WorkspaceDetailPage('workspace-1');

  assert.deepEqual(page.getAgentGroupRolePresentation({ roles: ['Lead', 'lead', '  '] }), {
    label: 'Lead',
    detail: 'Lead',
    roles: ['Lead']
  });

  assert.deepEqual(page.getAgentGroupRolePresentation({ roles: ['Researcher', 'Writer'] }), {
    label: 'Multiple roles',
    detail: 'Researcher, Writer',
    roles: ['Researcher', 'Writer']
  });

  assert.deepEqual(page.getAgentGroupRolePresentation({ roles: [] }), {
    label: 'Agent',
    detail: 'Agent',
    roles: []
  });
});

test('workspace detail carries agent instance roles into roster groups', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    agent_instances: [
      { name: 'Manager', role: 'Lead' },
      { name: 'Manager', role: 'Reviewer' },
      { name: 'Writer', role: 'Drafting' }
    ]
  };
  page.tasks = [];

  const groups = page.buildAgentGroups();
  const manager = groups.find(group => group.name === 'Manager');
  const writer = groups.find(group => group.name === 'Writer');

  assert.equal(manager.instanceCount, 2);
  assert.deepEqual(manager.roles, ['Lead', 'Reviewer']);
  assert.deepEqual(writer.roles, ['Drafting']);
});

test('workspace detail derives roster status from all assigned tasks and subtasks', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.tasks = [
    { id: 'parent-1', to: 'Manager', status: 'pending' },
    { id: 'subtask-1', parent_task_id: 'parent-1', to: 'Writer', status: 'waiting_for_choice' },
    { id: 'subtask-2', parent_task_id: 'parent-1', to: 'Researcher', status: 'in_progress' },
    { id: 'task-2', to: 'Writer', status: 'in_progress' }
  ];

  assert.equal(page.getAgentRosterStatus('Researcher').label, 'Working');
  assert.equal(page.getAgentRosterStatus('Writer').label, 'Working');

  page.tasks = [
    { id: 'parent-1', to: 'Manager', status: 'pending' },
    { id: 'subtask-1', parent_task_id: 'parent-1', to: 'Writer', status: 'waiting_for_choice' }
  ];

  assert.equal(page.getAgentRosterStatus('Writer').label, 'Needs input');
  assert.equal(page.getAgentRosterStatus('Manager').label, 'Idle');
});

// Default agents use the Workspace Map portrait; explicit appearances retain
// the app-wide identity renderer. Without either renderer, the page still has
// to produce readable initials rather than an empty box.
test('workspace detail falls back to initials when both portrait renderers are absent', () => {
  const page = new WorkspaceDetailPage('workspace-1');

  const first = page.getAgentAvatarPresentation('Trip Planning Manager');
  const other = page.getAgentAvatarPresentation('Trip Planning Writer');

  assert.equal(first.initials, 'TM');
  assert.equal(other.initials, 'TW');
  assert.equal(first.markup('any-class'), '');
  assert.match(page.renderAgentAvatarHTML(first), /workspace-detail-agent-avatar is-initials/);
  assert.match(page.renderAgentAvatarHTML(first), />TM</);
});

test('workspace detail renders generated agents through the Workspace Map portrait', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    entry_agent_name: 'Trip Planning Manager',
    agents: ['Trip Planning Manager']
  };
  page.agentIndex = new Map([
    [
      'trip planning manager',
      {
        name: 'Trip Planning Manager',
        source: 'user',
        role: 'orchestrator',
        appearance: { mode: 'generated', generated: {} }
      }
    ]
  ]);
  const seen = [];
  globalThis.window.OriWorkspaceAgentPortrait = {
    markup(name, options) {
      seen.push({ name, options });
      return `<span class="ws-map-av ${options.className}" data-keeper="${options.isKeeper}"></span>`;
    }
  };
  globalThis.window.AgentAvatar = {
    markup() {
      throw new Error('generated workspace agents must not use AgentAvatar');
    }
  };

  try {
    const avatar = page.getAgentAvatarPresentation('Trip Planning Manager');
    const html = page.renderAgentAvatarHTML(avatar);

    assert.equal(avatar.kind, 'workspace-generated');
    assert.deepEqual(seen, [
      {
        name: 'Trip Planning Manager',
        options: { className: 'workspace-detail-agent-avatar', isKeeper: true }
      }
    ]);
    assert.match(html, /class="ws-map-av workspace-detail-agent-avatar"/);
    assert.match(html, /data-keeper="true"/);
  } finally {
    delete globalThis.window.OriWorkspaceAgentPortrait;
    delete globalThis.window.AgentAvatar;
  }
});

test('group-map opt-in uses the shared avatar for generated and default appearances', () => {
  const page = new WorkspaceDetailPage('group-1');
  const seen = [];
  globalThis.window.OriWorkspaceAgentPortrait = {
    markup() {
      throw new Error('group map must not replace the saved identity with a resident');
    }
  };
  globalThis.window.AgentAvatar = {
    markup(input, options) {
      seen.push({ input, options });
      return '<span data-shared="1"></span>';
    }
  };
  try {
    for (const appearance of [{ mode: 'generated', generated: { color: '#123456' } }, null]) {
      page.agentIndex = new Map([
        ['portfolio manager', { name: 'Portfolio Manager', source: 'user', appearance }]
      ]);
      const avatar = page.getAgentAvatarPresentation('Portfolio Manager', { useAgentAvatar: true });
      assert.equal(avatar.kind, 'agent-generated');
      assert.match(avatar.markup('map-face'), /data-shared="1"/);
      assert.equal(seen.at(-1).input.appearance, appearance);
      assert.equal(seen.at(-1).input.name, 'Portfolio Manager');
      assert.equal(seen.at(-1).options.className, 'map-face');
    }
    delete globalThis.window.AgentAvatar;
    const fallback = page.getAgentAvatarPresentation('Portfolio Manager', { useAgentAvatar: true });
    assert.equal(fallback.kind, 'initials');
    assert.equal(fallback.initials, 'PM');
    assert.equal(fallback.markup('map-face'), '');
  } finally {
    delete globalThis.window.OriWorkspaceAgentPortrait;
    delete globalThis.window.AgentAvatar;
  }
});

test('group-map opt-in keeps chosen characters and workspace-scoped uploads authoritative', () => {
  const page = new WorkspaceDetailPage('group-1');
  const seen = [];
  const character = { id: 'project-coordinator' };
  globalThis.window.AgentAvatar = {
    markup: (input, options) => {
      seen.push({ input, options });
      return '<span></span>';
    }
  };
  globalThis.window.CharacterCatalog = { get: id => (id === character.id ? character : null) };
  page.agentIndex = new Map([['portfolio manager', { appearance: { mode: 'generated' } }]]);
  try {
    const chosen = { mode: 'character', character: { catalog_id: character.id } };
    page.workspaceAgentProfiles = new Map([
      ['portfolio manager', { appearance: chosen, characterId: character.id }]
    ]);
    page
      .getAgentAvatarPresentation('Portfolio Manager', { useAgentAvatar: true })
      .markup('map-face');
    assert.equal(seen.at(-1).input.appearance, chosen);
    assert.equal(seen.at(-1).input.character, character);
    const upload = { mode: 'uploaded', uploaded: { image: 'local.png' } };
    page.workspaceAgentProfiles.set('portfolio manager', {
      appearance: upload,
      appearanceWorkspaceId: 'group-1'
    });
    page
      .getAgentAvatarPresentation('Portfolio Manager', { useAgentAvatar: true })
      .markup('map-face');
    assert.equal(seen.at(-1).input.appearance, upload);
    assert.equal(seen.at(-1).options.workspaceId, 'group-1');
  } finally {
    delete globalThis.window.AgentAvatar;
    delete globalThis.window.CharacterCatalog;
  }
});

test('workspace detail preserves explicit character appearances through AgentAvatar', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const seen = [];
  globalThis.window.OriWorkspaceAgentPortrait = {
    markup() {
      throw new Error('an explicit character must not use the generated map portrait');
    }
  };
  globalThis.window.AgentAvatar = {
    markup(input, options) {
      seen.push({ input, options });
      return `<span class="${options.className}" data-shared="1"></span>`;
    }
  };
  globalThis.window.CharacterCatalog = {
    get: id => (id === 'research-archivist' ? { id, name: 'Research Archivist' } : null)
  };
  const appearance = {
    mode: 'character',
    generated: {},
    character: { catalog_id: 'research-archivist', catalog_version: 1 }
  };
  page.agentIndex = new Map([
    [
      'trip planning manager',
      {
        name: 'Trip Planning Manager',
        source: 'user',
        role: 'orchestrator',
        characterId: 'research-archivist',
        appearance
      }
    ]
  ]);

  try {
    const avatar = page.getAgentAvatarPresentation('Trip Planning Manager');
    const html = page.renderAgentAvatarHTML(avatar);

    assert.equal(seen.length, 1);
    // The chosen character is what reaches the renderer, not just the name.
    assert.equal(seen[0].input.character.id, 'research-archivist');
    // The canonical object is handed over whole, so this page cannot form its
    // own opinion about which source wins (FR-80/FR-89).
    assert.deepEqual(seen[0].input.appearance, appearance);
    assert.match(html, /data-shared="1"/);
    // Geometry stays the page's own.
    assert.match(html, /workspace-detail-agent-avatar/);
  } finally {
    delete globalThis.window.OriWorkspaceAgentPortrait;
    delete globalThis.window.AgentAvatar;
    delete globalThis.window.CharacterCatalog;
  }
});

test('workspace detail forwards scoped upload identity instead of the same-named global profile', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  const seen = [];
  globalThis.window.AgentAvatar = {
    markup(input, options) {
      seen.push({ input, options });
      return '<span></span>';
    }
  };
  page.agentIndex = new Map([
    [
      'guide',
      { name: 'Guide', appearance: { mode: 'uploaded', uploaded: { image: 'global.png' } } }
    ]
  ]);
  page.workspaceAgentProfiles = new Map([
    [
      'guide',
      {
        name: 'Guide',
        appearanceWorkspaceId: 'workspace-1',
        appearance: { mode: 'uploaded', uploaded: { image: 'local.png' } }
      }
    ]
  ]);
  try {
    page.getAgentAvatarPresentation('Guide').markup('local-portrait');
    assert.equal(seen[0].input.appearance.uploaded.image, 'local.png');
    assert.equal(seen[0].options.workspaceId, 'workspace-1');
    assert.equal(seen[0].input.name, 'Guide');
  } finally {
    delete globalThis.window.AgentAvatar;
  }
});

test('workspace detail skill summary uses workspace-effective skills', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.getEffectiveWorkspaceSkillNamesForAgent = () => [
    'workspace-planning',
    'browser:control-in-app-browser',
    'pdf:pdf',
    'documents:documents'
  ];

  const summary = page.getAgentSkillSummary('Manager');
  const markup = page.renderAgentSkillSummary('Manager');

  assert.equal(summary.count, 4);
  assert.deepEqual(summary.visible, [
    'workspace-planning',
    'browser:control-in-app-browser',
    'pdf:pdf'
  ]);
  assert.equal(summary.overflow, 1);
  assert.match(markup, /workspace-planning/);
  assert.match(markup, /\+1/);
  assert.doesNotMatch(markup, /Browser<\/span>/);
});

test('workspace detail links catalog-backed agents to the global detail page', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.workspace = {
    entry_agent_name: 'Catalog Manager',
    agent_instances: [{ name: 'Catalog Manager', role: 'Coordinator', entry_point: true }]
  };
  page.agentIndex = new Map([['catalog manager', { name: 'Catalog Manager' }]]);
  page.workspaceAgentSnapshots = new Set();

  const target = page.getAgentDetailTarget('Catalog Manager');
  const markup = page.renderAgentIdentityLink(
    { name: 'Catalog Manager' },
    page.getAgentAvatarPresentation('Catalog Manager'),
    { label: 'Coordinator' },
    'summary-catalog'
  );

  assert.equal(target.kind, 'global');
  assert.equal(target.interactive, true);
  assert.equal(target.href, '/agents/Catalog%20Manager');
  assert.match(markup, /href="\/agents\/Catalog%20Manager"/);
  assert.match(markup, /data-agent-detail-kind="global"/);
});

test('workspace detail links snapshot-backed local agents to their workspace-scoped page', () => {
  const page = new WorkspaceDetailPage('workspace-uuid', 'marketing-site');
  page.workspace = {
    entry_agent_name: 'Local Manager',
    agent_instances: [{ name: 'Local Manager', role: 'Coordinator', entry_point: true }]
  };
  page.agentIndex = new Map();
  page.workspaceAgentSnapshots = new Set(['local manager']);

  const target = page.getAgentDetailTarget('Local Manager');
  const markup = page.renderAgentIdentityLink(
    { name: 'Local Manager' },
    page.getAgentAvatarPresentation('Local Manager'),
    { label: 'Coordinator' },
    'summary-local'
  );

  // Workspace-local agents are NOT in the global agent store, so /agents/<name>
  // would 404. They get a workspace-scoped detail page instead.
  assert.equal(target.kind, 'workspace-local');
  assert.equal(target.interactive, true);
  assert.equal(target.href, '/workspaces/marketing-site/agents/Local%20Manager');
  assert.match(markup, /data-agent-detail-kind="workspace-local"/);
  assert.match(markup, /href="\/workspaces\/marketing-site\/agents\/Local%20Manager"/);
  assert.doesNotMatch(markup, /href="\/agents\/Local%20Manager"/);
  assert.doesNotMatch(markup, /is-static/);
});

test('workspace detail routes missing entry agents to workspace recovery', () => {
  const page = new WorkspaceDetailPage('workspace-uuid', 'marketing-site');
  page.workspace = {
    entry_agent_name: 'Missing Manager',
    agent_instances: [{ name: 'Missing Manager', role: 'Coordinator', entry_point: true }]
  };
  page.agentIndex = new Map();
  page.workspaceAgentSnapshots = new Set();

  const target = page.getAgentDetailTarget('Missing Manager');
  const frontMarkup = page.renderAgentIdentityLink(
    { name: 'Missing Manager' },
    page.getAgentAvatarPresentation('Missing Manager'),
    { label: 'Coordinator' },
    'summary-missing'
  );
  const backMarkup = page.renderAgentDetailLink(
    'Missing Manager',
    encodeURIComponent('Missing Manager')
  );

  assert.equal(target.kind, 'missing-entry');
  assert.equal(target.interactive, true);
  assert.equal(target.href, '/workspaces/marketing-site?addAgent=1&seedAgentName=Missing+Manager');
  assert.match(
    frontMarkup,
    /href="\/workspaces\/marketing-site\?addAgent=1&amp;seedAgentName=Missing\+Manager"/
  );
  assert.match(
    backMarkup,
    /href="\/workspaces\/marketing-site\?addAgent=1&amp;seedAgentName=Missing\+Manager"/
  );
  assert.doesNotMatch(frontMarkup, /\/agents\/Missing%20Manager/);
  assert.doesNotMatch(backMarkup, /\/agents\/Missing%20Manager/);
});

test('buildAgentPromptPreview collapses whitespace and truncates long prompts', () => {
  const page = new WorkspaceDetailPage('workspace-1');

  assert.equal(
    page.buildAgentPromptPreview({ effective_prompt: 'You are\n  a  helpful\tagent.' }),
    'You are a helpful agent.'
  );
  assert.equal(
    page.buildAgentPromptPreview({ base_system_prompt: '', effective_prompt: '' }),
    'No system prompt set for this agent.'
  );

  const long = 'x'.repeat(400);
  const preview = page.buildAgentPromptPreview({ effective_prompt: long });
  assert.ok(preview.length <= 161, `preview should be capped, got ${preview.length}`);
  assert.ok(preview.endsWith('…'), 'truncated preview should end with an ellipsis');

  // Falls back to the base prompt when no composed prompt is present.
  assert.equal(
    page.buildAgentPromptPreview({ base_system_prompt: 'Base only.', effective_prompt: '' }),
    'Base only.'
  );
});

test('workspace detail agent back face does not render agent level copy', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.getEffectiveWorkspaceSkillNamesForAgent = () => ['workspace-planning'];
  page.getEffectiveWorkspaceMCPServerNames = () => ['filesystem'];
  page.workspace = { entry_agent_name: 'Manager' };

  const markup = page.renderAgentBackFace(
    { key: 'manager', name: 'Manager', instanceCount: 1, isWorkspaceAgent: true, roles: ['Lead'] },
    '1 task',
    'Manager'
  );

  assert.doesNotMatch(markup, /Agent Lvl/);
  assert.doesNotMatch(markup, /Lv /);
  assert.match(markup, /Status/);
  assert.match(markup, /Role/);
  assert.match(markup, /Lead/);
});

test('workspace-local agent profile resolves its model and renders an editable badge', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  // A same-named saved agent can differ from the workspace's attached
  // snapshot. The snapshot is what this workspace executes and must win.
  page.agentIndex = new Map([
    [
      'reaperdaw manager',
      {
        name: 'ReaperDAW Manager',
        type: 'orchestration',
        model: 'global-model',
        provider: 'openai',
        source: 'user'
      }
    ]
  ]);
  page.workspaceAgentProfiles = new Map([
    [
      'reaperdaw manager',
      {
        name: 'ReaperDAW Manager',
        type: 'orchestration',
        model: 'google/gemma-4-e4b',
        provider: 'lmstudio',
        source: 'workspace'
      }
    ]
  ]);

  const profile = page.getAgentProfile('ReaperDAW Manager');
  assert.ok(profile, 'profile resolves from the workspace-local map');
  assert.equal(profile.model, 'google/gemma-4-e4b');
  assert.notEqual(profile.model, 'global-model');
  assert.equal(profile.source, 'workspace');

  const presentation = page.getAgentModelPresentation(profile);
  assert.equal(presentation.empty, false, 'model is set, must not show "Model not set"');
  assert.match(presentation.label, /gemma-4-e4b/);

  assert.equal(page.agentAllowsModelEditing(profile), true);

  const badge = page.renderAgentModelPowerBadge(
    'ReaperDAW Manager',
    profile,
    encodeURIComponent('ReaperDAW Manager')
  );
  assert.match(badge, /<button/);
  assert.match(badge, /openAgentModelModal/);
  assert.doesNotMatch(badge, /Model not set/);
});

test('workspace and global model pickers both list every model', () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.providerCatalog = [
    {
      name: 'claude',
      display_name: 'Claude',
      models: [
        { value: 'claude-opus-4', label: 'Opus' },
        { value: 'claude-haiku', label: 'Haiku' }
      ]
    },
    {
      name: 'lmstudio',
      display_name: 'LM Studio',
      models: [{ value: 'google/gemma-4-e4b', label: 'Gemma' }]
    },
    {
      name: 'codex',
      display_name: 'OpenAI Codex (CLI)',
      models: [
        { value: 'gpt-5.3-codex', label: 'gpt-5.3-codex' },
        { value: 'gpt-5.3-codex', label: 'gpt-5.3-codex' }
      ]
    }
  ];

  const makeEl = tag => ({
    tagName: tag,
    children: [],
    attributes: {},
    _text: '',
    label: '',
    value: '',
    selected: false,
    disabled: false,
    set innerHTML(v) {
      if (v === '') this.children = [];
      this._html = v;
    },
    get innerHTML() {
      return this._html || '';
    },
    set textContent(v) {
      this._text = String(v || '');
    },
    get textContent() {
      return this._text;
    },
    setAttribute(k, v) {
      this.attributes[k] = v;
    },
    getAttribute(k) {
      return this.attributes[k];
    },
    appendChild(c) {
      this.children.push(c);
      return c;
    }
  });

  const origCreate = global.document.createElement;
  global.document.createElement = tag => makeEl(tag);
  try {
    const select = makeEl('select');
    page.elements = { agentModelSelect: select, agentModelSubmitBtn: makeEl('button') };
    const values = () => select.children.flatMap(g => g.children.map(o => o.value));

    const everyModel = ['claude-opus-4', 'claude-haiku', 'google/gemma-4-e4b', 'gpt-5.3-codex'];

    // Workspace-local: every model from every provider, each listed once.
    page.activeAgentModelEdit = {
      currentModel: '',
      currentProvider: '',
      isWorkspaceAgent: true
    };
    page.populateAgentModelSelect();
    assert.deepEqual(values(), everyModel, 'workspace-local lists every unique model');

    // Global: the same list; there is no agent type to filter by.
    page.activeAgentModelEdit = {
      currentModel: '',
      currentProvider: '',
      isWorkspaceAgent: false
    };
    page.populateAgentModelSelect();
    assert.deepEqual(values(), everyModel, 'global picker lists every unique model');

    // A capability repair can narrow an otherwise freely editable workspace
    // agent to providers that satisfy that capability. The incompatible current
    // model remains visible in the summary, but is not offered as a valid save.
    page.activeAgentModelEdit = {
      currentModel: 'google/gemma-4-e4b',
      currentProvider: 'lmstudio',
      isWorkspaceAgent: true,
      allowedProviders: ['codex']
    };
    page.populateAgentModelSelect();
    assert.deepEqual(values(), ['gpt-5.3-codex']);
  } finally {
    global.document.createElement = origCreate;
  }
});

test('workspace-local model save posts to the workspace-scoped endpoint', async () => {
  const page = new WorkspaceDetailPage('workspace-1');
  page.activeAgentModelEdit = {
    agentName: 'ReaperDAW Manager',
    isWorkspaceAgent: true,
    workspaceId: 'ws-1',
    currentModel: '',
    currentProvider: ''
  };
  page.elements = {
    agentModelSelect: {
      value: 'claude-opus-4',
      selectedOptions: [{ getAttribute: () => 'claude' }]
    },
    agentModelSubmitBtn: { disabled: false, textContent: '' },
    agentModelModal: null
  };
  page.loadWorkspaceAgentSnapshots = async () => {};
  page.renderAgentGroups = () => {};

  let captured = null;
  const origFetch = global.fetch;
  global.fetch = async (url, opts) => {
    captured = { url, opts };
    return { ok: true, text: async () => '' };
  };
  try {
    await page.submitAgentModelChange();
  } finally {
    global.fetch = origFetch;
  }

  assert.ok(captured, 'fetch was called');
  assert.equal(captured.url, '/api/workspaces/ws-1/agents/ReaperDAW%20Manager');
  assert.equal(captured.opts.method, 'PATCH');
  const body = JSON.parse(captured.opts.body);
  assert.equal(body.model, 'claude-opus-4');
  assert.equal(body.llm_provider, 'claude');
});

function withGiveWork(run) {
  const calls = [];
  const original = global.window.OriGiveWork;
  global.window.OriGiveWork = { open: options => calls.push(options) };
  try {
    run(calls);
  } finally {
    global.window.OriGiveWork = original;
  }
}

test('showAddTaskModalForAgent opens Give work with the chosen agent', () => {
  const page = new WorkspaceDetailPage('ws-7');
  page.workspace = { name: 'Studio', agents: ['Atlas Prime', 'Ada'] };
  withGiveWork(calls => {
    page.showAddTaskModalForAgent(encodeURIComponent('Atlas Prime'));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].workspaceId, 'ws-7');
    assert.equal(calls[0].workspaceName, 'Studio');
    assert.equal(calls[0].assignee, 'Atlas Prime');
    assert.deepEqual(calls[0].agents, ['Atlas Prime', 'Ada']);
  });
});

test('showAddTaskModalForAgent with no agent opens Give work with nobody chosen', () => {
  const page = new WorkspaceDetailPage('ws-7');
  withGiveWork(calls => {
    page.showAddTaskModalForAgent('');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].assignee, '');
  });
});

test('setAgentWorkspaceCapabilityEnabled merges the agent into the binding access set', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = {
    agent_instances: [
      { id: 'inst-A', name: 'Atlas' },
      { id: 'inst-B', name: 'Bolt' }
    ]
  };
  const persisted = [];
  page.skillsManager.getWorkspaceSkillAgentAccessSelections = () => [
    { id: 'inst-A', checked: false },
    { id: 'inst-B', checked: true }
  ];
  page.skillsManager.persistWorkspaceSkillAgentAccess = async (bindingId, ids) => {
    persisted.push([bindingId, ids]);
  };
  page.loadWorkspace = async () => {};

  const ok = await page.setAgentWorkspaceCapabilityEnabled('skill', 'Atlas', 'sk-1', true);

  assert.equal(ok, true);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0][0], 'sk-1');
  assert.deepEqual([...persisted[0][1]].sort(), ['inst-A', 'inst-B']);
});

test('agent Toolbox lists only assigned capabilities and offers removed workspace bindings again', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = {
    agent_instances: [
      { id: 'inst-A', name: 'Atlas' },
      { id: 'inst-B', name: 'Bolt' }
    ],
    skill_bindings: [
      { id: 'skill-planner', skill_name: 'planner', enabled: true },
      { id: 'skill-writer', skill_name: 'writer', enabled: true }
    ],
    agent_skill_access: [
      { agent_instance_id: 'inst-A', enabled_binding_ids: ['skill-planner'] },
      { agent_instance_id: 'inst-B', enabled_binding_ids: ['skill-writer'] }
    ],
    mcp_bindings: [
      { id: 'mcp-notes', server_name: 'notes', enabled: true },
      { id: 'mcp-calendar', server_name: 'calendar', enabled: true }
    ],
    agent_mcp_access: [
      { agent_instance_id: 'inst-A', enabled_binding_ids: ['mcp-notes'] },
      { agent_instance_id: 'inst-B', enabled_binding_ids: ['mcp-calendar'] }
    ],
    directory_references: [{ path: '/approved/project' }]
  };
  page.skillsManager.loadAvailableSkills = async () => [
    { name: 'planner' },
    { name: 'writer' },
    { name: 'reviewer' }
  ];
  page.mcpManager.loadAvailableMCPServers = async () => [
    { name: 'notes' },
    { name: 'calendar' },
    { name: 'weather' }
  ];

  assert.deepEqual(
    page.getAgentWorkspaceSkillLoadout('Atlas').map(item => item.name),
    ['planner']
  );
  assert.deepEqual(
    page.getAgentWorkspaceMCPLoadout('Atlas').map(item => item.name),
    ['notes', 'filesystem'],
    'the locked workspace-native capability remains visible'
  );
  assert.deepEqual(await page.listAgentLoadoutAdditions('skill', 'Atlas'), ['reviewer', 'writer']);
  assert.deepEqual(await page.listAgentLoadoutAdditions('mcp', 'Atlas'), ['calendar', 'weather']);

  page.workspace.agent_skill_access[0].enabled_binding_ids = [];
  assert.deepEqual(page.getAgentWorkspaceSkillLoadout('Atlas'), []);
  assert.deepEqual(await page.listAgentLoadoutAdditions('skill', 'Atlas'), [
    'planner',
    'reviewer',
    'writer'
  ]);
});

test('setAgentWorkspaceCapabilityEnabled removes the agent when disabling', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = {
    agent_instances: [
      { id: 'inst-A', name: 'Atlas' },
      { id: 'inst-B', name: 'Bolt' }
    ]
  };
  const persisted = [];
  page.mcpManager.getWorkspaceMCPAgentAccessSelections = () => [
    { id: 'inst-A', checked: true },
    { id: 'inst-B', checked: true }
  ];
  page.mcpManager.persistWorkspaceMCPAgentAccess = async (bindingId, ids) => {
    persisted.push([bindingId, ids]);
  };
  page.loadWorkspace = async () => {};

  await page.setAgentWorkspaceCapabilityEnabled('mcp', 'Atlas', 'mcp-1', false);

  assert.deepEqual(persisted[0][1], ['inst-B']);
});

test('addAgentWorkspaceCapability creates a workspace MCP binding then enables it for the agent', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = { agent_instances: [{ id: 'inst-A', name: 'Atlas' }] };
  page.mcpManager.getWorkspaceMCPBindings = () => [];
  page.loadWorkspace = async () => {};
  const enableCalls = [];
  page.setAgentWorkspaceCapabilityEnabled = async (...a) => {
    enableCalls.push(a);
    return true;
  };
  const fetchCalls = [];
  const origFetch = global.fetch;
  global.fetch = async (url, opts) => {
    fetchCalls.push([url, opts]);
    return { ok: true, json: async () => ({ binding: { id: 'b1' } }), text: async () => '' };
  };
  try {
    const ok = await page.addAgentWorkspaceCapability('mcp', 'Atlas', 'weather');
    assert.equal(ok, true);
  } finally {
    global.fetch = origFetch;
  }

  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0][0], /\/api\/workspaces\/ws-1\/mcp-bindings$/);
  assert.equal(fetchCalls[0][1].method, 'POST');
  assert.deepEqual(JSON.parse(fetchCalls[0][1].body), { server_name: 'weather', enabled: true });
  assert.deepEqual(enableCalls, [['mcp', 'Atlas', 'b1', true]]);
});

test('addAgentWorkspaceCapability reuses an existing enabled binding without a POST', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = { agent_instances: [{ id: 'inst-A', name: 'Atlas' }] };
  page.skillsManager.getWorkspaceSkillBindings = () => [
    { id: 'sk-existing', skillName: 'planner', enabled: true }
  ];
  const enableCalls = [];
  page.setAgentWorkspaceCapabilityEnabled = async (...a) => {
    enableCalls.push(a);
    return true;
  };
  const origFetch = global.fetch;
  let fetched = false;
  global.fetch = async () => {
    fetched = true;
    return { ok: true, json: async () => ({}), text: async () => '' };
  };
  try {
    await page.addAgentWorkspaceCapability('skill', 'Atlas', 'planner');
  } finally {
    global.fetch = origFetch;
  }

  assert.equal(fetched, false, 'no binding is created when one already exists enabled');
  assert.deepEqual(enableCalls, [['skill', 'Atlas', 'sk-existing', true]]);
});

test('skill detail facade encodes agent and name, caches successes, and keeps failures retryable', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  const originalFetch = global.fetch;
  const calls = [];
  let failFirst = true;
  global.fetch = async url => {
    calls.push(url);
    if (url.includes('retry-skill') && failFirst) {
      failFirst = false;
      return { ok: false, status: 503, text: async () => 'catalog unavailable' };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        name: url.includes('retry-skill') ? 'retry-skill' : 'review:planner',
        prompt: 'Complete prompt',
        allowed_tools: ['read_file']
      }),
      text: async () => ''
    };
  };
  try {
    const first = await page.loadWorkspaceSkillDetails('Atlas Prime', 'review:planner');
    const cached = await page.loadWorkspaceSkillDetails('Atlas Prime', 'review:planner');
    assert.equal(first.prompt, 'Complete prompt');
    assert.equal(cached, first);
    assert.equal(calls[0], '/api/skills/review%3Aplanner?agent=Atlas%20Prime');
    assert.equal(calls.length, 1, 'a successful detail response is session-cached');

    await assert.rejects(
      page.loadWorkspaceSkillDetails('Atlas Prime', 'retry-skill'),
      /catalog unavailable/
    );
    const retried = await page.loadWorkspaceSkillDetails('Atlas Prime', 'retry-skill');
    assert.equal(retried.name, 'retry-skill');
    assert.equal(calls.filter(url => url.includes('retry-skill')).length, 2);

    await page.loadWorkspaceSkillDetails('Bolt', 'review:planner');
    assert.equal(calls.length, 4, 'an identical skill name is cached separately per agent');
  } finally {
    global.fetch = originalFetch;
  }
});

test('MCP detail facade is passive by default and refreshes its cache only on explicit start', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = {
    mcp_bindings: [
      {
        id: 'mcp-notes',
        server_name: 'notes server',
        alias: 'team_notes',
        enabled: true,
        scope: { notebook: 'team' }
      }
    ],
    directory_references: []
  };
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async url => {
    calls.push(url);
    const started = url.endsWith('?start=true');
    return {
      ok: true,
      status: 200,
      json: async () => ({
        server: 'notes server',
        status: started ? 'running' : 'stopped',
        env_keys: ['NOTES_TOKEN'],
        tools: started ? [{ name: 'create_note', inputSchema: {} }] : []
      }),
      text: async () => ''
    };
  };
  try {
    const passive = await page.loadWorkspaceMCPDetails('mcp-notes', 'notes server');
    const cached = await page.loadWorkspaceMCPDetails('mcp-notes', 'notes server');
    assert.equal(passive.status, 'stopped');
    assert.equal(cached.status, 'stopped');
    assert.deepEqual(passive.workspace_binding.scope, { notebook: 'team' });
    assert.deepEqual(calls, ['/api/mcp/servers/notes%20server/details']);

    const addPreview = await page.loadWorkspaceMCPDetails('', 'notes server');
    assert.equal(addPreview.workspace_binding.id, 'mcp-notes');
    assert.equal(calls.length, 1, 'name-only Add previews reuse the passive detail cache');

    const started = await page.loadWorkspaceMCPDetails('mcp-notes', 'notes server', {
      start: true
    });
    assert.equal(started.status, 'running');
    assert.equal(started.tools.length, 1);
    assert.equal(calls[1], '/api/mcp/servers/notes%20server/details?start=true');

    const refreshedCache = await page.loadWorkspaceMCPDetails('mcp-notes', 'notes server');
    assert.equal(refreshedCache.status, 'running');
    assert.equal(calls.length, 2);
  } finally {
    global.fetch = originalFetch;
  }
});

test('synthesized filesystem details stay local, locked, and carry approved roots', async () => {
  const page = new WorkspaceDetailPage('ws-1');
  page.workspace = {
    mcp_bindings: [],
    directory_references: [{ path: '/approved/project' }, { path: '/approved/reference' }]
  };
  const originalFetch = global.fetch;
  let fetched = false;
  global.fetch = async () => {
    fetched = true;
    throw new Error('synthesized bindings must not use the global endpoint');
  };
  try {
    const loadout = page.getAgentWorkspaceMCPLoadout('Atlas');
    assert.equal(loadout.length, 1);
    assert.equal(loadout[0].source, 'synthesized');
    assert.deepEqual(loadout[0].scope.roots, ['/approved/project', '/approved/reference']);

    const detail = await page.loadWorkspaceMCPDetails('workspace-filesystem', 'filesystem');
    assert.equal(detail.synthesized, true);
    assert.equal(detail.workspace_binding.locked, true);
    assert.deepEqual(detail.workspace_binding.scope.roots, [
      '/approved/project',
      '/approved/reference'
    ]);
    assert.equal(fetched, false);
  } finally {
    global.fetch = originalFetch;
  }
});

function makeClassList(initial = []) {
  const classes = new Set(initial);
  return {
    add: name => classes.add(name),
    remove: name => classes.delete(name),
    contains: name => classes.has(name),
    toggle: (name, force) => {
      if (force === true) classes.add(name);
      else if (force === false) classes.delete(name);
      else if (classes.has(name)) classes.delete(name);
      else classes.add(name);
    }
  };
}

function makeConfigCardPage() {
  const page = new WorkspaceDetailPage('workspace-1');
  page.elements = {
    configPanel: { classList: makeClassList(['is-collapsed']) },
    configContent: { hidden: true },
    configToggleBtn: {
      attrs: {},
      setAttribute(name, value) {
        this.attrs[name] = value;
      }
    },
    configToggleLabel: { textContent: 'Show Configuration' }
  };
  page.tasks = [];
  return page;
}

// Changing any settings field re-renders the config summary, which used to
// collapse the configuration card unconditionally. On the Details page that
// slams the card shut mid-edit. Inside the Command view's Manager Settings
// modal it is worse: the card IS the modal body and its own header/toggle is
// hidden there, so collapsing left an empty box with no control to reopen it —
// reported as "when I try to enable structured planning nothing loads up".
test('changing a settings field leaves an expanded configuration card open', () => {
  const page = makeConfigCardPage();

  // What the Manager Settings modal does when it mounts the card.
  page.setWorkspaceConfigExpanded(true);
  assert.equal(page.elements.configContent.hidden, false, 'setup: card should start open');

  page.renderWorkspaceConfigSummary();

  assert.equal(
    page.elements.configContent.hidden,
    false,
    'a settings render collapsed the card out from under the user'
  );
  assert.equal(page.elements.configPanel.classList.contains('is-collapsed'), false);
  assert.equal(page.elements.configToggleLabel.textContent, 'Hide Configuration');
});

// The other half: a render must not force the card OPEN either. It ships
// collapsed from the template and stays that way until the user asks for it.
test('a settings render leaves a collapsed configuration card collapsed', () => {
  const page = makeConfigCardPage();

  page.renderWorkspaceConfigSummary();

  assert.equal(page.elements.configContent.hidden, true);
  assert.equal(page.elements.configPanel.classList.contains('is-collapsed'), true);
});

// The folder's first look starts on a click, never on opening the page: that is
// when model tokens are spent. The page shows the banner with its button, asks
// the server on the click, and does only what it is told.
function firstTaskPage(response, { task } = {}) {
  const calls = { fetch: [], loadTasks: 0, monitor: [], toast: [], banner: [], resumed: 0 };
  const seeded = task || {
    id: 't-1',
    to: 'Atlas',
    status: 'assigned',
    context: { template_id: 'folder-digest', template_starter_task: true }
  };
  const page = {
    workspaceId: 'ws 1',
    tasks: [{ id: 't-0', to: 'Atlas', status: 'assigned', context: {} }, seeded],
    findFolderFirstTask: WorkspaceDetailPage.prototype.findFolderFirstTask,
    // Explicit legacy presentation adapter. Production folder starters now
    // use the canonical recipe view exercised below, including old markers.
    isAssessmentTask: () => false,
    isFirstTaskWaitingToStart: WorkspaceDetailPage.prototype.isFirstTaskWaitingToStart,
    getTaskExecutionState: item => item.status,
    loadTasks: async () => {
      calls.loadTasks++;
    },
    startExecutionMonitor: id => calls.monitor.push(id),
    updateFirstTaskBanner(item) {
      calls.banner.push({
        id: item?.id,
        seeded: this.firstTaskSeeded === true,
        starting: this.firstTaskStarting === true,
        message: this.firstTaskStartMessage || ''
      });
    },
    resumeFirstTaskBanner: () => {
      calls.resumed++;
    }
  };
  global.fetch = async (url, init) => {
    calls.fetch.push({ url, method: init?.method });
    if (response instanceof Error) throw response;
    return { ok: response.ok !== false, json: async () => response.body };
  };
  global.window.Toast = { info: message => calls.toast.push(message) };
  global.document = { getElementById: () => null };
  return { page, calls };
}

test('opening the workspace starts nothing: a seeded first look shows its button', () => {
  const { page, calls } = firstTaskPage({ body: {} });
  WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);

  assert.deepEqual(calls.fetch, [], 'opening the page must not spend the one start');
  assert.equal(page.firstTaskBannerId, 't-1');
  assert.equal(page.firstTaskSeeded, true);
  assert.deepEqual(calls.banner, [{ id: 't-1', seeded: true, starting: false, message: '' }]);
  assert.deepEqual(calls.monitor, []);
  assert.equal(calls.resumed, 0);
});

test('a first look that was already started is followed, not offered again', () => {
  const started = {
    id: 't-1',
    to: 'Atlas',
    status: 'in_progress',
    context: {
      template_id: 'folder-digest',
      template_starter_task: true,
      folder_first_task_autostart_consumed_at: '2026-10-06T00:00:00Z'
    }
  };
  const { page, calls } = firstTaskPage({ body: {} }, { task: started });
  WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);
  assert.deepEqual(calls.fetch, []);
  assert.equal(calls.resumed, 1);
  assert.notEqual(page.firstTaskSeeded, true);

  // A finished or cancelled look has no banner to show on open.
  for (const status of ['completed', 'cancelled', 'failed']) {
    const done = firstTaskPage(
      { body: {} },
      { task: { ...started, status, context: { ...started.context } } }
    );
    delete done.page.tasks[1].context.folder_first_task_autostart_consumed_at;
    WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(done.page);
    assert.equal(done.page.firstTaskBannerId, undefined, status);
    assert.deepEqual(done.calls.banner, [], status);
  }

  // A workspace with no first look shows nothing.
  const none = firstTaskPage({ body: {} });
  none.page.tasks = [{ id: 't-0', context: {} }];
  WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(none.page);
  assert.equal(none.page.firstTaskBannerId, undefined);
});

test('Start first look posts to its own endpoint and follows the task', async () => {
  const { page, calls } = firstTaskPage({ body: { started: true, task_id: 't-1' } });
  WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);
  await WorkspaceDetailPage.prototype.startFolderFirstTask.call(page);

  assert.deepEqual(calls.fetch, [
    { url: '/api/workspaces/ws%201/folder-first-task/start', method: 'POST' }
  ]);
  assert.equal(calls.loadTasks, 1);
  assert.deepEqual(calls.monitor, ['t-1']);
  assert.equal(calls.toast.length, 1);
  // The banner showed the click landing, then follows this task to its end.
  assert.equal(page.firstTaskBannerId, 't-1');
  assert.equal(page.firstTaskSeeded, false);
  assert.equal(page.firstTaskStarting, false);
  assert.deepEqual(
    calls.banner.map(entry => `${entry.seeded}:${entry.starting}`),
    ['true:false', 'true:true', 'false:false']
  );
});

test('a second click while the first is in flight starts nothing', async () => {
  const { page, calls } = firstTaskPage({ body: { started: true, task_id: 't-1' } });
  WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);
  await Promise.all([
    WorkspaceDetailPage.prototype.startFolderFirstTask.call(page),
    WorkspaceDetailPage.prototype.startFolderFirstTask.call(page)
  ]);
  assert.equal(calls.fetch.length, 1);
});

test('a first task that is still running keeps its banner after a reload', () => {
  const calls = { banner: [], monitor: [] };
  const task = {
    id: 't-9',
    context: {
      template_id: 'folder-digest',
      template_starter_task: true,
      folder_first_task_autostart_consumed_at: '2026-10-01T00:00:00Z'
    }
  };
  const page = (state, tasks = [task]) => ({
    tasks,
    getTaskExecutionState: () => state,
    updateFirstTaskBanner: item => calls.banner.push(item.id),
    startExecutionMonitor: id => calls.monitor.push(id)
  });
  const running = page('in_progress');
  WorkspaceDetailPage.prototype.resumeFirstTaskBanner.call(running);
  assert.equal(running.firstTaskBannerId, 't-9');
  assert.deepEqual(calls.banner, ['t-9']);
  assert.deepEqual(calls.monitor, ['t-9']);

  // A finished one is not announced again, and an ordinary task is never a banner.
  const done = page('completed');
  WorkspaceDetailPage.prototype.resumeFirstTaskBanner.call(done);
  const ordinary = page('in_progress', [{ id: 't-1', context: {} }]);
  WorkspaceDetailPage.prototype.resumeFirstTaskBanner.call(ordinary);
  assert.equal(done.firstTaskBannerId, undefined);
  assert.equal(ordinary.firstTaskBannerId, undefined);
  assert.deepEqual(calls.banner, ['t-9']);
});

test('a refused start says why on the banner and leaves the button', async () => {
  const cases = [
    [
      { started: false, reason: 'setup_wizard_opening' },
      'Finish this workspace’s setup first, then start the first look.'
    ],
    [
      { started: false, reason: 'unassigned' },
      'The first ticket has no agent yet. Assign one, then start the first look.'
    ],
    [
      { started: false, reason: 'local_activation_required' },
      'Activate this workspace on this computer to run the first look.'
    ],
    [{ started: false, reason: 'start_failed' }, 'The first look could not start. Try again.'],
    [{ started: true }, 'The first look could not start. Try again.']
  ];
  for (const [body, sentence] of cases) {
    const { page, calls } = firstTaskPage({ body });
    WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);
    await WorkspaceDetailPage.prototype.startFolderFirstTask.call(page);
    assert.equal(calls.loadTasks, 0, JSON.stringify(body));
    assert.deepEqual(calls.monitor, [], JSON.stringify(body));
    assert.deepEqual(calls.toast, [], JSON.stringify(body));
    assert.equal(page.firstTaskStartMessage, sentence, JSON.stringify(body));
    assert.equal(page.firstTaskSeeded, true, JSON.stringify(body));
    assert.equal(calls.banner.at(-1).message, sentence);
    assert.equal(calls.banner.at(-1).starting, false);
  }
});

test('a look that was started somewhere else is followed from here', async () => {
  for (const reason of ['already_consumed', 'not_pending']) {
    const { page, calls } = firstTaskPage({ body: { started: false, reason } });
    WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);
    await WorkspaceDetailPage.prototype.startFolderFirstTask.call(page);
    assert.equal(calls.loadTasks, 1, reason);
    assert.equal(calls.resumed, 1, reason);
    assert.equal(page.firstTaskSeeded, false, reason);
    assert.equal(page.firstTaskStartMessage, '', reason);
    assert.deepEqual(calls.toast, [], reason);
  }
});

test('a failed start request says so and can be tried again', async () => {
  for (const response of [new Error('offline'), { ok: false, body: {} }]) {
    const { page, calls } = firstTaskPage(response);
    WorkspaceDetailPage.prototype.showFolderFirstTaskBanner.call(page);
    const warn = console.warn;
    console.warn = () => {};
    try {
      await WorkspaceDetailPage.prototype.startFolderFirstTask.call(page);
    } finally {
      console.warn = warn;
    }
    assert.deepEqual(calls.monitor, []);
    assert.equal(page.firstTaskStartMessage, 'The first look could not start. Try again.');
    assert.equal(page.firstTaskStarting, false);
    assert.equal(page.firstTaskSeeded, true);
  }
});

// A software project's first task is an assessment under Ori's own recipe. Its
// banner is the server's reading of the task, in every state, and the page asks
// the server before it says anything.
function assessmentPage({ look, start, execute, stored = {} } = {}) {
  const calls = { fetch: [], loadTasks: 0, monitor: [] };
  const answers = { look, start, execute };
  const element = tag => ({
    tag,
    className: '',
    dataset: {},
    children: [],
    listeners: {},
    textContent: '',
    hidden: true,
    setAttribute() {},
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    addEventListener(type, handler) {
      this.listeners[type] = handler;
    }
  });
  const mount = element('section');
  const proto = WorkspaceDetailPage.prototype;
  const page = {
    workspaceId: 'ws 1',
    tasks: [
      {
        id: 't-1',
        to: 'Robin',
        status: 'pending',
        context: {
          template_id: 'folder-digest',
          template_starter_task: true,
          folder_first_task_recipe: 'software_assessment'
        }
      }
    ],
    findFolderFirstTask: proto.findFolderFirstTask,
    isAssessmentTask: proto.isAssessmentTask,
    isFirstTaskWaitingToStart: proto.isFirstTaskWaitingToStart,
    showFolderFirstTaskBanner: proto.showFolderFirstTaskBanner,
    refreshAssessmentBanner: proto.refreshAssessmentBanner,
    renderAssessmentBanner: proto.renderAssessmentBanner,
    startAssessment: proto.startAssessment,
    followAssessmentTask: proto.followAssessmentTask,
    isAssessmentBannerDismissed: proto.isAssessmentBannerDismissed,
    dismissAssessmentBanner: proto.dismissAssessmentBanner,
    refreshFirstTaskBanner: proto.refreshFirstTaskBanner,
    updateFirstTaskBanner: proto.updateFirstTaskBanner,
    beginResourceRequest: () => ({ controller: { signal: undefined } }),
    isResourceRequestCurrent: () => true,
    getTaskExecutionState: item => item.status,
    buildTaskHref: id => `/workspaces/widget/task/${id}`,
    loadTasks: async () => {
      calls.loadTasks++;
    },
    startExecutionMonitor: async id => {
      calls.monitor.push(id);
    },
    resumeFirstTaskBanner: () => assert.fail('an assessment is never resumed as a first look')
  };
  global.fetch = async (url, init) => {
    const method = init?.method || 'GET';
    calls.fetch.push({ url, method, body: init?.body });
    const answer = url.endsWith('/folder-first-task')
      ? { first_task: answers.look ?? null }
      : url.endsWith('/folder-first-task/start')
        ? answers.start
        : answers.execute;
    if (answer instanceof Error) throw answer;
    return { ok: answer?.ok !== false, json: async () => answer };
  };
  global.window.localStorage = {
    getItem: key => (key in stored ? stored[key] : null),
    setItem: (key, value) => {
      stored[key] = value;
    }
  };
  global.document = { getElementById: () => mount, createElement: element };
  const controls = () => ({
    phase: mount.dataset.phase,
    hidden: mount.hidden,
    buttons: mount.children.filter(node => node.tag === 'button').map(node => node.textContent),
    links: mount.children.filter(node => node.tag === 'a').map(node => node.textContent)
  });
  const press = label =>
    mount.children.find(node => node.tag === 'button' && node.textContent === label).listeners
      .click;
  const posts = () => calls.fetch.filter(call => call.method === 'POST');
  // What a click's handler starts is not awaited by the banner; let it settle.
  const settle = () => new Promise(resolve => setTimeout(resolve, 0));
  return { page, calls, answers, mount, controls, press, posts, settle, stored };
}

const seededAssessment = {
  recipe: 'software_assessment',
  state: 'seeded',
  can_start: true,
  task_id: 't-1',
  folder_name: 'widget',
  // The server always names the workspace's own route; a suggestion link is
  // accepted only when it belongs to that workspace.
  workspace_route: '/workspaces/widget',
  executor: {
    agent: 'Robin',
    provider: 'fixture',
    model: 'configured',
    digest: 'reviewed-executor'
  }
};

test('a legacy folder starter now reads the canonical optional summary without starting it', async () => {
  const f = assessmentPage({
    look: {
      ...seededAssessment,
      recipe: 'folder_summary',
      optional: true,
      description: 'Tracks, session overview and one next step',
      input_scope: 'Saved Session.rpp only'
    }
  });
  delete f.page.tasks[0].context.folder_first_task_recipe;
  f.page.showFolderFirstTaskBanner();
  await f.settle();
  assert.deepEqual(f.posts(), []);
  assert.deepEqual(
    f.calls.fetch.map(call => call.method),
    ['GET']
  );
  assert.equal(f.controls().phase, 'available');
  assert.deepEqual(f.controls().buttons, ['Start summary']);
});

test('changed executor disclosure refreshes before a second explicit start', async () => {
  const f = assessmentPage({
    look: seededAssessment,
    start: { started: false, reason: 'execution_changed' }
  });
  f.page.showFolderFirstTaskBanner();
  await f.settle();
  f.answers.look = {
    ...seededAssessment,
    executor: { ...seededAssessment.executor, model: 'new', digest: 'new-disclosure' }
  };
  f.press('Start assessment')();
  await f.settle();
  await f.settle();
  assert.equal(f.posts().length, 1);
  assert.equal(f.calls.monitor.length, 0);
  assert.match(f.page.firstTaskStartMessage, /changed.*Review the refreshed disclosure/);
  f.answers.start = { started: true, task_id: 't-1' };
  f.press('Start assessment')();
  await f.settle();
  await f.settle();
  assert.equal(f.posts().length, 2);
  assert.equal(JSON.parse(f.posts()[1].body).execution_digest, 'new-disclosure');
});

test('opening the workspace reads an assessment and starts nothing', async () => {
  const { page, calls, controls, posts } = assessmentPage({ look: seededAssessment });
  page.showFolderFirstTaskBanner();
  await new Promise(resolve => setTimeout(resolve, 0));

  assert.deepEqual(
    calls.fetch.map(call => `${call.method} ${call.url}`),
    ['GET /api/workspaces/ws%201/folder-first-task']
  );
  assert.deepEqual(posts(), [], 'opening the page must not spend the one start');
  assert.deepEqual(calls.monitor, []);
  assert.equal(page.firstTaskAssessment, true);
  assert.deepEqual(controls(), {
    phase: 'ready',
    hidden: false,
    buttons: ['Start assessment'],
    links: []
  });
});

test('Start assessment asks the one-time start once and follows the same task', async () => {
  const { page, calls, answers, controls, press, posts, settle } = assessmentPage({
    look: seededAssessment,
    start: { success: true, started: true, task_id: 't-1' }
  });
  page.showFolderFirstTaskBanner();
  await settle();

  // From the click on, the server says it is running.
  answers.look = { ...seededAssessment, state: 'running', can_start: false };
  const start = press('Start assessment');
  start();
  start();
  await settle();
  await settle();

  assert.deepEqual(
    posts().map(call => [call.url, call.body]),
    [['/api/workspaces/ws%201/folder-first-task/start', '{"execution_digest":"reviewed-executor"}']]
  );
  assert.equal(calls.loadTasks, 1);
  assert.deepEqual(calls.monitor, ['t-1']);
  assert.equal(page.firstTaskStarting, false);
  assert.deepEqual(controls(), {
    phase: 'working',
    hidden: false,
    buttons: [],
    links: ['Watch the run']
  });
});

test('a refused start shows what the server says is missing and where to repair it', async () => {
  const { page, calls, answers, controls, press, posts, settle } = assessmentPage({
    look: seededAssessment,
    start: { success: true, started: false, reason: 'model_unsupported' }
  });
  page.showFolderFirstTaskBanner();
  await settle();

  answers.look = {
    ...seededAssessment,
    can_start: false,
    reason: 'model_unsupported',
    message: 'Robin uses a model that cannot run a read-only assessment. Choose another model.',
    repair_route: '/agents',
    repair_label: 'Choose a model'
  };
  press('Start assessment')();
  await settle();
  await settle();

  assert.equal(posts().length, 1);
  assert.deepEqual(calls.monitor, []);
  assert.equal(calls.loadTasks, 0);
  // The server's own sentence is shown; the page adds none of its own.
  assert.equal(page.firstTaskStartMessage, '');
  assert.deepEqual(controls(), {
    phase: 'needs-you',
    hidden: false,
    buttons: [],
    links: ['Choose a model']
  });
});

test('an assessment that did not finish is run again as the same task, never a new one', async () => {
  const failed = {
    ...seededAssessment,
    state: 'failed',
    can_start: false,
    can_retry: true,
    message: 'The model did not answer in time. Nothing was changed.'
  };
  const { page, calls, answers, controls, press, posts, settle } = assessmentPage({
    look: failed,
    start: { success: true, started: true, task_id: 't-1' }
  });
  page.showFolderFirstTaskBanner();
  await settle();
  assert.deepEqual(controls().buttons, ['Try again']);

  answers.look = { ...seededAssessment, state: 'running', can_start: false };
  press('Try again')();
  await settle();
  await settle();

  assert.deepEqual(
    posts().map(call => [call.url, call.body]),
    [
      [
        '/api/workspaces/ws%201/folder-first-task/start',
        '{"execution_digest":"reviewed-executor","retry":true}'
      ]
    ]
  );
  assert.deepEqual(calls.monitor, ['t-1']);
  assert.equal(controls().phase, 'working');
});

test('a failure that needs a repair first offers the repair and sends no retry', async () => {
  const blocked = {
    ...seededAssessment,
    state: 'failed',
    can_start: false,
    can_retry: false,
    reason: 'project_folder_unavailable',
    message: 'The project folder is not where it was. Show it again.',
    repair_route: '/?panel=today&folder=show',
    repair_label: 'Show the folder'
  };
  const { page, controls, posts, settle } = assessmentPage({ look: blocked });
  page.showFolderFirstTaskBanner();
  await settle();
  assert.deepEqual(controls(), {
    phase: 'failed',
    hidden: false,
    buttons: [],
    links: ['Show the folder', 'Open the ticket']
  });
  // Even asked directly, nothing is sent while a repair is owed.
  await page.startAssessment({ retry: true });
  await page.startAssessment();
  assert.deepEqual(posts(), []);
});

test('the assessment banner is read again whenever its task moves, and only then', async () => {
  const { page, calls, answers, controls, settle } = assessmentPage({
    look: { ...seededAssessment, state: 'running', can_start: false }
  });
  page.showFolderFirstTaskBanner();
  await settle();
  // A run already going (started on Home, or before a reload) is followed.
  assert.deepEqual(calls.monitor, ['t-1']);
  const reads = () => calls.fetch.filter(call => call.method === 'GET').length;
  assert.equal(reads(), 1);

  const task = { ...page.tasks[0], status: 'in_progress' };
  page.updateFirstTaskBanner(task);
  await settle();
  page.updateFirstTaskBanner(task);
  page.updateFirstTaskBanner({ ...task, id: 'another-task', status: 'failed' });
  await settle();
  assert.equal(reads(), 2, 'a poll that saw no change reads nothing');
  assert.deepEqual(calls.monitor, ['t-1'], 'the monitor is not started twice for one run');

  answers.look = {
    ...seededAssessment,
    state: 'finished',
    can_start: false,
    report_route: '/workspaces/widget/task/t-1',
    next_request: 'Add a health check endpoint.',
    next_route: '/workspaces/widget?next=assessment'
  };
  page.updateFirstTaskBanner({ ...task, status: 'completed' });
  await settle();
  assert.equal(reads(), 3);
  assert.deepEqual(controls(), {
    phase: 'done',
    hidden: false,
    buttons: ['Dismiss'],
    links: ['Open the assessment', 'Review suggested ticket']
  });
  // The realtime end-of-task signal reads the same thing.
  await page.refreshFirstTaskBanner();
  assert.equal(reads(), 4);
});

test('a finished assessment put away stays away in this browser', async () => {
  const finished = {
    ...seededAssessment,
    state: 'finished',
    can_start: false,
    report_route: '/workspaces/widget/task/t-1'
  };
  const first = assessmentPage({ look: finished });
  first.page.showFolderFirstTaskBanner();
  await first.settle();
  first.press('Dismiss')();
  assert.equal(first.controls().hidden, true);
  assert.deepEqual(first.stored, { 'ori.assessmentBanner.dismissed.t-1': '1' });
  assert.deepEqual(first.posts(), [], 'putting it away tells the server nothing');

  // A later visit reads it and keeps it away.
  const again = assessmentPage({ look: finished, stored: first.stored });
  again.page.showFolderFirstTaskBanner();
  await again.settle();
  assert.equal(again.controls().hidden, true);

  // Without storage it is away for this page view, and a failure is never hidden.
  const noStorage = assessmentPage({ look: finished });
  global.window.localStorage = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    }
  };
  noStorage.page.showFolderFirstTaskBanner();
  await noStorage.settle();
  noStorage.press('Dismiss')();
  assert.equal(noStorage.controls().hidden, true);
  noStorage.answers.look = { ...seededAssessment, state: 'failed', can_retry: true };
  await noStorage.page.refreshAssessmentBanner();
  assert.equal(noStorage.controls().hidden, false);
});

test('a start request that fails outright says so and can be pressed again', async () => {
  for (const start of [new Error('offline'), { ok: false }]) {
    const { page, controls, press, settle } = assessmentPage({ look: seededAssessment, start });
    page.showFolderFirstTaskBanner();
    await settle();
    const warn = console.warn;
    console.warn = () => {};
    try {
      press('Start assessment')();
      await settle();
      await settle();
    } finally {
      console.warn = warn;
    }
    assert.equal(page.firstTaskStartMessage, 'The assessment could not start. Try again.');
    assert.equal(page.firstTaskStarting, false);
    assert.deepEqual(controls().buttons, ['Start assessment']);
  }
});

// A text-only mount for the Song card; innerHTML throws.
function songCardMount() {
  const doc = {
    createElement: tag => node(tag),
    createTextNode: value => ({ textContent: String(value), children: [] })
  };
  function node(tag) {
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
      set innerHTML(_value) {
        throw new Error('innerHTML must not be used');
      },
      append(...nodes) {
        this.children.push(...nodes);
      },
      replaceChildren(...nodes) {
        this.children = nodes;
      },
      setAttribute(k, v) {
        attributes[k] = String(v);
      },
      getAttribute(k) {
        return attributes[k] ?? null;
      }
    };
  }
  return node('section');
}

async function withSongCardPage(payload, fn) {
  const previousDocument = global.document;
  const previousFetch = global.fetch;
  const mount = songCardMount();
  const asked = [];
  global.document = {
    ...previousDocument,
    getElementById: id => (id === 'workspaceSongCardMount' ? mount : null)
  };
  global.fetch = async url => {
    asked.push(url);
    return { ok: true, json: async () => payload };
  };
  try {
    await fn(mount, asked);
  } finally {
    global.document = previousDocument;
    global.fetch = previousFetch;
  }
}

test('a linked song shows the Song card above the Command view; other workspaces stay unchanged', async () => {
  await withSongCardPage(
    {
      linked: true,
      home_name: 'Music Production',
      home_route: '/workspaces/music-home',
      entry_id: 'entry-1',
      title: 'Night Drive',
      facts_state: 'on',
      facts: { tempo_bpm: 92, track_count: 14 },
      keeper_agent_name: 'Studio Keeper',
      status_line: 'Saved today; no open work',
      home_entry_route: '/workspaces/music-home/assistant#projectLibraryPanel',
      // The Home's package words ride the card response (PRD #792 FR7).
      words: {
        source: 'package',
        noun: 'Song',
        noun_plural: 'Songs',
        roster_title: 'Songs and assistants',
        facts: [
          { kind: 'track_count', unit: 'tracks', unit_one: 'track' },
          { kind: 'tempo', unit: 'BPM' }
        ],
        fields: []
      }
    },
    async (mount, asked) => {
      const page = new WorkspaceDetailPage('night-drive-slug');
      page.workspace = { id: 'ws-uuid-1', name: 'Night Drive' };
      await page.refreshSongCard();
      // The real ID, never the URL slug, names the workspace to the server.
      assert.deepEqual(asked, ['/api/workspaces/ws-uuid-1/song-card']);
      assert.equal(mount.hidden, false);
      assert.match(mount.textContent, /^SongNight Drive/);
      assert.match(mount.textContent, /14 tracks · 92 BPM/);
      assert.match(mount.textContent, /Kept by Studio Keeper/);
    }
  );
  await withSongCardPage({ linked: false }, async mount => {
    const page = new WorkspaceDetailPage('plain');
    page.workspace = { id: 'plain-id' };
    await page.refreshSongCard();
    assert.equal(mount.hidden, true);
    assert.equal(mount.children.length, 0);
  });
  await withSongCardPage({ linked: false }, async (_mount, asked) => {
    // A burst of ticket events re-reads the card and a Home's roster once.
    const page = new WorkspaceDetailPage('song');
    page.workspace = { id: 'song-id' };
    let rosterReads = 0;
    page.membersPanel = { active: true, loadSongRoster: async () => rosterReads++ };
    page.noteSongWorkChanged();
    page.noteSongWorkChanged();
    page.noteSongWorkChanged();
    assert.deepEqual(asked, [], 'nothing is read before the burst settles');
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.deepEqual(asked, ['/api/workspaces/song-id/song-card']);
    assert.equal(rosterReads, 1);
    page.membersPanel.active = false;
    page.noteSongWorkChanged();
    page.destroy?.();
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(asked.length, 1, 'a destroyed page reads nothing');
  });
  await withSongCardPage({ linked: true }, async (mount, asked) => {
    const page = new WorkspaceDetailPage('loading');
    page.workspace = null;
    await page.refreshSongCard();
    assert.deepEqual(asked, [], 'no request before the workspace has loaded');
    assert.equal(mount.hidden, true);
  });
});

// The folder agent writes its own tickets straight to the workspace, with no
// event the page listens to: a page opened during the look kept an "In progress"
// ticket (and a "Working" Commander card) after the look ended, until a reload.
// The page therefore reloads its tickets when the agent's phase changes, and
// hands each view on to the Next action strip and the Commander card.
test('the page reloads its tickets when the folder agent changes phase and hands each view on', () => {
  const loads = [];
  const handed = [];
  let reviewed = 0;
  const page = {
    workspaceId: 'ws-1',
    folderAgentPhase: undefined,
    loadTasks: () => loads.push('load'),
    commanderPresenter: {
      review: () => {
        reviewed += 1;
        return true;
      }
    }
  };
  const previous = global.window;
  global.window = { workspaceCommand: { setFolderAgent: (id, entry) => handed.push([id, entry]) } };
  try {
    const note = state =>
      WorkspaceDetailPage.prototype.noteFolderAgentView.call(
        page,
        state ? { view: { state }, raw: { state } } : null
      );
    // The first view only records the phase (the page has just loaded its tickets).
    note('looking');
    assert.equal(loads.length, 0);
    // Progress while it looks is the same phase: nothing to reload.
    note('looking');
    assert.equal(loads.length, 0);
    // The look ended (its ticket completed): the tickets are read again.
    note('reported');
    assert.equal(loads.length, 1);
    note('reported');
    assert.equal(loads.length, 1);
    note('setting_up');
    assert.equal(loads.length, 2);
    // No view says nothing, and does not reload; the next one only records.
    note(null);
    note('set_up');
    assert.equal(loads.length, 2);

    // Every view was handed to the command, with a Review that is the presenter's.
    assert.equal(handed.length, 7);
    assert.equal(handed[0][0], 'ws-1');
    assert.equal(handed[0][1].view.state, 'looking');
    handed[0][1].review();
    assert.equal(reviewed, 1);
    assert.equal(handed[5][1], null);
  } finally {
    global.window = previous;
  }
});

// FR24: the Commander's balloon shows the face its card draws. On a workspace
// page the card asks getAgentAvatarPresentation with the default variant; on a
// group's page the card is the group map's unit, which opts into AgentAvatar.
// The balloon asks for exactly that, and draws nothing of its own when there is none.
test("the Commander's balloon takes its face from the card's own avatar presentation", () => {
  const asked = [];
  const pageOf = kind => ({
    isGroupWorkspace: () => kind === 'group',
    commanderFacePresentation: WorkspaceDetailPage.prototype.commanderFacePresentation,
    getAgentAvatarPresentation: (...args) => {
      asked.push(args);
      return { markup: className => `<span class="${className}">face</span>` };
    }
  });
  const face = WorkspaceDetailPage.prototype.commanderFaceMarkup.call(
    pageOf('workspace'),
    'Albums Manager'
  );
  assert.equal(face, '<span class="commander-balloon-avatar">face</span>');
  WorkspaceDetailPage.prototype.commanderFaceMarkup.call(pageOf('group'), 'Albums Manager');
  assert.deepEqual(asked, [
    ['Albums Manager', { useAgentAvatar: false }],
    ['Albums Manager', { useAgentAvatar: true }]
  ]);

  // No renderer yet, or no presentation: an empty face (the balloon then uses initials).
  for (const presentation of [{ markup: () => '' }, null, {}]) {
    assert.equal(
      WorkspaceDetailPage.prototype.commanderFaceMarkup.call(
        { commanderFacePresentation: () => presentation },
        'A'
      ),
      ''
    );
  }
});

// The screenshot this guards: on a group's Map tab the Commander's unit drew the
// shared renderer's initials portrait ("P9") while the chat drawer drew the
// name-derived figure. The drawer now takes the page's face, so it is the unit's
// exact AgentAvatar input (the same name, source and role, hence the same seed).
test("on a group's page the chat drawer draws the Commander's group-map unit face", () => {
  const rendered = [];
  globalThis.window.OriWorkspaceAgentPortrait = {
    markup: (name, options) => `<figure ${name} keeper=${options.isKeeper}>`
  };
  globalThis.window.AgentAvatar = {
    markup: (input, options) => {
      rendered.push({ input, options });
      return `<span class="agent-avatar ${options.className}" data-size="${options.size}"></span>`;
    }
  };
  try {
    const page = new WorkspaceDetailPage('group-1');
    page.workspace = { id: 'group-1', kind: 'group', entry_agent_name: 'Portfolio Manager 9' };
    page.agentIndex = new Map([
      [
        'portfolio manager 9',
        { name: 'Portfolio Manager 9', source: 'user', role: 'portfolio_manager', appearance: null }
      ]
    ]);

    // What workspace-command's agentCharacterHTML(agent, 'map') draws for the unit.
    page
      .getAgentAvatarPresentation('Portfolio Manager 9', { useAgentAvatar: true })
      .markup('ws-cmd-character is-roster idle');
    const unit = rendered.at(-1);

    const chat = page.commanderChatFaceMarkup('Portfolio Manager 9', 40);
    assert.equal(chat, '<span class="agent-avatar " data-size="40"></span>');
    assert.deepEqual(rendered.at(-1).input, unit.input, 'the unit’s identity, not a second one');
    assert.equal(rendered.at(-1).options.size, 40, 'at the drawer’s size');
    assert.equal(
      page.commanderChatFaceMarkup('Portfolio Manager 9', 20),
      '<span class="agent-avatar " data-size="20"></span>',
      'the line above a message, at its own size'
    );
    // The balloon draws the same face.
    page.commanderFaceMarkup('Portfolio Manager 9');
    assert.deepEqual(rendered.at(-1).input, unit.input);

    // A workspace page's card draws a generated Commander as the figure; so does the drawer.
    page.workspace = { id: 'ws-1', kind: 'workspace', entry_agent_name: 'Portfolio Manager 9' };
    assert.equal(
      page.commanderChatFaceMarkup('Portfolio Manager 9', 40),
      '<figure Portfolio Manager 9 keeper=true>'
    );

    // Before the page has the workspace or the agent's record it says nothing, and
    // the drawer keeps its own face.
    assert.equal(page.commanderChatFaceMarkup('Someone Else', 40), '');
    page.workspace = null;
    assert.equal(page.commanderChatFaceMarkup('Portfolio Manager 9', 40), '');
  } finally {
    delete globalThis.window.OriWorkspaceAgentPortrait;
    delete globalThis.window.AgentAvatar;
  }
});

test('the Commander’s faces repaint in the balloon and the chat drawer together', () => {
  const calls = [];
  const previousPanel = globalThis.window.PersonalAssistantPanel;
  globalThis.window.PersonalAssistantPanel = { repaintFace: () => calls.push('drawer') };
  try {
    WorkspaceDetailPage.prototype.repaintCommanderFaces.call({
      commanderPresenter: { retick: () => calls.push('balloon') }
    });
    assert.deepEqual(calls, ['balloon', 'drawer']);
    // Neither is required: a page with no balloon and no drawer does nothing.
    globalThis.window.PersonalAssistantPanel = undefined;
    WorkspaceDetailPage.prototype.repaintCommanderFaces.call({});
  } finally {
    globalThis.window.PersonalAssistantPanel = previousPanel;
  }
  // Every place that used to retick the balloon for a face now repaints both,
  // and so does the agent-profile refresh after a hire
  // (workspace-first-run-polish 2.0).
  const source = readFileSync(new URL('./workspace-detail.js', import.meta.url), 'utf8');
  assert.equal(source.match(/this\.repaintCommanderFaces\(\);/g)?.length, 4);
  assert.equal(
    source.match(/this\.commanderPresenter\?\.retick\?\.\(\);/g)?.length,
    1,
    'the balloon is reticked for a face only inside repaintCommanderFaces'
  );
});

test('template setup still starts and monitors, but only a pending HQ first visit suppresses the toast', async () => {
  const originals = { fetch: global.fetch, body: document.body, toast: window.Toast };
  try {
    for (const state of ['pending', 'done', undefined]) {
      document.body = { dataset: state ? { hqFirstVisit: state } : {} };
      const calls = [],
        notices = [],
        monitored = [];
      window.Toast = { info: message => notices.push(message) };
      global.fetch = async (url, options) => {
        calls.push([url, options.method]);
        return { ok: true, json: async () => ({ started: true, task_id: 'setup' }) };
      };
      const page = new WorkspaceDetailPage('hq');
      let loaded = 0;
      page.loadTasks = async () => {
        loaded++;
      };
      page.startExecutionMonitor = id => monitored.push(id);
      assert.equal(await page.maybeStartTemplateSetup(), true);
      assert.deepEqual(calls, [['/api/workspaces/hq/template-setup/start', 'POST']]);
      assert.deepEqual(monitored, ['setup']);
      assert.equal(loaded, 1);
      assert.equal(notices.length, state === 'pending' ? 0 : 1);
      global.fetch = async () => ({ ok: true, json: async () => ({ started: false }) });
      assert.equal(await page.maybeStartTemplateSetup(), false);
      assert.deepEqual(monitored, ['setup'], 'no duplicate monitor after the consumed start');
    }
  } finally {
    global.fetch = originals.fetch;
    document.body = originals.body;
    window.Toast = originals.toast;
  }
});
