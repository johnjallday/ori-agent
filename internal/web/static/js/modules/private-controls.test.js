import test from 'node:test';
import assert from 'node:assert/strict';
import { accessLabel, backupLabel, checkIn, overview } from './private-controls.js';
test('automatic email storage never fills an empty or unavailable personal slot', () => {
  const mail = { id: 'email', auto_unlock: true, password_protected: true };
  const personal = { id: 'work', password_protected: true };
  assert.deepEqual(overview([mail]), { choices: [], item: undefined, email: [mail] });
  assert.equal(overview([mail, personal]).item, personal);
  assert.equal(overview([mail, personal], 'missing').item, undefined);
  assert.equal(overview([mail, personal], 'email').item, undefined);
});
test('privacy never borrows the open status of another Vault', () => {
  const v = { id: 'A', password_protected: true };
  const status = { vault_id: 'B', available: true, locked: false };
  assert.equal(accessLabel(v, status), 'Unavailable');
  assert.match(accessLabel({ ...v, file_missing: true }, status), /missing/);
  assert.match(accessLabel(v, { ...status, vault_id: 'A', locked: true }), /^Locked/);
  assert.match(
    accessLabel({ ...v, auto_unlock: true }, { ...status, vault_id: 'A' }),
    /automatically/
  );
});
test('unverified exports and check-ins are not promises', () => {
  assert.equal(backupLabel(null), 'Unavailable');
  assert.match(backupLabel({ available: true, last_export: '2026-01-01' }), /not verified/);
  assert.equal(checkIn({ schedule_enabled: true }), '');
  const next_generation_at = '2098-01-01T00:00:00Z';
  assert.equal(checkIn({ next_generation_at, schedule_enabled: false }), '');
  assert.ok(checkIn({ next_generation_at, schedule_enabled: true }));
});
