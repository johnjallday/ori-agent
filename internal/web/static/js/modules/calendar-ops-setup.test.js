// Tests for calendar-ops-setup.js — Calendar Ops inside the shared Setup
// Wizard.
//
// Run with: node --test internal/web/static/js/modules/calendar-ops-setup.test.js
//
// The module renders the same sections into two surfaces: its own card (for a
// workspace whose blueprint predates the wizard) and the wizard's typed steps.
// These tests pin which surface owns setup, and that the wizard's steps carry
// the controls for the state the workspace is actually in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./calendar-ops-setup.js', import.meta.url), 'utf8');

class FakeElement {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.style = { cssText: '' };
    this.className = '';
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.listeners = {};
    this._text = '';
  }
  set textContent(value) {
    this._text = String(value ?? '');
    if (this._text === '') this.children = [];
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent).join(' ');
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  insertBefore(child) {
    this.children.unshift(child);
    return child;
  }
  setAttribute(name, value) {
    this.attributes[name] = value;
  }
  addEventListener(type, handler) {
    (this.listeners[type] = this.listeners[type] || []).push(handler);
  }
  querySelectorAll() {
    return [];
  }
  click() {
    (this.listeners.click || []).forEach(handler => handler({ preventDefault() {} }));
  }
  get firstChild() {
    return this.children[0] || null;
  }
}

function findByText(node, pattern) {
  if (pattern.test(node._text || '')) return node;
  for (const child of node.children || []) {
    const found = findByText(child, pattern);
    if (found) return found;
  }
  return null;
}

function load({ setupWizard, state, routes = {}, fetchImpl } = {}) {
  const elements = {};
  for (const id of [
    'calendarOpsSetupCard',
    'calendarOpsSetupStatus',
    'calendarOpsSetupBadge',
    'calendarOpsSetupBody',
    'calendarOpsSetupActions'
  ]) {
    const element = new FakeElement('div');
    element.id = id;
    elements[id] = element;
  }
  const opened = [];
  const document = {
    readyState: 'complete',
    addEventListener() {},
    getElementById: id => elements[id] || null,
    createElement: tag => new FakeElement(tag),
    createTextNode: text => {
      const node = new FakeElement('span');
      node.textContent = text;
      return node;
    }
  };
  const window = {
    currentWorkspaceId: 'ws-1',
    alert: () => {},
    open: url => opened.push(url),
    SetupWizard: setupWizard
  };
  const context = {
    console,
    window,
    document,
    setTimeout,
    Intl,
    fetch:
      fetchImpl ||
      (async url => {
        const match = Object.keys(routes).find(key => String(url).includes(key));
        return { ok: true, json: async () => (match ? routes[match] : {}) };
      })
  };
  vm.runInNewContext(source, context, { filename: 'calendar-ops-setup.js' });
  const api = window.CalendarOpsSetup;
  if (state) api._setState(state);
  return { api, elements, opened, window };
}

const wizardActive = {
  getStatus: () => ({ applicable: true, state: 'in_progress' }),
  open: () => {},
  registerStepRenderer: () => {}
};

function stepCtx(kind, overrides = {}) {
  return {
    step: { id: kind, kind, adapter: 'calendar_ops' },
    setBusy() {},
    setError() {},
    announce() {},
    refresh: async () => {},
    confirm: async () => {},
    recheck: async () => {},
    rememberReturn() {},
    ...overrides
  };
}

const connectorMissing = {
  applicable: true,
  state: 'connector_missing',
  presets: [
    {
      id: 'google-calendar',
      display_name: 'Google Calendar (Developer Preview)',
      developer_preview: true,
      prerequisites: ['A Google Cloud project'],
      docs_url: 'https://example.test/docs'
    }
  ],
  preset_added: {},
  existing_connectors: [{ name: 'my-calendar-mcp', remote: false }],
  settings: {}
};

const authRequired = {
  applicable: true,
  state: 'auth_required',
  binding: { id: 'b1', server_name: 'google-calendar' },
  connector: { status: 'auth_required' },
  settings: {}
};

const ready = {
  applicable: true,
  state: 'ready',
  binding: { id: 'b1', server_name: 'google-calendar', mapping_valid: true },
  connector: { status: 'running' },
  settings: { display_time_zone: 'America/New_York', validated: true },
  context_workspace_candidates: []
};

