import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  upgradeView,
  emailStatusView,
  emailSetupView,
  chipStateLabel,
  replyProposalView,
  followUpView,
  followUpCategoryLabel,
  journalPromptView,
  journalRequested,
  journalSavedMessage,
  hqWorkspaceRootView,
  hqBuildTarget,
  hqBuildAssistantCopy,
  hqBuildRequestPayload,
  hqRequestOutcome,
  hqRequestID,
  clearHQRequestID,
  checkHQSetup,
  hqFolderConflictView,
  submitHQFolderChange,
  submitReviewedHQ
} from './personal-hq-onboarding.js';

test('HQ outcome distinguishes refusal, unknown, partial, stale and verified identity', () => {
  assert.equal(hqRequestOutcome(null, null, 'invalid_hq_setup_request'), 'refused');
  assert.equal(hqRequestOutcome(null, null, 'hq_setup_conflict'), 'uncertain');
  assert.equal(hqRequestOutcome(null, null, 'hq_setup_unavailable'), 'uncertain');
  assert.equal(
    hqRequestOutcome({ state: 'provisioning_hq' }, null, 'invalid_hq_setup_request'),
    'paused'
  );
  const active = { state: 'active', hq_workspace_id: 'hq' };
  assert.equal(hqRequestOutcome(active, null), 'stale');
  assert.equal(
    hqRequestOutcome(active, { valid: true, workspace: { id: 'wrong', folder_slug: 'other' } }),
    'stale'
  );
  assert.equal(
    hqRequestOutcome(active, { valid: true, workspace: { id: 'hq', folder_slug: 'my-hq' } }),
    'ready'
  );
});

test('request identity survives unavailable browser storage until canonical success', () => {
  const storage = {
    getItem() {
      throw new Error('off');
    },
    setItem() {
      throw new Error('off');
    },
    removeItem() {
      throw new Error('off');
    }
  };
  clearHQRequestID(storage);
  const id = hqRequestID(storage);
  assert.equal(hqRequestID(storage), id);
  clearHQRequestID(storage);
  assert.notEqual(hqRequestID(storage), id);
  clearHQRequestID(storage);
});

test('lost responses reconcile canonical HQ and an uncertain retry keeps exact reviewed bytes', async () => {
  const previousWindow = globalThis.window;
  const previousFetch = globalThis.fetch;
  const previousEvent = globalThis.CustomEvent;
  const sent = [];
  let active = false;
  const building = [];
  globalThis.window = {
    location: { pathname: '/', search: '' },
    dispatchEvent() {},
    PersonalAssistantPanel: { setHQBuilding: value => building.push(value) }
  };
  globalThis.CustomEvent = class {
    constructor(name, detail) {
      this.type = name;
      this.detail = detail;
    }
  };
  globalThis.fetch = async (url, options = {}) => {
    if (options.method === 'POST') {
      sent.push(options.body);
      if (sent.length === 2) active = true;
      throw new Error('injected lost response');
    }
    return {
      ok: true,
      json: async () =>
        url === '/api/personal-assistant'
          ? {
              personal_assistant: {
                state: active ? 'active' : 'needs_hq',
                hq_workspace_id: active ? 'hq' : ''
              }
            }
          : { status: { valid: true, workspace: { id: 'hq', folder_slug: 'hq' } } }
    };
  };
  try {
    const target = hqBuildTarget({ state: 'needs_hq', state_version: 2 });
    const first = await submitReviewedHQ(target, { name: 'Reviewed', notes: { include: false } });
    assert.equal(first.outcome, 'uncertain');
    const retry = await submitReviewedHQ(target, { name: 'Must not replace confirmed request' });
    assert.equal(retry.outcome, 'ready');
    assert.equal(sent.length, 2);
    assert.deepEqual(building, [true, false, true, false]);
    assert.equal(sent[0], sent[1]);
    assert.equal(JSON.parse(sent[1]).name, 'Reviewed');
  } finally {
    globalThis.window = previousWindow;
    globalThis.fetch = previousFetch;
    globalThis.CustomEvent = previousEvent;
  }
});

