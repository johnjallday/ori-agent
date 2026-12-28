import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GENERIC_FOCUS_AREAS,
  HIRE_BOUNDARY_COPY,
  HIRE_REQUEST_STORAGE_KEY,
  HQ_QUEST_ROUTE,
  JUST_HIRED_FLAG,
  MEET_ASSISTANT_AGENTS_ROUTE,
  MEET_ASSISTANT_BRIEFING_ROUTE,
  MEET_ASSISTANT_GUIDED_FLAG,
  MEET_ASSISTANT_QUEST_ROUTE,
  buildPersonalAssistantHirePayload,
  clearHireRequestId,
  describeRecoveryDiagnosis,
  fetchRecoveryDiagnosis,
  getOrCreateHireRequestId,
  HIRE_BOUNDARY_KEPT_MODEL_COPY,
  HIRE_BOUNDARY_NO_MODEL_COPY,
  hireButtonLabel,
  hireModelView,
  personalAssistantCanOpenHireFlow,
  personalAssistantNeedsHQ,
  personalAssistantRecoveryView,
  personalAssistantResumeMessage,
  presetView,
  submitHire,
  submitRecoveryFix,
  submitRepair
} from './personal-assistant-hire.js';

function memoryStorage(initial = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: key => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: key => values.delete(key)
  };
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

test('personalAssistantResumeMessage names durable assistant and HQ without claiming total failure', () => {
  assert.equal(
    personalAssistantResumeMessage({
      display_name: 'Atlas',
      assistant_id: 'assistant-1',
      hq_workspace_id: 'hq-1'
    }),
    'Atlas and Personal HQ are already saved. Retry to finish the remaining setup step.'
  );
  assert.match(personalAssistantResumeMessage({ hq_workspace_id: 'hq-1' }), /already saved/);
});

test('buildPersonalAssistantHirePayload normalizes one bounded confirmed hire', () => {
  const payload = buildPersonalAssistantHirePayload({
    requestId: ' request-1 ',
    ifVersion: 3,
    displayName: ' Assistant ',
    appearance: { mode: 'generated', generated: { color: '#225588' } },
    mandate: ' Keep today realistic. ',
    focusAreas: ['plan_my_day', 'plan_my_day', 'keep_projects_moving']
  });

  assert.deepEqual(payload, {
    request_id: 'request-1',
    if_version: 3,
    display_name: 'Assistant',
    appearance: { mode: 'generated', generated: { color: '#225588' } },
    mandate: 'Keep today realistic.',
    focus_areas: ['plan_my_day', 'keep_projects_moving']
  });
});

test('buildPersonalAssistantHirePayload carries the chosen model', () => {
  const payload = buildPersonalAssistantHirePayload({
    requestId: 'request-1',
    displayName: 'Atlas',
    focusAreas: ['plan_my_day'],
    model: { provider: ' codex ', model: ' gpt-5.3-codex ', reasoning_effort: 'high' }
  });
  assert.deepEqual(payload.model, {
    provider: 'codex',
    model: 'gpt-5.3-codex',
    reasoning_effort: 'high'
  });

  // A resume replays the stored hire and has no picker: no model is sent, and
  // a half-made choice is never sent either.
  assert.equal('model' in buildPersonalAssistantHirePayload({ requestId: 'request-1' }), false);
  assert.equal(
    'model' in
      buildPersonalAssistantHirePayload({ requestId: 'request-1', model: { provider: 'codex' } }),
    false
  );
});

test('buildPersonalAssistantHirePayload carries no Daily Brief rhythm', () => {
  // The rhythm moved to the Map's Build My HQ form, where a real workspace ID
  // exists to write it against. Hiring must not collect or promise it.
  const payload = buildPersonalAssistantHirePayload({
    requestId: 'request-1',
    displayName: 'Atlas',
    focusAreas: ['plan_my_day'],
    timezone: 'America/New_York',
    scheduleDays: ['mon'],
    scheduleTime: '08:00',
    notifyOnReady: true
  });

  for (const key of ['timezone', 'schedule_days', 'schedule_time', 'notify_on_ready']) {
    assert.equal(key in payload, false, `hire payload still carries ${key}`);
  }
});

