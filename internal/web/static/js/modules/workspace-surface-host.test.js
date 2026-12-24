import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OverlayCoordinator } from './workspace-overlay-coordinator.js';
import { WorkspaceSurfaceHost } from './workspace-surface-host.js';

class NodeFake {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.attributes = new Map();
    this.listeners = new Map();
    this.parentNode = null;
    this.className = '';
    this.textContent = '';
    this.styleValues = new Map();
    this.style = { setProperty: (name, value) => this.styleValues.set(name, value) };
    this.contentWindow = tag === 'iframe' ? { postMessage() {} } : null;
    this.focused = false;
  }

  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child, before) {
    child.parentNode = this;
    const index = this.children.indexOf(before);
    if (index < 0) this.children.push(child);
    else this.children.splice(index, 0, child);
    return child;
  }

  setAttribute(name, value) {
    this.attributes.set(name, String(value));
  }

  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) || [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) || []) listener(event);
  }

  focus() {
    this.focused = true;
  }

  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
}

class DocumentFake {
  constructor() {
    this.body = new NodeFake('body');
    this.dispatchedEvents = [];
  }

  createElement(tag) {
    return new NodeFake(tag);
  }

  dispatchEvent(event) {
    this.dispatchedEvents.push(event);
  }
}

class CustomEventFake {
  constructor(type, options = {}) {
    this.type = type;
    this.detail = options.detail;
  }
}

class BridgeFake {
  constructor(options) {
    this.options = options;
    this.started = false;
    this.destroyed = false;
    this.visibilityValues = [];
  }

  start() {
    this.started = true;
  }

  destroy() {
    this.destroyed = true;
  }

  visibility(value) {
    this.visibilityValues.push(value);
  }

  invalidate() {
    this.destroy();
  }
}

function response(status, payload = null) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    }
  };
}

function makeHost() {
  const document = new DocumentFake();
  const calls = [];
  const asks = [];
  const setupCalls = [];
  const createdTasks = [];
  const executedTasks = [];
  const fetch = async (path, options = {}) => {
    calls.push({ path, options });
    if (path.endsWith('/surfaces')) {
      return response(200, {
        surfaces: [
          {
            key: 'plugin:workspace-surface-demo:demo-tools:main',
            plugin: { id: 'workspace-surface-demo', version: '0.1.0', generation: '7' },
            capability_id: 'demo-tools',
            surface_id: 'main',
            label: 'Surface Demo',
            description: 'Open the harmless demo surface.',
            icon: { kind: 'host', value: 'puzzle' },
            placement: 'map_modal',
            modal: { width: 720, height: 560 },
            status: {
              state: 'ready',
              value: 'Available',
              description: 'The demo service is ready.'
            },
            available: true,
            polling: { map_seconds: 5, open_seconds: 1 },
            features: {
              confirmation: true,
              state: true,
              ask_ori: true,
              create_task: true,
              open_setup: true,
              close: true
            }
          },
          {
            key: 'plugin:workspace-surface-demo:demo-tools:project',
            plugin: { id: 'workspace-surface-demo', version: '0.1.0', generation: '7' },
            capability_id: 'demo-tools',
            surface_id: 'project',
            label: 'Project cleanup',
            description: 'Review cosmetic cleanup.',
            icon: { kind: 'host', value: 'folder' },
            placement: 'project_entry',
            modal: { width: 720, height: 560 },
            status: {
              state: 'ready',
              value: '1',
              description: 'One proposal is ready.'
            },
            available: true,
            polling: { map_seconds: 5, open_seconds: 1 },
            features: {
              confirmation: false,
              state: false,
              ask_ori: false,
              create_task: true,
              open_setup: true,
              close: true
            }
          }
        ]
      });
    }
    if (path.includes('/sessions') && options.method === 'POST') {
      return response(201, {
        session: 'parent-only-session',
        frame_url: '/api/workspace-surfaces/frames/frame-token/ui/index.html'
      });
    }
    if (path === '/api/workspace-surfaces/operations') {
      const request = JSON.parse(options.body);
      if (request.operation_id === 'setting.validate' && !request.confirmation_token) {
        return response(409, {
          code: 'confirmation_required',
          message: 'Review this action.',
          confirmation_id: 'confirmation-1'
        });
      }
      if (request.operation_id === 'setting.validate') {
        return response(200, { output: { accepted: true } });
      }
      return response(200, { output: { message: 'Hello, Ori.' } });
    }
    if (path === '/api/workspace-surfaces/confirmations' && options.method === 'POST') {
      return response(200, { confirmation_token: 'host-only-token' });
    }
    if (path === '/api/workspace-surfaces/confirmations' && options.method === 'DELETE') {
      return response(204);
    }
    if (path === '/api/workspace-surfaces/state') {
      return response(200, { found: false, revision: '0' });
    }
    if (path === '/api/workspace-surfaces/intents') {
      const request = JSON.parse(options.body);
      if (request.type === 'ask_ori') {
        return response(200, {
          intent: 'ask_ori',
          workspace_id: 'workspace-1',
          plugin_context: request.context,
          required_capabilities: ['demo_runtime']
        });
      }
      if (request.type === 'create_task') {
        return response(200, {
          intent: 'create_task',
          workspace_id: 'workspace-1',
          task: {
            template_id: 'survey',
            title: 'Run fixed survey',
            details: 'Run the canonical survey workflow.',
            required_capabilities: ['demo_runtime'],
            auto_start: true,
            assignee_strategy: 'workspace_entry_agent'
          }
        });
      }
      return response(200, {
        intent: 'open_setup',
        workspace_id: 'workspace-1',
        provider_id: 'demo-runtime'
      });
    }
    if (path === '/api/workspace-surfaces/sessions' && options.method === 'DELETE') {
      return response(204);
    }
    return response(404, { code: 'not_found', message: 'Not found.' });
  };
  const restored = [];
  const coordinator = new OverlayCoordinator({
    setInert() {},
    releaseInert() {},
    trapFocus() {},
    restoreFocus(trigger) {
      restored.push(trigger);
      trigger?.focus?.();
    }
  });
  const timers = [];
  const window = {
    CustomEvent: CustomEventFake,
    confirm: () => true,
    OriAskRouting: {
      async submit(prompt, options) {
        asks.push({ prompt, options });
      }
    },
    SetupWizard: {
      open() {
        setupCalls.push(true);
      }
    },
    workspaceDetail: {
      workspace: { entry_agent_name: 'Commander' },
      async createTask(title, details, column, options) {
        createdTasks.push({ title, details, column, options });
        return { id: 'task-created' };
      },
      async executeTask(id, options) {
        executedTasks.push({ id, options });
      }
    },
    setTimeout(callback) {
      timers.push(callback);
    }
  };
  const host = new WorkspaceSurfaceHost({
    workspaceId: 'workspace-1',
    fetch,
    document,
    window,
    coordinator,
    Bridge: BridgeFake,
    schedule: () => null,
    cancelSchedule: () => {}
  });
  return {
    host,
    document,
    calls,
    coordinator,
    restored,
    timers,
    asks,
    setupCalls,
    createdTasks,
    executedTasks
  };
}

function find(node, tag) {
  if (node.tagName === tag.toUpperCase()) return node;
  for (const child of node.children) {
    const found = find(child, tag);
    if (found) return found;
  }
  return null;
}

test('generic catalog becomes one Map station without plugin-name branching', async () => {
  const { host } = makeHost();
  await host.loadCatalog();
  const stations = host.stations();
  assert.equal(stations.length, 1);
  assert.equal(stations[0].key, 'plugin:workspace-surface-demo:demo-tools:main');
  assert.equal(stations[0].label, 'Surface Demo');
  assert.deepEqual(stations[0].state(), {
    applies: true,
    value: 'Available',
    description: 'The demo service is ready.',
    tone: 'clear'
  });
});

