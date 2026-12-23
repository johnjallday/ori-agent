import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceFileModalManager } from './workspace-detail-file-modal.js';

test('locking clears only matching attachment selections and rejects responses still in flight', async t => {
  const manager = new WorkspaceFileModalManager({});
  const state = manager.fileModalState;
  state.source = 'vault';
  state.selectedVaultId = 'personal';
  state.selectedItems.push({ source: 'vault' });
  state.searchQuery = 'private';
  let complete;
  const pending = new Promise(resolve => {
    complete = resolve;
  });
  t.mock.method(globalThis, 'fetch', () => pending);
  const load = manager.loadFileModalVaultAttachments();
  manager.clearVaultAttachments('different');
  assert.equal(state.selectedItems.length, 1);
  manager.clearVaultAttachments('personal');
  complete({
    ok: true,
    json: async () => ({ vault_id: 'personal', available: true, locked: false })
  });
  await load;
  assert.equal(state.vaultStatus.locked, true);
  assert.equal(state.loadingAttachments, false);
  assert.equal(state.selectedItems.length, 0);
  assert.equal(state.searchQuery, '');
  state.source = 'device';
  state.selectedItems.push({ source: 'device' });
  manager.clearVaultAttachments('personal');
  assert.equal(state.selectedItems.length, 1);
});

test('a verified locked response leaves the attachment picker ready to unlock', async t => {
  const manager = new WorkspaceFileModalManager({});
  manager.fileModalState.selectedVaultId = 'personal';
  const renders = [];
  manager.renderFileModalVaultAttachments = () => {
    const { loadingAttachments, vaultStatus } = manager.fileModalState;
    renders.push(loadingAttachments ? 'loading' : vaultStatus?.locked);
  };
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => ({ vault_id: 'personal', available: true, locked: true })
  }));
  await manager.loadFileModalVaultAttachments();
  assert.deepEqual(renders, ['loading', true]);
});

function pickerFor(t, answer) {
  const manager = new WorkspaceFileModalManager({ escapeHtml: String });
  const list = { innerHTML: '' };
  const lockedState = { hidden: true };
  manager.fileModalElements = { vaultAttachmentList: list, vaultLockedState: lockedState };
  manager.fileModalState.vaults = [{ id: 'v', name: 'Personal' }];
  manager.fileModalState.selectedVaultId = 'v';
  const fetch = t.mock.method(globalThis, 'fetch', async url => answer(String(url)));
  return { manager, list, lockedState, urls: () => fetch.mock.calls.map(c => c.arguments[0]) };
}
const statusOf = access => ({
  vault_id: 'v',
  available: true,
  locked: false,
  contents_access: access
});

test('a vault opened from another browser asks for its password and reads nothing', async t => {
  const picker = pickerFor(t, () => Response.json(statusOf('password')));
  await picker.manager.loadFileModalVaultAttachments();
  assert.equal(picker.urls().length, 1);
  assert.equal(picker.lockedState.hidden, false);
  assert.match(picker.list.innerHTML, /has not typed this vault’s password/);
});

test('the vault Ori opens itself shows no files and asks for nothing', async t => {
  const picker = pickerFor(t, () => Response.json(statusOf('never')));
  await picker.manager.loadFileModalVaultAttachments();
  assert.equal(picker.urls().length, 1);
  assert.equal(picker.lockedState.hidden, true);
  assert.match(picker.list.innerHTML, /does not show it/);
});

test('records refused after the status was read are not shown as an empty vault', async t => {
  const picker = pickerFor(t, url => {
    if (url.includes('/status')) return Response.json(statusOf('granted'));
    if (url.includes('/records?')) return Response.json({ records: [{ id: 'a' }] });
    return Response.json(
      { code: 'vault_password_needed', details: { contents_ended: 'idle' } },
      { status: 403 }
    );
  });
  await picker.manager.loadFileModalVaultAttachments();
  assert.equal(picker.lockedState.hidden, false);
  assert.doesNotMatch(picker.list.innerHTML, /No attached files/);
  assert.match(picker.list.innerHTML, /not been used here for a while/);
});

test('selecting a stored attachment downloads its own vault file only on demand', async t => {
  const manager = new WorkspaceFileModalManager({});
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('fiction'));
  const [item] = manager.extractVaultAttachmentsForWorkspaceModal(
    {
      id: 'note',
      vault_id: 'v&1',
      payload: {
        attachments: [
          { id: 'attached', name: 'fiction.txt', download_url: 'https://example.invalid/' }
        ]
      }
    },
    'Personal'
  );
  assert.equal(fetch.mock.callCount(), 0);
  const file = await manager.selectedVaultFile(item);
  assert.equal(
    fetch.mock.calls[0].arguments[0],
    '/api/vault/records/note/attachments/attached?vault_id=v%261'
  );
  assert.equal(file.name, 'fiction.txt');
  assert.equal(await file.text(), 'fiction');
});