test('personalAssistantNeedsHQ recognizes the hired-but-unbuilt stages only', () => {
  assert.equal(personalAssistantNeedsHQ({ state: 'needs_hq' }), true);
  assert.equal(personalAssistantNeedsHQ({ state: 'provisioning_hq' }), true);
  for (const state of ['needs_hire', 'hiring', 'active', 'paused', 'repair_needed', '']) {
    assert.equal(personalAssistantNeedsHQ({ state }), false, `${state} misread as pre-HQ`);
  }
  assert.equal(personalAssistantNeedsHQ(), false);
});

test('personalAssistantCanOpenHireFlow never reopens creation for a paused relationship', () => {
  assert.equal(personalAssistantCanOpenHireFlow({ state: 'paused' }), false);
  assert.equal(personalAssistantCanOpenHireFlow({ state: 'repair_needed' }), true);
  assert.equal(personalAssistantCanOpenHireFlow({ state: 'needs_hire' }), true);
});

test('personalAssistantRecoveryView distinguishes reconnectable and blocked orphan evidence', () => {
  assert.deepEqual(
    personalAssistantRecoveryView({
      state: 'repair_needed',
      repair_step: 'relationship_recovery'
    }),
    { repair: true, available: true, blocked: false }
  );
  assert.deepEqual(
    personalAssistantRecoveryView({
      state: 'repair_needed',
      repair_step: 'relationship_recovery_blocked'
    }),
    { repair: true, available: false, blocked: true }
  );
  assert.deepEqual(personalAssistantRecoveryView({ state: 'needs_hire' }), {
    repair: false,
    available: false,
    blocked: false
  });
});

test('the routes and flags are the ones the rest of the app links to', () => {
  // A focus parameter would preselect the landmark. The quest highlights it and
  // waits for a real user selection instead.
  assert.equal(HQ_QUEST_ROUTE, '/?quest=build-hq');
  const roster = readFileSync(new URL('../agents-roster.js', import.meta.url), 'utf8');
  // All four hand-overs return to plain Home, never a drawer/quest deep link.
  assert.equal((roster.match(/landAfterAssistantSetup\(\);/g) || []).length, 4);
  assert.doesNotMatch(roster, /panel=today/);
  assert.equal(roster.includes('api.HQ_QUEST_ROUTE'), false);
  // Mission 01's action URL, the same string the server's quest carries: the
  // walkthrough from its first step, on Home.
  assert.equal(MEET_ASSISTANT_QUEST_ROUTE, '/?quest=meet-assistant');
  // Where onboarding hands over: Ori's briefing, then that same first step.
  assert.equal(MEET_ASSISTANT_BRIEFING_ROUTE, '/?quest=meet-assistant&briefing=1');
  // Its Agents page leg, for entries already on their way there.
  assert.equal(MEET_ASSISTANT_AGENTS_ROUTE, '/agents?quest=meet-assistant');
  assert.equal(MEET_ASSISTANT_GUIDED_FLAG, 'ori:meet-assistant-guided');
  assert.equal(JUST_HIRED_FLAG, 'ori:assistant-just-hired');
  // The retired wizard's key, so a hire started there resumes here.
  assert.equal(HIRE_REQUEST_STORAGE_KEY, 'ori.personalAssistantHireRequestId');
});

// Classic scripts that cannot import the constant name the route literally.
// Pinned here so a change to the constant cannot leave one of them behind.
test('every classic script names the same Mission 01 routes', () => {
  for (const file of ['./ori-guide.js']) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    for (const route of [MEET_ASSISTANT_QUEST_ROUTE, MEET_ASSISTANT_AGENTS_ROUTE]) {
      assert.ok(source.includes(`'${route}'`), `${file} does not name ${route}`);
    }
  }
  // The Agents page walkthrough reads the flag the Home step sets.
  const quest = readFileSync(new URL('./meet-assistant-quest.js', import.meta.url), 'utf8');
  assert.ok(quest.includes(`'${MEET_ASSISTANT_GUIDED_FLAG}'`));
});