test('reload reads the saved conflict; each new suggestion needs its own confirmation', async () => {
  const previous = { window: globalThis.window, fetch: globalThis.fetch };
  const relationship = { state: 'provisioning_hq', state_version: 3 };
  const initial = {
    requested_slug: 'my-hq',
    suggested_slug: 'my-hq-3',
    request_id: 'server-owned',
    if_version: 3,
    review: 'a'.repeat(64)
  };
  const posts = [];
  globalThis.window = { location: { pathname: '/', search: '' }, dispatchEvent() {} };
  globalThis.fetch = async (url, options) => {
    if (options.method === 'POST') {
      assert.equal(url, '/api/personal-assistant/hq/folder');
      posts.push(JSON.parse(options.body));
      if (posts.length === 1)
        return {
          ok: false,
          json: async () => ({
            code: 'hq_folder_conflict',
            durable_result: relationship,
            folder_conflict: { ...initial, suggested_slug: 'my-hq-4' }
          })
        };
      return {
        ok: true,
        json: async () => ({
          personal_assistant: { state: 'active', hq_workspace_id: 'hq-1' }
        })
      };
    }
    return {
      ok: true,
      json: async () =>
        url === '/api/personal-assistant/hq/folder'
          ? { folder_conflict: initial }
          : url === '/api/personal-assistant'
            ? { personal_assistant: relationship }
            : { status: { valid: true, workspace: { id: 'hq-1', folder_slug: 'my-hq-4' } } }
    };
  };
  try {
    const loaded = await checkHQSetup();
    const view = hqFolderConflictView(loaded.personal_assistant, loaded.folder_conflict);
    assert.match(view.detail, /my-hq-3.*HQ name and Daily Brief/);
    assert.doesNotMatch(view.detail, /Notes/);
    assert.equal(posts.length, 0, 'a reload must not mutate the saved setup');
    const collided = await submitHQFolderChange(view.change);
    assert.deepEqual(posts, [
      { request_id: 'server-owned', if_version: 3, folder_slug: 'my-hq-3', review: initial.review }
    ]);
    const next = hqFolderConflictView(collided.personal_assistant, collided.folder_conflict);
    assert.equal(next.change.folder_slug, 'my-hq-4');
    assert.equal(posts.length, 1, 'showing the new suggestion is not confirmation');
    const finished = await submitHQFolderChange(next.change);
    assert.equal(finished.outcome, 'ready');
    assert.equal(finished.hq.workspace.folder_slug, 'my-hq-4');
  } finally {
    Object.assign(globalThis, previous);
  }
});

test('hqBuildTarget routes a hired assistant with no home base to the PAF endpoint', () => {
  const target = hqBuildTarget({
    state: 'needs_hq',
    display_name: 'Atlas',
    state_version: 4
  });
  assert.equal(target.paf, true);
  assert.equal(target.endpoint, '/api/personal-assistant/hq');
  assert.equal(target.stateVersion, 4);
  assert.equal(target.assistantName, 'Atlas');
  assert.equal(target.resuming, false);
});

test('hqBuildTarget treats a resumable setup as the same endpoint, marked resuming', () => {
  const target = hqBuildTarget({
    state: 'provisioning_hq',
    display_name: 'Atlas',
    state_version: 6
  });
  assert.equal(target.paf, true);
  assert.equal(target.endpoint, '/api/personal-assistant/hq');
  assert.equal(target.resuming, true);
});

test('hqBuildTarget keeps every other state on the unchanged legacy endpoint', () => {
  for (const state of ['active', 'paused', 'needs_hire', 'hiring', 'repair_needed', '']) {
    const target = hqBuildTarget({ state, display_name: 'Atlas', state_version: 9 });
    assert.equal(target.paf, false, `${state} was routed to the PAF endpoint`);
    assert.equal(target.endpoint, '/api/personal-hq/setup');
    assert.equal(target.stateVersion, 0);
  }
  // An unreadable relationship falls back to legacy, which creates a workspace
  // without claiming to attach an assistant to it.
  assert.equal(hqBuildTarget(null).endpoint, '/api/personal-hq/setup');
  assert.equal(hqBuildTarget(undefined).paf, false);
});

