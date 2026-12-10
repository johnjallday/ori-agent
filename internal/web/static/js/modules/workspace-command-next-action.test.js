import test from 'node:test';
import assert from 'node:assert/strict';
import { WorkspaceCommandView } from './workspace-command.js';
import { folderAgentReportView } from './folder-agent-card.js';

globalThis.document = { getElementById: () => null };
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
function view(tasks, extra = {}) {
  const result = new WorkspaceCommandView(null);
  result.page = { workspaceId: 'w', workspaceSlug: 'desk', tasks, ...extra };
  result.janitorActionState = () =>
    extra.janitorState || {
      workspaceId: 'w',
      applies: false,
      status: { state: 'not_applicable' }
    };
  return result;
}
const reviewState = () => ({
  workspaceId: 'w',
  generation: 1,
  applies: true,
  configured: true,
  readiness: 'ready',
  status: { state: 'ready' },
  batch: { state: 'ready' },
  history: { state: 'ready' },
  pendingCount: 4,
  rootId: 'root',
  batchId: 'batch',
  mode: 'manual'
});

test('the map handoff waits for the overlay to close and marks each prepared batch once', t => {
  let reducedMotion = false;
  globalThis.window = { location: { search: '' }, matchMedia: () => ({ matches: reducedMotion }) };
  t.after(() => delete globalThis.window);
  const command = view([]);
  command.viewMode = 'map';
  const classes = [];
  const node = { classList: { add: name => classes.push(name) } };
  command.container = { querySelector: () => node };
  const preview = { id: 'new', rootId: 'root', batchId: 'batch', consoleOpen: true };
  let action = {};
  command.janitorActionState = () => ({ workspaceId: 'w', firstPreview: action.filingPreview });
  command.markFilingPreviewHandoff();
  action = { filingPreview: preview };
  command.markFilingPreviewHandoff();
  assert.deepEqual(classes, [], 'no hydration or animation behind the console');
  preview.consoleOpen = false;
  command.markFilingPreviewHandoff();
  command.markFilingPreviewHandoff();
  preview.consoleOpen = true;
  command.markFilingPreviewHandoff();
  preview.consoleOpen = false;
  command.markFilingPreviewHandoff();
  assert.deepEqual(classes, ['is-preview-handoff']);
  reducedMotion = true;
  preview.batchId = 'second';
  command.markFilingPreviewHandoff();
  reducedMotion = false;
  command.markFilingPreviewHandoff();
  assert.equal(classes.length, 1, 'reduced motion suppresses rather than postpones the effect');
});

test('console subscription is identity scoped, deduplicated and disposable', () => {
  const snapshot = reviewState();
  const command = view([]);
  command.janitorActionState = () => snapshot;
  command.active = true;
  command.viewMode = 'details';
  let listener;
  let subscriptions = 0;
  let removals = 0;
  let renders = 0;
  const controller = {
    stationState: () => snapshot,
    subscribe: fn => {
      listener = fn;
      subscriptions++;
      return () => removals++;
    }
  };
  globalThis.window = { location: { search: '' }, FileJanitorConsole: controller };
  command.render = () => renders++;
  command.ensureFilingSubscription();
  command.ensureFilingSubscription();
  assert.equal(subscriptions, 1);
  snapshot.pendingCount++;
  listener({ workspaceId: 'other' });
  assert.equal(renders, 0);
  listener({ workspaceId: 'w' });
  listener({ workspaceId: 'w' });
  assert.equal(renders, 1);
  command.disposeCommandSubscriptions();
  snapshot.pendingCount++;
  listener({ workspaceId: 'w' });
  assert.equal(renders, 1);
  assert.equal(removals, 1);
  delete globalThis.window;
});

test('idle readiness is separate from queued work and missing roles', () => {
  const command = view([]);
  assert.equal(
    command.mapAgentStatus({ tasks: [], status: { key: 'idle' } }).label,
    'Ready to help'
  );
  for (const status of ['pending', 'queued', 'assigned', 'ready']) {
    assert.equal(
      command.mapAgentStatus({ tasks: [{ status, to: 'Curator' }], status: { key: 'idle' } }).key,
      'waiting'
    );
  }
  assert.equal(
    command.mapAgentStatus({ tasks: [{ status: 'failed' }], status: { key: 'idle' } }).label,
    'Needs attention'
  );
  assert.match(command.renderMapCommandRepair(), /No Commander/);
  assert.match(command.commandNodeOrchestrationCopy(0), /Works directly/);
});