test('a catalog pop-up is offered to the catalog page only, and opens like any surface', async () => {
  const { host, document } = makeHost();
  await host.loadCatalog();
  assert.deepEqual(host.catalogActions(), []);
  const popup = {
    ...host.surfaces[0],
    key: 'plugin:workspace-surface-demo:resource-catalog:main',
    label: 'Session rules',
    description: 'Rules for every session.',
    placement: 'resource_catalog'
  };
  host.surfaces = [...host.surfaces, popup];
  assert.equal(host.stations().length, 1, 'it is no Map station');
  assert.equal(host.projectEntryActions().length, 1, 'nor a project action');
  const [action] = host.catalogActions();
  assert.equal(action.label, 'Session rules');
  assert.equal(await action.open(null), true);
  assert.equal(host.active.surface.key, popup.key);
  assert.ok(find(document.body, 'iframe'));
  // One failed read keeps the button and the open pop-up; a refusal does not.
  const request = host._request;
  host._request = async () => {
    throw Object.assign(new Error('Ori is restarting'), { status: 503 });
  };
  await host.loadCatalog();
  assert.equal(host.catalogActions().length, 1);
  assert.equal(host.active?.surface.key, popup.key);
  assert.equal(host.stations().length, 0, 'other surfaces go as before');
  assert.equal(host.loadFailed, true);
  host._request = async () => {
    throw Object.assign(new Error('gone'), { status: 404 });
  };
  await host.loadCatalog();
  assert.deepEqual(host.catalogActions(), []);
  assert.equal(host.loadFailed, false, 'a refusal is not asked again');
  host._request = request;
  await host.close();
  host.surfaces = [popup];
  popup.available = false;
  assert.deepEqual(host.catalogActions(), [], 'one that cannot open is left out');
});

test('project-entry actions stay out of Map stations and run through a headless host session', async () => {
  const { host, calls, createdTasks, executedTasks, setupCalls } = makeHost();
  await host.loadCatalog();
  assert.equal(host.stations().length, 1);
  const actions = host.projectEntryActions();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].label, 'Project cleanup');
  assert.equal(actions[0].enabled, true);
  assert.equal(actions[0].badge, '1');

  assert.equal(
    await host.runProjectEntryTask('plugin:workspace-surface-demo:demo-tools:project'),
    true
  );
  assert.equal(createdTasks.length, 1);
  assert.deepEqual(createdTasks[0].options.requiredCapabilities, ['demo_runtime']);
  assert.equal(executedTasks.length, 1);
  assert.equal(
    calls.filter(
      call => call.path === '/api/workspace-surfaces/sessions' && call.options.method === 'DELETE'
    ).length,
    1
  );

  const project = host.surfaces.find(surface => surface.placement === 'project_entry');
  project.status = {
    state: 'disabled',
    value: 'Live control required',
    description: 'Set up live control.'
  };
  assert.equal(host.projectEntryActions()[0].enabled, false);
  assert.equal(await host.runProjectEntryTask(project.key), false);
  assert.equal(setupCalls.length, 1);
});

test('catalog polling announces only render-relevant station changes', async () => {
  const { host, document } = makeHost();
  await host.loadCatalog();
  assert.deepEqual(
    document.dispatchedEvents.map(event => event.type),
    ['ori:workspace-surfaces-changed']
  );

  const firstCatalog = host.surfaces.map(surface => ({ ...surface }));
  host.fetch = async () =>
    response(200, {
      surfaces: firstCatalog.map((surface, index) =>
        index === 0
          ? {
              ...surface,
              status: { ...surface.status, checked_at: '2026-08-27T14:44:48Z' }
            }
          : surface
      )
    });
  await host.loadCatalog();
  assert.equal(host.surfaces[0].status.checked_at, '2026-08-27T14:44:48Z');
  assert.equal(
    document.dispatchedEvents.length,
    1,
    'checked_at-only polling must not rebuild the Map'
  );

  host.fetch = async () =>
    response(200, {
      surfaces: firstCatalog.map((surface, index) =>
        index === 0
          ? {
              ...surface,
              status: { ...surface.status, value: 'Updated status' }
            }
          : surface
      )
    });
  await host.loadCatalog();
  assert.equal(document.dispatchedEvents.length, 2);
  assert.equal(document.dispatchedEvents[1].type, 'ori:workspace-surfaces-changed');
});

test('host opens an opaque sandbox through the overlay coordinator and invokes operation', async () => {
  const { host, document, calls, coordinator } = makeHost();
  await host.loadCatalog();
  const trigger = new NodeFake('button');

  assert.equal(await host.open('plugin:workspace-surface-demo:demo-tools:main', trigger), true);
  assert.equal(
    coordinator.activeModal()?.id,
    'workspace-surface:plugin:workspace-surface-demo:demo-tools:main'
  );
  assert.equal(document.body.children.length, 1);
  const panel = document.body.children[0].children[1];
  assert.match(panel.className, /ui-section/);
  assert.match(panel.children[0].children[1].className, /modern-btn modern-btn-secondary/);
  const frame = find(document.body, 'iframe');
  assert.ok(frame);
  assert.equal(frame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(frame.getAttribute('sandbox').includes('allow-same-origin'), false);
  assert.equal(frame.getAttribute('credentialless'), '');
  assert.equal(frame.src, '/api/workspace-surfaces/frames/frame-token/ui/index.html');
  frame.emit('load');
  assert.equal(host.active.bridge.started, true);

  const result = await host.active.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: { operation_id: 'greeting.create', input: { name: 'Ori' } }
  });
  assert.deepEqual(result, { ok: true, result: { message: 'Hello, Ori.' } });
  const operation = calls.find(call => call.path === '/api/workspace-surfaces/operations');
  assert.deepEqual(JSON.parse(operation.options.body), {
    session: 'parent-only-session',
    operation_id: 'greeting.create',
    input: { name: 'Ori' }
  });
});

test('host keeps confirmation token out of frame while retrying the exact operation', async () => {
  const { host, calls } = makeHost();
  await host.loadCatalog();
  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));
  const result = await host.active.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: { operation_id: 'setting.validate', input: { enabled: true } }
  });
  assert.deepEqual(result, { ok: true, result: { accepted: true } });
  const confirmation = calls.find(
    call => call.path === '/api/workspace-surfaces/confirmations' && call.options.method === 'POST'
  );
  assert.ok(confirmation);
  const operationCalls = calls.filter(call => call.path === '/api/workspace-surfaces/operations');
  assert.equal(operationCalls.length, 2);
  assert.equal(JSON.parse(operationCalls[0].options.body).confirmation_token, undefined);
  assert.equal(JSON.parse(operationCalls[1].options.body).confirmation_token, 'host-only-token');
  assert.equal(
    JSON.stringify(result).includes('host-only-token'),
    false,
    'frame response never receives the confirmation token'
  );
});

test('state and Setup requests use host-owned generic intents; retired Ask Ori is refused', async () => {
  const { host, calls, asks, setupCalls, timers } = makeHost();
  await host.loadCatalog();
  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));

  const state = await host.active.bridge.options.onRequest({
    type: 'ori.surface.state.get',
    payload: { key: 'display' }
  });
  assert.deepEqual(state, { ok: true, result: { found: false, revision: '0' } });
  const stateCall = calls.find(call => call.path === '/api/workspace-surfaces/state');
  assert.deepEqual(JSON.parse(stateCall.options.body), {
    session: 'parent-only-session',
    action: 'get',
    key: 'display'
  });

  // An older plugin release may still send the retired Ask Ori request. It is
  // refused before any host request is made: no intent call, no submitted
  // chat, no opened panel, no model.
  const callsBefore = calls.length;
  const asked = await host.active.bridge.options.onRequest({
    type: 'ori.surface.host.ask_ori',
    payload: { context: 'Explain this status.' }
  });
  assert.equal(asked.ok, false);
  assert.equal(asked.error.code, 'ask_ori_retired');
  assert.equal(asks.length, 0);
  assert.equal(calls.length, callsBefore);
  assert.equal(host.active.bridge.options.features.ask_ori, false);

  const setup = await host.active.bridge.options.onRequest({
    type: 'ori.surface.host.open_setup',
    payload: {}
  });
  assert.deepEqual(setup, { ok: true, result: { opened: true } });
  assert.equal(timers.length, 1);
  timers[0]();
  await Promise.resolve();
  assert.equal(setupCalls.length, 1);
});