test('the hire offers the six focus areas with the wizard’s values and defaults', () => {
  assert.deepEqual(
    GENERIC_FOCUS_AREAS.map(option => [option.value, option.selected]),
    [
      ['plan_my_day', true],
      ['track_commitments_and_follow_ups', true],
      ['prepare_for_meetings', false],
      ['keep_projects_moving', true],
      ['help_with_email', false],
      ['something_else', false]
    ]
  );
  // The hire now also saves the Default model, so the promise says so.
  assert.equal(
    HIRE_BOUNDARY_COPY,
    'Hiring creates your assistant and saves the model you chose as Ori’s Default model. It does not create a workspace, change any permission, or connect an account. Personal HQ — your assistant’s home base — is the next step, and nothing is created there until you confirm it.'
  );
});

test('a hire attempt reuses one request id until the server confirms it', () => {
  const storage = memoryStorage();
  const first = getOrCreateHireRequestId(storage);
  assert.ok(first, 'no id was created');
  assert.equal(storage.getItem(HIRE_REQUEST_STORAGE_KEY), first);
  // A retry after a network failure replays the same request.
  assert.equal(getOrCreateHireRequestId(storage), first);

  // The server's record of an in-flight hire wins over the browser's copy.
  assert.equal(getOrCreateHireRequestId(storage, ' server-request '), 'server-request');
  assert.equal(storage.getItem(HIRE_REQUEST_STORAGE_KEY), 'server-request');

  clearHireRequestId(storage);
  assert.equal(storage.getItem(HIRE_REQUEST_STORAGE_KEY), null);
  assert.notEqual(getOrCreateHireRequestId(storage), 'server-request');
});

test('a hire request id survives storage that throws', () => {
  const broken = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    },
    removeItem() {
      throw new Error('denied');
    }
  };
  assert.ok(getOrCreateHireRequestId(broken));
  assert.equal(getOrCreateHireRequestId(broken, 'server-request'), 'server-request');
  assert.doesNotThrow(() => clearHireRequestId(broken));
  assert.ok(getOrCreateHireRequestId(null));
});

test('submitHire posts the payload once and reports a fresh hire', async () => {
  const calls = [];
  const payload = buildPersonalAssistantHirePayload({ requestId: 'r-1', displayName: 'Atlas' });
  const result = await submitHire({
    payload,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return jsonResponse(201, {
        personal_assistant: {
          state: 'needs_hq',
          display_name: 'Atlas',
          resumed: false,
          default_model: { provider: 'codex', model: 'gpt-5.3-codex', reasoning_effort: 'medium' }
        }
      });
    }
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, '/api/personal-assistant/hire');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), payload);
  assert.equal(result.ok, true);
  assert.equal(result.resumed, false);
  assert.equal(result.needsHQ, true);
  assert.equal(result.state.display_name, 'Atlas');
  assert.deepEqual(result.defaultModel, {
    provider: 'codex',
    model: 'gpt-5.3-codex',
    reasoning_effort: 'medium'
  });
});

