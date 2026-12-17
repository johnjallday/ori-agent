import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checklistItem, saveChecklist, inviteSpecialist } from './workspace-first-tickets.js';
import { planningTurn } from './workspace-checklist-interview.js';

const reference = { operation: 'op', digest: 'digest' };

test('only an unchanged proposed item retains a specialist, never a model-supplied key', () => {
  const item = { title: 'Compare seed suppliers', specialist: 'research', key: 'other' };
  const chosen = checklistItem('op', 1, item, item.title, 'Robin');
  assert.equal(chosen.specialist, 'research');
  assert.equal(chosen.manager, 'Robin');
  assert.equal(chosen.key, 'welcome:op:1');
  const edit = checklistItem('op', 1, item, 'Draw the garden', 'Robin');
  assert.equal(edit.specialist, undefined);
  assert.equal(edit.key, chosen.key);
});

test('a single explicit interview turn forwards the answer and does not retry a refusal', async () => {
  const calls = [];
  const turn = {
    action: 'interview',
    review: 'model',
    answers: [{ question: 'Where?', answer: 'By the lake' }]
  };
  await assert.rejects(
    planningTurn('mine', reference, turn, undefined, async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      return { ok: false, json: async () => ({ error: 'Changed' }) };
    }),
    /Changed/
  );
  assert.equal(calls.length, 1);
  const [[url, { request_id: id, ...body }]] = calls;
  assert.ok(id);
  assert.equal(url, '/api/workspaces/mine/welcome/plan');
  assert.deepEqual(body, { ...reference, ...turn });
});

test('omit unconfirmed choices, recover one lost ticket and retry only the missing one', async () => {
  const a = checklistItem('op', 0, {}, 'Check files');
  const b = checklistItem('op', 2, {}, 'Review credits');
  const calls = [];
  const saved = {};
  const fetcher = async (url, init) => {
    if (init.method !== 'POST')
      return { ok: true, json: async () => ({ workspace_id: 'id', operation: 'op', saved }) };
    const body = JSON.parse(init.body);
    calls.push(body);
    if (calls.length !== 2) saved[`welcome:${body.operation}:${body.slot}`] = body.title;
    throw Error('lost');
  };
  await saveChecklist('id', reference, [a, b], fetcher);
  assert.ok(a.saved && !b.saved);
  await saveChecklist('id', reference, [a, b], fetcher);
  assert.ok(b.saved);
  assert.deepEqual(
    calls.map(t => t.slot),
    [0, 2, 2]
  );
  assert.equal(calls[0].title, 'Check files');
  assert.ok(calls.every(t => t.operation === 'op' && !t.start && !t.assignee));
});

test('a different title confirmed in another tab is not reported as saved or retried', async () => {
  const item = checklistItem('op', 0, {}, 'A title');
  let posts = 0;
  const fetcher = async (url, init) => {
    if (init.method !== 'POST')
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
  await saveChecklist('id', reference, [item], fetcher);
  await saveChecklist('id', reference, [item], fetcher);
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