test('hqBuildAssistantCopy names new setup and explains a confirmed setup resume', () => {
  const copy = hqBuildAssistantCopy(hqBuildTarget({ state: 'needs_hq', display_name: 'Atlas' }));
  assert.equal(copy.show, true);
  assert.match(copy.title, /Build Atlas’s Personal HQ/);
  assert.match(copy.intro, /becomes Atlas’s Personal HQ/);
  assert.match(copy.intro, /Nothing is created until you confirm/);
  assert.equal(copy.submitLabel, 'Build My HQ');

  const resuming = hqBuildAssistantCopy(
    hqBuildTarget({ state: 'provisioning_hq', display_name: 'Atlas' })
  );
  assert.match(resuming.intro, /settings you already confirmed/);
  assert.equal(resuming.submitLabel, 'Resume setup');
});

test('hqBuildAssistantCopy falls back to a neutral subject and hides on legacy', () => {
  const unnamed = hqBuildAssistantCopy(hqBuildTarget({ state: 'needs_hq' }));
  assert.match(unnamed.title, /Build Your assistant’s Personal HQ/);
  assert.doesNotMatch(unnamed.intro, /undefined|null/);
  assert.equal(hqBuildAssistantCopy(hqBuildTarget({ state: 'active' })).show, false);
  assert.equal(hqBuildAssistantCopy(null).show, false);
});

test('hqBuildRequestPayload adds a request id for new setup and sends only resume mode for recovery', () => {
  const form = {
    name: 'Command Post',
    timezone: 'America/New_York',
    schedule_days: ['mon'],
    schedule_time: '07:30',
    scope: 'all',
    include_future_workspaces: true,
    notify_on_ready: false
  };
  const paf = hqBuildRequestPayload(
    hqBuildTarget({ state: 'needs_hq', display_name: 'Atlas', state_version: 4 }),
    form,
    ' hq-request-1 '
  );
  assert.equal(paf.request_id, 'hq-request-1');
  assert.equal(paf.if_version, 4);
  assert.equal(paf.name, 'Command Post');
  assert.equal(paf.schedule_time, '07:30');
  // The client never names assistant, profile, workspace, or instance identity.
  for (const key of [
    'assistant_id',
    'global_agent_profile_name',
    'hq_workspace_id',
    'hq_entry_agent_instance_id',
    'user_id'
  ]) {
    assert.equal(key in paf, false, `payload carried ${key}`);
  }

  const resume = hqBuildRequestPayload(
    hqBuildTarget({ state: 'provisioning_hq', display_name: 'Atlas', state_version: 6 }),
    form,
    'ignored-client-request'
  );
  assert.deepEqual(resume, { mode: 'resume' });

  // The legacy body is byte-for-byte the form, with nothing added.
  const legacy = hqBuildRequestPayload(hqBuildTarget({ state: 'active' }), form, 'hq-request-1');
  assert.deepEqual(legacy, form);
  assert.equal('request_id' in legacy, false);
  assert.equal('if_version' in legacy, false);
});

test('hqBuildRequestPayload keeps the form as the only source of HQ fields', () => {
  // The Daily Brief rhythm lives here now, so whatever the form collected must
  // reach the server unaltered.
  const form = { name: 'HQ', schedule_days: ['sat', 'sun'], schedule_time: '19:00' };
  const payload = hqBuildRequestPayload(
    hqBuildTarget({ state: 'needs_hq', state_version: 1 }),
    form,
    'hq-1'
  );
  assert.deepEqual(payload.schedule_days, ['sat', 'sun']);
  assert.equal(payload.schedule_time, '19:00');
});

test('hqWorkspaceRootView requires confirmation before Build My HQ', () => {
  const view = hqWorkspaceRootView({
    default_workspace_root: '/Users/test/Ori Workspaces',
    source: 'unconfirmed',
    confirmed: false
  });
  assert.equal(view.path, '/Users/test/Ori Workspaces');
  assert.equal(view.confirmed, false);
  assert.match(view.status, /confirm/i);
});

test('hqWorkspaceRootView shows an active confirmed path', () => {
  const view = hqWorkspaceRootView({
    workspace_root: '/Volumes/Studio/Ori',
    effective_workspace_root: '/Volumes/Studio/Ori',
    source: 'settings',
    confirmed: true
  });
  assert.equal(view.path, '/Volumes/Studio/Ori');
  assert.equal(view.confirmed, true);
  assert.match(view.status, /scan only/i);
});

