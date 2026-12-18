import test from 'node:test';
import assert from 'node:assert/strict';
import { directory, grantSummary } from './vault-access.js';

const workspaces = directory({
  workspaces: [
    {
      id: 'one',
      name: 'Studio',
      agents: ['Shared'],
      agent_instances: [{ id: 'instance-id', name: 'Shared' }]
    },
    { id: 'two', name: 'Studio', agents: ['Legacy'] }
  ]
});

test('an agent label never replaces an instance ID or crosses workspace boundaries', () => {
  assert.deepEqual([...workspaces.get('one').agents], [['instance-id', 'Shared']]);
  assert.deepEqual([...workspaces.get('two').agents], [['Legacy', 'Legacy']]);
  assert.throws(() => directory({}), /unavailable/);
});

test('access distinguishes plugins, exact scopes, missing identities and independent permissions', () => {
  const permissions = new Map([['vault.personal.write', 'Write personal items']]);
  const grant = {
    workspace_id: 'one',
    actor_id: 'instance-id',
    actor_type: 'agent',
    capability: 'vault.personal.write',
    record_type: 'personal_note'
  };
  const summary = grantSummary(grant, workspaces, permissions);
  assert.equal(summary.title, 'Shared (agent) · Studio');
  assert.match(summary.scope, /Write personal items · personal_note.*delete.*return its contents/);
  assert.match(summary.identifiers, /instance-id/);
  const plugin = grantSummary(
    { ...grant, actor_type: 'plugin', record_type: '*' },
    workspaces,
    permissions
  );
  assert.equal(plugin.title, 'instance-id (plugin) · Studio');
  assert.match(plugin.scope, /All matching types/);
  const stale = grantSummary(
    { ...grant, workspace_id: 'gone', capability: 'vault.personal.read' },
    workspaces,
    permissions
  );
  assert.equal(stale.title, 'instance-id (agent) · gone');
  assert.match(stale.scope, /vault.personal.read/);
  assert.doesNotMatch(stale.scope, /delete/);
});
