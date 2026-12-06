import test from 'node:test';
import assert from 'node:assert/strict';
import {
  currentLinkedLook,
  fetchLinkedLooks,
  fetchPlaceCard,
  linkedLooksRecommendFiling,
  linkedLookCue,
  linkedLookNextAction,
  linkedLookSign,
  linkedLookStatus,
  linkedLookWords,
  linkedReportSentence,
  postBecomePlace
} from './linked-folder-looks.js';
import {
  folderAgentActionPath,
  folderAgentCardView,
  folderAgentReceiptRows,
  folderAgentRecordPath,
  folderAgentReportView,
  folderAgentSetUpLabel
} from './folder-agent-card.js';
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

test('the main button names the result of a linked plan, never the hire card', () => {
  assert.equal(
    folderAgentSetUpLabel({ handoff: 'place', installs: [] }),
    'Create its own workspace…'
  );
  assert.equal(
    folderAgentSetUpLabel({ handoff: 'become', become: { workspace: 'test' }, installs: [] }),
    "Make it test's work folder"
  );
  // With the plan that follows it in hand one press does both, and the button
  // says what that plan's own button would.
  assert.equal(
    folderAgentSetUpLabel({
      handoff: 'become',
      become: { workspace: 'test' },
      installs: [],
      after: { handoff: '', installs: [{}, {}] }
    }),
    'Install plugins & set up'
  );
  assert.equal(
    folderAgentSetUpLabel({ handoff: 'become', installs: [], after: { installs: [] } }),
    'Set it up'
  );
  assert.equal(folderAgentSetUpLabel({ handoff: 'filing', installs: [] }), 'Review station build');
  // A plan that runs here keeps the fed path's words.
  assert.equal(folderAgentSetUpLabel({ handoff: '', installs: [{}] }), 'Install plugins & set up');
  assert.equal(folderAgentSetUpLabel({ installs: [] }), 'Set it up');
  const view = folderAgentReportView(
    reported('albums', 'Albums', {
      plan: {
        handoff: 'become',
        runnable: true,
        place_reason:
          'As a linked folder, its 8 songs get no workspaces of their own. As this workspace’s work folder, they can.',
        become: {
          workspace: 'test',
          rename_to: 'Albums',
          manager_from: 'test Manager',
          manager_to: 'Albums Manager'
        },
        steps: [
          {
            handle: 'become',
            kind: 'become',
            title: 'Make Albums this workspace’s work folder',
            chosen: true,
            excludes: 'place',
            excludes_also: ['reaper-tools']
          },
          {
            handle: 'place',
            kind: 'place',
            title: 'Give Albums a workspace of its own',
            excludes: 'become',
            excludes_also: ['reaper-tools']
          }
        ],
        lines: [],
        installs: [],
        hires: []
      },
      actions: ['set_up', 'keep', 'look_further']
    })
  );
  assert.equal(
    view.actions.find(action => action.id === 'set_up').label,
    "Make it test's work folder"
  );
  assert.deepEqual(view.plan.become, {
    workspace: 'test',
    renameTo: 'Albums',
    managerFrom: 'test Manager',
    managerTo: 'Albums Manager',
    lead: '',
    writable: false
  });
  assert.match(view.plan.placeReason, /^As a linked folder, its 8 songs/);
  assert.deepEqual(view.plan.steps[0].excludesAlso, ['reaper-tools']);
  assert.ok(!JSON.stringify(view.actions).toLowerCase().includes('hire card'));
});

test('becoming names only the report and whether to rename', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url, init.method, init.body]);
    return new Response(
      JSON.stringify({ folder_agent: { workspace_id: 'ws', state: 'reported' } }),
      {
        status: 200
      }
    );
  };
  const done = await postBecomePlace(
    { workspace_id: 'ws', link: 'albums' },
    { rename: true },
    fetchImpl
  );
  assert.deepEqual(calls, [
    ['/api/personal-assistant/folder-agent/ws/links/albums/become', 'POST', '{"rename":true}']
  ]);
  assert.equal(done.view.workspace_id, 'ws');
  // A second folder linked since: the report comes back redrawn, nothing changed.
  const changed = await postBecomePlace(
    { workspace_id: 'ws', link: 'albums' },
    {},
    async () =>
      new Response(
        JSON.stringify({
          error: 'This workspace links other folders now.',
          code: 'become_changed',
          folder_agent: { workspace_id: 'ws', link: 'albums', plan: { handoff: 'place' } }
        }),
        { status: 409 }
      )
  );
  assert.equal(changed.error, 'This workspace links other folders now.');
  assert.equal(changed.view.plan.handoff, 'place');
});