test('upgradeView: no plan hides the card', () => {
  assert.equal(upgradeView(null).show, false);
  assert.equal(upgradeView(undefined).show, false);
});

test('upgradeView: an up-to-date HQ shows nothing (never nag a current HQ)', () => {
  const view = upgradeView({ up_to_date: true, missing_roles: [] });
  assert.equal(view.show, false);
  assert.equal(view.upToDate, true);
});

test('upgradeView: a plan with additions is actionable and lists additions + preserved state', () => {
  const view = upgradeView({
    missing_roles: ['Inbox', 'Journal'],
    additions: ['Add the Inbox specialist', 'Add the Journal specialist'],
    preserved_customizations: ['Your other agents: My Assistant']
  });
  assert.equal(view.show, true);
  assert.equal(view.canApply, true);
  assert.equal(view.blocked, false);
  assert.equal(view.applyLabel, 'Apply upgrade');
  assert.deepEqual(view.additions, ['Add the Inbox specialist', 'Add the Journal specialist']);
  assert.match(view.preserved[0], /My Assistant/);
});

test('upgradeView: a retryable prior failure reframes as Resume/Retry', () => {
  const view = upgradeView({ missing_roles: ['Inbox'], retryable_prior_failure: true });
  assert.equal(view.canApply, true);
  assert.equal(view.retry, true);
  assert.equal(view.applyLabel, 'Retry upgrade');
  assert.match(view.heading, /resume/i);
});

test('upgradeView: a blocked plan is read-only with reasons and no apply', () => {
  const view = upgradeView({ blockers: ['group workspaces cannot be a Personal HQ'] });
  assert.equal(view.show, true);
  assert.equal(view.blocked, true);
  assert.equal(view.canApply, false);
  assert.deepEqual(view.reasons, ['group workspaces cannot be a Personal HQ']);
});

test('emailStatusView: a connected account shows the address and a Disconnect action', () => {
  const view = emailStatusView({ connected: true, email_address: 'me@example.com' });
  assert.equal(view.state, 'connected');
  assert.equal(view.detail, 'me@example.com');
  assert.equal(view.action, 'disconnect');
});

test('emailStatusView: a stale binding (account_id but not connected) offers Reconnect', () => {
  const view = emailStatusView({ connected: false, account_id: 'acct-1', health: 'disconnected' });
  assert.equal(view.state, 'repair');
  assert.equal(view.action, 'connect');
  assert.match(view.actionLabel, /reconnect/i);
});

test('emailStatusView: never-connected offers Connect and promises read-only + confirmation', () => {
  const view = emailStatusView(null);
  assert.equal(view.state, 'disconnected');
  assert.equal(view.action, 'connect');
  assert.match(view.detail, /read-only/i);
  assert.match(view.detail, /confirmation/i);
});

test('emailStatusView: no OAuth client on the server routes to Settings (setup state)', () => {
  const view = emailStatusView(null, false);
  assert.equal(view.state, 'setup');
  assert.equal(view.action, 'settings');
  assert.equal(view.chipState, 'empty');
  assert.match(view.detail, /Settings/i);
});

test('emailStatusView: connected is an equipped loadout chip', () => {
  const view = emailStatusView({ connected: true, email_address: 'me@x.com' }, true);
  assert.equal(view.chipState, 'equipped');
  assert.equal(view.chip, 'Email');
  assert.equal(view.action, 'disconnect');
});

test('chipStateLabel maps loadout states to short words', () => {
  assert.equal(chipStateLabel('equipped'), 'Connected');
  assert.equal(chipStateLabel('repair'), 'Needs repair');
  assert.equal(chipStateLabel('empty'), 'Not set up');
  assert.equal(chipStateLabel(undefined), 'Not set up');
});

test('replyProposalView: a draft is sendable and carries the exact reviewed payload hash', () => {
  const view = replyProposalView({
    id: 'p1',
    status: 'draft',
    payload_hash: 'abc',
    payload: { to: ['dana@x.com', 'sam@x.com'], subject: 'Re: hi', body: 'Sounds good.' }
  });
  assert.equal(view.canSend, true);
  assert.equal(view.actionLabel, 'Send');
  assert.equal(view.to, 'dana@x.com, sam@x.com');
  assert.equal(view.subject, 'Re: hi');
  assert.equal(view.body, 'Sounds good.');
  assert.equal(view.payloadHash, 'abc');
});

