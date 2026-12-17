import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checklist, saveChecklist, inviteSpecialist } from './workspace-first-tickets.js';

test('checklists use the goal without accessing any material', () => {
  assert.match(checklist('My project', 'Release my album', 'op')[2].title, /promotion/);
  assert.match(checklist('My project', 'Prepare the garden', 'op')[0].title, /garden/);
  assert.match(checklist('My project', 'Write a novel', 'op')[1].title, /draft/);
});

test('omit unconfirmed choices, recover one lost ticket and retry only the missing one', async () => {
  const [a, , b] = checklist('Album Release', '', 'op');
  a.title = 'Check files';
  const calls = [];
  const saved = {};
  const fetcher = async (url, init) => {
    if (url.endsWith('/welcome/tickets'))
      return { ok: true, json: async () => ({ workspace_id: 'id', operation: 'op', saved }) };
    const body = JSON.parse(init.body);
    calls.push(body);
    if (calls.length !== 2) saved[body.idempotency_key] = body.title;
    throw Error('lost');
  };
  await saveChecklist('id', 'op', [a, b], fetcher);
  assert.ok(a.saved && !b.saved);
  await saveChecklist('id', 'op', [a, b], fetcher);
  assert.ok(b.saved);
  assert.deepEqual(
    calls.map(t => t.idempotency_key),
    [a.key, b.key, b.key]
  );
  assert.equal(calls[0].title, 'Check files');
  assert.ok(calls.every(t => t.state === 'ready' && !t.start && !t.assignee));
});

test('a different title confirmed in another tab is not reported as saved or retried', async () => {
  const [item] = checklist('Album', '', 'op');
  let posts = 0;
  const fetcher = async url => {
    if (url.endsWith('/welcome/tickets'))
      return {
        ok: true,
        json: async () => ({
          workspace_id: 'id',
          operation: 'op',
          saved: { [item.key]: 'Other edit' }
        })
      };
    posts++;
    return { ok: false };
  };
  await saveChecklist('id', 'op', [item], fetcher);
  await saveChecklist('id', 'op', [item], fetcher);
  assert.ok(item.conflict && !item.saved);
  assert.equal(posts, 1);
});

test('a foreign ticket cannot resolve a lost invitation and no general hire is dispatched', async () => {
  const calls = [];
  let requestID;
  await assert.rejects(
    inviteSpecialist(
      'id',
      { operation: 'op' },
      { ticket: 't' },
      { choice: { name: 'June' } },
      async (url, init) => {
        calls.push(url);
        if (init.method === 'POST') {
          requestID = JSON.parse(init.body).request_id;
          throw Error('lost');
        }
        if (url.endsWith('/welcome/tickets'))
          return {
            ok: true,
            json: async () => ({ operation: 'op', specialist_receipt: requestID })
          };
        return {
          ok: true,
          json: async () => ({
            id: 't',
            owning_workspace_id: 'other',
            assignee: 'June',
            awaiting_execution_intent: true
          })
        };
      }
    ),
    /may have changed/
  );
  assert.deepEqual(calls, [
    '/api/workspaces/id/welcome/specialist',
    '/api/workspaces/id/welcome/tickets',
    '/api/workspaces/id/tickets/t'
  ]);
});