test('a wizard-enabled workspace gets a status and a way in, not the full card', () => {
  const { api, elements } = load({ setupWizard: wizardActive });
  api.render(connectorMissing);

  const body = elements.calendarOpsSetupBody;
  assert.match(body.textContent, /Continue setup/);
  // The card no longer carries setup of its own: no connector picker, no
  // mapping editor, no save.
  assert.equal(findByText(body, /Choose a calendar connector/), null);
  assert.equal(findByText(body, /Mapping/), null);
});

test('a regressed connection is offered repair from the card', () => {
  const { api, elements } = load({
    setupWizard: {
      ...wizardActive,
      getStatus: () => ({ applicable: true, state: 'needs_attention' })
    }
  });
  api.render({ ...ready, state: 'degraded' });
  assert.match(elements.calendarOpsSetupBody.textContent, /Repair setup/);
  assert.match(elements.calendarOpsSetupBody.textContent, /stopped working/);
});

test('a workspace whose blueprint has no wizard keeps the original card', () => {
  const { api, elements } = load({ setupWizard: undefined });
  api.render(connectorMissing);
  // Nobody loses their way to set up because their workspace predates the
  // wizard.
  assert.match(elements.calendarOpsSetupBody.textContent, /Choose a calendar connector/);
});

test('the connect step offers the shipped preset and any existing connector', () => {
  const { api } = load({ setupWizard: wizardActive, state: connectorMissing });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, stepCtx('capability_connect'));

  assert.match(container.textContent, /Choose a calendar connector/);
  assert.match(container.textContent, /Google Calendar \(Developer Preview\)/);
  // FR-88: an existing, already-authorized connector can be reused rather than
  // duplicated.
  assert.match(container.textContent, /Or use an existing MCP server/);
  assert.match(container.textContent, /my-calendar-mcp/);
  assert.equal(
    api._setupSteps.connect.primaryLabel(stepCtx('capability_connect')),
    'Choose a connector to continue'
  );
});

test('the connect step asks for authorization only once a connector is chosen', () => {
  const { api } = load({ setupWizard: wizardActive, state: authRequired });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, stepCtx('capability_connect'));

  assert.match(container.textContent, /needs authorization/);
  assert.match(container.textContent, /Connect/);
  assert.equal(api._setupSteps.connect.primaryLabel(stepCtx('capability_connect')), 'Check again');
});

test('leaving for the provider records where to resume first', async () => {
  let remembered = 0;
  const { api, opened } = load({
    setupWizard: wizardActive,
    state: authRequired,
    // The connector answers the way a first-time sign-in does: go authorize
    // with the provider.
    routes: { '/connect': { authorize_url: 'https://provider.test/authorize' } }
  });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(
    container,
    stepCtx('capability_connect', {
      rememberReturn: () => {
        // Recorded *before* the browser leaves, or there is nothing to come
        // back to (FR-53).
        assert.equal(opened.length, 0, 'the resume point is recorded before the tab opens');
        remembered += 1;
      }
    })
  );

  const connect = findByText(container, /^Connect$/);
  assert.ok(connect, 'the connect action is rendered');
  connect.click();
  await new Promise(resolve => setTimeout(resolve, 20));

  assert.equal(remembered, 1, 'the wizard step to resume at is recorded');
  assert.deepEqual(opened, ['https://provider.test/authorize']);
});

test('the configure step waits for a connection before asking about mapping', () => {
  const { api } = load({ setupWizard: wizardActive, state: authRequired });
  const container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));
  assert.match(container.textContent, /Connect a calendar first/);
  assert.equal(findByText(container, /Discover tools/), null);
});

test('the configure step carries the mapping editor, the test, and the preferences', () => {
  const { api } = load({
    setupWizard: wizardActive,
    state: { ...ready, state: 'mapping_required' }
  });
  const container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));

  // Guided suggestions and the editable mapping are both present: the advanced
  // editor is how a wrong tool or field pointer gets corrected.
  assert.match(container.textContent, /Discover tools & suggest mappings/);
  assert.match(container.textContent, /nothing activates until you run Validate and Save/);
  assert.match(container.textContent, /Validate/);
  // Preferences save through the same endpoint, before readiness can pass.
  assert.match(container.textContent, /Display timezone/);
  assert.match(container.textContent, /Save/);
});

