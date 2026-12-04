import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MODE,
  parseWorkspaceURLState,
  serializeWorkspaceURLState,
  sanitizeWorkspaceURLState,
  statesEqual,
  resolveEffectiveMode,
  buildReturnTarget,
  isSafeReturnTarget,
  buildWorkspaceURL,
  isPluginDashboardMode,
  pluginDashboardMode
} from './workspace-url-state.js';

test('parseWorkspaceURLState reads all canonical params (FR80)', () => {
  const s = parseWorkspaceURLState('?mode=map&panel=tasks&task=t1&agent=writer&run=t1&role=lead');
  assert.deepEqual(s, {
    mode: 'map',
    panel: 'tasks',
    task: 't1',
    agent: 'writer',
    run: 't1',
    role: 'lead'
  });
});

test('parseWorkspaceURLState rejects an unknown mode value rather than reusing the retired view param (FR81)', () => {
  assert.equal(parseWorkspaceURLState('?mode=grid').mode, null);
  assert.equal(
    parseWorkspaceURLState('?view=command').mode,
    null,
    'the legacy view param is not read at all'
  );
});

test('parseWorkspaceURLState handles an empty/missing query string', () => {
  assert.deepEqual(parseWorkspaceURLState(''), {
    mode: null,
    panel: '',
    task: '',
    agent: '',
    run: '',
    role: ''
  });
  assert.deepEqual(parseWorkspaceURLState(undefined), {
    mode: null,
    panel: '',
    task: '',
    agent: '',
    run: '',
    role: ''
  });
});

test('serializeWorkspaceURLState omits empty fields and round-trips', () => {
  const state = { mode: MODE.MAP, panel: 'tasks', task: 't1', agent: '', run: '' };
  const q = serializeWorkspaceURLState(state);
  assert.equal(q, 'mode=map&panel=tasks&task=t1');
  assert.deepEqual(parseWorkspaceURLState(q), {
    mode: 'map',
    panel: 'tasks',
    task: 't1',
    agent: '',
    run: '',
    role: ''
  });
  assert.equal(
    serializeWorkspaceURLState({ mode: MODE.MAP, role: 'portfolio_manager' }),
    'mode=map&role=portfolio_manager'
  );
});

test('serializeWorkspaceURLState drops an invalid mode rather than emitting it', () => {
  const q = serializeWorkspaceURLState({ mode: 'bogus', task: 't1' });
  assert.equal(q, 'task=t1');
});

test('sanitizeWorkspaceURLState keeps only values present in the loaded context (FR91)', () => {
  const context = { validTaskIds: ['t1', 't2'], validAgentKeys: ['writer'] };
  const { state, dropped } = sanitizeWorkspaceURLState(
    { mode: MODE.MAP, panel: 'tasks', task: 't1', agent: 'writer', run: 't9' },
    context
  );
  assert.deepEqual(state, {
    mode: MODE.MAP,
    panel: 'tasks',
    task: 't1',
    agent: 'writer',
    run: '',
    role: ''
  });
  assert.deepEqual(dropped, ['run']);
});

test('sanitizeWorkspaceURLState keeps a role only when the loaded roster has it', () => {
  const context = { validRoleIds: ['portfolio_manager'] };
  assert.equal(
    sanitizeWorkspaceURLState({ role: 'portfolio_manager' }, context).state.role,
    'portfolio_manager'
  );
  const stale = sanitizeWorkspaceURLState({ role: 'deleted_role' }, context);
  assert.equal(stale.state.role, '');
  assert.deepEqual(stale.dropped, ['role']);
  const unloaded = sanitizeWorkspaceURLState({ role: 'portfolio_manager' }, {});
  assert.equal(unloaded.state.role, '', 'no roster, no role');
  assert.equal(statesEqual({ role: 'a' }, { role: 'b' }), false);
  assert.equal(statesEqual({ role: '' }, {}), true);
});

test('sanitizeWorkspaceURLState drops a stale task and a stale agent independently', () => {
  const context = { validTaskIds: ['t1'], validAgentKeys: ['writer'] };
  const { state, dropped } = sanitizeWorkspaceURLState(
    { task: 'deleted-task', agent: 'gone-agent', panel: 'tasks' },
    context
  );
  assert.equal(state.task, '');
  assert.equal(state.agent, '');
  assert.equal(state.panel, 'tasks');
  assert.deepEqual(dropped.sort(), ['agent', 'task']);
});

test('sanitizeWorkspaceURLState drops an unknown panel value', () => {
  const { state, dropped } = sanitizeWorkspaceURLState({ panel: 'inventory' }, {});
  assert.equal(state.panel, '');
  assert.deepEqual(dropped, ['panel']);
});

// The Plans page tells a workspace with structured planning off where to turn
// it on, and links there with ?panel=settings. When `settings` was not a valid
// panel the param was sanitized away, so the link landed on the workspace with
// a "some link details were out of date and were ignored" toast and no
// settings anywhere in view — the exact dead end this pins shut.
test('sanitizeWorkspaceURLState accepts panel=settings (the Plans page deep link)', () => {
  const { state, dropped } = sanitizeWorkspaceURLState({ panel: 'settings' }, {});
  assert.equal(state.panel, 'settings');
  assert.deepEqual(dropped, []);
});

