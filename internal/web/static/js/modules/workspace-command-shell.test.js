import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceCommandView } from './workspace-command.js';
import { AssistantProgramEntry } from './assistant-program-entry.js';
import { workspaceNavigationHTML } from './workspace-command-chrome.js';

// These contracts deliberately exercise the existing owners, not prototype state.
test('declared destinations use their own host, never a nested Plans insertion anchor', () => {
  const previous = globalThis.document;
  const inserted = [];
  const plans = { parentNode: {} };
  const host = {
    querySelector: () => null,
    appendChild: node => inserted.push(node)
  };
  const switcher = {
    querySelector: selector => (selector === 'a[href$="/plans"]' ? plans : null),
    insertBefore(_node, reference) {
      assert.equal(reference, null, 'Plans is no longer a direct child of the switcher');
    }
  };
  globalThis.document = {
    querySelector: selector => (selector === '[data-cmd-program-destinations]' ? host : switcher),
    createElement: () => ({ dataset: {}, setAttribute() {} })
  };
  try {
    const entry = new AssistantProgramEntry({ workspaceId: 'w', workspaceSlug: 'research' });
    entry.visible = true;
    entry.program = {
      available: true,
      is_station: true,
      home_profile_title: 'Research profile',
      declaration: { station_name: '<Research & planning>' }
    };
    entry.render();
    assert.equal(inserted.length, 1, 'one declaration-owned Home, not a duplicate profile link');
    // On the Home itself the link says what its page holds (home-song-tree R36).
    assert.equal(inserted[0].textContent, 'Team and settings');
    assert.equal(inserted[0].href, '/workspaces/research/assistant');
  } finally {
    globalThis.document = previous;
  }
});

test('repainting an open config owner does not reinitialize its editable fields', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  let loads = 0;
  const config = { classList: { add() {} } };
  Object.assign(view, {
    statModalSection: 'intent',
    statModalEl: { hidden: false, querySelector: () => ({}) },
    mountSharedSurface: () => config,
    showConfigTab() {},
    expandMountedConfig() {},
    refreshConfigData() {
      loads++;
    }
  });
  view.syncConfigModalSurface();
  view.syncConfigModalSurface();
  assert.equal(loads, 1, 'background repaint must not reset an intent draft');
});

test('a detached shared-header opener resolves to its live replacement', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  const opener = {
    isConnected: false,
    hasAttribute: name => name === 'data-cmd-settings',
    getAttribute: () => ''
  };
  const replacement = { focus() {} };
  view.container = {
    querySelector: selector => (selector === '[data-cmd-settings]' ? replacement : null),
    querySelectorAll: () => []
  };
  assert.equal(view.resolveStatModalTrigger(opener), replacement);
  // A connected item is still hidden after its Settings disclosure closes.
  opener.isConnected = true;
  assert.equal(view.resolveStatModalTrigger(opener), replacement);
});

test('Overview keeps the details key; the primary modes stand alone with no More views menu', () => {
  const html = workspaceNavigationHTML({ mode: 'details', dashboard: true });
  assert.match(html, /data-cmd-view-mode="details" aria-pressed="true">Overview/);
  assert.deepEqual(
    Array.from(html.matchAll(/data-cmd-view-mode="([^"]+)"/g), m => m[1]),
    ['details', 'map', 'files', 'tickets', 'dashboard']
  );
  assert.match(html, /data-cmd-program-destinations/);
  // Plans was the only item of More views; both are gone, even for a caller that
  // still passes a link for it. The workspace canvas stays retired too.
  assert.doesNotMatch(html, /More views|<details|data-cmd-disclosure|>Canvas</);
  assert.doesNotMatch(
    workspaceNavigationHTML({
      mode: 'details',
      plans: '<a href="/workspaces/w/plans">Plans</a>',
      canvas: '/workspaces/w/canvas'
    }),
    /More views|\/plans|>Plans<|>Canvas</
  );
  assert.doesNotMatch(html, /data-cmd-view-mode="(?:plans|canvas)"/);
  assert.doesNotMatch(workspaceNavigationHTML({ mode: 'map' }), /data-cmd-view-mode="dashboard"/);
});