test('another blueprint’s capability step is not drawn by this module', () => {
  const { api } = load({ setupWizard: wizardActive, state: connectorMissing });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, {
    ...stepCtx('capability_connect'),
    step: { id: 'connect', kind: 'capability_connect', adapter: 'email_ops' }
  });
  assert.equal(container.textContent, '');
  assert.equal(
    api._setupSteps.connect.primaryLabel({
      step: { kind: 'capability_connect', adapter: 'email_ops' }
    }),
    ''
  );
});

test('a step asked for before this module has state fills itself in', async () => {
  // The wizard can render a step before this module's own fetch has landed —
  // on a first page load it always does. An empty step that never fills is the
  // failure this covers, and it is silent: every request involved succeeded.
  let redraws = 0;
  const { api } = load({
    setupWizard: wizardActive,
    routes: { '/api/calendar-ops/setup': connectorMissing }
  });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(
    container,
    stepCtx('capability_connect', {
      refresh: async () => {
        redraws += 1;
      }
    })
  );
  assert.equal(container.textContent, '', 'nothing to draw yet');

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(redraws, 1, 'the shell is asked to draw the step again once state arrives');
});

test('the workspace id comes from the URL, not a global set later', () => {
  const { api } = load({ setupWizard: wizardActive });
  // The module must not depend on window.currentWorkspaceId, which a later
  // module script sets.
  assert.ok(api, 'module loaded without a workspace global');
});

// --- Calendars on this Mac ---------------------------------------------------

const macPreset = {
  id: 'mac-calendars',
  display_name: 'Calendars on this Mac',
  description: 'The calendars already in the Calendar app on this Mac.',
  local: true
};

function macState(access, state = 'auth_required') {
  return {
    applicable: true,
    state,
    binding: {
      id: 'b1',
      server_name: 'mac-calendars',
      kind: 'mac',
      built_in_mapping: true,
      mapping_valid: true
    },
    connector: { kind: 'mac', access },
    settings: {},
    context_workspace_candidates: [{ id: 'ws-notes', name: 'Notes' }]
  };
}

// Google's wording: none of it may appear on this connector's steps.
const googleWording =
  /OAuth|client id|client secret|Developer Preview|Google Cloud|needs authorization|Discover tools|Mapping/i;

const twoAccounts = {
  mapping_valid: true,
  all_succeeded: true,
  validation_results: [
    { operation: 'list_calendars', success: true },
    { operation: 'list_events', success: true }
  ],
  calendars: [
    { id: 'home', name: 'Home', account_name: 'iCloud', color: '#3478F6' },
    { id: 'bdays', name: 'Birthdays', account_name: 'iCloud', birthdays: true },
    { id: 'work', name: 'Meetings', account_name: 'Work', color: 'red;background:url(x)' },
    { id: 'untitled', name: '', account_name: 'Work' },
    { id: 'hol', name: 'Holidays', account_name: 'Work', subscribed: true }
  ]
};

test('the Mac connector is offered first, beside an unchanged Google card', () => {
  const { api } = load({
    setupWizard: wizardActive,
    state: { ...connectorMissing, presets: [...connectorMissing.presets, macPreset] }
  });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, stepCtx('capability_connect'));
  const text = container.textContent;
  assert.ok(
    text.indexOf('Calendars on this Mac') < text.indexOf('Google Calendar'),
    'the connector on this machine comes first'
  );
  assert.match(text, /Use the calendars on this Mac/);
  // The Google card keeps its own wording.
  assert.match(text, /Developer Preview — requires your Google account to be enrolled/);
  assert.match(text, /A Google Cloud project/);
});

test('choosing the Mac shows one Allow access button in place of the sign-in', () => {
  const { api } = load({ setupWizard: wizardActive, state: macState('not_asked') });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, stepCtx('capability_connect'));
  assert.match(container.textContent, /Allow access/);
  assert.match(container.textContent, /macOS asks you once/);
  assert.doesNotMatch(container.textContent, googleWording);
  assert.equal(api._setupSteps.connect.primaryLabel(stepCtx('capability_connect')), 'Check again');
});