// Today's File Janitor line links to ?panel=file-janitor&tab=history. That
// panel belongs to the capability console, which reads it itself; the page must
// neither open a drawer for it nor toast that the link was out of date.
test('sanitizeWorkspaceURLState leaves capability console panels alone without a stale notice', () => {
  // `assistant` is the assistant drawer's open request (a Home's hand-off link),
  // `songs` a Home's Songs dialog (home-songs-list B14).
  for (const panel of ['file-janitor', 'calendar', 'backup-recovery', 'assistant', 'songs']) {
    const { state, dropped } = sanitizeWorkspaceURLState({ panel }, {});
    assert.equal(state.panel, '', `${panel} opened a workspace drawer`);
    assert.deepEqual(dropped, [], `${panel} was reported as out of date`);
  }
});

test('a view change keeps the Songs dialog request until the dialog takes it', () => {
  assert.equal(
    buildWorkspaceURL('/workspaces/home', { mode: 'files' }, '?panel=songs&song=s-1&tab=files'),
    '/workspaces/home?panel=songs&song=s-1&tab=files&mode=files'
  );
});

test('sanitizeWorkspaceURLState allows panel=tasks with no task id (drawer opens without a restored preview)', () => {
  const { state, dropped } = sanitizeWorkspaceURLState({ panel: 'tasks' }, { validTaskIds: [] });
  assert.equal(state.panel, 'tasks');
  assert.equal(state.task, '');
  assert.deepEqual(dropped, []);
});

test('sanitizeWorkspaceURLState accepts panel=backlog (global Map deep link, FR59)', () => {
  const { state, dropped } = sanitizeWorkspaceURLState(
    { panel: 'backlog', task: 'b1' },
    { validBacklogIds: ['b1', 'b2'] }
  );
  assert.equal(state.panel, 'backlog');
  assert.equal(state.task, 'b1');
  assert.deepEqual(dropped, []);
});

test('sanitizeWorkspaceURLState validates task against validBacklogIds (not validTaskIds) when panel=backlog', () => {
  const { state, dropped } = sanitizeWorkspaceURLState(
    { panel: 'backlog', task: 't1' },
    { validTaskIds: ['t1'], validBacklogIds: ['b1'] }
  );
  assert.equal(state.task, '', 'a Ready task id is not a valid Backlog item id');
  assert.deepEqual(dropped, ['task']);
});

test('sanitizeWorkspaceURLState validates task against validTaskIds (not validBacklogIds) when panel=tasks', () => {
  const { state, dropped } = sanitizeWorkspaceURLState(
    { panel: 'tasks', task: 'b1' },
    { validTaskIds: ['t1'], validBacklogIds: ['b1'] }
  );
  assert.equal(state.task, '', 'a Backlog item id is not a valid Ready task id');
  assert.deepEqual(dropped, ['task']);
});

test('sanitizeWorkspaceURLState falls back run validation to validTaskIds when validRunTaskIds is omitted', () => {
  const { state } = sanitizeWorkspaceURLState({ run: 't1' }, { validTaskIds: ['t1'] });
  assert.equal(state.run, 't1');
});

test('statesEqual treats equivalent states as equal regardless of key order/omission (FR86)', () => {
  assert.equal(
    statesEqual({ mode: 'map', task: 't1' }, { mode: 'map', task: 't1', agent: '' }),
    true
  );
  assert.equal(statesEqual({ mode: 'map' }, { mode: 'details' }), false);
  assert.equal(statesEqual(null, {}), true);
});

test('resolveEffectiveMode: URL wins over local preference, which wins over the default (FR85)', () => {
  assert.equal(resolveEffectiveMode(MODE.MAP, MODE.DETAILS), MODE.MAP);
  assert.equal(resolveEffectiveMode(null, MODE.MAP), MODE.MAP);
  assert.equal(resolveEffectiveMode(null, null), MODE.DETAILS);
  assert.equal(
    resolveEffectiveMode('bogus', MODE.MAP),
    MODE.MAP,
    'an invalid URL mode falls through to the preference'
  );
});

// A user dashboard view is shareable and reload-safe. This module cannot know
// whether a given workspace has a dashboard, so it only validates the shape;
// workspace-command.js drops the mode when the workspace has no dashboard.
test('the dashboard view mode round-trips through the URL', () => {
  assert.equal(parseWorkspaceURLState('?mode=dashboard').mode, MODE.DASHBOARD);
  assert.equal(serializeWorkspaceURLState({ mode: MODE.DASHBOARD }), 'mode=dashboard');
  assert.equal(resolveEffectiveMode(MODE.DASHBOARD, MODE.MAP), MODE.DASHBOARD);
  assert.equal(sanitizeWorkspaceURLState({ mode: MODE.DASHBOARD }).state.mode, MODE.DASHBOARD);
  // Tickets has never been URL-addressable and is unchanged by this feature.
  assert.equal(parseWorkspaceURLState('?mode=tickets').mode, null);
});

