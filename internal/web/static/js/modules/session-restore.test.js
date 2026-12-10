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

function tab(folderId, localStorage = storage(), pathname = '/workspaces/a-slug') {
  const effects = [];
  const window = { location: { pathname }, localStorage, sessionStorage: storage() };
  const document = {
    body: { dataset: { workspaceId: folderId } },
    addEventListener() {},
    getElementById() {}
  };
  vm.runInNewContext(source, { window, document });
  const manager = window.sessionManager;
  manager.sessions = [a, b, home];
  for (const name of [
    'renderSessions',
    'updateChatInfoBar',
    'updateCurrentAgent',
    'initializeSessionFiles',
    'loadSessionTasks'
  ]) {
    manager[name] = (...args) => effects.push([name, ...args]);
  }
  return { manager, window, effects };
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