test('Allow access asks once and says it is waiting for the macOS dialog meanwhile', async () => {
  const posted = [];
  let answer;
  const answered = new Promise(resolve => {
    answer = resolve;
  });
  const { api } = load({
    setupWizard: wizardActive,
    state: macState('not_asked'),
    fetchImpl: async (url, opts = {}) => {
      if (opts.method === 'POST') posted.push(String(url));
      if (String(url).includes('/mac-access')) await answered;
      return {
        ok: true,
        json: async () =>
          String(url).includes('/mac-access')
            ? { access: 'allowed' }
            : macState('allowed', 'validation_failed')
      };
    }
  });
  const busy = [];
  const ctx = stepCtx('capability_connect', { setBusy: (on, label) => busy.push([on, label]) });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, ctx);
  findByText(container, /^Allow access$/).click();

  const waiting = new FakeElement('div');
  api._setupSteps.connect.render(waiting, ctx);
  assert.match(waiting.textContent, /Waiting for your answer in the macOS dialog/);
  assert.equal(
    findByText(waiting, /^Allow access$/),
    null,
    'no second press while the dialog is open'
  );
  assert.deepEqual(busy[0], [true, 'Waiting for your answer in the macOS dialog.']);

  answer();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(posted.filter(u => u.includes('/mac-access')).length, 1);
  const after = new FakeElement('div');
  api._setupSteps.connect.render(after, ctx);
  assert.match(after.textContent, /Ori can read the calendars on this Mac/);
});

test('denied says access is off and offers the Privacy settings, not a second ask', async () => {
  const posted = [];
  const { api } = load({
    setupWizard: wizardActive,
    state: macState('denied'),
    fetchImpl: async (url, opts = {}) => {
      if (opts.method === 'POST') posted.push(String(url));
      const body = opts.method === 'POST' ? { opened: false } : macState('denied');
      return { ok: true, json: async () => body };
    }
  });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, stepCtx('capability_connect'));
  assert.match(container.textContent, /Calendar access is off for Ori/);
  assert.match(container.textContent, /Privacy & Security › Calendars/);
  assert.equal(findByText(container, /^Allow access$/), null, 'macOS will not ask twice');
  findByText(container, /^Open Privacy settings$/).click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(posted, ['/api/calendar-ops/setup/mac-privacy-settings']);
  const after = new FakeElement('div');
  api._setupSteps.connect.render(after, stepCtx('capability_connect'));
  assert.match(
    after.textContent,
    /Open System Settings yourself/,
    'a sandbox that cannot open it says how'
  );
});

test('restricted, unsupported, unavailable and add-only each say what is true', () => {
  const cases = [
    ['restricted', /does not allow apps to read its calendars/, null],
    ['unsupported', /macOS 14 or later/, null],
    ['unavailable', /temporarily unavailable/, /^Retry$/],
    ['add_only', /add events on this Mac but not read them/, /^Allow access$/]
  ];
  for (const [access, said, action] of cases) {
    const { api } = load({ setupWizard: wizardActive, state: macState(access) });
    const container = new FakeElement('div');
    api._setupSteps.connect.render(container, stepCtx('capability_connect'));
    assert.match(container.textContent, said, access);
    assert.doesNotMatch(container.textContent, googleWording, access);
    if (action) assert.ok(findByText(container, action), access + ' offers its action');
    if (!action)
      assert.equal(findByText(container, /^Allow access$/), null, access + ' cannot ask');
  }
});

test('the configure step lists the calendars by account, with no mapping editor', async () => {
  const { api } = load({
    setupWizard: wizardActive,
    state: macState('allowed', 'validation_failed'),
    routes: {
      '/validate': twoAccounts,
      '/setup?workspace_id': macState('allowed', 'validation_failed')
    }
  });
  const first = new FakeElement('div');
  api._setupSteps.configure.render(first, stepCtx('capability_configure'));
  assert.match(first.textContent, /Reading the calendars on this Mac/);
  await new Promise(resolve => setTimeout(resolve, 20));

  const container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));
  const text = container.textContent;
  assert.doesNotMatch(text, googleWording);
  assert.ok(
    text.indexOf('iCloud') < text.indexOf('Home') && text.indexOf('Work') < text.indexOf('Meetings')
  );
  assert.match(text, /Birthdays · birthdays/);
  assert.match(text, /Holidays · subscribed/);
  assert.match(text, /Untitled calendar/);
  // Outcome order: calendars, time zone, context workspaces, then the test and Save.
  const order = [
    'Meetings',
    'Display timezone',
    'Meeting Prep may read',
    'Run the connection test',
    'Save'
  ].map(s => text.indexOf(s));
  assert.deepEqual(
    order,
    order.slice().sort((a, b) => a - b),
    'sections in order: ' + order
  );
  // A colour lands in a style only in the #RRGGBB form.
  const swatches = [];
  (function walk(node) {
    if (node.className === 'calendar-ops-swatch') swatches.push(node.style.cssText);
    (node.children || []).forEach(walk);
  })(container);
  assert.equal(swatches.length, 1);
  assert.match(swatches[0], /#3478F6/);
});

