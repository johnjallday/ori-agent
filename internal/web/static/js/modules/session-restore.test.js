import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('./sessions.js', import.meta.url), 'utf8');
const a = { id: 'chat-a', folder_id: 'id-a', agent_name: 'A manager' };
const b = { id: 'chat-b', folder_id: 'id-b', agent_name: 'B manager' };
const home = { id: 'unassigned' };

function storage() {
  const entries = new Map();
  return {
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key)
  };
}

function tab(
  folderId,
  localStorage = storage(),
  pathname = '/workspaces/a-slug',
  sessions = [a, b, home]
) {
  const effects = [];
  const window = { location: { pathname }, localStorage, sessionStorage: storage() };
  const document = {
    body: { dataset: { workspaceId: folderId } },
    addEventListener() {},
    getElementById() {}
  };
  const requests = [];
  const fetch = async (url, { method = 'GET' } = {}) => {
    requests.push([method, url]);
    const session = sessions.find(s => url === `/api/sessions/${s.id}`);
    return { ok: !!session, json: async () => session };
  };
  vm.runInNewContext(source, { window, document, confirm: () => true, fetch });
  const manager = window.sessionManager;
  manager.sessions = sessions;
  for (const name of [
    'renderSessions',
    'updateChatInfoBar',
    'updateCurrentAgent',
    'initializeSessionFiles',
    'loadSessionTasks',
    'restoreSessionMessages',
    'openChatPanelIfAvailable'
  ]) {
    manager[name] = (...args) => effects.push([name, ...args]);
  }
  return { manager, window, effects, requests };
}

test('fresh tabs independently restore the last selection for each workspace', async () => {
  const local = storage();
  for (const session of [a, b]) {
    tab(session.folder_id, local).manager.saveActiveSession(session);
  }
  for (const session of [a, b]) {
    const { manager } = tab(session.folder_id, local);
    assert.equal(await manager.restoreActiveSession(), true);
    assert.equal(manager.getActiveSession(), session);
  }
});

test('restore rejects foreign scoped and legacy IDs before any panel effects', async () => {
  const { manager, window, effects } = tab(b.folder_id);
  window.localStorage.setItem(manager.activeSessionStorageKey(b.folder_id), a.id);
  window.sessionStorage.setItem('oriTabId', 'old');
  window.sessionStorage.setItem('activeSessionId_old', a.id);
  window.localStorage.setItem('activeSessionId', a.id);
  window.sessionStorage.setItem('currentWorkspaceId', a.folder_id);
  assert.equal(await manager.restoreActiveSession(), false);
  assert.equal(manager.activeSessionId, null);
  assert.deepEqual(effects, []);
  const returning = tab(a.folder_id, window.localStorage).manager;
  assert.equal(
    await returning.restoreActiveSession(),
    true,
    'A can still adopt its legacy pointer'
  );
  window.localStorage.removeItem('activeSessionId');
  assert.equal(await tab(a.folder_id, window.localStorage).manager.restoreActiveSession(), true);
});

test('only a resolved workspace or a genuinely unassigned page can adopt an older tab selection', async () => {
  for (const [folder, path, session, expected] of [
    [b.folder_id, '/workspaces/home-base', b, true],
    [undefined, '/workspaces/id-b/task/t1', b, false],
    [undefined, '/workspaces/unresolved', home, false],
    [undefined, '/', a, false],
    [undefined, '/', home, true]
  ]) {
    const { manager, window } = tab(folder, undefined, path);
    window.sessionStorage.setItem('oriTabId', 'old');
    window.sessionStorage.setItem('activeSessionId_old', session.id);
    assert.equal(await manager.restoreActiveSession(), expected, path);
    assert.equal(manager.activeSessionId, expected ? session.id : null);
  }
});

test('startup skips an unrelated first result, even with a stale or absent selection', async () => {
  for (const sessions of [[a, b], [a]]) {
    const { manager, window, effects, requests } = tab(b.folder_id, undefined, undefined, sessions);
    window.localStorage.setItem(manager.activeSessionStorageKey(b.folder_id), 'deleted');
    for (const method of [
      'loadCollapsedFolders',
      'bindEvents',
      'initWorkspaceBuildListeners',
      'bindNoteEvents',
      'setupKeyboardShortcuts',
      'restoreSidebarState',
      'initChatAgentBar',
      'initMainTaskPanel',
      'initScheduledTasksModal',
      'loadSessions',
      'loadFolders',
      'loadTags',
      'startPolling'
    ])
      manager[method] = () => {};
    manager.canHydrateWorkspaceData = async () => true;
    await manager.init();
    assert.equal(manager.activeSessionId, sessions.includes(b) ? b.id : null);
    assert.deepEqual(requests, sessions.includes(b) ? [['GET', '/api/sessions/chat-b']] : []);
    assert.ok(!effects.some(([name]) => name === 'openChatPanelIfAvailable'));
    if (!sessions.includes(b)) assert.deepEqual(effects, []);
  }
});

test('deleting the active session leaves only a same-workspace replacement eligible', async () => {
  const other = { ...b, id: 'other-b' };
  for (const remaining of [[a, other], [a]]) {
    const { manager, window, effects, requests } = tab(b.folder_id, undefined, undefined, [
      ...remaining,
      b
    ]);
    manager.activeSessionId = b.id;
    manager.saveActiveSession(a);
    manager.saveActiveSession(b);
    window.clearChatHistoryView = () => effects.push(['clear']);
    assert.equal(await manager.deleteSession(b.id), true);
    assert.ok(effects.some(([name]) => name === 'clear'));
    assert.equal(manager.activeSessionId, remaining.includes(other) ? other.id : null);
    assert.deepEqual(requests, [
      ['DELETE', '/api/sessions/chat-b'],
      ...(remaining.includes(other) ? [['GET', '/api/sessions/other-b']] : [])
    ]);
    assert.equal(window.localStorage.getItem(manager.activeSessionStorageKey(a.folder_id)), a.id);
    assert.ok(!effects.some(([name]) => name === 'openChatPanelIfAvailable'));
  }
});

test('automatic fallback rechecks session detail, while deliberate selection is unrestricted', async () => {
  const { manager, effects } = tab(b.folder_id);
  manager.sessions = [{ ...a, folder_id: b.folder_id }]; // stale list before the move to A
  await manager.selectPageFallback();
  assert.deepEqual(effects, []);
  assert.equal(manager.activeSessionId, null);
  await manager.switchToSession(a.id);
  assert.equal(manager.activeSessionId, a.id);
  assert.ok(effects.some(([name]) => name === 'openChatPanelIfAvailable'));
});