test('submitHire treats a replay and personal_hq_required as success', async () => {
  const replay = await submitHire({
    payload: {},
    fetchImpl: async () =>
      jsonResponse(200, { personal_assistant: { state: 'needs_hq', resumed: true } })
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.resumed, true);
  assert.equal(replay.needsHQ, true);

  const hired = await submitHire({
    payload: {},
    fetchImpl: async () =>
      jsonResponse(409, { code: 'personal_hq_required', error: 'Build Personal HQ first.' })
  });
  assert.equal(hired.ok, true, '409 personal_hq_required means already hired');
  assert.equal(hired.needsHQ, true);
});

test('submitHire reports the server’s message on any other failure', async () => {
  const conflict = await submitHire({
    payload: {},
    fetchImpl: async () =>
      jsonResponse(409, {
        code: 'hire_conflict',
        error: 'This hire conflicts. Refresh and try again.'
      })
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, 'hire_conflict');
  assert.equal(conflict.error, 'This hire conflicts. Refresh and try again.');

  const invalid = await submitHire({
    payload: {},
    fetchImpl: async () => ({
      ok: false,
      status: 400,
      json: async () => Promise.reject(new Error())
    })
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error, /retry this same request/i);

  const offline = await submitHire({
    payload: {},
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /will not hire a second assistant/i);
});

test('submitRepair names no identity and reports the reconnected state', async () => {
  let body = null;
  const repaired = await submitRepair({
    stateVersion: 4,
    fetchImpl: async (url, options) => {
      assert.equal(url, '/api/personal-assistant/repair');
      body = JSON.parse(options.body);
      return jsonResponse(200, { personal_assistant: { state: 'needs_hq' } });
    }
  });
  assert.deepEqual(body, { if_version: 4 });
  assert.equal(repaired.ok, true);
  assert.equal(repaired.needsHQ, true);

  const refused = await submitRepair({
    fetchImpl: async () =>
      jsonResponse(409, { code: 'recovery_blocked', error: 'Existing records do not agree.' })
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.error, 'Existing records do not agree.');

  const offline = await submitRepair({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /nothing was changed/i);
});

// The reported case: an HQ kept from an earlier hire names another assistant.
const MISMATCH_DIAGNOSIS = {
  issue: 'assistant_mismatch',
  profiles: [
    {
      name: 'Assistant',
      assistant_id: '70fb3ae4-3e87-4396-99d9-ddff708f7bb0',
      marker_valid: true,
      orchestrator: true
    }
  ],
  hqs: [
    {
      workspace_id: 'hq-1',
      name: 'My HQ',
      assistant_id: '4877dbba-3b6b-4f71-8e97-beb02d4d76c2',
      marker_valid: true,
      owned_by_user: true,
      entry_agents: ['Assistant'],
      designated: true
    }
  ],
  designation: { workspace_id: 'hq-1', workspace_name: 'My HQ', valid: true },
  fixes: [
    {
      id: 'link_hq:hq-1',
      kind: 'link_hq',
      profile_name: 'Assistant',
      workspace_id: 'hq-1',
      workspace_name: 'My HQ',
      recommended: true
    }
  ],
  digest: 'digest-1'
};

test('describeRecoveryDiagnosis names the mismatch, what was found, and the one fix', () => {
  const copy = describeRecoveryDiagnosis(MISMATCH_DIAGNOSIS);
  assert.equal(
    copy.problem,
    '“My HQ” was set up for a different assistant than “Assistant”. This happens when an assistant is hired again and the earlier Personal HQ is kept.'
  );
  assert.deepEqual(copy.found, [
    'Agent “Assistant” is marked as your assistant (assistant 70fb3ae4).',
    'Workspace “My HQ” is marked as a Personal HQ for assistant 4877dbba, led by “Assistant”. It is your current Personal HQ.'
  ]);
  assert.deepEqual(copy.fixes, [
    {
      id: 'link_hq:hq-1',
      recommended: true,
      label: 'Connect “Assistant” to “My HQ”',
      changes: [
        '“My HQ”’s Personal HQ record will name “Assistant” as its assistant.',
        '“Assistant” is reconnected as your assistant.'
      ]
    }
  ]);
  assert.equal(copy.guidance, '');
});

test('describeRecoveryDiagnosis lists every choice for duplicates and hides IDs otherwise', () => {
  const duplicate = describeRecoveryDiagnosis({
    issue: 'profile_duplicate',
    profiles: [
      { name: 'Assistant', assistant_id: 'aaaaaaaa-1', marker_valid: true, orchestrator: true },
      { name: 'Atlas', assistant_id: 'bbbbbbbb-2', marker_valid: true, orchestrator: true }
    ],
    hqs: [],
    designation: {},
    fixes: [
      {
        id: 'keep_profile:Assistant',
        kind: 'keep_profile',
        profile_name: 'Assistant',
        recommended: true
      },
      { id: 'keep_profile:Atlas', kind: 'keep_profile', profile_name: 'Atlas' }
    ]
  });
  assert.match(
    duplicate.problem,
    /2 agents are each marked as your assistant: “Assistant” and “Atlas”/
  );
  assert.equal(duplicate.fixes[1].label, 'Keep “Atlas” as your assistant');
  assert.deepEqual(duplicate.fixes[1].changes, [
    '“Assistant” stop being marked as your assistant and stay as ordinary agents.'
  ]);
  assert.ok(duplicate.found.includes('No workspace is set as your Personal HQ.'));

  const brief = describeRecoveryDiagnosis({
    ...MISMATCH_DIAGNOSIS,
    issue: 'brief_missing',
    fixes: [{ id: 'create_brief:hq-1', kind: 'create_brief', workspace_name: 'My HQ' }]
  });
  assert.doesNotMatch(brief.found.join(' '), /70fb3ae4|4877dbba/);
  assert.equal(brief.fixes[0].label, 'Create Daily Brief settings for “My HQ”');
});

test('describeRecoveryDiagnosis explains what to do by hand when no fix is safe', () => {
  const copy = describeRecoveryDiagnosis({
    ...MISMATCH_DIAGNOSIS,
    issue: 'entry_mismatch',
    hqs: [{ ...MISMATCH_DIAGNOSIS.hqs[0], entry_agents: ['Journal'] }],
    fixes: []
  });
  assert.equal(copy.problem, '“My HQ” is led by “Journal”, not by your assistant “Assistant”.');
  assert.deepEqual(copy.fixes, []);
  assert.equal(copy.guidance, 'Make “Assistant” the only lead agent of “My HQ”, then check again.');

  const unknown = describeRecoveryDiagnosis(null);
  assert.equal(unknown.problem, 'Personal Assistant records do not agree.');
  assert.match(unknown.guidance, /nothing was changed/);
});

test('fetchRecoveryDiagnosis reads the diagnosis and reports refusals', async () => {
  const found = await fetchRecoveryDiagnosis({
    fetchImpl: async url => {
      assert.equal(url, '/api/personal-assistant/repair/diagnosis');
      return jsonResponse(200, { diagnosis: MISMATCH_DIAGNOSIS });
    }
  });
  assert.equal(found.ok, true);
  assert.equal(found.diagnosis.digest, 'digest-1');

  const connected = await fetchRecoveryDiagnosis({
    fetchImpl: async () => jsonResponse(409, { code: 'recovery_conflict', error: 'Changed.' })
  });
  assert.deepEqual(
    [connected.ok, connected.status, connected.code, connected.error],
    [false, 409, 'recovery_conflict', 'Changed.']
  );

  const offline = await fetchRecoveryDiagnosis({
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    }
  });
  assert.equal(offline.ok, false);
  assert.match(offline.error, /nothing was changed/i);
});

test('submitRecoveryFix sends only the chosen fix and the reviewed digest', async () => {
  let request = null;
  const reconnected = await submitRecoveryFix({
    fixId: 'link_hq:hq-1',
    digest: 'digest-1',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return jsonResponse(200, {
        personal_assistant: { state: 'paused' },
        applied: 'link_hq',
        reconnected: true
      });
    }
  });
  assert.equal(request.url, '/api/personal-assistant/repair/resolve');
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(request.options.body), {
    fix_id: 'link_hq:hq-1',
    evidence_digest: 'digest-1'
  });
  assert.equal(reconnected.ok, true);
  assert.equal(reconnected.reconnected, true);
  assert.equal(reconnected.applied, 'link_hq');
  assert.equal(reconnected.diagnosis, null);

  const nextStep = await submitRecoveryFix({
    fetchImpl: async () =>
      jsonResponse(200, {
        personal_assistant: { state: 'repair_needed' },
        applied: 'link_hq',
        reconnected: false,
        diagnosis: { issue: 'brief_missing' }
      })
  });
  assert.equal(nextStep.reconnected, false);
  assert.equal(nextStep.diagnosis.issue, 'brief_missing');

  const stale = await submitRecoveryFix({
    fetchImpl: async () => jsonResponse(409, { code: 'recovery_conflict', error: 'Review again.' })
  });
  assert.deepEqual([stale.ok, stale.status, stale.error], [false, 409, 'Review again.']);
});

test('the Hire button follows the name, and names nobody when there is none', () => {
  assert.equal(hireButtonLabel('Atlas'), 'Hire Atlas');
  assert.equal(hireButtonLabel('  Atlas  '), 'Hire Atlas');
  assert.equal(hireButtonLabel('   '), 'Hire your assistant');
  assert.equal(hireButtonLabel(), 'Hire your assistant');
});

test('the hire shows only the selected provider’s saved permission for approved facts', () => {
  const ready = { state: 'ready', provider: 'codex' };
  assert.match(
    hireModelView('Atlas', { ...ready, approvedMemoryAllowed: false }).memory,
    /Sharing approved facts with Codex is off.*My Memory/
  );
  assert.match(
    hireModelView('Atlas', { ...ready, provider: 'claude_code', approvedMemoryAllowed: true })
      .memory,
    /Sharing approved facts with Claude Code is on.*My Memory/
  );
  assert.match(hireModelView('Atlas', ready).memory, /keeps your setting.*Codex.*My Memory/);
  for (const state of ['none', 'loading', 'failed', 'no-models']) {
    assert.equal(hireModelView('Atlas', { ...ready, state }).memory, undefined);
  }
});

test('the line beside Hire says what the press does about a model', () => {
  assert.deepEqual(hireModelView(' Atlas ', { state: 'ready', modelLabel: 'Claude Sonnet' }), {
    settled: true,
    memory: '',
    face: 'awake',
    line: 'Atlas will think with Claude Sonnet.',
    boundary: HIRE_BOUNDARY_COPY
  });
  const notRunning = hireModelView('Atlas', {
    state: 'ready',
    modelLabel: 'llama3.2',
    notRunning: 'Ollama'
  });
  assert.equal(notRunning.line, 'Atlas will think with llama3.2 once Ollama is running.');
  assert.equal(notRunning.face, 'asleep', 'a condition on the line is a face still asleep');
  assert.deepEqual(hireModelView('Atlas', { state: 'none', modelLabel: '', defaultModel: null }), {
    settled: true,
    face: 'asleep',
    line: 'Atlas can’t think yet. You can connect an AI any time.',
    boundary: HIRE_BOUNDARY_NO_MODEL_COPY
  });
  // A model on its way is no model yet: the hire goes on without one.
  const coming = hireModelView('Atlas', { state: 'none', defaultModel: null, downloading: true });
  assert.deepEqual(coming, {
    settled: true,
    face: 'asleep',
    line: 'Atlas can think once the download finishes.',
    boundary: HIRE_BOUNDARY_NO_MODEL_COPY
  });
  // The AI is named where the picker names it.
  const plan = { state: 'ready', modelLabel: 'GPT', thinksWith: 'your ChatGPT plan' };
  assert.equal(hireModelView('Atlas', plan).line, 'Atlas will think with your ChatGPT plan.');
  // An AI that lists no models is connected all the same, and says nothing
  // about whether the Default model works.
  const empty = { state: 'no-models', ai: 'your OpenAI API key', defaultModel: null };
  assert.deepEqual(hireModelView('Atlas', empty), {
    settled: true,
    face: 'asleep',
    line: 'Atlas can’t think yet: your OpenAI API key has no models right now.',
    boundary: HIRE_BOUNDARY_NO_MODEL_COPY
  });
  const unchanged = hireModelView('Atlas', {
    ...empty,
    defaultModel: { provider: 'codex', model: 'gpt-b' }
  });
  assert.match(unchanged.line, /^Atlas keeps Ori’s Default model, gpt-b:/);
  assert.equal(unchanged.face, '', 'nobody knows whether that one can think');
  assert.doesNotMatch(unchanged.line + unchanged.boundary, /available|cannot answer/);
  assert.match(hireModelView('', { state: 'none' }).line, /^Your assistant can’t think yet\./);
  // A Default model that is set but down stays in place, and both lines say so.
  const kept = hireModelView('Atlas', {
    state: 'none',
    defaultModel: { provider: 'ollama', model: 'llama3.2' }
  });
  assert.match(kept.line, /Ori’s Default model, llama3\.2, isn’t available right now\.$/);
  assert.equal(kept.boundary, HIRE_BOUNDARY_KEPT_MODEL_COPY);
  assert.equal(kept.face, 'asleep');
  assert.doesNotMatch(kept.boundary, /No model is saved/);
});

test('an unanswered model question is never a hire with no model', () => {
  for (const status of [{ state: 'loading' }, { state: 'failed' }, null, undefined]) {
    const view = hireModelView('Atlas', status);
    assert.equal(view.settled, false, status?.state);
    assert.equal(view.face, '', 'an unknown answer is never a sleeping face');
    assert.doesNotMatch(view.line, /think/);
  }
});

test('presetView picks the preset only while there is no assistant to keep', () => {
  for (const state of ['needs_hire', 'hiring']) {
    const view = presetView({ state });
    assert.equal(view.mode, 'form', state);
    assert.equal(view.title, 'Hire your personal assistant');
    assert.equal(view.buttonLabel, 'Hire Assistant');
    assert.equal(presetView({ state, display_name: ' Atlas ' }).buttonLabel, 'Hire Atlas');
  }
  for (const state of ['needs_hq', 'provisioning_hq', 'active', 'paused', '']) {
    assert.equal(presetView({ state }).mode, 'standard', state);
  }
  assert.equal(presetView(null).mode, 'standard');
  assert.equal(presetView(undefined).mode, 'standard');
});

test('presetView shows one Reconnect button for provable orphans and none when blocked', () => {
  const reconnect = presetView({
    state: 'repair_needed',
    repair_step: 'relationship_recovery',
    display_name: 'Atlas'
  });
  assert.equal(reconnect.mode, 'reconnect');
  assert.equal(reconnect.title, 'Reconnect your assistant');
  assert.equal(reconnect.buttonLabel, 'Reconnect assistant');
  assert.match(reconnect.message, /existing profile for Atlas/);
  assert.match(
    presetView({
      state: 'repair_needed',
      repair_step: 'relationship_recovery',
      hq_workspace_id: 'hq-1'
    }).message,
    /and Personal HQ/
  );

  const blocked = presetView({
    state: 'repair_needed',
    repair_step: 'relationship_recovery_blocked'
  });
  assert.equal(blocked.mode, 'blocked');
  assert.equal(blocked.buttonLabel, '');
  assert.match(blocked.detail, /No records have been changed/);
});

test('presetView resumes a partial hire instead of offering a second one', () => {
  const claimed = presetView({ state: 'hiring', display_name: 'Atlas', hire_request_id: 'r-1' });
  assert.equal(claimed.mode, 'resume');
  assert.match(claimed.message, /request to hire Atlas/);
  assert.match(claimed.detail, /keeps your current Default model and memory settings/);
  const resume = presetView({
    state: 'repair_needed',
    repair_step: 'profile_creation',
    hire_request_id: 'r-1',
    display_name: 'Atlas',
    assistant_id: 'a-1'
  });
  assert.equal(resume.mode, 'resume');
  assert.equal(resume.buttonLabel, 'Finish setup');
  assert.match(resume.message, /Atlas is already saved/);
  // Without a hire on record there is nothing to replay.
  assert.equal(presetView({ state: 'repair_needed' }).mode, 'standard');
});