test('direct task request uses host-resolved fixed task without Ask Ori routing', async () => {
  const { host, calls, asks, createdTasks, executedTasks } = makeHost();
  await host.loadCatalog();
  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));

  const result = await host.active.bridge.options.onRequest({
    type: 'ori.surface.host.create_task',
    payload: { template_id: 'survey', variables: { proposal_id: 'proposal-1' } }
  });
  assert.deepEqual(result, {
    ok: true,
    result: { task_id: 'task-created', started: true }
  });
  assert.equal(asks.length, 0);
  assert.deepEqual(createdTasks, [
    {
      title: 'Run fixed survey',
      details: 'Run the canonical survey workflow.',
      column: '',
      options: {
        assignee: 'Commander',
        requiredCapabilities: ['demo_runtime'],
        successToast: false
      }
    }
  ]);
  assert.deepEqual(executedTasks, [
    { id: 'task-created', options: { skipConfirm: true, skipModal: true } }
  ]);
  const intent = calls.find(
    call =>
      call.path === '/api/workspace-surfaces/intents' &&
      JSON.parse(call.options.body).type === 'create_task'
  );
  assert.deepEqual(JSON.parse(intent.options.body), {
    session: 'parent-only-session',
    type: 'create_task',
    template_id: 'survey',
    variables: { proposal_id: 'proposal-1' }
  });
});

test('host-owned close tears down frame, invalidates session, and restores station focus', async () => {
  const { host, document, calls, coordinator, restored } = makeHost();
  await host.loadCatalog();
  const trigger = new NodeFake('button');
  await host.open('plugin:workspace-surface-demo:demo-tools:main', trigger);
  const bridge = host.active.bridge;

  assert.equal(await host.close(), true);
  assert.equal(host.active, null);
  assert.equal(document.body.children.length, 0);
  assert.equal(bridge.destroyed, true);
  assert.equal(coordinator.activeModal(), null);
  assert.deepEqual(restored, [trigger]);
  assert.equal(trigger.focused, true);
  const close = calls.find(
    call => call.path === '/api/workspace-surfaces/sessions' && call.options.method === 'DELETE'
  );
  assert.deepEqual(JSON.parse(close.options.body), { session: 'parent-only-session' });
});

test('polling is clamped, visibility-aware, and generation changes invalidate the frame', async () => {
  const { host } = makeHost();
  await host.loadCatalog();
  let scheduled = null;
  const canceled = [];
  host.schedule = (callback, delay) => {
    scheduled = { callback, delay, id: 9 };
    return 9;
  };
  host.cancelSchedule = id => canceled.push(id);
  host.setMapVisible(true);
  assert.equal(scheduled.delay, 5000);
  host.setDocumentVisible(false);
  assert.deepEqual(canceled, [9]);
  assert.equal(host.pollTimer, null);

  host.setDocumentVisible(true);
  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));
  const bridge = host.active.bridge;
  assert.equal(scheduled.delay, 1000);
  host.surfaces = host.surfaces.map(surface => ({
    ...surface,
    plugin: { ...surface.plugin, generation: '8' }
  }));
  host._reconcileActiveSurface();
  await Promise.resolve();
  assert.equal(bridge.destroyed, true);
  assert.equal(host.active, null);
});

test('frame close intent receives a response before host teardown is scheduled', async () => {
  const { host, timers } = makeHost();
  await host.loadCatalog();
  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));
  const result = await host.active.bridge.options.onRequest({
    type: 'ori.surface.host.close',
    payload: {}
  });
  assert.deepEqual(result, { ok: true, result: { closed: true } });
  assert.notEqual(host.active, null);
  assert.equal(timers.length, 1);
  timers[0]();
  await Promise.resolve();
  assert.equal(host.active, null);
});

const DASHBOARD_KEY = 'user:ori.dashboard:dashboard:main';

function dashboardSurface(overrides = {}) {
  return {
    key: DASHBOARD_KEY,
    plugin: { id: 'ori.dashboard', version: '1', generation: '1' },
    capability_id: 'dashboard',
    surface_id: 'main',
    label: 'Dashboard',
    description: 'Your own dashboard for this workspace.',
    icon: { kind: 'host', value: 'grid' },
    placement: 'workspace_view',
    modal: { width: 1200, height: 800 },
    status: { state: 'ready', value: 'Ready', description: 'Ready.' },
    available: true,
    polling: { map_seconds: 60, open_seconds: 60 },
    features: {
      confirmation: false,
      state: false,
      ask_ori: false,
      create_task: false,
      open_setup: false,
      close: false
    },
    ...overrides
  };
}

async function mountedDashboard(overrides = {}) {
  const context = makeHost();
  await context.host.loadCatalog();
  context.host.surfaces = [...context.host.surfaces, dashboardSurface(overrides)];
  const container = new NodeFake('div');
  const ok = await context.host.mountInline(DASHBOARD_KEY, container);
  return { ...context, container, ok };
}

// The inline path must be exactly as sandboxed as the modal path. A divergence
// here would silently make a user-authored dashboard less isolated than a
// plugin surface.
test('inline mount carries the same isolation attributes as the modal path', async () => {
  const { host, container, ok } = await mountedDashboard();
  assert.equal(ok, true);

  const inlineFrame = find(container, 'iframe');
  assert.ok(inlineFrame, 'no iframe was mounted into the container');
  assert.equal(inlineFrame.getAttribute('sandbox'), 'allow-scripts');
  assert.equal(inlineFrame.getAttribute('credentialless'), '');
  assert.equal(inlineFrame.getAttribute('referrerpolicy'), 'no-referrer');

  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));
  const modalFrame = find(host.active.modal, 'iframe');
  for (const attribute of ['sandbox', 'credentialless', 'referrerpolicy']) {
    assert.equal(
      inlineFrame.getAttribute(attribute),
      modalFrame.getAttribute(attribute),
      `inline and modal frames disagree on ${attribute}`
    );
  }
});

// FR24/FR25: the command view re-renders constantly. Re-mounting must not
// reload the frame or drop its bridge, or the dashboard would reset under the
// user on every background refresh.
test('re-mounting the same inline surface does not reload the frame', async () => {
  const { host, container, calls } = await mountedDashboard();
  const firstFrame = find(container, 'iframe');
  const firstBridge = host.inline.bridge;
  const sessionCalls = () =>
    calls.filter(call => call.path.includes('/sessions') && call.options.method === 'POST').length;
  const openedOnce = sessionCalls();

  assert.equal(await host.mountInline(DASHBOARD_KEY, container), true);
  assert.equal(sessionCalls(), openedOnce, 'a second session was opened for the same mount');
  assert.equal(find(container, 'iframe'), firstFrame, 'the frame was replaced');
  assert.equal(host.inline.bridge, firstBridge, 'the bridge was replaced');
  assert.equal(firstBridge.destroyed, false);
});

// Regression: the command view calls syncDashboardView on every render, and a
// second render can arrive while the first mount is still awaiting its session.
// Both calls used to see an empty slot and append a frame, stacking two live
// dashboards in the container with only one of them tracked.
test('concurrent inline mounts produce exactly one frame', async () => {
  const context = makeHost();
  await context.host.loadCatalog();
  context.host.surfaces = [...context.host.surfaces, dashboardSurface()];
  const container = new NodeFake('div');

  const results = await Promise.all([
    context.host.mountInline(DASHBOARD_KEY, container),
    context.host.mountInline(DASHBOARD_KEY, container),
    context.host.mountInline(DASHBOARD_KEY, container)
  ]);

  assert.deepEqual(results, [true, true, true]);
  const frames = container.children.filter(child => child.tagName === 'IFRAME');
  assert.equal(frames.length, 1, `expected one frame, found ${frames.length}`);
  assert.equal(context.host.inline.frame, frames[0]);
  const sessionOpens = context.calls.filter(
    call => call.path.includes('/sessions') && call.options.method === 'POST'
  ).length;
  assert.equal(sessionOpens, 1, 'more than one session was opened');
});

