import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function recovery(overrides = {}) {
  const window = overrides.window || { addEventListener() {} };
  vm.runInNewContext(readFileSync(new URL('./vault-recovery.js', import.meta.url), 'utf8'), {
    window,
    document: { createElement: () => ({}) },
    DOMException,
    AbortSignal,
    ...overrides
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
    { id: 'two', draft: true, slug: 'my hq', name: 'Second' },
    { id: 'three', draft: true, slug: 'cancelled', name: 'Third' }
  ];
  await locations(host, status, item, async (url, { body }) => {
    if (url === '/api/vault/private-index') return { items };
    assert.equal(url, '/api/workspace-app');
    assert.equal(body.mode, 'status');
    assert.equal(body.vault, item.id);
    return body.workspace === 'two' ? { draft: 1, id: 'live' } : { draft: 2 };
  });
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

test('lock invalidates views even when the response is lost', async () => {
  const closed = [];
  const { lock } = recovery({
    fetch: async () => {
      throw new Error('lost response');
    },
    CustomEvent,
    window: { addEventListener() {}, dispatchEvent: event => closed.push(event.detail) }
  });
  await assert.rejects(lock('personal'), /lost response/);
  assert.deepEqual(closed, ['personal']);
});

test('folder actions wait for complete matching record data', async () => {
  const { inventory } = recovery();
  let release;
  const slow = new Promise(resolve => {
    release = resolve;
  });
  const request = async url => (url.endsWith('records') ? slow : { folders: [{ path: 'A' }] });
  let ready = false;
  const result = inventory(request, url => url, 'one').then(value => {
    ready = true;
    return value;
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ready, false);
  release({ records: [{ vault_id: 'one', id: '1' }] });
  assert.equal((await result).recordIndex.size, 1);
  await assert.rejects(
    inventory(request, url => url, 'two'),
    /unavailable/
  );
});

test('recovery refuses automatic or unverified targets, large files and incomplete coverage', async () => {
  const { canRestoreInto, restore, exportNotice } = recovery();
  const status = { vault_id: 'a', available: true, locked: false };
  assert.equal(canRestoreInto({ id: 'a' }, status), true);
  assert.equal(canRestoreInto({ id: 'a', auto_unlock: true }, status), false);
  assert.equal(canRestoreInto({ id: 'b' }, status), false);
  const file = { size: 100 * 1024 * 1024 + 1 };
  assert.match(exportNotice(file), /100 MiB/);
  await assert.rejects(restore(assert.fail, { get: () => file }), /100 MiB/);
  const preview = { version: 2, record_count: 1, collections: 0, drafts: 0 };
  for (const field of ['drafts', 'collections', 'record_count']) {
    for (const value of [-1, undefined]) {
      await assert.rejects(
        restore(async () => ({ result: { ...preview, [field]: value } }), {}, assert.fail),
        /verify/
      );
    }
  }
  await assert.rejects(
    restore(
      async url => {
        if (url.endsWith('preview=true')) return { result: preview };
        throw new Error('failed');
      },
      {},
      () => true
    ),
    error => error.partialRestore && /duplicates/.test(error.message)
  );
});
