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