// Plugin dashboards PRD 4: plugin tabs come after Ori's own views and after the
// user's own Dashboard, labelled from the manifest, which is escaped.
test('plugin dashboard tabs follow Ori views and the user Dashboard, escaped', () => {
  const html = workspaceNavigationHTML({
    mode: 'plugin:dashboard-demo',
    dashboard: true,
    pluginDashboards: [
      { mode: 'plugin:dashboard-demo', label: 'Releases' },
      { mode: 'plugin:other', label: '<img src=x onerror=alert(1)>' }
    ]
  });
  assert.deepEqual(
    Array.from(html.matchAll(/data-cmd-view-mode="([^"]+)"/g), m => m[1]),
    ['details', 'map', 'files', 'tickets', 'dashboard', 'plugin:dashboard-demo', 'plugin:other']
  );
  // Every workspace, a Home included, names its first tab Overview and the
  // person's own tab Dashboard (home-song-tree R33).
  assert.match(html, /data-cmd-view-mode="details" aria-pressed="false">Overview</);
  assert.match(html, /data-cmd-view-mode="dashboard" aria-pressed="false">Dashboard</);
  assert.match(
    html,
    /data-cmd-view-mode="plugin:dashboard-demo" data-cmd-plugin-dashboard aria-pressed="true"/
  );
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  // A workspace with no plugin dashboard renders exactly as before.
  assert.equal(
    workspaceNavigationHTML({ mode: 'details', dashboard: true, pluginDashboards: [] }),
    workspaceNavigationHTML({ mode: 'details', dashboard: true })
  );
});

// PRD 7: a "More" menu exists only for plugin tabs, starts hidden (the page
// shows it once it has measured), and mirrors only the plugin tabs — never
// Ori's own views.
test('plugin tabs carry a hidden More menu that lists only plugin tabs', () => {
  const html = workspaceNavigationHTML({
    mode: 'plugin:other',
    dashboard: true,
    pluginDashboards: [
      { mode: 'plugin:dashboard-demo', label: 'Releases' },
      { mode: 'plugin:other', label: '<i>Other</i>' }
    ]
  });
  assert.match(html, /data-cmd-plugin-more-wrap hidden/);
  assert.match(html, /data-cmd-plugin-more aria-haspopup="menu" aria-expanded="false"/);
  assert.deepEqual(
    Array.from(html.matchAll(/data-cmd-plugin-more-item="([^"]+)"/g), m => m[1]),
    ['plugin:dashboard-demo', 'plugin:other']
  );
  assert.match(
    html,
    /data-cmd-plugin-more-item="plugin:other" aria-current="page" hidden>&lt;i&gt;Other&lt;\/i&gt;/
  );
  assert.doesNotMatch(html, /data-cmd-plugin-more-item="(?:details|map|files|tickets|dashboard)"/);
  assert.doesNotMatch(
    workspaceNavigationHTML({ mode: 'details', dashboard: true }),
    /data-cmd-plugin-more/
  );
});

test('every shared header has one real Give work door, Settings and literal identity', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  view.page = {
    workspaceId: 'w',
    workspaceSlug: 'w',
    workspace: { name: '<img src=x>', tags: [] }
  };
  for (const mode of ['details', 'map', 'files', 'tickets', 'dashboard']) {
    view.viewMode = mode;
    const html = view.commandBarHTML(view.page.workspace, view.page.workspace.name, '', {});
    assert.equal((html.match(/data-cmd-give-work/g) || []).length, 1);
    assert.equal((html.match(/data-cmd-settings aria-haspopup/g) || []).length, 1);
    assert.match(html, /&lt;img src=x&gt;/);
    assert.doesNotMatch(html, /No description|No tags|ws-cmd-readout/);
    // FR-44: no view has a Resources door; the Map has the Add button instead.
    assert.doesNotMatch(html, /data-cmd-resources|>Resources</);
    if (mode === 'map')
      assert.match(view.renderMapToolTray(), /data-cmd-add-files aria-haspopup="dialog"/);
  }
});

test('only group Overview reserves a studio slot before team setup, never a read-only Home', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  const workspace = { name: 'Base', kind: 'group' };
  view.page = { workspaceId: 'w', workspaceSlug: 'w', workspace };
  const header = () => view.commandBarHTML(workspace, workspace.name, '', {});
  view.viewMode = 'details';
  assert.match(header(), /data-studio-overview hidden.*ws-cmd-header-status/);
  view.homeExperience = { read_only: true };
  assert.doesNotMatch(header(), /data-studio-overview/);
  view.homeExperience = null;
  view.viewMode = 'files';
  assert.doesNotMatch(header(), /data-studio-overview/);
  view.viewMode = 'details';
  workspace.kind = 'project';
  assert.doesNotMatch(header(), /data-studio-overview/);
});

test('Give work passes the actual clicked opener to the capture owner without creating work', () => {
  const view = Object.create(WorkspaceCommandView.prototype);
  const handlers = {};
  const root = {
    addEventListener: (name, fn) => {
      handlers[name] = fn;
    }
  };
  const calls = [];
  view.page = { showAddTaskModal: options => calls.push(options) };
  view.bindIdentityControls(root);
  const opener = {};
  handlers.click({
    target: { closest: selector => (selector === '[data-cmd-give-work]' ? opener : null) }
  });
  assert.deepEqual(calls, [{ trigger: opener }]);
});
