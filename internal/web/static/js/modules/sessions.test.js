import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import './folder-setup-visual.js';
import { createPlacementCards } from './assisted-workspace-placement.js';
import * as groupedApi from './grouped-creation-operation.js';
import {
  loadInitialWorkspaceTree,
  loadOnboardingStatus,
  onboardingGateDecision,
  resetOnboardingGateForTests
} from './onboarding-gate.js';

const source = readFileSync(new URL('./sessions.js', import.meta.url), 'utf8');
const continuitySource = readFileSync(
  new URL('./workspace-continuity.js', import.meta.url),
  'utf8'
);

function loadSessionManager(
  fetchImpl = async () => ({ ok: true, json: async () => ({}) }),
  windowOverrides = {},
  documentOverrides = {}
) {
  const window = { ...windowOverrides };
  // Loaded before sessions.js, as in base.tmpl.
  vm.runInNewContext(continuitySource, { window }, { filename: 'workspace-continuity.js' });
  const document = {
    addEventListener() {},
    getElementById() {},
    querySelector() {},
    ...documentOverrides
  };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap: windowOverrides.bootstrap,
      fetch: fetchImpl,
      console,
      URLSearchParams,
      Event,
      crypto: { randomUUID: () => 'review-key' },
      setTimeout,
      clearTimeout
    },
    { filename: 'sessions.js' }
  );
  return window.sessionManager;
}

test('a borrowed source shell refuses ordinary and inbox entry before mutating any creator state', async () => {
  const modal = { dataset: { sourceSetupOwner: 'music-folder' } };
  const manager = loadSessionManager(undefined, {}, { getElementById: () => modal });
  const warnings = [];
  manager.showToast = message => warnings.push(message);
  manager.beginWorkspaceCreatorContext = () =>
    assert.fail('ordinary context must not be initialized');
  manager.dismissCreationMapOutcome = () => assert.fail('source map outcome must not be dismissed');
  manager.workspaceBuildApi = () => assert.fail('source must never enter File Janitor transfer');
  manager.showAddWorkspaceModal({ name: 'Other' });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /Close the current setup review/);
  await assert.rejects(manager.openInboxWorkspacePlacement({}), /current workspace editor/);
  assert.equal(manager.pendingWorkspaceCreatorOptions, null);
});

test('a deferred optional summary does not acquire the software owner or its names-only setter', () => {
  const manager = loadSessionManager();
  manager.workspaceBuild = {
    session: {
      status: 'open',
      plan: { ready: true, first_task_deferred: true }
    }
  };
  assert.equal(manager.workspaceBuildUsesSetupReview(), false);
  manager.workspaceBuild.session.plan.software_review = true;
  assert.equal(manager.workspaceBuildUsesSetupReview(), true);
});

test('recognized setup cannot be dispatched from legacy controls or assistant proposals before shared final consent', async () => {
  let rendered = 0;
  const manager = loadSessionManager(async () => {
    throw new Error('No request before final consent');
  });
  manager.workspaceBuild = {
    session: {
      id: 'setup',
      status: 'open',
      version: 3,
      plan: { ready: true, first_task_deferred: true, digest: 'exact' }
    }
  };
  manager.workspaceBuild.session.plan.software_review = true;
  manager.workspaceBuildPane = () => ({ setupBrief: () => 'Exact brief' });
  manager.syncWorkspaceBuildPresentation = () => rendered++;
  await manager.setUpWorkspaceBuild({ brief: 'proposed', create_now: true });
  assert.equal(rendered, 1);
  assert.equal(manager.workspaceBuild.setupReviewUI.editing, false);
  manager.workspaceBuild.session.setup = { id: 'existing-owner-claim' };
  assert.equal(
    manager.workspaceBuildUsesSetupReview(),
    false,
    'existing setup continuation remains with its owner'
  );
});

test('recognized setup rechecks the exact owner terms after draft flushing and never confirms a replacement version', async () => {
  const manager = loadSessionManager(async () => {
    throw new Error('No creation or model request');
  });
  const build = {
    session: {
      id: 'setup',
      status: 'open',
      version: 3,
      plan: { ready: true, first_task_deferred: true, digest: 'exact' }
    },
    setupReviewUI: { automatic: true }
  };
  manager.workspaceBuild = build;
  build.session.plan.software_review = true;
  manager.workspaceBuildPane = () => ({ setupBrief: () => 'Exact brief' });
  manager.workspaceBuildSetupPressable = () => true;
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.flushWorkspaceBuildDraft = async () => {
    build.session.version++;
  };
  let confirms = 0;
  manager.setUpWorkspaceBuild = async () => confirms++;
  await manager.actOnWorkspaceBuildSetupReview(build, { action: 'confirm' });
  assert.equal(confirms, 0);
  assert.match(build.setupReviewUI.message, /terms changed/);
  manager.flushWorkspaceBuildDraft = async () => {};
  await manager.actOnWorkspaceBuildSetupReview(build, { action: 'confirm' });
  assert.equal(confirms, 1, 'only a new gesture on unchanged exact terms dispatches');
  const replacement = { ...build, session: { ...build.session, id: 'other' } };
  manager.workspaceBuild = replacement;
  await manager.actOnWorkspaceBuildSetupReview(build, { action: 'confirm' });
  assert.equal(confirms, 1, 'a replaced editor cannot confirm the old build');
});

test('software map confirmation delegates once to the original owner and rejects an obsolete creator generation', async () => {
  let calls = 0;
  const manager = loadSessionManager();
  const build = { setupReviewUI: {}, session: { id: 'source' } };
  const context = { generation: 7 };
  manager.workspaceBuild = build;
  manager.workspaceCreatorContext = context;
  manager.workspaceBuildSetupPressable = () => true;
  manager.workspaceBuildSetupNameCurrent = () => true;
  manager.workspaceBuildSetupReviewKey = () => 'exact';
  manager.workspaceBuildPane = () => ({ setupBrief: () => 'Exact brief' });
  manager.setUpWorkspaceBuild = async () => {
    calls++;
    build.setupReviewUI.accepted = true;
  };
  manager.returnFromWorkspaceMapPlacement = () => {};
  const placement = {
    token: 'site',
    revision: 1,
    phase: 'placing',
    creatorContext: context,
    creatorGeneration: 7,
    setupOwner: { build, key: 'exact' }
  };
  manager.workspaceMapPlacement = placement;
  assert.equal(await manager.confirmWorkspaceMapPlacement('site', { x: 4, y: 9 }), true);
  assert.equal(await manager.confirmWorkspaceMapPlacement('site', { x: 4, y: 9 }), false);
  assert.equal(calls, 1);
  placement.phase = 'placing';
  placement.inFlight = null;
  manager.workspaceCreatorContext = { generation: 8 };
  assert.equal(await manager.confirmWorkspaceMapPlacement('site', { x: 4, y: 9 }), false);
  assert.equal(calls, 1);
});

test('ordinary review edits use the existing canonical fields and reject replacement editor callbacks', async () => {
  const events = [];
  const name = { value: 'Original', dataset: {}, dispatchEvent: event => events.push(event.type) };
  const goal = {
    value: 'Original goal',
    dataset: {},
    dispatchEvent: event => events.push(event.type)
  };
  const manager = loadSessionManager(
    async () => {
      throw new Error('Rendering/editing cannot call a provider or create');
    },
    {},
    {
      getElementById: id => ({ folderNameInput: name, folderGoalInput: goal })[id]
    }
  );
  const context = { generation: 4, ordinaryReview: { generation: 4 } };
  manager.workspaceCreatorContext = context;
  manager.syncOrdinaryCreationReview = () => {};
  await manager.actOnOrdinaryCreationReview(context, { action: 'dirty' });
  assert.equal(context.ordinaryReview.dirty, true);
  await manager.actOnOrdinaryCreationReview(context, {
    action: 'edit',
    field: 'name',
    value: 'Reviewed name'
  });
  await manager.actOnOrdinaryCreationReview(context, {
    action: 'edit',
    field: 'mission',
    value: 'Exact reviewed goal 日本語'
  });
  assert.equal(name.value, 'Reviewed name');
  assert.equal(goal.value, 'Exact reviewed goal 日本語');
  assert.equal(goal.dataset.goalEdited, '1');
  assert.equal(context.ordinaryReview.dirty, false);
  assert.deepEqual(events, ['input', 'input']);
  manager.workspaceCreatorContext = { generation: 5 };
  await manager.actOnOrdinaryCreationReview(context, {
    action: 'edit',
    field: 'name',
    value: 'Late reply'
  });
  assert.equal(name.value, 'Reviewed name');
});

test('accepted ordinary creation cannot fall back to legacy POST when the picker projection resets', async () => {
  let calls = 0;
  const manager = loadSessionManager(
    async () => {
      calls++;
      throw new Error('Accepted creation repeated');
    },
    {},
    {
      getElementById: id => (id === 'workspaceCreationReviewPanel' ? {} : null)
    }
  );
  manager.workspaceCreatorContext = {
    ordinaryReview: { accepted: true, result: { id: 'proven' } }
  };
  manager.teamView = () => ({ isBlank: false });
  assert.equal(manager.usesUnifiedOrdinaryReview(), true);
  await manager.createFolder();
  assert.equal(calls, 0);
});

test('kind changes cannot discard an accepted, uncertain or retained reviewed operation', () => {
  for (const review of [
    { reference: { id: 'retained' } },
    { accepted: true },
    { result: { id: 'group' } },
    { actionInFlight: true }
  ]) {
    const manager = loadSessionManager(undefined, {
      WorkspaceCreatorState: {
        switchCreatorKind: () => {
          throw new Error('Must not replace retained owner');
        }
      }
    });
    manager.workspaceCreatorContext = { kind: 'workspace', ordinaryReview: review };
    manager.syncWorkspaceCreatorPresentation = () => {};
    assert.equal(manager.switchWorkspaceCreatorKind('group'), false);
    assert.equal(manager.workspaceCreatorContext.ordinaryReview, review);
  }
});

test('ordinary Group uses its existing roster owner while managed and selected-member Group actions stay separate', () => {
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => (id === 'workspaceCreationReviewPanel' ? {} : null)
    }
  );
  manager.workspaceCreatorContext = { mode: 'ordinary' };
  manager.isGroupCreator = () => true;
  manager.usesGroupRosterCreator = () => true;
  manager.teamView = () => ({});
  assert.equal(manager.usesUnifiedOrdinaryReview(), true);
  const material = manager.ordinaryCreationMaterialReview();
  assert.match(material.now, /reviewed Group Manager/);
  assert.match(material.facts[0].value, /does not grant access to member workspaces/);
  manager.usesGroupRosterCreator = () => false;
  assert.equal(manager.usesUnifiedOrdinaryReview(), false, 'managed Home keeps its own commit');
  manager.usesGroupRosterCreator = () => true;
  manager.workspaceCreatorContext.mode = 'selected-members';
  assert.equal(
    manager.usesUnifiedOrdinaryReview(),
    false,
    'member selection retains its approval owner'
  );
});

test('ordinary build review retains manual fallback and exact generic sources without borrowing specialized setup authority', () => {
  const manager = loadSessionManager(
    undefined,
    {},
    { getElementById: id => (id === 'workspaceCreationReviewPanel' ? {} : null) }
  );
  manager.workspaceCreatorContext = { mode: 'ordinary' };
  manager.isGroupCreator = () => false;
  manager.teamView = () => ({ isBlank: true });
  manager.workspaceBuild = { withdrawn: true };
  assert.equal(manager.usesUnifiedOrdinaryReview(), true);
  assert.equal(manager.ordinaryBuildReviewProblem(), '');
  for (const session of [{ folder: {} }, { link: {} }, { setup: {} }, { plan: { ready: true } }]) {
    manager.workspaceBuild = { session };
    assert.equal(manager.usesUnifiedOrdinaryReview(), false);
  }
  for (const source of [
    { folder: { observation: { id: 'held' }, recognition: { verdict: 'none' } } },
    { link: { observation: { id: 'link' } } }
  ]) {
    manager.workspaceBuild = { session: { id: 'build', version: 1, status: 'open', ...source } };
    assert.equal(manager.usesUnifiedOrdinaryReview(), true);
    assert.equal(manager.ordinaryBuildReviewProblem(), '');
  }
  for (const session of [
    { folder: { observation: { id: 'held' }, recognition: { verdict: 'project' } } },
    { folder: { observation: { id: 'held' } }, draft: { template_id: 'file-janitor' } },
    { placement_source: { offer_id: 'source' } }
  ]) {
    manager.workspaceBuild = { session };
    assert.equal(manager.usesUnifiedOrdinaryReview(), false);
  }
  manager.workspaceBuild = { session: { id: 'build', version: 1, status: 'open' }, busy: true };
  assert.match(manager.ordinaryBuildReviewProblem(), /Wait/);
  manager.workspaceBuild.busy = false;
  const key = manager.ordinaryCreationMaterialKey({ name: 'Exact draft' });
  manager.workspaceBuild.session.version++;
  assert.notEqual(manager.ordinaryCreationMaterialKey({ name: 'Exact draft' }), key);
  manager.workspaceBuild.session.status = 'created';
  assert.match(manager.ordinaryBuildReviewProblem(), /no longer open/);
});

test('clearing a redundant draft sync refreshes ordinary review readiness without sending another draft', async () => {
  const manager = loadSessionManager();
  const body = { draft: { name: 'Unchanged' } };
  const build = {
    session: { id: 'build', status: 'open' },
    draftUser: false,
    lastDraftKey: JSON.stringify({ draft: body.draft })
  };
  manager.workspaceBuild = build;
  manager.workspaceBuildDraftBody = () => body;
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.usesUnifiedOrdinaryReview = () => true;
  let renders = 0;
  manager.syncOrdinaryCreationReview = () => {
    renders++;
  };
  manager.workspaceBuildApi = () => {
    throw new Error('An unchanged draft must not write');
  };
  await manager.flushWorkspaceBuildDraft();
  assert.equal(build.draftUser, undefined);
  assert.equal(renders, 1);
});

test('refused source replacement only adopts an unchanged owner-bound version and never overwrites late local edits', async () => {
  for (const change of [
    'none',
    'draft',
    'folder',
    'link',
    'closed',
    'late-edit',
    'replaced-editor',
    'older-version'
  ]) {
    const manager = loadSessionManager();
    const session = {
      id: 'build',
      version: 3,
      status: 'open',
      draft: { name: 'Kept' },
      folder: { observation: { id: 'held' } },
      link: { observation: { id: 'link' } }
    };
    const build = { session };
    manager.workspaceBuild = build;
    let revision = 4;
    manager.workspaceBuildRevision = () => revision;
    const saved = structuredClone(session);
    saved.version = 5;
    if (change === 'draft') saved.draft.name = 'Other tab';
    if (change === 'folder') saved.folder.observation.id = 'other';
    if (change === 'link') saved.link.observation.id = 'other';
    if (change === 'closed') saved.status = 'created';
    if (change === 'older-version') saved.version = 2;
    let resolve;
    manager.workspaceBuildApi = () => ({
      read: () =>
        new Promise(done => {
          resolve = done;
        })
    });
    const adopted = [],
      conflicts = [];
    manager.adoptWorkspaceBuildSession = session => adopted.push(session);
    manager.adoptWorkspaceBuildConflict = session => conflicts.push(session);
    const pending = manager.recoverWorkspaceBuildAttachmentRefusal(build);
    if (change === 'late-edit') revision++;
    if (change === 'replaced-editor') manager.workspaceBuild = { session: { id: 'new' } };
    resolve({ ok: true, body: { session: saved } });
    await pending;
    assert.equal(adopted.length, change === 'none' ? 1 : 0, change);
    assert.equal(
      conflicts.length,
      ['draft', 'folder', 'link', 'closed'].includes(change) ? 1 : 0,
      change
    );
    assert.equal(session.draft.name, 'Kept');
  }
});

test('a definite ordinary refusal returns fresh roles to their existing owner without confirming new terms', () => {
  const events = [];
  const draft = { plan: { blueprintKey: 'template:neutral' } };
  const manager = loadSessionManager(undefined, {
    CreateWorkspaceTeamDraft: {
      setPlanReady: (_draft, key, plan) => events.push(['plan', key, plan.revision]),
      markPlanConflict: (_draft, _message, details) => events.push(['conflict', details.kind])
    }
  });
  const context = { ordinaryReview: {} };
  manager.workspaceCreatorContext = context;
  manager.ensureWorkspaceTeamDraft = () => draft;
  manager.goToWizardStep = step => events.push(['step', step]);
  manager.refreshWorkspaceReview = () => {};
  manager.announceWorkspaceTeamChange = () => {};
  manager.showWorkspaceCreateError = message => events.push(['message', message]);
  manager.createFolder = () => {
    throw new Error('Refusal cannot confirm changed terms');
  };
  manager.applyOrdinaryCreationRefusal(context, {
    message: 'Review changed roles',
    refusal: { conflict: { type: 'team_readiness', fresh_plan: { revision: 'fresh' } } }
  });
  assert.deepEqual(events, [
    ['plan', 'template:neutral', 'fresh'],
    ['conflict', 'team-readiness'],
    ['step', 3],
    ['message', 'Review changed roles']
  ]);
});

function groupedFixture(responses) {
  const values = new Map();
  const localStorage = {
    getItem: key => values.get(key) || null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key)
  };
  const calls = [];
  const manager = loadSessionManager(
    async (url, options = {}) => {
      calls.push([url, options.method || 'GET', options.body ? JSON.parse(options.body) : null]);
      const next = responses.shift();
      if (!next) throw new Error(`unexpected ${url}`);
      if (next.throw) throw new Error('lost');
      return {
        ok: next.status >= 200 && next.status < 300,
        status: next.status,
        headers: { get: name => (name === 'X-Ori-Group-Commit-Phase' ? next.phase || '' : '') },
        json: async () => next.body
      };
    },
    { localStorage }
  );
  const context = {
    generation: 1,
    ordinaryReview: { generation: 1, owner: 'grouped', groupedApi }
  };
  manager.workspaceCreatorContext = context;
  manager.groupRequirementDraft = { review: { input_digest: 'a'.repeat(64) } };
  return { manager, context, calls, localStorage };
}

const groupedPayload = () => ({
  name: 'Field notes',
  template_id: 'plugin:fixture:research',
  group_composition: 'grouped',
  group_review_token: 'reviewed-destination',
  idempotency_key: 'one-operation'
});
const groupedComplete = () => ({
  status: 200,
  body: {
    group_requirement_operation: {
      state: 'complete',
      workspace_id: 'child',
      home_workspace_id: 'home',
      operation_digest: 'b'.repeat(64),
      layout_subject_new: true
    },
    folder: { id: 'child', kind: 'workspace', status: 'active', parent_id: 'home' }
  }
});

test('grouped creation retains its exact lookup before the one requirement-owned POST and proves the result', async () => {
  const { manager, context, calls, localStorage } = groupedFixture([
    {
      status: 201,
      phase: 'succeeded',
      body: { folder: { id: 'child' }, assistant_station_id: 'home' }
    },
    groupedComplete()
  ]);
  const outcome = await manager.dispatchGroupedCreation(
    context,
    '/api/workspaces',
    groupedPayload(),
    { candidate: { x: 40, y: 80 } }
  );
  assert.equal(outcome.state, 'complete');
  assert.equal(outcome.result.folder.parent_id, 'home', 'canonical observed folder replaces reply');
  assert.deepEqual(
    calls.map(([url, method]) => [url, method]),
    [
      ['/api/workspaces', 'POST'],
      ['/api/workspaces/group-requirements/observe', 'POST']
    ]
  );
  assert.deepEqual(calls[1][2], {
    group_review_token: 'reviewed-destination',
    idempotency_key: 'one-operation',
    input_digest: 'a'.repeat(64)
  });
  assert.deepEqual(
    groupedApi.savedGroupedCreationGeometry(localStorage, context.ordinaryReview.reference),
    { candidate: { x: 40, y: 80 } }
  );
});

test('grouped creation sends nothing when another confirmed grouped operation is retained', async () => {
  const { manager, context, calls, localStorage } = groupedFixture([]);
  groupedApi.retainGroupedCreationReference(localStorage, {
    group_review_token: 'older-tab',
    idempotency_key: 'older',
    input_digest: 'c'.repeat(64)
  });
  const outcome = await manager.dispatchGroupedCreation(
    context,
    '/api/workspaces',
    groupedPayload()
  );
  assert.equal(outcome.state, 'not_sent');
  assert.equal(calls.length, 0);
  assert.equal(
    groupedApi.savedGroupedCreationReference(localStorage).group_review_token,
    'older-tab',
    'the older tab reference is not erased'
  );
});

test('only a pre-acceptance phase is a grouped refusal; other failures stay observational', async () => {
  const unrecorded = { status: 404, body: { group_requirement_operation: { state: 'x' } } };
  const recorded = { status: 202, body: { group_requirement_operation: { state: 'claimed' } } };
  const claimRefusal = { status: 409, phase: 'outcome_unknown', body: { error: 'stale Home' } };
  for (const [responses, state] of [
    [[{ status: 409, phase: 'not_accepted', body: { error: 'Review again' } }], 'refused'],
    [[{ status: 409, body: { error: 'conflict without phase' } }], 'outcome_unknown'],
    [[{ status: 500, phase: 'accepted', body: { error: 'after claim' } }], 'outcome_unknown'],
    [[{ throw: true }], 'outcome_unknown'],
    // A final Claim refusal with no recorded operation accepted nothing.
    [[claimRefusal, unrecorded], 'refused'],
    [[claimRefusal, recorded], 'outcome_unknown']
  ]) {
    const { manager, context, calls, localStorage } = groupedFixture([...responses]);
    const outcome = await manager.dispatchGroupedCreation(
      context,
      '/api/workspaces',
      groupedPayload()
    );
    assert.equal(outcome.state, state);
    assert.equal(
      calls.filter(([url]) => url === '/api/workspaces').length,
      1,
      'no automatic retry or replacement creation'
    );
    assert.equal(calls.length, responses.length, 'only the original operation is read');
    assert.ok(
      groupedApi.savedGroupedCreationReference(localStorage),
      'lookup stays until the owner releases it'
    );
  }
});

test('a grouped success reply that the journal cannot prove is not positioned', async () => {
  const mismatch = groupedComplete();
  mismatch.body.folder.id = 'same-name-other';
  mismatch.body.group_requirement_operation.workspace_id = 'same-name-other';
  const { manager, context } = groupedFixture([
    { status: 201, phase: 'succeeded', body: { folder: { id: 'child' } } },
    mismatch
  ]);
  const outcome = await manager.dispatchGroupedCreation(
    context,
    '/api/workspaces',
    groupedPayload()
  );
  assert.equal(outcome.state, 'outcome_unknown');
  assert.equal(outcome.result, undefined);
});

test('import, post-create hires, assistant builds and Group creators keep their own owners', () => {
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => (id === 'workspaceCreationReviewPanel' ? {} : null)
    }
  );
  manager.workspaceCreatorContext = { mode: 'ordinary', generation: 1 };
  manager.isGroupCreator = () => false;
  manager.groupRequirementDraft = { composition: 'grouped' };
  const view = { payload: {} };
  assert.equal(manager.groupedRequirementReviewEligible(view), true);
  assert.equal(manager.usesUnifiedOrdinaryReview(view), true);
  // A legacy post-create assistant hire is not part of the reviewed request.
  assert.equal(
    manager.groupedRequirementReviewEligible({ payload: { assistant_hire: {} } }),
    false
  );
  manager.workspaceBuild = { session: { id: 'build' } };
  assert.equal(manager.groupedRequirementReviewEligible(view), false);
  manager.workspaceBuild = null;
  // Import keeps its real verb and duplicate handling; never a placement.
  manager.importModeEnabled = true;
  assert.equal(manager.usesUnifiedOrdinaryReview(view), false);
  manager.importModeEnabled = false;
  // Launchers with their own callbacks keep their legacy return.
  manager.workspaceCreatorContext = { mode: 'ordinary', generation: 1, onCreated: () => {} };
  assert.equal(manager.usesUnifiedOrdinaryReview(view), false);
  manager.workspaceCreatorContext = { mode: 'guided', generation: 1 };
  assert.equal(manager.usesUnifiedOrdinaryReview(view), false);
});

test('grouped results state the observed Base link and keep partial staffing partial', () => {
  const manager = loadSessionManager();
  manager.folders = [{ id: 'home', name: 'Research Program Base' }];
  assert.equal(
    manager.groupedCreationResultLine(
      {
        assistant_station_id: 'home',
        team_completion: { state: 'partial', missing_required_roles: [{ role_id: 'lead' }] }
      },
      { parent_id: 'home' }
    ),
    'Linked to Base “Research Program Base”; the Base was not changed or moved. Its team setup is incomplete (1 required role missing). Complete the existing workspace team; Ori will not create another workspace.'
  );
  assert.equal(
    manager.groupedCreationResultLine({ team_completion: { state: 'complete' } }, {}),
    'Standalone: no Base link was made.'
  );
});

test('a grouped result whose Home was created in the same operation is never positioned as one building', async () => {
  const complete = groupedComplete();
  complete.body.group_requirement_operation.requires_composite_layout = true;
  const { manager, context } = groupedFixture([
    { status: 201, phase: 'succeeded', body: { folder: { id: 'child' } } },
    complete
  ]);
  const outcome = await manager.dispatchGroupedCreation(
    context,
    '/api/workspaces',
    groupedPayload(),
    {
      candidate: { x: 1, y: 2 }
    }
  );
  assert.equal(outcome.state, 'complete');
  assert.equal(outcome.compositeLayout, true);
});

test('a carried final receipt fences an older in-flight quiet review for another request', async () => {
  let release;
  const manager = loadSessionManager(
    () =>
      new Promise(resolve => {
        release = () =>
          resolve({
            ok: true,
            json: async () => ({
              group_requirement_review: { state: 'ready_grouped', review_token: 'teamless' }
            })
          });
      })
  );
  manager.workspaceCreatorContext = { generation: 1 };
  manager.refreshWorkspaceReview = () => {};
  manager.refreshWizardChrome = () => {};
  manager.reviewedDestinationLine = () => '';
  const reviewed = { name: 'Field notes', role_staffing: [{ role_id: 'lead' }] };
  const reviewedKey = JSON.stringify({ ...reviewed, group_composition: 'grouped' });
  const draft = {
    composition: 'grouped',
    reviewRequestSeq: 1,
    review: { review_token: 'reviewed', payloadKey: reviewedKey, idempotencyKey: 'op' }
  };
  manager.groupRequirementDraft = draft;
  const quiet = manager.prepareGroupRequirementCommit(
    '/api/workspaces',
    { name: 'Field notes' },
    { quiet: true }
  );
  const final = { ...reviewed };
  assert.equal(await manager.prepareGroupRequirementCommit('/api/workspaces', final), true);
  assert.equal(final.group_review_token, 'reviewed');
  release();
  assert.equal(await quiet, false);
  assert.equal(draft.review.review_token, 'reviewed', 'the late teamless reply is dropped');
});

test('grouped review is reviewed only by the receipt for the current request and never by a Base guess', () => {
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => (id === 'folderNameInput' ? { value: 'Field notes' } : null)
    }
  );
  const request = { payload: { name: 'Field notes', template_id: 'plugin:fixture:research' } };
  manager.currentCreateRequest = () => request;
  manager.currentCreationBlueprint = () => ({});
  const material = {
    now: 'Create one workspace with the reviewed team. No scan.',
    later: 'Later.'
  };
  manager.groupRequirementDraft = {
    composition: 'grouped',
    projection: { home: { exists: false, proposed_name: 'Research Base' } }
  };
  let view = manager.groupedCreationReview(material);
  assert.equal(view.reviewed, false);
  assert.match(view.problem, /Prepare “Research Base” in Details first/);
  assert.equal(view.row.actionLabel, 'Prepare Base in Details');

  const key = JSON.stringify({ ...request.payload, group_composition: 'grouped' });
  manager.groupRequirementDraft = {
    composition: 'grouped',
    projection: { home: { exists: true, name: 'Research Base', workspace_id: 'home' } },
    review: {
      review_token: 'token',
      payloadKey: key,
      home_name: 'Research Base',
      home_workspace_id: 'home'
    }
  };
  view = manager.groupedCreationReview(material);
  assert.equal(view.reviewed, true);
  assert.equal(view.homeWorkspaceID, 'home');
  assert.match(view.destination, /existing Base “Research Base”.*position are unchanged/);
  assert.match(view.now, /^Create one project workspace inside “Research Base”.* No scan\.$/);

  manager.groupRequirementDraft.review.payloadKey = 'an older request';
  assert.equal(manager.groupedCreationReview(material).reviewed, false);
  // A refused quiet review for this exact request is stated, not awaited.
  manager.groupRequirementDraft.quietReviewError = {
    key,
    message: 'Name belongs to a saved agent.'
  };
  assert.match(
    manager.groupedCreationReview(material).problem,
    /^Name belongs to a saved agent\. Change the team or details to review again\. Nothing was created\.$/
  );
  manager.groupRequirementDraft.quietReviewError = {
    key,
    message: 'you already have an agent named "X"; assign it or choose another name'
  };
  assert.match(
    manager.groupedCreationReview(material).problem,
    /^You already have an agent named "X"; assign it or choose another name\. Change the team/
  );
  manager.groupRequirementDraft.quietReviewError = { key: 'older', message: 'stale' };
  assert.match(
    manager.groupedCreationReview(material).problem,
    /^Reviewing this exact destination/
  );

  const standaloneKey = JSON.stringify({ ...request.payload, group_composition: 'standalone' });
  manager.groupRequirementDraft = {
    composition: 'standalone',
    projection: { home: { exists: true, name: 'Research Base', workspace_id: 'home' } },
    review: { review_token: 'token', payloadKey: standaloneKey, selected_composition: 'standalone' }
  };
  view = manager.groupedCreationReview(material, 'Archive');
  assert.equal(view.reviewed, true);
  assert.equal(view.homeWorkspaceID, '', 'a standalone project gets no Base preview parent');
  assert.match(view.destination, /^Standalone project in group Archive · No Base/);
  assert.match(view.now, /^Create one standalone project workspace .* no Base link\./);
});

test('ordinary result metadata is read-only, exact-operation-bound and editor-fenced', async () => {
  const reference = { id: 'operation', digest: 'digest' };
  const proven = { id: 'resource', name: 'Proven name' };
  let current = {
    ...proven,
    blueprint_id: 'calendar-ops',
    shared_data: {
      workspace_creation_operation_id: reference.id,
      workspace_creation_operation_digest: reference.digest
    },
    template_provenance: { setup_wizard: { steps: [{ title: 'Connect' }] } }
  };
  const calls = [];
  const manager = loadSessionManager(async (url, options) => {
    calls.push([url, options]);
    return {
      ok: true,
      json: async () =>
        url.endsWith('/setup-wizard')
          ? {
              success: true,
              setup: {
                workspace_id: proven.id,
                applicable: true,
                state: 'not_started',
                current_step_id: 'connect',
                steps: [{ id: 'connect', title: 'Connect' }]
              }
            }
          : current
    };
  });
  const context = { ordinaryReview: { reference } };
  manager.workspaceCreatorContext = context;
  assert.equal(await manager.observeOrdinaryCreationResource(context, proven), current);
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], '/api/workspaces/resource');
  assert.equal(calls[1][0], '/api/workspaces/resource/setup-wizard');
  assert.ok(
    calls.every(([, options]) => options.method === undefined),
    'GET only, never a setup continuation'
  );
  assert.equal(
    manager.ordinaryCreationSetupHint(current, context.ordinaryReview.setupObservation),
    'Connect'
  );
  current = { ...current, shared_data: { workspace_creation_operation_id: 'foreign' } };
  assert.equal(await manager.observeOrdinaryCreationResource(context, proven), proven);
  assert.match(context.ordinaryReview.resourceObservationWarning, /could not be verified/);
  manager.workspaceCreatorContext = { ordinaryReview: {} };
  assert.equal(await manager.observeOrdinaryCreationResource(context, proven), null);
});

test('ordinary result hints read canonical saved setup without continuing or inferring readiness', () => {
  const manager = loadSessionManager(async () => {
    throw new Error('Projection must not request setup');
  });
  const resource = { id: 'canonical' };
  const setup = {
    workspace_id: resource.id,
    applicable: true,
    state: 'not_started',
    current_step_id: 'connect',
    steps: [
      { id: 'connect', title: 'Connect your calendar' },
      { id: 'configure', title: 'Map operations' }
    ]
  };
  assert.equal(manager.ordinaryCreationSetupHint(resource, setup), 'Connect your calendar');
  setup.state = 'in_progress';
  setup.current_step_id = 'configure';
  assert.equal(manager.ordinaryCreationSetupHint(resource, setup), 'Map operations');
  setup.current_step_id = 'unknown';
  assert.equal(manager.ordinaryCreationSetupHint(resource, setup), 'Review saved blueprint setup');
  setup.state = 'ready';
  assert.equal(manager.ordinaryCreationSetupHint(resource, setup), '');
  assert.equal(manager.ordinaryCreationSetupHint({}, setup), '');
  assert.equal(
    manager.ordinaryCreationSetupHint({ id: 'foreign' }, { ...setup, state: 'not_started' }),
    ''
  );
});

test('ad-hoc folder declarations are fenced metadata, preserve owned input edits and cannot become Blank', () => {
  const path = { value: '/synthetic/folder' };
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => (id === 'projectTemplatePathInput' ? path : null),
      querySelector: () => null
    }
  );
  manager.workspaceCreatorContext = { generation: 2 };
  manager.isWorkspaceCreator = () => true;
  manager.usesExistingProject = () => false;
  manager.workspaceReviewDetailChoices = () => [];
  const source = {
    path: path.value,
    source_digest: 'a'.repeat(64),
    readiness: { state: 'ready' },
    template: {
      id: 'folder',
      name: 'Neutral folder blueprint',
      has_skeleton: false,
      inputs: {
        schema_version: 1,
        fields: [
          { id: 'rate', label: 'Rate', type: 'number', default: 24, min: 1, max: 100, step: 1 }
        ]
      }
    }
  };
  manager.templateAgentPlan = { folder_template: source };
  manager.applyFolderTemplateReview(source);
  assert.equal(manager.currentCreationBlueprint().name, 'Neutral folder blueprint');
  assert.equal(manager.folderTemplateReviewProblem(), '');
  manager.blueprintInputsDraft.values.rate = '48';
  manager.blueprintInputsDraft.touched.rate = true;
  const key = manager.ordinaryCreationMaterialKey({ template_path: path.value });
  const changed = {
    ...source,
    source_digest: 'b'.repeat(64),
    template: {
      ...source.template,
      inputs: {
        ...source.template.inputs,
        fields: [{ ...source.template.inputs.fields[0], max: 40 }]
      }
    }
  };
  manager.templateAgentPlan = { folder_template: changed };
  manager.applyFolderTemplateReview(changed);
  assert.equal(
    manager.blueprintInputsDraft.values.rate,
    '48',
    'server metadata cannot overwrite a human choice'
  );
  assert.match(manager.blueprintInputsProblem().message, /between 1 and 40/);
  assert.notEqual(manager.ordinaryCreationMaterialKey({ template_path: path.value }), key);
  const review = manager.ordinaryCreationMaterialReview();
  assert.match(review.rows[0].detail, /no project scaffold/);
  assert.doesNotMatch(review.now, /Scaffold/);
  manager.templateAgentPlan = null;
  assert.match(manager.folderTemplateReviewProblem(), /Wait/);
  assert.equal(
    manager.currentCreationBlueprint().name,
    'Neutral folder blueprint',
    'last display survives an in-flight check but cannot dispatch'
  );
  path.value = '/replacement';
  assert.equal(manager.currentCreationBlueprint(), null);
  assert.throws(() => manager.applyFolderTemplateReview(source), /could not be reviewed/);
  path.value = source.path;
  manager.workspaceCreatorContext = { generation: 3 };
  assert.equal(manager.currentCreationBlueprint(), null, 'no old editor source adoption');
});

test('ordinary blueprint review reads typed inputs, resources and advanced choices without changing their owners', () => {
  const template = {
    id: 'custom:neutral',
    name: 'Neutral blueprint',
    has_skeleton: true,
    starter_tasks: [{ description: 'Later task' }],
    setup_wizard: { steps: [{ title: 'Connect account' }, { title: 'Review access' }] }
  };
  const manager = loadSessionManager(
    async () => {
      throw new Error('Review cannot request a model or create');
    },
    {
      ProjectTemplateCard: {
        getSelectedTemplate: () => template,
        shouldOpenAfterCreate: () => true
      },
      WorkspaceTagsCard: { getPayloadFields: () => ({ tags: ['custom', 'scope'] }) }
    },
    { querySelector: () => ({ dataset: { color: '#123456' } }) }
  );
  manager.usesExistingProject = () => false;
  manager.blueprintInputReviewLines = () => ['Tempo: 104 BPM', 'Mode: File-only'];
  manager.workspaceReviewDetailChoices = () => ['Opens the project after creation'];
  const before = JSON.stringify(template);
  const review = manager.ordinaryCreationMaterialReview();
  assert.equal(review.blueprint, 'Neutral blueprint');
  assert.ok(review.rows.some(row => row.label === 'Project files'));
  assert.ok(review.facts.some(row => row.value === 'Tempo: 104 BPM'));
  assert.ok(review.facts.some(row => row.value === 'custom, scope'));
  assert.match(review.now, /Scaffold|starter tasks|opens after creation/);
  assert.match(review.later, /Connect account → Review access/);
  assert.match(review.later, /No account or runtime access/);
  assert.equal(JSON.stringify(template), before);
  template.has_skeleton = false;
  const metadataOnly = manager.ordinaryCreationMaterialReview();
  assert.equal(
    metadataOnly.rows.some(row => row.label === 'Project files'),
    false
  );
  assert.doesNotMatch(metadataOnly.now, /Scaffold/);
  manager.usesExistingProject = () => true;
  manager.existingProjectChoice = {
    folderDisplay: '/synthetic/project',
    entryName: 'song.rpp',
    selectionToken: 'not-display-authority'
  };
  const linked = manager.ordinaryCreationMaterialReview();
  assert.match(linked.rows[0].detail, /Linked, not moved or changed/);
  assert.equal(linked.rows[0].value, '/synthetic/project');
  assert.doesNotMatch(JSON.stringify(linked), /not-display-authority/);
  assert.doesNotMatch(linked.now, /Scaffold/);
});

test('ordinary map review fingerprint includes the explicit open-project choice without executing it', () => {
  const manager = loadSessionManager();
  const payload = { name: 'Project', blueprint_inputs: { tempo: 104 } };
  assert.notEqual(
    manager.ordinaryCreationMaterialKey(payload, false),
    manager.ordinaryCreationMaterialKey(payload, true)
  );
  assert.equal(payload.blueprint_inputs.tempo, 104);
});

test('ordinary automatic selection clears geometry without editing the canonical draft or dispatching', async () => {
  let cancelled = 0,
    abandoned = 0;
  const manager = loadSessionManager(
    async () => {
      throw new Error('Selection cannot confirm');
    },
    { OriWorkspaceMap: { cancelBuild: () => cancelled++ } }
  );
  const context = { generation: 1, ordinaryReview: { generation: 1, candidate: { x: 38, y: 76 } } };
  manager.workspaceCreatorContext = context;
  manager.syncOrdinaryCreationReview = () => {};
  manager.abandonWorkspaceMapPlacement = () => abandoned++;
  await manager.actOnOrdinaryCreationReview(context, { action: 'suggested' });
  assert.equal(context.ordinaryReview.automatic, true);
  assert.equal(context.ordinaryReview.candidate, null);
  assert.equal(cancelled, 1);
  assert.equal(abandoned, 1);
});

test('ordinary review serializes double activation before asynchronous readiness checks', async () => {
  const manager = loadSessionManager();
  const context = { generation: 1, ordinaryReview: { generation: 1 } };
  manager.workspaceCreatorContext = context;
  manager.syncOrdinaryCreationReview = () => {};
  let release,
    calls = 0;
  const waiting = new Promise(resolve => {
    release = resolve;
  });
  manager.createFolder = async () => {
    calls++;
    await waiting;
  };
  const first = manager.submitOrdinaryCreationReview(context, 'confirm');
  const second = manager.submitOrdinaryCreationReview(context, 'confirm');
  assert.equal(calls, 1);
  release();
  await Promise.all([first, second]);
  assert.equal(context.ordinaryReview.actionInFlight, false);
});

test('an ordinary late saved review cannot install its reference in a replacement editor', async () => {
  const manager = loadSessionManager();
  let release;
  const waiting = new Promise(resolve => {
    release = resolve;
  });
  const context = {
    generation: 2,
    ordinaryReview: { generation: 2, api: { reviewCreationOperation: () => waiting } }
  };
  manager.workspaceCreatorContext = context;
  const pending = manager.prepareOrdinaryCreationOperation(context, { name: 'Reviewed' });
  manager.workspaceCreatorContext = { generation: 3 };
  release({ id: 'operation', digest: 'digest' });
  assert.equal(await pending, null);
  assert.equal(context.ordinaryReview.reference, undefined);
});

test('ordinary position repair targets only the proven result and never repeats creation', async () => {
  const repairs = [];
  const manager = loadSessionManager(
    async () => {
      throw new Error('Layout repair cannot create');
    },
    {
      OriWorkspaceMap: {
        retryPlacement: async (id, point) => {
          repairs.push({ id, point });
          return true;
        }
      }
    }
  );
  const point = { x: 38, y: 76 };
  const context = {
    generation: 2,
    ordinaryReview: {
      generation: 2,
      accepted: true,
      result: { id: 'proven' },
      positionFailed: true,
      candidate: point
    }
  };
  manager.workspaceCreatorContext = context;
  manager.syncOrdinaryCreationReview = () => {};
  await manager.actOnOrdinaryCreationReview(context, { action: 'retry-position' });
  assert.deepEqual(repairs, [{ id: 'proven', point }]);
  assert.equal(context.ordinaryReview.positionFailed, false);
});

test('return and re-enter fences an old map commit even when display fields stay unchanged', async () => {
  const calls = [];
  const manager = loadSessionManager(undefined, {
    OriWorkspaceMap: { beginPlacement: spec => calls.push(spec), endPlacement() {} }
  });
  const context = { generation: 8 };
  manager.workspaceCreatorContext = context;
  manager.refreshWizardChrome = () => {};
  const first = manager.beginWorkspaceMapPlacement({
    payload: { name: 'Same Home', kind: 'group' },
    candidate: { x: 76, y: 228 },
    groupHomeOwner: { reviewedKey: 'original-material' }
  });
  assert.equal(manager.returnFromWorkspaceMapPlacement(first.token, 'escape'), true);
  const second = manager.beginWorkspaceMapPlacement({
    payload: { name: 'Same Home', kind: 'group' },
    groupHomeOwner: { reviewedKey: 'changed-role-or-review' }
  });
  assert.notEqual(second, first);
  assert.notEqual(second.token, first.token);
  assert.ok(second.revision > first.revision);
  assert.deepEqual(JSON.parse(JSON.stringify(second.candidate)), { x: 76, y: 228 });
  let dispatches = 0;
  manager.confirmManagedHomeMapPlacement = async () => {
    dispatches++;
    return true;
  };
  assert.equal(await calls[0].onConfirm(first.token, { x: 76, y: 228 }), false);
  assert.equal(dispatches, 0);
  assert.equal(await calls[1].onConfirm(second.token, { x: 76, y: 228 }), true);
  assert.equal(dispatches, 1);
});

test('a stale placement callback cannot submit a replacement ordinary editor', async () => {
  const manager = loadSessionManager();
  const old = { generation: 1 };
  manager.workspaceCreatorContext = { generation: 2 };
  manager.workspaceMapPlacement = {
    token: 'old',
    phase: 'placing',
    creatorContext: old,
    creatorGeneration: 1
  };
  manager.createFolder = async () => {
    throw new Error('Stale callback submitted');
  };
  assert.equal(await manager.confirmWorkspaceMapPlacement('old', { x: 38, y: 76 }), false);
});

test('inbox entry transfers only references and opens the returned draft without generic model admission', async () => {
  const calls = [];
  const manager = loadSessionManager();
  const session = {
    id: 'build',
    status: 'open',
    draft: { name: 'Exact name' },
    placement_source: { offer_id: 'offer', target: { conversation_id: 'chat' } }
  };
  manager.workspaceBuildApi = () => ({
    fromInbox: async input => {
      calls.push(input);
      return { ok: true, body: { session } };
    }
  });
  let opened;
  manager.showAddWorkspaceModal = options => {
    opened = options;
  };
  const input = {
    offer_id: 'offer',
    conversation_id: 'chat',
    brief: ' exact\ngoal ',
    monitoring: false
  };
  assert.equal(await manager.openInboxWorkspacePlacement(input, { mode: 'map' }), session);
  assert.deepEqual(calls, [input]);
  assert.equal(opened.inboxPlacement.session, session);
  assert.equal(opened.inboxPlacement.mode, 'map');
  assert.equal(opened.fixedKind, 'workspace');
});

test('a late inbox handoff cannot open a newer conversation or replace its editor', async () => {
  let current = true;
  let resolve;
  const manager = loadSessionManager();
  manager.workspaceBuildApi = () => ({
    fromInbox: () =>
      new Promise(done => {
        resolve = done;
      })
  });
  manager.showAddWorkspaceModal = () => assert.fail('late handoff opened an editor');
  const pending = manager.openInboxWorkspacePlacement(
    { offer_id: 'offer' },
    { current: () => current }
  );
  current = false;
  resolve({ ok: true, body: { session: { id: 'reserved' } } });
  assert.equal(await pending, null);
});

test('inbox handoff cannot replace a suspended editor or an editor opened and closed during its reply', async () => {
  const manager = loadSessionManager();
  manager.workspaceBuild = { placement: { onMap: true } };
  manager.workspaceBuildApi = () => ({
    fromInbox: () => assert.fail('overlapping editor entered handoff')
  });
  await assert.rejects(manager.openInboxWorkspacePlacement({}), /current workspace editor/);
  manager.workspaceBuild = null;
  let resolve;
  manager.workspaceBuildApi = () => ({
    fromInbox: () =>
      new Promise(done => {
        resolve = done;
      })
  });
  manager.showAddWorkspaceModal = () => assert.fail('late reply replaced another editor');
  const pending = manager.openInboxWorkspacePlacement({});
  manager.workspaceCreatorGeneration++;
  resolve({ ok: true, body: { session: { id: 'saved' } } });
  assert.equal(await pending, null);
});

test('placement conflict recovery explicitly reads the same draft and preserves local choices on failure or a late reply', async () => {
  for (const outcome of ['fresh', 'accepted', 'failed', 'foreign', 'late']) {
    const current = outcome === 'fresh' || outcome === 'accepted';
    const manager = loadSessionManager();
    const build = {
      session: { id: 'saved', status: 'open' },
      placement: {},
      draftConflict: true,
      draftError: true,
      janitorMonitoring: false
    };
    manager.workspaceBuild = build;
    manager.syncWorkspaceBuildPresentation = () => {};
    manager.readCurrentWorkspaceBuild = async input => {
      assert.equal(input, build);
      if (outcome === 'late') manager.workspaceBuild = {};
      return {
        ok: outcome !== 'failed',
        body: {
          session: {
            id: outcome === 'foreign' ? 'other' : 'saved',
            status: 'open',
            // Only an accepted preparation restores monitoring. An old draft
            // preference must not turn a fresh hire into setup on reload.
            placement_monitoring: outcome !== 'accepted',
            preparation: outcome === 'accepted' ? { monitoring: true } : undefined
          }
        }
      };
    };
    let applied = 0;
    manager.applyWorkspaceBuildSession = async (session, options) => {
      assert.equal(options.resume, true);
      assert.equal(session.id, 'saved');
      applied++;
    };
    if (['failed', 'foreign'].includes(outcome))
      await assert.rejects(manager.reloadInboxWorkspaceDraft(build), /local edits are still kept/);
    else await manager.reloadInboxWorkspaceDraft(build);
    assert.equal(applied, current ? 1 : 0);
    assert.equal(build.draftConflict, !current);
    assert.equal(build.janitorMonitoring, outcome === 'accepted');
  }
});

test('closing placement restores its source only while focus still belongs to the old editor', () => {
  for (const focusedElsewhere of [false, true]) {
    const focused = {};
    const manager = loadSessionManager(undefined, {}, { activeElement: focused, body: {} });
    let returned = 0;
    manager.workspaceCreatorContext = {
      inboxPlacement: {
        onReturn: () => {
          returned++;
          return true;
        }
      }
    };
    manager.workspaceBuild = { placement: { host: { contains: () => !focusedElsewhere } } };
    manager.abandonWorkspaceMapPlacement =
      manager.flushWorkspaceBuildDraft =
      manager.discardWorkspaceTeamDraft =
        () => {};
    manager.teardownWorkspaceBuild = () => {
      manager.workspaceBuild = null;
    };
    manager.workspaceCreatorClosed();
    assert.equal(returned, focusedElsewhere ? 0 : 1);
  }
});

test('a refused or unverifiable inbox handoff has no ordinary-create fallback', async () => {
  for (const result of [
    { ok: false, body: { code: 'build_conflict', error: 'Resolve the other build first.' } },
    { ok: true, body: { session: { id: 'wrong', placement_source: { offer_id: 'different' } } } }
  ]) {
    const manager = loadSessionManager();
    manager.workspaceBuildApi = () => ({ fromInbox: async () => result });
    manager.showAddWorkspaceModal = () => assert.fail('unverified draft opened');
    await assert.rejects(manager.openInboxWorkspacePlacement({ offer_id: 'offer' }));
  }
});

test('a build_conflict refusal keeps the draft it names for the card to offer', async () => {
  const manager = loadSessionManager();
  const build = { id: 'other', name: 'Garage Sync', cancellable: true };
  manager.workspaceBuildApi = () => ({
    fromInbox: async () => ({
      ok: false,
      status: 409,
      body: {
        code: 'build_conflict',
        message: 'Another workspace draft is still unfinished.',
        details: { build_id: 'other', build }
      }
    })
  });
  manager.showAddWorkspaceModal = () => assert.fail('conflicting draft opened');
  await assert.rejects(manager.openInboxWorkspacePlacement({ offer_id: 'offer' }), error => {
    assert.equal(error.code, 'build_conflict');
    assert.deepEqual(error.details, { build_id: 'other', build });
    assert.equal(error.message, 'Another workspace draft is still unfinished.');
    return true;
  });
});

test('both inbox entries open review without automatically activating map placement', async () => {
  for (const mode of ['map', 'suggested']) {
    const host = { parentElement: {} };
    const manager = loadSessionManager(
      undefined,
      {
        OriAssistedWorkspacePlacement: {
          createPlacementCards: () => ({}),
          mountPlacementPanel: () => ({})
        }
      },
      { getElementById: () => host }
    );
    const session = { id: 'current', status: 'open' };
    manager.mountWorkspaceBuildPane = manager.syncWorkspaceBuildPresentation = () => {};
    manager.newWorkspaceBuildState = () => ({});
    manager.applyWorkspaceBuildSession = async value => {
      manager.workspaceBuild.session = value;
    };
    manager.placeInboxWorkspaceDraft = () => assert.fail('review was skipped');
    assert.equal(
      await manager.startInboxWorkspacePlacement({ inboxPlacement: { session, mode } }),
      true
    );
    assert.equal(manager.workspaceBuild.placement.ready, true);
    assert.equal(manager.workspaceBuild.placement.onMap, undefined);
  }
});

test('unreviewed, unsaved and conflicted setups cannot enter placement', () => {
  for (const state of [
    { current: false },
    { dirty: true },
    { draftInFlight: true },
    { draftError: true },
    { draftConflict: true }
  ]) {
    const manager = loadSessionManager();
    manager.workspaceBuild = {
      session: { status: 'open' },
      placement: { ready: true, dirty: state.dirty },
      ...state
    };
    manager.workspaceBuildPreparationCurrent = () => state.current !== false;
    manager.hideWorkspaceCreatorModal = () => assert.fail('unreviewed placement opened');
    manager.placeInboxWorkspaceDraft();
    assert.equal(manager.workspaceBuild.placement.onMap, undefined);
  }
});

test('manual review cannot confirm before placement; automatic selection remains inert', async () => {
  const manager = loadSessionManager();
  const placement = { mode: 'map', candidate: { x: 1, y: 2 } };
  manager.workspaceBuild = { session: { status: 'open' }, placement };
  let confirmations = 0;
  manager.confirmWorkspaceBuildPreparation = async () => {
    confirmations++;
  };
  manager.syncWorkspaceBuildPresentation = manager.returnInboxWorkspaceToReview = () => {};
  await manager.actOnInboxWorkspacePlacement({ action: 'confirm' });
  assert.equal(confirmations, 0);
  await manager.actOnInboxWorkspacePlacement({ action: 'suggested' });
  assert.equal(confirmations, 0);
  assert.equal(placement.candidate, null);
  assert.equal(placement.mode, 'suggested');
  await manager.actOnInboxWorkspacePlacement({ action: 'confirm' });
  assert.equal(confirmations, 1);
});

test('reviewed inbox map gestures confirm once; previews and stale or changed reviews never create', async () => {
  let spec;
  const listeners = new Map();
  const emit = name => (listeners.get(name) || []).forEach(callback => callback());
  let confirmations = 0;
  const modal = {
    dataset: {},
    addEventListener: (name, callback) =>
      listeners.set(name, [...(listeners.get(name) || []), callback]),
    removeEventListener: (name, callback) =>
      listeners.set(
        name,
        (listeners.get(name) || []).filter(item => item !== callback)
      )
  };
  const manager = loadSessionManager(
    undefined,
    {
      innerWidth: 1440,
      OriWorkspaceMap: {
        beginPlacement: value => {
          spec = value;
          return true;
        }
      },
      setTimeout: callback => callback(),
      bootstrap: {
        Modal: {
          getInstance: () => ({ _isTransitioning: true, hide: () => emit('hidden.bs.modal') })
        }
      }
    },
    {
      getElementById: id => (id === 'addFolderModal' ? modal : null),
      querySelector: () => ({ getClientRects: () => [{}] }),
      body: { append() {} }
    }
  );
  const placement = {
    ready: true,
    token: 'source-generation',
    candidate: null,
    host: { classList: { add() {} }, contains: () => false }
  };
  const build = {
    session: { status: 'open', draft: { name: 'Inbox' } },
    janitorReview: { inbox_hire_only: true },
    placement
  };
  manager.workspaceBuild = build;
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.syncInboxWorkspacePlacement = () => {};
  manager.confirmWorkspaceBuildPreparation = () => {
    confirmations++;
    build.acceptedPreparation = true;
  };
  let reviewCurrent = true;
  let returns = 0;
  manager.returnInboxWorkspaceToReview = () => {
    returns++;
  };
  manager.workspaceBuildPreparationCurrent = () => reviewCurrent;
  manager.placeInboxWorkspaceDraft();
  assert.equal(spec, undefined, 'placement waits for the opening transition');
  emit('shown.bs.modal');
  assert.equal(spec.mode, 'reviewed-setup');
  assert.match(spec.actionCopy.confirmLabel, /Hire and create/);
  assert.doesNotMatch(Object.values(spec.actionCopy).join(' '), /scan/i);
  assert.equal(spec.onSelect, undefined);
  assert.deepEqual(JSON.parse(JSON.stringify(spec.origin)), {});
  spec.onCandidate(placement.token, { x: 12, y: 24 });
  assert.deepEqual(JSON.parse(JSON.stringify(placement.candidate)), { x: 12, y: 24 });
  assert.equal(confirmations, 0);
  for (const flag of ['preparationBusy', 'preparationUncertain', 'acceptedPreparation']) {
    build[flag] = true;
    spec.onCandidate(placement.token, { x: 13, y: 24 });
    assert.equal(await spec.onConfirm(placement.token, { x: 100, y: 200 }), false);
    assert.deepEqual(JSON.parse(JSON.stringify(placement.candidate)), { x: 12, y: 24 }, flag);
    delete build[flag];
  }
  spec.onCandidate(placement.token, { x: 13, y: 24 });
  assert.equal(placement.candidate.x, 13, 'nudges only remember geometry');
  manager.workspaceBuild = { session: { id: 'newer' }, placement: { candidate: null } };
  assert.equal(await spec.onConfirm(placement.token, { x: 100, y: 200 }), false);
  assert.equal(manager.workspaceBuild.placement.candidate, null);
  assert.equal(confirmations, 0);
  manager.workspaceBuild = build;
  reviewCurrent = false;
  assert.equal(await spec.onConfirm(placement.token, { x: 50, y: 60 }), false);
  assert.equal(returns, 1);
  assert.equal(confirmations, 0);
  reviewCurrent = true;
  placement.onMap = false;
  assert.equal(
    await spec.onConfirm(placement.token, { x: 50, y: 60 }),
    false,
    'closed map callback cannot confirm'
  );
  placement.onMap = true;
  manager.confirmWorkspaceBuildPreparation = () => {};
  assert.equal(
    await spec.onConfirm(placement.token, { x: 50, y: 60 }),
    false,
    'definite refusal returns to review'
  );
  assert.equal(returns, 2);
  manager.confirmWorkspaceBuildPreparation = () => {
    confirmations++;
    build.acceptedPreparation = true;
  };
  assert.equal(await spec.onConfirm(placement.token, { x: 50, y: 60 }), true);
  assert.equal(confirmations, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(placement.candidate)), { x: 50, y: 60 });
  assert.equal(await spec.onConfirm(placement.token, { x: 70, y: 80 }), false);
  assert.equal(confirmations, 1);
  build.session.status = 'abandoned';
  placement.onMap = false;
  spec = undefined;
  manager.placeInboxWorkspaceDraft();
  assert.equal(spec, undefined, 'a cancelled draft cannot reopen map placement');
});

test('Map disappearing or setup starting during modal suspension returns the same choices to review', () => {
  for (const interruption of ['hidden', 'preparing', 'stale-review']) {
    let hidden;
    let visible = true;
    let reviewCurrent = true;
    let returned = 0;
    const modal = {
      dataset: {},
      addEventListener: (_event, callback) => {
        hidden = callback;
      }
    };
    const manager = loadSessionManager(
      undefined,
      {
        innerWidth: 1440,
        OriWorkspaceMap: { beginPlacement: () => assert.fail('late placement activation') }
      },
      {
        getElementById: () => modal,
        querySelector: () => ({ getClientRects: () => (visible ? [{}] : []) })
      }
    );
    const point = { x: 760, y: 456 };
    const build = {
      session: { status: 'open', draft: { name: 'Keep my choices' } },
      placement: { ready: true, token: 'current', candidate: point }
    };
    manager.workspaceBuild = build;
    manager.hideWorkspaceCreatorModal = () => {};
    manager.workspaceBuildPreparationCurrent = () => reviewCurrent;
    manager.returnInboxWorkspaceToReview = () => {
      returned++;
    };
    manager.placeInboxWorkspaceDraft();
    if (interruption === 'hidden') visible = false;
    else if (interruption === 'preparing') build.preparationBusy = true;
    else reviewCurrent = false;
    hidden();
    assert.equal(returned, 1);
    assert.equal(build.placement.candidate, point);
    assert.equal(build.session.draft.name, 'Keep my choices');
  }
});

test('draft adoption does not transiently disable the next keyboard control before autosave settles', () => {
  const manager = loadSessionManager();
  const rendered = [];
  const build = {
    session: { status: 'open', draft: { name: 'Saved' } },
    draftInFlight: Promise.resolve(),
    placement: { host: { contains: () => false }, panel: { update: view => rendered.push(view) } }
  };
  manager.workspaceBuild = build;
  manager.workspaceBuildPane = () => null;
  manager.inboxWorkspacePlacementCards = () => [];
  manager.workspaceBuildPreparationCurrent = () => false;
  manager.syncInboxWorkspacePlacement();
  assert.equal(rendered.length, 0);
  build.draftInFlight = null;
  manager.syncInboxWorkspacePlacement();
  assert.equal(rendered.length, 1);
  assert.equal(rendered[0].busy, false);
  assert.equal(rendered[0].draft.name, 'Saved');
});

test('Back and slot navigation wait for queued material edits without claiming a later editor', async () => {
  for (const action of ['back', 'agent', 'folder', 'place']) {
    for (const replaced of [false, true]) {
      const manager = loadSessionManager();
      manager.workspaceBuild = { session: { status: 'open' }, placement: { onMap: true } };
      let finish;
      let returned = 0;
      manager.flushWorkspaceBuildDraft = () =>
        new Promise(resolve => {
          finish = resolve;
        });
      manager.returnInboxWorkspaceToReview = () => {
        returned++;
      };
      manager.placeInboxWorkspaceDraft = manager.returnInboxWorkspaceToReview;
      manager.collapseWorkspaceBuild =
        manager.goToWizardStep =
        manager.openWorkspaceBuildFolderChooser =
        manager.syncWorkspaceBuildPresentation =
          () => {};
      const moving = manager.actOnInboxWorkspacePlacement({ action });
      assert.equal(returned, 0);
      if (replaced) manager.workspaceBuild = {};
      finish();
      await moving;
      assert.equal(returned, replaced ? 0 : 1);
    }
  }
});

test('placement reconciliation reads its exact build instead of invoking generic model admission', async () => {
  const manager = loadSessionManager();
  const ids = [];
  manager.workspaceBuildApi = () => ({
    read: async id => {
      ids.push(id);
      return { ok: true };
    },
    create: () => assert.fail('generic build admission')
  });
  await manager.readCurrentWorkspaceBuild({
    session: { id: 'exact-build', placement_source: { offer_id: 'source' } }
  });
  assert.deepEqual(ids, ['exact-build']);
});

test('placement cards refuse hostile, cross-generation, stale and in-flight selections before setters', async () => {
  for (const kind of [
    'raw',
    'foreign',
    'stale',
    'wrong-slot',
    'dirty',
    'saving',
    'accepted',
    'closed',
    'hidden'
  ]) {
    const manager = loadSessionManager();
    const cards = createPlacementCards(() => 'opaque-current');
    cards.update(1, [{ kind: 'agent', id: 'Journal', label: 'Journal' }]);
    const placement = { cards, cardsOpen: kind !== 'hidden', dirty: kind === 'dirty' };
    manager.workspaceBuild = {
      placement,
      session: {
        id: 'build',
        version: kind === 'stale' ? 2 : 1,
        status: kind === 'closed' ? 'abandoned' : 'open'
      },
      draftInFlight: kind === 'saving' ? Promise.resolve() : null,
      acceptedPreparation: kind === 'accepted' ? {} : null
    };
    manager.syncWorkspaceBuildPresentation = () => {};
    manager.findExistingRosterAgent = manager.attachWorkspaceBuildFolder = () =>
      assert.fail(`${kind} reached a material setter`);
    await manager.actOnInboxWorkspaceCard({
      action: 'card-use',
      slot: kind === 'wrong-slot' ? 'folder' : 'agent',
      key:
        kind === 'raw'
          ? '{"name":"Journal","path":"/arbitrary"}'
          : kind === 'foreign'
            ? 'opaque-another-editor'
            : 'opaque-current'
    });
    assert.match(placement.message, /Use a current setup card/);
  }
});

test('assisted cancellation uses transition-safe close and never reopens a hidden map draft', () => {
  for (const changedGeneration of [false, true]) {
    const listeners = new Map();
    const modal = {
      dataset: {},
      addEventListener: (name, callback) => listeners.set(name, callback),
      removeEventListener: name => listeners.delete(name)
    };
    let hidden = 0;
    const instance = { _isTransitioning: true, hide: () => hidden++ };
    const manager = loadSessionManager(
      undefined,
      { setTimeout: callback => callback(), bootstrap: { Modal: { getInstance: () => instance } } },
      { getElementById: () => modal }
    );
    manager.workspaceBuild = { placement: {}, session: { status: 'abandoned' } };
    manager.workspaceCreatorContext = {};
    manager.closeInboxWorkspacePlacement();
    assert.equal(hidden, 0);
    if (changedGeneration) manager.workspaceCreatorContext = {};
    listeners.get('shown.bs.modal')();
    assert.equal(hidden, changedGeneration ? 0 : 1);
  }
  const modal = { dataset: { suspendedForMapPlacement: 'draft' } };
  const manager = loadSessionManager(undefined, {}, { getElementById: () => modal });
  manager.workspaceBuild = { placement: { onMap: true }, session: { status: 'abandoned' } };
  let closed = 0;
  manager.workspaceCreatorClosed = () => {
    closed++;
  };
  manager.hideWorkspaceCreatorModal = () => assert.fail('map cancellation reopened the modal');
  manager.closeInboxWorkspacePlacement();
  assert.equal(closed, 1);
  assert.equal(modal.dataset.suspendedForMapPlacement, undefined);
});

test('placement monitoring alone changes the canonical draft sync key', async () => {
  for (const placement of [true, false]) {
    const manager = loadSessionManager();
    const writes = [];
    const build = {
      session: { id: 'draft', status: 'open', version: 1 },
      janitorMonitoring: false,
      draftUser: true
    };
    manager.workspaceBuild = build;
    manager.workspaceBuildDraftBody = () => ({
      draft: { name: 'Same draft' },
      version: build.session.version,
      ...(placement ? { monitoring: build.janitorMonitoring } : {})
    });
    manager.workspaceBuildApi = () => ({
      draft: async (_id, body) => {
        writes.push(body);
        return { ok: true, body: { session: { ...build.session, version: body.version + 1 } } };
      }
    });
    manager.workspaceBuildPane = () => ({ applySession() {} });
    manager.rememberWorkspaceBuildSession = () => {};
    manager.syncWorkspaceBuildPresentation = () => {};
    for (const mode of [false, true, false]) {
      build.janitorMonitoring = mode;
      build.draftUser = true;
      await manager.flushWorkspaceBuildDraft({ force: true });
    }
    assert.equal(writes.length, placement ? 3 : 1);
    if (placement)
      assert.deepEqual(
        writes.map(write => write.monitoring),
        [false, true, false]
      );
  }
});

test('a copied workspace this build cannot restore blocks the ordinary import and says why', async () => {
  const elements = new Map([
    ['folderImportPathInput', { value: '/synthetic/selected' }],
    ['folderImportContinuityNotice', { hidden: true }],
    ['folderImportContinuityTitle', { textContent: '' }],
    ['folderImportContinuityText', { textContent: '' }],
    ['createFolderBtn', { disabled: false }],
    ['folderImportDuplicateWarning', { style: {} }],
    ['folderImportDuplicateText', { textContent: '' }]
  ]);
  const manager = loadSessionManager(
    async () => ({
      ok: true,
      json: async () => ({
        success: true,
        continuity: {
          status: 'review_required',
          import_supported: false,
          contains_modern_child: true,
          saved_work: {
            tasks: 2,
            completed_tasks: 1,
            interrupted_tasks: 1,
            collaboration_messages: 1,
            attachments: 1,
            owned_files: 1,
            external_references: 1
          }
        },
        duplicate: { found: true, workspace_id: 'different' }
      })
    }),
    {},
    { getElementById: id => elements.get(id) || null }
  );
  manager.importModeEnabled = true;
  await manager.checkImportDuplicate('/synthetic/selected');
  // The ordinary Import Folder button never runs over a copied checkpoint.
  assert.equal(elements.get('createFolderBtn').disabled, true);
  assert.equal(elements.get('folderImportContinuityNotice').hidden, false);
  assert.match(
    elements.get('folderImportContinuityTitle').textContent,
    /Restoring saved work is not available here/
  );
  assert.match(elements.get('folderImportContinuityText').textContent, /Nothing was imported/);
  assert.equal(elements.get('folderImportDuplicateWarning').style.display, 'none');
  manager.clearImportContinuityReview();
  assert.equal(elements.get('createFolderBtn').disabled, false);
  assert.equal(elements.get('folderImportContinuityNotice').hidden, true);
});

// The import field takes a typed path. What is typed goes through the folder
// picker's typed-path check, like every other "paste a folder path" field.
function importPathManager(respond) {
  const note = {
    textContent: '',
    hidden: true,
    revealed: 0,
    scrollIntoView() {
      this.revealed++;
    }
  };
  const elements = new Map([
    ['folderImportPathInput', { value: '', focus() {} }],
    ['folderImportPathNote', note]
  ]);
  const requests = [];
  const manager = loadSessionManager(
    async (url, options = {}) => {
      requests.push({ url, body: JSON.parse(options.body || '{}') });
      const result = respond(JSON.parse(options.body || '{}'));
      return { ok: result.status < 400, status: result.status, json: async () => result.body };
    },
    {},
    { getElementById: id => elements.get(id) || null }
  );
  manager.importModeEnabled = true;
  const checked = [];
  const named = [];
  const toasts = [];
  manager.checkImportDuplicate = async path => {
    checked.push(path);
  };
  manager.prefillWorkspaceNameFromImportPath = path => named.push(path);
  manager.showToast = (message, kind) => toasts.push([message, kind]);
  return {
    manager,
    requests,
    checked,
    named,
    toasts,
    input: elements.get('folderImportPathInput'),
    note: elements.get('folderImportPathNote')
  };
}

test('a typed import path is checked, and "~/" becomes the real folder before the import looks at it', async () => {
  const f = importPathManager(() => ({
    status: 200,
    body: {
      success: true,
      selected: true,
      path: '/Users/riley/Music/REAPER Projects',
      selection_token: 'tok'
    }
  }));
  f.input.value = '~/Music/REAPER Projects';
  await f.manager.resolveTypedImportPath(f.input.value);
  assert.deepEqual(f.requests, [
    { url: '/api/folder-picker/select-path', body: { path: '~/Music/REAPER Projects' } }
  ]);
  assert.equal(f.input.value, '/Users/riley/Music/REAPER Projects');
  assert.deepEqual(f.named, ['/Users/riley/Music/REAPER Projects']);
  assert.deepEqual(f.checked, ['/Users/riley/Music/REAPER Projects']);
  assert.equal(f.note.hidden, true);
});

test('a typed import path outside the home folder keeps its warning under the field', async () => {
  const f = importPathManager(() => ({
    status: 200,
    body: {
      success: true,
      selected: true,
      path: '/Volumes/Sessions',
      warning: 'outside_home',
      warning_note: 'This folder is outside your home folder.'
    }
  }));
  f.input.value = '/Volumes/Sessions';
  await f.manager.resolveTypedImportPath(f.input.value);
  // Already canonical: nothing is rewritten or renamed.
  assert.equal(f.input.value, '/Volumes/Sessions');
  assert.deepEqual(f.named, []);
  assert.equal(f.note.textContent, 'This folder is outside your home folder.');
  assert.equal(f.note.hidden, false);
  assert.doesNotMatch(f.note.textContent, /outside_home/);
});

test('a refused typed import path says why and leaves the import its own check', async () => {
  const f = importPathManager(() => ({
    status: 422,
    body: { success: false, error: 'Use the full path to the folder, starting with / or ~/.' }
  }));
  f.input.value = 'Music/REAPER Projects';
  await f.manager.resolveTypedImportPath(f.input.value);
  assert.equal(f.input.value, 'Music/REAPER Projects');
  assert.equal(f.note.textContent, 'Use the full path to the folder, starting with / or ~/.');
  assert.deepEqual(f.checked, ['Music/REAPER Projects']);
  assert.deepEqual(f.toasts, []);
});

test('an answer about text the user has since changed is dropped', async () => {
  let f;
  f = importPathManager(() => {
    f.input.value = '~/Music/Other';
    return { status: 200, body: { success: true, selected: true, path: '/Users/riley/Music' } };
  });
  f.input.value = '~/Music';
  await f.manager.resolveTypedImportPath('~/Music');
  assert.equal(f.input.value, '~/Music/Other');
  assert.deepEqual(f.checked, []);
});

test('an empty import path or a closed import asks the server nothing', async () => {
  const f = importPathManager(() => ({ status: 200, body: {} }));
  await f.manager.resolveTypedImportPath('   ');
  f.manager.importModeEnabled = false;
  await f.manager.resolveTypedImportPath('/Users/riley/Music');
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.checked, ['', '/Users/riley/Music']);
});

test('Browse with the folder dialog switched off shows the sentence by the field, not an error', async () => {
  const note = 'The folder dialog is switched off in this session. Paste a folder path instead.';
  const f = importPathManager(() => ({
    status: 200,
    body: { success: false, launched: false, reason: 'dialog_off', note, error: note }
  }));
  await f.manager.browseImportFolderPath();
  assert.equal(f.note.textContent, note);
  assert.equal(f.note.hidden, false);
  // The field is low in a scrolling modal, so the note is brought into view.
  assert.equal(f.note.revealed, 1);
  assert.deepEqual(f.toasts, []);
  assert.equal(f.input.value, '');
  assert.doesNotMatch(f.note.textContent, /dialog_off/);
});

test('an importable assistant copy offers Import and continue and renders untrusted names as text', () => {
  const list = {
    hidden: true,
    children: [],
    replaceChildren() {
      this.children = [];
    },
    appendChild(child) {
      this.children.push(child);
    }
  };
  const elements = new Map([
    ['folderImportContinuityNotice', { hidden: true, dataset: {} }],
    ['folderImportContinuityTitle', { textContent: '' }],
    ['folderImportContinuityText', { textContent: '' }],
    ['folderImportContinuityList', list],
    ['createFolderBtn', { disabled: false }]
  ]);
  const manager = loadSessionManager(
    async () => {},
    {},
    {
      getElementById: id => elements.get(id) || null,
      createElement: () => ({ textContent: '', className: '' })
    }
  );
  manager.importModeEnabled = true;
  manager.showImportContinuityReview('/synthetic/hq', {
    status: 'review_required',
    import_supported: true,
    actions: ['continue', 'workspace_only'],
    recommended_action: 'continue',
    history: { sessions: 3, messages: 12, follow_ups: 2, brief_revisions: 4, notes: 1, uploads: 1 },
    saved_work: { tasks: 5 },
    assistant_candidates: [{ display_name: '<img src=x onerror=alert(1)>' }]
  });
  const title = elements.get('folderImportContinuityTitle').textContent;
  const notice = elements.get('folderImportContinuityText').textContent;
  assert.match(title, /Continue with <img src=x onerror=alert\(1\)>\?/);
  assert.match(notice, /3 conversations, 12 messages, 2 follow-ups, 4 Daily Briefs/);
  // Each further fact is its own line, not part of one dense paragraph.
  const facts = list.children.map(child => child.textContent);
  assert.equal(list.hidden, false);
  assert.ok(facts.some(line => /Background routines stay off/.test(line)));
  assert.ok(facts.some(line => /private conversations/.test(line)));
  assert.ok(!facts.some(line => line === ''), 'no empty section heading');
  assert.equal(elements.get('folderImportContinuityNotice').dataset.mode, 'review');
  assert.equal(elements.get('createFolderBtn').disabled, true);
});

test('stale async folder inspection cannot relabel a newly selected import path', async () => {
  let finish;
  const response = new Promise(resolve => {
    finish = resolve;
  });
  const elements = new Map([
    ['folderImportPathInput', { value: '/synthetic/old' }],
    ['folderImportContinuityNotice', { hidden: true }],
    ['folderImportContinuityText', { textContent: '' }],
    ['createFolderBtn', { disabled: false }]
  ]);
  const manager = loadSessionManager(
    () => response,
    {},
    { getElementById: id => elements.get(id) || null }
  );
  manager.importModeEnabled = true;
  const pending = manager.checkImportDuplicate('/synthetic/old');
  elements.get('folderImportPathInput').value = '/synthetic/new';
  finish({
    ok: true,
    json: async () => ({ success: true, continuity: { status: 'review_required' } })
  });
  await pending;
  assert.equal(elements.get('folderImportContinuityNotice').hidden, true);
  assert.equal(elements.get('createFolderBtn').disabled, false);
});

test('agent setup retries workspace suspension after an opening transition', () => {
  const listeners = new Map();
  let visible = true;
  let transitioning = true;
  let hideCalls = 0;
  let hiddenCalls = 0;
  const modalElement = {
    classList: { contains: name => name === 'show' && visible },
    addEventListener(type, listener, options = {}) {
      const entries = listeners.get(type) || [];
      entries.push({ listener, once: Boolean(options.once) });
      listeners.set(type, entries);
    },
    emit(type) {
      const entries = [...(listeners.get(type) || [])];
      for (const entry of entries) {
        entry.listener();
        if (entry.once) {
          listeners.set(
            type,
            (listeners.get(type) || []).filter(candidate => candidate !== entry)
          );
        }
      }
    }
  };
  const modal = {
    hide() {
      hideCalls += 1;
      if (transitioning) return;
      visible = false;
      modalElement.emit('hidden.bs.modal');
    }
  };
  const manager = loadSessionManager(undefined, {
    bootstrap: { Modal: { getOrCreateInstance: () => modal } }
  });

  manager.suspendWorkspaceModalForAgentSetup(modalElement, () => {
    hiddenCalls += 1;
  });
  assert.equal(hideCalls, 1);
  assert.equal(hiddenCalls, 0);

  transitioning = false;
  modalElement.emit('shown.bs.modal');
  assert.equal(hideCalls, 2, 'the ignored hide is retried when the opening transition settles');
  assert.equal(hiddenCalls, 1, 'the agent form can continue after the workspace actually hides');
  assert.equal(visible, false);
});

class CardElement {
  constructor() {
    this.hidden = false;
    this.className = '';
    this.children = [];
    this.dataset = {};
    this.inputs = [];
    this._innerHTML = '';
    this._text = '';
    this.classList = {
      add: (...names) => {
        this.className = [...new Set(`${this.className} ${names.join(' ')}`.trim().split(/\s+/))]
          .filter(Boolean)
          .join(' ');
      }
    };
  }
  set textContent(value) {
    this._text = String(value ?? '');
  }
  get textContent() {
    return this._text;
  }
  set innerHTML(value) {
    this._innerHTML = String(value ?? '');
    if (!value) this.children = [];
  }
  get innerHTML() {
    return this._innerHTML;
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  querySelectorAll(selector) {
    return selector === 'input' ? this.inputs : [];
  }
}

class PreviewElement {
  constructor(tag = 'div') {
    this.tagName = String(tag).toUpperCase();
    this.hidden = false;
    this.className = '';
    this.children = [];
    this._text = '';
  }
  set textContent(value) {
    this._text = String(value ?? '');
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map(child => child.textContent).join('');
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
}

async function runCreateWithTeamCompletion(teamCompletion) {
  const toasts = [];
  const requests = [];
  const elements = new Map([
    [
      'folderNameInput',
      { value: 'Completion workspace', focus() {}, classList: { add() {}, remove() {} } }
    ],
    ['folderDescriptionInput', { value: '' }],
    ['folderParentSelect', { value: '' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create workspace', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector =>
      selector === '#addFolderModal .folder-color-btn.active' ? { dataset: { color: '' } } : null
  };
  const window = {
    location: { href: '' },
    ProjectTemplateCard: {
      recheckSelection: async () => ({ state: 'ready' }),
      getPayloadFields: () => ({ template_id: 'assistant-team' }),
      getSelectedTemplate: () => ({ id: 'assistant-team' }),
      shouldOpenAfterCreate: () => false,
      reset() {}
    },
    OriTagInput: { clearTagPoolCache() {} }
  };
  const bootstrap = { Modal: { getInstance: () => ({ hide() {} }) } };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap,
      fetch: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) });
        return {
          ok: true,
          status: 201,
          json: async () => ({
            folder: { id: 'durable-1', folder_slug: 'completion-workspace' },
            team_completion: teamCompletion
          })
        };
      },
      console,
      crypto: { randomUUID: () => 'completion-request' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  manager.getWorkspaceBootstrapFromModal = () => ({ hasAny: false });
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: {
      team_intent: { version: 1, mode: 'staffed', plan_revision: 'reviewed' },
      role_staffing: [{ role_id: 'lead', mode: 'create', name: 'Project Lead' }],
      existing_agent_names: []
    }
  });
  manager.clearWorkspaceCreateError = () => {};
  manager.showToast = (message, kind) => toasts.push({ message, kind });
  manager.resetAddWorkspaceModalForm = () => {};
  await manager.createFolder();
  return { manager, requests, toasts, window };
}

async function runGuidedCreate(creatorContext) {
  const events = [];
  const elements = new Map([
    ['folderNameInput', { value: 'Email Ops', focus() {}, classList: { add() {}, remove() {} } }],
    ['folderDescriptionInput', { value: '' }],
    ['folderParentSelect', { value: '' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create workspace', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector =>
      selector === '#addFolderModal .folder-color-btn.active' ? { dataset: { color: '' } } : null
  };
  const window = {
    location: { href: '' },
    ProjectTemplateCard: {
      recheckSelection: async () => ({ state: 'ready' }),
      getPayloadFields: () => ({ template_id: 'email-ops' }),
      getSelectedTemplate: () => ({ id: 'email-ops' }),
      shouldOpenAfterCreate: () => false,
      reset() {}
    },
    OriTagInput: { clearTagPoolCache() {} }
  };
  const bootstrap = { Modal: { getInstance: () => ({ hide: () => events.push('hide') }) } };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap,
      fetch: async url => {
        events.push(`fetch ${url}`);
        return {
          ok: true,
          status: 201,
          json: async () => ({ folder: { id: 'email-ops-1', folder_slug: 'email-ops' } })
        };
      },
      console,
      crypto: { randomUUID: () => 'guided-create' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  manager.getWorkspaceBootstrapFromModal = () => ({ hasAny: false });
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: { existing_agent_names: [], role_staffing: [] }
  });
  manager.clearWorkspaceCreateError = () => {};
  manager.showToast = () => {};
  manager.resetAddWorkspaceModalForm = () => events.push('reset');
  manager.loadFolders = async () => events.push('refresh');
  manager.workspaceCreatorContext = { generation: 1, mode: 'ordinary', ...creatorContext };
  await manager.createFolder();
  return { events, window };
}

test('a guided workspace create reports its id and stays on the page for the caller', async () => {
  const created = [];
  const { events, window } = await runGuidedCreate({
    entryPoint: 'host_setup_quest',
    stayAfterCreate: true,
    onCreated: detail => created.push(detail)
  });
  assert.equal(events.filter(event => event.startsWith('fetch /api/workspaces')).length, 1);
  assert.equal(created.length, 1);
  assert.equal(created[0].workspaceId, 'email-ops-1');
  assert.equal(created[0].folder.folder_slug, 'email-ops');
  assert.equal(window.location.href, '', 'a staying create must not navigate away');
  assert.ok(events.indexOf('hide') < events.indexOf('refresh'));
});

test('an ordinary workspace create still navigates and a failing follow-up never retries', async () => {
  const { events, window } = await runGuidedCreate({
    onCreated: () => {
      throw new Error('follow-up failed');
    }
  });
  assert.equal(events.filter(event => event.startsWith('fetch /api/workspaces')).length, 1);
  assert.equal(window.location.href, '/workspaces/email-ops');
});

test('a locked blueprint agent name is read-only with its reason, and unlocking restores it', () => {
  const attributes = new Map();
  const siblings = [];
  const input = {
    readOnly: false,
    parentElement: {
      querySelector: selector =>
        siblings.find(node => `#${node.id}` === selector && !node.removed) || null
    },
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: name => attributes.delete(name),
    after: node => siblings.push(node)
  };
  const manager = loadSessionManager(
    undefined,
    {},
    {
      createElement: () => ({
        id: '',
        className: '',
        textContent: '',
        remove() {
          this.removed = true;
        }
      })
    }
  );
  const form = { get: name => (name === 'name' ? input : null) };
  manager.applyWorkspaceAgentNameLock(form, 'Mail access is granted to the agent named Inbox.');
  assert.equal(input.readOnly, true);
  assert.equal(attributes.get('aria-describedby'), 'agentCreateNameLockReason');
  assert.equal(siblings.at(-1).textContent, 'Mail access is granted to the agent named Inbox.');
  manager.applyWorkspaceAgentNameLock(form, '');
  assert.equal(input.readOnly, false);
  assert.equal(attributes.has('aria-describedby'), false);
  assert.equal(siblings.at(-1).removed, true);
});

function loadGuidedTeamManager(savedAgents) {
  const shared = {};
  for (const file of ['./create-workspace-team-draft.js', './workspace-creator-state.js']) {
    vm.runInNewContext(readFileSync(new URL(file, import.meta.url), 'utf8'), {
      window: shared,
      console
    });
  }
  const manager = loadSessionManager(undefined, shared);
  const api = shared.CreateWorkspaceTeamDraft;
  const events = [];
  Object.assign(manager, {
    showToast: (message, kind) => events.push(`toast:${kind}:${message}`),
    announceWorkspaceTeamChange: message => events.push(`announce:${message}`),
    focusWorkspaceRoleRow: () => true,
    refreshWorkspaceReview() {},
    renderExistingAgentRoster() {},
    invalidateGroupRequirementReview() {}
  });
  manager.workspaceCreatorContext = shared.WorkspaceCreatorState.createCreatorContext({
    blueprint: 'email-ops',
    entryPoint: 'host_setup_quest',
    stageBlueprintRoles: true,
    teamLock: { agentNames: ['Inbox'], reason: 'Mail access is granted to the agent named Inbox.' }
  });
  const draft = manager.ensureWorkspaceTeamDraft();
  api.setPlanReady(draft, 'email-ops', {
    has_agents: true,
    revision: 'email-ops-plan',
    template_id: 'email-ops',
    agents: [
      { name: 'Postmaster', scope: 'reusable', action: 'create', entry_point: true },
      { name: 'Inbox', scope: 'reusable', action: 'create', entry_point: false }
    ],
    warnings: []
  });
  api.setSavedRosterReady(draft, savedAgents);
  return { manager, api, draft, events };
}

test('the Team controller explicitly selects a host recommendation without assigning or changing the saved profile', async () => {
  const { manager, api, draft, events } = loadGuidedTeamManager([
    { name: 'Mailroom', source: 'user' }
  ]);
  manager.workspaceCreatorContext = { generation: 2, mode: 'ordinary' };
  manager.workspaceBuild = {
    session: {
      id: 'staffing-build',
      staffing: {
        version: 1,
        template_id: 'email-ops',
        state: 'recommended',
        coverage: { complete: true },
        roles: [
          {
            role_id: 'postmaster',
            scope: 'workspace',
            state: 'recommended',
            choices: [
              {
                handle: 'c_mailroom',
                name: 'Mailroom',
                source: 'root',
                configured: true,
                reasons: [],
                gaps: []
              }
            ]
          }
        ]
      }
    }
  };
  manager.noteWorkspaceBuildRoleEdit = () => events.push('edited');
  manager.announceWorkspaceRoleChange = () => {};
  const savedBefore = JSON.stringify(draft.savedRoster);
  manager.syncWorkspaceStaffingAdvice();
  assert.equal(draft.roleFills.size, 0);
  await manager.useWorkspaceStaffingRecommendation('postmaster', 'c_mailroom');
  assert.equal(api.getRoleFill(draft, 'postmaster').recommendation, 'c_mailroom');
  assert.equal(api.toCreatePayload(draft).role_staffing[0].recommendation, 'c_mailroom');
  assert.equal(JSON.stringify(draft.savedRoster), savedBefore);
  assert.ok(events.includes('edited'));
  api.clearRoleFill(draft, 'postmaster');
  manager.assignWorkspaceRole('postmaster', 'Mailroom');
  assert.equal(api.getRoleFill(draft, 'postmaster').recommendation, undefined);
  await manager.useWorkspaceStaffingRecommendation('postmaster', 'c_mailroom');
  assert.equal(
    api.getRoleFill(draft, 'postmaster').recommendation,
    undefined,
    'manual choice must win'
  );
});

for (const intent of ['recommended', 'manual', 'created', 'cleared']) {
  test(`resuming ${intent} staffing uses the public draft rather than older team state`, async () => {
    const { manager, draft } = loadGuidedTeamManager([{ name: 'Mailroom', source: 'user' }]);
    manager.workspaceBuild = { session: { id: 'staffing-build', version: 1 } };
    let restored;
    Object.assign(manager, {
      workspaceBuildPane: () => ({ applySession() {} }),
      workspaceBuildRevision: () => 1,
      workspaceBuildCanApply: () => true,
      rememberWorkspaceBuildSession() {},
      workspaceBuildAssistantName: () => 'Ada',
      applyBuildPatchToWizard: async () => {},
      restoreWorkspaceBuildTeam: async state => {
        restored = state;
      },
      advanceWorkspaceBuildWizard() {},
      scheduleWorkspaceBuildDraft() {},
      flushWorkspaceBuildDraft: async () => {}
    });
    const fills =
      intent === 'cleared'
        ? []
        : [
            {
              role_id: 'postmaster',
              mode: intent === 'created' ? 'create' : 'assign',
              name: intent === 'created' ? 'New Mailroom' : 'Mailroom',
              ...(intent === 'recommended' ? { recommendation: 'c_mailroom' } : {})
            }
          ];
    await manager.applyWorkspaceBuildSession(
      {
        id: 'staffing-build',
        version: 2,
        draft: {
          template_id: 'email-ops',
          team_intent: { version: 1, mode: 'staffed' },
          role_staffing: fills
        },
        team_state: {
          agentless: true,
          saved_selections: ['Old extra'],
          explicit_primary: 'Old extra',
          role_fills: [
            { role_id: 'postmaster', mode: 'assign', name: 'Old guess', recommendation: 'c_old' }
          ]
        },
        team_patch: { roles: [{ role_id: 'postmaster', mode: 'create', agent_name: 'Old guess' }] }
      },
      { resume: true }
    );
    assert.deepEqual(JSON.parse(JSON.stringify(restored.role_fills)), fills);
    assert.equal(restored.saved_selections.length, 0);
    assert.equal(restored.explicit_primary, '');
    assert.equal(restored.agentless, false);
    assert.equal(restored.blueprint_key, draft.plan.blueprintKey);
  });
}

test('a guided Email Ops creator proposes its whole team once and keeps Inbox named and staffed', () => {
  const { manager, api, draft, events } = loadGuidedTeamManager([
    { name: 'Mailroom', source: 'user' }
  ]);
  manager.stageGuidedBlueprintRoles();
  assert.equal(api.getRoleFill(draft, 'postmaster')?.mode, 'create');
  assert.equal(api.getRoleFill(draft, 'postmaster')?.name, 'Postmaster');
  assert.equal(api.getRoleFill(draft, 'inbox')?.mode, 'create');
  assert.equal(api.getRoleFill(draft, 'inbox')?.name, 'Inbox');

  // Postmaster stays the user's to change; staging never runs twice.
  manager.clearWorkspaceRole('postmaster');
  assert.equal(api.getRoleFill(draft, 'postmaster'), null);
  manager.stageGuidedBlueprintRoles();
  assert.equal(api.getRoleFill(draft, 'postmaster'), null);

  // Inbox cannot be cleared or reassigned to a differently named agent.
  manager.clearWorkspaceRole('inbox');
  assert.equal(api.getRoleFill(draft, 'inbox')?.name, 'Inbox');
  assert.ok(events.some(event => event.startsWith('toast:warning:Keep “Inbox” on this team.')));
  manager.assignWorkspaceRole('inbox', 'Mailroom');
  assert.equal(api.getRoleFill(draft, 'inbox')?.mode, 'create');
  assert.equal(manager.workspaceRoleLockReason('postmaster'), '');
});

test('a saved agent already named Inbox is assigned instead of creating a duplicate', () => {
  const { manager, api, draft } = loadGuidedTeamManager([{ name: 'Inbox', source: 'user' }]);
  manager.stageGuidedBlueprintRoles();
  assert.equal(api.getRoleFill(draft, 'inbox')?.mode, 'assign');
  assert.equal(api.getRoleFill(draft, 'inbox')?.name, 'Inbox');
  assert.equal(api.getRoleFill(draft, 'postmaster')?.mode, 'create');
});

test('an ordinary creator never stages roles or locks names', () => {
  const { manager, api, draft } = loadGuidedTeamManager([]);
  manager.workspaceCreatorContext = { generation: 2, mode: 'ordinary' };
  manager.stageGuidedBlueprintRoles();
  assert.equal(api.getRoleFill(draft, 'inbox'), null);
  assert.equal(manager.workspaceRoleLockReason('inbox'), '');
});

test('Workspace create still requires its reviewed strict Team envelope before posting', async () => {
  const requests = [];
  const elements = new Map([
    [
      'folderNameInput',
      { value: 'Strict workspace', focus() {}, classList: { add() {}, remove() {} } }
    ],
    ['folderDescriptionInput', { value: '' }],
    ['folderParentSelect', { value: '' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create workspace', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: () => null
  };
  const window = {};
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap: { Modal: { getInstance: () => ({ hide() {} }) } },
      fetch: async (url, options) => {
        requests.push({ url, options });
        return { ok: true, json: async () => ({}) };
      },
      console,
      crypto: { randomUUID: () => 'strict-team' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  let routedTo = 0;
  manager.teamView = () => ({
    canContinueFromTeam: false,
    blockingIssues: [{ id: 'required-roles-missing', anchor: '' }]
  });
  manager.goToWizardStep = step => {
    routedTo = step;
  };
  manager.refreshWorkspaceReview = () => {};

  await manager.createFolder();

  assert.equal(routedTo, 3);
  assert.equal(requests.length, 0, 'Workspace cannot bypass strict Team validation');
});

test('ordinary Group submits its reviewed roster without Workspace blueprint work', async () => {
  const requests = [];
  const elements = new Map([
    [
      'folderNameInput',
      { value: 'Client Homes', focus() {}, classList: { add() {}, remove() {} } }
    ],
    ['folderDescriptionInput', { value: 'Organize client work.' }],
    ['folderParentSelect', { value: 'parent-group' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create group', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector =>
      selector === '#addFolderModal .folder-color-btn.active'
        ? { dataset: { color: '#22c55e' } }
        : null
  };
  const window = {
    ProjectTemplateCard: {
      recheckSelection: async () => {
        throw new Error('Group must not recheck Workspace blueprints');
      }
    }
  };
  const bootstrap = { Modal: { getInstance: () => ({ hide() {} }) } };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap,
      fetch: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) });
        return {
          ok: true,
          status: 201,
          json: async () => ({
            folder: { id: 'group-1', name: 'Client Homes', folder_slug: 'client-homes' }
          })
        };
      },
      console,
      crypto: { randomUUID: () => 'ordinary-group' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  manager.workspaceCreatorContext = {
    generation: 1,
    mode: 'ordinary',
    kind: 'group',
    drafts: { workspace: {}, group: {} }
  };
  manager.clearWorkspaceCreateError = () => {};
  manager.resetAddWorkspaceModalForm = () => {};
  manager.refreshWorkspaceSurfacesAfterOrdinaryGroupCreate = async () => {};
  manager.showCreatedGroupFollowUp = () => {};
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: {
      create_template_agents: true,
      template_agent_review: {
        version: 1,
        plan_revision: 'reviewed-group-roster',
        expectations: [{ index: 0, name: 'Client Homes Manager', action: 'create' }]
      }
    }
  });

  await manager.createFolder();

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/workspaces');
  assert.deepEqual(JSON.parse(JSON.stringify(requests[0].body)), {
    name: 'Client Homes',
    description: 'Organize client work.',
    parent_id: 'parent-group',
    color: '#22c55e',
    kind: 'group',
    group_roster: true,
    create_template_agents: true,
    template_agent_review: {
      version: 1,
      plan_revision: 'reviewed-group-roster',
      expectations: [{ index: 0, name: 'Client Homes Manager', action: 'create' }]
    }
  });
});

function loadSessionManagerWithSetupPreview() {
  const elements = new Map();
  for (const id of [
    'workspaceSetupPreview',
    'workspaceSetupPreviewList',
    'workspaceSetupPreviewNote',
    'workspaceSetupPreviewEyebrow',
    'workspaceSetupPreviewTitle'
  ]) {
    elements.set(id, new PreviewElement(id === 'workspaceSetupPreviewList' ? 'ul' : 'div'));
  }
  const calls = [];
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    createElement: tag => new PreviewElement(tag)
  };
  const window = {};
  vm.runInNewContext(
    source,
    {
      window,
      document,
      fetch: async (...args) => {
        calls.push(args);
        return { ok: true, json: async () => ({}) };
      },
      console
    },
    { filename: 'sessions.js' }
  );
  return { manager: window.sessionManager, elements, calls };
}

// loadSessionManagerWithModal adds just enough DOM for showAddWorkspaceModal:
// the modal element it reads and a Bootstrap stub that records the show call.
function loadSessionManagerWithModal() {
  const window = {};
  const modalElement = { dataset: {} };
  const shown = [];
  const document = {
    addEventListener() {},
    getElementById: id => (id === 'addFolderModal' ? modalElement : null)
  };
  const bootstrap = {
    Modal: class {
      constructor(element) {
        this.element = element;
      }
      show() {
        shown.push(this.element);
      }
    }
  };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      console
    },
    { filename: 'sessions.js' }
  );
  return { manager: window.sessionManager, modalElement, shown };
}

test('created Group follow-up navigates only to its returned team surface', () => {
  let options = null;
  const location = { href: '' };
  const manager = loadSessionManager(undefined, {
    location,
    Toast: {
      success: (_message, received) => {
        options = received;
      }
    }
  });

  manager.showCreatedGroupFollowUp({
    id: 'durable-group',
    name: 'Client Homes',
    folder_slug: 'client-homes'
  });

  assert.equal(options.action.label, 'Open group / Manage team');
  options.action.onClick();
  assert.equal(location.href, '/workspaces/client-homes/assistant');
});

test('a suggestion assigns its explicit role without ambient Assign state', () => {
  const calls = [];
  const draftAPI = {
    FILL_ASSIGN: 'assign',
    findSavedAgent: (_draft, name) => ({ name }),
    setRoleFill: (_draft, roleId, fill) => {
      calls.push({ roleId, fill });
      return true;
    },
    derive: () => ({
      roleRoster: {
        roles: [{ role_id: 'downloads-curator', label: 'Downloads Curator' }]
      },
      roleSummary: '1 saved agent will be attached.'
    })
  };
  const manager = loadSessionManager(undefined, { CreateWorkspaceTeamDraft: draftAPI });
  manager.teamDraft = { roleFills: new Map() };
  manager.workspaceRoleAssigning = '';
  manager.refreshWorkspaceReview = () => {};
  manager.renderExistingAgentRoster = () => {};
  manager.focusWorkspaceRoleRow = () => true;
  manager.announceWorkspaceTeamChange = () => {};

  manager.assignWorkspaceRole('downloads-curator', 'Downloads Curator');

  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    {
      roleId: 'downloads-curator',
      fill: { mode: 'assign', name: 'Downloads Curator' }
    }
  ]);
  assert.equal(manager.workspaceRoleAssigning, '');
});

test('complete team observation keeps the normal workspace destination', async () => {
  const result = await runCreateWithTeamCompletion({
    state: 'complete',
    workspace_id: 'durable-1',
    team_staffed: true,
    applied_role_ids: ['lead'],
    missing_required_roles: [],
    requested_unapplied_role_ids: [],
    action: { label: '', href: '' }
  });

  assert.equal(result.requests.length, 1);
  assert.equal(result.window.location.href, '/workspaces/completion-workspace');
  assert.equal(
    result.toasts.some(toast => toast.kind === 'warning' && toast.message.includes('team setup')),
    false
  );
});

test('incomplete team observation routes to the existing workspace without replaying create', async () => {
  const result = await runCreateWithTeamCompletion({
    state: 'incomplete',
    workspace_id: 'durable-1',
    team_staffed: false,
    applied_role_ids: [],
    missing_required_roles: [{ role_id: 'lead', label: 'Lead' }],
    requested_unapplied_role_ids: ['lead'],
    action: { label: 'Complete team setup', href: '/workspaces/completion-workspace' }
  });

  assert.equal(result.requests.length, 1, 'recovery must not replay workspace creation');
  assert.equal(result.window.location.href, '/workspaces/completion-workspace');
  const warnings = result.toasts.filter(toast => toast.kind === 'warning');
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /team setup is incomplete/);
  assert.match(warnings[0].message, /1 required role missing/);
  assert.match(warnings[0].message, /will not create another workspace/);
});

test('an abandoned saved-roster response cannot repopulate a newer draft', async () => {
  const pending = [];
  const applied = [];
  const draftAPI = {
    createDraft: () => ({}),
    resetDraft() {},
    setSavedRosterLoading() {},
    setSavedRosterReady: (_draft, agents) => applied.push(agents.map(agent => agent.name)),
    setSavedRosterError() {},
    clearPlan() {}
  };
  const manager = loadSessionManager(
    () =>
      new Promise(resolve => {
        pending.push(resolve);
      }),
    { CreateWorkspaceTeamDraft: draftAPI }
  );
  manager.teamDraft = {};
  manager.renderExistingAgentRoster = () => {};
  manager.refreshWorkspaceReview = () => {};

  const abandoned = manager.loadExistingAgentRoster();
  manager.discardWorkspaceTeamDraft();
  const current = manager.loadExistingAgentRoster();

  pending[1]({ ok: true, json: async () => [{ name: 'Current Agent' }] });
  await current;
  pending[0]({ ok: true, json: async () => [{ name: 'Stale Agent' }] });
  await abandoned;

  assert.deepEqual(JSON.parse(JSON.stringify(applied)), [['Current Agent']]);
});

test('runtime contract review lists modes, immediate behavior, and post-create setup without probes', () => {
  const { manager, elements, calls } = loadSessionManagerWithSetupPreview();
  const template = {
    id: 'fixture-runtime',
    runtime_requirements: {
      schema_version: 1,
      operating_modes: [
        {
          id: 'limited',
          label: 'File-only',
          description: 'Edit the project files.',
          requires: []
        },
        {
          id: 'assisted',
          label: 'Assisted',
          description: 'Work with project files while live control is configured.',
          requires: ['local_control']
        }
      ],
      requirements: [
        {
          key: 'local_control',
          label: '<b>Local control</b>',
          description: 'Configure the external application.',
          disclosure: 'The selected agent receives narrow local access.',
          adapter: 'fixture_runtime'
        }
      ]
    }
  };

  manager.renderSetupPreview(template);

  const panel = elements.get('workspaceSetupPreview');
  const list = elements.get('workspaceSetupPreviewList');
  assert.equal(panel.hidden, false);
  assert.equal(
    elements.get('workspaceSetupPreviewEyebrow').textContent,
    'Supported operating modes'
  );
  assert.equal(
    elements.get('workspaceSetupPreviewTitle').textContent,
    'What works now and what needs setup'
  );
  assert.equal(list.children.length, 2);
  assert.match(list.children[0].textContent, /File-only/);
  assert.match(list.children[0].textContent, /Works immediatelyEdit the project files\./);
  assert.match(list.children[0].textContent, /Setup after creationNo additional runtime setup\./);
  assert.match(list.children[1].textContent, /Assisted/);
  assert.match(
    list.children[1].textContent,
    /Works immediatelyProject-file work remains available/
  );
  assert.match(list.children[1].textContent, /Setup after creation<b>Local control<\/b>/);
  assert.match(list.children[1].textContent, /Configure the external application\./);
  assert.match(list.children[1].textContent, /narrow local access/);
  assert.match(elements.get('workspaceSetupPreviewNote').textContent, /preview only/i);
  assert.equal(calls.length, 0, 'rendering creation disclosure must make no probe request');
});

test('runtime review hides for a no-contract blueprint and fails visibly for an invalid contract', () => {
  const { manager, elements } = loadSessionManagerWithSetupPreview();
  manager.renderSetupPreview({ id: 'plain' });
  assert.equal(elements.get('workspaceSetupPreview').hidden, true);

  const broken = {
    id: 'broken',
    runtime_requirements_error: 'invalid runtime requirements: unknown adapter'
  };
  manager.renderSetupPreview(broken);
  assert.equal(elements.get('workspaceSetupPreview').hidden, false);
  assert.match(elements.get('workspaceSetupPreviewList').textContent, /cannot be read/i);
  assert.match(elements.get('workspaceSetupPreviewList').textContent, /unknown adapter/i);
});

test('the shared entry point creates one generation-fenced creator context before opening', () => {
  const modalElement = { dataset: {} };
  const contexts = [];
  const manager = loadSessionManager(
    undefined,
    {
      WorkspaceCreatorState: {
        createCreatorContext: options => {
          contexts.push(options);
          return { ...options, kind: options.kind || 'workspace' };
        }
      },
      bootstrap: {
        Modal: class {
          show() {}
        }
      }
    },
    { getElementById: id => (id === 'addFolderModal' ? modalElement : null) }
  );

  manager.showAddWorkspaceModal({
    kind: 'group',
    entryPoint: 'tree_new_group'
  });

  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].generation, 1);
  assert.equal(contexts[0].kind, 'group');
  assert.equal(contexts[0].entryPoint, 'tree_new_group');
  assert.equal(contexts[0].selection, undefined, 'New Group opens without a selection');
  assert.equal(manager.workspaceCreatorContext.kind, 'group');
});

test('Group creator navigation exposes Details, Roster, then Review while Workspace stays four steps', () => {
  const manager = loadSessionManager();
  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'workspace' };
  manager.wizardStep = 1;
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [1, 2, 3, 4]);
  assert.equal(manager.nextWizardStep(), 2);

  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'group' };
  manager.wizardStep = 2;
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [2, 3, 4]);
  assert.equal(manager.nextWizardStep(), 3);
  manager.wizardStep = 3;
  assert.equal(manager.nextWizardStep(), 4);
  assert.equal(manager.previousWizardStep(), 2);
  manager.wizardStep = 4;
  assert.equal(manager.isFinalWizardStep(), true);

  manager.importModeEnabled = true;
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [2]);
});

test('a connection-only creator has no Team step, gate, or agent choice; ordinary creators keep theirs', () => {
  const manager = loadSessionManager();
  const steps = () => JSON.parse(JSON.stringify(manager.creatorWizardSteps()));

  // A setup quest's project step only connects the project: nothing it commits
  // can staff a role, so the wizard must not ask for an agent it cannot honor.
  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'workspace', connectionOnly: true };
  assert.equal(manager.usesTeamRosterCreator(), false);
  // The blueprint is preselected by the quest, so it is neither a step to show
  // nor one to count: Details and Review number "1 of 2" and "2 of 2".
  assert.deepEqual(steps(), [2, 4]);
  manager.wizardStep = 2;
  assert.equal(manager.nextWizardStep(), 4, 'Details goes straight to Review');
  manager.wizardStep = 4;
  assert.equal(manager.previousWizardStep(), 2);
  assert.equal(manager.isFinalWizardStep(), true);

  // The Review card says exactly what is and is not committed.
  const card = manager.renderWorkspaceReceiptTeam(null);
  assert.match(card, /Project team/);
  assert.match(card, /Set up in the next step/);
  assert.match(card, /No agent or profile is created or attached now/);
  assert.doesNotMatch(card, /data-wizard-edit-step/, 'no Edit team action to a step that is gone');

  // Every other workspace creator is unchanged.
  for (const context of [
    { mode: 'ordinary', kind: 'workspace' },
    { mode: 'ordinary', kind: 'workspace', connectionOnly: false },
    { mode: 'ordinary', kind: 'workspace', stayAfterCreate: true }
  ]) {
    manager.workspaceCreatorContext = context;
    assert.equal(manager.usesTeamRosterCreator(), true, JSON.stringify(context));
    assert.deepEqual(steps(), [1, 2, 3, 4], JSON.stringify(context));
  }
  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'workspace' };
  assert.doesNotMatch(manager.renderWorkspaceReceiptTeam(null), /Set up in the next step/);
});

test('an ordinary Group starts on its Blueprint step; a managed blueprint skips the roster', () => {
  let blueprintStep = true;
  let managed = false;
  const manager = loadSessionManager(undefined, {
    GroupTemplateCreator: {
      hasBlueprintStep: () => blueprintStep,
      managedActive: () => managed
    }
  });
  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'group' };
  manager.wizardStep = 1;
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [1, 2, 3, 4]);
  assert.equal(manager.nextWizardStep(), 2);

  managed = true;
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [1, 2, 4]);
  manager.wizardStep = 2;
  assert.equal(manager.nextWizardStep(), 4);
  assert.equal(manager.previousWizardStep(), 1);

  // Selected-member grouping and guided setup have no blueprint choice.
  managed = false;
  blueprintStep = false;
  manager.workspaceCreatorContext = { mode: 'selected-members', kind: 'group' };
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [2, 3, 4]);
  manager.workspaceCreatorContext = { mode: 'guided', kind: 'group' };
  assert.deepEqual(JSON.parse(JSON.stringify(manager.creatorWizardSteps())), [2, 4]);
});

test('a Map-origin create flags the existing modal rather than opening a second form (#292 FR-51)', () => {
  const { manager, modalElement, shown } = loadSessionManagerWithModal();

  manager.showAddWorkspaceModal({ mapOrigin: true, entryPoint: 'workspace_map_build' });
  assert.equal(modalElement.dataset.pendingMapOrigin, 'true');
  assert.equal(modalElement.dataset.pendingEntryPoint, 'workspace_map_build');
  assert.equal(shown.length, 1, 'the one existing Create Workspace modal was shown');

  // An ordinary create must not inherit the flag from a previous map build.
  manager.showAddWorkspaceModal({});
  assert.equal(
    'pendingMapOrigin' in modalElement.dataset,
    false,
    'a normal create is not a map build'
  );
});

function loadSessionManagerWithPlacementModal() {
  const listeners = new Map();
  let visible = true;
  const modalElement = {
    dataset: {},
    classList: { contains: name => name === 'show' && visible },
    addEventListener(type, listener, options = {}) {
      const entries = listeners.get(type) || [];
      entries.push({ listener, once: Boolean(options?.once), capture: options === true });
      listeners.set(type, entries);
    },
    emit(type) {
      const event = {
        stopImmediatePropagation() {
          this.stopped = true;
        },
        stopped: false
      };
      const entries = [...(listeners.get(type) || [])].sort(
        (a, b) => Number(b.capture) - Number(a.capture)
      );
      for (const entry of entries) {
        entry.listener(event);
        if (entry.once) {
          const active = listeners.get(type) || [];
          listeners.set(
            type,
            active.filter(candidate => candidate !== entry)
          );
        }
        if (event.stopped) break;
      }
    }
  };
  const reviewTitle = {
    focusCalls: 0,
    focus() {
      this.focusCalls += 1;
    }
  };
  const document = {
    addEventListener() {},
    getElementById: id => {
      if (id === 'addFolderModal') return modalElement;
      if (id === 'wizardStep4Title') return reviewTitle;
      return null;
    },
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const placementCalls = [];
  const window = {
    addEventListener() {},
    setTimeout: callback => callback(),
    OriWorkspaceMap: { beginPlacement: placement => placementCalls.push(placement) }
  };
  const transition = { showing: false };
  const bootstrap = {
    Modal: {
      getOrCreateInstance() {
        return {
          hide() {
            // Like Bootstrap: a hide requested mid-show is ignored.
            if (transition.showing) return;
            modalElement.emit('hide.bs.modal');
            visible = false;
            modalElement.emit('hidden.bs.modal');
          },
          show() {
            visible = true;
            modalElement.emit('show.bs.modal');
            modalElement.emit('shown.bs.modal');
          }
        };
      }
    }
  };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      console
    },
    { filename: 'sessions.js' }
  );
  return { manager: window.sessionManager, modalElement, placementCalls, reviewTitle, transition };
}

test('Place pressed while returning from the Map is honoured once the review is back', () => {
  const { manager, modalElement, placementCalls } = loadSessionManagerWithPlacementModal();
  manager.refreshWizardChrome = () => {};
  manager.bindEvents();
  const returning = { phase: 'resuming', token: 'previous', revision: 1 };
  manager.workspaceMapPlacement = returning;
  assert.equal(
    manager.beginWorkspaceMapPlacement({ payload: { name: 'Again' }, origin: {} }),
    null,
    'not started over a returning placement'
  );
  assert.equal(placementCalls.length, 0);
  // The existing return finishes on shown; the queued press then starts once.
  returning.phase = 'review';
  modalElement.emit('shown.bs.modal');
  assert.equal(placementCalls.length, 1);
  assert.equal(manager.workspaceMapPlacement.phase, 'placing');
});

test('Place pressed while the editor is still showing waits, then hides once and starts the map', () => {
  const { manager, modalElement, placementCalls, transition } =
    loadSessionManagerWithPlacementModal();
  manager.refreshWizardChrome = () => {};
  manager.bindEvents();
  transition.showing = true;
  const placement = manager.beginWorkspaceMapPlacement({
    origin: { entryPoint: 'workspace_map_build', kind: 'canvas' },
    payload: { name: 'Fast Place' }
  });
  assert.equal(placement.phase, 'starting');
  assert.equal(placementCalls.length, 0, 'no map while the editor is still covering it');
  transition.showing = false;
  modalElement.emit('shown.bs.modal');
  assert.equal(placement.phase, 'placing');
  assert.equal(placementCalls.length, 1);
});

test('Map placement suspends and resumes independently from sibling agent setup', () => {
  const { manager, modalElement, placementCalls, reviewTitle } =
    loadSessionManagerWithPlacementModal();
  let resets = 0;
  let discards = 0;
  manager.resetAddWorkspaceModalForm = () => {
    resets += 1;
  };
  manager.discardWorkspaceTeamDraft = () => {
    discards += 1;
  };
  manager.refreshWizardChrome = () => {};
  manager.bindEvents();

  const placement = manager.beginWorkspaceMapPlacement({
    origin: { entryPoint: 'workspace_map_build', kind: 'canvas' },
    candidate: { x: 76, y: 114 },
    payload: { name: 'Suspended review' },
    review: { signature: 'suspended-review' }
  });
  assert.equal(placement.phase, 'placing', 'the preview starts only after modal hidden');
  assert.equal(placementCalls.length, 1);
  assert.equal(discards, 0, 'hiding for placement does not cancel the wizard draft');
  assert.equal(resets, 0, 'resuming placement never runs the ordinary show reset');
  assert.equal(modalElement.dataset.suspendedForAgentSetup, undefined);
  assert.equal(modalElement.dataset.suspendedForMapPlacement, placement.token);

  assert.equal(manager.returnFromWorkspaceMapPlacement(placement.token, 'escape'), true);
  assert.equal(manager.workspaceMapPlacement.phase, 'review');
  assert.equal(resets, 0, 'the Review form is resumed, not rebuilt');
  assert.equal(reviewTitle.focusCalls, 1, 'Review heading receives restored focus');
  assert.equal(modalElement.dataset.suspendedForMapPlacement, undefined);

  modalElement.emit('hidden.bs.modal');
  assert.equal(
    manager.workspaceMapPlacement,
    null,
    'a later real cancellation clears placement state'
  );
  assert.equal(discards, 1, 'the normal hidden cleanup still owns real cancellation');
});

test('Map placement holds the reviewed draft without creating before a final map confirmation', () => {
  const fetches = [];
  const placementCalls = [];
  const manager = loadSessionManager(
    async (url, options = {}) => {
      fetches.push({ url, options });
      return { ok: true, json: async () => ({}) };
    },
    {
      OriWorkspaceMap: {
        beginPlacement: placement => placementCalls.push(placement)
      }
    }
  );
  const payload = {
    name: 'Canvas studio',
    template_id: 'built-in:canvas',
    existing_agent_names: ['Mina'],
    template_agent_overrides: [{ name: 'Mina', model: 'test-model' }],
    role_staffing: []
  };

  const placement = manager.beginWorkspaceMapPlacement({
    origin: { entryPoint: 'workspace_map_build', kind: 'canvas' },
    candidate: { x: 456, y: 228 },
    payload,
    review: { signature: 'reviewed-canvas' }
  });

  assert.ok(placement?.token, 'one modal-local draft token is minted');
  assert.equal(placement.phase, 'placing');
  assert.equal(fetches.length, 0, 'the placement CTA sends no create request');
  assert.equal(placementCalls.length, 1, 'the Map receives geometry only after review');
  assert.deepEqual(JSON.parse(JSON.stringify(placement.payload)), payload);
  assert.equal(
    'payload' in placementCalls[0],
    false,
    'the Map receives geometry/preview details, never the wizard-owned create payload'
  );
  let confirmed = null;
  manager.confirmWorkspaceMapPlacement = (token, candidate) => {
    confirmed = { token, candidate };
    return true;
  };
  placementCalls[0].onConfirm(placement.token, { x: 456, y: 228 });
  assert.deepEqual(JSON.parse(JSON.stringify(confirmed)), {
    token: placement.token,
    candidate: { x: 456, y: 228 }
  });

  assert.equal(manager.returnFromWorkspaceMapPlacement(placement.token, 'escape'), true);
  assert.equal(manager.workspaceMapPlacement.phase, 'review');
  assert.deepEqual(
    JSON.parse(JSON.stringify(manager.workspaceMapPlacement.payload)),
    payload,
    'Escape returns the exact reviewed payload instead of rebuilding an older draft'
  );
  assert.equal(fetches.length, 0, 'Escape remains non-mutating');
});

test('unavailable Map placement returns to Review with an actionable non-create error', () => {
  let endCalls = 0;
  const manager = loadSessionManager(undefined, {
    OriWorkspaceMap: {
      beginPlacement: () => false,
      endPlacement: () => endCalls++
    }
  });
  let error = '';
  manager.showWorkspaceCreateError = message => {
    error = message;
  };

  const placement = manager.beginWorkspaceMapPlacement({
    origin: { entryPoint: 'workspace_map_build', kind: 'canvas' },
    candidate: { x: 456, y: 228 },
    payload: { name: 'Wait for Map' },
    review: { signature: 'map-loading' }
  });

  assert.equal(placement.phase, 'review');
  assert.equal(endCalls, 1, 'the failed start clears the page-local session only');
  assert.match(error, /Map placement is unavailable/);
  assert.equal(manager.workspaceMapPlacement, placement);
});

test('Map placement keeps an agent-less vacancy snapshot and true cancellation discards it', () => {
  const placementCalls = [];
  const manager = loadSessionManager(undefined, {
    OriWorkspaceMap: { beginPlacement: placement => placementCalls.push(placement) }
  });
  const vacancyPayload = {
    name: 'Quiet canvas',
    blank: true,
    existing_agent_names: [],
    role_staffing: [],
    template_agent_review: { version: 1, expectations: [] }
  };
  const placement = manager.beginWorkspaceMapPlacement({
    origin: { entryPoint: 'workspace_map_build', kind: 'canvas' },
    candidate: { x: 38, y: 76 },
    payload: vacancyPayload,
    review: { signature: 'agentless-vacancy' }
  });

  assert.equal(placementCalls.length, 1, 'the map receives a preview, not the team payload');
  assert.deepEqual(
    JSON.parse(JSON.stringify(placement.payload.role_staffing)),
    [],
    'an intentionally empty role roster stays an explicit wizard-owned vacancy payload'
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(placement.payload.existing_agent_names)),
    [],
    'an agent-less draft is not silently repopulated while placing'
  );
  assert.equal(manager.abandonWorkspaceMapPlacement(placement.token), true);
  assert.equal(
    manager.workspaceMapPlacement,
    null,
    'real wizard cancellation forgets the in-memory draft'
  );
});

test('rapid map confirmations delegate one ordinary create attempt to the wizard owner', async () => {
  const manager = loadSessionManager(undefined, {
    OriWorkspaceMap: { beginPlacement() {} }
  });
  const placement = manager.beginWorkspaceMapPlacement({
    origin: { entryPoint: 'workspace_map_build', kind: 'canvas' },
    candidate: { x: 76, y: 114 },
    payload: { name: 'One submission', blank: true, existing_agent_names: [], role_staffing: [] },
    review: { signature: 'one-submit' }
  });
  let releaseCreate;
  let createCalls = 0;
  manager.createFolder = async options => {
    createCalls += 1;
    assert.equal(options.placement.token, placement.token);
    assert.deepEqual(JSON.parse(JSON.stringify(options.placement.candidate)), { x: 76, y: 114 });
    await new Promise(resolve => {
      releaseCreate = resolve;
    });
  };

  const first = manager.confirmWorkspaceMapPlacement(placement.token, { x: 76, y: 114 });
  const second = manager.confirmWorkspaceMapPlacement(placement.token, { x: 76, y: 114 });
  assert.equal(createCalls, 1, 'the first confirmation owns the only submit attempt');
  assert.equal(await second, false, 'a repeated click or Enter cannot create again');
  releaseCreate();
  await first;
  assert.equal(createCalls, 1);
});

test('the Review placement CTA prepares the ordinary payload without posting a workspace', async () => {
  const fetches = [];
  const elements = new Map([
    [
      'folderNameInput',
      { value: 'Prepared canvas', focus() {}, classList: { add() {}, remove() {} } }
    ],
    ['folderDescriptionInput', { value: 'Reviewed description' }],
    ['folderParentSelect', { value: '' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Place on map →', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector =>
      selector === '#addFolderModal .folder-color-btn.active' ? { dataset: { color: '' } } : null
  };
  const window = {
    ProjectTemplateCard: {
      recheckSelection: async () => ({ state: 'ready' }),
      getPayloadFields: () => ({}),
      getSelectedTemplate: () => ({ blank: true })
    },
    OriWorkspaceMap: { getPendingBuild: () => ({ point: { x: 114, y: 152 }, group: null }) }
  };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      fetch: async (url, options) => {
        fetches.push({ url, options });
        return { ok: true, json: async () => ({}) };
      },
      console,
      crypto: { randomUUID: () => 'placement-review' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  manager.workspaceMapOrigin = true;
  manager.getWorkspaceBootstrapFromModal = () => ({ hasAny: false });
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: { existing_agent_names: [], role_staffing: [] }
  });
  const beginnings = [];
  manager.beginWorkspaceMapPlacement = options => {
    beginnings.push(options);
    return { token: 'placement-review-1' };
  };

  await manager.createFolder();

  assert.equal(fetches.length, 0, 'review preparation did not post /api/workspaces');
  assert.equal(beginnings.length, 1, 'the Map handoff replaces the final create');
  assert.deepEqual(JSON.parse(JSON.stringify(beginnings[0].candidate)), { x: 114, y: 152 });
  assert.deepEqual(JSON.parse(JSON.stringify(beginnings[0].payload.existing_agent_names)), []);
  assert.deepEqual(JSON.parse(JSON.stringify(beginnings[0].payload.role_staffing)), []);
  assert.equal(
    beginnings[0].payload.blank,
    true,
    'the existing payload builder remains authoritative'
  );
});

test('a confirmed Map placement latches the returned id and saves its exact coordinate before refresh', async () => {
  const events = [];
  const elements = new Map([
    [
      'folderNameInput',
      { value: 'Placed workspace', focus() {}, classList: { add() {}, remove() {} } }
    ],
    ['folderDescriptionInput', { value: 'Reviewed description' }],
    ['folderParentSelect', { value: '' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create workspace', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector =>
      selector === '#addFolderModal .folder-color-btn.active' ? { dataset: { color: '' } } : null
  };
  const window = {
    ProjectTemplateCard: {
      recheckSelection: async () => ({ state: 'ready' }),
      getPayloadFields: () => ({}),
      getSelectedTemplate: () => ({ blank: true }),
      shouldOpenAfterCreate: () => false,
      reset() {}
    },
    OriWorkspaceMap: {
      commitPlacement: async (id, placement) => {
        events.push({ kind: 'placement', id, placement });
        return { saved: true, point: placement.candidate };
      },
      cancelPlacement() {}
    },
    OriTagInput: { clearTagPoolCache() {} }
  };
  const bootstrap = {
    Modal: { getInstance: () => ({ hide() {} }) }
  };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap,
      fetch: async (url, options) => {
        events.push({ kind: 'create', url, body: JSON.parse(options.body) });
        return {
          ok: true,
          json: async () => ({ folder: { id: 'placed-1', folder_slug: 'placed-workspace' } })
        };
      },
      console,
      crypto: { randomUUID: () => 'placement-commit' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  const placement = {
    token: 'placement-commit',
    revision: 1,
    phase: 'committing',
    candidate: { x: 456, y: 228 },
    createdWorkspaceID: ''
  };
  manager.workspaceMapPlacement = placement;
  manager.workspaceMapOrigin = true;
  manager.getWorkspaceBootstrapFromModal = () => ({ hasAny: false });
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: { existing_agent_names: [], role_staffing: [] }
  });
  manager.clearWorkspaceCreateError = () => {};
  manager.showToast = () => {};
  manager.resetAddWorkspaceModalForm = () => {};
  manager.loadFolders = async () => events.push({ kind: 'refresh' });

  await manager.createFolder({ placement });

  assert.equal(events.filter(event => event.kind === 'create').length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(events.map(event => event.kind))), [
    'create',
    'placement',
    'refresh'
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(events[1])), {
    kind: 'placement',
    id: 'placed-1',
    placement: {
      token: 'placement-commit',
      revision: 1,
      candidate: { x: 456, y: 228 }
    }
  });
  assert.equal(
    manager.workspaceMapPlacement,
    null,
    'successful Map cleanup cannot leave the completed draft able to submit again'
  );
});

test('an unchanged readiness recheck preserves group receipts while a template revision clears them', () => {
  const manager = loadSessionManager();
  manager.syncWorkspaceDestinationControl = () => {};
  const template = {
    id: 'plugin:reaper-plugin:reaper-song',
    revision: 'a'.repeat(64),
    group_requirement: { policy: 'required' }
  };
  manager.resetGroupRequirementDraft(template);
  manager.groupRequirementDraft.review = { review_token: 'workspace-receipt' };
  manager.groupRequirementDraft.preparedHome = { home_workspace_id: 'home-1' };

  manager.resetGroupRequirementDraft({ ...template });
  assert.equal(manager.groupRequirementDraft.review.review_token, 'workspace-receipt');
  assert.equal(manager.groupRequirementDraft.preparedHome.home_workspace_id, 'home-1');

  manager.resetGroupRequirementDraft({ ...template, revision: 'b'.repeat(64) });
  assert.equal(manager.groupRequirementDraft.review, null);
  assert.equal(manager.groupRequirementDraft.preparedHome, null);
});

test('Team missing-role recovery builds an absent group or opens exact Home staffing', () => {
  const detailsButton = { disabled: false };
  const manager = loadSessionManager(
    undefined,
    {},
    {
      querySelector: selector =>
        selector === '[data-group-destination-action="review_create_home"]' ? detailsButton : null,
      getElementById: () => null
    }
  );
  const view = {
    blockingIssues: [{ id: 'required-roles-missing', roleId: 'portfolio-coordinator' }],
    roleRoster: {
      roles: [
        {
          role_id: 'portfolio-coordinator',
          label: 'Portfolio Coordinator',
          scope: 'home',
          required: true,
          state: 'empty'
        }
      ]
    },
    assistantProgram: { stationName: 'Research Program Home' }
  };
  manager.teamView = () => view;
  manager.groupRequirementDraft = {
    projection: {
      home: { exists: false, proposed_name: 'Research Program Home' },
      actions: ['review_create_home']
    }
  };

  assert.equal(manager.teamRecoveryLabel('fill-required-role'), 'Build Research Program Home…');
  let returnedStep = 0;
  let destinationAction = '';
  manager.goToWizardStep = step => {
    returnedStep = step;
  };
  manager.runWorkspaceGroupDestinationAction = action => {
    destinationAction = action;
  };
  manager.runTeamRecovery('fill-required-role', { id: 'team-recovery' });
  assert.equal(returnedStep, 2);
  assert.equal(destinationAction, 'review_create_home');

  manager.groupRequirementDraft.projection = {
    home: { exists: true, workspace_id: 'home-1', name: 'Research Program Home' },
    actions: ['open_group_roles']
  };
  assert.equal(manager.teamRecoveryLabel('fill-required-role'), 'Set up Portfolio Coordinator');
  let opened = null;
  const opener = { id: 'setup-group-role' };
  manager.openWorkspaceGroupRoleSetup = (receivedOpener, roleID) => {
    opened = { opener: receivedOpener, roleID };
  };
  manager.runTeamRecovery('fill-required-role', opener);
  assert.deepEqual(opened, { opener, roleID: 'portfolio-coordinator' });
});

test('a missing project role’s link opens Team before it focuses the role', () => {
  const manager = loadSessionManager(
    undefined,
    {},
    { querySelector: () => null, getElementById: () => null }
  );
  manager.teamView = () => ({
    blockingIssues: [{ id: 'required-roles-missing', roleId: 'song-assistant' }],
    roleRoster: {
      roles: [
        {
          role_id: 'song-assistant',
          label: 'Song Assistant',
          scope: 'project',
          required: true,
          state: 'empty'
        }
      ]
    }
  });
  assert.equal(manager.teamRecoveryLabel('fill-required-role'), 'Go to Song Assistant');

  const calls = [];
  manager.goToWizardStep = (step, options) => {
    calls.push(['step', step, options?.focus]);
    manager.wizardStep = step;
  };
  manager.focusWorkspaceRoleRow = roleId => {
    calls.push(['focus', roleId, manager.wizardStep]);
    return true;
  };
  // The blocker is repeated on Review, where the roster is hidden: the link
  // has to show Team, or it focuses a row nobody can see.
  manager.wizardStep = 4;
  manager.runTeamRecovery('fill-required-role');
  assert.deepEqual(calls, [
    ['step', 3, false],
    ['focus', 'song-assistant', 3]
  ]);

  calls.length = 0;
  manager.runTeamRecovery('fill-required-role');
  assert.deepEqual(calls, [['focus', 'song-assistant', 3]], 'already on Team: only focus moves');
});

test('a group role Ori fills on create leaves the destination ready and its setup optional', () => {
  const ids = [
    'workspaceGroupDestinationCard',
    'workspaceGroupDestinationTitle',
    'workspaceGroupDestinationBadge',
    'workspaceGroupDestinationRoute',
    'workspaceGroupDestinationSummary',
    'workspaceGroupDestinationProgress',
    'workspaceGroupCompositionChoice',
    'workspaceGroupHomeReview',
    'workspaceGroupHomeReviewTitle',
    'workspaceGroupHomeReviewCopy',
    'workspaceGroupHomeConfirm',
    'workspaceGroupHomeCancel',
    'workspaceGroupDestinationActions',
    'folderNameInput'
  ];
  const elements = new Map(ids.map(id => [id, new CardElement()]));
  elements.get('folderNameInput').value = 'Night Drive';
  const manager = loadSessionManager(
    undefined,
    {},
    { getElementById: id => elements.get(id) || null, createElement: () => new CardElement() }
  );
  manager.groupRequirementDraft = {
    policy: 'required',
    composition: 'grouped',
    status: 'ready',
    projection: {
      state: 'ready_grouped',
      summary: 'Use the exact group.',
      home: { exists: true, workspace_id: 'home-1', name: 'Music Home' },
      required_home_roles: {
        verification: 'verified',
        required: 1,
        filled: 0,
        missing: 1,
        roles: [{ role_id: 'portfolio', label: 'Music Portfolio Manager', state: 'empty' }]
      },
      actions: ['open_group_roles']
    }
  };
  const homeRole = {
    role_id: 'portfolio',
    label: 'Music Portfolio Manager',
    scope: 'home',
    required: true
  };
  manager.teamView = () => ({
    roleRoster: {
      roles: [
        {
          ...homeRole,
          state: 'filled',
          auto: true,
          source: 'auto',
          agent: { name: 'Portfolio Manager' }
        }
      ]
    }
  });
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(elements.get('workspaceGroupDestinationBadge').textContent, 'Ready');
  assert.equal(
    elements.get('workspaceGroupDestinationProgress').textContent,
    'Group coordinator · Music Portfolio Manager: Portfolio Manager · created for you with this workspace'
  );
  const optional = elements.get('workspaceGroupDestinationActions').children[0];
  assert.equal(optional.textContent, 'Choose a different agent');
  assert.match(optional.className, /modern-btn-secondary/);

  // The Review hierarchy names the same agent with the same words.
  const receipt = manager.renderWorkspaceGroupRequirementReceipt({
    group_requirement: { policy: 'required', default_home_name: 'Music Home' }
  });
  assert.match(receipt, /Music Portfolio Manager/);
  assert.match(receipt, /Portfolio Manager · created for you/);
  assert.doesNotMatch(receipt, /Missing on the group/);

  // A role Ori cannot fill is still a step to take first.
  manager.teamView = () => ({ roleRoster: { roles: [{ ...homeRole, state: 'empty' }] } });
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(elements.get('workspaceGroupDestinationBadge').textContent, 'Needs setup');
  assert.equal(
    elements.get('workspaceGroupDestinationProgress').textContent,
    '0 of 1 required group role filled · Needs Music Portfolio Manager'
  );
  const required = elements.get('workspaceGroupDestinationActions').children[0];
  assert.equal(required.textContent, 'Set up Music Portfolio Manager');
  assert.match(required.className, /modern-btn-primary/);
});

test('the quest’s creator lists the team its create makes, and says so only when it will', () => {
  const manager = loadSessionManager();
  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'workspace', connectionOnly: true };
  manager.templateAgentPlan = {
    auto_staffing: [
      {
        role_id: 'portfolio',
        label: 'Music Portfolio Manager',
        outcome: 'create',
        agent_name: 'Portfolio Manager'
      },
      {
        role_id: 'song',
        label: 'Song Assistant',
        outcome: 'existing',
        agent_name: 'Song Assistant'
      }
    ]
  };
  const card = manager.renderWorkspaceReceiptTeam(null);
  assert.match(card, /data-connection-only-team/);
  assert.match(card, /Music Portfolio Manager · Portfolio Manager · created for you/);
  assert.match(card, /Song Assistant · Song Assistant · already on this Base/);
  assert.doesNotMatch(card, /Set up in the next step|No agent or profile is created/);

  // Nothing Ori can fill (no model for a new agent): the old, exact statement.
  manager.templateAgentPlan = {
    auto_staffing: [
      {
        role_id: 'song',
        label: 'Song Assistant',
        outcome: 'create',
        agent_name: 'Song Assistant',
        blocked: 'no model'
      }
    ]
  };
  assert.match(
    manager.renderWorkspaceReceiptTeam(null),
    /No agent or profile is created or attached now/
  );

  // Part of it: the rest is named as the next step's.
  manager.templateAgentPlan.auto_staffing.unshift({
    role_id: 'portfolio',
    label: 'Music Portfolio Manager',
    outcome: 'existing',
    agent_name: 'Portfolio Manager'
  });
  const partial = manager.renderWorkspaceReceiptTeam(null);
  assert.match(partial, /Music Portfolio Manager · Portfolio Manager · already on this Base/);
  assert.match(partial, /Song Assistant · set up in the next step/);
});

test('the quest’s creator shows no team blocker on its Review; an ordinary creator still does', () => {
  const host = { innerHTML: 'stale', querySelectorAll: () => [] };
  const manager = loadSessionManager(
    undefined,
    {},
    { getElementById: id => (id === 'workspaceReviewIssues' ? host : null) }
  );
  manager.teamView = () => ({
    issues: [
      {
        id: 'required-roles-missing',
        severity: 'blocking',
        message: 'Song Assistant: no model is set up for new agents.',
        recovery: []
      }
    ]
  });
  // The quest's creator never gates on the team, so a blocker here would name
  // a step that does not exist in it.
  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'workspace', connectionOnly: true };
  manager.renderWorkspaceTeamIssues('workspaceReviewIssues');
  assert.equal(host.innerHTML, '');

  manager.workspaceCreatorContext = { mode: 'ordinary', kind: 'workspace' };
  manager.renderWorkspaceTeamIssues('workspaceReviewIssues');
  assert.match(host.innerHTML, /Song Assistant: no model is set up for new agents\./);
});

test('Details destination card distinguishes loading, proposed, existing, standalone, and unavailable state', () => {
  const ids = [
    'workspaceGroupDestinationCard',
    'workspaceGroupDestinationTitle',
    'workspaceGroupDestinationBadge',
    'workspaceGroupDestinationRoute',
    'workspaceGroupDestinationSummary',
    'workspaceGroupDestinationProgress',
    'workspaceGroupCompositionChoice',
    'workspaceGroupHomeReview',
    'workspaceGroupHomeReviewTitle',
    'workspaceGroupHomeReviewCopy',
    'workspaceGroupHomeConfirm',
    'workspaceGroupHomeCancel',
    'workspaceGroupDestinationActions',
    'folderNameInput'
  ];
  const elements = new Map(ids.map(id => [id, new CardElement()]));
  elements.get('folderNameInput').value = 'Field Notes';
  elements.get('workspaceGroupCompositionChoice').inputs = [
    { value: 'grouped', checked: false },
    { value: 'standalone', checked: false }
  ];
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => elements.get(id) || null,
      createElement: () => new CardElement()
    }
  );
  manager.groupRequirementDraft = {
    policy: 'required',
    composition: 'grouped',
    status: 'loading',
    projection: null
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(elements.get('workspaceGroupDestinationBadge').textContent, 'Checking');
  assert.match(elements.get('workspaceGroupDestinationRoute').innerHTML, /Checking exact group/);

  manager.groupRequirementDraft.status = 'ready';
  manager.groupRequirementDraft.projection = {
    state: 'home_creation_review_required',
    summary: 'Create the canonical group first.',
    home: { exists: false, proposed_name: 'Research Program Home' },
    required_home_roles: {
      verification: 'group_absent',
      required: 1,
      filled: 0,
      missing: 1,
      roles: [{ label: 'Portfolio Coordinator', state: 'empty' }]
    },
    actions: ['review_create_home']
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.match(
    elements.get('workspaceGroupDestinationRoute').innerHTML,
    /Proposed group · not created/
  );
  assert.equal(elements.get('workspaceGroupDestinationBadge').textContent, 'Needs setup');
  assert.equal(
    elements.get('workspaceGroupDestinationActions').children[0].textContent,
    'Review Research Program Home setup'
  );

  manager.groupRequirementDraft.projection = {
    state: 'ready_grouped',
    summary: 'Use the exact group.',
    home: { exists: true, workspace_id: 'home-1', name: 'Renamed Research Home' },
    required_home_roles: {
      verification: 'verified',
      required: 1,
      filled: 1,
      missing: 0,
      roles: [{ label: 'Portfolio Coordinator', state: 'filled' }]
    },
    actions: []
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.match(elements.get('workspaceGroupDestinationRoute').innerHTML, /Existing verified group/);
  assert.equal(elements.get('workspaceGroupDestinationBadge').textContent, 'Ready');
  assert.equal(elements.get('workspaceGroupDestinationActions').children.length, 0);

  manager.groupRequirementDraft.policy = 'none';
  manager.groupRequirementDraft.composition = 'standalone';
  manager.groupRequirementDraft.projection = {
    state: 'ready_standalone',
    summary: 'Create independently.',
    required_home_roles: { verification: 'not_applicable' },
    actions: []
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.match(elements.get('workspaceGroupDestinationRoute').innerHTML, /Standalone workspace/);
  assert.equal(
    elements.get('workspaceGroupDestinationProgress').textContent,
    'Group coordinator · Not applicable for standalone placement'
  );

  manager.groupRequirementDraft.policy = 'recommended';
  manager.groupRequirementDraft.composition = '';
  manager.groupRequirementDraft.projection = {
    state: 'choice_required',
    summary: 'Choose grouped or standalone.',
    required_home_roles: { verification: 'unavailable' },
    actions: ['choose_grouped', 'choose_standalone']
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(elements.get('workspaceGroupDestinationBadge').textContent, 'Choose');
  assert.equal(elements.get('workspaceGroupCompositionChoice').hidden, false);
  assert.equal(
    elements.get('workspaceGroupCompositionChoice').inputs.some(input => input.checked),
    false
  );

  manager.groupRequirementDraft.policy = 'required';
  manager.groupRequirementDraft.composition = 'grouped';
  manager.groupRequirementDraft.projection = {
    state: 'target_ambiguous',
    summary: 'The exact group is ambiguous.',
    required_home_roles: { verification: 'unavailable' },
    actions: ['retry']
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(
    elements.get('workspaceGroupDestinationProgress').textContent,
    'Required group role status is unavailable'
  );
  assert.doesNotMatch(elements.get('workspaceGroupDestinationProgress').textContent, /0 of/);
});

test('Details destination describes its Group Template only for the draft that asked', async () => {
  const ids = [
    'workspaceGroupDestinationCard',
    'workspaceGroupDestinationRoute',
    'workspaceGroupHomeReview',
    'workspaceGroupHomeReviewCopy',
    'workspaceGroupDestinationActions',
    'folderNameInput'
  ];
  const elements = new Map(ids.map(id => [id, new CardElement()]));
  const lookups = [];
  const entry = {
    id: 'group-template:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    name: 'Research Program Home'
  };
  const creator = {
    catalogEntry: id => {
      let resolve;
      const promise = new Promise(done => (resolve = done));
      lookups.push({ id, resolve });
      return promise;
    },
    templateMeta: value => `Template: ${value.name} · Plugin: fixture 1.0.0`,
    roleSummary: () => ['Set up after: Portfolio Coordinator (required)']
  };
  const manager = loadSessionManager(
    undefined,
    { GroupTemplateCreator: creator },
    {
      getElementById: id => elements.get(id) || null,
      createElement: () => new CardElement()
    }
  );
  const projection = {
    state: 'home_creation_review_required',
    group_template_id: entry.id,
    home: { exists: false, proposed_name: 'Research Program Home' },
    required_home_roles: { verification: 'group_absent', required: 1, filled: 0, missing: 1 },
    actions: ['review_create_home']
  };
  const first = { policy: 'required', composition: 'grouped', status: 'ready', projection };
  manager.groupRequirementDraft = first;
  manager.renderWorkspaceGroupDestinationCard();
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(lookups.length, 1, 'one lookup per template for a draft');
  assert.doesNotMatch(elements.get('workspaceGroupDestinationRoute').innerHTML, /Template:/);

  // A newer draft replaces the first before its lookup resolves.
  const second = {
    policy: 'required',
    composition: 'grouped',
    status: 'ready',
    projection: { ...projection }
  };
  manager.groupRequirementDraft = second;
  lookups[0].resolve(entry);
  await new Promise(done => setTimeout(done, 0));
  assert.equal(first.groupTemplate.entry, null, 'a stale draft is never described');
  manager.renderWorkspaceGroupDestinationCard();
  lookups[1].resolve(entry);
  await new Promise(done => setTimeout(done, 0));
  assert.match(
    elements.get('workspaceGroupDestinationRoute').innerHTML,
    /Template: Research Program Home · Plugin: fixture 1\.0\.0/
  );

  second.homeOperation = { phase: 'awaiting_confirmation', review: {} };
  manager.renderWorkspaceGroupDestinationCard();
  assert.match(
    elements.get('workspaceGroupHomeReviewCopy').textContent,
    /Set up after: Portfolio Coordinator \(required\)\./
  );

  // Standalone placement never names a group template.
  manager.groupRequirementDraft = {
    policy: 'recommended',
    composition: 'standalone',
    status: 'ready',
    projection: { ...projection, state: 'ready_standalone', home: null, actions: [] }
  };
  manager.renderWorkspaceGroupDestinationCard();
  assert.equal(lookups.length, 2);
  assert.doesNotMatch(elements.get('workspaceGroupDestinationRoute').innerHTML, /Template:/);
});

test('assistant plan reads cannot navigate to an existing resource workspace after draft application', async () => {
  for (const scenario of [
    { assisted: true, depth: 1, laterAssisted: false, opens: 0 },
    { assisted: false, depth: 1, laterAssisted: false, opens: 0 },
    { assisted: false, depth: 0, laterAssisted: true, opens: 0 },
    { assisted: false, depth: 0, laterAssisted: false, opens: 1 }
  ]) {
    const reply = deferredBuildResult();
    const plan = {
      group_requirement: { state: 'resource_workspace_exists', existing_workspace_id: 'studio-1' }
    };
    const manager = loadSessionManager(() => reply.promise, {
      ProjectTemplateCard: {
        getPayloadFields: () => ({ template_id: 'plugin:reaper-plugin:reaper-studio' })
      }
    });
    let assisted = scenario.assisted,
      opens = 0,
      rendered = 0;
    manager.workspaceBuildAssisted = () => assisted;
    manager.workspaceBuildApplyDepth = scenario.depth;
    manager.usesGroupRosterCreator = () => false;
    manager.currentBlueprintKey = () => 'studio';
    manager.ensureWorkspaceTeamDraft = () => null;
    manager.setTemplateAgentReviewLoading = () => {};
    manager.showWorkspaceCreateError = () => {};
    manager.applyHomeInputDefaults = () => {};
    manager.ensureEditAgentModelOptions = async () => {};
    manager.renderTemplateAgentPlan = () => {
      rendered++;
    };
    manager.renderTemplateAgentPlanError = message => {
      assert.fail(message);
    };
    manager.openExistingResourceWorkspace = async () => {
      opens++;
      return true;
    };
    const pending = manager.refreshTemplateAgentPlan();
    manager.workspaceBuildApplyDepth = 0;
    assisted = scenario.laterAssisted;
    reply.resolve({ ok: true, json: async () => plan });
    await pending;
    assert.equal(opens, scenario.opens);
    assert.equal(rendered, scenario.opens ? 0 : 1);
  }
});

test('a Home that already has its resource workspace opens it instead of creating another', async () => {
  const calls = [];
  const assigned = [];
  const manager = loadSessionManager(
    async (url, options = {}) => {
      calls.push({ url, body: options.body ? JSON.parse(options.body) : null });
      if (url === '/api/workspaces/studio-1') {
        return {
          ok: true,
          json: async () => ({ data: { id: 'studio-1', folder_slug: 'reaper-studio' } })
        };
      }
      return {
        ok: true,
        json: async () => ({
          group_requirement_review: {
            state: 'resource_workspace_exists',
            existing_workspace_id: 'studio-1',
            summary: 'This Home already has it.',
            actions: ['open_existing_workspace']
          }
        })
      };
    },
    { location: { assign: url => assigned.push(url) } }
  );
  const errors = [];
  manager.showWorkspaceCreateError = message => errors.push(message);
  manager.groupRequirementDraft = { policy: 'required', composition: 'grouped', review: null };
  const payload = {
    name: 'REAPER Studio',
    template_id: 'plugin:reaper-plugin:reaper-studio',
    parent_id: 'home-1'
  };

  // A quiet repaint neither navigates nor reports.
  assert.equal(
    await manager.prepareGroupRequirementCommit('/api/workspaces', payload, { quiet: true }),
    false
  );
  assert.deepEqual(assigned, []);
  // Create: no token is carried and the existing workspace's page opens.
  assert.equal(await manager.prepareGroupRequirementCommit('/api/workspaces', payload), false);
  assert.equal(payload.group_review_token, undefined);
  assert.deepEqual(assigned, ['/workspaces/reaper-studio']);
  assert.match(errors.at(-1), /already has it/);
});

test('a pending requirement review cannot attach to a replaced editor/draft or overwrite an explicit edit', async () => {
  for (const change of ['editor', 'draft', 'edit', 'late-network-error']) {
    let resolve, reject;
    const manager = loadSessionManager(
      () =>
        new Promise((yes, no) => {
          resolve = yes;
          reject = no;
        })
    );
    manager.workspaceCreatorContext = { generation: 1 };
    const draft = (manager.groupRequirementDraft = {
      policy: 'required',
      composition: 'grouped',
      review: null,
      quietReviewKey: 'original'
    });
    manager.refreshWorkspaceReview = () => {
      throw new Error('late reply redrew the editor');
    };
    manager.refreshWizardChrome = () => {
      throw new Error('late reply changed chrome');
    };
    const pending = manager.prepareGroupRequirementCommit(
      '/api/workspaces',
      { name: 'Original', template_id: 'exact-source' },
      { quiet: true }
    );
    if (change === 'editor' || change === 'late-network-error')
      manager.workspaceCreatorContext = { generation: 2 };
    else if (change === 'draft') manager.groupRequirementDraft = { ...draft };
    else manager.invalidateGroupRequirementReview();
    if (change === 'late-network-error') reject(new Error('late network failure'));
    else
      resolve({
        ok: true,
        json: async () => ({
          group_requirement_review: { state: 'ready_grouped', review_token: 'stale-token' }
        })
      });
    assert.equal(await pending, false, change);
    assert.equal(draft.review, null, change);
  }
});

test('a newer requirement review survives an older same-editor reply arriving last', async () => {
  const replies = [];
  const manager = loadSessionManager(() => new Promise(resolve => replies.push(resolve)));
  manager.workspaceCreatorContext = { generation: 1 };
  manager.groupRequirementDraft = { policy: 'required', composition: 'grouped', review: null };
  manager.refreshWorkspaceReview = () => {};
  manager.refreshWizardChrome = () => {};
  const first = manager.prepareGroupRequirementCommit(
    '/api/workspaces',
    { name: 'First', template_id: 'source' },
    { quiet: true }
  );
  const second = manager.prepareGroupRequirementCommit(
    '/api/workspaces',
    { name: 'Second', template_id: 'source' },
    { quiet: true }
  );
  replies[1]({
    ok: true,
    json: async () => ({
      group_requirement_review: { state: 'ready_grouped', review_token: 'second-token' }
    })
  });
  await second;
  replies[0]({
    ok: true,
    json: async () => ({
      group_requirement_review: { state: 'ready_grouped', review_token: 'first-token' }
    })
  });
  await first;
  assert.equal(manager.groupRequirementDraft.review.review_token, 'second-token');
  assert.match(manager.groupRequirementDraft.review.payloadKey, /Second/);
});

test('group requirement creation reviews before committing and reuses only the exact receipt', async () => {
  const calls = [];
  const manager = loadSessionManager(async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return {
      ok: true,
      json: async () => ({
        group_requirement_review: {
          state: 'ready_standalone',
          selected_composition: 'standalone',
          review_token: 'receipt-1'
        }
      })
    };
  });
  manager.groupRequirementDraft = {
    policy: 'recommended',
    composition: 'standalone',
    review: null,
    preparedHome: null
  };
  manager.refreshWorkspaceReview = () => {};
  manager.refreshWizardChrome = () => {};
  const payload = { name: 'Standalone', template_id: 'variant' };

  // Shown: the review is prepared quietly and nothing is committed by it.
  assert.equal(
    await manager.prepareGroupRequirementCommit('/api/workspaces', payload, { quiet: true }),
    false
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.group_requirement_review, true);
  assert.equal(calls[0].body.group_composition, 'standalone');
  assert.equal(payload.group_review_token, undefined, 'review request must not become a commit');
  // Shown again: the same request asks nothing.
  assert.equal(
    await manager.prepareGroupRequirementCommit('/api/workspaces', payload, { quiet: true }),
    false
  );
  assert.equal(calls.length, 1, 'a repaint does not review again');

  // Create: one press commits the review the card already shows.
  assert.equal(await manager.prepareGroupRequirementCommit('/api/workspaces', payload), true);
  assert.equal(calls.length, 1, 'unchanged payload reuses the visible receipt');
  assert.equal(payload.group_review_token, 'receipt-1');
  assert.equal(payload.idempotency_key, 'review-key');

  // Create with a request nothing reviewed yet: the same press reviews it and
  // carries that review. There is no second "confirm" press.
  const changed = { name: 'Changed', template_id: 'variant' };
  assert.equal(await manager.prepareGroupRequirementCommit('/api/workspaces', changed), true);
  assert.equal(calls.length, 2, 'changed request gets a fresh review');
  assert.equal(calls[1].body.group_requirement_review, true);
  assert.equal(calls[1].body.group_review_token, undefined, 'the review itself carries no token');
  assert.equal(changed.group_review_token, 'receipt-1');
  assert.equal(manager.workspaceCreateCtaLabel().startsWith('Confirm'), false);
});

test('showing Review asks for the placement review once per exact request, and nowhere else', async () => {
  const manager = loadSessionManager();
  const asked = [];
  let request = {
    endpoint: '/api/workspaces',
    payload: { name: 'Night Drive', template_id: 'song' }
  };
  let finalStep = true;
  manager.groupRequirementDraft = { policy: 'required', composition: 'grouped', review: null };
  manager.isFinalWizardStep = () => finalStep;
  manager.isOrdinaryGroupCreator = () => false;
  manager.groupRequirementBlocked = () => false;
  manager.hasBlockingTeamIssue = () => false;
  manager.currentCreateRequest = () => request && { ...request, payload: { ...request.payload } };
  manager.prepareGroupRequirementCommit = async (endpoint, payload, options) => {
    asked.push({ endpoint, name: payload.name, quiet: options?.quiet });
    return false;
  };

  // A loading agent plan has no settled team request to review yet.
  manager.templateAgentPlan = null;
  await manager.ensureGroupRequirementReview();
  assert.equal(asked.length, 0);
  manager.templateAgentPlan = { template_id: 'song' };
  // Nor is a receipt replaced while the map holds it for the final gesture.
  manager.workspaceMapPlacement = { phase: 'placing' };
  await manager.ensureGroupRequirementReview();
  assert.equal(asked.length, 0);
  manager.workspaceMapPlacement = null;

  await manager.ensureGroupRequirementReview();
  assert.deepEqual(asked, [{ endpoint: '/api/workspaces', name: 'Night Drive', quiet: true }]);
  // Repaints of the same card ask nothing more.
  await manager.ensureGroupRequirementReview();
  await manager.ensureGroupRequirementReview();
  assert.equal(asked.length, 1);

  // A different request is a different card.
  request = { endpoint: '/api/workspaces', payload: { name: 'Slow Tide', template_id: 'song' } };
  await manager.ensureGroupRequirementReview();
  assert.equal(asked.length, 2);
  assert.equal(asked[1].name, 'Slow Tide');

  // Not on Review, while creating, without a name, in import, for a group, in
  // the guided quest's own creator, or with a blocked team: nothing is asked.
  request = { endpoint: '/api/workspaces', payload: { name: 'Third', template_id: 'song' } };
  const quiet = [
    () => (finalStep = false),
    () => (manager.isCreatingFolder = true),
    () => (manager.importModeEnabled = true),
    () => (manager.isOrdinaryGroupCreator = () => true),
    () => (manager.groupRequirementBlocked = () => true),
    () => (manager.hasBlockingTeamIssue = () => true),
    () => (manager.currentCreateRequest = () => null)
  ];
  for (const block of quiet) {
    const restore = {
      finalStep,
      creating: manager.isCreatingFolder,
      importing: manager.importModeEnabled,
      group: manager.isOrdinaryGroupCreator,
      blocked: manager.groupRequirementBlocked,
      team: manager.hasBlockingTeamIssue,
      current: manager.currentCreateRequest
    };
    block();
    await manager.ensureGroupRequirementReview();
    finalStep = restore.finalStep;
    manager.isCreatingFolder = restore.creating;
    manager.importModeEnabled = restore.importing;
    manager.isOrdinaryGroupCreator = restore.group;
    manager.groupRequirementBlocked = restore.blocked;
    manager.hasBlockingTeamIssue = restore.team;
    manager.currentCreateRequest = restore.current;
  }
  assert.equal(asked.length, 2, 'a card that is not the Review step asked for a review');

  // No group requirement, no review at all.
  manager.groupRequirementDraft = null;
  await manager.ensureGroupRequirementReview();
  assert.equal(asked.length, 2);
});

test('the reviewed destination stays on the Review card through repaints', () => {
  const host = { textContent: 'stale', hidden: true, appendChild() {} };
  const manager = loadSessionManager(
    async () => ({ ok: true, json: async () => ({}) }),
    { ProjectTemplateCard: { getSelectedReadiness: () => ({ state: 'ready' }) } },
    { getElementById: id => (id === 'workspaceReviewReadiness' ? host : null) }
  );
  manager.groupRequirementDraft = { composition: 'grouped', review: null, preparedHome: null };

  // No review yet: the card says nothing about a destination.
  assert.equal(manager.reviewedDestinationLine(), '');
  manager.renderReviewReadiness();
  assert.equal(host.textContent, '');

  manager.groupRequirementDraft.review = {
    review_token: 'receipt-1',
    selected_composition: 'grouped',
    home_name: 'Music Production Base'
  };
  for (let repaint = 0; repaint < 3; repaint++) {
    manager.renderReviewReadiness();
    assert.equal(host.textContent, 'Reviewed destination: Music Production Base.');
    assert.equal(host.hidden, false);
  }
  // No second press is asked for anywhere in the line.
  assert.doesNotMatch(host.textContent, /Confirm|Click/);

  manager.groupRequirementDraft.review.selected_composition = 'standalone';
  assert.equal(
    manager.reviewedDestinationLine(),
    'Reviewed destination: standalone, with no Base membership.'
  );
  manager.groupRequirementDraft.preparedHome = { home_created: true, home_name: 'Studio' };
  assert.match(manager.reviewedDestinationLine(), /^Created “Studio” as the required group\./);

  // Import has no placement to state.
  manager.importModeEnabled = true;
  manager.renderReviewReadiness();
  assert.equal(host.textContent, '');
});

test('the guided group button creates the group once its review is shown', () => {
  const manager = loadSessionManager();
  const guided = { review: null, error: '' };
  manager.workspaceCreatorContext = { mode: 'guided', guided };
  // Before the review Review itself asks for has arrived, or after it failed.
  assert.equal(manager.workspaceCreateCtaLabel(), 'Review group');
  guided.review = { name: 'Music Production Home', existing: false, pending: false };
  assert.equal(manager.workspaceCreateCtaLabel(), 'Create group “Music Production Home”');
  guided.review = { name: 'Music Production Home', existing: true };
  assert.equal(manager.workspaceCreateCtaLabel(), 'Use existing group “Music Production Home”');
});

test('the Review button says Hire and create when pressing it creates agents', () => {
  const nameInput = { value: 'Code Lab' };
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => (id === 'folderNameInput' ? nameInput : null)
    }
  );
  let roster = null;
  manager.teamView = () => (roster ? { roleRoster: roster } : null);
  const counts = over => ({ created_count: 0, auto_created_count: 0, assigned_count: 0, ...over });

  // A role the user chose to create, or one the create fills by itself.
  roster = counts({ created_count: 1 });
  assert.equal(manager.workspaceCreateCtaLabel(), 'Hire and create “Code Lab”');
  roster = counts({ auto_created_count: 1 });
  assert.equal(manager.workspaceCreateCtaLabel(), 'Hire and create “Code Lab”');
  nameInput.value = '';
  assert.equal(manager.workspaceCreateCtaLabel(), 'Hire and create');

  // Nothing created: attaching saved agents or reusing Ask Ori is not a hire.
  nameInput.value = 'Code Lab';
  roster = counts({ assigned_count: 2 });
  assert.equal(manager.workspaceCreateCtaLabel(), 'Create “Code Lab”');
  roster = null;
  assert.equal(manager.workspaceCreateCtaLabel(), 'Create “Code Lab”');
  nameInput.value = '';
  assert.equal(manager.workspaceCreateCtaLabel(), 'Create Workspace');

  // Import and groups keep their own labels whatever the draft holds.
  nameInput.value = 'Code Lab';
  roster = counts({ created_count: 1 });
  manager.importModeEnabled = true;
  assert.equal(manager.workspaceCreateCtaLabel(), 'Create “Code Lab”');
  manager.importModeEnabled = false;
  manager.isGroupCreator = () => true;
  assert.equal(manager.workspaceCreateCtaLabel(), 'Create group “Code Lab”');
});

test('a placement review asked for by showing Review reports nothing that is not ready', async () => {
  const states = [
    { state: 'home_creation_review_required', home_name: 'Music Production Home' },
    { state: 'blocked', summary: 'This placement is not ready.' },
    { state: 'ready_grouped', home_name: 'Music Production Home' }
  ];
  for (const review of states) {
    const errors = [];
    let moved = 0;
    const manager = loadSessionManager(async () => ({
      ok: true,
      json: async () => ({ group_requirement_review: review })
    }));
    manager.groupRequirementDraft = {
      policy: 'required',
      composition: 'grouped',
      review: null,
      preparedHome: null
    };
    manager.refreshWorkspaceReview = () => {};
    manager.refreshWizardChrome = () => {};
    manager.showWorkspaceCreateError = message => errors.push(message);
    manager.goToWizardStep = () => {
      moved++;
    };
    const payload = { name: 'Song', template_id: 'song' };
    assert.equal(
      await manager.prepareGroupRequirementCommit('/api/workspaces', payload, { quiet: true }),
      false,
      review.state
    );
    assert.deepEqual(errors, [], review.state);
    assert.equal(moved, 0, review.state);
    assert.equal(manager.groupRequirementDraft.review, null, review.state);
    assert.equal(payload.group_review_token, undefined, review.state);
  }
});

test('final placement review never creates a missing required Home as a surprise consequence', async () => {
  const calls = [];
  const manager = loadSessionManager(async (url, options) => {
    calls.push({ url, body: JSON.parse(options.body) });
    return {
      ok: true,
      json: async () => ({
        group_requirement_review: {
          state: 'home_creation_review_required',
          home_name: 'Music Production Home'
        }
      })
    };
  });
  manager.groupRequirementDraft = {
    policy: 'required',
    composition: 'grouped',
    review: null,
    preparedHome: null
  };
  manager.refreshWorkspaceReview = () => {};
  manager.refreshWizardChrome = () => {};
  manager.showWorkspaceCreateError = () => {};
  manager.goToWizardStep = step => {
    manager.wizardStep = step;
  };

  assert.equal(
    await manager.prepareGroupRequirementCommit('/api/workspaces', {
      name: 'Song',
      template_id: 'reaper'
    }),
    false
  );
  assert.deepEqual(
    calls.map(call => call.url),
    ['/api/workspaces']
  );
  assert.equal(manager.wizardStep, 2);
  assert.equal(manager.groupRequirementDraft.preparedHome, null);
});

function setUpMissingGroupCard(manager) {
  manager.groupRequirementDraft = {
    templateKey: 'reaper|revision-6',
    policy: 'required',
    composition: 'grouped',
    status: 'ready',
    projection: {
      state: 'home_creation_review_required',
      source_revision: 'source-6',
      home: { exists: false, proposed_name: 'Music Production Home' },
      actions: ['review_create_home']
    },
    review: null,
    preparedHome: null,
    homeOperation: null
  };
  manager.renderWorkspaceGroupDestinationCard = () => {};
  manager.setWorkspaceGroupDestinationMessage = message => {
    manager.groupDestinationMessage = message;
  };
  manager.invalidateGroupRequirementReview = () => {
    manager.groupRequirementDraft.review = null;
  };
  manager.refreshWorkspaceSurfacesAfterGroupPreparation = async () => {};
}

test('Details reviews and commits only the missing canonical Home before any project action', async () => {
  const calls = [];
  const manager = loadSessionManager(
    async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      if (url.endsWith('/review')) {
        return {
          ok: true,
          json: async () => ({
            group_requirement_review: {
              state: 'ready_grouped',
              home_name: 'Music Production Home',
              home_will_be_created: true,
              review_token: 'home-receipt'
            }
          })
        };
      }
      return {
        ok: true,
        json: async () => ({
          group_requirement: {
            state: 'home_ready',
            home_name: 'Music Production Home',
            home_workspace_id: 'home-1',
            home_created: true
          }
        })
      };
    },
    {
      ProjectTemplateCard: { getPayloadFields: () => ({ template_id: 'reaper' }) }
    }
  );
  setUpMissingGroupCard(manager);
  manager.refreshTemplateAgentPlan = async () => {
    manager.groupRequirementDraft.projection = {
      state: 'ready_grouped',
      source_revision: 'source-6',
      home: { exists: true, workspace_id: 'home-1', name: 'Music Production Home' },
      actions: []
    };
  };

  assert.equal(await manager.prepareRequiredGroupHomeFromCard(), true);
  assert.equal(manager.groupRequirementDraft.homeOperation.phase, 'awaiting_confirmation');
  assert.deepEqual(
    calls.map(call => call.url),
    ['/api/workspaces/group-requirement/home/review']
  );
  assert.equal(manager.groupRequirementDraft.preparedHome, null);

  assert.equal(await manager.commitRequiredGroupHome(), true);
  assert.deepEqual(
    calls.map(call => call.url),
    [
      '/api/workspaces/group-requirement/home/review',
      '/api/workspaces/group-requirement/home/commit'
    ]
  );
  assert.deepEqual(calls[0].body, { template_id: 'reaper' });
  assert.equal(calls[1].body.group_review_token, 'home-receipt');
  assert.equal(calls[1].body.idempotency_key, 'review-key');
  assert.equal(manager.groupRequirementDraft.preparedHome.home_workspace_id, 'home-1');
});

test('Home setup double clicks issue one review and one commit', async () => {
  const calls = [];
  let releaseReview;
  let releaseCommit;
  const manager = loadSessionManager(
    (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      if (url.endsWith('/review')) {
        return new Promise(resolve => {
          releaseReview = () =>
            resolve({
              ok: true,
              json: async () => ({
                group_requirement_review: {
                  state: 'ready_grouped',
                  home_name: 'Music Production Home',
                  review_token: 'home-receipt'
                }
              })
            });
        });
      }
      return new Promise(resolve => {
        releaseCommit = () =>
          resolve({
            ok: true,
            json: async () => ({
              group_requirement: {
                state: 'home_ready',
                home_name: 'Music Production Home',
                home_workspace_id: 'home-1'
              }
            })
          });
      });
    },
    { ProjectTemplateCard: { getPayloadFields: () => ({ template_id: 'reaper' }) } }
  );
  setUpMissingGroupCard(manager);
  manager.refreshTemplateAgentPlan = async () => {
    manager.groupRequirementDraft.projection = {
      state: 'ready_grouped',
      source_revision: 'source-6',
      home: { exists: true, workspace_id: 'home-1', name: 'Music Production Home' },
      actions: []
    };
  };

  const firstReview = manager.prepareRequiredGroupHomeFromCard();
  const secondReview = manager.prepareRequiredGroupHomeFromCard();
  assert.equal(calls.filter(call => call.url.endsWith('/review')).length, 1);
  releaseReview();
  assert.equal(await firstReview, true);
  assert.equal(await secondReview, true);

  const firstCommit = manager.commitRequiredGroupHome();
  const secondCommit = manager.commitRequiredGroupHome();
  assert.equal(calls.filter(call => call.url.endsWith('/commit')).length, 1);
  assert.equal(await secondCommit, false);
  releaseCommit();
  assert.equal(await firstCommit, true);
});

test('normal grouped creation requests a Map site while explicit Build keeps its coordinate', async () => {
  const placements = [];
  const manager = loadSessionManager(undefined, {
    OriWorkspaceMap: {
      placeCreatedGroupMember: async (workspaceID, groupID) => {
        placements.push({ workspaceID, groupID });
        return { placed: true };
      }
    }
  });
  const result = {
    folder: { id: 'song-1', kind: 'workspace', parent_id: 'music-home' }
  };

  const automatic = await manager.placeCreatedWorkspaceInGroup(result);
  assert.equal(automatic.placed, true);
  assert.deepEqual(placements, [{ workspaceID: 'song-1', groupID: 'music-home' }]);

  const explicit = await manager.placeCreatedWorkspaceInGroup(result, { mapOrigin: true });
  assert.equal(explicit.placed, false);
  assert.equal(explicit.reason, 'not_applicable');
  assert.equal(placements.length, 1, 'an explicit Map Build position is never replaced');

  await manager.placeCreatedWorkspaceInGroup({
    folder: { id: 'loose', kind: 'workspace', parent_id: '' }
  });
  assert.equal(placements.length, 1, 'standalone creation has no group placement effect');
});

test('a failed group-aware Map save never turns workspace creation into a failure', async () => {
  const manager = loadSessionManager(undefined, {
    OriWorkspaceMap: {
      placeCreatedGroupMember: async () => {
        throw new Error('layout unavailable');
      }
    }
  });

  const previousWarn = console.warn;
  console.warn = () => {};
  try {
    const outcome = await manager.placeCreatedWorkspaceInGroup({
      folder: { id: 'song-1', kind: 'workspace', parent_id: 'music-home' }
    });
    assert.equal(outcome.placed, false);
    assert.equal(outcome.reason, 'layout_save_failed');
  } finally {
    console.warn = previousWarn;
  }
});

test('cancelling the reviewed Home-only action leaves every workspace untouched', async () => {
  const calls = [];
  const manager = loadSessionManager(
    async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return {
        ok: true,
        json: async () => ({
          group_requirement_review: {
            state: 'ready_grouped',
            home_name: 'Music Production Home',
            home_will_be_created: true,
            review_token: 'home-receipt'
          }
        })
      };
    },
    { ProjectTemplateCard: { getPayloadFields: () => ({ template_id: 'reaper' }) } }
  );
  setUpMissingGroupCard(manager);

  assert.equal(await manager.prepareRequiredGroupHomeFromCard(), true);
  assert.equal(manager.cancelRequiredGroupHomeReview(), true);
  assert.deepEqual(
    calls.map(call => call.url),
    ['/api/workspaces/group-requirement/home/review']
  );
  assert.equal(manager.groupRequirementDraft.homeOperation, null);
  assert.equal(manager.groupRequirementDraft.preparedHome, null);
});

test('an interrupted Home commit retries the same confirmed idempotency key', async () => {
  const calls = [];
  let commitAttempts = 0;
  const manager = loadSessionManager(
    async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, body });
      if (url.endsWith('/review')) {
        return {
          ok: true,
          json: async () => ({
            group_requirement_review: {
              state: 'ready_grouped',
              home_name: 'Music Production Home',
              review_token: 'home-receipt'
            }
          })
        };
      }
      commitAttempts += 1;
      if (commitAttempts === 1) throw new Error('response lost');
      return {
        ok: true,
        json: async () => ({
          group_requirement: {
            state: 'home_ready',
            home_name: 'Music Production Home',
            home_workspace_id: 'home-1',
            home_created: false
          }
        })
      };
    },
    { ProjectTemplateCard: { getPayloadFields: () => ({ template_id: 'reaper' }) } }
  );
  setUpMissingGroupCard(manager);
  manager.refreshTemplateAgentPlan = async () => {};

  await manager.prepareRequiredGroupHomeFromCard();
  assert.equal(await manager.commitRequiredGroupHome(), false);
  assert.equal(manager.groupRequirementDraft.homeOperation.phase, 'unknown');

  manager.refreshTemplateAgentPlan = async () => {
    manager.groupRequirementDraft.projection = {
      state: 'ready_grouped',
      source_revision: 'source-6',
      home: { exists: true, workspace_id: 'home-1', name: 'Music Production Home' },
      actions: []
    };
  };
  assert.equal(await manager.commitRequiredGroupHome(), true);
  const commits = calls.filter(call => call.url.endsWith('/commit'));
  assert.equal(commits.length, 2);
  assert.equal(commits[0].body.idempotency_key, commits[1].body.idempotency_key);
  assert.equal(commits[0].body.group_review_token, commits[1].body.group_review_token);
});

test('live Home role setup explicitly clears a stale binding before another fill', async () => {
  const button = new CardElement();
  button.disabled = false;
  const error = new CardElement();
  const elements = new Map([
    ['createAgentBtn', button],
    ['agentCreateDraftError', error]
  ]);
  const requests = [];
  const manager = loadSessionManager(
    async (url, options = {}) => {
      requests.push({ url, method: options.method || 'GET', body: options.body || '' });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          roles: {
            workspace_id: 'home-1',
            roles: [
              {
                role_id: 'portfolio-coordinator',
                scope: 'home',
                state: 'empty',
                needs_clear: false
              }
            ]
          }
        })
      };
    },
    {},
    { getElementById: id => elements.get(id) || null }
  );
  manager.groupRequirementDraft = {
    templateKey: 'workspace-group-fixture',
    projection: {
      source_revision: 'source-1',
      home: { workspace_id: 'home-1', name: 'Research Program Home' },
      required_home_roles: {
        roles: [{ role_id: 'portfolio-coordinator', state: 'empty' }]
      }
    }
  };
  const operation = {
    templateKey: 'workspace-group-fixture',
    sourceRevision: 'source-1',
    workspaceID: 'home-1',
    roleID: 'portfolio-coordinator',
    roleLabel: 'Portfolio Coordinator',
    phase: 'editing',
    mode: 'clear',
    completed: ''
  };
  manager.workspaceGroupRoleSetup = operation;
  manager.workspaceGroupRoleSetupForm = {
    extract() {
      throw new Error('the create form must not submit while clearing stale state');
    }
  };
  manager.refreshTemplateAgentPlan = async () => {};
  let closed = false;
  manager.closeWorkspaceGroupRoleSetup = () => {
    closed = true;
  };

  assert.equal(await manager.saveWorkspaceGroupRoleSetup(), true);
  assert.deepEqual(
    requests.map(request => [request.method, request.url]),
    [
      ['DELETE', '/api/workspaces/home-1/roles/portfolio-coordinator'],
      ['GET', '/api/workspaces/home-1/roles']
    ]
  );
  assert.equal(closed, true);
  assert.match(operation.completed, /stale assignment was cleared/);
});

test('live Home-role assignment preserves the unfinished project team draft and rereads canonical state', async () => {
  const calls = [];
  const elements = new Map([
    ['workspaceGroupRoleAgentSelect', { value: 'My Coordinator', focus() {} }],
    ['createAgentBtn', { disabled: false, textContent: '' }],
    ['agentCreateDraftError', { hidden: true, textContent: '', focus() {} }]
  ]);
  const manager = loadSessionManager(
    async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body) });
      return { ok: true, status: 200, json: async () => ({ roles: {} }) };
    },
    {},
    { getElementById: id => elements.get(id) || null }
  );
  const projectDraft = {
    plan: { revision: 'before-home-role' },
    roleFills: { project_lead: { mode: 'create', name: 'Draft Lead' } }
  };
  manager.teamDraft = projectDraft;
  manager.groupRequirementDraft = {
    templateKey: 'fixture-6',
    projection: {
      state: 'ready_grouped',
      source_revision: 'source-6',
      home: { exists: true, workspace_id: 'home-1', name: 'Research Home' },
      required_home_roles: {
        roles: [
          { role_id: 'portfolio_coordinator', label: 'Portfolio Coordinator', state: 'empty' }
        ]
      }
    },
    review: { review_token: 'stale-project-receipt' }
  };
  manager.workspaceGroupRoleSetup = {
    workspaceID: 'home-1',
    roleID: 'portfolio_coordinator',
    roleLabel: 'Portfolio Coordinator',
    templateKey: 'fixture-6',
    sourceRevision: 'source-6',
    projectDraft,
    phase: 'editing',
    mode: 'assign',
    completed: ''
  };
  manager.refreshTemplateAgentPlan = async () => {
    manager.groupRequirementDraft.projection.required_home_roles.roles[0].state = 'filled';
  };
  manager.closeWorkspaceGroupRoleSetup = () => {
    manager.closedGroupRoleSetup = true;
  };

  assert.equal(await manager.saveWorkspaceGroupRoleSetup(), true);
  assert.deepEqual(calls, [
    {
      url: '/api/workspaces/home-1/roles/portfolio_coordinator',
      body: { mode: 'assign', name: 'My Coordinator' }
    }
  ]);
  assert.equal(manager.teamDraft, projectDraft);
  assert.equal(manager.teamDraft.roleFills.project_lead.name, 'Draft Lead');
  assert.equal(manager.groupRequirementDraft.review, null);
  assert.equal(manager.closedGroupRoleSetup, true);
});

test('workspace post-create action keeps the standard workspace destination by default', async () => {
  const manager = loadSessionManager();
  const result = await manager.applyWorkspacePostCreateAction('workspace-uuid', 'marketing site');

  assert.equal(result.applied, false);
  assert.equal(result.destination, '/workspaces/marketing%20site');
});

test('Personal HQ import designates the imported workspace and completes onboarding', async () => {
  const calls = [];
  const manager = loadSessionManager(async (url, options = {}) => {
    calls.push({ url, options });
    return { ok: true, json: async () => ({ success: true }) };
  });
  manager.workspacePostCreateAction = 'designate_personal_hq';

  const result = await manager.applyWorkspacePostCreateAction('hq-workspace');

  assert.equal(result.applied, true);
  assert.equal(result.destination, '/workspaces?view=map&focus=personal-hq');
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url, '/api/personal-hq/replace');
  assert.deepEqual(JSON.parse(calls[0].options.body), { workspace_id: 'hq-workspace' });
  assert.equal(calls[1].url, '/api/personal-hq/onboarding-state');
  assert.deepEqual(JSON.parse(calls[1].options.body), { state: 'completed' });
});

test('pending onboarding prevents the session manager from fetching workspaces', async () => {
  resetOnboardingGateForTests(async () => ({
    ok: true,
    json: async () => ({ needs_onboarding: true })
  }));
  const calls = [];
  const manager = loadSessionManager(async url => {
    calls.push(url);
    return { ok: true, json: async () => ({ folders: [] }) };
  });
  manager.onboardingGate = { loadOnboardingStatus, onboardingGateDecision };
  manager.updateSessionsEmptyState = () => {};

  assert.equal(await manager.canHydrateWorkspaceData(), false);
  await manager.loadFolders();
  assert.deepEqual(calls, []);
  assert.equal(manager.folders.length, 0);
});

test('completed onboarding preserves normal session-manager workspace loading', async () => {
  resetOnboardingGateForTests(async () => ({
    ok: true,
    json: async () => ({ needs_onboarding: false, completed: true })
  }));
  const calls = [];
  const manager = loadSessionManager(async url => {
    calls.push(url);
    return { ok: true, json: async () => ({ folders: [] }) };
  });
  manager.onboardingGate = { loadOnboardingStatus, onboardingGateDecision };
  manager.updateSessionsEmptyState = () => {};
  manager.renderFolderTree = () => {};

  assert.equal(await manager.canHydrateWorkspaceData(), true);
  await manager.loadFolders();
  assert.deepEqual(calls, ['/api/workspaces?tree=true']);
});

// --- Review receipt: blueprint owner/version + session recovery (Group 4) ---

test('the receipt names a built-in blueprint’s owner and shipped version', () => {
  const manager = loadSessionManager();
  assert.equal(
    manager.workspaceReceiptOwnerLine({ builtin: true, builtin_version: 3 }),
    'Owner: Built-in blueprint (v3)'
  );
  assert.equal(manager.workspaceReceiptOwnerLine({ builtin: true }), 'Owner: Built-in blueprint');
});

test('the receipt names a plugin owner and its version', () => {
  const manager = loadSessionManager();
  assert.equal(
    manager.workspaceReceiptOwnerLine({
      plugin_owner: { plugin_id: 'studio-tools', plugin_version: '1.4.0' }
    }),
    'Owner: studio-tools plugin (v1.4.0)'
  );
  assert.equal(
    manager.workspaceReceiptOwnerLine({ plugin_owner: { plugin_id: 'studio-tools' } }),
    'Owner: studio-tools plugin'
  );
});

test('the receipt names a user template, and names nothing for Blank', () => {
  const manager = loadSessionManager();
  assert.equal(manager.workspaceReceiptOwnerLine({ id: 'mine' }), 'Owner: Your template');
  assert.equal(manager.workspaceReceiptOwnerLine({ blank: true }), '');
  assert.equal(manager.workspaceReceiptOwnerLine(null), '');
});

// loadSessionManagerWithProjectTemplateCard runs sessions.js with a stub
// ProjectTemplateCard on its vm-local `window`, so
// workspaceReceiptSessionRecoveryLine reads a controlled session log instead
// of the real picker module.
function loadSessionManagerWithProjectTemplateCard(getSelectedSessionRecovery) {
  const window = { ProjectTemplateCard: { getSelectedSessionRecovery } };
  const document = { addEventListener() {} };
  vm.runInNewContext(
    source,
    { window, document, fetch: async () => ({ ok: true, json: async () => ({}) }), console },
    { filename: 'sessions.js' }
  );
  return window.sessionManager;
}

test('the receipt states a completed session recovery for the selected blueprint', () => {
  const manager = loadSessionManagerWithProjectTemplateCard(() => ({
    pluginName: 'owner-plugin',
    action: 'install_plugin',
    completed: true
  }));
  assert.equal(
    manager.workspaceReceiptSessionRecoveryLine(),
    'Installed and enabled owner-plugin during this session.'
  );
});

test('the receipt states an enable-only session recovery distinctly from install', () => {
  const manager = loadSessionManagerWithProjectTemplateCard(() => ({
    pluginName: 'owner-plugin',
    action: 'enable_plugin',
    completed: true
  }));
  assert.equal(
    manager.workspaceReceiptSessionRecoveryLine(),
    'Enabled owner-plugin during this session.'
  );
});

test('a partial session recovery is stated as unfinished, never as success', () => {
  const manager = loadSessionManagerWithProjectTemplateCard(() => ({
    pluginName: 'owner-plugin',
    action: 'install_plugin',
    completed: false
  }));
  const line = manager.workspaceReceiptSessionRecoveryLine();
  assert.match(line, /not finished yet/);
  assert.doesNotMatch(line, /^Installed and enabled/);
});

test('no session recovery line when nothing was done this session', () => {
  const manager = loadSessionManager();
  assert.equal(manager.workspaceReceiptSessionRecoveryLine(), '');
});

// ---------------------------------------------------------------------------
// Locked parent: a group page's Build owns the destination (group-map-build
// FR-14 – FR-16). The wizard preselects and freezes the group, skips the
// placement question, and puts that group in the POST whatever else is set.
// ---------------------------------------------------------------------------

function lockedParentManager({ groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }] } = {}) {
  const options = [{ value: '', textContent: 'No group' }];
  groups.forEach(group => options.push({ value: group.id, textContent: group.name }));
  const parentSelect = {
    value: '',
    disabled: false,
    innerHTML: '',
    options,
    querySelector: selector => {
      const match = /option\[value="([^"]*)"\]/.exec(selector);
      const id = match ? match[1] : '';
      return options.find(option => option.value === id) || null;
    },
    appendChild: option => options.push(option)
  };
  const parentHelp = { textContent: '' };
  const elements = {
    folderParentSelect: parentSelect,
    folderParentHelp: parentHelp,
    workspaceCreatorDestinationCard: { hidden: false }
  };
  const manager = loadSessionManager(
    async () => ({ ok: true, json: async () => ({}) }),
    {
      WorkspaceGroupOptions: {
        collectWorkspaceGroupOptions: () => groups,
        renderWorkspaceParentOptions: () => ''
      },
      CSS: { escape: value => value }
    },
    {
      getElementById: id => elements[id] || null,
      createElement: () => ({ value: '', textContent: '' })
    }
  );
  manager.folders = groups.map(group => ({ ...group, kind: 'group' }));
  return { manager, parentSelect, parentHelp, elements };
}

test('a locked parent preselects, disables, and captions the destination control', () => {
  const { manager, parentSelect, parentHelp, elements } = lockedParentManager();
  manager.beginWorkspaceCreatorContext({
    parentId: 'g-1',
    parentName: 'Studio Group',
    parentLocked: true,
    entryPoint: 'group_detail_build'
  });

  assert.equal(manager.lockedParentId(), 'g-1');
  manager.syncWorkspaceDestinationControl();
  assert.equal(parentSelect.value, 'g-1');
  assert.equal(parentSelect.disabled, true);
  assert.equal(parentHelp.textContent, 'Building into Studio Group');
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, false);
});

test('an unlocked creator keeps the destination control a free choice', () => {
  const { manager, parentSelect, parentHelp } = lockedParentManager();
  manager.beginWorkspaceCreatorContext({ entryPoint: 'home_cockpit_create' });
  assert.equal(manager.lockedParentId(), '');
  manager.syncWorkspaceDestinationControl();
  assert.equal(parentSelect.value, '');
  assert.equal(parentSelect.disabled, false);
  assert.doesNotMatch(parentHelp.textContent, /Building into/);
});

test('parentLocked without a parent id is not a lock', () => {
  const { manager } = lockedParentManager();
  manager.beginWorkspaceCreatorContext({ parentLocked: true });
  assert.equal(manager.lockedParentId(), '');
});

test('a locked parent answers the grouped-or-standalone question', () => {
  const { manager, parentSelect, elements } = lockedParentManager();
  manager.groupRequirementDraft = { policy: 'recommended', composition: '' };
  assert.equal(manager.groupRequirementBlocked(), true, 'unlocked still has to ask');

  manager.beginWorkspaceCreatorContext({ parentId: 'g-1', parentLocked: true });
  assert.equal(manager.groupRequirementBlocked(), false);

  // And the control keeps showing the group rather than being cleared and
  // hidden the way an unanswered placement question does.
  manager.syncWorkspaceDestinationControl();
  assert.equal(parentSelect.value, 'g-1');
  assert.equal(parentSelect.disabled, true);
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, false);
});

test('the locked parent wins over the select and over a pending map build', () => {
  const { manager, parentSelect } = lockedParentManager();
  manager.beginWorkspaceCreatorContext({ parentId: 'g-1', parentLocked: true });

  // Three ways the destination could otherwise be decided.
  const resolve = (selectValue, pendingGroupId) => {
    parentSelect.value = selectValue;
    const payload = { parent_id: manager.lockedParentId() || parentSelect.value };
    if (!payload.parent_id && pendingGroupId) payload.parent_id = pendingGroupId;
    const locked = manager.lockedParentId();
    if (locked) payload.parent_id = locked;
    return payload.parent_id;
  };
  assert.equal(resolve('', ''), 'g-1', 'blank form');
  assert.equal(resolve('g-other', ''), 'g-1', 'a stale select value');
  assert.equal(resolve('', 'g-district'), 'g-1', 'a pending district build');
});

// ---------------------------------------------------------------------------
// Details destination: the generic "Create in" control has one owner, so a
// blueprint's fixed placement is never contradicted by a second "No group"
// statement on any navigation path (blueprint-aware Details FR 1–8).
// ---------------------------------------------------------------------------

class DestinationElement {
  constructor(props = {}) {
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.textContent = '';
    this.innerHTML = '';
    this.placeholder = '';
    this.dataset = {};
    this.attributes = {};
    Object.assign(this, props);
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
  querySelectorAll() {
    return [];
  }
  querySelector() {
    return null;
  }
  focus() {}
}

// The real page-local helpers the owner reads, loaded the way the page loads
// them (window globals), so these tests cannot drift from their contracts.
function creatorWindowHelpers() {
  const window = {};
  for (const file of ['./workspace-creator-state.js', './workspace-group-options.js']) {
    vm.runInNewContext(readFileSync(new URL(file, import.meta.url), 'utf8'), {
      window,
      console,
      escapeHtml: value => String(value ?? '')
    });
  }
  return {
    WorkspaceCreatorState: window.WorkspaceCreatorState,
    WorkspaceGroupOptions: window.WorkspaceGroupOptions
  };
}

function detailsDestinationManager({ groups = [], windowOverrides = {} } = {}) {
  const options = [{ value: '', textContent: 'No group' }];
  groups.forEach(group => options.push({ value: group.id, textContent: group.name }));
  const elements = {
    workspaceCreatorDestinationCard: new DestinationElement(),
    workspaceCreatorColorCard: new DestinationElement(),
    folderParentSelect: new DestinationElement({
      options,
      selectedIndex: 0,
      appendChild: option => options.push(option)
    }),
    folderParentHelp: new DestinationElement(),
    folderNameInput: new DestinationElement({ value: 'Night Drive' })
  };
  const manager = loadSessionManager(
    async () => ({ ok: true, json: async () => ({}) }),
    { ...creatorWindowHelpers(), ...windowOverrides },
    {
      getElementById: id => elements[id] || null,
      querySelectorAll: () => [],
      createElement: () => ({ value: '', textContent: '' })
    }
  );
  manager.folders = groups.map(group => ({ ...group, kind: 'group' }));
  // Plan loading is network work; placement visibility never waits on it.
  manager.refreshTemplateAgentPlan = async () => {};
  manager.beginWorkspaceCreatorContext({ entryPoint: 'workspace_hub_create' });
  return { manager, elements };
}

// What the workspace-template-selected listener does with a blueprint.
function selectBlueprint(manager, template) {
  manager.workspaceTemplate = template;
  manager.resetGroupRequirementDraft(template);
}

const requiredGroupTemplate = {
  id: 'plugin:owner-plugin:grouped-blueprint',
  revision: 'r1',
  group_requirement: { policy: 'required' }
};

const recommendedGroupTemplate = {
  id: 'plugin:owner-plugin:flexible-blueprint',
  revision: 'r1',
  group_requirement: { policy: 'recommended' }
};

test('a required group keeps the generic destination control hidden on Details (FR 17)', () => {
  const { manager, elements } = detailsDestinationManager();
  manager.resetGroupRequirementDraft(requiredGroupTemplate);
  manager.wizardStep = 2;
  manager.refreshWizardChrome();
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, true);
});

test('a fixed placement hides the generic destination control (FR 3)', () => {
  const groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }];
  const details = template => {
    const context = detailsDestinationManager({ groups });
    context.elements.folderParentSelect.value = 'g-1';
    selectBlueprint(context.manager, template);
    context.manager.wizardStep = 2;
    context.manager.refreshWizardChrome();
    return context;
  };

  const required = details(requiredGroupTemplate);
  assert.equal(required.elements.workspaceCreatorDestinationCard.hidden, true, 'required');
  assert.equal(required.elements.folderParentSelect.value, '', 'no stale organizational parent');

  const unanswered = details(recommendedGroupTemplate);
  assert.equal(
    unanswered.elements.workspaceCreatorDestinationCard.hidden,
    true,
    'recommended, not answered yet'
  );

  const grouped = details(recommendedGroupTemplate);
  grouped.manager.setGroupRequirementComposition('grouped');
  assert.equal(
    grouped.elements.workspaceCreatorDestinationCard.hidden,
    true,
    'recommended + grouped'
  );
  assert.equal(grouped.elements.folderParentSelect.disabled, true);
});

test('standalone placement and blueprints without a requirement keep the control (FR 4)', () => {
  const groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }];

  const standalone = detailsDestinationManager({ groups });
  selectBlueprint(standalone.manager, recommendedGroupTemplate);
  standalone.manager.wizardStep = 2;
  standalone.manager.setGroupRequirementComposition('standalone');
  assert.equal(standalone.elements.workspaceCreatorDestinationCard.hidden, false, 'standalone');
  assert.equal(standalone.elements.folderParentSelect.disabled, false);

  const none = detailsDestinationManager({ groups });
  selectBlueprint(none.manager, {
    ...requiredGroupTemplate,
    group_requirement: { policy: 'none' }
  });
  none.manager.wizardStep = 2;
  none.manager.refreshWizardChrome();
  assert.equal(none.elements.workspaceCreatorDestinationCard.hidden, false, 'policy none');

  const blank = detailsDestinationManager();
  selectBlueprint(blank.manager, null);
  blank.manager.wizardStep = 2;
  blank.manager.refreshWizardChrome();
  assert.equal(blank.elements.workspaceCreatorDestinationCard.hidden, false, 'Blank');
  assert.equal(blank.elements.folderParentSelect.value, '');
  assert.equal(blank.elements.folderParentSelect.disabled, true, 'nothing to choose yet');
  assert.match(blank.elements.folderParentHelp.textContent, /^No groups yet\./);
});

test('a locked parent stays visible, disabled, and captioned even for a required group (FR 5)', () => {
  const groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }];
  const { manager, elements } = detailsDestinationManager({ groups });
  manager.beginWorkspaceCreatorContext({
    parentId: 'g-1',
    parentName: 'Studio Group',
    parentLocked: true,
    entryPoint: 'group_detail_build'
  });
  selectBlueprint(manager, requiredGroupTemplate);
  manager.wizardStep = 2;
  manager.refreshWizardChrome();
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, false);
  assert.equal(elements.folderParentSelect.value, 'g-1');
  assert.equal(elements.folderParentSelect.disabled, true);
  assert.equal(elements.folderParentHelp.textContent, 'Building into Studio Group');
});

test('Color stays available when the destination control is hidden (FR 6)', () => {
  const { manager, elements } = detailsDestinationManager();
  selectBlueprint(manager, requiredGroupTemplate);
  manager.wizardStep = 2;
  manager.refreshWizardChrome();
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, true);
  assert.equal(elements.workspaceCreatorColorCard.hidden, false);

  // Import still has no Color, exactly as before the move.
  manager.importModeEnabled = true;
  manager.refreshWizardChrome();
  assert.equal(elements.workspaceCreatorColorCard.hidden, true);
});

test('every navigation path gives Details the same destination answer (FR 2)', () => {
  const groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }];
  const { manager, elements } = detailsDestinationManager({ groups });
  const card = elements.workspaceCreatorDestinationCard;
  // Rendering Team and Review is not what this test is about.
  manager.teamView = () => null;
  manager.refreshWorkspaceReview = function () {
    this.syncWorkspaceDestinationControl();
  };

  selectBlueprint(manager, requiredGroupTemplate);
  manager.goToWizardStep(2);
  assert.equal(manager.wizardStep, 2);
  assert.equal(card.hidden, true, 'first Continue');

  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 3);
  assert.equal(card.hidden, true, 'Team');

  manager.goToWizardStep(2);
  assert.equal(card.hidden, true, 'Back to Details');

  assert.equal(manager.switchWorkspaceCreatorKind('group'), true);
  assert.equal(card.hidden, false, 'an ordinary Group chooses its own parent');
  assert.match(elements.folderParentHelp.textContent, /Nest this group/);

  assert.equal(manager.switchWorkspaceCreatorKind('workspace'), true);
  manager.goToWizardStep(2);
  assert.equal(manager.wizardStep, 2);
  assert.equal(card.hidden, true, 'Workspace → Group → Workspace');

  // A readiness recheck emits the same blueprint again.
  selectBlueprint(manager, { ...requiredGroupTemplate });
  manager.refreshWizardChrome();
  assert.equal(card.hidden, true, 'readiness recheck');
  assert.equal(elements.folderParentSelect.value, '');
});

test('destination help names program membership only for an assistant program (FR 8)', () => {
  const groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }];
  const plain = detailsDestinationManager({ groups });
  selectBlueprint(plain.manager, { id: 'research-project' });
  plain.manager.wizardStep = 2;
  plain.manager.refreshWizardChrome();
  assert.equal(
    plain.elements.folderParentHelp.textContent,
    'Optional. Put this workspace inside a group to keep related work together.'
  );

  const program = detailsDestinationManager({ groups });
  selectBlueprint(program.manager, {
    id: 'plugin:owner-plugin:program-blueprint',
    assistant_program: { id: 'owner-program' }
  });
  program.manager.wizardStep = 2;
  program.manager.refreshWizardChrome();
  assert.equal(
    program.elements.folderParentHelp.textContent,
    'Optional. Choose an organizational group for this workspace. This does not grant program membership.'
  );
});

test('Review states a fixed destination once, with the same group state Details shows (FR 7)', () => {
  const groups = [{ id: 'g-1', name: 'Studio Group', depth: 0 }];
  const { manager, elements } = detailsDestinationManager({ groups });
  const template = {
    ...requiredGroupTemplate,
    group_requirement: { policy: 'required', default_home_name: 'Studio Home' }
  };
  selectBlueprint(manager, template);
  manager.syncWorkspaceDestinationControl();

  manager.groupRequirementDraft.projection = {
    home: { exists: false, proposed_name: 'Studio Home' }
  };
  const proposed = manager.renderWorkspaceGroupRequirementReceipt(template);
  assert.match(proposed, /Proposed group · not created yet/);
  assert.doesNotMatch(proposed, /Existing verified group/);

  manager.groupRequirementDraft.projection = {
    home: { exists: true, workspace_id: 'home-1', name: 'Studio Home' }
  };
  assert.match(
    manager.renderWorkspaceGroupRequirementReceipt(template),
    /Existing verified group · reused/
  );

  // The Details choices never add a second "Group:" line for a hidden control.
  elements.folderParentSelect.value = 'g-1';
  elements.folderParentSelect.selectedIndex = 1;
  assert.equal(
    manager.workspaceReviewDetailChoices().some(choice => choice.startsWith('Group:')),
    false
  );

  const free = detailsDestinationManager({ groups });
  selectBlueprint(free.manager, null);
  free.manager.syncWorkspaceDestinationControl();
  free.elements.folderParentSelect.value = 'g-1';
  free.elements.folderParentSelect.selectedIndex = 1;
  assert.deepEqual(JSON.parse(JSON.stringify(free.manager.workspaceReviewDetailChoices())), [
    'Group: Studio Group'
  ]);
});

test('guided setup keeps its reviewed group while the generic control stays hidden', () => {
  const groups = [{ id: 'home-1', name: 'Studio Home', depth: 0 }];
  const { manager, elements } = detailsDestinationManager({
    groups,
    windowOverrides: { SetupWorkspaceCreator: { isActive: () => true } }
  });
  manager.teamView = () => null;
  manager.refreshWorkspaceReview = function () {
    this.syncWorkspaceDestinationControl();
  };
  // setup-workspace-creator.js writes the reviewed Home into the select and
  // mounts its own placement control; its submit refuses any other parent_id.
  // Before this owner, moving to Team cleared the value and the create failed.
  elements.folderParentSelect.value = 'home-1';
  elements.folderParentSelect.disabled = true;
  selectBlueprint(manager, requiredGroupTemplate);
  manager.goToWizardStep(2);
  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 3);
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, true);
  assert.equal(elements.folderParentSelect.value, 'home-1');
  assert.equal(elements.folderParentSelect.disabled, true, 'setup owns the disabled state too');

  // A standalone setup placement is stated by setup's own control as well.
  selectBlueprint(manager, recommendedGroupTemplate);
  manager.setGroupRequirementComposition('standalone');
  elements.folderParentSelect.value = '';
  manager.goToWizardStep(2);
  assert.equal(elements.workspaceCreatorDestinationCard.hidden, true);
  assert.equal(elements.folderParentSelect.value, '');
  assert.deepEqual(JSON.parse(JSON.stringify(manager.workspaceReviewDetailChoices())), []);
});

// ---------------------------------------------------------------------------
// Fields the blueprint already answers (blueprint-aware Details FR 9–11a).
// ---------------------------------------------------------------------------

const selfConfiguringTemplate = {
  id: 'plugin:owner-plugin:song',
  name: 'Song',
  description: 'A blueprint that sets up its own project.',
  plugin_owner: { plugin_id: 'owner-plugin', blueprint_id: 'song' },
  assistant_program: { id: 'owner-program' },
  project_entry: { relative_path: '{{name}}.proj' }
};

test('blueprintDetailsProfile derives plain flags from what a blueprint declares (FR 9)', () => {
  const manager = loadSessionManager();
  const profile = template => JSON.parse(JSON.stringify(manager.blueprintDetailsProfile(template)));
  const blank = {
    blank: true,
    bringsOwnSetup: false,
    hasAssistantProgram: false,
    entryNamedAfterWorkspace: false,
    projectEntryPath: '',
    supportsExistingProject: false,
    inputs: null,
    inputsUnavailable: false
  };
  assert.deepEqual(profile(null), blank);
  assert.deepEqual(profile({ blank: true, name: 'Blank' }), blank);

  assert.deepEqual(profile(selfConfiguringTemplate), {
    blank: false,
    bringsOwnSetup: true,
    hasAssistantProgram: true,
    entryNamedAfterWorkspace: true,
    projectEntryPath: '{{name}}.proj',
    supportsExistingProject: false,
    inputs: null,
    inputsUnavailable: false
  });
  assert.equal(profile({ id: 'wizard', setup_wizard: { id: 'w' } }).bringsOwnSetup, true);
  assert.equal(profile({ id: 'quest', setup_quest: { id: 'q' } }).bringsOwnSetup, true);
  assert.deepEqual(profile({ id: 'writing', project_entry: { relative_path: 'outline.md' } }), {
    blank: false,
    bringsOwnSetup: false,
    hasAssistantProgram: false,
    entryNamedAfterWorkspace: false,
    projectEntryPath: 'outline.md',
    supportsExistingProject: false,
    inputs: null,
    inputsUnavailable: false
  });
  assert.equal(
    profile({ id: 'dated', project_entry: { relative_path: 'notes-{{date}}.md' } })
      .entryNamedAfterWorkspace,
    false
  );
});

async function runDetailsCreate({
  name = 'Night Drive',
  description = '',
  systems = '',
  context = '',
  configure = null
}) {
  const requests = [];
  const elements = new Map([
    ['folderNameInput', { value: name, focus() {}, classList: { add() {}, remove() {} } }],
    ['folderDescriptionInput', { value: description }],
    ['folderSystemsInput', { value: systems }],
    ['folderContextInput', { value: context }],
    ['folderParentSelect', { value: '' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create workspace', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const window = {
    location: { href: '' },
    ProjectTemplateCard: {
      recheckSelection: async () => ({ state: 'ready' }),
      getPayloadFields: () => ({ template_id: 'research-project' }),
      getSelectedTemplate: () => ({ id: 'research-project' }),
      shouldOpenAfterCreate: () => false,
      reset() {}
    },
    OriTagInput: { clearTagPoolCache() {} }
  };
  vm.runInNewContext(
    source,
    {
      window,
      document: {
        addEventListener() {},
        getElementById: id => elements.get(id) || null,
        querySelector: selector =>
          selector === '#addFolderModal .folder-color-btn.active'
            ? { dataset: { color: '' } }
            : null
      },
      bootstrap: { Modal: { getInstance: () => ({ hide() {} }) } },
      fetch: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) });
        return {
          ok: true,
          status: 201,
          json: async () => ({ folder: { id: 'ws-1', folder_slug: 'night-drive' } })
        };
      },
      console,
      crypto: { randomUUID: () => 'details-request' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: { team_intent: { version: 1, mode: 'staffed' }, role_staffing: [] }
  });
  manager.clearWorkspaceCreateError = () => {};
  manager.showToast = () => {};
  manager.resetAddWorkspaceModalForm = () => {};
  configure?.(manager);
  await manager.createFolder();
  const create = requests.find(request => request.url === '/api/workspaces');
  return create?.body || null;
}

test('context typed into Advanced still reaches workspace_bootstrap (FR 10)', async () => {
  const body = await runDetailsCreate({
    systems: 'Mixer, Sample library',
    context: '~/Music/References'
  });
  assert.deepEqual(JSON.parse(JSON.stringify(body.workspace_bootstrap)), {
    goal: '',
    systems: 'Mixer, Sample library',
    context: '~/Music/References'
  });
});

test('the collapsed Advanced summary says when agent context was added (FR 11)', () => {
  const elements = {
    folderBehaviorHint: { textContent: '' },
    folderPresetSelect: { value: 'general' },
    folderSystemsInput: { value: '' },
    folderContextInput: { value: '' }
  };
  const manager = loadSessionManager(undefined, {}, { getElementById: id => elements[id] || null });
  manager.updateBehaviorHint();
  assert.equal(elements.folderBehaviorHint.textContent, 'Agent behavior: General');

  // Also how a seeded open (context filled while Advanced is collapsed) reads.
  elements.folderContextInput.value = 'Brief in ~/Docs';
  manager.updateBehaviorHint();
  assert.equal(elements.folderBehaviorHint.textContent, 'Agent behavior: General · Context added');

  elements.folderContextInput.value = '   ';
  elements.folderSystemsInput.value = 'Mixer';
  manager.updateBehaviorHint();
  assert.match(elements.folderBehaviorHint.textContent, /Context added$/);
});

test('a self-configuring blueprint hides and clears the folder override, once announced (FR 11a)', () => {
  const elements = {
    projectTemplatePathField: { hidden: false },
    projectTemplatePathInput: { value: '' },
    workspaceDetailsLiveRegion: { textContent: '' }
  };
  const manager = loadSessionManager(undefined, {}, { getElementById: id => elements[id] || null });
  let planRefreshes = 0;
  manager.scheduleTemplateAgentPlanRefresh = () => {
    planRefreshes += 1;
  };

  // Blank with a typed path: the override stays, exactly as before.
  elements.projectTemplatePathInput.value = '/Users/me/template-folder';
  manager.templateFolderOverridePath = elements.projectTemplatePathInput.value;
  manager.syncTemplateFolderOverride(null);
  assert.equal(elements.projectTemplatePathField.hidden, false);
  assert.equal(elements.projectTemplatePathInput.value, '/Users/me/template-folder');
  assert.equal(elements.workspaceDetailsLiveRegion.textContent, '');

  // Choosing a blueprint that sets up its own project removes it and says so.
  manager.syncTemplateFolderOverride(selfConfiguringTemplate);
  assert.equal(elements.projectTemplatePathField.hidden, true);
  assert.equal(elements.projectTemplatePathInput.value, '');
  assert.equal(planRefreshes, 1, 'the plan no longer describes the removed folder');
  assert.equal(
    elements.workspaceDetailsLiveRegion.textContent,
    'Removed the template folder override. This blueprint sets up its own project.'
  );

  // A readiness recheck re-emitting the same blueprint announces nothing new.
  elements.workspaceDetailsLiveRegion.textContent = '';
  manager.syncTemplateFolderOverride({ ...selfConfiguringTemplate });
  assert.equal(elements.workspaceDetailsLiveRegion.textContent, '');

  // The picker empties the path itself before a library blueprint is emitted;
  // the remembered path is what makes the removal announceable.
  manager.syncTemplateFolderOverride(null);
  manager.templateFolderOverridePath = '/Users/me/other-folder';
  elements.projectTemplatePathInput.value = '';
  manager.syncTemplateFolderOverride(selfConfiguringTemplate);
  assert.match(elements.workspaceDetailsLiveRegion.textContent, /Removed the template folder/);

  // Back to Blank or an ordinary blueprint: the control returns, empty.
  manager.syncTemplateFolderOverride({ id: 'research-project' });
  assert.equal(elements.projectTemplatePathField.hidden, false);
  assert.equal(elements.projectTemplatePathInput.value, '');
});

// ---------------------------------------------------------------------------
// Name, description, and copy (blueprint-aware Details FR 13–16, §6.2).
// ---------------------------------------------------------------------------

function nameAndDescriptionManager() {
  const input = value => ({ value, dataset: {}, classList: { contains: () => false } });
  const elements = {
    folderNameInput: input(''),
    folderDescriptionInput: input(''),
    folderDescriptionHelp: { textContent: '' },
    workspaceNameHint: { textContent: '', hidden: true, classList: { contains: () => false } }
  };
  const manager = loadSessionManager(undefined, creatorWindowHelpers(), {
    getElementById: id => elements[id] || null,
    querySelectorAll: () => []
  });
  manager.closeWorkspaceAgentSetup = () => {};
  manager.applyTemplateBehavior = () => {};
  manager.updateWizardRecap = () => {};
  manager.refreshTemplateAgentPlan = async () => {};
  manager.refreshWorkspaceReview = () => {};
  manager.beginWorkspaceCreatorContext({ entryPoint: 'workspace_hub_create' });
  return { manager, elements };
}

const catalogTemplate = {
  id: 'research-project',
  name: 'Research Project',
  builtin: true,
  description: 'Synthesis docs, sources, weekly reading.'
};

test('a programmatic picker reset cannot resolve a missing launch source, but an explicit new choice can', () => {
  const { manager } = nameAndDescriptionManager();
  manager.workspaceCreatorContext.blueprintRequest = { id: 'missing', state: 'missing' };
  manager.handleWorkspaceTemplateSelected({ blank: true, id: '' }, { programmatic: true });
  assert.equal(manager.workspaceCreatorContext.blueprintRequest.state, 'missing');
  manager.handleWorkspaceTemplateSelected({ blank: true, id: '' }, { programmatic: false });
  assert.equal(manager.workspaceCreatorContext.blueprintRequest.state, 'cancelled');
});

test('every blueprint prefills its description, and switching replaces only the autofill (FR 13)', () => {
  const { manager, elements } = nameAndDescriptionManager();
  const description = elements.folderDescriptionInput;

  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  assert.equal(description.value, catalogTemplate.description, 'stock blueprint');

  // A plugin blueprint — including one whose project file is named after the
  // workspace — replaces the previous autofill with its own description.
  manager.handleWorkspaceTemplateSelected(selfConfiguringTemplate);
  assert.equal(description.value, selfConfiguringTemplate.description, 'plugin blueprint');

  const userTemplate = {
    id: 'my-template',
    name: 'My Template',
    description: 'A template I made.'
  };
  manager.handleWorkspaceTemplateSelected(userTemplate);
  assert.equal(description.value, userTemplate.description, 'user blueprint');

  manager.handleWorkspaceTemplateSelected({ id: 'no-copy', name: 'No Copy' });
  assert.equal(description.value, '', 'a blueprint without a description clears the autofill');

  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  manager.handleWorkspaceTemplateSelected(null);
  assert.equal(description.value, '', 'Blank clears the autofill');

  // Typed text survives any number of blueprint switches.
  description.value = 'Album two, side B';
  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  manager.handleWorkspaceTemplateSelected(selfConfiguringTemplate);
  manager.handleWorkspaceTemplateSelected(null);
  assert.equal(description.value, 'Album two, side B');
});

test('description help follows every blueprint selection (FR 14)', () => {
  const { manager, elements } = nameAndDescriptionManager();
  const help = elements.folderDescriptionHelp;
  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  assert.equal(help.textContent, 'Optional. What this workspace is for.');
  manager.handleWorkspaceTemplateSelected({ blank: true });
  assert.match(help.textContent, /^Describe what this workspace is for so Ori can review/);
  manager.handleWorkspaceTemplateSelected(selfConfiguringTemplate);
  assert.equal(help.textContent, 'Optional. What this workspace is for.');
});

test('a project file named after the workspace is not named after the blueprint (FR 15)', () => {
  const { manager, elements } = nameAndDescriptionManager();
  const name = elements.folderNameInput;
  const hint = elements.workspaceNameHint;

  // Other blueprints keep today's prefill and folder-only hint.
  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  assert.equal(name.value, 'Research Project');
  assert.equal(hint.textContent, 'Folder: research-project');

  // A {{name}} entry clears that autofill instead of prefilling "Song".
  manager.handleWorkspaceTemplateSelected(selfConfiguringTemplate);
  assert.equal(name.value, '');
  assert.equal(hint.hidden, true);

  name.value = 'Night Drive';
  manager.updateWorkspaceNameHint();
  assert.equal(hint.textContent, 'Folder: night-drive · Project file: night-drive.proj');

  // Typed names are never replaced by a later blueprint's name.
  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  assert.equal(name.value, 'Night Drive');
  assert.equal(hint.textContent, 'Folder: night-drive');

  // A {{date}} entry depends on the server's clock, so only the folder shows.
  manager.handleWorkspaceTemplateSelected({
    id: 'journal',
    name: 'Journal',
    project_entry: { relative_path: '{{name}}-{{date}}.md' }
  });
  assert.equal(hint.textContent, 'Folder: night-drive');
});

test('the name hint slugs exactly like the server (shared vectors with workspace.Slugify)', () => {
  const vectors = JSON.parse(
    readFileSync(
      new URL('../../../../workspace/testdata/slugify_vectors.json', import.meta.url),
      'utf8'
    )
  ).vectors;
  assert.ok(vectors.length > 0);
  const manager = loadSessionManager();
  for (const vector of vectors) {
    assert.equal(
      manager.slugifyWorkspaceName(vector.input),
      vector.slug,
      `slug for ${JSON.stringify(vector.input)}`
    );
  }
});

test('an empty description is never sent as a goal (FR 16)', async () => {
  const nothing = await runDetailsCreate({ description: '', systems: '', context: '' });
  assert.equal(nothing.description, '');
  assert.equal('workspace_bootstrap' in nothing, false);

  const contextOnly = await runDetailsCreate({
    description: '  ',
    context: 'Stems are in ~/Audio'
  });
  assert.equal(contextOnly.description, '');
  assert.equal(contextOnly.workspace_bootstrap.goal, '');
  assert.equal(contextOnly.workspace_bootstrap.context, 'Stems are in ~/Audio');

  const described = await runDetailsCreate({ description: 'A second album' });
  assert.equal(described.workspace_bootstrap.goal, 'A second album');
});

// ---------------------------------------------------------------------------
// Goal field (workspace-goal-suggestions FR2).
// ---------------------------------------------------------------------------

test('the Goal field mirrors the blueprint goal, else the description, until edited', () => {
  const manager = loadSessionManager();
  const mirror = args => manager.mirroredWorkspaceGoal(args);
  assert.equal(
    mirror({ description: '  Keep the brand voice consistent ' }),
    'Keep the brand voice consistent'
  );
  assert.equal(
    mirror({ description: 'Brand assets', templateGoal: 'Publish on-brand content weekly.' }),
    'Publish on-brand content weekly.'
  );
  assert.equal(
    mirror({ edited: true, current: 'My own goal', description: 'Brand assets' }),
    'My own goal'
  );
  assert.equal(mirror({ edited: true, current: '', description: 'Brand assets' }), '');
});

test('typing a description updates an untouched Goal field and stops once the goal is typed', () => {
  const listeners = new Map();
  const element = (id, value = '') => ({
    id,
    value,
    dataset: {},
    addEventListener(type, handler) {
      listeners.set(`${id}:${type}`, handler);
    }
  });
  const elements = new Map(
    ['folderNameInput', 'folderDescriptionInput', 'folderGoalInput'].map(id => [id, element(id)])
  );
  const manager = loadSessionManager(
    undefined,
    { ProjectTemplateCard: { getSelectedTemplate: () => null } },
    { getElementById: id => elements.get(id) || null }
  );
  manager.invalidateGroupRequirementReview = () => {};
  manager.syncWorkspaceGoalMirror();
  const description = elements.get('folderDescriptionInput');
  const goal = elements.get('folderGoalInput');

  description.value = 'Keep the brand voice consistent';
  manager.syncWorkspaceGoalMirror();
  assert.equal(goal.value, 'Keep the brand voice consistent');

  goal.value = 'Grow the newsletter';
  goal.dataset.goalEdited = '1';
  description.value = 'Brand assets and newsletter';
  manager.syncWorkspaceGoalMirror();
  assert.equal(goal.value, 'Grow the newsletter');
  assert.equal(manager.currentWorkspaceGoal(), 'Grow the newsletter');
});

test('template switches and asynchronous refreshes preserve custom and deliberately empty workspace goals', async () => {
  for (const typed of ['My outcome 日本語 <b>literal</b>', '']) {
    const { manager, elements } = nameAndDescriptionManager();
    elements.folderGoalInput = { value: '', dataset: {} };
    let selected = { ...catalogTemplate, goal: 'First default' };
    manager.selectedTemplateGoal = () => selected?.goal || '';
    manager.handleWorkspaceTemplateSelected(selected);
    assert.equal(elements.folderGoalInput.value, 'First default');
    elements.folderGoalInput.value = typed;
    elements.folderGoalInput.dataset.goalEdited = '1';
    for (const template of [
      { id: 'second', goal: 'Second default' },
      null,
      { ...catalogTemplate, goal: 'Refreshed default' }
    ]) {
      selected = template;
      await Promise.resolve();
      manager.handleWorkspaceTemplateSelected(selected);
      assert.equal(manager.currentWorkspaceGoal(), typed);
    }
  }
});

test('removing a template default retains description fallback until the workspace goal is explicitly cleared', () => {
  const { manager, elements } = nameAndDescriptionManager();
  elements.folderGoalInput = { value: '', dataset: {} };
  let selected = { ...catalogTemplate, goal: 'Default' };
  manager.selectedTemplateGoal = () => selected.goal;
  manager.handleWorkspaceTemplateSelected(selected);
  selected = { ...catalogTemplate, goal: '' };
  manager.handleWorkspaceTemplateSelected(selected);
  assert.equal(elements.folderGoalInput.value, catalogTemplate.description);
  elements.folderGoalInput.value = '';
  elements.folderGoalInput.dataset.goalEdited = '1';
  assert.equal(manager.currentWorkspaceGoal(), '');
});

test('Create sends the goal as mission and as the bootstrap goal (SM2)', async () => {
  const mirrored = await runDetailsCreate({ description: 'Keep the brand voice consistent' });
  assert.equal(mirrored.mission, 'Keep the brand voice consistent');
  assert.equal(mirrored.workspace_bootstrap.goal, 'Keep the brand voice consistent');

  const typed = await runDetailsCreate({
    description: 'Brand assets',
    configure: manager => {
      manager.currentWorkspaceGoal = () => 'Grow the newsletter';
    }
  });
  assert.equal(typed.mission, 'Grow the newsletter');
  assert.equal(typed.workspace_bootstrap.goal, 'Grow the newsletter');
  assert.equal(typed.description, 'Brand assets');

  const empty = await runDetailsCreate({ description: '' });
  assert.equal(empty.mission, '');
  const cleared = await runDetailsCreate({
    description: 'A nonempty description',
    configure: manager => {
      manager.currentWorkspaceGoal = () => '';
    }
  });
  assert.equal(cleared.mission, '');
  assert.equal(cleared.workspace_bootstrap?.goal || '', '');
});

// ---------------------------------------------------------------------------
// Attach an existing project (Create Workspace Slice B, FR 20–21).
// ---------------------------------------------------------------------------

const existingProjectTemplate = {
  id: 'plugin:owner-plugin:song',
  name: 'Song',
  description: 'A blueprint that can start or attach a project.',
  plugin_owner: { plugin_id: 'owner-plugin', blueprint_id: 'song' },
  project_entry: { relative_path: '{{name}}.proj' },
  project_connection: {
    schema_version: 1,
    supported_modes: ['existing_project', 'new_project'],
    attach_existing: { entry_extensions: ['.proj'] }
  }
};

// A review answer for a folder with the given project files.
const folderReview = (candidates, extra = {}) => ({
  status: 200,
  body: {
    selected_folder: '/Users/me/Music/Night Drive',
    entry_name: candidates.length === 1 ? candidates[0] : '',
    entry_candidates: candidates,
    entry_extensions: ['.proj'],
    duplicate: null,
    ...extra
  }
});

function existingProjectManager({
  pickerResults = [],
  reviewResults = [],
  windowOverrides = {}
} = {}) {
  const input = value => ({
    value,
    dataset: {},
    classList: { contains: () => false, add() {}, remove() {} },
    focus() {}
  });
  const focused = [];
  const focusable = extra => ({ ...extra, focus: () => focused.push(extra.id) });
  const elements = {
    folderNameInput: input(''),
    folderDescriptionInput: input(''),
    folderDescriptionHelp: { textContent: '' },
    workspaceNameHint: {
      textContent: '',
      hidden: true,
      classList: { contains: () => false, add() {}, remove() {} }
    },
    workspaceProjectChoice: { hidden: true },
    workspaceProjectModeNew: { checked: true },
    workspaceProjectModeExisting: { checked: false },
    workspaceExistingProjectFields: { hidden: true },
    workspaceExistingProjectFolder: { textContent: '' },
    workspaceExistingProjectError: { textContent: '', hidden: true },
    workspaceExistingProjectChooseBtn: focusable({
      id: 'workspaceExistingProjectChooseBtn',
      disabled: false
    }),
    workspaceExistingProjectStatus: { textContent: '', hidden: true },
    workspaceExistingProjectEntryField: { hidden: true },
    workspaceExistingProjectEntrySelect: focusable({
      id: 'workspaceExistingProjectEntrySelect',
      value: '',
      dataset: {},
      options: [],
      replaceChildren(...children) {
        this.options = children;
      }
    }),
    workspaceExistingProjectDuplicate: { hidden: true },
    workspaceExistingProjectDuplicateText: { textContent: '' },
    workspaceExistingProjectOpenExisting: focusable({ id: 'workspaceExistingProjectOpenExisting' }),
    workspaceDetailsLiveRegion: { textContent: '' },
    addFolderModal: { dataset: {} }
  };
  const pickerCalls = [];
  const reviewCalls = [];
  const pendingPicks = [...pickerResults];
  const pendingReviews = [...reviewResults];
  const fetchImpl = async (url, options) => {
    const body = options?.body ? JSON.parse(options.body) : null;
    if (url === '/api/workspaces/project-connection/review') {
      reviewCalls.push(body);
      const next = pendingReviews.shift();
      const result = (typeof next === 'function' ? await next() : next) || folderReview([]);
      return { ok: result.status < 400, status: result.status, json: async () => result.body };
    }
    pickerCalls.push({ url, body });
    const next = pendingPicks.shift();
    const result = typeof next === 'function' ? await next() : next;
    return { ok: true, json: async () => result };
  };
  const manager = loadSessionManager(
    fetchImpl,
    { ...creatorWindowHelpers(), location: { href: '' }, ...windowOverrides },
    {
      getElementById: id => elements[id] || null,
      querySelectorAll: () => [],
      createElement: () => ({ value: '', textContent: '' })
    }
  );
  manager.closeWorkspaceAgentSetup = () => {};
  manager.applyTemplateBehavior = () => {};
  manager.updateWizardRecap = () => {};
  manager.refreshTemplateAgentPlan = async () => {};
  manager.refreshWorkspaceReview = () => {};
  manager.beginWorkspaceCreatorContext({ entryPoint: 'workspace_hub_create' });
  return { manager, elements, pickerCalls, reviewCalls, focused };
}

test('blueprintDetailsProfile reads existing-project support from the declaration', () => {
  const manager = loadSessionManager();
  const supports = template => manager.blueprintDetailsProfile(template).supportsExistingProject;
  assert.equal(supports(existingProjectTemplate), true);
  assert.equal(
    supports({
      ...existingProjectTemplate,
      project_connection: { supported_modes: ['new_project'] }
    }),
    false
  );
  assert.equal(supports({ id: 'research-project' }), false);
  assert.equal(
    supports({ blank: true, project_connection: { supported_modes: ['existing_project'] } }),
    false
  );
  assert.equal(supports(null), false);
});

test('Details offers a Project choice only for a blueprint that declares existing projects (FR 20)', () => {
  const { manager, elements } = existingProjectManager();
  const choice = elements.workspaceProjectChoice;

  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  assert.equal(choice.hidden, true, 'a blueprint without the declaration');

  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  assert.equal(choice.hidden, false);
  assert.equal(
    elements.workspaceProjectModeNew.checked,
    true,
    'Start a new project is the default'
  );
  assert.equal(elements.workspaceProjectModeExisting.checked, false);
  assert.equal(elements.workspaceExistingProjectFields.hidden, true);

  manager.handleWorkspaceTemplateSelected(null);
  assert.equal(choice.hidden, true, 'Blank');

  // The guided journey mounts its own project step; the modal's stays out.
  const guided = existingProjectManager({
    windowOverrides: { SetupWorkspaceCreator: { isActive: () => true } }
  });
  guided.manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  assert.equal(guided.elements.workspaceProjectChoice.hidden, true, 'guided setup');
});

test('an existing project keeps only the picker token and its display path (FR 21)', async () => {
  const { manager, elements, pickerCalls, reviewCalls } = existingProjectManager({
    pickerResults: [
      {
        success: true,
        selected: true,
        path: '/Users/me/Music/Night Drive',
        selection_token: 'picker-token-1'
      }
    ],
    reviewResults: [folderReview(['Night Drive.proj'])]
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  elements.folderNameInput.value = 'Night Drive';

  manager.setExistingProjectMode('existing_project');
  assert.equal(elements.workspaceExistingProjectFields.hidden, false);
  assert.equal(elements.workspaceProjectModeExisting.checked, true);
  assert.equal(manager.existingProjectPayload(), null, 'nothing to send before a folder');
  manager.updateWorkspaceNameHint();
  assert.equal(
    elements.workspaceNameHint.textContent,
    'Folder: night-drive',
    'an existing project keeps its own file name, so it is not previewed'
  );

  await manager.chooseExistingProjectFolder();
  assert.equal(pickerCalls[0].url, '/api/folder-picker/select-path');
  assert.equal(elements.workspaceExistingProjectFolder.textContent, '/Users/me/Music/Night Drive');
  // The review carries the token and the blueprint, never the displayed path.
  assert.deepEqual(JSON.parse(JSON.stringify(reviewCalls)), [
    { template_id: existingProjectTemplate.id, selection_token: 'picker-token-1' }
  ]);
  assert.equal(
    elements.workspaceExistingProjectStatus.textContent,
    'Project file: Night Drive.proj'
  );
  const payload = manager.existingProjectPayload();
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), {
    mode_id: 'existing_project',
    selection_token: 'picker-token-1',
    entry_name: 'Night Drive.proj'
  });
  assert.doesNotMatch(JSON.stringify(payload), /Music/, 'the path is never request authority');

  // Back to a new project: the name hint previews the scaffolded file again.
  manager.setExistingProjectMode('new_project');
  manager.updateWorkspaceNameHint();
  assert.equal(
    elements.workspaceNameHint.textContent,
    'Folder: night-drive · Project file: night-drive.proj'
  );
  assert.equal(manager.existingProjectPayload(), null);
});

test('a blueprint change resets the Project choice; a readiness recheck keeps it', async () => {
  const { manager, elements } = existingProjectManager({
    pickerResults: [{ success: true, selected: true, path: '/p/One', selection_token: 'token-one' }]
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  manager.setExistingProjectMode('existing_project');
  await manager.chooseExistingProjectFolder();

  manager.handleWorkspaceTemplateSelected({ ...existingProjectTemplate });
  assert.equal(manager.existingProjectPayload()?.selection_token, 'token-one', 'same blueprint');

  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  assert.equal(elements.workspaceProjectModeNew.checked, true);
  assert.equal(elements.workspaceExistingProjectFields.hidden, true);
  manager.setExistingProjectMode('existing_project');
  assert.equal(manager.existingProjectPayload(), null, 'the earlier token is gone');
  assert.equal(elements.workspaceExistingProjectFolder.textContent, '');
});

test('a folder picked for an earlier blueprint never fills in the current one', async () => {
  let resolvePicker;
  const { manager, elements } = existingProjectManager({
    pickerResults: [
      () =>
        new Promise(resolve => {
          resolvePicker = resolve;
        })
    ]
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  manager.setExistingProjectMode('existing_project');
  const picking = manager.chooseExistingProjectFolder();
  await new Promise(resolve => setImmediate(resolve));

  manager.handleWorkspaceTemplateSelected(catalogTemplate);
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  manager.setExistingProjectMode('existing_project');
  resolvePicker({ success: true, selected: true, path: '/p/Stale', selection_token: 'stale' });
  await picking;

  assert.equal(manager.existingProjectPayload(), null);
  assert.equal(elements.workspaceExistingProjectFolder.textContent, '');
});

test('Details cannot be left in existing mode until a folder is chosen', () => {
  const { manager, elements } = existingProjectManager();
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  elements.folderNameInput.value = 'Night Drive';
  manager.wizardStep = 2;
  manager.setExistingProjectMode('existing_project');

  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 2);
  assert.equal(elements.workspaceExistingProjectError.hidden, false);
  assert.equal(
    elements.workspaceExistingProjectError.textContent,
    'Choose the project folder to use an existing project.'
  );

  // A new project has nothing to choose.
  manager.setExistingProjectMode('new_project');
  assert.equal(elements.workspaceExistingProjectError.hidden, true);
  assert.equal(manager.existingProjectProblem(), '');
});

test('the create request carries project_connection only for an existing project', async () => {
  const attach = manager => {
    manager.workspaceTemplate = existingProjectTemplate;
    manager.existingProjectChoice = {
      mode: 'existing_project',
      selectionToken: 'picker-token-1',
      folderDisplay: '/Users/me/Music/Night Drive',
      entryName: 'Night Drive.proj',
      review: { state: 'ready', entryName: 'Night Drive.proj', candidates: ['Night Drive.proj'] },
      generation: 1
    };
  };
  const existing = await runDetailsCreate({ configure: attach });
  assert.deepEqual(JSON.parse(JSON.stringify(existing.project_connection)), {
    mode_id: 'existing_project',
    selection_token: 'picker-token-1',
    entry_name: 'Night Drive.proj'
  });
  assert.equal('project_name' in existing, false);
  assert.doesNotMatch(JSON.stringify(existing), /Users\/me\/Music/);

  const scaffold = await runDetailsCreate({
    configure: manager => {
      attach(manager);
      manager.existingProjectChoice.mode = 'new_project';
    }
  });
  assert.equal('project_connection' in scaffold, false);
  assert.equal('project_name' in scaffold, false);

  const noFolder = await runDetailsCreate({
    configure: manager => {
      attach(manager);
      manager.existingProjectChoice.selectionToken = '';
      manager.goToWizardStep = () => {};
    }
  });
  assert.equal(noFolder, null, 'nothing is posted before a folder is chosen');

  for (const state of ['checking', 'choose', 'error', 'duplicate']) {
    const blocked = await runDetailsCreate({
      configure: manager => {
        attach(manager);
        manager.existingProjectChoice.review = { state, message: 'Not yet.' };
        manager.goToWizardStep = () => {};
      }
    });
    assert.equal(blocked, null, `nothing is posted while the review is ${state}`);
  }
});

test('several project files show a Project file choice that re-reviews the pick (FR 22)', async () => {
  const { manager, elements, reviewCalls, focused } = existingProjectManager({
    pickerResults: [
      { success: true, selected: true, path: '/p/Two Takes', selection_token: 't-2' }
    ],
    reviewResults: [
      folderReview(['Take One.proj', 'Take Two.proj']),
      folderReview(['Take One.proj', 'Take Two.proj'], { entry_name: 'Take Two.proj' })
    ]
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  elements.folderNameInput.value = 'Two Takes';
  manager.wizardStep = 2;
  manager.setExistingProjectMode('existing_project');
  await manager.chooseExistingProjectFolder();

  const select = elements.workspaceExistingProjectEntrySelect;
  assert.equal(elements.workspaceExistingProjectEntryField.hidden, false);
  assert.deepEqual(
    select.options.map(option => option.value),
    ['', 'Take One.proj', 'Take Two.proj']
  );
  assert.equal(select.value, '');
  assert.match(elements.workspaceDetailsLiveRegion.textContent, /2 project files/);

  // Continue is refused until one is chosen, and focus goes to the choice.
  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 2);
  assert.equal(
    elements.workspaceExistingProjectError.textContent,
    'Choose which project file to use.'
  );
  assert.equal(focused.at(-1), 'workspaceExistingProjectEntrySelect');

  manager.setExistingProjectEntry('Take Two.proj');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reviewCalls.at(-1).entry_name, 'Take Two.proj');
  assert.equal(select.value, 'Take Two.proj');
  assert.equal(manager.existingProjectProblem(), '');
  assert.equal(manager.existingProjectPayload().entry_name, 'Take Two.proj');
});

test('a folder with no project file names the expected extension and cannot continue', async () => {
  const { manager, elements } = existingProjectManager({
    pickerResults: [{ success: true, selected: true, path: '/p/Empty', selection_token: 't-0' }],
    reviewResults: [
      {
        status: 400,
        body: { error: 'No project file ending in .proj was found in the chosen folder.' }
      }
    ]
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  elements.folderNameInput.value = 'Empty';
  manager.wizardStep = 2;
  manager.setExistingProjectMode('existing_project');
  await manager.chooseExistingProjectFolder();

  assert.equal(elements.workspaceExistingProjectError.hidden, false);
  assert.match(elements.workspaceExistingProjectError.textContent, /ending in \.proj/);
  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 2);
  assert.equal(manager.existingProjectPayload().selection_token, 't-0');
  assert.match(manager.existingProjectProblem(), /ending in \.proj/);
});

test('a folder another workspace owns is blocked with Open existing (FR 24)', async () => {
  const hidden = [];
  const location = { href: '' };
  const { manager, elements, focused } = existingProjectManager({
    pickerResults: [
      { success: true, selected: true, path: '/p/Night Drive', selection_token: 't-d' }
    ],
    reviewResults: [
      folderReview(['Night Drive.proj'], {
        duplicate: { workspace_id: 'ws-night', name: 'Night Drive', slug: 'night-drive' },
        duplicate_message:
          '“Night Drive” already uses this folder. Open that workspace, or choose a different project folder.'
      })
    ],
    windowOverrides: {
      location,
      bootstrap: { Modal: { getInstance: () => ({ hide: () => hidden.push(true) }) } }
    }
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  elements.folderNameInput.value = 'Night Drive Again';
  manager.wizardStep = 2;
  manager.setExistingProjectMode('existing_project');
  await manager.chooseExistingProjectFolder();

  assert.equal(elements.workspaceExistingProjectDuplicate.hidden, false);
  assert.match(
    elements.workspaceExistingProjectDuplicateText.textContent,
    /“Night Drive” already uses/
  );
  assert.match(elements.workspaceDetailsLiveRegion.textContent, /already uses this folder/);

  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 2, 'there is no attach anyway');
  assert.equal(focused.at(-1), 'workspaceExistingProjectOpenExisting');

  let reset = 0;
  manager.resetAddWorkspaceModalForm = () => {
    reset += 1;
  };
  manager.openExistingProjectOwner();
  assert.equal(hidden.length, 1, 'the creator closes');
  assert.equal(reset, 1);
  assert.equal(location.href, '/workspaces/night-drive', 'and the owning workspace opens');
});

test('an answer for an earlier folder is ignored', async () => {
  let releaseFirst;
  const { manager, elements } = existingProjectManager({
    pickerResults: [
      { success: true, selected: true, path: '/p/First', selection_token: 'first' },
      { success: true, selected: true, path: '/p/Second', selection_token: 'second' }
    ],
    reviewResults: [
      () =>
        new Promise(resolve => {
          releaseFirst = () =>
            resolve(
              folderReview(['First.proj'], {
                duplicate: { workspace_id: 'ws-first', name: 'First' },
                duplicate_message: 'First owns it.'
              })
            );
        }),
      folderReview(['Second.proj'])
    ]
  });
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  manager.setExistingProjectMode('existing_project');
  const first = manager.chooseExistingProjectFolder();
  await new Promise(resolve => setImmediate(resolve));
  await manager.chooseExistingProjectFolder();
  releaseFirst();
  await first;

  assert.equal(manager.existingProjectChoice.review.state, 'ready');
  assert.equal(manager.existingProjectPayload().entry_name, 'Second.proj');
  assert.equal(elements.workspaceExistingProjectDuplicate.hidden, true);
});

test('Review states the folder, project file, destination, and that files stay unchanged (FR 26)', () => {
  const { manager } = existingProjectManager();
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  assert.equal(manager.renderExistingProjectReceipt(existingProjectTemplate), '', 'new project');

  manager.existingProjectChoice = {
    ...manager.existingProjectChoice,
    mode: 'existing_project',
    selectionToken: 'token',
    folderDisplay: '/Users/me/Music/Night Drive',
    entryName: 'Night Drive.proj',
    review: { state: 'ready', entryName: 'Night Drive.proj', candidates: ['Night Drive.proj'] }
  };
  const grouped = {
    ...existingProjectTemplate,
    group_requirement: { policy: 'required', default_home_name: 'Studio Home' }
  };
  manager.workspaceTemplate = grouped;
  manager.groupRequirementDraft = {
    composition: 'grouped',
    projection: { home: { exists: true, name: 'Studio Home' } }
  };
  const receipt = manager.renderExistingProjectReceipt(grouped);
  assert.match(receipt, /Folder: \/Users\/me\/Music\/Night Drive/);
  assert.match(receipt, /Project file: Night Drive\.proj/);
  assert.match(receipt, /Destination: Studio Home/);
  assert.match(receipt, /Ori will not move or change these files\./);

  manager.groupRequirementDraft = { composition: 'standalone', projection: {} };
  assert.match(
    manager.renderExistingProjectReceipt(grouped),
    /Destination: Standalone, not in a group/
  );
});

test('the chosen project file names an unnamed workspace, never a typed one (FR 23)', async () => {
  const pick = (token, folder) => ({
    success: true,
    selected: true,
    path: `/p/${folder}`,
    selection_token: token
  });
  const { manager, elements } = existingProjectManager({
    pickerResults: [
      pick('one', 'Bridge Sketch'),
      pick('two', 'Night Drive'),
      pick('three', 'Other')
    ],
    reviewResults: [
      folderReview(['Bridge Sketch.proj']),
      folderReview(['Night Drive.v2.proj']),
      folderReview(['Other.proj'])
    ]
  });
  const name = elements.folderNameInput;
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  assert.equal(name.value, '', 'a project file named after the workspace leaves the name empty');
  manager.setExistingProjectMode('existing_project');

  await manager.chooseExistingProjectFolder();
  assert.equal(name.value, 'Bridge Sketch');
  assert.equal(elements.workspaceNameHint.textContent, 'Folder: bridge-sketch');

  // Another folder replaces only that autofill, dropping just the extension.
  await manager.chooseExistingProjectFolder();
  assert.equal(name.value, 'Night Drive.v2');

  name.value = 'My Own Name';
  await manager.chooseExistingProjectFolder();
  assert.equal(name.value, 'My Own Name', 'typed names are never replaced');
});

test('a readiness recheck keeps the name an existing project gave the workspace', async () => {
  const { manager, elements } = existingProjectManager({
    pickerResults: [
      { success: true, selected: true, path: '/p/Bridge Sketch', selection_token: 'bridge' }
    ],
    reviewResults: [folderReview(['Bridge Sketch.proj'])]
  });
  const name = elements.folderNameInput;
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  manager.setExistingProjectMode('existing_project');
  await manager.chooseExistingProjectFolder();
  assert.equal(name.value, 'Bridge Sketch');

  // The same blueprint emitted again (e.g. after a Team conflict) used to
  // clear this autofill as if it were a blueprint-derived name.
  manager.handleWorkspaceTemplateSelected({ ...existingProjectTemplate });
  assert.equal(name.value, 'Bridge Sketch');

  // A different blueprint starts over, so the project-file name goes too.
  manager.handleWorkspaceTemplateSelected({ ...existingProjectTemplate, id: 'another-song' });
  assert.equal(name.value, '');
});

test('Open project after creation starts off for an existing project (FR 29)', () => {
  const { manager, elements } = existingProjectManager();
  const toggle = { checked: true };
  elements.projectTemplateOpenAfterCreateToggle = toggle;
  const launching = {
    ...existingProjectTemplate,
    project_entry: { relative_path: '{{name}}.proj', open_after_create_default: true }
  };
  manager.handleWorkspaceTemplateSelected(launching);

  manager.setExistingProjectMode('existing_project');
  assert.equal(toggle.checked, false, 'existing project');
  toggle.checked = true; // still the user's choice
  assert.equal(manager.existingProjectChoice.mode, 'existing_project');

  manager.setExistingProjectMode('new_project');
  assert.equal(toggle.checked, true, 'a new project returns to the blueprint default');

  manager.handleWorkspaceTemplateSelected({
    ...existingProjectTemplate,
    id: 'quiet-song',
    project_entry: { relative_path: '{{name}}.proj', open_after_create_default: false }
  });
  toggle.checked = false;
  manager.setExistingProjectMode('existing_project');
  manager.setExistingProjectMode('new_project');
  assert.equal(toggle.checked, false, 'a blueprint that does not open stays off');
});

test('a duplicate refused at create returns to Details with the same block', () => {
  const { manager, elements } = existingProjectManager();
  manager.handleWorkspaceTemplateSelected(existingProjectTemplate);
  manager.existingProjectChoice = {
    ...manager.existingProjectChoice,
    mode: 'existing_project',
    selectionToken: 'token',
    folderDisplay: '/p/Night Drive',
    entryName: 'Night Drive.proj',
    review: { state: 'ready', entryName: 'Night Drive.proj', candidates: ['Night Drive.proj'] }
  };
  manager.wizardStep = 4;
  manager.showExistingProjectRefusal({
    error:
      '“Night Drive” already uses this folder. Open that workspace, or choose a different project folder.',
    conflict: { type: 'project_connection' },
    duplicate: { workspace_id: 'ws-night', name: 'Night Drive', slug: 'night-drive' }
  });
  assert.equal(manager.wizardStep, 2);
  assert.equal(elements.workspaceExistingProjectDuplicate.hidden, false);
  assert.match(
    elements.workspaceExistingProjectDuplicateText.textContent,
    /already uses this folder/
  );
  assert.equal(manager.existingProjectChoice.review.duplicate.slug, 'night-drive');
});

test('the Grouped choice names the group the workspace would join (§6.2)', () => {
  const copy = { textContent: '' };
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id =>
        id === 'workspaceGroupDestinationCard'
          ? { hidden: true }
          : id === 'workspaceGroupCompositionGroupedCopy'
            ? copy
            : null
    }
  );
  manager.workspaceGroupDestinationTemplate = () => null;
  const render = home => {
    manager.groupRequirementDraft = {
      policy: 'recommended',
      composition: '',
      projection: { state: 'choice_required', home }
    };
    manager.renderWorkspaceGroupDestinationCard();
    return copy.textContent;
  };
  assert.equal(
    render({ exists: true, name: 'Studio Home' }),
    'Create inside Studio Home, alongside its other projects.'
  );
  assert.equal(
    render({ exists: false, proposed_name: 'Music Production Home' }),
    'Create inside Music Production Home, alongside its other projects.'
  );
  assert.equal(render(null), 'Create inside the blueprint’s group, alongside its other projects.');
});

test('a successful create announces the hierarchy change for pages that stay put', () => {
  const events = [];
  const { manager } = lockedParentManager();
  manager.notifyWorkspacesChanged({ workspaceId: 'ws-new' });
  // The stub window has no dispatchEvent, so nothing is thrown and nothing is
  // sent; with one, the event carries the created id.
  const withWindow = loadSessionManager(async () => ({ ok: true, json: async () => ({}) }), {
    dispatchEvent: event => events.push(event),
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
      }
    }
  });
  withWindow.notifyWorkspacesChanged({ workspaceId: 'ws-new' });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'ori:workspaces-changed');
  assert.equal(events[0].detail.workspaceId, 'ws-new');
});

test('session bootstrap consumes the shared initial workspace tree', async () => {
  resetOnboardingGateForTests(async () => ({
    ok: true,
    json: async () => ({ needs_onboarding: false, completed: true })
  }));
  let directCalls = 0;
  const manager = loadSessionManager(async () => {
    directCalls += 1;
    return { ok: true, json: async () => ({ folders: [] }) };
  });
  manager.onboardingGate = {
    loadOnboardingStatus,
    onboardingGateDecision,
    loadInitialWorkspaceTree: () =>
      loadInitialWorkspaceTree({
        fetchImpl: async () => ({
          ok: true,
          json: async () => ({ folders: [{ id: 'shared-bootstrap' }] })
        })
      })
  };
  manager.updateSessionsEmptyState = () => {};
  manager.renderFolderTree = () => {};
  manager.loadAllFolderNotes = async () => {};
  manager.loadAllWorkspaceTasks = async () => {};
  manager.loadAllWorkspaceScheduledTasks = async () => {};

  await manager.loadFolders({ bootstrap: true });

  assert.equal(directCalls, 0);
  assert.equal(manager.folders[0].id, 'shared-bootstrap');
});

// ----- Blueprint-declared inputs (slice C) -----

// A blueprint that asks for two values and writes them into the project it
// creates. Generic on purpose: Ori knows only what the declaration says.
const inputsTemplate = {
  id: 'plugin:owner:song',
  name: 'Song',
  plugin_owner: { plugin_id: 'owner-plugin', blueprint_id: 'song' },
  project_entry: { relative_path: '{{name}}.proj' },
  project_connection: {
    schema_version: 1,
    supported_modes: ['existing_project', 'new_project'],
    attach_existing: { entry_extensions: ['.proj'] }
  },
  inputs: {
    schema_version: 1,
    title: 'Session settings',
    apply_to: ['{{name}}.proj'],
    fields: [
      {
        id: 'tempo',
        label: 'Tempo',
        type: 'number',
        min: 40,
        max: 240,
        step: 1,
        default: 120,
        unit: 'BPM'
      },
      {
        id: 'time_signature',
        label: 'Time signature',
        type: 'select',
        default: '4 4',
        options: [
          { value: '4 4', label: '4/4' },
          { value: '3 4', label: '3/4' },
          { value: '6 8', label: '6/8' }
        ]
      }
    ]
  }
};

// A minimal element good enough for the card sessions.js builds. Assigning an
// id registers the node, so document.getElementById finds a field the renderer
// just created — the same way a real document would.
function inputsElementFactory(registry, focused) {
  return function create(tag) {
    const node = {
      tagName: tag,
      children: [],
      dataset: {},
      attributes: {},
      value: '',
      textContent: '',
      hidden: false,
      className: '',
      classList: {
        classes: new Set(),
        add(name) {
          this.classes.add(name);
        },
        remove(name) {
          this.classes.delete(name);
        },
        contains(name) {
          return this.classes.has(name);
        },
        toggle(name, on) {
          if (on) this.classes.add(name);
          else this.classes.delete(name);
        }
      },
      appendChild(child) {
        node.children.push(child);
        return child;
      },
      replaceChildren(...children) {
        node.children = children;
      },
      setAttribute(name, value) {
        node.attributes[name] = String(value);
      },
      getAttribute(name) {
        return node.attributes[name] ?? null;
      },
      focus() {
        focused.push(node.id);
      }
    };
    Object.defineProperty(node, 'id', {
      get: () => node.storedID || '',
      set(value) {
        node.storedID = value;
        registry[value] = node;
      }
    });
    return node;
  };
}

function blueprintInputsManager({ windowOverrides = {} } = {}) {
  const focused = [];
  const input = value => ({
    value,
    dataset: {},
    classList: { contains: () => false, add() {}, remove() {} },
    focus() {}
  });
  const elements = {
    folderNameInput: input('Night Drive'),
    folderDescriptionInput: input(''),
    folderDescriptionHelp: { textContent: '' },
    workspaceNameHint: {
      textContent: '',
      hidden: true,
      classList: { contains: () => false, add() {}, remove() {} }
    },
    workspaceProjectChoice: { hidden: true },
    workspaceProjectModeNew: { checked: true },
    workspaceProjectModeExisting: { checked: false },
    workspaceExistingProjectFields: { hidden: true },
    workspaceExistingProjectFolder: { textContent: '' },
    workspaceExistingProjectError: { textContent: '', hidden: true },
    workspaceExistingProjectStatus: { textContent: '', hidden: true },
    workspaceExistingProjectEntryField: { hidden: true },
    workspaceExistingProjectEntrySelect: { value: '', dataset: {}, replaceChildren() {} },
    workspaceExistingProjectDuplicate: { hidden: true },
    workspaceExistingProjectDuplicateText: { textContent: '' },
    workspaceDetailsLiveRegion: { textContent: '' },
    workspaceBlueprintInputs: { hidden: true },
    workspaceBlueprintInputsTitle: { textContent: '' },
    workspaceBlueprintInputsFields: {
      dataset: {},
      children: [],
      replaceChildren(...children) {
        this.children = children;
      }
    },
    addFolderModal: { dataset: {} }
  };
  const manager = loadSessionManager(
    undefined,
    { ...creatorWindowHelpers(), location: { href: '' }, ...windowOverrides },
    {
      getElementById: id => elements[id] || null,
      querySelectorAll: () => [],
      createElement: inputsElementFactory(elements, focused)
    }
  );
  manager.closeWorkspaceAgentSetup = () => {};
  manager.applyTemplateBehavior = () => {};
  manager.updateWizardRecap = () => {};
  manager.refreshTemplateAgentPlan = async () => {};
  manager.refreshWorkspaceReview = () => {};
  manager.beginWorkspaceCreatorContext({ entryPoint: 'workspace_hub_create' });
  return { manager, elements, focused };
}

const inputControl = (elements, id) => elements[`workspaceBlueprintInput-${id}`];
const inputError = (elements, id) => elements[`workspaceBlueprintInput-${id}-error`];
// The manager runs in its own VM realm, so its plain objects are not
// reference-equal to this realm's Object.prototype. Compare the data.
const plain = value => (value === null ? null : JSON.parse(JSON.stringify(value)));

test('blueprintDetailsProfile exposes a blueprint inputs declaration (FR 34)', () => {
  const manager = loadSessionManager();
  const profile = template => manager.blueprintDetailsProfile(template);

  assert.equal(profile(inputsTemplate).inputs.title, 'Session settings');
  assert.equal(profile(inputsTemplate).inputsUnavailable, false);
  assert.equal(profile({ id: 'research-project' }).inputs, null);
  assert.equal(profile({ ...inputsTemplate, blank: true }).inputs, null);
  assert.equal(profile(null).inputs, null);

  // A declaration the server could not understand offers nothing at all.
  const broken = profile({ ...inputsTemplate, inputs_error: 'invalid inputs declaration' });
  assert.equal(broken.inputs, null);
  assert.equal(broken.inputsUnavailable, true);

  // An empty field list is not a card either.
  assert.equal(profile({ ...inputsTemplate, inputs: { title: 'T', fields: [] } }).inputs, null);
});

test('Details asks for a blueprint’s declared inputs, prefilled (FR 42)', () => {
  const { manager, elements } = blueprintInputsManager();

  manager.handleWorkspaceTemplateSelected({ id: 'research-project', name: 'Research' });
  assert.equal(elements.workspaceBlueprintInputs.hidden, true, 'a blueprint that asks nothing');

  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  assert.equal(elements.workspaceBlueprintInputs.hidden, false);
  assert.equal(elements.workspaceBlueprintInputsTitle.textContent, 'Session settings');

  const tempo = inputControl(elements, 'tempo');
  assert.equal(tempo.tagName, 'input');
  assert.equal(tempo.type, 'number');
  assert.equal(tempo.value, '120', 'the declared default is prefilled');
  assert.equal(tempo.min, '40');
  assert.equal(tempo.max, '240');
  assert.equal(tempo.step, '1');
  assert.equal(elements['workspaceBlueprintInput-tempo-hint'].textContent, '40–240');

  const signature = inputControl(elements, 'time_signature');
  assert.equal(signature.tagName, 'select');
  assert.equal(signature.value, '4 4');
  assert.deepEqual(plain(signature.children.map(option => [option.value, option.textContent])), [
    ['4 4', '4/4'],
    ['3 4', '3/4'],
    ['6 8', '6/8']
  ]);

  // Switching blueprints starts again from the new one's declaration.
  manager.handleWorkspaceTemplateSelected(null);
  assert.equal(elements.workspaceBlueprintInputs.hidden, true, 'Blank');
  assert.deepEqual(plain(manager.blueprintInputsDraft.values), {});
});

test('a blueprint whose declaration is unusable shows no card and sends nothing', () => {
  const { manager, elements } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected({
    ...inputsTemplate,
    inputs_error: 'invalid inputs declaration: number field "tempo" needs min, max, and step'
  });
  assert.equal(elements.workspaceBlueprintInputs.hidden, true);
  assert.equal(manager.blueprintInputsPayload(), null);
  assert.equal(manager.blueprintInputsProblem(), '');
});

test('the chosen values live in one draft, never read back out of the DOM (FR 43)', () => {
  const { manager, elements } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);

  manager.setBlueprintInputValue('tempo', '96');
  manager.setBlueprintInputValue('time_signature', '3 4');
  assert.deepEqual(plain(manager.blueprintInputsDraft.values), {
    tempo: '96',
    time_signature: '3 4'
  });
  assert.deepEqual(plain(manager.blueprintInputsPayload()), { tempo: 96, time_signature: '3 4' });

  // A control the user never touched cannot smuggle a value past the draft.
  inputControl(elements, 'tempo').value = '900';
  assert.deepEqual(plain(manager.blueprintInputsPayload()), { tempo: 96, time_signature: '3 4' });
});

test('Home defaults that change a field drop the placement review, like an edit does', () => {
  const { manager } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  const calls = [];
  manager.invalidateGroupRequirementReview = () => calls.push('invalidate');
  manager.refreshWorkspaceReview = () => calls.push('review');
  const studio = { values: { tempo: '96' }, note: 'From your studio defaults' };

  manager.applyHomeInputDefaults(studio);
  assert.deepEqual(calls, ['invalidate', 'review']);
  // The same defaults again change nothing, so nothing is dropped.
  manager.applyHomeInputDefaults(studio);
  assert.deepEqual(calls, ['invalidate', 'review']);
  // The destination lost its defaults: the field goes back, which is a change.
  manager.applyHomeInputDefaults(null);
  assert.deepEqual(calls, ['invalidate', 'review', 'invalidate', 'review']);
  // A field the person set is left alone, so there is nothing to drop.
  manager.setBlueprintInputValue('tempo', '140');
  calls.length = 0;
  manager.applyHomeInputDefaults(studio);
  assert.deepEqual(calls, []);
});

test('the destination Home’s own defaults prefill untouched fields and say where they came from', () => {
  const { manager, elements } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  const hint = id => elements[`workspaceBlueprintInput-${id}-hint`];
  assert.equal(hint('time_signature').hidden, true, 'a select has no hint of its own');

  manager.applyHomeInputDefaults({
    values: { tempo: '96', time_signature: '3 4' },
    note: 'From your studio defaults'
  });
  assert.equal(inputControl(elements, 'tempo').value, '96');
  assert.equal(inputControl(elements, 'time_signature').value, '3 4');
  assert.equal(hint('tempo').textContent, '40–240 · From your studio defaults');
  assert.equal(hint('time_signature').textContent, 'From your studio defaults');
  assert.equal(hint('time_signature').hidden, false);
  assert.deepEqual(plain(manager.blueprintInputsPayload()), { tempo: 96, time_signature: '3 4' });

  // The person can still change a field; the note then leaves that field only.
  manager.setBlueprintInputValue('tempo', '140');
  assert.equal(hint('tempo').textContent, '40–240');
  assert.equal(hint('time_signature').textContent, 'From your studio defaults');

  // A later plan never replaces what the person typed.
  manager.applyHomeInputDefaults({
    values: { tempo: '100', time_signature: '6 8' },
    note: 'From your studio defaults'
  });
  assert.equal(manager.blueprintInputsDraft.values.tempo, '140');
  assert.equal(manager.blueprintInputsDraft.values.time_signature, '6 8');
});

test('without Home defaults the blueprint’s own defaults stay, and come back when the destination changes', () => {
  const { manager, elements } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  const hint = id => elements[`workspaceBlueprintInput-${id}-hint`];

  manager.applyHomeInputDefaults(null);
  assert.deepEqual(plain(manager.blueprintInputsDraft.values), {
    tempo: '120',
    time_signature: '4 4'
  });
  assert.equal(hint('tempo').textContent, '40–240');

  // Only one part was set on the Home: the other keeps the blueprint's value.
  manager.applyHomeInputDefaults({ values: { tempo: '92' }, note: 'From your studio defaults' });
  assert.deepEqual(plain(manager.blueprintInputsDraft.values), {
    tempo: '92',
    time_signature: '4 4'
  });
  assert.equal(hint('time_signature').hidden, true);

  // A value the blueprint would refuse is ignored rather than shown as an error.
  manager.applyHomeInputDefaults({
    values: { tempo: '900', time_signature: '13 8' },
    note: 'From your studio defaults'
  });
  assert.deepEqual(plain(manager.blueprintInputsDraft.values), {
    tempo: '120',
    time_signature: '4 4'
  });
  assert.ok(
    Object.values(plain(manager.blueprintInputsDraft.errors)).every(message => !message),
    'no field is left with an error'
  );
  assert.equal(hint('tempo').textContent, '40–240');

  // The destination no longer has defaults: untouched fields go back.
  manager.applyHomeInputDefaults({ values: { tempo: '92' }, note: 'From your studio defaults' });
  manager.applyHomeInputDefaults(null);
  assert.deepEqual(plain(manager.blueprintInputsDraft.values), {
    tempo: '120',
    time_signature: '4 4'
  });
  assert.equal(manager.blueprintInputsDraft.homeDefaultsNote, '');

  // A new blueprint selection starts clean.
  manager.applyHomeInputDefaults({ values: { tempo: '92' }, note: 'From your studio defaults' });
  manager.handleWorkspaceTemplateSelected({ ...inputsTemplate, id: 'other-blueprint' });
  assert.equal(manager.blueprintInputsDraft.values.tempo, '120');
  assert.deepEqual(plain(manager.blueprintInputsDraft.homeDefaults), {});
});

test('an out-of-range value blocks leaving Details and says so on the field (FR 43)', () => {
  const { manager, elements, focused } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  manager.wizardStep = 2;

  manager.setBlueprintInputValue('tempo', '900');
  assert.equal(inputError(elements, 'tempo').hidden, false);
  assert.equal(
    inputError(elements, 'tempo').textContent,
    'Tempo must be between 40 and 240.',
    'the message names the field and its range'
  );

  manager.goToWizardStep(3);
  assert.equal(manager.wizardStep, 2, 'Details keeps the step');
  assert.equal(
    elements.workspaceDetailsLiveRegion.textContent,
    'Tempo must be between 40 and 240.',
    'announced once through the region outside the wizard steps'
  );
  assert.equal(focused.at(-1), 'workspaceBlueprintInput-tempo');

  // Off-step and empty are refused too, and a good value clears the block.
  manager.setBlueprintInputValue('tempo', '96.5');
  assert.equal(inputError(elements, 'tempo').textContent, 'Tempo must change in steps of 1.');
  manager.setBlueprintInputValue('tempo', '');
  assert.equal(inputError(elements, 'tempo').textContent, 'Tempo is required.');
  manager.setBlueprintInputValue('tempo', '96');
  assert.equal(inputError(elements, 'tempo').hidden, true);
  assert.equal(manager.blueprintInputsProblem(), '');
});

test('the card is hidden and nothing is sent for an existing project (FR 38)', () => {
  const { manager, elements } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  manager.setBlueprintInputValue('tempo', '96');
  assert.equal(elements.workspaceBlueprintInputs.hidden, false);

  manager.setExistingProjectMode('existing_project');
  assert.equal(elements.workspaceBlueprintInputs.hidden, true);
  assert.equal(manager.blueprintInputsPayload(), null);
  assert.equal(manager.blueprintInputsProblem(), '', 'a hidden card cannot block Details');

  manager.setExistingProjectMode('new_project');
  assert.equal(elements.workspaceBlueprintInputs.hidden, false);
  assert.deepEqual(plain(manager.blueprintInputsPayload()), { tempo: 96, time_signature: '4 4' });
});

test('a group and an import never ask for blueprint inputs (FR 38)', () => {
  const group = blueprintInputsManager();
  group.manager.handleWorkspaceTemplateSelected(inputsTemplate);
  group.manager.switchWorkspaceCreatorKind('group');
  assert.equal(group.manager.blueprintInputsAvailable(), false);
  assert.equal(group.manager.blueprintInputsPayload(), null);

  const importing = blueprintInputsManager();
  importing.manager.handleWorkspaceTemplateSelected(inputsTemplate);
  importing.manager.importModeEnabled = true;
  importing.manager.renderBlueprintInputs();
  assert.equal(importing.elements.workspaceBlueprintInputs.hidden, true);
  assert.equal(importing.manager.blueprintInputsPayload(), null);
});

test('Review lists each input with an Edit link back to Details (FR 44)', () => {
  const { manager } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  manager.setBlueprintInputValue('tempo', '96');
  manager.setBlueprintInputValue('time_signature', '3 4');

  const receipt = manager.renderBlueprintInputsReceipt();
  assert.match(receipt, /Session settings/);
  assert.match(receipt, /Tempo: 96 BPM/, 'the number carries its declared unit');
  assert.match(receipt, /Time signature: 3\/4/, 'the option shows its own label');
  assert.match(receipt, /data-wizard-edit-step="2"/);

  manager.setExistingProjectMode('existing_project');
  assert.equal(
    manager.renderBlueprintInputsReceipt(),
    '',
    'nothing to state for an existing project'
  );
});

test('changing an input invalidates a placement review already obtained (FR 45)', () => {
  const { manager } = blueprintInputsManager();
  manager.handleWorkspaceTemplateSelected(inputsTemplate);
  let invalidated = 0;
  manager.invalidateGroupRequirementReview = () => {
    invalidated += 1;
  };
  manager.setBlueprintInputValue('tempo', '96');
  assert.equal(
    invalidated,
    1,
    'like editing the name, the receipt no longer describes this create'
  );
});

test('the create request carries blueprint_inputs only for a new project', async () => {
  const withInputs = manager => {
    manager.workspaceTemplate = inputsTemplate;
    manager.resetBlueprintInputsDraft(inputsTemplate);
    manager.blueprintInputsDraft.values.tempo = '96';
    manager.blueprintInputsDraft.values.time_signature = '3 4';
  };
  const created = await runDetailsCreate({ configure: withInputs });
  assert.deepEqual(JSON.parse(JSON.stringify(created.blueprint_inputs)), {
    tempo: 96,
    time_signature: '3 4'
  });

  const attached = await runDetailsCreate({
    configure: manager => {
      withInputs(manager);
      manager.existingProjectChoice = {
        mode: 'existing_project',
        selectionToken: 'picker-token-1',
        folderDisplay: '/Users/me/Music/Night Drive',
        entryName: 'Night Drive.proj',
        review: { state: 'ready', entryName: 'Night Drive.proj', candidates: ['Night Drive.proj'] },
        generation: 1
      };
    }
  });
  assert.equal('blueprint_inputs' in attached, false);

  const plain = await runDetailsCreate({});
  assert.equal('blueprint_inputs' in plain, false, 'a blueprint that asks nothing sends nothing');
});

// A wizard state that exercises every field Create assembles, so the payload
// the build session records and the payload Create posts can be compared.
function loadPayloadFixtureManager(requests) {
  const elements = new Map([
    [
      'folderNameInput',
      { value: '  Field Notes  ', focus() {}, classList: { add() {}, remove() {} } }
    ],
    ['folderDescriptionInput', { value: ' Drafts the Monday newsletter ' }],
    ['folderParentSelect', { value: 'group-7' }],
    ['folderPresetSelect', { value: 'research' }],
    ['addFolderModal', { dataset: {} }],
    ['createFolderBtn', { textContent: 'Create workspace', disabled: false }],
    ['folderImportToggle', { checked: false }]
  ]);
  const document = {
    addEventListener() {},
    getElementById: id => elements.get(id) || null,
    querySelector: selector =>
      selector === '#addFolderModal .folder-color-btn.active'
        ? { dataset: { color: '#22c55e' } }
        : null
  };
  const window = {
    location: { href: '' },
    ProjectTemplateCard: {
      recheckSelection: async () => ({ state: 'ready' }),
      getPayloadFields: () => ({ template_id: 'content-production' }),
      getSelectedTemplate: () => ({ id: 'content-production' }),
      shouldOpenAfterCreate: () => false,
      reset() {}
    },
    WorkspaceTagsCard: { getPayloadFields: () => ({ tags: ['writing'] }), reset() {} },
    OriTagInput: { clearTagPoolCache() {} }
  };
  vm.runInNewContext(
    source,
    {
      window,
      document,
      bootstrap: { Modal: { getInstance: () => ({ hide() {} }) } },
      fetch: async (url, options) => {
        requests.push({ url, body: JSON.parse(options.body) });
        return {
          ok: true,
          status: 201,
          json: async () => ({ folder: { id: 'ws-1', folder_slug: 'field-notes' } })
        };
      },
      console,
      crypto: { randomUUID: () => 'payload-fixture' }
    },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  manager.workspaceCreatorContext = {
    generation: 1,
    mode: 'ordinary',
    kind: 'workspace',
    folderOfferId: 'offer-9'
  };
  manager.getWorkspaceBootstrapFromModal = () => ({
    hasAny: true,
    description: 'Drafts the Monday newsletter',
    goal: 'Drafts the Monday newsletter',
    systems: 'Mail',
    context: 'research notes'
  });
  manager.existingProjectPayload = () => ({ mode: 'existing_project', selection_token: 't-1' });
  manager.blueprintInputsPayload = () => ({ cadence: 'weekly' });
  manager.teamView = () => ({
    canContinueFromTeam: true,
    payload: {
      create_template_agents: true,
      template_agent_overrides: [{ index: 0, name: 'Editor' }],
      template_agent_review: {
        version: 1,
        plan_revision: 'rev-1',
        expectations: [{ index: 0, action: 'create' }]
      },
      team_intent: { version: 1, mode: 'staffed', plan_revision: 'rev-1' },
      role_staffing: [{ role_id: 'lead', mode: 'assign', name: 'Luna' }],
      existing_agent_names: ['Luna'],
      entry_agent_name: 'Luna'
    }
  });
  manager.clearWorkspaceCreateError = () => {};
  manager.showToast = () => {};
  manager.resetAddWorkspaceModalForm = () => {};
  return manager;
}

const expectedFixturePayload = {
  name: 'Field Notes',
  description: 'Drafts the Monday newsletter',
  parent_id: 'group-7',
  color: '#22c55e',
  workspace_bootstrap: {
    goal: 'Drafts the Monday newsletter',
    systems: 'Mail',
    context: 'research notes'
  },
  mission: 'Drafts the Monday newsletter',
  workspace_preset: 'research',
  entry_point: 'folder_digest',
  folder_offer_id: 'offer-9',
  template_id: 'content-production',
  project_connection: { mode: 'existing_project', selection_token: 't-1' },
  blueprint_inputs: { cadence: 'weekly' },
  create_template_agents: true,
  template_agent_overrides: [{ index: 0, name: 'Editor' }],
  template_agent_review: {
    version: 1,
    plan_revision: 'rev-1',
    expectations: [{ index: 0, action: 'create' }]
  },
  team_intent: { version: 1, mode: 'staffed', plan_revision: 'rev-1' },
  role_staffing: [{ role_id: 'lead', mode: 'assign', name: 'Luna' }],
  existing_agent_names: ['Luna'],
  entry_agent_name: 'Luna',
  tags: ['writing']
};

test('Create posts the fixture wizard state as the expected workspace request', async () => {
  const requests = [];
  const manager = loadPayloadFixtureManager(requests);
  await manager.createFolder();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/workspaces');
  assert.deepEqual(requests[0].body, expectedFixturePayload);
});

test('recommendation-only ordinary review carries the exact build version without an attached source', () => {
  const requests = [];
  const manager = loadPayloadFixtureManager(requests);
  manager.workspaceCreatorContext.buildSession = { id: 'build-roster' };
  manager.workspaceBuild = { session: { id: 'build-roster', version: 17, status: 'open' } };
  const role = { role_id: 'lead', mode: 'assign', name: 'Luna', recommendation: 'c_luna' };
  manager.teamView = () => ({ canContinueFromTeam: true, payload: { role_staffing: [role] } });
  let payload = manager.collectCreatePayload().payload;
  assert.equal(payload.build_session_id, 'build-roster');
  assert.equal(payload.build_review_version, 17);
  assert.equal(payload.role_staffing[0].recommendation, 'c_luna');
  delete role.recommendation;
  payload = manager.collectCreatePayload().payload;
  assert.equal(
    payload.build_review_version,
    undefined,
    'manual legacy request keeps its own contract'
  );
  assert.equal(requests.length, 0);
});

// ----- Build with your assistant: applying the assistant's work -----

class BuildNode {
  constructor(tag, id = '') {
    this.tagName = String(tag).toUpperCase();
    this.id = id;
    this.children = [];
    this.parentNode = null;
    this.dataset = {};
    this.value = '';
    this.events = [];
    this.classes = new Set();
    this.textContent = '';
    this.classList = {
      add: name => this.classes.add(name),
      remove: name => this.classes.delete(name),
      contains: name => this.classes.has(name)
    };
  }
  set className(value) {
    this.classes = new Set(String(value).split(/\s+/).filter(Boolean));
  }
  get className() {
    return [...this.classes].join(' ');
  }
  appendChild(child) {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
  dispatchEvent(event) {
    this.events.push(event.type);
    this.onEvent?.(event);
    return true;
  }
  closest() {
    return null;
  }
  querySelectorAll(selector) {
    const key = selector.match(/data-build-chosen="([^"]+)"/)?.[1];
    return this.children.filter(child => key && child.dataset.buildChosen === key);
  }
  click() {
    this.onClick?.();
  }
}

function loadBuildWizard(timers = { setTimeout, clearTimeout }) {
  const nodes = new Map();
  const add = (tag, id) => {
    const node = new BuildNode(tag, id);
    nodes.set(id, node);
    return node;
  };
  const nameInput = add('input', 'folderNameInput');
  const nameLabel = add('label', 'folderNameLabel');
  add('textarea', 'folderDescriptionInput');
  add('label', 'folderDescriptionLabel');
  const parentSelect = add('select', 'folderParentSelect');
  parentSelect.options = [{ value: '' }, { value: 'group-7' }];
  add('label', 'folderParentLabel');
  let selected = { blank: true, id: '' };
  const card = new BuildNode('button');
  card.onClick = () => {
    selected = { id: 'content-production', name: 'Content Production' };
  };
  const allTags = () =>
    [...nodes.values()].flatMap(node => node.children).filter(child => child.dataset.buildChosen);
  const document = {
    addEventListener() {},
    getElementById: id => nodes.get(id) || null,
    createElement: tag => new BuildNode(tag),
    querySelector: selector =>
      selector.includes('content-production') && !selector.includes('$=') ? card : null,
    querySelectorAll: selector => {
      const key = selector.match(/data-build-chosen="([^"]+)"/)?.[1];
      if (key) return allTags().filter(tag => tag.dataset.buildChosen === key);
      return [];
    }
  };
  const window = {
    ProjectTemplateCard: { getSelectedTemplate: () => selected }
  };
  class Event {
    constructor(type) {
      this.type = type;
    }
  }
  vm.runInNewContext(
    source,
    { window, document, Event, URLSearchParams, ...timers, console, fetch: async () => ({}) },
    { filename: 'sessions.js' }
  );
  const manager = window.sessionManager;
  const calls = [];
  manager.invalidateGroupRequirementReview = () => calls.push('invalidate');
  manager.updateBehaviorHint = () => {};
  manager.refreshWorkspaceReview = () => calls.push('review');
  manager.workspaceBuild = {
    assistant: { display_name: 'Luna' },
    chosen: new Map(),
    chosenRoles: new Set()
  };
  return { manager, window, document, nodes, nameInput, nameLabel, parentSelect, allTags, calls };
}

test('an assistant patch fills the form through its setters and tags each field', async () => {
  const { manager, nodes, nameInput, nameLabel, parentSelect, allTags } = loadBuildWizard();
  const applied = await manager.applyBuildPatchToWizard(
    {
      template_id: 'content-production',
      name: 'Newsletter Desk',
      description: 'Drafts the Monday newsletter',
      parent_id: 'group-7'
    },
    'Luna',
    { animate: false }
  );
  assert.deepEqual([...applied], ['blueprint', 'name', 'description', 'parent']);
  assert.equal(nameInput.value, 'Newsletter Desk');
  assert.deepEqual(nameInput.events, ['input'], 'the name travels through its own input handler');
  assert.equal(nodes.get('folderDescriptionInput').value, 'Drafts the Monday newsletter');
  assert.equal(parentSelect.value, 'group-7');
  assert.deepEqual(parentSelect.events, ['change']);
  assert.equal(nameInput.dataset.chosenBy, 'Luna');
  const nameTag = nameLabel.children.find(child => child.dataset.buildChosen === 'name');
  assert.equal(nameTag.textContent, 'Chosen by Luna');
  assert.deepEqual(
    allTags()
      .map(tag => tag.dataset.buildChosen)
      .sort(),
    ['description', 'name', 'parent']
  );
});

test('an assistant goal fills the Goal field, is tagged, and stops mirroring there', async () => {
  const { manager, nodes, allTags } = loadBuildWizard();
  const goalInput = new BuildNode('textarea', 'folderGoalInput');
  const goalLabel = new BuildNode('label', 'folderGoalLabel');
  nodes.set('folderGoalInput', goalInput);
  nodes.set('folderGoalLabel', goalLabel);
  const applied = await manager.applyBuildPatchToWizard(
    {
      template_id: 'content-production',
      description: 'Drafts the Monday newsletter',
      mission: 'Keep the issues of acme/widgets triaged.'
    },
    'Luna',
    { animate: false }
  );
  assert.deepEqual([...applied], ['blueprint', 'description', 'goal']);
  assert.equal(goalInput.value, 'Keep the issues of acme/widgets triaged.');
  assert.equal(goalInput.dataset.goalEdited, '1');
  assert.ok(goalLabel.children.find(child => child.dataset.buildChosen === 'goal'));
  // The field keeps the assistant's goal when the description changes later.
  nodes.get('folderDescriptionInput').value = 'Something else';
  manager.syncWorkspaceGoalMirror();
  assert.equal(goalInput.value, 'Keep the issues of acme/widgets triaged.');
  assert.ok(allTags().some(tag => tag.dataset.buildChosen === 'goal'));
});

test('a draft goal equal to the mirror stays a mirror, untagged', async () => {
  const { manager, nodes } = loadBuildWizard();
  const goalInput = new BuildNode('textarea', 'folderGoalInput');
  nodes.set('folderGoalInput', goalInput);
  nodes.set('folderGoalLabel', new BuildNode('label', 'folderGoalLabel'));
  nodes.get('folderDescriptionInput').value = 'Drafts the Monday newsletter';
  const applied = await manager.applyBuildPatchToWizard(
    { mission: 'Drafts the Monday newsletter' },
    'Luna',
    { animate: false }
  );
  assert.deepEqual([...applied], []);
  assert.equal(goalInput.value, 'Drafts the Monday newsletter');
  assert.equal(goalInput.dataset.goalEdited, undefined);
  // It keeps following the description.
  nodes.get('folderDescriptionInput').value = 'A new description';
  manager.syncWorkspaceGoalMirror();
  assert.equal(goalInput.value, 'A new description');
});

test('Review states what Create does with an attached link, by blueprint', () => {
  const { manager } = loadBuildWizard();
  const repo = {
    status: 'open',
    link: {
      observation: {
        kind: 'github_repo',
        title: 'acme/widgets',
        host: 'github.com',
        url: 'https://github.com/acme/widgets',
        repo: { full_name: 'acme/widgets' }
      }
    }
  };
  const bound = manager.buildLinkReceiptView(repo, { id: 'github-ops' });
  assert.equal(bound.binds, true);
  assert.equal(bound.kind, 'GitHub repository');
  assert.match(bound.note, /bind this workspace to acme\/widgets/);
  // A namespaced id names the same blueprint.
  assert.equal(manager.buildLinkReceiptView(repo, { id: 'starter:github-ops' }).binds, true);
  // On a Code Project the repository is a source, never a binding.
  const source = manager.buildLinkReceiptView(repo, { id: 'code-project' });
  assert.equal(source.binds, false);
  assert.match(source.note, /Sources note/);
  const page = manager.buildLinkReceiptView(
    {
      status: 'open',
      link: {
        observation: {
          kind: 'document',
          host: 'arxiv.org',
          title: 'attention.pdf',
          url: 'https://arxiv.org/pdf/1706.03762.pdf'
        }
      }
    },
    { id: 'research-project' }
  );
  assert.equal(page.kind, 'Document');
  assert.equal(page.name, 'attention.pdf');
  assert.match(page.note, /Nothing behind the link has been read/);
  assert.equal(manager.buildLinkReceiptView({ status: 'open' }, null), null);
  assert.equal(manager.buildLinkReceiptView({ ...repo, status: 'created' }, null), null);
  // The card renders the title, the URL and the note as text.
  manager.workspaceBuild.session = {
    ...repo,
    link: {
      observation: { ...repo.link.observation, title: '<img src=x onerror=alert(1)>' }
    }
  };
  const html = manager.renderBuildLinkReceipt({ id: 'github-ops' });
  assert.match(html, /data-build-link-receipt/);
  assert.doesNotMatch(html, /<img/);
});

test('a parent the user cannot choose is left alone', async () => {
  const { manager, parentSelect } = loadBuildWizard();
  const applied = await manager.applyBuildPatchToWizard(
    { parent_id: 'someone-elses-group' },
    'Luna',
    { animate: false }
  );
  assert.deepEqual([...applied], []);
  assert.equal(parentSelect.value, '');
});

test('the user’s first edit removes the tag; the assistant’s own edits do not', async () => {
  const { manager, nameInput, nameLabel } = loadBuildWizard();
  await manager.applyBuildPatchToWizard({ name: 'Newsletter Desk' }, 'Luna', { animate: false });
  const tagFor = () => nameLabel.children.find(child => child.dataset.buildChosen === 'name');
  assert.ok(tagFor());

  manager.workspaceBuildApplyDepth = 1;
  manager.noteWorkspaceBuildUserEdit({ target: nameInput });
  assert.ok(tagFor(), 'an edit made while applying is the assistant’s');
  manager.workspaceBuildApplyDepth = 0;

  manager.noteWorkspaceBuildUserEdit({ target: nameInput });
  assert.equal(tagFor(), undefined);
  assert.equal('chosenBy' in nameInput.dataset, false);
  assert.equal(manager.workspaceBuild.chosen.has('name'), false);
});

test('“create it” explains closed gates and otherwise opens review without manufacturing final consent', async () => {
  const { manager, nodes } = loadBuildWizard();
  const lines = [];
  manager.workspaceBuild.session = { id: 'b-1', version: 3, status: 'open' };
  manager.workspaceBuildPane = () => ({
    COPY: { gateFailurePrefix: 'Not yet — ' },
    showLine: text => lines.push(text)
  });
  let created = 0;
  manager.createFolder = async () => {
    created += 1;
  };
  manager.blueprintSelectionBlocked = () => false;
  manager.workspaceIdentityProblem = () => 'Workspace name is required';
  await manager.createFromWorkspaceBuild();
  assert.deepEqual(lines, ['Not yet — Workspace name is required']);
  assert.equal(created, 0);

  manager.workspaceIdentityProblem = () => '';
  manager.existingProjectProblem = () => '';
  manager.blueprintInputsAvailable = () => false;
  manager.usesTeamRosterCreator = () => false;
  manager.groupRequirementBlocked = () => false;
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.creatorWizardSteps = () => [1, 2, 3, 4];
  manager.wizardStep = 4;
  nodes.set('workspaceCreationReviewPanel', new BuildNode('div', 'workspaceCreationReviewPanel'));
  manager.workspaceCreatorContext = { mode: 'ordinary', generation: 1 };
  manager.teamView = () => ({ isBlank: true });
  manager.isGroupCreator = () => false;
  let reviews = 0,
    collapses = 0;
  manager.syncOrdinaryCreationReview = async () => {
    reviews++;
  };
  manager.collapseWorkspaceBuild = () => {
    collapses++;
    manager.workspaceBuild.collapsed = true;
  };
  await manager.createFromWorkspaceBuild();
  assert.equal(created, 0, 'a model proposal is not a final gesture');
  assert.equal(reviews, 1);
  assert.equal(collapses, 1);
});

function deferredBlueprintPicker(ids = []) {
  const timers = [];
  const f = loadBuildWizard({
    setTimeout: callback => {
      timers.push(callback);
      return timers.length;
    },
    clearTimeout() {}
  });
  let selected = { blank: true, id: '' };
  let clicks = 0;
  const cards = ids.map(id => ({
    dataset: { templateId: id },
    click() {
      clicks++;
      selected = { id };
    }
  }));
  f.document.querySelectorAll = selector => {
    assert.equal(selector, '.workspace-template-card, .workspace-template-row');
    return cards;
  };
  f.window.ProjectTemplateCard.getSelectedTemplate = () => selected;
  f.manager.workspaceCreatorContext = { mode: 'ordinary', generation: 1 };
  f.manager.refreshWizardChrome = () => {};
  f.manager.showWorkspaceCreateError = () => {};
  return {
    ...f,
    cards,
    timers,
    clicks: () => clicks,
    drain() {
      while (timers.length) timers.shift()();
    }
  };
}

test('a missing hostile deep-link identifier cannot become Blank or a CSS selector', () => {
  const f = deferredBlueprintPicker();
  f.manager.preselectBlueprintCard('missing"] .not-a-selector');
  assert.match(f.manager.blueprintRequestProblem(), /Checking/);
  f.drain();
  assert.equal(f.manager.workspaceCreatorContext.blueprintRequest.state, 'missing');
  assert.match(f.manager.blueprintRequestProblem(), /not create a Blank substitute/);
  assert.equal(f.clicks(), 0);
});

test('late blueprint selection cannot redirect a replacement editor', () => {
  const f = deferredBlueprintPicker();
  f.manager.preselectBlueprintCard('research-project');
  f.cards.push({
    dataset: { templateId: 'research-project' },
    click() {
      throw new Error('Old timer selected a new editor');
    }
  });
  f.manager.workspaceCreatorContext = { mode: 'ordinary', generation: 2 };
  f.drain();
  assert.equal(f.manager.workspaceCreatorContext.blueprintRequest, undefined);
});

test('bare plugin deep links require one exact source; qualified links select only that source', () => {
  const f = deferredBlueprintPicker(['plugin:first:project', 'plugin:second:project']);
  f.manager.preselectBlueprintCard('project');
  assert.equal(f.manager.workspaceCreatorContext.blueprintRequest.state, 'ambiguous');
  assert.equal(f.clicks(), 0);
  f.manager.preselectBlueprintCard('plugin:second:project');
  assert.equal(f.manager.workspaceCreatorContext.blueprintRequest.state, 'selected');
  assert.equal(f.clicks(), 1);
});

test('a retired conversational draft opens no review and cannot fall back to ordinary creation', async () => {
  const { manager } = loadBuildWizard();
  manager.workspaceBuild.session = {
    id: 'b-1',
    version: 3,
    status: 'open',
    draft: { template_id: 'file-janitor' },
    folder: { observation: { folder: 'Inbox' } }
  };
  manager.workspaceBuildPane = () => ({ COPY: {} });
  let reviews = 0,
    creates = 0;
  manager.reviewWorkspaceBuildPreparation = async () => {
    reviews++;
  };
  manager.createFolder = async () => {
    creates++;
  };
  await manager.createFromWorkspaceBuild();
  assert.equal(reviews, 0);
  assert.equal(creates, 0);
});

test('draft edits invalidate a displayed permission review but cannot overwrite accepted authority', () => {
  const { manager } = loadBuildWizard();
  manager.workspaceCreatorContext = { buildRevision: 1 };
  manager.workspaceBuild.janitorReview = { review_revision: 'old' };
  manager.noteWorkspaceBuildIntent();
  assert.equal(manager.workspaceBuild.janitorReview, null);
  manager.workspaceBuild.acceptedPreparation = true;
  manager.workspaceBuild.janitorReview = { review_revision: 'accepted' };
  manager.noteWorkspaceBuildIntent();
  assert.equal(manager.workspaceBuild.janitorReview.review_revision, 'accepted');
  assert.equal(
    manager.workspaceBuildCanApply(manager.workspaceBuild, manager.workspaceBuildRevision()),
    false
  );
});

test('opening a new build records late defaults as synchronization, not human team ownership', async () => {
  for (const { edited, fresh, revision } of [
    { edited: false, fresh: false, revision: 0 },
    { edited: true, fresh: false, revision: 1 },
    { edited: false, fresh: true, revision: 9 },
    { edited: true, fresh: true, revision: 10 }
  ]) {
    const { manager } = loadBuildWizard();
    manager.workspaceCreatorContext = { buildRevision: revision };
    const build = manager.workspaceBuild;
    build.context = { entryPoint: 'home_cockpit_create' };
    build.editedFields = new Set(edited ? ['name'] : []);
    manager.workspaceBuildPane = () => ({});
    manager.setWorkspaceBuildBusy = () => {};
    manager.workspaceBuildTransport = {
      create: async () => ({ ok: true, body: { session: { id: 'fresh', version: 1 } } })
    };
    manager.applyWorkspaceBuildSession = async () => {};
    const scheduled = [];
    manager.scheduleWorkspaceBuildDraft = options => scheduled.push(options);
    await manager.openWorkspaceBuildSession({ fresh });
    assert.equal(scheduled.at(-1).user, edited || (!fresh && Boolean(revision)));
  }
});

function permissionReviewFixture() {
  const timers = new Map();
  let timerID = 0;
  const fixture = loadBuildWizard({
    setTimeout: fn => {
      timers.set(++timerID, fn);
      return timerID;
    },
    clearTimeout: id => timers.delete(id)
  });
  const { manager } = fixture;
  const payload = { blank: true, name: 'Reviewed inbox', role_staffing: [] };
  const build = manager.workspaceBuild;
  build.session = {
    id: 'build-review',
    placement_source: { offer_id: 'reviewed' },
    version: 7,
    status: 'open',
    draft: { ...payload },
    folder: { observation: { id: 'folder-1' } }
  };
  manager.workspaceCreatorContext = { buildRevision: 0 };
  manager.collectCreatePayload = () => ({ payload });
  manager.workspaceBuildGateProblem = () => (payload.name ? '' : 'Workspace name is required');
  manager.workspaceBuildPane = () => ({ setBusy() {} });
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.scheduleWorkspaceBuildDraft = () => {
    throw new Error('preview must not fabricate an edit');
  };
  manager.syncWorkspaceBuildPresentation = () => manager.scheduleWorkspaceBuildPreparationReview();
  const requests = [];
  let confirms = 0;
  const review = (monitoring = false) => ({
    state: 'review',
    version: build.session.version,
    review_revision: 'a'.repeat(64),
    monitoring,
    workspace: { name: payload.name },
    team: [],
    folder: { name: 'Inbox', path: '/synthetic/inbox' },
    terms: {}
  });
  manager.workspaceBuildTransport = {
    // Exercise the shared review/confirmation race guards through manager placement.
    managerReview: (...args) => manager.workspaceBuildTransport.janitorReview(...args),
    managerConfirm: (...args) => manager.workspaceBuildTransport.janitorPrepare(...args),
    janitorReview: async (_id, body) => {
      requests.push(body);
      return { ok: true, body: { review: review(body.monitoring) } };
    },
    janitorPrepare: async () => {
      confirms++;
      throw new Error('unrequested confirmation');
    }
  };
  return {
    ...fixture,
    build,
    payload,
    timers,
    requests,
    review,
    confirms: () => confirms,
    tick: async () => {
      const pending = [...timers.values()];
      timers.clear();
      pending.forEach(fn => fn());
      await new Promise(setImmediate);
    }
  };
}

test('automatic permissions coalesce edits, preserve monitoring, and never confirm or mark a user edit', async () => {
  const f = permissionReviewFixture();
  const { manager, build, payload, timers, requests } = f;
  manager.syncWorkspaceBuildPresentation();
  const timer = [...timers.keys()][0];
  manager.syncWorkspaceBuildPresentation();
  assert.deepEqual([...timers.keys()], [timer], 'identical renders do not reset the debounce');
  payload.name = 'Edited once';
  manager.syncWorkspaceBuildPresentation();
  payload.name = 'Edited twice';
  manager.syncWorkspaceBuildPresentation();
  assert.equal(timers.size, 1);
  await f.tick();
  assert.equal(requests.length, 1);
  assert.equal(build.janitorReview.workspace.name, payload.name);
  assert.equal(manager.workspaceBuildPreparationCurrent(), true);
  manager.syncWorkspaceBuildPresentation();
  assert.equal(timers.size, 0);
  await manager.reviewWorkspaceBuildPreparation({ monitoring: true });
  payload.name = 'Kept monitoring';
  manager.noteWorkspaceBuildIntent();
  manager.syncWorkspaceBuildPresentation();
  await f.tick();
  assert.deepEqual(
    requests.map(request => request.monitoring),
    [false, true, true]
  );
  assert.equal(f.confirms(), 0);
  assert.equal(build.draftUser, undefined);
});

test('a server draft version change invalidates even an otherwise identical permission review', async () => {
  const f = permissionReviewFixture();
  await f.manager.reviewWorkspaceBuildPreparation();
  assert.equal(f.manager.workspaceBuildPreparationCurrent(), true);
  f.build.session.version++;
  assert.equal(f.manager.workspaceBuildPreparationCurrent(), false);
  await f.manager.confirmWorkspaceBuildPreparation();
  assert.equal(f.confirms(), 0, 'an old tab must obtain a new exact review');
  assert.equal(f.build.session.draft.name, 'Reviewed inbox');
});

test('an expired held selection blocks preview and confirmation without losing the draft', async () => {
  const f = permissionReviewFixture();
  await f.manager.reviewWorkspaceBuildPreparation();
  f.build.session.folder_expires_at = '1970-01-01T00:00:00Z';
  f.manager.syncWorkspaceBuildPresentation();
  assert.equal(f.manager.workspaceBuildPreparationCurrent(), false);
  await f.manager.reviewWorkspaceBuildPreparation();
  await f.manager.confirmWorkspaceBuildPreparation();
  assert.equal(f.requests.length, 1);
  assert.equal(f.confirms(), 0);
  assert.equal(f.timers.size, 0);
  assert.equal(f.build.session.draft.name, 'Reviewed inbox');
});

test('failed confirmation does not steal focus from a later dialog control', async () => {
  const f = permissionReviewFixture();
  await f.manager.reviewWorkspaceBuildPreparation();
  let focused = 0;
  f.document.querySelector = () => ({
    focus: () => {
      focused++;
    }
  });
  f.document.activeElement = new BuildNode('button', 'cancel');
  await f.manager.confirmWorkspaceBuildPreparation();
  assert.equal(focused, 0);
});

test('Start over uses a new client identity with default-off monitoring and no old ownership or review', async () => {
  const f = permissionReviewFixture();
  const { manager, build } = f;
  build.context = manager.workspaceCreatorContext;
  build.context.buildEditedFields = new Set(['team']);
  build.editedFields = new Set(['team']);
  build.janitorMonitoring = true;
  build.janitorReview = { review_revision: 'old' };
  build.janitorReviewRequest = { key: 'old in-flight read' };
  manager.workspaceBuildTransport.abandon = async () => ({ ok: true });
  manager.setWorkspaceBuildBusy = busy => {
    manager.workspaceBuild.busy = busy;
  };
  manager.resetAddWorkspaceModalForm = () => {};
  manager.refreshWizardChrome = () => {};
  manager.mountWorkspaceBuildPane = () => {};
  manager.openWorkspaceBuildSession = async ({ fresh }) => {
    assert.equal(fresh, true);
  };
  await manager.startOverWorkspaceBuild();
  const next = manager.workspaceBuild;
  assert.notEqual(next, build, 'old request callbacks cannot adopt into the new build');
  assert.equal(next.janitorMonitoring, false);
  assert.equal(next.janitorReview, undefined);
  assert.equal(next.janitorReviewRequest, undefined);
  assert.equal(next.editedFields.size, 0);
  assert.equal(next.context.buildEditedFields.size, 0);
});

test('permission reads discard late results for edited, replaced, closed, manual and accepted drafts', async t => {
  for (const change of ['edit', 'folder', 'close', 'manual', 'accepted', 'monitoring']) {
    await t.test(change, async () => {
      const f = permissionReviewFixture();
      let release;
      const old = f.review();
      f.manager.workspaceBuildTransport.janitorReview = () =>
        new Promise(resolve => {
          release = resolve;
        });
      const reading = f.manager.reviewWorkspaceBuildPreparation();
      await new Promise(setImmediate);
      if (change === 'edit') {
        f.payload.name = 'New name';
        f.manager.noteWorkspaceBuildIntent();
      }
      if (change === 'folder') f.build.session.folder.observation.id = 'folder-2';
      if (change === 'close') f.build.closing = true;
      if (change === 'manual') f.build.collapsed = true;
      if (change === 'accepted') {
        f.build.acceptedPreparation = true;
        f.build.janitorReview = { state: 'accepted', review_revision: 'kept' };
      }
      if (change === 'monitoring')
        await f.manager.reviewWorkspaceBuildPreparation({ monitoring: true });
      release({ ok: true, body: { review: old } });
      await reading;
      assert.notEqual(f.build.janitorReview?.review_revision, old.review_revision);
      if (change === 'accepted') assert.equal(f.build.janitorReview.review_revision, 'kept');
      assert.equal(f.confirms(), 0);
    });
  }
});

test('permission replies cannot substitute monitoring consent or an incomplete review identity', async () => {
  for (const patch of [{ monitoring: true }, { review_revision: 'incomplete' }]) {
    const f = permissionReviewFixture();
    f.manager.workspaceBuildTransport.janitorReview = async () => ({
      ok: true,
      body: { review: { ...f.review(false), ...patch } }
    });
    await f.manager.reviewWorkspaceBuildPreparation();
    assert.equal(f.manager.workspaceBuildPreparationCurrent(), false);
    assert.equal(f.timers.size, 0, 'malformed replies do not start an automatic retry loop');
    await f.manager.confirmWorkspaceBuildPreparation();
    assert.equal(f.confirms(), 0);
  }
});

test('failed permission keys require deliberate retry, and stale local fields cannot confirm', async () => {
  const f = permissionReviewFixture();
  const transport = f.manager.workspaceBuildTransport;
  const succeed = transport.janitorReview;
  let failed = 0;
  transport.janitorReview = async () => {
    failed++;
    return { ok: false, body: { error: 'Offline' } };
  };
  f.manager.syncWorkspaceBuildPresentation();
  await f.tick();
  f.manager.syncWorkspaceBuildPresentation();
  assert.equal(f.timers.size, 0);
  assert.equal(failed, 1);
  transport.janitorReview = succeed;
  await f.manager.reviewWorkspaceBuildPreparation();
  assert.equal(f.manager.workspaceBuildPreparationCurrent(), true);
  f.payload.name = 'Not yet reviewed';
  await f.manager.confirmWorkspaceBuildPreparation();
  assert.equal(f.confirms(), 0);
  assert.equal(f.manager.workspaceBuildPreparationCurrent(), false);
  f.build.draftError = true;
  f.manager.syncWorkspaceBuildPresentation();
  assert.equal(f.timers.size, 0, 'a conflict cannot start another preview/save loop');
});

test('a recognized plan outranks an earlier manager draft, including missing prerequisites', async () => {
  const f = permissionReviewFixture();
  f.build.session.folder.recognition = { verdict: 'project' };
  f.build.session.plan = { ready: true };
  let setups = 0,
    prerequisites = 0;
  f.manager.workspaceBuildPlanReady = () => f.build.session.plan.ready;
  f.manager.setUpFromWorkspaceBuildPlanReview = async () => {
    setups++;
  };
  f.manager.refineWorkspaceBuildFolder = () => {
    prerequisites++;
  };
  f.manager.createFromWorkspaceBuild = () => {
    throw new Error('recognized plan used generic create');
  };
  f.manager.syncWorkspaceBuildPresentation();
  assert.equal(f.timers.size, 0);
  await f.manager.actOnWorkspaceBuildFolderReview();
  f.build.session.plan.ready = false;
  await f.manager.actOnWorkspaceBuildFolderReview();
  assert.equal(setups, 1);
  assert.equal(prerequisites, 1);
  assert.equal(f.confirms(), 0);
});

test('folder create chips and required groups lead to the current review, not an implicit create', async () => {
  const f = permissionReviewFixture();
  delete f.build.session.placement_source;
  f.build.session.draft.blank = f.payload.blank = false;
  f.build.session.draft.template_id = f.payload.template_id = 'content-production';
  f.build.session.group_prerequisite = {
    state: 'home_creation_review_required',
    home: { proposed_name: 'Required Home' }
  };
  let reviews = 0,
    prerequisites = 0,
    creates = 0;
  f.manager.reviewOrEditWorkspaceBuild = () => {
    reviews++;
  };
  f.manager.refineWorkspaceBuildFolder = () => {
    prerequisites++;
  };
  f.manager.createFromWorkspaceBuild = async () => {
    creates++;
  };
  await f.manager.actOnWorkspaceBuildFolderReview();
  await f.manager.performWorkspaceBuildAction(f.build, {}, 'create_now');
  assert.equal(prerequisites, 1);
  assert.equal(reviews, 1);
  assert.equal(creates, 0);
  f.build.session.folder = null;
  await f.manager.performWorkspaceBuildAction(f.build, {}, 'create_now');
  assert.equal(creates, 1, 'the no-folder flow keeps its existing explicit-create behavior');
});

test('confirmation locks draft geometry and only a definite pre-admission refusal unlocks it', async () => {
  for (const refused of [false, true]) {
    const f = permissionReviewFixture();
    const locked = [];
    f.window.OriWorkspaceMap = {
      setDraftPlacementPending: (token, pending) => {
        assert.equal(token, 'point-owner');
        locked.push(pending);
      }
    };
    f.build.placement = { token: 'point-owner' };
    await f.manager.reviewWorkspaceBuildPreparation();
    f.manager.workspaceBuildTransport.janitorPrepare = async () => ({
      ok: false,
      status: refused ? 409 : 503,
      body: { code: refused ? 'review_changed' : 'upstream_timeout', error: 'Unavailable' }
    });
    await f.manager.confirmWorkspaceBuildPreparation();
    assert.deepEqual(locked, refused ? [true, false] : [true]);
    assert.equal(f.build.preparationUncertain, !refused);
  }
});

test('an uncertain confirmation freezes its exact request even when a read sees no accepted operation yet', async () => {
  const f = permissionReviewFixture();
  await f.manager.reviewWorkspaceBuildPreparation();
  const exact = f.build.janitorReview;
  await f.manager.confirmWorkspaceBuildPreparation();
  assert.equal(f.build.preparationUncertain, true);
  assert.equal(f.build.acceptedPreparation, false);
  f.manager.noteWorkspaceBuildIntent();
  await f.manager.reviewWorkspaceBuildPreparation({ monitoring: true });
  assert.equal(f.build.janitorReview, exact);
  assert.notEqual(f.build.janitorMonitoring, true);
  assert.equal(f.timers.size, 0);
  assert.equal(f.confirms(), 1);
});

test('an upstream error or a refused retry cannot settle an earlier uncertain confirmation', async () => {
  for (const priorUnknown of [false, true]) {
    const f = permissionReviewFixture();
    await f.manager.reviewWorkspaceBuildPreparation();
    const exact = f.build.janitorReview;
    if (priorUnknown) await f.manager.confirmWorkspaceBuildPreparation();
    f.manager.workspaceBuildTransport.janitorPrepare = async (_id, request) => {
      assert.equal(request.review_revision, exact.review_revision);
      return {
        ok: false,
        status: priorUnknown ? 409 : 503,
        body: {
          code: priorUnknown ? 'review_changed' : 'upstream_timeout',
          error: 'Could not confirm'
        }
      };
    };
    f.manager.workspaceBuildTransport.janitorReview = async () => ({
      ok: true,
      body: { review: { ...f.review(false), review_revision: 'b'.repeat(64) } }
    });
    await f.manager.confirmWorkspaceBuildPreparation();
    assert.equal(f.build.preparationUncertain, true);
    assert.equal(f.build.janitorReview, exact);
    assert.equal(f.timers.size, 0);
  }
});

test('a definite stale-terms refusal reads a new review but never confirms it automatically', async () => {
  const f = permissionReviewFixture();
  await f.manager.reviewWorkspaceBuildPreparation({ monitoring: true });
  let confirms = 0;
  f.manager.workspaceBuildTransport.janitorPrepare = async () => {
    confirms++;
    return { ok: false, body: { code: 'review_changed', error: 'Terms changed' } };
  };
  f.manager.workspaceBuildTransport.janitorReview = async () => ({
    ok: true,
    body: { review: { ...f.review(true), review_revision: 'b'.repeat(64) } }
  });
  await f.manager.confirmWorkspaceBuildPreparation();
  assert.equal(confirms, 1);
  assert.equal(f.build.preparationUncertain, false);
  assert.equal(f.build.janitorReview.review_revision, 'b'.repeat(64));
  assert.equal(f.manager.workspaceBuildPreparationCurrent(), true);
  assert.equal(f.timers.size, 0);
});

test('malformed preparation success observes the accepted identity instead of claiming readiness', async () => {
  const { manager } = loadBuildWizard();
  manager.workspaceBuildPreparationCurrent = () => true;
  const build = manager.workspaceBuild;
  build.session = { id: 'b-1', status: 'open' };
  build.janitorReview = { version: 4, review_revision: 'reviewed', monitoring: false };
  manager.workspaceCreatorContext = {};
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.workspaceBuildPane = () => ({ setBusy() {} });
  let notifications = 0;
  manager.notifyWorkspacesChanged = () => {
    notifications++;
  };
  manager.workspaceBuildTransport = {
    janitorPrepare: async () => ({ ok: true, body: {} }),
    janitorReview: async () => ({
      ok: true,
      body: {
        review: {
          state: 'accepted',
          version: 4,
          review_revision: 'reviewed',
          workspace_id: 'exact-workspace'
        }
      }
    })
  };
  await manager.confirmWorkspaceBuildPreparation();
  assert.equal(notifications, 0);
  assert.equal(build.janitorReview.workspace_id, 'exact-workspace');
  assert.equal(build.acceptedPreparation, true);
  assert.equal(build.preparationBusy, false);
});

test('lost preparation responses recover accepted identity and a double click sends only once', async () => {
  const { manager } = loadBuildWizard();
  manager.workspaceBuildPreparationCurrent = () => true;
  const build = manager.workspaceBuild;
  build.session = { id: 'b-1', status: 'open' };
  build.janitorReview = { version: 4, review_revision: 'reviewed', monitoring: false };
  manager.workspaceCreatorContext = {};
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.workspaceBuildPane = () => ({ setBusy() {} });
  let calls = 0;
  let release;
  const pending = new Promise(resolve => {
    release = resolve;
  });
  manager.workspaceBuildTransport = {
    janitorPrepare: async () => {
      calls++;
      await pending;
      throw new Error('Lost response');
    },
    janitorReview: async () => ({
      ok: true,
      body: {
        review: {
          state: 'accepted',
          version: 4,
          review_revision: 'reviewed',
          workspace_id: 'exact-workspace'
        }
      }
    })
  };
  const first = manager.confirmWorkspaceBuildPreparation();
  await manager.confirmWorkspaceBuildPreparation();
  release();
  await first;
  assert.equal(calls, 1);
  assert.equal(build.acceptedPreparation, true);
  assert.equal(build.janitorReview.workspace_id, 'exact-workspace');
  assert.equal(build.preparationBusy, false);
});

function observedPreparation() {
  return {
    state: 'prepared',
    workspace_id: 'exact-workspace',
    folder_slug: 'actual-workspace',
    name: 'Observed workspace',
    members: ['Actual Curator'],
    preparation: {
      workspace_id: 'exact-workspace',
      operation_id: 'preparation',
      result: {
        operation_id: 'preparation:scan',
        root_id: 'held-root',
        privacy_mode: 'metadata_only',
        outcome: 'batch',
        batch_id: 'first-batch',
        eligible_count: 1,
        ineligible_count: 0,
        completed_at: '2026-01-01T10:00:00Z'
      }
    }
  };
}

test('a manager placement recovers a lost reply from its ordinary journal, not Filing', async () => {
  const { manager } = loadBuildWizard();
  const build = manager.workspaceBuild;
  const position = { x: 420, y: 192 };
  const revision = 'a'.repeat(64);
  build.session = { id: 'bound-build', placement_source: {}, draft: { blank: true } };
  build.placement = { candidate: position };
  build.janitorReview = { version: 4, review_revision: revision, inbox_hire_only: true };
  manager.workspaceBuildPreparationCurrent = () => true;
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.workspaceBuildPane = () => ({ setBusy() {} });
  manager.notifyWorkspacesChanged = () => {};
  const calls = [];
  manager.workspaceBuildTransport = {
    managerConfirm: async (id, request) => {
      calls.push([id, request.position]);
      throw new Error('Lost reply');
    },
    managerReview: async id => {
      calls.push([id]);
      return {
        ok: true,
        body: {
          review: {
            state: 'accepted',
            version: 4,
            review_revision: revision,
            inbox_hire_only: true,
            workspace_id: 'original',
            position,
            position_saved: true,
            outcome: {
              state: 'hired',
              workspace_id: 'original',
              folder_slug: 'papers',
              members: ['Paper Manager']
            }
          }
        }
      };
    }
  };
  await manager.confirmWorkspaceBuildPreparation();
  assert.deepEqual(calls, [['bound-build', position], ['bound-build']]);
  assert.equal(build.placement.workspaceID, 'original');
  assert.equal(build.placement.positionFailed, false);
  assert.equal(build.placement.route, '/workspaces/papers?mode=map');
  assert.equal(build.placement.recoveryRoute, '');
  build.session = { ...build.session, draft: { name: 'papers' }, manager_creation: {} };
  await manager.readInboxWorkspacePreparation(build);
  assert.deepEqual(calls[2], ['bound-build']);
});

test('a lost placement confirmation reads its real result without replaying setup or saving layout', async () => {
  const { manager } = loadBuildWizard();
  manager.workspaceBuildPreparationCurrent = () => true;
  const build = manager.workspaceBuild;
  build.session = { id: 'bound-build', status: 'open' };
  build.placement = { candidate: { x: 760, y: 456 } };
  build.janitorReview = { version: 4, review_revision: 'a'.repeat(64), monitoring: false };
  manager.workspaceCreatorContext = {};
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.workspaceBuildPane = () => ({ setBusy() {} });
  manager.notifyWorkspacesChanged = () => {};
  let confirms = 0,
    reads = 0;
  manager.workspaceBuildTransport = {
    janitorPrepare: async () => {
      confirms++;
      throw new Error('Lost reply');
    },
    janitorReview: async id => {
      assert.equal(id, 'bound-build');
      reads++;
      return {
        ok: true,
        body: {
          review: {
            state: 'accepted',
            version: 4,
            review_revision: 'a'.repeat(64),
            monitoring: false,
            workspace_id: 'exact-workspace',
            outcome: observedPreparation()
          }
        }
      };
    }
  };
  await manager.confirmWorkspaceBuildPreparation();
  assert.equal(confirms, 1);
  assert.equal(reads, 1);
  assert.equal(build.placement.workspaceID, 'exact-workspace');
  assert.equal(build.placement.result.batch_id, 'first-batch');
  assert.equal(build.placement.resultName, 'Observed workspace');
  assert.equal(
    build.placement.positionFailed,
    true,
    'a status read does not write the requested point'
  );
  assert.match(build.placement.route, /^\/workspaces\/actual-workspace\?/);
  await manager.readInboxWorkspacePreparation(build);
  assert.equal(reads, 2);
  assert.equal(confirms, 1);
});

test('failed or late saved-status reads keep the frozen request and cannot continue or claim another editor', async () => {
  const manager = loadSessionManager();
  const review = { version: 4, review_revision: 'a'.repeat(64), monitoring: false };
  const build = {
    session: { id: 'bound-build' },
    placement: {},
    janitorReview: review,
    preparationUncertain: true
  };
  manager.workspaceBuild = build;
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.notifyWorkspacesChanged = () => assert.fail('late or failed observation claimed success');
  manager.workspaceBuildTransport = {
    janitorReview: async () => ({ ok: false, status: 503 }),
    janitorPrepare: () => assert.fail('a status read continued setup')
  };
  await manager.readInboxWorkspacePreparation();
  assert.equal(build.janitorReview, review);
  assert.equal(build.preparationUncertain, true);
  assert.equal(build.placement.result, undefined);
  assert.match(build.placement.message, /still uncertain/);
  let finish;
  manager.workspaceBuildTransport.janitorReview = () =>
    new Promise(resolve => {
      finish = resolve;
    });
  const reading = manager.readInboxWorkspacePreparation();
  const newer = { placement: {}, session: { id: 'newer' } };
  manager.workspaceBuild = newer;
  finish({
    ok: true,
    body: {
      review: {
        state: 'accepted',
        ...review,
        workspace_id: 'exact-workspace',
        outcome: observedPreparation()
      }
    }
  });
  await reading;
  assert.equal(newer.placement.result, undefined);
  assert.equal(build.placement.result, undefined);
  assert.equal(build.janitorReview, review);
});

test('observed placement results refuse mismatched identities, operations and malformed receipts', () => {
  for (const mismatch of ['workspace', 'operation', 'date', 'missing-result']) {
    const manager = loadSessionManager();
    const build = { placement: {} };
    manager.workspaceBuild = build;
    manager.notifyWorkspacesChanged = () => assert.fail('unproven result was announced');
    const outcome = observedPreparation();
    if (mismatch === 'workspace') outcome.workspace_id = 'foreign';
    if (mismatch === 'operation') outcome.preparation.result.operation_id = 'foreign:scan';
    if (mismatch === 'date') outcome.preparation.result.completed_at = 'invalid';
    if (mismatch === 'missing-result') outcome.preparation.result = null;
    assert.equal(
      manager.adoptInboxWorkspaceObservedResult(build, {
        workspace_id: 'exact-workspace',
        outcome
      }),
      false
    );
    assert.equal(build.placement.result, undefined);
    assert.equal(build.placement.reconciliationRequired, true);
  }
});

test('position repair uses the proven id and original point and handles the map’s boolean contract', async () => {
  for (const result of [true, false, 'throw']) {
    let calls = 0;
    const manager = loadSessionManager(undefined, {
      OriWorkspaceMap: {
        retryPlacement: async (id, point) => {
          calls++;
          assert.equal(id, 'proven-workspace');
          assert.equal(point.x, 760);
          if (result === 'throw') throw new Error('Offline');
          return result;
        }
      }
    });
    manager.workspaceBuild = {
      acceptedPreparation: true,
      session: { status: 'created' },
      placement: {
        workspaceID: 'proven-workspace',
        candidate: { x: 760, y: 456 },
        positionFailed: true
      }
    };
    manager.syncWorkspaceBuildPresentation = () => {};
    manager.workspaceBuildApi = () => assert.fail('position repair called a setup API');
    await manager.actOnInboxWorkspacePlacement({ action: 'retry-position' });
    assert.equal(calls, 1);
    assert.equal(manager.workspaceBuild.placement.positionFailed, result !== true);
    assert.equal(manager.workspaceBuild.placement.saving, false);
  }
});

test('the picker’s own default is never the user’s edit, and the assistant’s blueprint goes back', async () => {
  const { manager } = loadBuildWizard();
  const scheduled = [];
  const reselected = [];
  manager.scheduleWorkspaceBuildDraft = options => scheduled.push(options);
  manager.selectWorkspaceBuildBlueprint = async id => {
    reselected.push(id);
    return true;
  };
  manager.renderWorkspaceBuildChosen = () => {};

  // Nothing chosen yet (the build is still asking Resume or Start over).
  manager.noteWorkspaceBuildBlueprintSelected({ blank: true }, { programmatic: true });
  assert.equal(scheduled.length, 0);
  assert.equal(reselected.length, 0);

  manager.workspaceBuild.chosenBlueprint = 'content-production';
  manager.noteWorkspaceBuildBlueprintSelected({ blank: true }, { programmatic: true });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(reselected, ['content-production']);
  assert.equal(scheduled.length, 0, 'a catalog load is not said back as the user’s edit');
  assert.equal(manager.workspaceBuildApplyDepth, 0);

  manager.noteWorkspaceBuildBlueprintSelected({ id: 'research-project' });
  assert.equal(scheduled.length, 1, 'a card the user picks still is');
  assert.equal(scheduled[0].user, true);
});

test('an unanswered Resume question does not tie the dialog’s create to the paused build', async () => {
  const { manager } = loadBuildWizard();
  const context = { entryPoint: 'home_cockpit_create', buildSession: null };
  manager.workspaceCreatorContext = context;
  manager.workspaceBuild.context = context;
  const lines = [];
  manager.workspaceBuildPane = () => ({
    COPY: {
      resumeQuestion: session => `Continue the draft for “${session.draft.name}”?`,
      resume: 'Continue draft',
      startOver: 'Start over'
    },
    showLine: text => lines.push(text) || 'line-1',
    setBusy: () => {}
  });
  manager.setWorkspaceBuildBusy = () => {};
  manager.workspaceBuildApi = () => ({
    create: async () => ({
      ok: true,
      status: 200,
      body: {
        resumed: true,
        session: { id: 'b-1', version: 4, status: 'open', draft: { name: 'Desk' } }
      }
    })
  });
  await manager.openWorkspaceBuildSession();
  assert.deepEqual(lines, ['Continue the draft for “Desk”?']);
  assert.equal(
    context.buildSession,
    null,
    'a hand-made workspace would not finish the paused build'
  );

  let applied = 0;
  manager.applyWorkspaceBuildSession = async () => {
    applied += 1;
  };
  manager.workspaceBuildPane = () => ({ removeLine: () => {}, focusComposer: () => {} });
  await manager.runWorkspaceBuildAction('resume');
  assert.equal(applied, 1, 'Resume puts the draft on the form, which then names the build');
});

test('a blueprint switched during a turn is re-staffed after it, as an automatic turn', async () => {
  const { manager } = loadBuildWizard();
  const sent = [];
  manager.workspaceBuild.session = { id: 'b-1', version: 3, status: 'open' };
  manager.workspaceBuildPane = () => ({ applySession: () => {}, setBusy: () => {} });
  manager.setWorkspaceBuildBusy = busy => {
    manager.workspaceBuild.busy = busy;
  };
  manager.rememberWorkspaceBuildSession = () => {};
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.applyWorkspaceBuildSession = async () => {};
  manager.workspaceBuildApi = () => ({
    turn: async (_id, body) => {
      sent.push(body);
      return {
        ok: true,
        status: 200,
        body: { session: { id: 'b-1', version: 5, status: 'open' } }
      };
    }
  });
  // The switch arrived while a turn was in flight.
  manager.workspaceBuild.restaffPending = true;
  await manager.sendWorkspaceBuildTurn({ text: 'only a Content Lead' });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].text, 'only a Content Lead');
  assert.equal(sent[0].auto, undefined);
  assert.equal(sent[1].text, '(I changed the blueprint)');
  assert.equal(sent[1].auto, true, 'the automatic turn is never the user’s request');
  assert.equal(manager.workspaceBuild.restaffPending, false);
});

test('a closed build’s blueprint retries stop instead of clicking the next dialog', async () => {
  const { manager } = loadBuildWizard();
  let clicks = 0;
  manager.workspaceBuildBlueprintSelected = () => false;
  manager.workspaceBuildBlueprintCard = () => ({
    click: () => {
      clicks += 1;
    }
  });
  const pending = manager.selectWorkspaceBuildBlueprint('content-production');
  manager.workspaceBuild = null;
  assert.equal(await pending, false);
  assert.ok(clicks <= 1, `clicked ${clicks} times after the build closed`);
});

test('nothing on the form reaches a paused build until Resume or Start over is chosen', () => {
  const { manager } = loadBuildWizard();
  manager.workspaceBuild.session = { id: 'b-1', version: 2, status: 'open' };
  manager.workspaceBuild.resumeLine = 'line-1';
  manager.scheduleWorkspaceBuildDraft({ user: true });
  assert.equal(manager.workspaceBuildTimer ?? null, null);
  assert.equal(manager.workspaceBuild.draftUser, undefined);

  manager.workspaceBuild.resumeLine = '';
  manager.scheduleWorkspaceBuildDraft({ user: true });
  assert.equal(manager.workspaceBuild.draftUser, true);
  clearTimeout(manager.workspaceBuildTimer);
});

test('an assistant that can no longer build steps aside and leaves the form as it is', async () => {
  const { manager, nameInput } = loadBuildWizard();
  const lines = [];
  const collapsed = [];
  nameInput.value = 'Newsletter Desk';
  manager.workspaceBuild.session = { id: 'b-1', version: 3, status: 'open' };
  manager.workspaceBuild.context = { entryPoint: 'home_cockpit_create' };
  manager.workspaceBuildPane = () => ({
    COPY: { unavailable: 'I can’t help right now — the form still works.' },
    showLine: text => lines.push(text),
    setBusy: () => {}
  });
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.setWorkspaceBuildBusy = () => {};
  manager.collapseWorkspaceBuild = options => collapsed.push(options);
  manager.workspaceBuildApi = () => ({
    turn: async () => ({ ok: false, status: 409, body: { code: 'unavailable' } })
  });
  let applied = 0;
  manager.applyWorkspaceBuildSession = async () => {
    applied += 1;
  };
  await manager.sendWorkspaceBuildTurn({ text: 'a newsletter workspace' });
  assert.deepEqual(lines, ['I can’t help right now — the form still works.']);
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].withdraw, true, 'the pane collapses and withdraws');
  assert.equal(applied, 0, 'nothing from the failed turn reaches the form');
  assert.equal(nameInput.value, 'Newsletter Desk', 'what was already filled in stays');
});

test('an assistant team waits for the blueprint’s plan before it is applied', async () => {
  const { manager, window } = loadBuildWizard();
  const applied = [];
  window.CreateWorkspaceTeamDraft = {
    applyTeamPatch: (_draft, patch) => {
      applied.push(patch);
      return ['content-lead'];
    }
  };
  manager.teamDraft = { plan: { status: 'loading' }, savedRoster: { status: 'ready' } };
  manager.ensureWorkspaceTeamDraft = () => manager.teamDraft;
  manager.renderExistingAgentRoster = () => {};
  manager.markWorkspaceBuildChosen = () => {};
  manager.existingAgentRosterLoaded = true;
  const pending = manager.applyWorkspaceBuildTeamPatch(
    { roles: [{ role_id: 'content-lead', mode: 'assign', agent_name: 'Luna' }] },
    'Luna',
    { animate: false }
  );
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(applied.length, 0, 'nothing is applied to a plan that is still loading');
  manager.teamDraft.plan.status = 'ready';
  const filled = await pending;
  assert.equal(applied.length, 1);
  assert.deepEqual([...filled], ['content-lead']);
  assert.equal(manager.workspaceBuild.chosenRoles.has('content-lead'), true);
});

test('collectCreatePayload returns exactly what Create posts, without a request', () => {
  const requests = [];
  const manager = loadPayloadFixtureManager(requests);
  const collected = manager.collectCreatePayload();
  assert.equal(requests.length, 0, 'collecting the payload performs no I/O');
  assert.equal(collected.endpoint, '/api/workspaces');
  assert.equal(collected.assistantHireConfig, null);
  assert.deepEqual(JSON.parse(JSON.stringify(collected.payload)), expectedFixturePayload);
});

function anchorChoiceFixture(fetchImpl) {
  const elements = new Map([
    ['workspaceAnchorPath', { value: '' }],
    ['workspaceFolderChoice', { hidden: false }],
    ['workspaceAnchorFields', { hidden: true }],
    ['workspaceFolderModeManaged', { checked: true }],
    ['workspaceFolderModeAnchored', { checked: false }],
    ['workspaceAnchorStatus', { hidden: true, textContent: '', classList: { toggle() {} } }],
    ['workspaceAnchorOpenExisting', { hidden: true }],
    ['workspaceAnchorChoose', { disabled: false }],
    ['folderImportToggle', { checked: false, disabled: false }]
  ]);
  const manager = loadSessionManager(fetchImpl, {}, { getElementById: id => elements.get(id) });
  manager.refreshWizardChrome = () => manager.syncAnchorChoice();
  manager.isGroupCreator = () => false;
  manager.usesExistingProject = () => false;
  manager.scheduleTemplateAgentPlanRefresh = () => {};
  manager.resetTemplateAgentReview = () => {};
  manager.resetExistingAgentTeam = () => {};
  manager.resetAnchorChoice();
  return { manager, elements };
}

test('a chat handoff waits for its reviewed folder and drops a result after the wizard closes', async () => {
  const status = { hidden: true };
  const name = { value: '' };
  const manager = loadSessionManager(
    () => assert.fail('opening cannot create or inspect'),
    { OriWorkspaceCreationOperation: { savedCreationReference: () => null } },
    { getElementById: id => ({ workspaceChatFolderCheck: status, folderNameInput: name })[id] }
  );
  const applied = [];
  manager.applySearchFolderReview = (...args) => applied.push(args);
  const visited = [];
  manager.goToWizardStep = step => visited.push(step);
  manager.updateWorkspaceNameHint = manager.scheduleTemplateAgentPlanRefresh = () => {};
  const context = { mode: 'ordinary', entryPoint: 'home_cockpit_create' };
  manager.workspaceCreatorContext = context;
  const review = { id: 'pick', label: 'Albums' };
  let resolve;
  const opening = manager.openWorkspaceCreatorBuild(
    context,
    null,
    () =>
      new Promise(done => {
        resolve = done;
      })
  );
  assert.equal(status.hidden, false);
  manager.anchorCheckSequence++;
  resolve(review);
  await opening;
  assert.deepEqual(applied, []);
  await manager.openWorkspaceCreatorBuild(context, null, () => review);
  assert.equal(status.hidden, true);
  assert.equal(name.value, 'Albums');
  assert.deepEqual(applied, [[review, false]]);
  assert.deepEqual(visited, [2], 'only the verified handoff opens folder details');
});

test('New Workspace retires only a verified previous creation and continues its original entry', async () => {
  for (const closeDuringRead of [false, true]) {
    const reference = { id: 'previous', digest: 'digest' };
    const context = { generation: 1, mode: 'ordinary', entryPoint: 'workspace_hub_create' };
    let observe;
    let released = 0;
    let opened = 0;
    const api = {
      savedCreationReference: () => reference,
      observeCreationOperation: (_fetch, ref) => {
        assert.equal(ref, reference);
        return new Promise(resolve => {
          observe = resolve;
        });
      },
      releaseCreationReference: (_storage, ref) => {
        assert.equal(ref, reference);
        released++;
        return true;
      }
    };
    const manager = loadSessionManager(() => assert.fail('opening must never submit'), {
      OriWorkspaceCreationOperation: api
    });
    manager.workspaceCreatorContext = context;
    manager.refreshWizardChrome = manager.syncOrdinaryCreationReview = () => {};
    manager.maybeStartWorkspaceBuild = c => {
      assert.equal(c, context);
      opened++;
    };
    const opening = manager.openWorkspaceCreatorBuild(context);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(context.ordinaryReview.accepted, true, 'no new confirmation during observation');
    if (closeDuringRead) manager.workspaceCreatorContext = null;
    observe({ state: 'complete', result: { folder: { id: 'documents' } } });
    await opening;
    assert.equal(released, closeDuringRead ? 0 : 1);
    assert.equal(opened, closeDuringRead ? 0 : 1);
    if (!closeDuringRead) {
      assert.equal(manager.wizardStep, 1);
      assert.equal(context.ordinaryReview, null);
    }
  }
});

test('an unverified previous confirmation takes priority over an attached folder', async () => {
  const reference = { operationId: 'previous' };
  const status = { hidden: true };
  const manager = loadSessionManager(
    undefined,
    { OriWorkspaceCreationOperation: { savedCreationReference: () => reference } },
    { getElementById: id => (id === 'workspaceChatFolderCheck' ? status : null) }
  );
  const context = { mode: 'ordinary', entryPoint: 'home_cockpit_create' };
  manager.workspaceCreatorContext = context;
  manager.refreshWizardChrome = manager.syncOrdinaryCreationReview = () => {};
  manager.readOrdinaryCreationStatus = () => {
    context.ordinaryReview.observedState = 'uncertain';
  };
  await manager.openWorkspaceCreatorBuild(context, null, () =>
    assert.fail('do not replace a receipt')
  );
  assert.equal(context.ordinaryReview.reference, reference);
  assert.equal(status.hidden, true);
});

test('a delayed known Documents check never replaces a typed path or the next form', async () => {
  for (const close of [true, false]) {
    let finish;
    const { manager, elements } = anchorChoiceFixture(url => {
      assert.equal(url, '/api/workspaces/anchor/check?known=documents');
      return new Promise(resolve => {
        finish = resolve;
      });
    });
    manager.setAnchorMode(true);
    const checking = manager.checkAnchorPath(true);
    if (close) manager.resetAnchorChoice();
    else elements.get('workspaceAnchorPath').value = '/chosen';
    finish({ ok: true, json: async () => ({ success: true, normalized_path: '/resolved' }) });
    await checking;
    assert.equal(elements.get('workspaceAnchorPath').value, close ? '' : '/chosen');
    assert.equal(manager.anchorChoice.checkedPath, '');
  }
});

test('a reviewed folder stays in place unless copy is chosen, and copy never requests a link or search', async () => {
  const manager = loadPayloadFixtureManager([]);
  manager.refreshWizardChrome = () => {};
  manager.anchorChoice = {
    enabled: true,
    review: { id: 'picked', label: 'Brand Assets' },
    search: true
  };
  assert.equal(manager.folderCopySelection(), null);
  assert.equal(manager.collectCreatePayload().payload.folder_selection, 'picked');
  await manager.setFolderCopyMode(true);
  assert.equal(manager.folderCopySelection().creator_selection, 'picked');
  const payload = manager.collectCreatePayload().payload;
  for (const key of [
    'folder_selection',
    'anchor_path',
    'allow_filename_search',
    'creator_selection'
  ])
    assert.equal(payload[key], undefined);
  await manager.setFolderCopyMode(false);
  assert.equal(manager.collectCreatePayload().payload.folder_selection, 'picked');
  assert.equal(manager.collectCreatePayload().payload.allow_filename_search, false);
});

test('anchor chooser defaults managed and excludes Import Folder and groups', () => {
  const { manager, elements } = anchorChoiceFixture();
  assert.equal(manager.anchorChoice.enabled, false);
  manager.setAnchorMode(true);
  assert.equal(elements.get('workspaceAnchorFields').hidden, false);
  assert.equal(elements.get('folderImportToggle').disabled, true);
  assert.match(manager.anchorFolderProblem(), /Choose an existing folder/);
  manager.setImportModeEnabled(true);
  assert.equal(manager.anchorChoice.enabled, false);
  assert.equal(elements.get('workspaceFolderChoice').hidden, true);
  manager.setAnchorMode(true);
  assert.equal(manager.importModeEnabled, false);
  assert.equal(manager.anchorChoice.enabled, true);
  manager.isGroupCreator = () => true;
  manager.syncAnchorChoice();
  assert.equal(manager.anchorChoice.enabled, false);
  assert.equal(elements.get('workspaceFolderChoice').hidden, true);
});

test('anchor folder check enables only the verified path and displays duplicate ownership inline', async () => {
  let duplicate = false;
  const { manager, elements } = anchorChoiceFixture(async url => {
    assert.match(url, /^\/api\/workspaces\/anchor\/check\?path=/);
    return {
      ok: !duplicate,
      json: async () =>
        duplicate
          ? {
              code: 'anchor_already_owned',
              error: 'This folder already belongs to the workspace "Acme".',
              duplicate: { workspace_id: 'owner', name: 'Acme' }
            }
          : { success: true, normalized_path: '/external/Acme' }
    };
  });
  manager.setAnchorMode(true);
  elements.get('workspaceAnchorPath').value = '/external/Acme';
  await manager.checkAnchorPath();
  assert.equal(manager.anchorFolderProblem(), '');
  assert.equal(manager.anchorChoice.checkedPath, '/external/Acme');
  duplicate = true;
  await manager.checkAnchorPath();
  assert.match(elements.get('workspaceAnchorStatus').textContent, /already belongs.*Acme/);
  assert.equal(elements.get('workspaceAnchorOpenExisting').hidden, false);
  assert.equal(manager.anchorChoice.checkedPath, '');
});

test('a folder an opener names fills the anchored work folder and is checked, not created', async () => {
  const checked = [];
  const { manager, elements } = anchorChoiceFixture(async url => {
    checked.push(url);
    return {
      ok: true,
      json: async () => ({
        success: true,
        normalized_path: '/Users/sam/Second Brain/Projects/Launch'
      })
    };
  });
  manager.pendingAnchorPrefill = '/Users/sam/Second Brain/Projects/Launch';
  manager.applyAnchorPrefill();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(manager.pendingAnchorPrefill, '', 'the prefill is used once');
  assert.equal(manager.anchorChoice.enabled, true);
  assert.equal(elements.get('workspaceAnchorFields').hidden, false);
  assert.equal(
    elements.get('workspaceAnchorPath').value,
    '/Users/sam/Second Brain/Projects/Launch'
  );
  assert.equal(checked.length, 1);
  assert.match(checked[0], /^\/api\/workspaces\/anchor\/check\?path=/);
  assert.equal(manager.anchorChoice.checkedPath, '/Users/sam/Second Brain/Projects/Launch');
  assert.equal(manager.anchorFolderProblem(), '');

  // Nothing named: nothing changes. A group creator cannot take an anchor.
  const quiet = anchorChoiceFixture(async () => {
    throw new Error('unexpected request');
  });
  quiet.manager.applyAnchorPrefill();
  assert.equal(quiet.manager.anchorChoice.enabled, false);
  const group = anchorChoiceFixture(async () => {
    throw new Error('unexpected request');
  });
  group.manager.isGroupCreator = () => true;
  group.manager.pendingAnchorPrefill = '/Users/sam/Second Brain/Projects/Launch';
  group.manager.applyAnchorPrefill();
  assert.equal(group.manager.anchorChoice.enabled, false);
  assert.equal(group.elements.get('workspaceAnchorPath').value, '');
});

test('a project named in a link opens the form on that project, found by name in the status', async () => {
  const opened = [];
  const { manager } = anchorChoiceFixture(async url => {
    assert.equal(url, '/api/personal-assistant/second-brain');
    return {
      ok: true,
      json: async () => ({
        second_brain: {
          projects: [
            {
              name: 'Launch',
              rel: 'Projects/Launch',
              path: '/Users/sam/Second Brain/Projects/Launch'
            }
          ]
        }
      })
    };
  });
  manager.showAddWorkspaceModal = options => opened.push(options);
  await manager.openSecondBrainProjectWorkspace('Launch');
  await manager.openSecondBrainProjectWorkspace('Gone');
  await manager.openSecondBrainProjectWorkspace('../escape');
  await manager.openSecondBrainProjectWorkspace('');
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), [
    {
      entryPoint: 'second_brain_project',
      name: 'Launch',
      anchorPath: '/Users/sam/Second Brain/Projects/Launch'
    },
    { entryPoint: 'second_brain_project', name: 'Gone', anchorPath: '' }
  ]);
});

test('a parent-anchor hint offers Open it without blocking a nested anchor', async () => {
  const { manager, elements } = anchorChoiceFixture(async () => ({
    ok: true,
    json: async () => ({
      success: true,
      normalized_path: '/external/Client/Invoices',
      related_workspace: { workspace_id: 'parent', name: 'Client' }
    })
  }));
  manager.setAnchorMode(true);
  elements.get('workspaceAnchorPath').value = '/external/Client/Invoices';
  await manager.checkAnchorPath();
  assert.equal(manager.anchorFolderProblem(), '');
  assert.equal(elements.get('workspaceAnchorOpenExisting').hidden, false);
  assert.match(elements.get('workspaceAnchorStatus').textContent, /inside the anchor.*Client/);
});

test('stale anchor checks cannot validate a newer folder or a closed chooser', async () => {
  let resolve;
  const { manager, elements } = anchorChoiceFixture(
    () =>
      new Promise(done => {
        resolve = done;
      })
  );
  manager.setAnchorMode(true);
  elements.get('workspaceAnchorPath').value = '/old';
  const pending = manager.checkAnchorPath();
  manager.setAnchorMode(false);
  resolve({ ok: true, json: async () => ({ success: true, normalized_path: '/old' }) });
  await pending;
  assert.equal(manager.anchorChoice.enabled, false);
  assert.equal(manager.anchorChoice.checkedPath, '');
});

test('anchor chooser fails closed when the folder check is unavailable', async () => {
  const { manager, elements } = anchorChoiceFixture(async () => {
    throw new Error('offline');
  });
  manager.setAnchorMode(true);
  elements.get('workspaceAnchorPath').value = '/external';
  await manager.checkAnchorPath();
  assert.match(manager.anchorFolderProblem(), /could not be checked/);
  assert.equal(manager.anchorChoice.checkedPath, '');
});

test('create payload carries an anchor only for the explicit non-import choice', () => {
  const manager = loadPayloadFixtureManager([]);
  assert.equal(manager.collectCreatePayload().payload.anchor_path, undefined);
  manager.anchorChoice = { enabled: true, path: '/external/Acme', checkedPath: '/external/Acme' };
  assert.equal(manager.collectCreatePayload().payload.anchor_path, '/external/Acme');
  const imported = manager.collectCreatePayload({ importEnabled: true, importPath: '/imported' });
  assert.equal(imported.endpoint, '/api/workspaces/import');
  assert.equal(imported.payload.path, '/imported');
  assert.equal(imported.payload.anchor_path, undefined);
});

function prepareModeWizard() {
  const fixture = loadBuildWizard();
  const { manager } = fixture;
  const context = { mode: 'ordinary', entryPoint: 'home_cockpit_create' };
  manager.workspaceCreatorContext = context;
  manager.workspaceBuild.context = context;
  manager.workspaceBuild.session = { id: 'b-1', version: 1, status: 'open' };
  manager.wizardStep = 3;
  manager.refreshWizardChrome = () => {};
  const lines = [];
  manager.workspaceBuildPane = () => ({
    COPY: { manualPreserved: 'Draft kept', draftFailure: 'Draft not saved', tryAgain: 'Try again' },
    applySession() {},
    setBusy() {},
    collapse() {},
    expand() {},
    showLine: text => lines.push(text)
  });
  manager.scheduleWorkspaceBuildDraft = options => {
    manager.workspaceBuild.draftUser = options?.user !== false;
  };
  manager.flushWorkspaceBuildDraft = async () => {};
  return { ...fixture, context, lines };
}

function deferredBuildResult() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

const buildReply = (version = 2) => ({
  ok: true,
  status: 200,
  body: {
    session: {
      id: 'b-1',
      version,
      status: 'open',
      applied: ['name', 'team'],
      draft: { name: 'Assistant name' },
      team_patch: { mode: 'staffed' },
      create_now: true
    }
  }
});

test('mode switches preserve the shared draft, step, transcript and operation context', async () => {
  const { manager, context, nameInput } = prepareModeWizard();
  nameInput.value = 'Manual name';
  manager.teamDraft = { role_fills: ['chosen teammate'] };
  const team = manager.teamDraft;
  const session = manager.workspaceBuild.session;
  manager.collapseWorkspaceBuild();
  assert.equal(manager.workspaceBuildAssisted(), false);
  assert.equal(context.mode, 'ordinary');
  assert.equal(nameInput.value, 'Manual name');
  assert.equal(manager.wizardStep, 3);
  await manager.expandWorkspaceBuild();
  assert.equal(manager.workspaceBuildAssisted(), true);
  assert.equal(manager.workspaceBuild.session, session);
  assert.equal(manager.teamDraft, team);
  assert.equal(nameInput.value, 'Manual name');
  assert.equal(manager.wizardStep, 3);
});

test('a late turn cannot overwrite manual edits or create, even after switching back', async () => {
  const { manager, window, nameInput, lines } = prepareModeWizard();
  const response = deferredBuildResult();
  let sent = 0;
  manager.workspaceBuildApi = () => ({
    turn: () => {
      sent++;
      return response.promise;
    }
  });
  window.WorkspaceCreatorState = { buildPatchFromSession: session => session.draft };
  let created = 0;
  manager.createFromWorkspaceBuild = async () => {
    created++;
  };
  const first = manager.sendWorkspaceBuildTurn({ text: 'Set it up' });
  await manager.sendWorkspaceBuildTurn({ text: 'Set it up' });
  await Promise.resolve();
  assert.equal(sent, 1, 'repeated activation does not start overlapping turns');
  manager.collapseWorkspaceBuild();
  nameInput.value = 'Newer manual name';
  manager.noteWorkspaceBuildUserEdit({ target: nameInput, isTrusted: true });
  await manager.expandWorkspaceBuild();
  response.resolve(buildReply());
  await first;
  assert.equal(nameInput.value, 'Newer manual name');
  assert.equal(created, 0);
  assert.equal(manager.wizardStep, 3);
  assert.deepEqual(lines, ['Draft kept']);
  assert.equal(manager.workspaceBuild.session.version, 2);
  assert.equal(manager.workspaceBuild.draftUser, true);
});

test('a reply from a closed build cannot touch a later dialog', async () => {
  const { manager, nameInput } = prepareModeWizard();
  const response = deferredBuildResult();
  manager.workspaceBuildApi = () => ({ turn: () => response.promise });
  const pending = manager.sendWorkspaceBuildTurn({ text: 'Set it up' });
  await Promise.resolve();
  await Promise.resolve();
  manager.workspaceBuild = null;
  nameInput.value = 'Next dialog';
  response.resolve(buildReply());
  await pending;
  assert.equal(nameInput.value, 'Next dialog');
});

test('delayed blueprint preparation checks manual ownership before applying fields', async () => {
  const { manager, nameInput } = prepareModeWizard();
  const selected = deferredBuildResult();
  manager.selectWorkspaceBuildBlueprint = () => selected.promise;
  const revision = manager.workspaceBuildRevision();
  const build = manager.workspaceBuild;
  const pending = manager.applyBuildPatchToWizard(
    { template_id: 'research-project', name: 'Old' },
    'Luna',
    {
      animate: false,
      current: () => manager.workspaceBuildCanApply(build, revision)
    }
  );
  manager.collapseWorkspaceBuild();
  nameInput.value = 'New';
  manager.noteWorkspaceBuildUserEdit({ target: nameInput, isTrusted: true });
  selected.resolve(true);
  await pending;
  assert.equal(nameInput.value, 'New');
  assert.equal(manager.workspaceBuild.draftUser, true);
  assert.equal(manager.workspaceBuildApplyDepth, 0);
});

test('an obsolete session cannot roll a completed draft sync back', async () => {
  const { manager, nameInput } = prepareModeWizard();
  manager.workspaceBuild.session.version = 7;
  nameInput.value = 'Latest';
  await manager.applyWorkspaceBuildSession(buildReply(6).body.session);
  assert.equal(manager.workspaceBuild.session.version, 7);
  assert.equal(nameInput.value, 'Latest');
});

test('ordinary draft reasons require exactly one host witness matching the effective blueprint', () => {
  const { manager } = prepareModeWizard();
  const template = { id: 'content-production' };
  const fields = { blueprint: 'Content Production' };
  const session = manager.workspaceBuild.session;
  session.draft = { template_id: template.id };
  const why = { section: 'blueprint', text: 'Fits a weekly publishing workflow.' };
  const reason = (selected = template, edited = []) =>
    manager.ordinaryBuildBlueprintReason(selected, fields, edited);
  session.why = [why];
  assert.equal(reason(), '', 'legacy unbound reason');
  session.why = [{ ...why, blueprint_id: template.id }];
  assert.equal(reason(), why.text);
  assert.equal(reason({ id: 'research-project' }), '');
  assert.equal(reason(template, ['blueprint']), '');
  assert.equal(reason(template, ['purpose']), '');
  session.why.push(session.why[0]);
  assert.equal(reason(), '', 'ambiguous reasons');
});

test('a blueprint that lives in a group names the group apart from the workspace', () => {
  const elements = new Map([
    ['addFolderModal', { dataset: {}, classList: { toggle() {} } }],
    ['workspaceBuildModeStatus', { hidden: true, textContent: '' }],
    ['workspaceBuildDraftSummary', { hidden: true }],
    ['workspaceBuildDraftText', { textContent: '' }],
    ['folderNameInput', { value: 'Ori Music Demo' }]
  ]);
  const manager = loadSessionManager(
    undefined,
    { ProjectTemplateCard: { getSelectedTemplate: () => ({ name: 'REAPER song' }) } },
    { getElementById: id => elements.get(id) || null, querySelector: () => null }
  );
  const draft = () => elements.get('workspaceBuildDraftText').textContent;
  const status = () => elements.get('workspaceBuildModeStatus').textContent;
  manager.wizardStep = 2;
  manager.workspaceBuild = {
    session: {
      needs_home: { label: 'Music Production Home' },
      folder: { observation: { folder: 'Ori Music Demo' } }
    }
  };
  manager.syncWorkspaceBuildPresentation();
  assert.equal(
    draft(),
    'Group: Music Production Home (new) · Workspace: Ori Music Demo · Details · Folder: Ori Music Demo'
  );
  assert.equal(status(), 'Assisted setup · one shared draft · Group: Music Production Home (new)');

  // The user's own Home, as the folder's recognition found it, is not new.
  manager.workspaceBuild.session.folder.recognition = {
    verdict: 'project',
    home_exists: true,
    home_name: 'Music Production Home'
  };
  manager.syncWorkspaceBuildPresentation();
  assert.match(draft(), /^Group: Music Production Home \(existing\) · Workspace: Ori Music Demo/);

  // The server's group prerequisite is the authority once it is there.
  manager.workspaceBuild.session.group_prerequisite = {
    state: 'home_creation_review_required',
    home: { exists: false, proposed_name: 'Music Production Home' }
  };
  manager.syncWorkspaceBuildPresentation();
  assert.match(draft(), /^Group: Music Production Home \(new\) · /);
  manager.workspaceBuild.session.group_prerequisite = {
    state: 'ready_grouped',
    home: { exists: true, workspace_id: 'ws-home', name: 'My Studio' }
  };
  manager.syncWorkspaceBuildPresentation();
  assert.match(draft(), /^Group: My Studio \(existing\) · Workspace: Ori Music Demo/);

  // Without a group the line is what it always was.
  manager.workspaceBuild.session.needs_home = null;
  manager.syncWorkspaceBuildPresentation();
  assert.equal(draft(), 'Ori Music Demo · REAPER song · Details · Folder: Ori Music Demo');
  assert.equal(status(), 'Assisted setup · one shared draft');
});

// A build whose drafted blueprint must be created inside a group that does
// not exist yet.
function groupNeededBuild() {
  return {
    session: {
      id: 'build-1',
      version: 3,
      status: 'open',
      draft: { name: 'Field Notes', template_id: 'plugin:neutral:project' },
      needs_home: { label: 'Neutral Program Home' },
      group_prerequisite: {
        state: 'home_creation_review_required',
        home: { exists: false, proposed_name: 'Neutral Program Home' },
        actions: ['review_create_home']
      }
    }
  };
}

function groupPane() {
  const calls = [];
  return {
    calls,
    COPY: {
      gateFailurePrefix: 'Not yet — ',
      groupCreateNext: 'Ready to create.',
      createIt: 'Create it',
      groupSwitchFolder: 'The attached folder will not be linked to a group.',
      groupSwitchKeep: 'Keep building the workspace',
      groupSwitchContinue: 'Continue as a group'
    },
    applySession: session => calls.push(['session', session.group_prerequisite?.state]),
    setGroupBusy: (busy, note = '') => calls.push(['busy', busy, note]),
    noteGroupPrerequisite: prerequisite => calls.push(['hint', prerequisite.state]),
    showLine: (text, options = {}) => {
      calls.push(['line', text, (options.chips || []).map(chip => chip.id)]);
      return `line-${calls.length}`;
    },
    removeLine: id => calls.push(['remove', id]),
    collapse: options => calls.push(['collapse', Boolean(options?.withdraw)]),
    expand: () => calls.push(['expand']),
    focusComposer() {}
  };
}

test('Prepare the group first runs the form’s own Home review and commit, then Create follows', async () => {
  const manager = loadSessionManager();
  const pane = groupPane();
  manager.workspaceBuildPane = () => pane;
  manager.rememberWorkspaceBuildSession = () => {};
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.refreshWorkspaceReview = () => {};
  const order = [];
  manager.flushWorkspaceBuildDraft = async () => order.push('flush');
  manager.groupRequirementDraft = { templateKey: 'k', policy: 'required', composition: 'grouped' };
  manager.refreshTemplateAgentPlan = async () => order.push('plan');
  manager.prepareRequiredGroupHomeFromCard = async () => (order.push('review'), true);
  manager.commitRequiredGroupHome = async () => (order.push('commit'), true);
  manager.workspaceBuildGateProblem = () => '';
  const build = groupNeededBuild();
  manager.workspaceBuild = build;
  manager.workspaceBuildTransport = {
    read: async id => {
      order.push(`read:${id}`);
      return {
        ok: true,
        status: 200,
        body: {
          session: {
            ...build.session,
            version: 4,
            group_prerequisite: {
              state: 'ready_grouped',
              home: { exists: true, workspace_id: 'ws-home', name: 'Neutral Program Home' }
            }
          }
        }
      };
    }
  };

  await manager.prepareWorkspaceBuildGroup();
  assert.deepEqual(order, ['flush', 'plan', 'review', 'commit', 'read:build-1']);
  assert.deepEqual(JSON.parse(JSON.stringify(pane.calls)), [
    ['busy', true, ''],
    ['session', 'ready_grouped'],
    ['busy', false, ''],
    ['line', 'Ready to create.', ['create_now']]
  ]);
  assert.equal(manager.workspaceBuild.session.group_prerequisite.state, 'ready_grouped');
  // With the Home ready, the chip has nothing left to do.
  order.length = 0;
  await manager.prepareWorkspaceBuildGroup();
  assert.deepEqual(order, []);
  // Create it is the second confirmation: the build's own Create, pressed.
  let created = 0;
  manager.createFromWorkspaceBuild = async () => created++;
  await manager.performWorkspaceBuildAction(build, pane, 'create_now');
  assert.equal(created, 1);
});

test('a group that could not be prepared says why and offers nothing to create', async () => {
  const message = { textContent: 'The group setup review failed. Nothing was changed.' };
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => (id === 'workspaceGroupDestinationMessage' ? message : null)
    }
  );
  const pane = groupPane();
  manager.workspaceBuildPane = () => pane;
  manager.rememberWorkspaceBuildSession = () => {};
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.refreshWorkspaceReview = () => {};
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.groupRequirementDraft = { templateKey: 'k' };
  manager.refreshTemplateAgentPlan = async () => {};
  manager.prepareRequiredGroupHomeFromCard = async () => false;
  let committed = 0;
  manager.commitRequiredGroupHome = async () => (committed++, true);
  const build = groupNeededBuild();
  manager.workspaceBuild = build;
  manager.workspaceBuildTransport = {
    read: async () => ({ ok: true, status: 200, body: { session: build.session } })
  };
  await manager.prepareWorkspaceBuildGroup();
  assert.equal(committed, 0, 'a review that did not happen is never committed');
  assert.deepEqual(JSON.parse(JSON.stringify(pane.calls.filter(call => call[0] !== 'session'))), [
    ['busy', true, ''],
    ['busy', false, 'The group setup review failed. Nothing was changed.']
  ]);
});

test('Create refuses in the pane while the drafted blueprint’s group is still to prepare', async () => {
  const manager = loadSessionManager();
  manager.blueprintSelectionBlocked = () => false;
  manager.workspaceIdentityProblem = () => '';
  manager.existingProjectProblem = () => '';
  manager.blueprintInputsAvailable = () => false;
  manager.usesTeamRosterCreator = () => false;
  manager.groupRequirementBlocked = () => false;
  manager.workspaceBuild = groupNeededBuild();
  assert.equal(
    manager.workspaceBuildGateProblem(),
    'This blueprint needs Neutral Program Home first. Use “Prepare the group first”.'
  );
  manager.workspaceBuild.session.group_prerequisite = {
    state: 'ready_grouped',
    home: { exists: true, name: 'Neutral Program Home' }
  };
  assert.equal(manager.workspaceBuildGateProblem(), '');
});

test('in build mode the placement review says a missing group in the pane, quiet or not', async () => {
  for (const quiet of [true, false]) {
    const manager = loadSessionManager(async () => ({
      ok: true,
      json: async () => ({
        group_requirement_review: {
          state: 'home_creation_review_required',
          home_name: 'Neutral Program Home',
          actions: ['review_create_home']
        }
      })
    }));
    const pane = groupPane();
    manager.workspaceBuildPane = () => pane;
    manager.workspaceBuild = groupNeededBuild();
    manager.workspaceBuildAssisted = () => true;
    manager.groupRequirementDraft = { policy: 'required', composition: 'grouped', review: null };
    let moved = 0;
    const errors = [];
    manager.goToWizardStep = () => moved++;
    manager.showWorkspaceCreateError = text => errors.push(text);
    const payload = { name: 'Field Notes', template_id: 'plugin:neutral:project' };
    assert.equal(
      await manager.prepareGroupRequirementCommit('/api/workspaces', payload, { quiet }),
      false
    );
    assert.equal(moved, 0, 'the hidden wizard is never where the answer goes');
    assert.deepEqual(errors, []);
    assert.deepEqual(pane.calls[0], ['hint', 'home_creation_review_required']);
    const lines = pane.calls.filter(call => call[0] === 'line');
    assert.equal(lines.length, quiet ? 0 : 1, `quiet=${quiet}`);
    if (!quiet) {
      assert.equal(
        lines[0][1],
        'Not yet — This blueprint needs Neutral Program Home first. Use “Prepare the group first”.'
      );
    }
  }
});

test('Group with a folder attached warns first, then keeps the build or drops the folder', async () => {
  const manager = loadSessionManager();
  const pane = groupPane();
  manager.workspaceBuildPane = () => pane;
  const presented = [];
  manager.syncWorkspaceBuildPresentation = () => presented.push(manager.workspaceBuild.kindHidden);
  manager.noteWorkspaceBuildIntent = () => {};
  // The kind choice is on the wizard, so the build was set up manually.
  const build = {
    session: { id: 'build-1', status: 'open', folder: { observation: { folder: 'Field Notes' } } },
    collapsed: true,
    withdrawn: false,
    kindHidden: false
  };
  manager.workspaceBuild = build;
  manager.workspaceCreatorContext = { kind: 'group' };

  manager.syncWorkspaceBuildKind();
  assert.equal(build.collapsed, false, 'the pane comes back to ask');
  assert.deepEqual(JSON.parse(JSON.stringify(pane.calls)), [
    ['expand'],
    [
      'line',
      'The attached folder will not be linked to a group.',
      ['group_switch_keep', 'group_switch_continue']
    ]
  ]);
  assert.equal(build.kindHidden, false, 'the pane stays up until the user answers');
  // A repaint asks nothing twice.
  manager.syncWorkspaceBuildKind();
  assert.equal(pane.calls.filter(call => call[0] === 'line').length, 1);

  // Keep building the workspace: back to Workspace, the warning goes away.
  const switched = [];
  manager.switchWorkspaceCreatorKind = kind => {
    switched.push(kind);
    manager.workspaceCreatorContext = { kind };
    manager.syncWorkspaceBuildKind();
    return true;
  };
  await manager.performWorkspaceBuildAction(build, pane, 'group_switch_keep');
  assert.deepEqual(switched, ['workspace']);
  assert.deepEqual(pane.calls.at(-2), ['remove', 'line-2']);
  assert.deepEqual(pane.calls.at(-1), ['expand']);

  // Continue as a group: the folder leaves the build, then the pane withdraws.
  pane.calls.length = 0;
  manager.workspaceCreatorContext = { kind: 'group' };
  manager.syncWorkspaceBuildKind();
  manager.detachWorkspaceBuildFolder = async () => {
    build.session = { ...build.session, folder: null };
  };
  await manager.performWorkspaceBuildAction(build, pane, 'group_switch_continue');
  assert.deepEqual(JSON.parse(JSON.stringify(pane.calls.slice(1))), [
    ['remove', 'line-1'],
    ['collapse', true]
  ]);
  assert.equal(build.kindHidden, true);
});

function planReviewElements() {
  const field = (id, value) => ({ id, value, focus() {} });
  return new Map([
    ['addFolderModal', { dataset: {}, classList: { toggle() {} } }],
    ['workspaceBuildModeStatus', { hidden: true, textContent: '' }],
    ['workspaceBuildDraftSummary', { hidden: true }],
    ['workspaceBuildDraftTitle', { textContent: 'Draft so far' }],
    ['workspaceBuildDraftText', { textContent: '' }],
    [
      'workspaceBuildEditDraftBtn',
      {
        attributes: {},
        setAttribute(k, v) {
          this.attributes[k] = v;
        }
      }
    ],
    ['workspaceBuildPlanReview', { hidden: true }],
    ['workspaceBuildPlanReviewLines', { rendered: null }],
    ['workspaceBuildPlanReviewWhy', { hidden: true }],
    ['workspaceBuildPlanReviewEvidence', { textContent: '' }],
    ['workspaceBuildPlanName', field('workspaceBuildPlanName', '')],
    ['workspaceBuildPlanDescription', field('workspaceBuildPlanDescription', '')],
    ['folderNameInput', field('folderNameInput', '')],
    ['folderDescriptionInput', field('folderDescriptionInput', 'Demos for the next release.')]
  ]);
}

function plannedBuild() {
  return {
    session: {
      status: 'open',
      draft: {},
      folder: {
        observation: {
          folder: 'Documents',
          projects: [
            { id: 'candidate-0', name: 'Documents' },
            { id: 'candidate-1', name: 'Ori Music Demo' }
          ]
        },
        recognition: { verdict: 'project', candidate_id: 'candidate-1' }
      },
      plan: {
        ready: true,
        evidence: 'Has a REAPER session, edited yesterday',
        lines: [{ kind: 'home', name: 'Creates Home “Music Production Home”' }],
        home: { name: 'Music Production Home', status: 'new' },
        needs: [
          { kind: 'integration', name: 'REAPER integration', state: 'ready' },
          { kind: 'provider', name: 'Music Project Management', state: 'install' }
        ]
      }
    }
  };
}

test('Install <plugin> previews the reviewed release, then installs exactly that one', async () => {
  const manager = loadSessionManager();
  const states = [];
  const adopted = [];
  manager.workspaceBuildPane = () => ({
    COPY: {},
    setProviderInstall: next => states.push(JSON.parse(JSON.stringify(next))),
    applySession() {},
    showLine() {}
  });
  manager.adoptWorkspaceBuildSession = session => {
    adopted.push(session.version);
    manager.workspaceBuild.session = session;
  };
  manager.workspaceBuild = { session: { id: 'b1', version: 4, status: 'open' } };
  const sent = [];
  const preview = {
    name: 'Music Project Management',
    version: '0.3.0',
    source: 's',
    disclosure: {}
  };
  manager.workspaceBuildTransport = {
    homeProvider: async (id, body) => {
      sent.push([id, body]);
      if (!body.confirm) {
        return {
          ok: true,
          status: 200,
          body: { session: { id, version: 4 }, home_provider: preview }
        };
      }
      return {
        ok: true,
        status: 200,
        body: { session: { id, version: 5, plan: { ready: true } }, home_provider: preview }
      };
    }
  };

  await manager.previewWorkspaceBuildProvider();
  assert.deepEqual(states, [{ phase: 'previewing' }, { phase: 'review', preview }]);
  await manager.confirmWorkspaceBuildProvider();
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    ['b1', { version: 4, confirm: false }],
    ['b1', { version: 4, confirm: true, reviewed_version: '0.3.0' }]
  ]);
  assert.deepEqual(states.slice(2), [{ phase: 'installing', preview }, {}]);
  assert.deepEqual(adopted, [4, 5]);
  // A second confirm has no reviewed release left to install.
  await manager.confirmWorkspaceBuildProvider();
  assert.equal(sent.length, 2);
});

test('a refused install says why, and Cancel installs nothing', async () => {
  const manager = loadSessionManager();
  const states = [];
  manager.workspaceBuildPane = () => ({
    COPY: {},
    setProviderInstall: next => states.push(JSON.parse(JSON.stringify(next)))
  });
  manager.adoptWorkspaceBuildSession = () => {};
  manager.workspaceBuild = { session: { id: 'b1', version: 4, status: 'open' } };
  manager.workspaceBuildTransport = {
    homeProvider: async () => ({
      ok: false,
      status: 503,
      body: {
        code: 'provider_unavailable',
        error: 'Music Project Management can’t be installed right now. Nothing was changed.'
      }
    })
  };
  await manager.previewWorkspaceBuildProvider();
  assert.deepEqual(states.at(-1), {
    note: 'Music Project Management can’t be installed right now. Nothing was changed.'
  });
  manager.workspaceBuild.providerPreview = { version: '0.3.0' };
  manager.cancelWorkspaceBuildProvider();
  assert.equal(manager.workspaceBuild.providerPreview, null);
  assert.deepEqual(states.at(-1), { note: 'Nothing was installed.' });
});

test('an open plan review stands in for the conversation, with its own Set it up', async () => {
  const elements = planReviewElements();
  const classes = new Set();
  elements.set('addFolderModal', {
    dataset: {},
    classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)) }
  });
  elements.set('workspaceBuildPlanReviewSetup', { disabled: false });
  const manager = loadSessionManager(
    undefined,
    {
      OriFolderPlanLines: { setupLinesView: lines => lines, renderSetupLines() {} }
    },
    { getElementById: id => elements.get(id) || null, querySelector: () => null }
  );
  manager.workspaceBuild = plannedBuild();
  manager.workspaceBuild.session.status = 'open';
  const setUp = elements.get('workspaceBuildPlanReviewSetup');

  manager.reviewOrEditWorkspaceBuild();
  assert.equal(elements.get('workspaceBuildPlanReview').hidden, false);
  assert.ok(classes.has('workspace-create-modal--plan-review'), 'the pane gives way to the review');
  assert.equal(setUp.disabled, false, 'an unnamed draft is named after its folder');

  manager.workspaceBuild.session.draft = { name: 'Ori Music Demo' };
  manager.syncWorkspaceBuildPresentation();
  assert.equal(setUp.disabled, false);
  // An expired folder pick cannot be set up from the review either.
  manager.workspaceBuild.session.folder_expires_at = new Date(Date.now() - 1000).toISOString();
  manager.syncWorkspaceBuildPresentation();
  assert.equal(setUp.disabled, true);
  delete manager.workspaceBuild.session.folder_expires_at;
  manager.syncWorkspaceBuildPresentation();

  let ran = 0;
  manager.setUpWorkspaceBuild = async () => ran++;
  await manager.setUpFromWorkspaceBuildPlanReview();
  assert.equal(ran, 1);
  assert.equal(elements.get('workspaceBuildPlanReview').hidden, true, 'the pane shows the run');
  assert.ok(!classes.has('workspace-create-modal--plan-review'));
});

test('Set it up runs the reviewed plan and follows the run until it made the workspace', async () => {
  const elements = planReviewElements();
  const hidden = [];
  const begun = [];
  const manager = loadSessionManager(
    undefined,
    {
      bootstrap: { Modal: { getInstance: modal => ({ hide: () => hidden.push(modal) }) } },
      OriWorkspaceMap: { beginPlacement: spec => (begun.push(spec), true) }
    },
    { getElementById: id => elements.get(id) || null, querySelector: () => null }
  );
  const lines = [];
  const pane = {
    COPY: {},
    applySession: session => lines.push(session.status),
    setBusy() {},
    showLine: text => lines.push(`line:${text}`)
  };
  manager.workspaceBuildPane = () => pane;
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.rememberWorkspaceBuildSession = () => {};
  const toasts = [];
  manager.showToast = (message, type) => toasts.push([message, type]);
  const changed = [];
  manager.notifyWorkspacesChanged = detail => changed.push(detail.workspaceId);
  const queue = [];
  manager.workspaceBuildScheduler = fn => queue.push(fn);

  const build = plannedBuild();
  build.session.id = 'build-1';
  build.session.version = 4;
  build.session.status = 'open';
  build.session.plan.digest = 'digest-1';
  build.session.draft = { name: 'Ori Music Demo' };
  manager.workspaceBuild = build;
  const calls = [];
  const reads = [
    {
      status: 'preparing',
      setup: { plan_digest: 'digest-1' },
      version: 6,
      setup_run: { status: 'running', lines: [] }
    },
    {
      status: 'created',
      version: 7,
      plan: undefined,
      created_workspace_id: 'ws-song',
      home_workspace_id: 'ws-home',
      setup_receipt:
        'Created Music Production Home and Ori Music Demo inside it. Linked folder “Ori Music Demo”.'
    }
  ];
  manager.workspaceBuildTransport = {
    setup: async (id, body) => {
      calls.push(['setup', id, body]);
      return {
        ok: true,
        status: 200,
        body: {
          session: {
            ...build.session,
            status: 'preparing',
            version: 5,
            setup: { plan_digest: 'digest-1' }
          }
        }
      };
    },
    read: async id => {
      calls.push(['read', id]);
      return { ok: true, status: 200, body: { session: { ...build.session, ...reads.shift() } } };
    }
  };

  await manager.setUpWorkspaceBuild({});
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), [
    'setup',
    'build-1',
    { version: 4, plan_digest: 'digest-1' }
  ]);
  assert.equal(manager.workspaceBuild.session.status, 'preparing');
  assert.equal(queue.length, 1);
  // A second follow while one runs adds nothing.
  manager.followWorkspaceBuildSetup(build);
  assert.equal(queue.length, 1);

  await queue.shift()();
  assert.equal(manager.workspaceBuild.session.version, 6);
  assert.equal(queue.length, 1);
  await queue.shift()();
  assert.deepEqual(changed, ['ws-song']);
  assert.deepEqual(toasts, [
    [
      'Created Music Production Home and Ori Music Demo inside it. Linked folder “Ori Music Demo”.',
      'success'
    ]
  ]);
  assert.equal(hidden.length, 1);
  assert.equal(queue.length, 0);
  // The dialog closes onto the Map, whose automatic layout places what the
  // run made: nothing asks where it sits (FR22).
  assert.deepEqual(begun, []);
  assert.equal(typeof manager.placeCreatedOnWorkspaceMap, 'undefined');
});

test('a refused Set it up says why and does not follow anything', async () => {
  const elements = planReviewElements();
  const manager = loadSessionManager(
    undefined,
    {},
    {
      getElementById: id => elements.get(id) || null,
      querySelector: () => null
    }
  );
  const lines = [];
  manager.workspaceBuildPane = () => ({
    COPY: {},
    applySession() {},
    setBusy() {},
    showLine: text => lines.push(text)
  });
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.rememberWorkspaceBuildSession = () => {};
  const queue = [];
  manager.workspaceBuildScheduler = fn => queue.push(fn);
  const build = plannedBuild();
  build.session.id = 'build-1';
  build.session.version = 4;
  build.session.plan.digest = 'digest-1';
  manager.workspaceBuild = build;
  manager.workspaceBuildTransport = {
    setup: async () => ({
      ok: false,
      status: 409,
      body: {
        code: 'review_pending',
        error: 'Another folder setup is waiting for an answer on Home.'
      }
    })
  };
  await manager.setUpWorkspaceBuild({});
  assert.deepEqual(lines, ['Another folder setup is waiting for an answer on Home.']);
  assert.equal(queue.length, 0);
  // A run's own digest is what a Retry sends, with the chosen project file.
  const sent = [];
  manager.workspaceBuildTransport = {
    setup: async (id, body) => (sent.push(body), { ok: false, status: 409, body: {} })
  };
  build.session.setup = { plan_digest: 'run-digest' };
  await manager.setUpWorkspaceBuild({ entry_name: 'Take Two.rpp' });
  build.session.setup_run = { plan_digest: 'chosen-digest', entry_name: 'Take Two.rpp' };
  await manager.setUpWorkspaceBuild({});
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { version: 4, plan_digest: 'run-digest', entry_name: 'Take Two.rpp' },
    { version: 4, plan_digest: 'chosen-digest', entry_name: 'Take Two.rpp' }
  ]);
});

test('a build file choice saves a fresh plan without setup or another model turn', async () => {
  const manager = loadSessionManager();
  const lines = [];
  manager.workspaceBuildPane = () => ({ setBusy() {}, showLine: line => lines.push(line) });
  manager.syncWorkspaceBuildPresentation = () => {};
  const build = plannedBuild();
  build.session.id = 'build-entry';
  build.session.version = 4;
  build.session.plan = {
    ...build.session.plan,
    digest: 'before',
    entry_name: 'Song.rpp',
    entry_candidates: ['Song.rpp', 'Alternate.rpp']
  };
  manager.workspaceBuild = build;
  let flushed = false;
  manager.flushWorkspaceBuildDraft = async () => {
    flushed = true;
  };
  manager.adoptWorkspaceBuildSession = session => {
    build.session = session;
  };
  const sent = [];
  manager.workspaceBuildTransport = {
    entry: async (id, body) => {
      assert.equal(flushed, true);
      sent.push({ id, ...body });
      return {
        ok: true,
        body: {
          session: {
            ...build.session,
            version: 5,
            plan: { ...build.session.plan, digest: 'after', entry_name: 'Alternate.rpp' }
          }
        }
      };
    },
    setup: () => assert.fail('choosing started setup'),
    turn: () => assert.fail('choosing added a model turn')
  };
  await manager.chooseWorkspaceBuildEntry('Alternate.rpp');
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { id: 'build-entry', version: 4, plan_digest: 'before', entry_name: 'Alternate.rpp' }
  ]);
  assert.equal(build.session.plan.entry_name, 'Alternate.rpp');
  assert.equal(build.session.setup, undefined);
  assert.deepEqual(lines, []);
});

test('Hire and build sends the brief the pane shows, from either button', async () => {
  const manager = loadSessionManager();
  let paneBrief = 'Mix the chorus first.';
  manager.workspaceBuildPane = () => ({
    COPY: {},
    applySession() {},
    setBusy() {},
    showLine() {},
    setupBrief: () => paneBrief
  });
  manager.flushWorkspaceBuildDraft = async () => {};
  manager.rememberWorkspaceBuildSession = () => {};
  manager.workspaceBuildScheduler = () => {};
  const build = plannedBuild();
  build.session.id = 'build-1';
  build.session.version = 4;
  build.session.plan.digest = 'digest-1';
  manager.workspaceBuild = build;
  const sent = [];
  manager.workspaceBuildTransport = {
    setup: async (id, body) => (sent.push(body), { ok: false, status: 409, body: {} })
  };
  // The pane's own button sends what its field holds.
  await manager.setUpWorkspaceBuild({ brief: ' Find the risky parts. ' });
  // The folder review's button reads the pane's field.
  await manager.setUpWorkspaceBuild({});
  // A plan that asks no question sends none.
  paneBrief = null;
  await manager.setUpWorkspaceBuild({});
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { version: 4, plan_digest: 'digest-1', brief: ' Find the risky parts. ' },
    { version: 4, plan_digest: 'digest-1', brief: 'Mix the chorus first.' },
    { version: 4, plan_digest: 'digest-1' }
  ]);
});

function readinessBuild() {
  const manager = loadSessionManager(undefined, {
    OriFolderSetupVisual: globalThis.OriFolderSetupVisual,
    open: () => null
  });
  const build = plannedBuild();
  Object.assign(build.session, {
    id: 'readiness-build',
    version: 4,
    draft: { name: '  Exact 界 name  ', mission: '  Exact 🎼 brief\\n  ' }
  });
  build.session.plan.visual = { model: { state: 'missing', settings: 'system' } };
  manager.workspaceBuild = build;
  manager.workspaceCreatorContext = { buildRevision: 1 };
  manager.syncWorkspaceBuildPresentation = () => {};
  const applied = [];
  manager.workspaceBuildPane = () => ({
    setBusy() {},
    setReadinessStale() {},
    showLine() {},
    applySession: value => applied.push(value)
  });
  manager.flushWorkspaceBuildDraft = () => assert.fail('a readiness check must not write a draft');
  manager.applyWorkspaceBuildSession = () =>
    assert.fail('a readiness check must not apply wizard fields');
  return { manager, build, applied };
}

test('build model recheck updates only readiness and preserves its separate exact draft', async () => {
  const { manager, build, applied } = readinessBuild();
  const draft = JSON.stringify(build.session.draft);
  const reads = [];
  manager.workspaceBuildTransport = {
    read: async (id, options) => {
      reads.push({ id, options });
      return {
        ok: true,
        body: {
          session: {
            ...build.session,
            draft: { name: 'must not replace local edits' },
            plan: {
              ...build.session.plan,
              visual: { model: { state: 'configured', provider: 'fixture', name: 'fixture-model' } }
            }
          }
        }
      };
    }
  };
  assert.equal(manager.workspaceBuildSetupPressable(), false);
  manager.configureWorkspaceBuildModel();
  assert.match(build.readinessMessage, /tab was blocked/);
  await manager.recheckWorkspaceBuild();
  assert.deepEqual(JSON.parse(JSON.stringify(reads)), [
    { id: 'readiness-build', options: { recheck: true } }
  ]);
  assert.equal(JSON.stringify(build.session.draft), draft);
  assert.equal(applied.length, 1);
  assert.equal(manager.workspaceBuildSetupPressable(), true);
  build.session.setup = { plan_digest: 'accepted' };
  await manager.recheckWorkspaceBuild();
  assert.equal(reads.length, 1, 'accepted work cannot recheck into a new plan');
});

test('a retained build review clears an obsolete folder deadline without changing the draft', async () => {
  const { manager, build, applied } = readinessBuild();
  build.session.folder_expires_at = new Date(Date.now() + 60000).toISOString();
  const draft = JSON.stringify(build.session.draft);
  const fresh = { ...build.session };
  delete fresh.folder_expires_at;
  delete fresh.folder_needs_pick_reason;
  manager.workspaceBuildTransport = { read: async () => ({ ok: true, body: { session: fresh } }) };
  assert.equal(manager.workspaceBuildFolderSelectionExpired(build), false);
  await manager.recheckWorkspaceBuild();
  assert.equal(applied.length, 1);
  assert.equal(manager.workspaceBuildFolderSelectionExpired(build), false);
  assert.equal(build.session.folder_expires_at, undefined);
  assert.equal(build.session.folder_needs_pick_reason, undefined);
  assert.equal(JSON.stringify(build.session.draft), draft);
});

test('late and failed build readiness reads cannot overwrite newer drafts or enable stale setup', async () => {
  const { manager, build, applied } = readinessBuild();
  let finish;
  manager.workspaceBuildTransport = {
    read: () =>
      new Promise(resolve => {
        finish = resolve;
      })
  };
  const pending = manager.recheckWorkspaceBuild();
  manager.workspaceCreatorContext.buildRevision++;
  finish({ ok: true, body: { session: { ...build.session, plan: { ready: true } } } });
  await pending;
  assert.equal(applied.length, 0);
  assert.equal(build.readinessStale, true);
  assert.equal(manager.workspaceBuildSetupPressable(), false);
  manager.workspaceBuildTransport.read = async () => {
    throw new Error('fixture unavailable');
  };
  await manager.recheckWorkspaceBuild();
  assert.match(build.readinessMessage, /could not be checked/);
  assert.equal(manager.workspaceBuildSetupPressable(), false);
  assert.equal(applied.length, 0);
});

test('a build with no complete plan explicitly checks requirements without a model or draft write', async () => {
  const { manager, build, applied } = readinessBuild();
  build.session.folder.recognition = { verdict: 'project', integration_key: 'reaper' };
  build.session.plan = { ready: false, unavailable: 'provider_not_installed' };
  const draft = JSON.stringify(build.session.draft);
  let reads = 0;
  manager.workspaceBuildTransport = {
    read: async () => {
      reads++;
      return {
        ok: true,
        body: {
          session: {
            ...build.session,
            plan: {
              ...build.session.plan,
              readiness: { model: { state: 'not_checked' } }
            }
          }
        }
      };
    }
  };
  assert.equal(manager.workspaceBuildModelView(), null);
  assert.equal(manager.workspaceBuildCanCheckRequirements(), true);
  await manager.recheckWorkspaceBuild();
  assert.equal(reads, 1);
  assert.equal(applied.length, 1);
  assert.equal(JSON.stringify(build.session.draft), draft);
  assert.equal(manager.workspaceBuildSetupPressable(), false);
});

test('a build recheck reports a lost hold without renewing its selection or replacing its draft', async () => {
  const { manager, build } = readinessBuild();
  const draft = JSON.stringify(build.session.draft);
  manager.workspaceBuildTransport = {
    read: async () => ({
      ok: true,
      body: {
        session: {
          ...build.session,
          plan: null,
          folder_expires_at: new Date(0).toISOString()
        }
      }
    })
  };
  await manager.recheckWorkspaceBuild();
  assert.equal(manager.workspaceBuildFolderSelectionExpired(build), true);
  assert.equal(manager.workspaceBuildSetupPressable(), false);
  assert.equal(JSON.stringify(build.session.draft), draft);
  assert.match(build.readinessMessage, /no longer available/);
});

test('a mismatched observed folder cannot supply another build readiness snapshot', async () => {
  const { manager, build, applied } = readinessBuild();
  manager.workspaceBuildTransport = {
    read: async () => ({
      ok: true,
      body: {
        session: {
          ...build.session,
          folder: { observation: { id: 'another-folder' } }
        }
      }
    })
  };
  await manager.recheckWorkspaceBuild();
  assert.equal(applied.length, 0);
  assert.equal(build.readinessStale, true);
});

test('a canonical replacement folder retires old readiness failure without gating a model-free plan', () => {
  const { manager, build, applied } = readinessBuild();
  manager.rememberWorkspaceBuildSession = () => {};
  manager.isWorkspaceCreator = () => false;
  build.readinessStale = true;
  build.readinessMessage = 'Old check failed';
  manager.adoptWorkspaceBuildSession({ ...build.session, version: 3 });
  assert.equal(build.readinessStale, true, 'an obsolete response cannot clear the guard');
  manager.adoptWorkspaceBuildSession({
    ...build.session,
    version: 5,
    folder: { ...build.session.folder, observation: { id: 'replacement-folder' } },
    plan: { ...build.session.plan, visual: undefined }
  });
  assert.equal(build.readinessStale, false);
  assert.equal(build.readinessMessage, '');
  assert.equal(manager.workspaceBuildSetupPressable(), true);
  assert.equal(applied.length, 1);
});

test('a recognized folder opens its host review directly and edits the shared draft', () => {
  const elements = planReviewElements();
  const rendered = [];
  const manager = loadSessionManager(
    undefined,
    {
      OriFolderPlanLines: {
        setupLinesView: lines => lines,
        renderSetupLines: (list, lines) => rendered.push([list, lines])
      }
    },
    { getElementById: id => elements.get(id) || null, querySelector: () => null }
  );
  manager.workspaceBuild = plannedBuild();
  let collapsed = 0;
  manager.collapseWorkspaceBuild = () => collapsed++;
  const scheduled = [];
  manager.scheduleWorkspaceBuildDraft = () => scheduled.push(elements.get('folderNameInput').value);
  manager.syncWorkspaceBuildPresentation();

  // The plan names the folder it links (the project inside what was attached)
  // and only what still has to be installed.
  assert.equal(elements.get('workspaceBuildDraftTitle').textContent, 'Plan so far');
  assert.equal(
    elements.get('workspaceBuildDraftText').textContent,
    'Music Production Home (new) › Ori Music Demo · Folder: Ori Music Demo · Needs: Music Project Management (install)'
  );
  assert.equal(elements.get('workspaceBuildPlanReview').hidden, false);

  // Returning to review never opens a second draft or the wizard.
  manager.reviewOrEditWorkspaceBuild();
  assert.equal(collapsed, 0);
  assert.equal(elements.get('workspaceBuildPlanReview').hidden, false);
  assert.equal(elements.get('workspaceBuildEditDraftBtn').attributes['aria-expanded'], 'true');
  assert.equal(rendered.at(-1)[0], elements.get('workspaceBuildPlanReviewLines'));
  assert.equal(rendered.at(-1)[1][0].name, 'Creates Home “Music Production Home”');
  assert.equal(elements.get('workspaceBuildPlanDescription').value, 'Demos for the next release.');
  assert.equal(elements.get('workspaceBuildPlanReviewWhy').hidden, false);

  // A name typed there is the wizard's name: the draft is saved as a wizard
  // edit, and the plan line follows it.
  elements.get('workspaceBuildPlanName').value = 'Summer Demos';
  manager.noteWorkspaceBuildPlanEdit(elements.get('workspaceBuildPlanName'), 'folderNameInput');
  assert.equal(elements.get('folderNameInput').value, 'Summer Demos');
  assert.deepEqual(scheduled, ['Summer Demos']);
  assert.match(
    elements.get('workspaceBuildDraftText').textContent,
    /› Summer Demos · Folder: Ori Music Demo/
  );

  // Optional conversation keeps the plan; ready prerequisites update in place.
  manager.refineWorkspaceBuildFolder();
  assert.equal(elements.get('workspaceBuildPlanReview').hidden, true);
  manager.workspaceBuild.session.plan.needs[1].state = 'ready';
  manager.syncWorkspaceBuildPresentation();
  assert.equal(
    elements.get('workspaceBuildDraftText').textContent,
    'Music Production Home (new) › Summer Demos · Folder: Ori Music Demo'
  );

  // An unavailable recognized plan stays constrained, not a generic wizard.
  manager.workspaceBuild.session.plan.ready = false;
  manager.reviewOrEditWorkspaceBuild();
  assert.equal(collapsed, 0);
  manager.syncWorkspaceBuildPresentation();
  assert.equal(elements.get('workspaceBuildPlanReview').hidden, false);
  assert.equal(elements.get('workspaceBuildDraftSummary').hidden, true);
});

function prepareProposalWizard() {
  const fixture = prepareModeWizard();
  const { manager } = fixture;
  const activity = [];
  const pane = manager.workspaceBuildPane();
  pane.setSuggestion = value => activity.push(value);
  pane.setFolderBusy = () => {};
  pane.focusComposer = () => {
    throw new Error('Automatic attachment stole focus');
  };
  manager.workspaceBuildPane = () => pane;
  manager.syncWorkspaceBuildPresentation = () => {};
  manager.refreshWorkspaceReview = () => {};
  manager.workspaceBuild.session = {
    id: 'b-1',
    version: 3,
    status: 'open',
    context_version: 2,
    draft: {},
    folder: { observation: { id: 'obs-1', folder: 'Downloads' } },
    proposal: { id: 'proposal-1', attempt: 0, status: 'pending', context_version: 2 }
  };
  return { ...fixture, activity, pane };
}

test('folder proposal admission is deduplicated and never sends composer text or Auto', async () => {
  const { manager, activity } = prepareProposalWizard();
  const reply = deferredBuildResult();
  const requests = [],
    applied = [];
  manager.workspaceBuildApi = () => ({
    turn: (_id, body) => {
      requests.push(body);
      return reply.promise;
    }
  });
  manager.applyWorkspaceBuildSession = async (session, options) => {
    applied.push(options);
    manager.workspaceBuild.session = session;
  };
  const pending = manager.suggestWorkspaceBuildFolder();
  await manager.suggestWorkspaceBuildFolder();
  await Promise.resolve();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].intent, 'suggest_folder');
  assert.equal(requests[0].attempt, 1);
  assert.equal(requests[0].text, undefined);
  assert.equal(requests[0].auto, undefined);
  assert.match(activity[0].message, /Suggesting/);
  reply.resolve({
    ok: true,
    body: {
      session: {
        ...manager.workspaceBuild.session,
        version: 5,
        create_now: true,
        proposal: { id: 'proposal-1', attempt: 1, status: 'ready' }
      }
    }
  });
  await pending;
  assert.equal(applied[0].proposal, true);
  await manager.suggestWorkspaceBuildFolder();
  assert.equal(requests.length, 1, 'a rerender/resume must not admit another suggestion');
});

test('a lost suggestion response replays its exact attempt before offering a new retry', async () => {
  const { manager } = prepareProposalWizard();
  const requests = [];
  manager.workspaceBuildApi = () => ({
    turn: async (_id, body) => {
      requests.push({ ...body });
      if (requests.length === 1) throw new Error('lost response');
      return {
        ok: true,
        body: {
          session: {
            ...manager.workspaceBuild.session,
            version: 5,
            proposal: { id: 'proposal-1', attempt: body.attempt, status: 'failed' }
          }
        }
      };
    }
  });
  manager.applyWorkspaceBuildSession = async session => {
    manager.workspaceBuild.session = session;
  };
  await manager.suggestWorkspaceBuildFolder();
  await manager.suggestWorkspaceBuildFolder({ retry: true });
  await manager.suggestWorkspaceBuildFolder({ retry: true });
  assert.deepEqual(
    requests.map(request => request.attempt),
    [1, 1, 2]
  );
  assert.deepEqual(
    requests.map(request => request.retry),
    [false, false, true]
  );
});

test('a delayed suggestion is ignored after manual mode, without reviving the modal', async () => {
  const { manager, nameInput } = prepareProposalWizard();
  const reply = deferredBuildResult();
  const pauses = [];
  manager.workspaceBuildApi = () => ({
    turn: () => reply.promise,
    pause: async (_id, body) => {
      pauses.push(body);
      return { ok: true };
    }
  });
  let applied = 0;
  manager.applyWorkspaceBuildSession = async () => {
    applied++;
  };
  const pending = manager.suggestWorkspaceBuildFolder();
  await Promise.resolve();
  manager.collapseWorkspaceBuild();
  nameInput.value = 'My manual name';
  reply.resolve({ ok: true, body: buildReply().body });
  await pending;
  assert.equal(applied, 0);
  assert.equal(pauses.length, 1);
  assert.equal(pauses[0].proposal_id, 'proposal-1');
  assert.equal(nameInput.value, 'My manual name');
});

test('a refused placement pick recovers only its attachment version and fences other-tab material edits', async () => {
  for (const changedElsewhere of ['none', 'draft', 'team']) {
    const { manager } = prepareProposalWizard();
    const build = manager.workspaceBuild;
    build.placement = {};
    build.session.proposal = null;
    build.session.placement_source = { offer_id: 'source' };
    build.session.draft = { name: 'My draft' };
    const latest = {
      ...build.session,
      version: 5,
      draft: { name: changedElsewhere === 'draft' ? 'Another tab' : 'My draft' },
      team_state:
        changedElsewhere === 'team'
          ? { role_fills: [{ name: 'Another choice' }] }
          : build.session.team_state
    };
    let reads = 0,
      adopted = 0,
      conflicts = 0;
    manager.workspaceBuildApi = () => ({
      folder: async () => ({
        ok: false,
        status: 409,
        body: { code: 'folder', error: 'Incompatible folder.' }
      }),
      read: async id => {
        assert.equal(id, 'b-1');
        reads++;
        return { ok: true, body: { session: latest } };
      }
    });
    manager.adoptWorkspaceBuildSession = session => {
      adopted++;
      build.session = session;
    };
    manager.adoptWorkspaceBuildConflict = () => {
      conflicts++;
    };
    manager.suggestWorkspaceBuildFolder = () => assert.fail('placement invoked inference');
    await manager.attachWorkspaceBuildFolder({ mode: 'picker' });
    assert.equal(reads, 1);
    assert.equal(adopted, changedElsewhere === 'none' ? 1 : 0);
    assert.equal(conflicts, changedElsewhere === 'none' ? 0 : 1);
    assert.equal(build.session.folder.observation.id, 'obs-1');
    assert.equal(build.folderPending, false);
    assert.equal(build.placement.message, 'Incompatible folder.');
  }
});

// The pane's folder choice starts an agent on the folder (the one card every
// entry shows): the build is never sent the folder and no suggestion runs.
function prepareFolderAgentPane() {
  const fixture = prepareProposalWizard();
  const { manager, pane, nodes, window } = fixture;
  const host = new BuildNode('section', 'workspaceBuildFolderAgent');
  host.hidden = true;
  nodes.set('workspaceBuildFolderAgent', host);
  const statuses = [];
  let closed = 0;
  pane.folderChooserStatus = (message, failed = false) => statuses.push([message, failed]);
  pane.closeFolderChooser = () => {
    closed++;
  };
  pane.setFolderPathBusy = () => {};
  manager.workspaceBuildApi = () => ({
    folder: () => assert.fail('the folder must not be attached to the build')
  });
  manager.suggestWorkspaceBuildFolder = () => assert.fail('no folder suggestion runs');
  const mounts = [];
  const events = [];
  window.dispatchEvent = event => events.push(event);
  window.CustomEvent = class {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  return { ...fixture, host, statuses, mounts, events, closedCount: () => closed };
}

test('a folder chosen in the pane shows the one folder card and never reaches the build', async () => {
  for (const [detail, body] of [
    [{ mode: 'chip', chip: 'downloads' }, { chip: 'downloads' }],
    [{ mode: 'picker' }, { picker: true }],
    [{ mode: 'path', path: '/Users/me/Songs' }, { selection_token: 'tok-1' }]
  ]) {
    const fixture = prepareFolderAgentPane();
    const { manager, window, host, mounts } = fixture;
    manager.selectWorkspaceBuildFolderPath = async path => {
      assert.equal(path, '/Users/me/Songs');
      return 'tok-1';
    };
    window.FolderAgentCard = {
      mountFolderAgentChoice: async (target, sent) => {
        mounts.push(sent);
        assert.equal(target, host);
        return { card: { title: 'Hire an agent for Songs' } };
      }
    };
    await manager.attachWorkspaceBuildFolder(detail);
    assert.equal(JSON.stringify(mounts), JSON.stringify([body]));
    assert.equal(fixture.closedCount(), 1);
    assert.equal(manager.workspaceBuild.folderAgentPending, false);
    assert.equal(manager.workspaceBuild.session.folder.observation.id, 'obs-1');
  }
});

test('one pane pick at a time; Start announces the new workspace to Home and the map', async () => {
  const fixture = prepareFolderAgentPane();
  const { manager, window, events } = fixture;
  const choosing = deferredBuildResult();
  let calls = 0;
  window.FolderAgentCard = {
    mountFolderAgentChoice: async (_host, _body, options) => {
      calls++;
      await choosing.promise;
      options.onStarted({ workspace_id: 'ws-songs' });
      return { card: {} };
    }
  };
  const pending = manager.attachWorkspaceBuildFolder({ mode: 'picker' });
  await manager.attachWorkspaceBuildFolder({ mode: 'picker' });
  choosing.resolve();
  await pending;
  assert.equal(calls, 1);
  assert.equal(manager.workspaceBuild.folderAgentStarted, true);
  assert.equal(events[0].detail.built, true);
  assert.deepEqual(
    events.map(event => [event.type, event.detail?.workspaceID || event.detail?.workspaceId]),
    [
      ['ori:folder-agent-started', 'ws-songs'],
      ['ori:workspaces-changed', 'ws-songs']
    ]
  );
});

test('a refused or cancelled pane pick says so on the chooser and draws nothing after close', async () => {
  const refused = prepareFolderAgentPane();
  refused.window.FolderAgentCard = {
    mountFolderAgentChoice: async () => ({ error: 'That folder is not on this computer' })
  };
  await refused.manager.attachWorkspaceBuildFolder({ mode: 'chip', chip: 'desktop' });
  assert.deepEqual(refused.statuses.at(-1), ['That folder is not on this computer', true]);
  assert.equal(refused.closedCount(), 0);

  const closing = prepareFolderAgentPane();
  const reply = deferredBuildResult();
  let active;
  closing.window.FolderAgentCard = {
    mountFolderAgentChoice: async (_host, _body, options) => {
      await reply.promise;
      active = options.isActive();
      return { card: {} };
    }
  };
  closing.manager.hideWorkspaceCreatorModal = () => {};
  const pending = closing.manager.attachWorkspaceBuildFolder({ mode: 'picker' });
  await closing.manager.guardWorkspaceBuildClose({ preventDefault() {} });
  closing.manager.workspaceBuild.closing = true;
  reply.resolve();
  await pending;
  assert.equal(active, false);
  assert.equal(closing.closedCount(), 0);
});

test('without the folder card module the pane says folders cannot be added', async () => {
  const { manager, statuses } = prepareFolderAgentPane();
  await manager.attachWorkspaceBuildFolder({ mode: 'picker' });
  assert.deepEqual(statuses, [
    ['Folders can’t be added right now. Your draft is unchanged.', true]
  ]);
});

test('a proposal waiting for its draft flush cannot start after close is committed', async () => {
  const { manager } = prepareProposalWizard();
  const flushed = deferredBuildResult();
  manager.flushWorkspaceBuildDraft = () => flushed.promise;
  manager.workspaceBuildApi = () => ({
    turn: () => {
      throw new Error('admitted after close');
    }
  });
  const pending = manager.suggestWorkspaceBuildFolder();
  manager.workspaceBuild.closeReady = true;
  flushed.resolve();
  await pending;
  assert.equal(manager.workspaceBuild.suggestionRequest, undefined);
});

test('Change folder Escape returns to its review, but optional chat and obsolete choosers do not', () => {
  const { manager, pane, nodes } = prepareProposalWizard();
  const build = manager.workspaceBuild;
  let focused = 0;
  nodes.set('workspaceBuildFolderChange', { focus: () => focused++ });
  let choosing = true;
  pane.folderChooserOpen = () => choosing;
  pane.closeFolderChooser = () => {
    choosing = false;
  };
  build.refining = true;
  build.returnAfterFolderChoice = true;
  assert.equal(manager.consumeWorkspaceBuildEscape(), true);
  assert.equal(build.refining, false);
  assert.equal(focused, 1);
  build.refining = true; // explicitly opened from optional conversation
  choosing = true;
  manager.consumeWorkspaceBuildEscape();
  assert.equal(build.refining, true);
  assert.equal(focused, 1);
  manager.finishWorkspaceBuildFolderChoice({ returnAfterFolderChoice: true }, { focus: true });
  assert.equal(build.refining, true);
  assert.equal(focused, 1);
});

test('review Save my draft restores a visible control without taking later focus', async () => {
  for (const movedFocus of [false, true]) {
    const { manager, nodes, document, nameInput } = prepareProposalWizard();
    const save = { id: 'workspaceBuildFolderSave' };
    const later = { id: 'later-control' };
    let focused = 0;
    nodes.set('workspaceBuildFolderReview', { contains: node => node === save });
    nodes.set('workspaceBuildPlanName', { focus: () => focused++ });
    document.activeElement = save;
    manager.performWorkspaceBuildAction = async () => {
      document.activeElement = movedFocus ? later : document.body;
    };
    await manager.runWorkspaceBuildAction('sync_again');
    assert.equal(focused, movedFocus ? 0 : 1);
    assert.notEqual(document.activeElement, nameInput);
  }
});

test('proposal application restores explicit empty fields after blueprint prefill and cannot create', async () => {
  const { manager, window, nameInput } = prepareProposalWizard();
  nameInput.value = '';
  manager.markWorkspaceBuildEdited('name');
  manager.collectCreatePayload = () => ({ payload: { name: '', description: 'Kept purpose' } });
  window.WorkspaceCreatorState = { buildPatchFromSession: session => ({ ...session.draft }) };
  const patches = [];
  manager.applyBuildPatchToWizard = async patch => {
    patches.push(patch);
  };
  manager.advanceWorkspaceBuildWizard = () => {};
  manager.createFromWorkspaceBuild = async () => {
    throw new Error('proposal created');
  };
  await manager.applyWorkspaceBuildSession(
    {
      ...manager.workspaceBuild.session,
      version: 5,
      create_now: true,
      applied: ['blueprint', 'name'],
      draft: { name: 'Wrong', template_id: 'code-project' }
    },
    { proposal: true }
  );
  assert.equal(patches[0].name, '');
  assert.equal(patches[0].template_id, 'code-project');
});

test('folder review shows the actual effective team and constrains recognized plans', async () => {
  const { manager, nodes, window } = prepareProposalWizard();
  for (const id of [
    'workspaceBuildFolderPurpose',
    'workspaceBuildFolderTeam',
    'workspaceBuildFolderIdentity',
    'workspaceBuildFolderReviewPath',
    'workspaceBuildFolderPathDetails',
    'workspaceBuildFolderPlacement',
    'workspaceBuildFolderPurposeEdit',
    'workspaceBuildFolderTeamEdit',
    'workspaceBuildFolderPlacementEdit',
    'workspaceBuildFolderGoalField'
  ])
    nodes.set(id, new BuildNode('div', id));
  manager.workspaceBuild.session.folder = {
    observation: { folder: 'Same-named folder', files: 3 }
  };
  manager.workspaceBuild.session.folder_path = '/synthetic/<same-named-folder>';
  manager.workspaceBuildGateProblem = () => '';
  window.ProjectTemplateCard = { getSelectedTemplate: () => ({ name: 'Research' }) };
  manager.teamView = () => ({
    planStatus: 'ready',
    roleRoster: {
      total_count: 1,
      roles: [{ label: 'Researcher', state: 'filled', agent: { name: '<saved teammate>' } }]
    }
  });
  manager.syncWorkspaceBuildFolderReview();
  assert.equal(nodes.get('workspaceBuildFolderTeam').textContent, 'Researcher: <saved teammate>');
  assert.equal(nodes.get('workspaceBuildFolderTeam').children.length, 0);
  assert.equal(nodes.get('workspaceBuildFolderPathDetails').hidden, false);
  assert.equal(
    nodes.get('workspaceBuildFolderReviewPath').textContent,
    '/synthetic/<same-named-folder>'
  );
  assert.equal(nodes.get('workspaceBuildFolderReviewPath').children.length, 0);
  assert.equal(nodes.get('workspaceBuildFolderPurposeEdit').hidden, false);
  manager.workspaceBuild.session.plan = { ready: true, home: { name: 'Music Production Home' } };
  manager.workspaceBuild.session.folder.recognition = {
    verdict: 'project',
    blueprint_label: 'REAPER Song'
  };
  manager.syncWorkspaceBuildFolderReview();
  assert.match(nodes.get('workspaceBuildFolderPurpose').textContent, /REAPER Song.*fixed/);
  assert.equal(nodes.get('workspaceBuildFolderTeamEdit').hidden, true);
  assert.equal(nodes.get('workspaceBuildFolderGoalField').hidden, true);
  assert.equal(nodes.get('workspaceBuildFolderPlacement').textContent, 'Music Production Home');
  // A plan that names a hire titles the review with it, shows its agent and
  // question (drawn by the pane), and is pressed as Hire and build.
  for (const id of [
    'workspaceBuildPlanReviewTitle',
    'workspaceBuildPlanReviewSetup',
    'workspaceBuildFolderEffects',
    'workspaceBuildPlanReviewHire'
  ])
    nodes.set(id, new BuildNode('div', id));
  const pane = manager.workspaceBuildPane;
  const hosts = [];
  const hire = {
    confirmLabel: 'Hire & build',
    headline: [
      { text: 'Hire ' },
      { text: 'Song Assistant' },
      { text: ' for ' },
      { text: 'Ori Music Demo' }
    ]
  };
  manager.workspaceBuildPane = () => ({
    ...pane?.(),
    renderReviewHire: host => (hosts.push(host), hire)
  });
  manager.workspaceBuild.session.plan.hire = { mode: 'create', agent_name: 'Song Assistant' };
  manager.syncWorkspaceBuildFolderReview();
  assert.equal(hosts.at(-1), nodes.get('workspaceBuildPlanReviewHire'));
  assert.equal(
    nodes.get('workspaceBuildPlanReviewTitle').textContent,
    'Hire Song Assistant for Ori Music Demo'
  );
  assert.equal(nodes.get('workspaceBuildPlanReviewSetup').textContent, 'Hire & build');
  assert.match(nodes.get('workspaceBuildFolderEffects').textContent, /^Only Hire & build runs/);
  manager.workspaceBuildPane = pane;
  delete manager.workspaceBuild.session.plan.hire;
  manager.workspaceBuild.session.plan.ready = false;
  manager.syncWorkspaceBuildFolderReview();
  assert.equal(nodes.get('workspaceBuildFolderTeamEdit').hidden, true);
  let prerequisites = 0;
  manager.refineWorkspaceBuildFolder = () => prerequisites++;
  manager.createFromWorkspaceBuild = () => {
    throw new Error('generic fallback');
  };
  await manager.actOnWorkspaceBuildFolderReview();
  assert.equal(prerequisites, 1);
});

test('generic folder actions open review rather than claiming consent to create; recognized plans keep their own effects', () => {
  const { manager, nodes, window } = prepareProposalWizard();
  for (const id of [
    'workspaceBuildFolderPurpose',
    'workspaceBuildFolderTeam',
    'workspaceBuildPlanReviewSetup',
    'workspaceBuildFolderPurposeEdit',
    'workspaceBuildFolderTeamEdit',
    'workspaceBuildFolderPlacementEdit',
    'workspaceBuildFolderGoalField'
  ])
    nodes.set(id, new BuildNode('div', id));
  manager.workspaceBuild.session.folder = { observation: { folder: 'elite_school', files: 3 } };
  manager.workspaceBuildGateProblem = () => '';
  window.ProjectTemplateCard = { getSelectedTemplate: () => ({ name: 'Code Project' }) };
  let roleRoster = {
    total_count: 1,
    created_count: 0,
    auto_created_count: 1,
    roles: [{ label: 'Development Assistant', state: 'filled', agent: { name: 'Dev' } }]
  };
  manager.teamView = () => ({ planStatus: 'ready', roleRoster, roster: [{ name: 'Ask Ori' }] });
  const action = () => nodes.get('workspaceBuildPlanReviewSetup').textContent;

  manager.syncWorkspaceBuildFolderReview();
  assert.equal(action(), 'Review & place workspace');

  // A draft that creates nobody (Ask Ori reused, or saved agents attached).
  roleRoster = { total_count: 0, created_count: 0, auto_created_count: 0, roles: [] };
  manager.syncWorkspaceBuildFolderReview();
  assert.equal(action(), 'Review & place workspace');

  // A recognized plan that names a hire keeps its own label.
  roleRoster = { ...roleRoster, created_count: 1 };
  manager.workspaceBuild.session.plan = {
    ready: true,
    hire: { mode: 'create', agent_name: 'Song Assistant' }
  };
  manager.workspaceBuild.session.folder.recognition = { verdict: 'project' };
  manager.syncWorkspaceBuildFolderReview();
  assert.equal(action(), 'Hire & build');
});

test('changing purpose cannot refill earlier explicitly cleared name or description', () => {
  const { manager, nameInput, nodes } = prepareProposalWizard();
  const descriptionInput = nodes.get('folderDescriptionInput');
  for (const [input, field, attr] of [
    [nameInput, 'name', 'autofillName'],
    [descriptionInput, 'description', 'autofillDescription']
  ]) {
    input.value = '';
    manager.markWorkspaceBuildEdited(field);
    manager.prefillTemplateValue(input, 'New blueprint default', attr);
    assert.equal(input.value, '');
  }
});

test('an explicitly cleared goal is not refilled from the description by a proposal', async () => {
  const { manager, nodes } = loadBuildWizard();
  const goal = new BuildNode('textarea', 'folderGoalInput');
  nodes.set('folderGoalInput', goal);
  manager.workspaceBuild.editedFields = new Set(['goal']);
  manager.mirroredWorkspaceGoal = () => 'Automatic description mirror';
  await manager.applyBuildPatchToWizard({ mission: '' }, 'Assistant');
  assert.equal(goal.value, '');
  assert.equal(goal.dataset.goalEdited, '1');
});

test('a saved cross-tab owned value wins over an untouched local control', async () => {
  const { manager, window } = prepareProposalWizard();
  manager.collectCreatePayload = () => ({ payload: { name: 'Old local display' } });
  window.WorkspaceCreatorState = { buildPatchFromSession: () => ({}) };
  let applied;
  manager.applyBuildPatchToWizard = async patch => {
    applied = patch;
  };
  manager.advanceWorkspaceBuildWizard = () => {};
  await manager.applyWorkspaceBuildSession(
    {
      ...manager.workspaceBuild.session,
      version: 7,
      edited_fields: { name: 6 },
      draft: { name: 'Saved in the other tab' }
    },
    { proposal: true }
  );
  assert.equal(applied.name, 'Saved in the other tab');
});

test('a draft conflict blocks later debounce and forced-close saves until explicit retry', async () => {
  const { manager } = prepareProposalWizard();
  let sends = 0;
  const newer = { ...manager.workspaceBuild.session, version: 9 };
  manager.workspaceBuildApi = () => ({
    draft: async () => {
      sends++;
      return { status: 409, body: { code: 'version' } };
    },
    create: async () => ({ body: { session: newer } })
  });
  manager.workspaceBuildDraftBody = () => ({ draft: { name: 'Kept edit' } });
  manager.workspaceBuild.draftUser = true;
  const flush = loadSessionManager().flushWorkspaceBuildDraft.bind(manager);
  await flush();
  await flush();
  await flush({ force: true });
  assert.equal(sends, 1);
  assert.equal(manager.workspaceBuild.draftConflict, true);
  assert.equal(manager.workspaceBuild.draftUser, true);
});

test('agent and Map subflows retain the same draft without setting a lifecycle close latch', () => {
  const { manager, nodes } = prepareProposalWizard();
  const modal = new BuildNode('div', 'addFolderModal');
  nodes.set('addFolderModal', modal);
  manager.workspaceBuild.draftUser = true;
  manager.pauseWorkspaceBuildSuggestion = () => {
    throw new Error('subflow treated as close');
  };
  for (const flag of ['suspendedForAgentSetup', 'suspendedForMapPlacement']) {
    modal.dataset[flag] = 'true';
    manager.guardWorkspaceBuildClose({
      preventDefault() {
        throw new Error('blocked subflow');
      }
    });
    delete modal.dataset[flag];
  }
  assert.equal(manager.workspaceBuild.closeReady, undefined);
});

test('closing pauses inference and saves the kept draft before destroying controls', async () => {
  const { manager } = prepareProposalWizard();
  const order = [];
  manager.workspaceBuild.suggestionRequest = { id: 'proposal-1', attempt: 1, contextVersion: 2 };
  manager.workspaceBuild.draftUser = true;
  manager.workspaceBuildApi = () => ({
    pause: async () => {
      order.push('pause');
      return { ok: true, body: { paused: true } };
    }
  });
  manager.flushWorkspaceBuildDraft = async options => {
    assert.equal(options.force, true);
    order.push('save');
  };
  manager.hideWorkspaceCreatorModal = () => order.push('hide');
  await manager.guardWorkspaceBuildClose({ preventDefault: () => order.push('prevent') });
  assert.deepEqual(order, ['prevent', 'pause', 'save', 'hide']);
  assert.equal(manager.workspaceBuild.closeReady, true);
});

test('a close save conflict keeps edits visible rather than tearing down the dialog', async () => {
  const { manager, lines, nameInput } = prepareProposalWizard();
  nameInput.value = 'Kept local name';
  manager.workspaceBuild.draftUser = true;
  manager.workspaceBuildApi = () => ({
    pause: async () => ({ ok: true, body: { paused: false } })
  });
  manager.hideWorkspaceCreatorModal = () => {
    throw new Error('closed over conflict');
  };
  await manager.guardWorkspaceBuildClose({ preventDefault() {} });
  assert.equal(nameInput.value, 'Kept local name');
  assert.equal(manager.workspaceBuild.closeReady, undefined);
  assert.match(lines.at(-1), /save conflict/);
});