// A plugin dashboard tab survives reload and sharing as `plugin:<id>`. Only
// the shape is checked here; the page drops it if the plugin is not attached.
test('a plugin dashboard view mode round-trips through the URL', () => {
  assert.equal(pluginDashboardMode('dashboard-demo'), 'plugin:dashboard-demo');
  assert.equal(parseWorkspaceURLState('?mode=plugin:dashboard-demo').mode, 'plugin:dashboard-demo');
  assert.equal(
    serializeWorkspaceURLState({ mode: 'plugin:dashboard-demo' }),
    'mode=plugin%3Adashboard-demo'
  );
  assert.equal(resolveEffectiveMode('plugin:dashboard-demo', MODE.MAP), 'plugin:dashboard-demo');
  for (const malformed of [
    'plugin:',
    'plugin:Upper',
    'plugin:a b',
    'plugin:../x',
    'plugin:' + 'a'.repeat(65),
    'plugins:x',
    'user:ori.dashboard'
  ]) {
    assert.equal(isPluginDashboardMode(malformed), false, malformed);
    assert.equal(parseWorkspaceURLState('?mode=' + encodeURIComponent(malformed)).mode, null);
  }
  assert.equal(pluginDashboardMode('Bad Id'), '');
});

test('buildReturnTarget produces a relative, workspace-scoped path (FR92)', () => {
  const target = buildReturnTarget('ws-1', { mode: MODE.MAP, panel: 'tasks', task: 't1' });
  assert.equal(target, '/workspaces/ws-1?mode=map&panel=tasks&task=t1');
});

test('buildReturnTarget with no extra state is just the workspace path', () => {
  assert.equal(buildReturnTarget('ws-1', {}), '/workspaces/ws-1');
});

test('buildReturnTarget returns empty for a missing workspace id', () => {
  assert.equal(buildReturnTarget('', { mode: MODE.MAP }), '');
});

test("isSafeReturnTarget accepts only this workspace's relative path (FR93)", () => {
  assert.equal(isSafeReturnTarget('/workspaces/ws-1', 'ws-1'), true);
  assert.equal(isSafeReturnTarget('/workspaces/ws-1?mode=map', 'ws-1'), true);
  assert.equal(isSafeReturnTarget('/workspaces/ws-1/task/t9', 'ws-1'), true);
});

test('isSafeReturnTarget rejects absolute URLs, protocol-relative links, and cross-workspace paths (open-redirect guard)', () => {
  assert.equal(isSafeReturnTarget('https://evil.example.com/workspaces/ws-1', 'ws-1'), false);
  assert.equal(isSafeReturnTarget('//evil.example.com/workspaces/ws-1', 'ws-1'), false);
  assert.equal(isSafeReturnTarget('/workspaces/other-ws', 'ws-1'), false);
  assert.equal(
    isSafeReturnTarget('/workspaces/ws-123', 'ws-1'),
    false,
    'prefix match must not leak into a similar id'
  );
  assert.equal(isSafeReturnTarget('', 'ws-1'), false);
  assert.equal(isSafeReturnTarget('/workspaces/ws-1', ''), false);
});

test('view changes preserve console ownership, unrelated parameters and fragment', () => {
  const url = buildWorkspaceURL(
    '/workspaces/ws-1',
    { mode: MODE.MAP },
    '?panel=file-janitor&tab=history&item=receipt&demo=next-action&mode=details&role=consumed',
    '#kept'
  );
  const parsed = new URL(url, 'https://ori.invalid');
  assert.equal(parsed.searchParams.get('panel'), 'file-janitor');
  assert.equal(parsed.searchParams.get('tab'), 'history');
  assert.equal(parsed.searchParams.get('item'), 'receipt');
  assert.equal(parsed.searchParams.get('demo'), 'next-action');
  assert.equal(parsed.searchParams.get('role'), null);
  assert.equal(parsed.searchParams.get('mode'), 'map');
  assert.equal(parsed.hash, '#kept');
  assert.equal(
    new URL(
      buildWorkspaceURL('/workspaces/ws-1', { panel: 'tasks' }, '?panel=file-janitor&demo=kept'),
      'https://ori.invalid'
    ).searchParams.get('panel'),
    'tasks'
  );
  // The Home's hand-off link keeps the drawer's request while Map mode settles.
  assert.equal(
    buildWorkspaceURL('/workspaces/music-home', { mode: MODE.MAP }, '?mode=map&panel=assistant'),
    '/workspaces/music-home?panel=assistant&mode=map'
  );
});

test('buildWorkspaceURL composes pathname + serialized state', () => {
  assert.equal(
    buildWorkspaceURL('/workspaces/ws-1', { mode: MODE.MAP, task: 't1' }),
    '/workspaces/ws-1?mode=map&task=t1'
  );
  assert.equal(buildWorkspaceURL('/workspaces/ws-1', {}), '/workspaces/ws-1');
});
