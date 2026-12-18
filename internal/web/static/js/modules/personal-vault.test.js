import test from 'node:test';
import assert from 'node:assert/strict';
import {
  personalChoices,
  buildingState,
  progress,
  remember,
  viewedVault,
  vaultLink
} from './personal-vault.js';
const personal = { id: 'private', password_protected: true, name: 'Email' };
const email = { id: 'auto', password_protected: true, auto_unlock: true, name: 'Personal' };
test('only password-only storage is offered, never the remembered Email Vault', () => {
  assert.deepEqual(personalChoices([email]), []);
  assert.deepEqual(personalChoices([personal, email]), [personal]);
});
test('one site reflects only the chosen identity, failing closed on stale responses', () => {
  const items = [email, personal];
  const status = { available: true, vault_id: 'private', locked: false };
  assert.equal(buildingState(items, '', status), 'proposed');
  assert.equal(buildingState(items, 'auto', status), 'missing');
  assert.equal(buildingState(items, 'private', { ...status, vault_id: 'auto' }), 'missing');
  assert.equal(buildingState(items, 'private', status), 'open');
  assert.equal(buildingState(items, 'private', { ...status, locked: true }), 'locked');
  assert.equal(buildingState([{ ...personal, file_missing: true }], 'private', status), 'missing');
});
test('viewing does not select a new default or fall through to automatic email storage', () => {
  const list = [email, personal];
  assert.equal(viewedVault(list), personal.id);
  assert.equal(viewedVault(list, email.id, personal.id), email.id);
  assert.equal(viewedVault(list, '', 'missing'), 'missing');
  assert.equal(viewedVault(list, 'gone', personal.id), 'gone');
  assert.equal(vaultLink('1&2', 'access'), '/vaults#vault=1%262&tab=access');
});
test('deferral belongs to one HQ and resumption retains progress', () => {
  remember('a', { deferred: true, step: 'activities' });
  assert.deepEqual(progress('b'), {});
  remember('a', { id: 'private', deferred: false });
  assert.deepEqual(progress('a'), { deferred: false, id: 'private', step: 'activities' });
});
