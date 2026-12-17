import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function recovery() {
  const window = { addEventListener() {} };
  vm.runInNewContext(readFileSync(new URL('./vault-recovery.js', import.meta.url), 'utf8'), {
    window,
    document: { createElement: () => ({}) },
    DOMException
  });
  return window.OriVaultRecovery;
}

test('restore preview never submits a cancelled, malformed or conflicting import', async () => {
  const { restore } = recovery();
  const calls = [];
  const result = { version: 2, record_count: 1, collections: 1, drafts: 0 };
  const request = async url => {
    calls.push(url);
    return { result };
  };
  await restore(request, {}, async message => {
    assert.match(message, /1 private collection/);
    return false;
  });
  result.conflict = 'Needs new vault';
  await assert.rejects(
    restore(request, {}, () => true),
    /Needs new vault/
  );
  result.conflict = '';
  delete result.record_count;
  await assert.rejects(
    restore(request, {}, () => true),
    /verify/
  );
  assert.deepEqual(calls, Array(3).fill('/api/vault/import?preview=true'));
  result.record_count = 0;
  await restore(request, {}, () => true);
  assert.equal(calls.at(-1), '/api/vault/import?confirm_private=true');
});

test('lock and switch invalidate pending reads without disabling the next view', () => {
  const view = recovery().session();
  const slowResponse = view.guard();
  view.reset();
  assert.throws(slowResponse, { name: 'AbortError' });
  assert.doesNotThrow(view.guard());
});

test('private index handles drafts and discards a late response after locking', async () => {
  const { locations } = recovery();
  const host = {
    links: [],
    replaceChildren() {
      this.links = [];
      this.textContent = '';
    },
    append(value) {
      if (value.href) this.links.push(value.href);
    }
  };
  const item = { id: 'a&b', private_items: 2 };
  const status = { vault_id: item.id, locked: false, available: true };
  const items = [
    { id: 'one', name: 'First' },
    { draft: true, slug: 'my hq', name: 'Second' }
  ];
  await locations(host, status, item, async () => ({ items }));
  assert.deepEqual(host.links, [
    '/workspace-app#one::a%26b',
    '/workspaces/my%20hq#design-vault=a%26b'
  ]);
  await locations(host, status, item, async () => ({}));
  assert.match(host.textContent, /unavailable/);
  const pending = locations(host, status, item, async () => ({ items }));
  await locations(host, { ...status, locked: true }, item);
  await pending;
  assert.equal(host.hidden, true);
  assert.deepEqual(host.links, []);
});

test('a vault status must belong to this view and carry a real lock flag', () => {
  const { verify } = recovery();
  const status = { vault_id: 'oak', locked: false };
  assert.equal(verify(status, 'oak'), status);
  assert.throws(() => verify(status, 'pine'));
  assert.throws(() => verify({ vault_id: 'oak' }, 'oak'));
});
