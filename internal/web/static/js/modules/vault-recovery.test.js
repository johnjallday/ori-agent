import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function recovery() {
  const window = { addEventListener() {} };
  vm.runInNewContext(readFileSync(new URL('./vault-recovery.js', import.meta.url), 'utf8'), {
    window,
    DOMException
  });
  return window.OriVaultRecovery;
}

test('lock and switch invalidate pending reads without disabling the next view', () => {
  const view = recovery().session();
  const slowResponse = view.guard();
  view.reset();
  assert.throws(slowResponse, { name: 'AbortError' });
  assert.doesNotThrow(view.guard());
});

test('a vault status must belong to this view and carry a real lock flag', () => {
  const { verify } = recovery();
  const status = { vault_id: 'oak', locked: false };
  assert.equal(verify(status, 'oak'), status);
  assert.throws(() => verify(status, 'pine'));
  assert.throws(() => verify({ vault_id: 'oak' }, 'oak'));
});
