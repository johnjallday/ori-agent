import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentLinkedLook,
  fetchLinkedLooks,
  linkedLookCue,
  linkedLookNextAction,
  linkedLookSign,
  linkedLookStatus,
  linkedLookWords,
  linkedReportSentence
} from './linked-folder-looks.js';
import { folderAgentActionPath, folderAgentRecordPath } from './folder-agent-card.js';
import { folderStationState } from './workspace-folder-stations.js';
import { linkFolderLookSentence, linkWritableFolder } from './workspace-link-folder.js';
import { resolveWorkspaceNextAction } from './workspace-next-action.js';

const looking = {
  workspace_id: 'ws',
  link: 'albums',
  agent_name: 'Studio Manager',
  folder_name: 'Albums',
  state: 'looking',
  ticket_id: 't-albums',
  progress: { opened: 61 }
};
const reported = (link, folder, extra = {}) => ({
  workspace_id: 'ws',
  link,
  agent_name: 'Studio Manager',
  folder_name: folder,
  state: 'reported',
  ticket_id: `t-${link}`,
  facts_line: '14 REAPER projects',
  what_it_is: `${folder} holds 14 REAPER projects, each in its own folder. I would give it a place of its own.`,
  ...extra
});

test('the dialog says the lead looks first only where a look will start', () => {
  assert.equal(
    linkFolderLookSentence('Studio Manager', { access: 'write', look: true }),
    'Studio Manager looks around the folder first and suggests what to set up. It reads names only. Nothing is opened, moved or installed.'
  );
  for (const preview of [{ access: 'write' }, { access: 'read', look: false }, undefined])
    assert.equal(linkFolderLookSentence('Studio Manager', preview), '');
});

test('the door asks for the look only when told to', async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ directory: { id: 'd1' }, look: bodies.length === 2 }), {
      status: 201
    });
  };
  const plain = await linkWritableFolder('ws', 'token', fetchImpl);
  const asked = await linkWritableFolder('ws', 'token', fetchImpl, { look: true });
  assert.deepEqual(bodies, [
    { selection_token: 'token', access: 'write' },
    { selection_token: 'token', access: 'write', look: true }
  ]);
  assert.equal(plain.look, false);
  assert.equal(asked.look, true);
});

test('one source of words while the lead looks and once the report waits', () => {
  const words = linkedLookWords(looking);
  assert.equal(words.text, 'Studio Manager is looking around Albums');
  assert.equal(words.detail, 'Names only. 61 folders so far.');
  assert.equal(words.balloon, 'Looking around Albums… 61 folders so far.');
  assert.equal(words.status, 'Looking around Albums');
  assert.equal(words.sign, 'Looking…');
  assert.equal(words.waiting, false);

  const ready = linkedLookWords(reported('albums', 'Albums'));
  assert.equal(ready.text, 'Studio Manager looked around Albums');
  assert.equal(ready.status, 'Waiting for you');
  assert.equal(ready.sign, 'Report ready');
  assert.equal(ready.action, 'Review');
  assert.equal(ready.balloon, 'Albums holds 14 REAPER projects, each in its own folder.');

  // A run sets up the workspace, named as the card names it.
  assert.equal(
    linkedLookWords(reported('a', 'A', { state: 'setting_up', workspace_name: 'Studio' })).text,
    'Setting up Studio'
  );
  for (const state of ['kept', 'set_up'])
    assert.equal(linkedLookWords(reported('a', 'A', { state })), null, state);
  // The workspace's own report is not a linked look.
  assert.equal(linkedLookWords({ ...looking, link: '' }), null);
  assert.equal(linkedLookSign(reported('a', 'A', { state: 'kept' })), '');
});

test('the oldest waiting report speaks, with how many more wait', () => {
  const views = [looking, reported('night', 'Night Drive'), reported('loose', 'Loose')];
  const current = currentLinkedLook(views);
  assert.equal(current.view.link, 'night');
  assert.equal(current.more, 1);
  const next = linkedLookNextAction(views, 'ws');
  assert.equal(next.title, 'Studio Manager looked around Night Drive');
  assert.equal(next.description, '14 REAPER projects 1 more report wait.');
  assert.deepEqual(next.action, {
    owner: 'linked_look',
    kind: 'review',
    id: 'night',
    key: 'linked-look:report:ws:night',
    label: 'Review'
  });
  // A look alone: its ticket is the action.
  const alone = linkedLookNextAction([looking], 'ws');
  assert.equal(alone.title, 'Studio Manager is looking around Albums');
  assert.equal(alone.action.kind, 'ticket');
  assert.equal(alone.action.id, 't-albums');
  assert.equal(alone.action.label, 'Open ticket');
  assert.equal(linkedLookNextAction([], 'ws'), null);
});