test('one press carries the plan that follows becoming, and a changed plan is redrawn on the owner’s own choice', async () => {
  const calls = [];
  const then = {
    plan_digest: 'd-after',
    selected: ['group', 'reaper-tools'],
    hire_faces: {},
    hire_edits: { 'home/manager': { name: 'Aster' } }
  };
  const started = await postBecomePlace(
    { workspace_id: 'ws', link: 'albums' },
    { rename: false, then },
    async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      return new Response(
        JSON.stringify({ folder_agent: { workspace_id: 'ws', state: 'setting_up' } }),
        { status: 200 }
      );
    }
  );
  // One request: the press and the plan it confirms. No second call sets up.
  assert.deepEqual(calls, [
    ['/api/personal-assistant/folder-agent/ws/links/albums/become', { rename: false, then }]
  ]);
  assert.equal(started.view.state, 'setting_up');

  // The plan changed since it was shown: nothing was changed, and the report
  // comes back with the plan after it asked again for the steps the owner had
  // ticked, their planned agents and their rename tick.
  calls.length = 0;
  const refused = await postBecomePlace(
    { workspace_id: 'ws', link: 'albums' },
    { rename: false, then },
    async (url, init) => {
      calls.push([url, JSON.parse(init.body)]);
      if (url.endsWith('/become'))
        return new Response(
          JSON.stringify({
            error: 'The plan changed since it was shown. Review it again. Nothing was changed.',
            plan_changed: true,
            folder_agent: {
              workspace_id: 'ws',
              link: 'albums',
              plan: { handoff: 'become', digest: 'd-linked', after: { digest: 'd-default' } }
            }
          }),
          { status: 409 }
        );
      return new Response(JSON.stringify({ plan: { digest: 'd-own-choice' } }), { status: 200 });
    }
  );
  assert.deepEqual(calls[1], [
    '/api/personal-assistant/folder-agent/ws/links/albums/plan',
    {
      after: true,
      rename: false,
      selected: ['group', 'reaper-tools'],
      hire_edits: { 'home/manager': { name: 'Aster' } }
    }
  ]);
  assert.match(refused.error, /Nothing was changed\.$/);
  assert.equal(refused.view.plan.digest, 'd-linked');
  assert.equal(refused.view.plan.after.digest, 'd-own-choice');
});

test('a hand-off receipt says the folder has a workspace of its own, what became of the link, and opens it', () => {
  const receiptOf = placeLink =>
    reported('albums', 'Albums', {
      state: 'set_up',
      workspace_name: 'Studio',
      setup: {
        status: 'done',
        lines: [],
        receipt: {
          place: { id: 'w2', name: 'Albums', route: '/workspaces/albums' },
          ...(placeLink ? { place_link: placeLink } : {})
        }
      }
    });
  const rows = placeLink => folderAgentReceiptRows(folderAgentReportView(receiptOf(placeLink)));
  assert.deepEqual(rows('read_only'), [
    {
      label: 'Placed',
      words: 'Albums has a workspace of its own: Albums. This link is now read only.',
      link: { text: 'Open Albums', href: '/workspaces/albums' }
    }
  ]);
  assert.equal(
    rows('writable')[0].words,
    'Albums has a workspace of its own: Albums. This link is still writable.'
  );
  // An earlier hand-off's receipt left its link as it was and says nothing of it.
  assert.equal(rows('')[0].words, 'Albums has a workspace of its own: Albums.');
  // The folder's building says so (PRD 24), and the receipt is about the
  // folder, not the workspace it is linked to.
  assert.equal(linkedLookSign(receiptOf('read_only')), 'Has its own workspace');
  assert.equal(
    folderAgentReportView(receiptOf('read_only')).title,
    'Albums has a workspace of its own'
  );
  assert.ok(!JSON.stringify(rows('read_only')).toLowerCase().includes('hire card'));
});

test('the hand-off card offers the write line, ticked, and sends it with the hire', () => {
  const card = folderAgentCardView({
    choice_token: 't',
    folder_name: 'Second Library',
    write: {
      folder: 'Second Library',
      line: 'Let its agents change files in Second Library',
      off: 'After this, no agent can change files in Second Library.'
    },
    hire: { agent_name: 'Second Library Manager', agents: [{ name: 'test Manager' }] }
  });
  assert.equal(card.write.checked, true);
  assert.equal(card.write.line, 'Let its agents change files in Second Library');
  // The current lead is listed, never preselected.
  assert.equal(card.hire.existing, '');
  assert.equal(folderAgentCardView({ choice_token: 't', folder_name: 'X' }).write, null);
});

test('the Filing plot follows a report that recommends Filing, not a bare link', () => {
  assert.equal(linkedLooksRecommendFiling([]), false);
  assert.equal(
    linkedLooksRecommendFiling([{ link: 'a', candidates: [{ kind: 'integration' }] }]),
    false
  );
  assert.equal(
    linkedLooksRecommendFiling([{ link: 'a', candidates: [{ kind: 'file_curator' }] }]),
    true
  );
  // The workspace's own report never counts here.
  assert.equal(linkedLooksRecommendFiling([{ candidates: [{ kind: 'file_curator' }] }]), false);
});

test('the hire card is asked for by the report, never by a path', async () => {
  const calls = [];
  const opened = await fetchPlaceCard({ workspaceID: 'ws', link: 'albums' }, async (url, init) => {
    calls.push([url, init.method, init.body]);
    return new Response(JSON.stringify({ card: { choice_token: 't', folder_name: 'Albums' } }), {
      status: 200
    });
  });
  assert.deepEqual(calls, [
    ['/api/personal-assistant/folder-agent/ws/links/albums/place', 'POST', '{}']
  ]);
  assert.equal(opened.card.folder_name, 'Albums');
  const refused = await fetchPlaceCard(
    { workspaceID: 'ws', link: 'albums' },
    async () =>
      new Response(JSON.stringify({ error: 'The report is not waiting for this.' }), {
        status: 409
      })
  );
  assert.equal(refused.error, 'The report is not waiting for this.');
});

test('a folder waiting its turn is signed Waiting to look, after the look in progress', () => {
  const waiting = { ...looking, link: 'night', folder_name: 'Night Drive', waiting: true };
  const words = linkedLookWords(waiting);
  assert.equal(words.sign, 'Waiting to look');
  assert.equal(words.status, 'Waiting to look');
  assert.equal(words.waiting, false);
  // The look in progress speaks, though the waiting folder was linked first.
  assert.equal(currentLinkedLook([waiting, looking]).view.link, 'albums');
  // A report waiting on the person still comes first.
  assert.equal(
    currentLinkedLook([waiting, looking, reported('loose', 'Loose')]).view.link,
    'loose'
  );
  assert.equal(linkedLookSign(waiting), 'Waiting to look');
});