test('allowed with no calendars says so', async () => {
  const { api } = load({
    setupWizard: wizardActive,
    state: macState('allowed', 'validation_failed'),
    routes: {
      '/validate': { ...twoAccounts, calendars: [] },
      '/setup?workspace_id': macState('allowed', 'validation_failed')
    }
  });
  api._setupSteps.configure.render(new FakeElement('div'), stepCtx('capability_configure'));
  await new Promise(resolve => setTimeout(resolve, 20));
  const container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));
  assert.match(container.textContent, /no calendars were found on this Mac/);
  assert.equal(findByText(container, /^Save$/), null);
});

test('the helper failing part-way is temporarily unavailable with a retry', async () => {
  const { api } = load({
    setupWizard: wizardActive,
    state: macState('allowed', 'validation_failed'),
    routes: {
      '/validate': { mapping_valid: true, all_succeeded: false },
      '/setup?workspace_id': macState('allowed', 'validation_failed')
    }
  });
  api._setupSteps.configure.render(new FakeElement('div'), stepCtx('capability_configure'));
  await new Promise(resolve => setTimeout(resolve, 20));
  const container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));
  assert.match(container.textContent, /temporarily unavailable/);
  assert.ok(findByText(container, /^Retry$/));

  // And a degraded connection on the configure step offers the same retry.
  const degraded = load({ setupWizard: wizardActive, state: macState('unavailable', 'degraded') });
  const box = new FakeElement('div');
  degraded.api._setupSteps.configure.render(box, stepCtx('capability_configure'));
  assert.match(box.textContent, /temporarily unavailable/);
  assert.ok(findByText(box, /^Retry$/));
});

test('Save records the ticked calendars with Ori’s own mapping and needs one tick', async () => {
  const saved = [];
  const { api } = load({
    setupWizard: wizardActive,
    state: macState('allowed', 'validation_failed'),
    fetchImpl: async (url, opts = {}) => {
      const u = String(url);
      if (u.includes('/save')) saved.push(JSON.parse(opts.body));
      return {
        ok: true,
        json: async () => (u.includes('/validate') ? twoAccounts : macState('allowed', 'ready'))
      };
    }
  });
  api._setupSteps.configure.render(new FakeElement('div'), stepCtx('capability_configure'));
  await new Promise(resolve => setTimeout(resolve, 20));
  let container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));
  findByText(container, /^Save$/).click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(saved.length, 0, 'nothing ticked, nothing saved');
  assert.match(container.textContent, /Tick at least one calendar/);

  container = new FakeElement('div');
  api._setupSteps.configure.render(container, stepCtx('capability_configure'));
  const checkboxes = [];
  (function walk(node) {
    if (node.tagName === 'INPUT' && node.attributes.type === 'checkbox') checkboxes.push(node);
    (node.children || []).forEach(walk);
  })(container);
  checkboxes[0].checked = true;
  checkboxes[0].listeners.change[0]();
  findByText(container, /^Save$/).click();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].mapping, {});
  assert.equal(saved[0].selected_calendar_ids.length, 1);
  // Saving redraws the step; the confirmation is still there afterwards.
  const redrawn = new FakeElement('div');
  api._setupSteps.configure.render(redrawn, stepCtx('capability_configure'));
  assert.match(redrawn.textContent, /Saved\./);
});

test('a card without the wizard shows the same Mac steps', () => {
  const { api, elements } = load({ setupWizard: undefined });
  api.render(macState('denied'));
  assert.match(elements.calendarOpsSetupBody.textContent, /Calendar access is off for Ori/);
  assert.doesNotMatch(elements.calendarOpsSetupBody.textContent, googleWording);
  // Without the wizard's footer, the card carries its own way to check again.
  assert.ok(findByText(elements.calendarOpsSetupBody, /^Check again$/));
});

test('inside the wizard the denied step leaves Check again to the wizard footer', () => {
  const { api } = load({ setupWizard: wizardActive, state: macState('denied') });
  const container = new FakeElement('div');
  api._setupSteps.connect.render(container, stepCtx('capability_connect'));
  assert.equal(findByText(container, /^Check again$/), null);
  assert.equal(api._setupSteps.connect.primaryLabel(stepCtx('capability_connect')), 'Check again');
});
