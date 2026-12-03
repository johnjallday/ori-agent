import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isKeyRefusal,
  keyBanner,
  keyDialogPlan,
  readPluginKeys,
  removeKey,
  submitKey
} from './plugin-key-dialog.js';

const KEY = 'sk-live-abc123';

function recordingFetch(answers) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    calls.push({ url, method: options.method || 'GET', body: options.body || '' });
    const answer = answers[`${options.method || 'GET'} ${url}`] || { status: 404, body: {} };
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => answer.body
    };
  };
  return { fetch, calls };
}

const example = {
  id: 'example',
  label: 'Example API key',
  host: 'api.example.com',
  header: 'Authorization',
  state: 'missing'
};

test('only key_missing and vault_locked get Ori’s banner', () => {
  assert.equal(isKeyRefusal('key_missing'), true);
  assert.equal(isKeyRefusal('vault_locked'), true);
  for (const code of ['key_not_declared', 'tab_not_open', 'host_not_declared', '', undefined]) {
    assert.equal(isKeyRefusal(code), false, code);
  }
});

test('the banner says which key, where it goes, and what to do', () => {
  const missing = keyBanner('key_missing', example, 'Holidays');
  assert.equal(missing.action, 'Add key');
  assert.match(
    missing.message,
    /“Holidays” needs your Example API key\. Ori sends it only to api\.example\.com\./
  );
  const locked = keyBanner(
    'vault_locked',
    { ...example, state: 'locked', vault_name: 'Personal' },
    'Holidays'
  );
  assert.equal(locked.action, 'Unlock');
  assert.match(locked.message, /The vault “Personal” that keeps your Example API key is locked/);
  // Without the key's details it still names a next step.
  assert.equal(keyBanner('key_missing', null, '').action, 'Add key');
});

test('the dialog asks for a vault only when it has to', () => {
  const personal = { id: 'v1', name: 'Personal', locked: false };
  const work = { id: 'v2', name: 'Work', locked: true };
  assert.equal(keyDialogPlan(example, []).vault.kind, 'create');
  assert.equal(keyDialogPlan(example, [personal]).vault.kind, 'single');
  assert.deepEqual(keyDialogPlan(example, [personal, work]).vault, {
    kind: 'choose',
    options: [personal, work]
  });
  const set = keyDialogPlan({ ...example, state: 'set', vault_name: 'Work' }, [personal, work]);
  assert.equal(set.replacing, true);
  assert.deepEqual(set.vault, { kind: 'stay', name: 'Work' });
  const locked = keyDialogPlan(
    { ...example, state: 'locked', vault_id: 'v2', vault_name: 'Work' },
    []
  );
  assert.deepEqual(locked, { kind: 'unlock', vault: { id: 'v2', name: 'Work', locked: true } });
});

test('saving creates a vault first when there is none, and the key goes only to Ori’s keys endpoint', async () => {
  const { fetch, calls } = recordingFetch({
    'POST /api/vault/vaults': { status: 200, body: { vault: { id: 'v9', name: 'Personal' } } },
    'PUT /api/plugins/dashboard-demo/keys/example': {
      status: 200,
      body: { key: { ...example, state: 'set', vault_id: 'v9' } }
    }
  });
  const saved = await submitKey(fetch, 'dashboard-demo', 'example', KEY, {
    create: { name: 'Personal', password: 'vault-pass' }
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.key.state, 'set');
  assert.deepEqual(
    calls.map(call => `${call.method} ${call.url}`),
    ['POST /api/vault/vaults', 'PUT /api/plugins/dashboard-demo/keys/example']
  );
  assert.deepEqual(JSON.parse(calls[1].body), { value: KEY, vault_id: 'v9' });
  assert.ok(!calls[0].body.includes(KEY), 'the key is not sent with the vault');
});

test('saving unlocks a locked vault first, and reports the step still needed', async () => {
  const { fetch, calls } = recordingFetch({
    'POST /api/vault/unlock': { status: 200, body: {} },
    'PUT /api/plugins/dashboard-demo/keys/example': {
      status: 409,
      body: {
        code: 'vault_required',
        message: 'Choose which vault keeps this key.',
        details: { action: 'choose' }
      }
    }
  });
  const result = await submitKey(fetch, 'dashboard-demo', 'example', KEY, {
    id: 'v2',
    password: 'vault-pass'
  });
  assert.deepEqual(
    calls.map(call => `${call.method} ${call.url}`),
    ['POST /api/vault/unlock', 'PUT /api/plugins/dashboard-demo/keys/example']
  );
  assert.deepEqual(JSON.parse(calls[0].body), { vault_id: 'v2', vault_password: 'vault-pass' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'vault_required');
  assert.equal(result.details.action, 'choose');

  const wrong = recordingFetch({
    'POST /api/vault/unlock': { status: 401, body: { error: 'incorrect vault password' } }
  });
  const refused = await submitKey(wrong.fetch, 'dashboard-demo', 'example', KEY, {
    id: 'v2',
    password: 'nope'
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'vault_locked');
  assert.equal(wrong.calls.length, 1, 'no key is sent while the vault stays locked');
});

test('reading and removing keys never send a key', async () => {
  const { fetch, calls } = recordingFetch({
    'GET /api/plugins/dashboard-demo/keys': {
      status: 200,
      body: { keys: [example], vaults: [{ id: 'v1', name: 'Personal', locked: false }] }
    },
    'DELETE /api/plugins/dashboard-demo/keys/example': { status: 200, body: { removed: 1 } }
  });
  const state = await readPluginKeys(fetch, 'dashboard-demo');
  assert.equal(state.ok, true);
  assert.equal(state.keys[0].host, 'api.example.com');
  assert.deepEqual(await removeKey(fetch, 'dashboard-demo', 'example'), { ok: true, removed: 1 });
  assert.ok(calls.every(call => call.body === ''));
});