test('replyProposalView: a failed draft is retryable', () => {
  const view = replyProposalView({ id: 'p1', status: 'failed', payload: {} });
  assert.equal(view.canSend, true);
  assert.equal(view.actionLabel, 'Retry send');
  assert.match(view.statusNote, /failed/i);
});

test('replyProposalView: a sent proposal is terminal (not sendable)', () => {
  const view = replyProposalView({ id: 'p1', status: 'sent', payload: {} });
  assert.equal(view.canSend, false);
  assert.equal(view.statusNote, 'Sent');
});

test('followUpCategoryLabel maps v1 categories to friendly labels', () => {
  assert.equal(followUpCategoryLabel('i_owe'), 'You owe');
  assert.equal(followUpCategoryLabel('waiting_on'), 'Waiting on');
  assert.equal(followUpCategoryLabel('needs_decision'), 'Needs decision');
  assert.equal(followUpCategoryLabel('recurring_check_in'), 'Check-in');
  assert.equal(followUpCategoryLabel('unknown'), 'Follow-up');
});

test('followUpView: an active item is actionable (Done/Snooze), not a candidate', () => {
  const view = followUpView({
    id: 'f1',
    status: 'active',
    category: 'waiting_on',
    title: "Dana's quote",
    counterparty: 'Dana'
  });
  assert.equal(view.isCandidate, false);
  assert.equal(view.category, 'Waiting on');
  assert.equal(view.counterparty, 'Dana');
  assert.equal(view.title, "Dana's quote");
});

test('followUpView: a candidate is flagged for confirm/dismiss', () => {
  const view = followUpView({
    id: 'f2',
    status: 'candidate',
    category: 'i_owe',
    title: 'Maybe send deck'
  });
  assert.equal(view.isCandidate, true);
});

test('followUpView: carries status, dates, source and presentation for the workspace panel', () => {
  const view = followUpView({
    id: 'f3',
    status: 'snoozed',
    category: 'needs_decision',
    title: 'Pick a mastering engineer',
    due_at: '2026-11-05T23:59:59Z',
    snoozed_until: '2026-11-03T09:00:00Z',
    updated_at: '2026-11-01T10:00:00Z',
    source: { type: 'note_item', id: 'item-1' },
    presentation: {
      source_label: 'Studio',
      source_name: 'Album Release',
      link: 'obsidian://open?vault=Studio&file=Album%20Release.md'
    }
  });
  assert.equal(view.status, 'snoozed');
  assert.equal(view.categoryKey, 'needs_decision');
  assert.equal(view.dueAt, '2026-11-05T23:59:59Z');
  assert.equal(view.snoozedUntil, '2026-11-03T09:00:00Z');
  assert.equal(view.updatedAt, '2026-11-01T10:00:00Z');
  assert.deepEqual(view.source, { type: 'note_item' });
  assert.deepEqual(view.presentation, {
    sourceLabel: 'Studio',
    sourceName: 'Album Release',
    link: 'obsidian://open?vault=Studio&file=Album%20Release.md'
  });

  const bare = followUpView({ id: 'f4', title: 'Bare' });
  assert.equal(bare.status, 'active');
  assert.equal(bare.dueAt, '');
  assert.equal(bare.source, null);
  assert.equal(bare.presentation, null);
});

test('journalRequested: only ?journal=1 opens the editor', () => {
  assert.equal(journalRequested('?journal=1'), true);
  assert.equal(journalRequested('?journal=0'), false);
  assert.equal(journalRequested('?quest=second-brain'), false);
  assert.equal(journalRequested(''), false);
});

test('journalPromptView: carries the editable draft and degraded flag', () => {
  const view = journalPromptView({
    local_date: '2026-07-15',
    draft: '# End of day',
    degraded: true,
    gaps: ['x']
  });
  assert.equal(view.localDate, '2026-07-15');
  assert.equal(view.draft, '# End of day');
  assert.equal(view.degraded, true);
  assert.deepEqual(view.gaps, ['x']);
});