test('unmounting an inline surface tears down the frame, bridge, and session', async () => {
  const { host, container, calls } = await mountedDashboard();
  const bridge = host.inline.bridge;

  assert.equal(await host.unmountInline(), true);
  assert.equal(host.inline, null);
  assert.equal(bridge.destroyed, true);
  assert.equal(find(container, 'iframe'), null);
  assert.equal(await host.unmountInline(), false);

  const closed = calls.filter(
    call => call.path === '/api/workspace-surfaces/sessions' && call.options.method === 'DELETE'
  );
  assert.equal(closed.length, 1);
});

// Operations must resolve against the inline record, not this.active. With no
// modal open, an inline operation that read this.active would fail outright.
test('inline operations use the inline session with no modal open', async () => {
  const { host, calls } = await mountedDashboard();
  assert.equal(host.active, null);

  const result = await host.inline.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: { operation_id: 'greeting.create', input: { name: 'Ori' } }
  });
  assert.equal(result.ok, true);

  const invoked = calls.filter(call => call.path === '/api/workspace-surfaces/operations');
  assert.equal(invoked.length, 1);
  assert.equal(JSON.parse(invoked[0].options.body).session, host.inline.session);
});

// Host intents act on the modal the user is looking at. An inline surface must
// not be able to reach them, even while a modal happens to be open.
test('inline surfaces cannot reach modal host intents', async () => {
  const { host } = await mountedDashboard();
  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));
  const modalBefore = host.active;

  for (const type of [
    'ori.surface.host.ask_ori',
    'ori.surface.host.create_task',
    'ori.surface.host.open_setup',
    'ori.surface.host.close'
  ]) {
    const result = await host.inline.bridge.options.onRequest({ type, payload: {} });
    assert.equal(result.ok, false, `${type} was allowed from an inline surface`);
    assert.equal(result.error.code, 'host_intent_unavailable');
  }
  assert.equal(host.active, modalBefore, 'an inline request disturbed the open modal');
});

// A dashboard deleted from the workspace folder leaves the catalog. The live
// frame must not be left pointed at a surface the server no longer resolves.
test('an inline surface that leaves the catalog is unmounted', async () => {
  const { host, container } = await mountedDashboard();
  const bridge = host.inline.bridge;

  host.surfaces = host.surfaces.filter(surface => surface.key !== DASHBOARD_KEY);
  host._reconcileActiveSurface();
  await Promise.resolve();

  assert.equal(host.inline, null);
  assert.equal(bridge.destroyed, true);
  assert.equal(find(container, 'iframe'), null);
});

test('an unavailable or unknown surface never mounts inline', async () => {
  const { host } = makeHost();
  await host.loadCatalog();
  const container = new NodeFake('div');
  assert.equal(await host.mountInline(DASHBOARD_KEY, container), false);

  host.surfaces = [...host.surfaces, dashboardSurface({ available: false })];
  assert.equal(await host.mountInline(DASHBOARD_KEY, container), false);
  assert.equal(host.inline, null);
  assert.equal(find(container, 'iframe'), null);
});

// A modal opening over a dashboard must not tear the dashboard down; the two
// slots are independent.
test('opening and closing a modal leaves an inline mount intact', async () => {
  const { host, container } = await mountedDashboard();
  const frame = find(container, 'iframe');
  const bridge = host.inline.bridge;

  await host.open('plugin:workspace-surface-demo:demo-tools:main', new NodeFake('button'));
  assert.equal(host.inline?.bridge, bridge);
  await host.close();
  await Promise.resolve();

  assert.equal(host.inline?.bridge, bridge, 'closing a modal tore down the inline mount');
  assert.equal(bridge.destroyed, false);
  assert.equal(find(container, 'iframe'), frame);
});

// ---------- plugin dashboards: several inline frames at once ----------

const PLUGIN_DASHBOARD_KEY = 'plugin:dashboard-demo:dashboard:main';

function pluginDashboardSurface(overrides = {}) {
  return dashboardSurface({
    key: PLUGIN_DASHBOARD_KEY,
    plugin: { id: 'dashboard-demo', version: '0.1.0', generation: '4', kind: 'plugin' },
    label: 'Releases',
    ...overrides
  });
}

// Serve the entry document a probe asks for, as the frame asset route does.
function servingEntries(host, { entryStatus = 200, entryType = 'text/html; charset=utf-8' } = {}) {
  const base = host.fetch;
  const probes = [];
  host.fetch = async (path, options = {}) => {
    if (path.startsWith('/api/workspace-surfaces/frames/') && !options.method) {
      probes.push(path);
      return {
        ok: entryStatus >= 200 && entryStatus < 300,
        status: entryStatus,
        headers: { get: name => (name === 'Content-Type' ? entryType : null) },
        async json() {
          return {};
        }
      };
    }
    return base(path, options);
  };
  return probes;
}

async function twoDashboards() {
  const context = makeHost();
  await context.host.loadCatalog();
  context.host.surfaces = [...context.host.surfaces, dashboardSurface(), pluginDashboardSurface()];
  const probes = servingEntries(context.host);
  const userContainer = new NodeFake('div');
  const pluginContainer = new NodeFake('div');
  assert.equal(await context.host.mountInline(DASHBOARD_KEY, userContainer), true);
  assert.equal(
    await context.host.mountInline(PLUGIN_DASHBOARD_KEY, pluginContainer, { probe: true }),
    true
  );
  return { ...context, userContainer, pluginContainer, probes };
}

// Switching between the user's dashboard and a plugin's must not reload
// either: each keeps its own frame and session.
test('two dashboards stay mounted side by side in their own containers', async () => {
  const { host, userContainer, pluginContainer, probes } = await twoDashboards();
  const userRecord = host.inlineMounts.get(DASHBOARD_KEY);
  const pluginRecord = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  assert.ok(userRecord && pluginRecord, 'both dashboards should be tracked');
  assert.equal(find(userContainer, 'iframe'), userRecord.frame);
  assert.equal(find(pluginContainer, 'iframe'), pluginRecord.frame);
  assert.equal(
    userRecord.bridge.destroyed,
    false,
    'mounting the plugin tore down the user dashboard'
  );
  assert.equal(probes.length, 1, 'only the probed mount fetched its entry document');

  // Re-mounting the user dashboard is still a no-op.
  assert.equal(await host.mountInline(DASHBOARD_KEY, userContainer), true);
  assert.equal(host.inlineMounts.get(DASHBOARD_KEY), userRecord);

  // Unmounting one leaves the other.
  assert.equal(await host.unmountInline(PLUGIN_DASHBOARD_KEY), true);
  assert.equal(pluginRecord.bridge.destroyed, true);
  assert.equal(find(pluginContainer, 'iframe'), null);
  assert.equal(host.inlineMounts.get(DASHBOARD_KEY), userRecord);
  assert.equal(userRecord.bridge.destroyed, false);
});

test('a hidden dashboard is told it is hidden and the shown one that it is visible', async () => {
  const { host } = await twoDashboards();
  const userBridge = host.inlineMounts.get(DASHBOARD_KEY).bridge;
  const pluginBridge = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY).bridge;
  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);
  assert.equal(userBridge.visibilityValues.at(-1), false);
  assert.equal(pluginBridge.visibilityValues.at(-1), true);
  host.setInlineVisible('');
  assert.equal(pluginBridge.visibilityValues.at(-1), false);
  host.setInlineVisible(DASHBOARD_KEY);
  host.setDocumentVisible(false);
  assert.equal(userBridge.visibilityValues.at(-1), false, 'a hidden page is never visible');
});

