import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentChoice,
  managerProposal,
  hireManager,
  welcomeReference,
  welcomeHTML
} from './workspace-welcome.js';

const draft = { choice: { mode: 'assign', name: 'Robin' }, revision: 'original' };
const reference = { operation: 'op', digest: 'review' };

test('only an identified manual workspace gets welcome controls', () => {
  assert.equal(welcomeReference({ shared_data: { manual_agentless_workspace: true } }), null);
  assert.equal(
    welcomeHTML({
      page: { workspace: { shared_data: { workspace_creation_operation_id: 'op' } } }
    }),
    ''
  );
  assert.equal(managerProposal('Album Release', '').name, 'Milo');
  assert.equal(managerProposal('Work', 'write my novel').name, 'Kit');
});

test('reject changed and missing saved definitions and unavailable or taken creates', () => {
  assert.ok(currentChoice(draft, { saved: [{ name: 'Robin', revision: 'original' }] }));
  assert.ok(!currentChoice(draft, { saved: [] }));
  assert.ok(!currentChoice(draft, { saved: [{ name: 'Robin', revision: 'changed' }] }));
  const model = { provider: 'provider', model: 'reviewed' };
  const create = { choice: { mode: 'create', name: 'Milo', ...model } };
  assert.ok(currentChoice(create, { models: [model] }));
  assert.ok(!currentChoice(create, { models: [] }));
  assert.ok(!currentChoice(create, { models: [model], taken: ['milo'] }));
});

test('lost manager reply reads only the exact roster and never asks for a look', async () => {
  for (const workspace of ['mine', 'other']) {
    const calls = [];
    const result = hireManager('mine', reference, draft, async (url, init) => {
      calls.push(url);
      if (init.method === 'POST') {
        assert.deepEqual(JSON.parse(init.body), { ...reference, ...draft });
        throw Error('lost reply');
      }
      return {
        ok: true,
        json: async () => ({
          roles: {
            workspace_id: workspace,
            entry_agent_name: 'Robin',
            roles: [{ role_id: 'manager', state: 'filled', agent: { name: 'Robin' } }]
          }
        })
      };
    });
    if (workspace === 'mine') assert.equal((await result).name, 'Robin');
    else await assert.rejects(result, /unconfirmed/);
    assert.deepEqual(calls, ['/api/workspaces/mine/welcome/manager', '/api/workspaces/mine/roles']);
  }
});