for (const kind of ['station', 'detachment']) {
  test(`${kind} drag retains DOM during notifications and flushes the latest action on release`, async () => {
    const previous = globalThis.document;
    const handlers = {};
    globalThis.document = {
      getElementById: () => null,
      createElement: () => ({
        addEventListener: (name, fn) => {
          handlers[name] = fn;
        }
      })
    };
    let listener;
    const snapshot = reviewState();
    globalThis.window = {
      location: { search: '' },
      FileJanitorConsole: {
        stationState: () => snapshot,
        subscribe: fn => {
          listener = fn;
          return () => {};
        }
      }
    };
    try {
      const command = view([], { janitorState: snapshot });
      command.active = true;
      command.viewMode = 'map';
      command.publishWorkspaceViewMode = () => {};
      command.container = {
        querySelector: () => assert.fail('dragged DOM cannot be read or replaced')
      };
      command.ensureFilingSubscription();
      if (kind === 'station') command._stationDragActive = true;
      else {
        command.ensureDetachmentHost();
        handlers.pointerdown();
      }
      snapshot.pendingCount = 5;
      listener({ workspaceId: 'w' });
      assert.equal(command._renderDeferredByDrag, true);
      let painted = '';
      command.render = () => {
        painted = `${snapshot.pendingCount} files ready for review`;
        command._renderDeferredByDrag = false;
      };
      if (kind === 'station') {
        command._stationDrag = {
          moved: true,
          el: { classList: { remove() {} }, releasePointerCapture() {} }
        };
        command.handleStationPointerUp({ type: 'pointercancel' });
      } else {
        handlers.pointerup();
        await Promise.resolve();
      }
      assert.match(painted, /5 files ready for review/);
      if (kind === 'detachment') {
        painted = '';
        command._renderDeferredByDrag = true;
        handlers.pointerup();
        command.disposeCommandSubscriptions();
        await Promise.resolve();
        assert.equal(painted, '', 'teardown cancels a queued repaint');
      }
      command.disposeCommandSubscriptions();
    } finally {
      globalThis.document = previous;
      delete globalThis.window;
    }
  });
}

const folderRaw = (overrides = {}) => ({
  workspace_id: 'w',
  workspace_name: 'Albums',
  folder_name: 'Albums',
  agent_name: 'Albums Manager',
  state: 'reported',
  actions: ['set_up', 'keep', 'look_further'],
  premise: {
    state: 'asked',
    sentence: 'This looks like a music folder.',
    confirm: 'Yes, show me the plan',
    other: "It's something else"
  },
  chat: { session_id: 'thread-1', message_id: 'question-1', unread: true },
  ...overrides
});
const folderEntry = (overrides = {}, review = () => true) => {
  const raw = folderRaw(overrides);
  return { view: folderAgentReportView(raw), raw, review };
};

function commandWithFolderAgent(tasks = []) {
  const command = view(tasks);
  command.active = true;
  command.viewMode = 'map';
  command.renders = 0;
  command.render = () => {
    command.renders += 1;
  };
  return command;
}

test('launcher question follows the addressed report phase, not its unread bit or wording', () => {
  const command = commandWithFolderAgent();
  const question = (id = 'w', agent = 'Albums Manager') => command.folderAgentQuestion(id, agent);
  command.setFolderAgent('w', folderEntry());
  const premise = question();
  assert.equal(premise.status, 'Has a question for you');
  assert.ok(premise.key);
  assert.equal(question('other'), null);
  assert.equal(question('w', 'Someone else'), null);
  command.setFolderAgent(
    'w',
    folderEntry({ chat: { session_id: 'thread-1', message_id: 'question-1', unread: false } })
  );
  assert.deepEqual(question(), premise);
  for (const raw of [
    { premise: { state: 'confirmed', sentence: 'Answered' } },
    { state: 'looking' },
    { state: 'set_up', goal_offer: { goal: 'Suggested' } },
    { state: 'set_up' }
  ]) {
    command.setFolderAgent('w', folderEntry(raw));
    assert.equal(question(), null);
  }
  command.setFolderAgent(
    'w',
    folderEntry({ state: 'set_up', songs_offer: { ask: 'Learn them?' } })
  );
  assert.equal(question().status, premise.status);
  assert.notEqual(question().key, premise.key);
  command.setFolderAgent('w', folderEntry({ chat: null }));
  assert.deepEqual(question(), { status: premise.status, key: '' });
  command.setFolderAgent('w', null);
  assert.equal(question(), null);
});