// Plugin dashboards PRD 26: Ori fetches from outside services only while the
// dashboard's tab is on screen. A hidden frame keeps running, so the host
// refuses its outside requests before anything reaches the server.
test('a hidden dashboard cannot ask for an outside request', async () => {
  const { host, calls } = await twoDashboards();
  const plugin = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  const fetchOutside = () =>
    plugin.bridge.options.onRequest({
      type: 'ori.surface.operation.invoke',
      payload: { operation_id: 'outside.fetch', input: { url: 'https://api.example.com/' } }
    });
  const sent = () =>
    calls.filter(
      call =>
        call.path === '/api/workspace-surfaces/operations' &&
        JSON.parse(call.options.body).operation_id === 'outside.fetch'
    ).length;

  host.setInlineVisible(DASHBOARD_KEY);
  let result = await fetchOutside();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'tab_not_open');
  assert.equal(sent(), 0, 'a hidden tab reached the server');

  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);
  host.setDocumentVisible(false);
  result = await fetchOutside();
  assert.equal(result.error?.code, 'tab_not_open', 'a hidden browser tab is not an open tab');
  assert.equal(sent(), 0);

  host.setDocumentVisible(true);
  result = await fetchOutside();
  assert.equal(sent(), 1, 'the tab on screen was refused');

  // Ori's own data reads are not limited this way: a hidden page may still
  // finish reading what it declared.
  host.setInlineVisible(DASHBOARD_KEY);
  result = await plugin.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: { operation_id: 'workspace.summary', input: {} }
  });
  assert.notEqual(result.error?.code, 'tab_not_open');
});

// A dashboard that declared a screen may ask Ori to show its own screen for one
// project. The server only says the project is in this Home's list; the host
// then opens Ori's song list at it, and tells the page nothing but the id.
function showingDashboard(context, answer = { id: 'song-1' }) {
  const base = context.host.fetch;
  const sent = [];
  const state = { answer, refusal: '' };
  context.host.fetch = async (path, options = {}) => {
    if (path === '/api/workspace-surfaces/operations') {
      const request = JSON.parse(options.body);
      const list =
        request.operation_id === 'home.project_list.show' ||
        request.operation_id === 'home.fill.show';
      if (list || request.operation_id === 'home.project.show') {
        sent.push(request.input);
        return state.refusal
          ? response(409, { code: state.refusal, message: 'Refused for the test.' })
          : response(200, { output: list ? {} : state.answer });
      }
    }
    return base(path, options);
  };
  const plugin = context.host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  const show = (id = 'song-1') =>
    plugin.bridge.options.onRequest({
      type: 'ori.surface.operation.invoke',
      payload: { operation_id: 'home.project.show', input: { id } }
    });
  // The same ask for Ori's list itself (the home.project_list screen).
  const showList = () =>
    plugin.bridge.options.onRequest({
      type: 'ori.surface.operation.invoke',
      payload: { operation_id: 'home.project_list.show', input: {} }
    });
  // And for Ori's question about filling in the songs (the home.fill screen).
  const showFill = () =>
    plugin.bridge.options.onRequest({
      type: 'ori.surface.operation.invoke',
      payload: { operation_id: 'home.fill.show', input: {} }
    });
  const opened = () =>
    context.document.dispatchedEvents
      .filter(event => event.type === 'ori:open-songs')
      .map(event => event.detail);
  const asked = () =>
    context.document.dispatchedEvents
      .filter(event => event.type === 'ori:open-base-fill')
      .map(event => event.detail);
  context.host.setInlineVisible(PLUGIN_DASHBOARD_KEY);
  // The person is in the page: they just pressed something on it.
  context.document.activeElement = plugin.frame;
  return { sent, state, show, showList, showFill, opened, asked, plugin };
}

test("a dashboard on screen has Ori's own song screen opened for a project the server found", async () => {
  const context = await twoDashboards();
  const { sent, show, opened } = showingDashboard(context);
  const result = await show('song-1');
  assert.deepEqual(result, { ok: true, result: { id: 'song-1' } });
  assert.deepEqual(sent, [{ id: 'song-1' }]);
  // Ori's own list is asked for that one song, and nothing else of the page's.
  assert.deepEqual(opened(), [{ song: 'song-1' }]);
});

test('a project the server refuses opens nothing', async () => {
  const context = await twoDashboards();
  const { state, show, opened } = showingDashboard(context);
  state.refusal = 'project_not_found';
  let result = await show('made-up');
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'project_not_found');
  assert.deepEqual(opened(), []);

  // An answer that is not an id of Ori's is not passed on either.
  state.refusal = '';
  state.answer = { id: '../other?panel=x' };
  result = await show('song-1');
  assert.equal(result.error?.code, 'project_not_found');
  assert.deepEqual(opened(), []);
});

test('a hidden dashboard, an open dialog or no press gets no screen and reaches no server', async () => {
  const context = await twoDashboards();
  const { host, document } = context;
  const { sent, show, opened, plugin } = showingDashboard(context);

  host.setInlineVisible(DASHBOARD_KEY);
  let result = await show();
  assert.equal(result.error?.code, 'tab_not_open');

  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);

  // A dialog the person is already in is not moved by a page: a native
  // dialog, or the song list while it steps aside for a review.
  let dialogOpen = 'dialog[open]';
  document.querySelector = selector =>
    dialogOpen && selector.includes(dialogOpen) ? new NodeFake('dialog') : null;
  result = await show();
  assert.equal(result.error?.code, 'screen_busy');
  dialogOpen = '[data-stepped-aside]';
  result = await show();
  assert.equal(result.error?.code, 'screen_busy');

  // A press is a press on this page. One made elsewhere in Ori leaves the
  // browser's focus outside the page's frame, and counts for nothing here,
  // however fresh the browser says it is. The page is not told a dialog is
  // open either: it learns nothing of Ori's screens by asking.
  host.window.navigator = { userActivation: { isActive: true } };
  for (const elsewhere of [null, document.body, host.inlineMounts.get(DASHBOARD_KEY).frame]) {
    document.activeElement = elsewhere;
    result = await show();
    assert.equal(result.error?.code, 'press_required');
  }
  document.activeElement = plugin.frame;
  document.hasFocus = () => false; // another window is in front
  result = await show();
  assert.equal(result.error?.code, 'press_required');
  document.hasFocus = () => true;
  dialogOpen = '';

  // Where the browser can say, the person must have just pressed something.
  host.window.navigator = { userActivation: { isActive: false } };
  result = await show();
  assert.equal(result.error?.code, 'press_required');
  assert.deepEqual(sent, [], 'a refused ask reached the server');
  assert.deepEqual(opened(), []);

  host.window.navigator = { userActivation: { isActive: true } };
  result = await show();
  assert.equal(result.ok, true);
  assert.deepEqual(opened(), [{ song: 'song-1' }]);

  // A hidden browser tab is not an open tab, press or no press.
  host.setDocumentVisible(false);
  result = await show();
  assert.equal(result.error?.code, 'tab_not_open');
  assert.equal(sent.length, 1);
  assert.equal(opened().length, 1);
});

test('a dashboard that left the screen while the server answered gets no screen', async () => {
  const context = await twoDashboards();
  const { host } = context;
  const { show, opened } = showingDashboard(context);
  const base = host.fetch;
  host.fetch = async (path, options = {}) => {
    const answer = await base(path, options);
    if (path === '/api/workspace-surfaces/operations') host.setInlineVisible(DASHBOARD_KEY);
    return answer;
  };
  const result = await show();
  assert.equal(result.error?.code, 'tab_not_open');
  assert.deepEqual(opened(), []);
});

test('a person who left the page, or a dialog that opened, while the server answered gets no screen', async () => {
  const context = await twoDashboards();
  const { host, document } = context;
  const { show, opened, plugin } = showingDashboard(context);
  const base = host.fetch;
  let meanwhile = () => {};
  host.fetch = async (path, options = {}) => {
    const answer = await base(path, options);
    if (path === '/api/workspace-surfaces/operations') meanwhile();
    return answer;
  };

  meanwhile = () => {
    document.activeElement = document.body;
  };
  let result = await show();
  assert.equal(result.error?.code, 'press_required');

  document.activeElement = plugin.frame;
  meanwhile = () => {
    document.querySelector = selector =>
      selector.includes('dialog[open]') ? new NodeFake('dialog') : null;
  };
  result = await show();
  assert.equal(result.error?.code, 'screen_busy');
  assert.deepEqual(opened(), []);
});

