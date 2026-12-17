import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  currentChoice,
  managerProposal,
  hireManager,
  welcomeReference,
  welcomeHTML,
  welcomeGoal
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

test('a cleared or changed mission supersedes the original goal', () => {
  const page = {
    workspace: { mission: '', shared_data: { workspace_bootstrap: { goal: 'Old goal' } } }
  };
  assert.equal(welcomeGoal({ page }), '');
  assert.equal(welcomeGoal({ page, missionSummary: () => ({ mission: 'New goal' }) }), 'New goal');
});

test('a refusal or an unrelated receipt can never resolve as the reviewed hire', async () => {
  for (const refusal of [true, false]) {
    const calls = [];
    await assert.rejects(
      hireManager('mine', reference, draft, async (url, init) => {
        calls.push(url);
        if (init.method === 'POST' && !refusal) throw Error('lost');
        return {
          ok: !refusal,
          json: async () => ({ error: 'Changed', operation: 'op', manager_receipt: 'another' })
        };
      }),
      refusal ? /Changed/ : /unconfirmed/
    );
    assert.equal(calls.length, refusal ? 1 : 2);
  }
});

test('lost manager reply reads only the exact roster and never asks for a look', async () => {
  for (const workspace of ['mine', 'other']) {
    const calls = [];
    let sent;
    const result = hireManager('mine', reference, draft, async (url, init) => {
      calls.push(url);
      if (init.method === 'POST') {
        sent = JSON.parse(init.body);
        throw Error('lost reply');
      }
      if (url.endsWith('/welcome/tickets'))
        return {
          ok: true,
          json: async () => ({ operation: 'op', manager_receipt: sent.request_id })
        };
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
    const { request_id: id, ...body } = sent;
    assert.ok(id);
    assert.deepEqual(body, { ...reference, ...draft });
    assert.deepEqual(calls, [
      '/api/workspaces/mine/welcome/manager',
      '/api/workspaces/mine/welcome/tickets',
      '/api/workspaces/mine/roles'
    ]);
  }
});