test('the Next action strip leads with a linked look and does not repeat its ticket', () => {
  const view = resolveWorkspaceNextAction({
    workspaceId: 'ws',
    tasks: {
      state: 'ready',
      items: [{ id: 't-albums', title: 'Look around Albums', status: 'in_progress' }]
    },
    linkedLook: linkedLookNextAction([looking], 'ws')
  });
  assert.equal(view.kind, 'linked_look');
  assert.equal(view.title, 'Studio Manager is looking around Albums');
  assert.equal(view.ticketId, undefined);
  assert.ok(
    !view.ongoing.some(line => line.includes('Look around Albums')),
    view.ongoing.join('|')
  );
});

test('the Commander card and the balloon speak the same words', () => {
  const views = [reported('night', 'Night Drive')];
  assert.deepEqual(linkedLookStatus(views, 'studio manager'), {
    key: 'needs-you',
    label: 'Waiting for you',
    detail: 'Studio Manager looked around Night Drive'
  });
  assert.equal(linkedLookStatus(views, 'Someone Else'), null);
  const reviewed = [];
  const cue = linkedLookCue(views, { review: link => reviewed.push(link) });
  assert.equal(cue.kind, 'report');
  assert.equal(cue.line, 'Night Drive holds 14 REAPER projects, each in its own folder. · Review');
  assert.equal(cue.headline, 'Night Drive holds 14 REAPER projects, each in its own folder.');
  cue.activate();
  assert.deepEqual(reviewed, ['night']);
  assert.equal(linkedLookCue([looking]).kind, 'live');
  assert.equal(linkedLookCue([looking]).activate, null);
});

test('the building says Looking… or Report ready, then Linked folder again', () => {
  const dir = { id: 'albums', access: 'write' };
  assert.equal(folderStationState(dir, { look: 'Looking…' }).sign, 'Looking…');
  assert.deepEqual(folderStationState(dir, { look: 'Report ready' }), {
    sign: 'Report ready',
    value: 'Linked folder · Report ready',
    tone: 'attention'
  });
  assert.equal(folderStationState(dir, { look: '' }).sign, 'Linked folder');
  // The anchored folder keeps its own sign; a missing folder says so first.
  assert.equal(
    folderStationState(dir, { anchored: true, look: 'Looking…' }).sign,
    'Anchored folder'
  );
  assert.equal(
    folderStationState({ ...dir, missing: true }, { look: 'Looking…' }).sign,
    'Folder not found'
  );
});

test('a linked report is addressed by its workspace and its link', () => {
  assert.equal(
    folderAgentRecordPath({ workspaceID: 'ws 1', link: 'night' }),
    '/api/personal-assistant/folder-agent/ws%201/links/night'
  );
  assert.equal(
    folderAgentRecordPath({ workspace_id: 'ws' }),
    '/api/personal-assistant/folder-agent/ws'
  );
  assert.equal(
    folderAgentActionPath('ws', 'set_up', 'night'),
    '/api/personal-assistant/folder-agent/ws/links/night/setup'
  );
  assert.equal(folderAgentActionPath('ws', 'keep'), '/api/personal-assistant/folder-agent/ws/keep');
});

test('reports are read from the workspace’s links, and a failed read is not an empty list', async () => {
  const urls = [];
  const views = await fetchLinkedLooks('ws', async url => {
    urls.push(url);
    return new Response(JSON.stringify({ folder_agents: [looking] }), { status: 200 });
  });
  assert.deepEqual(urls, ['/api/personal-assistant/folder-agent/ws/links']);
  assert.equal(views.length, 1);
  assert.equal(await fetchLinkedLooks('ws', async () => new Response('', { status: 500 })), null);
  assert.equal(
    linkedReportSentence({ failure: 'The folder is no longer where it was.' }),
    'The folder is no longer where it was.'
  );
});