// Closing the song list returns the browser's focus to Ori's Songs button, so
// a page told the list closed cannot ask for it again off that same press.
test('the press that closed the song list is not a press on the page', async () => {
  const context = await twoDashboards();
  const { host, document } = context;
  const { show, opened } = showingDashboard(context);
  host.window.navigator = { userActivation: { isActive: true } };
  assert.equal((await show()).ok, true);
  document.activeElement = new NodeFake('button'); // Ori's Songs button
  host._boundScreenClosed();
  const again = await show();
  assert.equal(again.error?.code, 'press_required');
  assert.equal(opened().length, 1);
});

test("closing Ori's song screen tells the page that asked for it to read again, once", async () => {
  const context = await twoDashboards();
  const { host } = context;
  const { show } = showingDashboard(context);
  const plugin = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  const other = host.inlineMounts.get(DASHBOARD_KEY);
  const told = () => [plugin.bridge.visibilityValues.length, other.bridge.visibilityValues.length];

  // The song list closing on its own (opened from Ori's Songs button) is no
  // news to a page.
  let before = told();
  host._boundScreenClosed();
  assert.deepEqual(told(), before);

  assert.equal((await show()).ok, true);
  before = told();
  host._boundScreenClosed();
  assert.deepEqual(told(), [before[0] + 1, before[1]], 'only the page that asked is told');
  assert.equal(plugin.bridge.visibilityValues.at(-1), true);
  host._boundScreenClosed();
  assert.deepEqual(told(), [before[0] + 1, before[1]], 'and only once');

  // A page no longer on screen when the list closes is told so.
  assert.equal((await show()).ok, true);
  host.setInlineVisible(DASHBOARD_KEY);
  host._boundScreenClosed();
  assert.equal(plugin.bridge.visibilityValues.at(-1), false);
});

// A dashboard that declared the list screen may ask for Ori's own list of the
// Home's projects, under the same rules as for one project.
test("a dashboard on screen has Ori's own list opened, and is told nothing about it", async () => {
  const context = await twoDashboards();
  const { sent, showList, opened } = showingDashboard(context);
  const result = await showList();
  assert.deepEqual(result, { ok: true, result: {} });
  assert.deepEqual(sent, [{}]);
  assert.deepEqual(opened(), [{}], 'the list, at no song');
});

test('a Home with no list yet, or a list the server refuses, opens nothing', async () => {
  const context = await twoDashboards();
  const { state, showList, opened } = showingDashboard(context);
  state.refusal = 'list_not_started';
  const result = await showList();
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'list_not_started');
  assert.deepEqual(opened(), []);
});

test('the list is refused in the same order as one project, and reaches no server', async () => {
  const context = await twoDashboards();
  const { host, document } = context;
  const { sent, showList, opened, plugin } = showingDashboard(context);
  host.window.navigator = { userActivation: { isActive: true } };

  host.setInlineVisible(DASHBOARD_KEY);
  assert.equal((await showList()).error?.code, 'tab_not_open');
  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);

  // No press on the page is said before an open dialog is.
  document.querySelector = selector =>
    selector.includes('dialog[open]') ? new NodeFake('dialog') : null;
  document.activeElement = document.body;
  assert.equal((await showList()).error?.code, 'press_required');
  document.activeElement = plugin.frame;
  assert.equal((await showList()).error?.code, 'screen_busy');
  document.querySelector = () => null;

  host.window.navigator = { userActivation: { isActive: false } };
  assert.equal((await showList()).error?.code, 'press_required');
  assert.deepEqual(sent, [], 'a refused ask reached the server');
  assert.deepEqual(opened(), []);

  // The person left the page while the server answered.
  host.window.navigator = { userActivation: { isActive: true } };
  const base = host.fetch;
  host.fetch = async (path, options = {}) => {
    const answer = await base(path, options);
    if (path === '/api/workspace-surfaces/operations') document.activeElement = document.body;
    return answer;
  };
  assert.equal((await showList()).error?.code, 'press_required');
  assert.deepEqual(opened(), []);
});

// A dashboard that declared the home.fill screen may ask for Ori's own question
// about filling in the songs, under the same rules. It is told only that Ori
// showed it, never what the person answered.
test("a dashboard on screen has Ori's own fill question shown, and is told nothing of the answer", async () => {
  const context = await twoDashboards();
  const { sent, showFill, asked, opened } = showingDashboard(context);
  const result = await showFill();
  assert.deepEqual(result, { ok: true, result: {} });
  assert.deepEqual(sent, [{}]);
  assert.deepEqual(asked(), [{ workspaceId: context.host.workspaceId }]);
  assert.deepEqual(opened(), [], "the song list is not Ori's question");
});

test('nothing to fill, or a refused ask, shows no question', async () => {
  const context = await twoDashboards();
  const { state, showFill, asked } = showingDashboard(context);
  state.refusal = 'nothing_to_fill';
  const result = await showFill();
  assert.equal(result.error?.code, 'nothing_to_fill');
  assert.deepEqual(asked(), []);
});

test('the fill question is refused by the same press rule, before any server', async () => {
  const context = await twoDashboards();
  const { host, document } = context;
  const { sent, showFill, asked, plugin } = showingDashboard(context);
  host.window.navigator = { userActivation: { isActive: true } };

  host.setInlineVisible(DASHBOARD_KEY);
  assert.equal((await showFill()).error?.code, 'tab_not_open');
  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);

  // An ask on load or on a timer: no press on the page.
  document.activeElement = document.body;
  assert.equal((await showFill()).error?.code, 'press_required');
  document.activeElement = plugin.frame;
  host.window.navigator = { userActivation: { isActive: false } };
  assert.equal((await showFill()).error?.code, 'press_required');
  host.window.navigator = { userActivation: { isActive: true } };

  // Ori is already showing a dialog (its own question among them).
  document.querySelector = selector =>
    selector.includes('dialog[open]') ? new NodeFake('dialog') : null;
  assert.equal((await showFill()).error?.code, 'screen_busy');
  document.querySelector = () => null;
  assert.deepEqual(sent, [], 'a refused ask reached the server');
  assert.deepEqual(asked(), []);

  // The person left the page while the server answered.
  const base = host.fetch;
  host.fetch = async (path, options = {}) => {
    const answer = await base(path, options);
    if (path === '/api/workspace-surfaces/operations') document.activeElement = document.body;
    return answer;
  };
  assert.equal((await showFill()).error?.code, 'press_required');
  assert.deepEqual(asked(), []);
});

test("closing Ori's fill question tells the page that asked for it to read again, once", async () => {
  const context = await twoDashboards();
  const { host } = context;
  const { showFill, plugin } = showingDashboard(context);
  assert.equal((await showFill()).ok, true);
  const before = plugin.bridge.visibilityValues.length;
  host._boundScreenClosed();
  assert.equal(plugin.bridge.visibilityValues.length, before + 1);
  assert.equal(plugin.bridge.visibilityValues.at(-1), true);
  host._boundScreenClosed();
  assert.equal(plugin.bridge.visibilityValues.length, before + 1, 'and only once');

  // The question's own close is what calls it.
  const heard = [];
  const documentRef = new DocumentFake();
  documentRef.addEventListener = type => heard.push(type);
  new WorkspaceSurfaceHost({
    workspaceId: 'w',
    document: documentRef,
    fetch: async () => response(200, {})
  });
  assert.ok(heard.includes('ori:base-fill-closed'), `heard ${heard}`);
  assert.ok(heard.includes('ori:songs-closed'));
});