test('journalSavedMessage: says what became of the Daily copy, if there was one', () => {
  assert.equal(journalSavedMessage({ note_id: 'n' }), 'Your journal was saved.');
  assert.equal(journalSavedMessage(null), 'Your journal was saved.');
  assert.equal(
    journalSavedMessage({ daily_note: 'mirrored' }),
    'Your journal was saved, and copied to Daily in your notes.'
  );
  assert.equal(
    journalSavedMessage({ daily_note: 'user_owned' }),
    'Saved; your Daily note is yours, left as is.'
  );
  assert.equal(journalSavedMessage({ daily_note: 'failed' }), "Saved; couldn't mirror to Daily.");
  assert.equal(journalSavedMessage({ daily_note: 'something else' }), 'Your journal was saved.');
});

test('journalPromptView: degrades safely with no proposal', () => {
  const view = journalPromptView(null);
  assert.equal(view.draft, '');
  assert.equal(view.degraded, false);
});

// --- Deterministic setup state ----------------------------------------------
//
// emailSetupView renders a verdict the SERVER computed from the account
// connection, grant health, vault availability, and the workspace binding.
// The point is that setup state is a fact, not an inference from what a setup
// agent claimed it accomplished.

test('emailSetupView: a ready verdict shows the connected account', () => {
  const view = emailSetupView({
    connected: true,
    email_address: 'me@example.com',
    setup: { ready: true }
  });
  assert.equal(view.state, 'connected');
  assert.equal(view.chipState, 'equipped');
  assert.equal(view.detail, 'me@example.com');
  assert.equal(view.action, 'disconnect');
});

test('emailSetupView: each blocked reason names its own repair, not a generic one', () => {
  const cases = [
    {
      setup: {
        ready: false,
        reason: 'connection_required',
        message: 'Connect your Google account before this workspace can read email.',
        action: 'connect_google',
        action_label: 'Connect Google',
        action_url: '/settings#google-account'
      },
      wantAction: 'settings',
      wantLabel: 'Connect Google'
    },
    {
      setup: {
        ready: false,
        reason: 'capability_not_enabled',
        message: 'Enable Gmail on your Google account.',
        action: 'enable_gmail',
        action_label: 'Enable Gmail',
        action_url: '/settings#google-account'
      },
      wantAction: 'settings',
      wantLabel: 'Enable Gmail'
    },
    {
      setup: {
        ready: false,
        reason: 'vault_repair_required',
        message: 'Unlock the vault holding your email credentials.',
        action: 'repair_vault',
        action_label: 'Unlock vault',
        action_url: '/settings?gc_action=unlock#google-account'
      },
      wantAction: 'settings',
      wantLabel: 'Unlock vault'
    },
    {
      // The one repair that happens right here rather than on another page.
      setup: {
        ready: false,
        reason: 'not_linked_to_workspace',
        message: 'Connect your email account to this workspace.',
        action: 'link_account',
        action_label: 'Connect email'
      },
      wantAction: 'connect',
      wantLabel: 'Connect email'
    }
  ];

  cases.forEach(({ setup, wantAction, wantLabel }) => {
    const view = emailSetupView({ connected: false, setup });
    assert.equal(view.action, wantAction, `action for ${setup.reason}`);
    assert.equal(view.actionLabel, wantLabel, `label for ${setup.reason}`);
    assert.equal(view.detail, setup.message, `message for ${setup.reason}`);
    assert.equal(view.reason, setup.reason);
    if (setup.action_url) assert.equal(view.actionUrl, setup.action_url);
  });
});

test('emailSetupView: a reconnect-required verdict reads as needing repair', () => {
  const view = emailSetupView({
    connected: false,
    setup: {
      ready: false,
      reason: 'reconnect_required',
      message: 'The linked email account needs to be reconnected.',
      action: 'reconnect_gmail',
      action_label: 'Reconnect Gmail',
      action_url: '/settings#google-account'
    }
  });
  assert.equal(view.chipState, 'repair');
  assert.equal(view.actionLabel, 'Reconnect Gmail');
});

test('emailSetupView: a status with no verdict falls back to the connection-only view', () => {
  const view = emailSetupView({ connected: true, email_address: 'me@example.com' });
  assert.equal(view.state, 'connected');
  assert.equal(view.detail, 'me@example.com');
});
