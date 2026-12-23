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

function reader(answer) {
  const events = [];
  const window = { addEventListener() {}, dispatchEvent: event => events.push(event.detail) };
  const { contents, refusal } = recovery({
    window,
    localStorage: { setItem() {}, removeItem() {} },
    CustomEvent: class {
      constructor(_, { detail }) {
        this.detail = detail;
      }
    }
  });
  const calls = [];
  const view = contents({
    request: async (url, options) => {
      calls.push(url);
      return answer(url, options, (status, code) => {
        throw refusal({ status }, { code, message: '<b>no</b>' });
      });
    },
    url: path => path,
    vault: () => 'v',
    changed() {}
  });
  return { view, calls, events };
}

test('contents are held from Reveal to Hide and a late answer is dropped', async () => {
  let answer;
  const { view, calls } = reader(() => new Promise(resolve => (answer = resolve)));
  const record = { id: 'a', vault_id: 'v', payload: { note: 'made up' } };
  assert.deepEqual(calls, []);
  let reading = view.show('a');
  answer(record);
  await reading;
  assert.equal(view.record('a'), record);
  assert.equal(view.record('b'), null);
  view.clear();
  assert.equal(view.record('a'), null);
  reading = view.show('a');
  view.clear();
  answer(record);
  await reading;
  assert.equal(view.record('a'), null);
  assert.equal(view.open('a'), false);
});

test('an answer without contents is never taken for an empty record', async () => {
  const { view } = reader(() => ({ id: 'a', vault_id: 'v' }));
  await view.show('a');
  assert.equal(view.record('a'), null);
  assert.match(view.notice('a'), /Could not read/);
});

test('contents ask for the password only when it would help', async () => {
  let proof = false;
  const { view, calls } = reader((url, options, refuse) => {
    if (url.endsWith('/unlock')) {
      if (options.body.vault_password !== 'right') refuse(401);
      proof = true;
      return {};
    }
    return proof ? { id: 'a', vault_id: 'v', payload: {} } : refuse(403, 'vault_password_needed');
  });
  await view.show('a');
  assert.match(view.notice('a'), /type="password"/);
  await view.unlock('  ');
  await view.unlock('wrong');
  assert.match(view.notice('a'), /not this vault/);
  assert.equal(view.record('a'), null);
  await view.unlock('right');
  assert.ok(view.record('a'));
  assert.equal(calls.filter(url => url.endsWith('/unlock')).length, 2);

  const automatic = reader((_, __, refuse) => refuse(403, 'vault_contents_withheld')).view;
  await automatic.show('a');
  assert.match(automatic.notice('a'), /Ori uses these itself/);
  assert.doesNotMatch(automatic.notice('a'), /password/);
  const failed = reader((_, __, refuse) => refuse(500)).view;
  await failed.show('a');
  assert.doesNotMatch(failed.notice('a'), /<b>/);
});

test('a vault not used for a while says so, and a wrong try keeps saying it', async () => {
  const { refusal, contents } = recovery();
  let answer = { status: 403, code: 'vault_password_needed', ended: 'idle' };
  const view = contents({
    request: async () => {
      throw refusal(answer, { code: answer.code, details: { contents_ended: answer.ended } });
    },
    url: path => path,
    vault: () => 'v',
    changed() {}
  });
  await view.show('a');
  assert.match(view.notice('a'), /not been used here for a while.*asks for its password again/);
  answer = { status: 401 };
  await view.unlock('wrong');
  assert.match(view.notice('a'), /not been used here for a while/);
  assert.match(view.notice('a'), /not this vault’s password/);
});

test('contents on screen go when the page hears that the password is needed again', async () => {
  let open = true;
  const { view } = reader((_, __, refuse) =>
    open ? { id: 'a', vault_id: 'v', payload: {} } : refuse(403, 'vault_password_needed')
  );
  await view.show('a');
  view.heard({ vault_id: 'v', contents_access: 'granted' });
  view.heard({ vault_id: 'another', contents_access: 'password' });
  view.heard(undefined);
  assert.notEqual(view.record('a'), null);
  view.heard({ vault_id: 'v', contents_access: 'password' });
  assert.equal(view.record('a'), null);
  assert.equal(view.open('a'), false);
  // A password being typed is not taken away.
  open = false;
  await view.show('a');
  view.heard({ vault_id: 'v', contents_access: 'password' });
  assert.match(view.notice('a'), /<form/);
});

test('a vault found locked on Reveal closes the view in every tab', async () => {
  const { view, events } = reader((_, __, refuse) => refuse(423));
  await view.show('a');
  assert.deepEqual(events, ['v']);
  assert.equal(view.open('a'), false);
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