test("closing Ori's list tells the page that asked for it to read again", async () => {
  const context = await twoDashboards();
  const { host } = context;
  const { showList, plugin } = showingDashboard(context);
  assert.equal((await showList()).ok, true);
  const before = plugin.bridge.visibilityValues.length;
  host._boundScreenClosed();
  assert.equal(plugin.bridge.visibilityValues.length, before + 1);
  assert.equal(plugin.bridge.visibilityValues.at(-1), true);
});

// A page's frame can take the browser's focus for itself, so focus alone does
// not say the person pressed something on the page. The press that closes
// Ori's list is a press on Ori's page; a page that takes the focus back and
// asks again must not have the list reopened off it, every time it is closed.

// A browser that records presses per frame says, with each message, whether
// the person had just pressed something in the frame that sent it.
test('where the browser says which page was pressed, only a press on that page counts', async () => {
  const context = await twoDashboards();
  const { host } = context;
  const { sent, opened, plugin } = showingDashboard(context);
  host.window.MessageEvent = class {
    get userActivation() {
      return null;
    }
  };
  // The window's own record is fresh: the person just pressed Close in Ori's
  // list. The focus is in the page's frame (the page took it).
  host.window.navigator = { userActivation: { isActive: true } };
  const ask = pressed =>
    plugin.bridge.options.onRequest({
      type: 'ori.surface.operation.invoke',
      payload: { operation_id: 'home.project_list.show', input: {} },
      pressed
    });
  assert.equal((await ask(false)).error?.code, 'press_required', 'nobody pressed in the frame');
  // A page whose bridge does not ask the browser to say is not heard, and
  // nothing but the browser's own yes will do.
  for (const unsaid of [null, undefined, 'true', 1]) {
    assert.equal((await ask(unsaid)).error?.code, 'press_required');
  }
  assert.deepEqual(sent, [], 'a refused ask reached the server');
  assert.deepEqual(opened(), []);

  assert.deepEqual(await ask(true), { ok: true, result: {} });
  assert.deepEqual(opened(), [{}]);
});

// Elsewhere there is only the window's record, which a press anywhere sets.
test('where the browser cannot say, a press made in one of Ori’s dialogs is not a press on a page', async () => {
  const context = await twoDashboards();
  const { host, document } = context;
  const { showList, opened, plugin } = showingDashboard(context);
  host.window.navigator = { userActivation: { isActive: true } };
  let clock = 1000;
  host.now = () => clock;
  assert.equal((await showList()).ok, true);

  // The list is open and the person presses Close in it.
  document.querySelector = selector =>
    selector.includes('dialog[open]') ? new NodeFake('dialog') : null;
  host._boundDialogPress();
  document.querySelector = () => null;
  host._boundScreenClosed();

  // The page takes the focus back and asks at once, and again later: the
  // window still counts the Close press as fresh, and the focus is in the
  // frame, yet nobody pressed anything on the page.
  document.activeElement = plugin.frame;
  assert.equal((await showList()).error?.code, 'press_required');
  clock += 4999;
  assert.equal((await showList()).error?.code, 'press_required');
  assert.equal(opened().length, 1, 'the list was reopened off the press that closed it');

  // Once that press is stale, a fresh one is the person's own, on the page.
  clock += 1;
  assert.equal((await showList()).ok, true);
  assert.equal(opened().length, 2);

  // A press on Ori's page with no dialog open (a tab, say) starts no wait:
  // the person goes from the tab straight to a song on the page.
  host._boundDialogPress();
  assert.equal((await showList()).ok, true);
  assert.equal(opened().length, 3);
});

test('the catalog says when it has first answered, whether or not it could be read', async () => {
  const context = await twoDashboards();
  await context.host.catalogReady;
  assert.equal(context.host.catalogLoaded, true);

  const failing = new WorkspaceSurfaceHost({
    workspaceId: 'workspace-1',
    document: context.document,
    window: context.host.window,
    fetch: async () => response(500, { code: 'unavailable' })
  });
  let ready = false;
  void failing.catalogReady.then(() => {
    ready = true;
  });
  await Promise.resolve();
  assert.equal(ready, false, 'not before the catalog was asked');
  await failing.loadCatalog();
  await failing.catalogReady;
  assert.equal(failing.catalogLoaded, true);
  assert.deepEqual(failing.surfaces, []);
});

// Plugin dashboards PRD 31 and 34: a request whose key is missing or whose
// vault is locked gets Ori's own banner above the page, outside the frame.
// Resolving it on Ori's screen reloads only the page's frame, which then
// loads its data, and nothing the frame receives carries a key.
function keyedDashboard(context, refusal) {
  const base = context.host.fetch;
  const sent = [];
  let answer = refusal;
  context.host.fetch = async (path, options = {}) => {
    if (path === '/api/workspace-surfaces/operations') {
      const request = JSON.parse(options.body);
      if (request.operation_id === 'outside.fetch') {
        sent.push(request.input);
        return answer
          ? response(409, { code: answer, message: 'Refused for the test.' })
          : response(200, {
              output: { status: 200, content_type: 'text/plain', body: 'ok', reused: false }
            });
      }
    }
    return base(path, options);
  };
  const keyStates = { state: refusal === 'vault_locked' ? 'locked' : 'missing' };
  context.host.readKeys = async (_fetch, pluginId) => {
    assert.equal(pluginId, 'dashboard-demo');
    return {
      ok: true,
      keys: [
        {
          id: 'example',
          label: 'Example API key',
          host: 'api.example.com',
          header: 'Authorization',
          vault_name: 'Personal',
          ...keyStates
        }
      ],
      vaults: []
    };
  };
  const dialogs = [];
  context.host.openKeyDialog = async options => {
    dialogs.push(options);
    answer = '';
    keyStates.state = 'set';
    return true;
  };
  return { sent, dialogs, setAnswer: value => (answer = value), keyStates };
}

async function settle() {
  for (let index = 0; index < 3; index += 1) await new Promise(resolve => setTimeout(resolve, 0));
}

test('a missing key shows Ori’s Add key banner, and adding it reloads only the page', async () => {
  const context = await twoDashboards();
  const { host, pluginContainer } = context;
  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);
  const keyed = keyedDashboard(context, 'key_missing');
  const record = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  const userRecord = host.inlineMounts.get(DASHBOARD_KEY);

  const result = await record.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: {
      operation_id: 'outside.fetch',
      input: { url: 'https://api.example.com/', key: 'example' }
    }
  });
  assert.deepEqual(result, {
    ok: false,
    error: { code: 'key_missing', message: 'Refused for the test.' }
  });
  await settle();
  const banner = pluginContainer.children.find(child => child.className === 'plugin-key-banner');
  assert.ok(banner, 'no banner above the page');
  assert.equal(pluginContainer.children.indexOf(banner), 0, 'the banner is above the frame');
  assert.equal(banner.getAttribute('data-plugin-key-banner'), 'key_missing');
  assert.match(
    banner.children[0].textContent,
    /“Releases” needs your Example API key\. Ori sends it only to api\.example\.com\./
  );
  const action = banner.children[1];
  assert.equal(action.textContent, 'Add key');

  // A second refusal does not stack a second banner.
  await record.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: {
      operation_id: 'outside.fetch',
      input: { url: 'https://api.example.com/', key: 'example' }
    }
  });
  await settle();
  assert.equal(
    pluginContainer.children.filter(child => child.className === 'plugin-key-banner').length,
    1
  );

  action.emit('click');
  await settle();
  await settle();
  assert.equal(keyed.dialogs.length, 1);
  assert.equal(keyed.dialogs[0].pluginId, 'dashboard-demo');
  assert.equal(keyed.dialogs[0].keyId, 'example');
  assert.equal(keyed.dialogs[0].mode, '');
  const reloaded = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  assert.notEqual(reloaded, record, 'the page was not reloaded');
  assert.equal(record.bridge.destroyed, true);
  assert.equal(userRecord.bridge.destroyed, false, 'the user dashboard was reloaded too');
  assert.equal(
    pluginContainer.children.some(child => child.className === 'plugin-key-banner'),
    false,
    'the banner outlived the fix'
  );
  // The page asks again and gets its data.
  const again = await reloaded.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: {
      operation_id: 'outside.fetch',
      input: { url: 'https://api.example.com/', key: 'example' }
    }
  });
  assert.equal(again.ok, true);
  // The frame only ever named the key; nothing it received holds one.
  assert.deepEqual(keyed.sent.at(-1), { url: 'https://api.example.com/', key: 'example' });
});