test("the launcher opens the Commander's chat at the message, else does what Review does (FR15)", () => {
  const opened = [];
  globalThis.window = {
    location: { search: '' },
    PersonalAssistantPanel: {
      openFolderReport: (id, ref, trigger) => {
        opened.push([id, ref.sessionID, ref.messageID, trigger]);
        return Promise.resolve(true);
      }
    }
  };
  try {
    // The question has a message in the chat: it opens there.
    const command = commandWithFolderAgent();
    let reviewed = 0;
    command.setFolderAgent(
      'w',
      folderEntry({}, () => (reviewed += 1) > 0)
    );
    command.openFolderAgent(null);
    assert.equal(opened.length, 1);
    assert.deepEqual(opened[0].slice(0, 3), ['w', 'thread-1', 'question-1']);
    assert.equal(reviewed, 0, 'Review is only the fallback');

    // No message in the chat (nothing was posted): Review's own behaviour.
    const bare = commandWithFolderAgent();
    let review = 0;
    bare.setFolderAgent(
      'w',
      folderEntry({ chat: undefined }, () => (review += 1) > 0)
    );
    bare.openFolderAgent(null);
    assert.equal(review, 1);
    assert.equal(opened.length, 1, 'nothing opened in the chat');
    // The button opens nothing about a ticket and starts no work.
    assert.equal(bare.openFolderAgent(), true);
  } finally {
    delete globalThis.window;
  }
});

test('the Commander card says what it waits on, unless a ticket itself needs the person (FR16)', () => {
  const working = { id: 'look', status: 'in_progress', description: 'Look around Albums' };
  const done = { id: 'look', status: 'completed', description: 'Look around Albums', result: 'x' };
  const command = commandWithFolderAgent([working]);
  // No view yet: the status comes from tickets, as before.
  assert.equal(
    command.mapAgentStatus({ tasks: [working], name: 'Albums Manager' }).label,
    'Working'
  );

  command.setFolderAgent('w', folderEntry());
  const status = command.mapAgentStatus({ tasks: [working], name: 'Albums Manager' });
  assert.deepEqual(status, {
    key: 'needs-you',
    label: 'Has a question for you',
    detail: 'Albums Manager has a question about Albums'
  });
  // The same words after the ticket finished (no stale "Ready to help").
  assert.equal(
    command.mapAgentStatus({ tasks: [done], name: 'Albums Manager' }).label,
    'Has a question for you'
  );
  // It reads as one that asks the person, not as work.
  assert.equal(command.statusTone(status.key, status.label), 'needs-input');
  // Names match case-insensitively; another agent's card is its tickets' status.
  assert.equal(
    command.mapAgentStatus({ tasks: [], name: ' albums manager ' }).label,
    'Has a question for you'
  );
  assert.equal(command.mapAgentStatus({ tasks: [working], name: 'Someone Else' }).label, 'Working');

  // A ticket that itself needs the person keeps its own status.
  const blocked = { id: 'b', status: 'blocked' };
  const needsInput = { id: 'n', status: 'in_progress', context: { execution_step_waiting: true } };
  assert.equal(
    command.mapAgentStatus({ tasks: [blocked], name: 'Albums Manager' }).label,
    'Blocked'
  );
  assert.equal(
    command.mapAgentStatus({ tasks: [needsInput], name: 'Albums Manager' }).label,
    'Needs input'
  );

  // Each other waiting moment has its own status, from the same words.
  for (const [overrides, label] of [
    [{ premise: { state: 'confirmed', sentence: 'x' } }, 'Has a plan for you'],
    [
      { premise: { state: 'something_else', sentence: 'x', withdrawn: true } },
      'Nothing planned yet'
    ],
    [{ state: 'failed', premise: undefined }, 'Could not look']
  ]) {
    command.setFolderAgent('w', folderEntry(overrides));
    assert.equal(command.mapAgentStatus({ tasks: [], name: 'Albums Manager' }).label, label);
  }

  // Not waiting (it is setting up): the tickets say it, as before.
  command.setFolderAgent(
    'w',
    folderEntry({
      state: 'setting_up',
      premise: undefined,
      setup: { status: 'running', lines: [] }
    })
  );
  assert.equal(
    command.mapAgentStatus({ tasks: [working], name: 'Albums Manager' }).label,
    'Working'
  );
});

test('the linked manager waits quietly for Filing permission only on the Map', () => {
  const command = commandWithFolderAgent();
  const receipt = { state: 'set_up', setup: { status: 'done' }, premise: undefined };
  const status = name => command.mapAgentStatus({ name, tasks: [] }).label;
  command.setFolderAgent('w', folderEntry({ ...receipt, filing_permission_required: true }));
  assert.equal(status('Albums Manager'), 'Waiting for permission');
  assert.equal(status('Someone Else'), 'Ready to help');
  command.viewMode = 'details';
  assert.equal(status('Albums Manager'), 'Ready to help');
  command.viewMode = 'map';
  command.setFolderAgent('w', folderEntry(receipt));
  assert.equal(status('Albums Manager'), 'Ready to help');
  assert.equal(command.renders, 2);
});
