import test from 'node:test';
import assert from 'node:assert/strict';
import { matchPlace, readChatStream } from './downloads-inbox.js';
import { matchAttachments } from './downloads-chat.js';
import { inboxModelChoices } from './downloads-chat-setup.js';
import { inboxPortrait, leadOf } from './downloads-lead.js';
import { inboxGroups } from './downloads-list.js';
import { downloadsAnswer } from './downloads-answer.js';

const row = (label, size = 10, asks = true) => ({ label, meta: { size, asks } });
const night = { name: 'Night Drive', dir_id: 'n' };

test('chat progress survives split Unicode and preserves final refusals without retry', async () => {
  const updates = [];
  const bytes = new TextEncoder().encode(
    '{"progress":"OCR 3…"}\n{"status":409,"message":"Changed"}\n'
  );
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    }
  });
  const result = await readChatStream({ body }, text => updates.push(text));
  assert.deepEqual(updates, ['OCR 3…']);
  assert.deepEqual(result, { status: 409, message: 'Changed' });
  await assert.rejects(
    readChatStream(new Response('{"progress":"OCR"}\n'), () => {}),
    /Incomplete/
  );
});

test('a whole-word match is explicit and ambiguity never silently picks a destination', () => {
  const name = 'Night Drive - Vocals.zip';
  assert.equal(matchPlace(name, [night]), night);
  assert.equal(matchPlace('Midnight Drive - Vocals.zip', [night]), null);
  assert.equal(matchPlace(name, [night, { name: 'Night' }]), null);
  assert.equal(matchPlace(name, [night, { ...night, dir_id: 'other' }]), null);
  assert.equal(matchPlace('night_drive.wav', [night]), night);
});

test('model recovery offers only available, reviewed providers and keeps each provider with its model', () => {
  const provider = name => ({ name, available: true, models: [{ value: 'same', provider: name }] });
  const catalog = [
    provider('codex'),
    provider('local'),
    provider('claude'),
    { ...provider('openai'), available: false },
    { ...provider('local'), models: [{ value: 'wrong', provider: 'codex' }] }
  ];
  assert.deepEqual(inboxModelChoices(['local', 'claude', 'openai'], catalog), [
    { label: 'local · same', provider: 'local', model: 'same' },
    { label: 'claude · same', provider: 'claude', model: 'same' }
  ]);
  assert.deepEqual(inboxModelChoices(['codex'], catalog), [
    { label: 'codex · same', provider: 'codex', model: 'same' }
  ]);
  assert.deepEqual(inboxModelChoices([], catalog), []);
});

test('chat portrait keeps workspace image ownership and falls back to initials without a renderer', () => {
  const host = {};
  const setup = {
    lead: 'Finn',
    workspace_copy: true,
    appearance_workspace_id: 'w',
    appearance: { mode: 'uploaded', uploaded: { image: 'f.png' } }
  };
  inboxPortrait(host, setup, {});
  assert.equal(host.textContent, 'F');
  inboxPortrait(host, setup, {
    AgentAvatar: {
      markup(input, options) {
        assert.equal(input.name, 'Finn');
        assert.equal(input.appearance, setup.appearance);
        assert.equal(options.workspaceId, 'w');
        return 'rendered';
      }
    }
  });
  assert.equal(host.innerHTML, 'rendered');
});

test('the lead is this workspace’s own, nobody, or not known yet', () => {
  const avery = { lead: 'Avery' };
  const status = {
    available: true,
    links: [{ workspace_id: 'a', lead: avery }, { workspace_id: 'b' }]
  };
  assert.equal(leadOf(status, 'a'), avery);
  assert.equal(leadOf(status, 'b'), null);
  // Never say there is no agent before the server has.
  for (const unknown of [undefined, null, { available: false }])
    assert.equal(leadOf(unknown, 'a'), undefined);
  assert.equal(leadOf(status, 'c'), undefined);
});

test('renew chat selections by the exact version, never matching name alone', () => {
  const file = (path, chatVersion, chatSelection) => ({
    meta: { asks: true, path, chatVersion, chatSelection }
  });
  const selected = [file('a.txt', 'a1', 'expired'), file('b.txt', 'b1', 'old')];
  const a = file('a.txt', 'a1', 'renewed');
  const b = file('b.txt', 'b2', 'replacement');
  const rows = [b, file('c.txt', 'c1', 'other'), a];
  assert.deepEqual(matchAttachments(selected, { rows }), { fresh: [a, b], changed: [false, true] });
  assert.equal(selected[0].meta.chatSelection, 'expired');
  assert.equal(matchAttachments(selected, { rows, readOnly: true }), null);
  assert.equal(matchAttachments(selected, { rows: [a] }), null);
  b.meta.asks = false;
  assert.equal(matchAttachments(selected, { rows }), null);
});

test('each unresolved original belongs to one set or stands alone', () => {
  const rows = [
    row('mix (1).wav', 120000000),
    row('mix.wav'),
    row('Plan v2.pdf'),
    row('Plan v3.pdf'),
    row('Plan.txt'),
    row('IMG_4001.jpg'),
    row('IMG_4002.png'),
    row('kept.txt', 1, false),
    { kind: 'status' }
  ];
  const groups = inboxGroups(rows, { sort: 'Largest' });
  assert.deepEqual(
    groups.map(g => g.rows.length),
    [2, 2, 2, 1]
  );
  const all = groups.flatMap(g => g.rows);
  assert.equal(all.length, downloadsAnswer({ rows }).count);
  assert.equal(new Set(all).size, 7);
  assert.deepEqual(
    inboxGroups(rows, { search: 'PLAN', type: 'Documents', sort: 'Name' }).flatMap(g =>
      g.rows.map(r => r.label)
    ),
    ['Plan v2.pdf', 'Plan v3.pdf', 'Plan.txt']
  );
  assert.deepEqual(inboxGroups(rows, { search: 'v3' })[0].rows, [rows[3]]);
  assert.deepEqual(inboxGroups(rows, { type: 'Archives' }), []);
});