test('a locked vault shows Ori’s Unlock banner and opens the unlock step', async () => {
  const context = await twoDashboards();
  const { host, pluginContainer } = context;
  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);
  const keyed = keyedDashboard(context, 'vault_locked');
  const record = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  await record.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: {
      operation_id: 'outside.fetch',
      input: { url: 'https://api.example.com/', key: 'example' }
    }
  });
  await settle();
  const banner = pluginContainer.children.find(child => child.className === 'plugin-key-banner');
  assert.equal(banner.getAttribute('data-plugin-key-banner'), 'vault_locked');
  assert.match(
    banner.children[0].textContent,
    /The vault “Personal” that keeps your Example API key is locked/
  );
  assert.equal(banner.children[1].textContent, 'Unlock');
  banner.children[1].emit('click');
  await settle();
  assert.equal(keyed.dialogs[0].mode, 'unlock');
});

test('a key fixed elsewhere clears the banner: a working request, or the Plugins page', async () => {
  const context = await twoDashboards();
  const { host, pluginContainer } = context;
  host.setInlineVisible(PLUGIN_DASHBOARD_KEY);
  const keyed = keyedDashboard(context, 'key_missing');
  let record = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  const ask = () =>
    record.bridge.options.onRequest({
      type: 'ori.surface.operation.invoke',
      payload: {
        operation_id: 'outside.fetch',
        input: { url: 'https://api.example.com/', key: 'example' }
      }
    });
  const bannerCount = () =>
    pluginContainer.children.filter(child => child.className === 'plugin-key-banner').length;
  await ask();
  await settle();
  assert.equal(bannerCount(), 1);
  keyed.setAnswer('');
  await ask();
  assert.equal(bannerCount(), 0, 'a request that worked kept the banner');

  // Added on the Plugins page in another tab: the page reloads by itself.
  keyed.setAnswer('key_missing');
  keyed.keyStates.state = 'missing';
  await ask();
  await settle();
  assert.equal(bannerCount(), 1);
  keyed.keyStates.state = 'set';
  await host._recheckKeyBanners();
  await settle();
  assert.equal(bannerCount(), 0);
  assert.notEqual(host.inlineMounts.get(PLUGIN_DASHBOARD_KEY), record, 'the page was not reloaded');
  record = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY);
  // Other refusals, and requests with no key, never draw a banner.
  keyed.setAnswer('key_not_declared');
  await ask();
  keyed.setAnswer('key_missing');
  await record.bridge.options.onRequest({
    type: 'ori.surface.operation.invoke',
    payload: { operation_id: 'outside.fetch', input: { url: 'https://api.example.com/' } }
  });
  await settle();
  assert.equal(bannerCount(), 0);
});

// PRD 16: a disabled or detached plugin leaves the catalog; an update changes
// its generation. Either way the open frame is closed, and only that one.
test('a plugin dashboard whose plugin changes or leaves is closed', async () => {
  const { host, pluginContainer } = await twoDashboards();
  const userBridge = host.inlineMounts.get(DASHBOARD_KEY).bridge;
  const pluginBridge = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY).bridge;

  host.surfaces = host.surfaces.map(surface =>
    surface.key === PLUGIN_DASHBOARD_KEY
      ? { ...surface, plugin: { ...surface.plugin, generation: '5' } }
      : surface
  );
  host._reconcileActiveSurface();
  await Promise.resolve();
  assert.equal(pluginBridge.destroyed, true, 'an updated plugin kept its old frame');
  assert.equal(find(pluginContainer, 'iframe'), null);
  assert.equal(userBridge.destroyed, false, 'the user dashboard was closed with the plugin');

  assert.equal(
    await host.mountInline(PLUGIN_DASHBOARD_KEY, pluginContainer, { probe: true }),
    true
  );
  const remounted = host.inlineMounts.get(PLUGIN_DASHBOARD_KEY).bridge;
  host.surfaces = host.surfaces.filter(surface => surface.key !== PLUGIN_DASHBOARD_KEY);
  host._reconcileActiveSurface();
  await Promise.resolve();
  assert.equal(remounted.destroyed, true, 'a disabled plugin kept its frame');
  assert.equal(host.inlineMounts.has(PLUGIN_DASHBOARD_KEY), false);
});

// PRD 15: a page Ori cannot serve is a failed mount, never a frame showing an
// error body. The session it opened is closed again.
test('a probed mount whose entry document is not served places no frame', async () => {
  const { host, calls } = makeHost();
  await host.loadCatalog();
  host.surfaces = [...host.surfaces, pluginDashboardSurface()];
  servingEntries(host, { entryStatus: 404, entryType: 'application/json' });
  const container = new NodeFake('div');
  assert.equal(await host.mountInline(PLUGIN_DASHBOARD_KEY, container, { probe: true }), false);
  assert.equal(find(container, 'iframe'), null);
  assert.equal(host.inlineMounts.size, 0);
  const closed = calls.filter(
    call => call.path === '/api/workspace-surfaces/sessions' && call.options.method === 'DELETE'
  );
  assert.equal(closed.length, 1, 'the refused mount left its session open');

  // A refused session is a failed mount too, not a thrown error.
  host.fetch = async () => response(404, { code: 'surface_unavailable', message: 'No.' });
  assert.equal(await host.mountInline(PLUGIN_DASHBOARD_KEY, container, { probe: true }), false);
});

// PRD 16: a plugin disabled on the Plugins page (another tab), a capability
// removed on this page, or simply coming back to the tab re-reads the catalog
// at once, which closes a frame whose plugin left.
test('plugin changes elsewhere re-read the catalog at once', async () => {
  const listeners = new Map();
  const documentRef = new DocumentFake();
  documentRef.visibilityState = 'visible';
  documentRef.addEventListener = (type, listener) => listeners.set(type, listener);
  const channels = [];
  class ChannelFake {
    constructor(name) {
      this.name = name;
      this.listeners = [];
      channels.push(this);
    }
    addEventListener(type, listener) {
      if (type === 'message') this.listeners.push(listener);
    }
    emit() {
      for (const listener of this.listeners) listener({ data: { type: 'plugins-changed' } });
    }
  }
  let catalogReads = 0;
  const host = new WorkspaceSurfaceHost({
    workspaceId: 'workspace-1',
    document: documentRef,
    window: { CustomEvent: CustomEventFake },
    BroadcastChannel: ChannelFake,
    Bridge: BridgeFake,
    schedule: () => 0,
    cancelSchedule() {},
    fetch: async path => {
      if (path.endsWith('/surfaces')) catalogReads += 1;
      return response(200, { surfaces: [] });
    }
  });
  assert.equal(channels.length, 1);
  assert.equal(channels[0].name, 'ori-plugins');

  // Nothing is re-read before the first load.
  channels[0].emit();
  await Promise.resolve();
  assert.equal(catalogReads, 0);

  await host.loadCatalog();
  assert.equal(catalogReads, 1);
  channels[0].emit();
  await host.loading;
  assert.equal(catalogReads, 2, 'a plugin change did not re-read the catalog');

  listeners.get('ori:capabilities-changed')();
  await host.loading;
  assert.equal(catalogReads, 3, 'a capability change did not re-read the catalog');

  host.setDocumentVisible(false);
  host.setDocumentVisible(true);
  await host.loading;
  assert.equal(catalogReads, 4, 'returning to the tab did not re-read the catalog');
  host.setDocumentVisible(true);
  await host.loading;
  assert.equal(catalogReads, 4, 'staying visible re-read the catalog');
});
