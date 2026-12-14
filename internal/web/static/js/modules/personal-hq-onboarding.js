// personal-hq-onboarding.js — Personal HQ setup and management on the
// workspace launcher. The workspace Map owns the missing/repair presentation;
// this module owns the authoritative status request and the Build / Import HQ
// actions and modals. It is a no-op away from the workspace launcher.
//
// Pure decision logic is exported (loaded as type="module") so
// personal-hq-onboarding.test.js can exercise it without a DOM.

import { loadOnboardingStatus, onboardingGateDecision } from './onboarding-gate.js';
import { renderRelatedTicket, startMakeTicket } from './follow-up-ticket.js';
import { hqExploreRoute } from './hq-station-catalog.js';
import { hqPresentation } from './personal-hq-reveal.js';
import { rememberFirstAction } from './personal-hq-notes-review.js';

// upgradeView turns an upgrade plan (from GET /api/personal-hq/upgrade/preview)
// into the view-model the DOM code renders, so all the branching lives here and
// is unit-testable without a DOM. It deliberately hides itself when there is
// nothing to do (a current HQ), so it never nags:
//   - blocked plan  -> show a read-only "unavailable" card with the reasons.
//   - up to date    -> show:false (nothing to prompt).
//   - changes due   -> an actionable card listing additions + preserved state,
//     framed as "Resume/Retry" after a prior partial/failed attempt.
export function upgradeView(plan) {
  if (!plan) return { show: false };
  const blockers = Array.isArray(plan.blockers) ? plan.blockers : [];
  if (blockers.length) {
    return {
      show: true,
      canApply: false,
      blocked: true,
      heading: 'Personal HQ upgrade unavailable',
      reasons: blockers
    };
  }
  const missing = Array.isArray(plan.missing_roles) ? plan.missing_roles : [];
  if (plan.up_to_date && missing.length === 0) {
    return { show: false, upToDate: true };
  }
  const retry = !!plan.retryable_prior_failure;
  return {
    show: true,
    canApply: true,
    blocked: false,
    retry,
    heading: retry ? 'Resume your Personal HQ upgrade' : 'Upgrade your Personal HQ',
    applyLabel: retry ? 'Retry upgrade' : 'Apply upgrade',
    additions: Array.isArray(plan.additions) ? plan.additions : [],
    preserved: Array.isArray(plan.preserved_customizations) ? plan.preserved_customizations : []
  };
}

// emailStatusView turns the Personal HQ email status (GET /email/status) plus
// whether the server has Google OAuth credentials (oauthConfigured) into the
// loadout-chip view-model. Email is a first-class HQ inventory item — equipped,
// not required — so the chip owns its own setup routing. States:
//   - connected: equipped; show the address + Disconnect.
//   - setup:     the server has no OAuth client yet — route to Settings.
//   - repair:    a binding exists but the account is gone/expired — Reconnect.
//   - disconnected: OAuth is configured but no account connected — Connect.
// oauthConfigured defaults to true (backward compatible) unless explicitly false.
/**
 * emailSetupView renders the server's deterministic readiness verdict
 * (status.setup) into the loadout-chip view-model.
 *
 * The distinction from emailStatusView matters: this reads a state the SERVER
 * computed from the account connection, grant health, vault availability, and
 * the workspace binding. Setup state is never inferred from whether a setup
 * agent said it succeeded, and the repair it names is the exact first unmet
 * condition rather than a generic "set it up in Settings" (FR 32, 35).
 *
 * A status with no `setup` block (older server, or a build that cannot
 * evaluate) falls back to the connection-only view so nothing regresses.
 */
export function emailSetupView(status) {
  const setup = status && status.setup;
  if (!setup) return emailStatusView(status, true);

  if (setup.ready) {
    return {
      state: 'connected',
      chip: 'Email',
      chipState: 'equipped',
      heading: 'Email connected',
      detail: status.email_address || '',
      action: 'disconnect',
      actionLabel: 'Disconnect'
    };
  }

  // Everything the user can fix on the Google Account card routes there;
  // linking this workspace to an already-healthy account happens right here.
  const linkable = setup.action === 'link_account';
  return {
    state: linkable ? 'disconnected' : 'setup',
    chip: 'Email',
    chipState: setup.reason === 'reconnect_required' ? 'repair' : 'empty',
    heading: setup.action_label || 'Set up email',
    detail: setup.message || '',
    reason: setup.reason || '',
    action: linkable ? 'connect' : 'settings',
    actionLabel: setup.action_label || 'Set up email',
    actionUrl: setup.action_url || ''
  };
}

export function emailStatusView(status, oauthConfigured) {
  const configured = oauthConfigured !== false;
  if (status && status.connected) {
    return {
      state: 'connected',
      chip: 'Email',
      chipState: 'equipped',
      heading: 'Email connected',
      detail: status.email_address || '',
      action: 'disconnect',
      actionLabel: 'Disconnect'
    };
  }
  if (!configured) {
    return {
      state: 'setup',
      chip: 'Email',
      chipState: 'empty',
      heading: 'Set up email',
      detail: 'Add your Google OAuth credentials in Settings to enable Personal HQ email.',
      action: 'settings',
      actionLabel: 'Set up in Settings'
    };
  }
  if (status && status.account_id) {
    return {
      state: 'repair',
      chip: 'Email',
      chipState: 'repair',
      heading: 'Reconnect your email',
      detail: 'Your connected email needs to be reconnected before the assistant can read it.',
      action: 'connect',
      actionLabel: 'Reconnect'
    };
  }
  return {
    state: 'disconnected',
    chip: 'Email',
    chipState: 'empty',
    heading: 'Connect your email',
    detail:
      'Let your Inbox specialist surface threads that need attention and help draft replies. Read-only — nothing is ever sent without your explicit confirmation.',
    action: 'connect',
    actionLabel: 'Connect email'
  };
}

// chipStateLabel renders the short inventory-chip status word.
export function chipStateLabel(chipState) {
  switch (chipState) {
    case 'equipped':
      return 'Connected';
    case 'repair':
      return 'Needs repair';
    default:
      return 'Not set up';
  }
}

// replyProposalView turns a reply proposal (from the mail broker) into the
// confirm-gated review view-model. Only draft/failed proposals are actionable
// (sendable); everything else is terminal. The exact reviewed payload_hash is
// carried so a send binds to precisely what the user saw.
export function replyProposalView(p) {
  if (!p) return { show: false };
  const status = p.status || 'draft';
  const payload = p.payload || {};
  const view = {
    show: true,
    id: p.id,
    status,
    to: Array.isArray(payload.to) ? payload.to.join(', ') : '',
    subject: payload.subject || '',
    body: payload.body || '',
    payloadHash: p.payload_hash || '',
    canSend: status === 'draft' || status === 'failed',
    actionLabel: status === 'failed' ? 'Retry send' : 'Send'
  };
  if (status === 'failed') view.statusNote = 'The last send attempt failed — you can retry.';
  else if (status === 'sent') view.statusNote = 'Sent';
  else if (status === 'expired') view.statusNote = 'This draft expired.';
  else view.statusNote = '';
  return view;
}

// followUpCategoryLabel maps a follow-up category to a friendly label.
export function followUpCategoryLabel(category) {
  switch (category) {
    case 'i_owe':
      return 'You owe';
    case 'waiting_on':
      return 'Waiting on';
    case 'needs_decision':
      return 'Needs decision';
    case 'recurring_check_in':
      return 'Check-in';
    default:
      return 'Follow-up';
  }
}

// journalPromptView turns an end-of-day journal proposal into the editor
// view-model: the prefilled editable draft plus a degraded flag when grounding
// was incomplete. Pure and unit-testable.
export function journalPromptView(proposal) {
  if (!proposal) return { draft: '', degraded: false, localDate: '' };
  return {
    localDate: proposal.local_date || '',
    draft: proposal.draft || '',
    degraded: !!proposal.degraded,
    gaps: Array.isArray(proposal.gaps) ? proposal.gaps : []
  };
}

// journalRequested says the page was opened to write the journal (/?journal=1).
export function journalRequested(search) {
  try {
    return new URLSearchParams(search || '').get('journal') === '1';
  } catch (_) {
    return false;
  }
}

// journalSavedMessage is what the Saved toast says, given the save's response.
// When the user has a second brain Ori set up the response also says what
// became of the Daily copy; a copy that was left alone or failed is said, the
// journal itself is saved either way (FR14).
export function journalSavedMessage(result) {
  switch (result && result.daily_note) {
    case 'mirrored':
      return 'Your journal was saved, and copied to Daily in your notes.';
    case 'user_owned':
      return 'Saved; your Daily note is yours, left as is.';
    case 'failed':
      return "Saved; couldn't mirror to Daily.";
    default:
      return 'Your journal was saved.';
  }
}

// hqBuildTarget decides WHICH server consequence a Build My HQ submission is.
//
// There are two, and they are not interchangeable:
//   - A hired assistant with no home base builds HQ through the PAF endpoint,
//     which reuses that assistant as the HQ entry agent and activates the
//     relationship. It requires the current state version and a stable request
//     ID so a retry finishes the same operation instead of starting a second.
//   - Everything else keeps the legacy endpoint exactly as it was. That path has
//     no relationship to attach and must not gain one.
//
// The relationship is read from the server at open and submit time; this helper
// only classifies it.
export function hqBuildTarget(relationship) {
  const state = String(relationship?.state || '').trim();
  if (state === 'needs_hq' || state === 'provisioning_hq') {
    return {
      paf: true,
      endpoint: '/api/personal-assistant/hq',
      stateVersion: Number(relationship?.state_version) || 0,
      assistantName: String(relationship?.display_name || '').trim(),
      // A resumable setup is finishing an operation the user already confirmed.
      resuming: state === 'provisioning_hq'
    };
  }
  return { paf: false, endpoint: '/api/personal-hq/setup', stateVersion: 0, assistantName: '' };
}

// hqBuildAssistantCopy is the assistant-aware copy for the build form. It states
// plainly what confirming will do, and it is only used on the PAF path.
export function hqBuildAssistantCopy(target) {
  if (!target?.paf) return { show: false };
  const who = target.assistantName || 'Your assistant';
  return {
    show: true,
    title: `Build ${who}’s Personal HQ`,
    intro: target.resuming
      ? `Your confirmed setup for ${who} is paused. Resume to continue with the settings you already confirmed.`
      : `This workspace becomes ${who}’s Personal HQ — where your daily brief is prepared and your follow-ups are tracked. Nothing is created until you confirm.`,
    submitLabel: target.resuming ? 'Resume setup' : 'Build My HQ'
  };
}

// hqBuildRequestPayload builds the body for whichever endpoint was chosen. The
// PAF path adds only the request ID and version; it never sends assistant,
// profile, or workspace identity — the server owns those.
export function hqBuildRequestPayload(target, form, requestID) {
  const body = { ...form };
  if (!target?.paf) return body;
  if (target.resuming) return { mode: 'resume' };
  return { ...body, request_id: String(requestID || '').trim(), if_version: target.stateVersion };
}

export async function defaultHQTimezone(fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl('/api/user/profile', {
      headers: { Accept: 'application/json' }
    });
    if (response.ok) {
      const body = await response.json();
      if (body?.profile?.timezone) return body.profile.timezone;
    }
  } catch (_) {
    // Profile defaults are optional.
  }
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (_) {
    return 'UTC';
  }
}

export function hqWorkspaceRootView(state) {
  const source = String(state?.source || 'unconfirmed')
    .trim()
    .toLowerCase();
  const configuredRoot = String(state?.workspace_root || '').trim();
  const effectiveRoot = String(state?.effective_workspace_root || '').trim();
  const suggestedRoot = String(state?.default_workspace_root || '').trim();
  const confirmed =
    state?.confirmed === true ||
    source === 'settings' ||
    source === 'environment' ||
    source === 'default';
  return {
    path: configuredRoot || effectiveRoot || suggestedRoot,
    confirmed,
    status: confirmed
      ? 'Confirmed. Ori will scan only this directory.'
      : 'Confirm this directory before building your HQ.'
  };
}

// Shared by the HQ form and the Today confirm card. The picker runs server-side.
export async function loadHQWorkspaceRoot(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl('/api/settings/workspace-root', {
    headers: { Accept: 'application/json' }
  });
  if (!response.ok) throw new Error('Could not load the workspace directory.');
  return response.json();
}

export async function chooseHQWorkspaceRoot(fetchImpl = globalThis.fetch) {
  const response = await fetchImpl('/api/folder-picker/select-path', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'Choose Workspace Directory' })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new Error(result.error || 'Folder picker unavailable');
  return result.selected && result.path ? result.path : '';
}

export async function saveHQWorkspaceRoot(path, fetchImpl = globalThis.fetch) {
  const response = await fetchImpl('/api/settings/workspace-root', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ workspace_root: path })
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || 'Could not save the workspace directory.');
  return result;
}

export async function skipHQObjective(fetchImpl = globalThis.fetch) {
  const post = async (url, body) => {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error('Could not update Personal HQ setup.');
  };
  await post('/api/personal-hq/onboarding-state', { state: 'skipped' });
  // Already completed/skipped quests must not block an onboarding deferral.
  await post('/api/progression/skip', { quest_id: 't2-build-hq' }).catch(() => {});
}

export const HQ_REQUEST_ID_KEY = 'ori.personalAssistantHQRequestId';
let memoryHQRequestID = '';
export function hqStorage() {
  try {
    return window.localStorage;
  } catch (_) {
    return null;
  }
}

export function hqRequestID(storage) {
  let id = '';
  try {
    id = String(storage?.getItem(HQ_REQUEST_ID_KEY) || '').trim();
  } catch (_) {
    // An unavailable browser store cannot make a server operation succeed.
  }
  if (!id) {
    id =
      memoryHQRequestID ||
      (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function'
        ? globalThis.crypto.randomUUID()
        : `hq-${Date.now()}-${Math.random().toString(16).slice(2)}`);
    try {
      storage?.setItem(HQ_REQUEST_ID_KEY, id);
    } catch (_) {
      // The server still owns the durable operation.
    }
  }
  memoryHQRequestID = id;
  return id;
}

export function clearHQRequestID(storage) {
  memoryHQRequestID = '';
  try {
    storage?.removeItem(HQ_REQUEST_ID_KEY);
  } catch (_) {
    // Storage cleanup is not part of the durable setup transaction.
  }
}

// The request owner, not the presentation phase, classifies server truth.
export function hqRequestOutcome(relationship, status, errorCode = '') {
  if (relationship?.state === 'active') {
    const id = String(relationship.hq_workspace_id || '');
    return status?.valid && id && status.workspace?.id === id && status.workspace?.folder_slug
      ? 'ready'
      : 'stale';
  }
  if (relationship?.state === 'provisioning_hq') return 'paused';
  if (
    [
      'invalid_hq_setup_request',
      'notes_destination_changed',
      'notes_selection_unavailable',
      'notes_folder_invalid',
      'notes_unavailable'
    ].includes(errorCode)
  )
    return 'refused';
  return 'uncertain';
}

let foregroundHQIntent = null;
let pendingHQBody = null;
let pendingHQRoot = '';
let hqFlight = null;
const PENDING_HQ_KEY = 'ori.hq.pendingRequest.v1';
function pendingHQ(body) {
  pendingHQBody = body;
  try {
    if (body)
      window.sessionStorage.setItem(PENDING_HQ_KEY, JSON.stringify({ body, root: pendingHQRoot }));
    else window.sessionStorage.removeItem(PENDING_HQ_KEY);
  } catch (_) {
    /* Keep the same request in memory when storage is unavailable. */
  }
}
export function hasPendingHQRequest() {
  if (!pendingHQBody && typeof window !== 'undefined') {
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(PENDING_HQ_KEY) || 'null');
      pendingHQBody = saved?.body || null;
      pendingHQRoot = String(saved?.root || '');
    } catch (_) {
      /* optional */
    }
  }
  return !!pendingHQBody;
}
export function currentHQIntent() {
  return foregroundHQIntent;
}

async function hqRead(url) {
  const response = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('Could not verify HQ setup. Check again.');
  return response.json();
}

const HQ_FOLDER_ENDPOINT = '/api/personal-assistant/hq/folder';

// The only editable field is the exact alternate the server just reviewed.
// Never infer a folder from a local draft, error string, or a workspace name.
export function hqFolderConflictView(relationship, conflict) {
  if (
    relationship?.state !== 'provisioning_hq' ||
    relationship.hq_workspace_id ||
    relationship.hq_entry_agent_instance_id
  )
    return null;
  const validSlug = slug =>
    typeof slug === 'string' && slug.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
  if (!validSlug(conflict?.requested_slug)) return null;
  if (conflict.if_version && conflict.if_version !== relationship.state_version) return null;
  const { request_id, if_version, review, suggested_slug, requested_slug } = conflict;
  const change =
    validSlug(suggested_slug) &&
    suggested_slug !== requested_slug &&
    typeof request_id === 'string' &&
    request_id &&
    Number.isSafeInteger(if_version) &&
    if_version > 0 &&
    if_version === relationship.state_version &&
    typeof review === 'string' &&
    /^[a-f0-9]{64}$/.test(review)
      ? { request_id, if_version, folder_slug: suggested_slug, review }
      : null;
  const kept = `The folder “${requested_slug}” is already in use. Existing folders stay untouched.`;
  return {
    detail: change
      ? `${kept} Use “${suggested_slug}” instead? Your HQ name and Daily Brief choices stay the same.`
      : `${kept} Free that name, then resume setup.`,
    change
  };
}

export async function loadHQFolderConflict(relationship) {
  if (relationship?.state !== 'provisioning_hq' || relationship.hq_workspace_id) return null;
  try {
    return (await hqRead(HQ_FOLDER_ENDPOINT)).folder_conflict || null;
  } catch (_) {
    // Plain Resume remains possible, but never guess a different folder.
    return null;
  }
}

async function projectHQResult(result = {}, code = '', checkFolder = false) {
  let relationship = result.personal_assistant;
  if (!relationship && code === 'hq_folder_conflict') relationship = result.durable_result;
  let status = null;
  if (!relationship) {
    try {
      relationship = (await hqRead('/api/personal-assistant')).personal_assistant;
    } catch (_) {
      /* unknown */
    }
  }
  if (relationship?.state === 'active') {
    try {
      status = (await hqRead('/api/personal-hq/status')).status;
    } catch (_) {
      /* stale */
    }
  }
  const outcome = hqRequestOutcome(relationship, status, code);
  const flow = hqPresentation();
  const intent = foregroundHQIntent;
  if (outcome === 'ready' || outcome === 'stale') {
    // An active relationship is never offered another build, even if projection failed.
    if (outcome === 'ready') {
      clearHQRequestID(hqStorage());
      pendingHQ(null);
      if (intent && intent.eligible !== false)
        rememberFirstAction(hqStorage(), status.workspace.id);
    }
    for (const name of [
      'ori:personal-hq-changed',
      'ori:workspaces-changed',
      'ori:progression-refresh'
    ]) {
      window.dispatchEvent(new CustomEvent(name, { detail: { source: 'personal_hq_setup' } }));
    }
    await Promise.allSettled([
      window.PersonalHQOnboarding?.refreshHQStatus?.(),
      window.OriHomeCockpit?.refresh?.(),
      window.PersonalAssistantPanel?.refresh?.()
    ]);
    const route = hqExploreRoute(status?.workspace);
    flow?.ready(intent, {
      workspaceId: status?.workspace?.id,
      assistant: relationship,
      stale: outcome === 'stale',
      route,
      refresh: () => checkHQSetup(),
      explore: () => {
        if (route) window.location.href = route;
      }
    });
    return {
      ...result,
      personal_assistant: relationship,
      hq: status,
      outcome,
      presentation: intent
    };
  }
  if (outcome === 'refused') {
    pendingHQ(null);
    flow?.refused(intent);
  } else {
    if (checkFolder && outcome === 'paused')
      result.folder_conflict = await loadHQFolderConflict(relationship);
    const folder = hqFolderConflictView(relationship, result.folder_conflict);
    const rootChanged = ['root_changed', 'hq_folder_directory_changed'].includes(code);
    flow?.unresolved(intent, {
      title: folder
        ? 'Choose where to build your HQ'
        : rootChanged
          ? 'The workspace directory changed'
          : outcome === 'paused'
            ? 'Your confirmed HQ setup is paused'
            : 'Setup needs checking',
      detail:
        folder?.detail ||
        (rootChanged
          ? 'The saved request has not changed. Restore the reviewed workspace directory before resuming setup.'
          : code === 'hq_folder_available' || code === 'hq_setup_conflict'
            ? result.error
            : undefined),
      confirm: folder?.change ? () => submitHQFolderChange(folder.change) : null,
      check: () => checkHQSetup(),
      retry:
        outcome === 'paused'
          ? () => submitReviewedHQ({ paf: true, resuming: true }, {})
          : code !== 'root_changed' && hasPendingHQRequest() && relationship?.state === 'needs_hq'
            ? () => submitReviewedHQ({ paf: true }, {})
            : null,
      retryLabel: outcome === 'paused' ? 'Resume setup' : 'Retry same request'
    });
  }
  return { ...result, personal_assistant: relationship, outcome, presentation: intent };
}

export async function checkHQSetup() {
  if (!foregroundHQIntent && hasPendingHQRequest()) {
    foregroundHQIntent = hqPresentation()?.begin({
      token: 'status-check',
      route: window.location.pathname + window.location.search
    });
    if (foregroundHQIntent) foregroundHQIntent.eligible = false;
  }
  return projectHQResult({}, '', true);
}

export function submitHQFolderChange(change, options) {
  return submitReviewedHQ({ paf: true, resuming: true }, {}, { ...options, folderChange: change });
}

export function submitReviewedHQ(
  target,
  form,
  { root = '', focusOwned = false, folderChange = null, reopen = false } = {}
) {
  if (hqFlight) return hqFlight;
  if (!target?.paf) throw new Error('This action requires a Personal Assistant setup.');
  const retrying = hasPendingHQRequest();
  if (!retrying) pendingHQRoot = root;
  const body =
    folderChange ||
    (target.resuming
      ? { mode: 'resume' }
      : hasPendingHQRequest()
        ? pendingHQBody
        : hqBuildRequestPayload(target, form, hqRequestID(hqStorage())));
  // The browser never replays a change of folder as an uncertain build. A lost
  // response is resolved by the server's paused review or the canonical HQ.
  if (!folderChange) pendingHQ(body);
  // Only an explicit new action gets a presentation lifetime. A retry keeps its
  // old yielded token so late work cannot reclaim a conversation or camera.
  const flow = hqPresentation();
  if (!foregroundHQIntent || (reopen && !flow?.current(foregroundHQIntent)))
    foregroundHQIntent = flow?.begin({
      token: body.request_id || `resume-${Date.now()}`,
      resume: !!target.resuming,
      focusOwned,
      route: window.location.pathname + window.location.search
    });
  // Setup can step the drawer aside before the server reports provisioning.
  // The resting launcher must not offer the plan that is already being built.
  window.PersonalAssistantPanel?.setHQBuilding?.(true);
  hqFlight = (async () => {
    let result = {};
    let code = '';
    try {
      if (retrying && !target.resuming && pendingHQRoot) {
        const currentRoot = hqWorkspaceRootView(await loadHQWorkspaceRoot());
        if (!currentRoot.confirmed || currentRoot.path !== pendingHQRoot) {
          return projectHQResult({}, 'root_changed');
        }
      }
      const response = await fetch(
        folderChange ? HQ_FOLDER_ENDPOINT : '/api/personal-assistant/hq',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body)
        }
      );
      result = await response.json();
      if (!response.ok) code = result.code || 'unknown';
    } catch (_) {
      code = 'unknown';
    }
    const observed = await projectHQResult(result, code);
    if (observed.outcome === 'refused') {
      foregroundHQIntent = null;
      throw new Error(result.error || 'Review the setup and try again. Nothing was created.');
    }
    return observed;
  })().finally(() => {
    hqFlight = null;
    window.PersonalAssistantPanel?.setHQBuilding?.(false);
  });
  return hqFlight;
}

// followUpView turns a follow-up record into a Home projection card view-model.
// A candidate (inferred, unconfirmed) offers Confirm/Dismiss; an active item
// offers Done/Snooze.
export function followUpView(f) {
  if (!f) return null;
  const status = f.status || 'active';
  return {
    id: f.id,
    title: f.title || '',
    detail: f.detail || '',
    counterparty: f.counterparty || '',
    category: followUpCategoryLabel(f.category),
    isCandidate: status === 'candidate',
    relatedTicket: f.related_ticket || null,
    // Additive fields for the workspace follow-ups panel (hq-details-landing).
    // Home's projection ignores them.
    status,
    categoryKey: f.category || '',
    dueAt: f.due_at || '',
    snoozedUntil: f.snoozed_until || '',
    updatedAt: f.updated_at || '',
    source: f.source && typeof f.source === 'object' ? { type: String(f.source.type || '') } : null,
    ...(f.source?.type === 'private_app' && /^[a-f0-9-]{36}:[a-f0-9-]{36}$/.test(f.source.id)
      ? { privateApp: f.source.id.split(':')[0] }
      : {}),
    presentation:
      f.presentation && typeof f.presentation === 'object'
        ? {
            sourceLabel: String(f.presentation.source_label || ''),
            sourceName: String(f.presentation.source_name || ''),
            link: String(f.presentation.link || '')
          }
        : null
  };
}

(function () {
  if (typeof document === 'undefined') return;

  // Mount on either host surface: the legacy /workspaces launcher (#workspaceHub)
  // or the Map-first Home cockpit (#homeCockpit). Gating on the launcher alone
  // would silently drop the Personal HQ map site and every optional HQ mount
  // once Home became the canonical launcher (PRD FR28, FR115).
  const host = document.getElementById('workspaceHub') || document.getElementById('homeCockpit');
  if (!host) return;

  let statusPromise = null;

  async function fetchStatus() {
    if (!statusPromise) {
      statusPromise = (async () => {
        const res = await fetch('/api/personal-hq/status', {
          headers: { Accept: 'application/json' }
        });
        if (!res.ok) throw new Error(`personal hq status ${res.status}`);
        const body = await res.json();
        return body.status;
      })().catch(err => {
        statusPromise = null;
        throw err;
      });
    }
    return statusPromise;
  }

  async function postJSON(url, body) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const message = data && (data.error || data.message);
      throw new Error(message || `${url} -> ${res.status}`);
    }
    return data;
  }

  function toast(message, title, variant) {
    if (window.Toast && typeof window.Toast[variant || 'success'] === 'function') {
      window.Toast[variant || 'success'](message, { title });
    } else if (typeof window.notifyToast === 'function') {
      window.notifyToast(message, variant || 'success');
    }
  }

  // The reserved HQ site names the assistant it belongs to, so the Map needs
  // the bounded relationship facts. This module already owns the HQ status
  // handoff, so it carries this one too rather than adding a second fetcher.
  // A failure is silent: the site falls back to its generic copy.
  async function refreshMapPersonalAssistant() {
    if (
      !window.OriWorkspaceMap ||
      typeof window.OriWorkspaceMap.setPersonalAssistant !== 'function'
    ) {
      return;
    }
    try {
      const res = await fetch('/api/personal-assistant', {
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) return;
      const data = await res.json();
      window.OriWorkspaceMap.setPersonalAssistant(data && data.personal_assistant);
    } catch (_) {
      /* generic HQ site copy is the safe fallback */
    }
  }

  async function refreshHQStatus() {
    statusPromise = null;
    const status = await fetchStatus();
    if (window.OriWorkspaceMap && typeof window.OriWorkspaceMap.setHQStatus === 'function') {
      window.OriWorkspaceMap.setHQStatus(status);
    }
    void refreshMapPersonalAssistant();
    // setHQStatus re-mounts the Map, which destroys any element Ori's
    // walkthrough had marked. Say so, so the walkthrough can re-present its
    // current step rather than keep a mark on a detached node.
    emitHQQuestSignal('hq-status-changed', { valid: !!(status && status.valid) });
    return status;
  }

  function openImportHQModal() {
    const modalElement = document.getElementById('addFolderModal');
    if (!modalElement) {
      toast('Workspace import is unavailable right now.', 'Import unavailable', 'danger');
      return;
    }
    modalElement.dataset.pendingImportMode = 'true';
    modalElement.dataset.pendingEntryPoint = 'personal_hq_import';
    modalElement.dataset.pendingPostCreateAction = 'designate_personal_hq';
    const modal = bootstrapModal('addFolderModal');
    if (modal) modal.show();
  }

  function wireMapActions() {
    window.addEventListener('ori:personal-hq-action', async event => {
      const action = event?.detail?.action;
      if (action === 'build') {
        await openBuildModal();
        return;
      }
      if (action === 'import') {
        openImportHQModal();
        return;
      }
      if (action === 'skip') {
        try {
          await skipHQObjective();
          await refreshHQStatus();
          toast(
            'Personal HQ is still available from the workspace Map whenever you need it.',
            'Not now'
          );
        } catch (_) {
          toast(
            'Could not update Personal HQ setup right now. Try again.',
            'Update failed',
            'danger'
          );
        }
        return;
      }
      if (action === 'clear') {
        try {
          await postJSON('/api/personal-hq/clear');
          await refreshHQStatus();
          toast('The broken Personal HQ link was cleared.', 'Personal HQ');
        } catch (_) {
          toast('Could not clear the Personal HQ link. Try again.', 'Clear failed', 'danger');
        }
      }
    });
  }

  async function resumeHQSetup({ focusOwned = false } = {}) {
    const target = await refreshBuildTarget();
    if (!target.paf || !target.resuming)
      throw new Error('There is no paused Personal HQ setup to resume.');
    const result = await submitReviewedHQ(target, {}, { focusOwned, reopen: true });
    const relationship = result && result.personal_assistant;
    if (relationship?.state === 'active') emitHQQuestSignal('setup-succeeded');
    if (!result.presentation && relationship?.state === 'active')
      await completePAFHQTransition(relationship);
    return relationship;
  }

  // ---- Build My HQ modal ----

  function bootstrapModal(id) {
    const el = document.getElementById(id);
    if (!el || !window.bootstrap || !window.bootstrap.Modal) return null;
    return window.bootstrap.Modal.getOrCreateInstance(el);
  }

  /**
   * Resolve a modal that the user just asked for, complaining loudly if it is
   * not on the page.
   *
   * A plain `if (modal) modal.show()` turns a missing template include into a
   * dead button: no error, no request, nothing for the user OR for us to go on.
   * That is exactly how #322 shipped — the markup lived in a component only
   * reachable from the retired `/workspaces` page, so every Build My HQ entry
   * point silently did nothing. Fail visibly instead.
   */
  function requireModal(id) {
    const modal = bootstrapModal(id);
    if (modal) return modal;
    console.error(
      `[personal-hq] modal #${id} is missing from this page — check that ` +
        'components/personal-hq-modals.tmpl is included by the page layout.'
    );
    toast(
      'Something went wrong opening that dialog. Please reload the page.',
      'Personal HQ',
      'error'
    );
    return null;
  }

  function showBuildWorkspaceRootError(message) {
    const errorBox = document.getElementById('hqBuildWorkspaceRootError');
    if (!errorBox) return;
    errorBox.textContent = message || '';
    errorBox.hidden = !message;
  }

  function renderBuildWorkspaceRoot(state) {
    const view = hqWorkspaceRootView(state);
    const input = document.getElementById('hqBuildWorkspaceRoot');
    const status = document.getElementById('hqBuildWorkspaceRootStatus');
    if (input) input.value = view.path;
    if (status) {
      status.textContent = view.status;
      status.classList.toggle('is-confirmed', view.confirmed);
      status.classList.toggle('is-unconfirmed', !view.confirmed);
    }
  }

  async function loadBuildWorkspaceRoot() {
    const state = await loadHQWorkspaceRoot();
    renderBuildWorkspaceRoot(state);
    return state;
  }

  async function browseBuildWorkspaceRoot() {
    const button = document.getElementById('hqBuildWorkspaceRootBrowseBtn');
    if (button) button.disabled = true;
    showBuildWorkspaceRootError('');
    try {
      const path = await chooseHQWorkspaceRoot();
      if (path) {
        const input = document.getElementById('hqBuildWorkspaceRoot');
        const status = document.getElementById('hqBuildWorkspaceRootStatus');
        if (input) input.value = path;
        if (status) {
          status.textContent = 'Selected. Build My HQ to confirm this directory.';
          status.classList.remove('is-confirmed');
          status.classList.add('is-unconfirmed');
        }
      }
    } catch (error) {
      showBuildWorkspaceRootError(error.message || 'Could not open the folder picker.');
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function saveBuildWorkspaceRoot() {
    const input = document.getElementById('hqBuildWorkspaceRoot');
    const workspaceRoot = (input?.value || '').trim();
    if (!workspaceRoot) {
      showBuildWorkspaceRootError('Choose a workspace directory before building your HQ.');
      if (input) input.focus();
      return false;
    }

    showBuildWorkspaceRootError('');
    try {
      const state = await saveHQWorkspaceRoot(workspaceRoot);
      renderBuildWorkspaceRoot(state);
      return true;
    } catch (error) {
      showBuildWorkspaceRootError(error.message || 'Could not save the workspace directory.');
      return false;
    }
  }

  // Only a card-origin editor returns a draft. Standalone forms retain their
  // original confirmation boundary and never acquire an implicit Notes choice.
  let reviewEditor = null;

  function fillBuildRequest(draft) {
    for (const [id, key] of [
      ['Name', 'name'],
      ['Timezone', 'timezone'],
      ['Time', 'schedule_time'],
      ['Scope', 'scope']
    ])
      document.getElementById(`hqBuild${id}`).value = draft[key];
    document.getElementById('hqBuildIncludeFuture').checked = draft.include_future_workspaces;
    document.getElementById('hqBuildNotify').checked = draft.notify_on_ready;
    for (const input of document.querySelectorAll('#hqBuildAdvanced .hq-build-days input')) {
      input.checked = draft.schedule_days.includes(input.value);
    }
  }

  async function openBuildModal(editor = null) {
    reviewEditor = editor?.onReturn ? editor : null;
    const tzInput = document.getElementById('hqBuildTimezone');
    const tasks = [];
    if (tzInput && !tzInput.value)
      tasks.push(
        defaultHQTimezone().then(timezone => {
          tzInput.value = timezone;
        })
      );
    tasks.push(loadBuildWorkspaceRoot().catch(error => showBuildWorkspaceRootError(error.message)));
    // Load authoritative relationship state before showing the form, so its copy
    // and its eventual submit target agree with the server rather than with
    // whatever the page happened to know earlier.
    tasks.push(refreshBuildTarget());
    await Promise.all(tasks);
    const errorBox = document.getElementById('hqBuildError');
    if (errorBox) errorBox.hidden = true;
    applyBuildAssistantCopy();
    if (reviewEditor) {
      fillBuildRequest(reviewEditor.draft);
      document.getElementById('hqBuildWorkspaceRoot').value = reviewEditor.root;
      document.getElementById('hqBuildModalTitle').textContent = 'Customize setup';
      document.getElementById('hqBuildSubmitBtn').textContent = 'Return to review';
      document.getElementById('hqBuildAssistantIntro').textContent =
        'Edit your setup, then return to review it. Nothing is built here.';
    }
    buildModalStartedForPAF = !!buildTarget.paf;
    const modal = requireModal('hqBuildModal');
    if (modal) {
      // Bootstrap ignores hide while its entrance is transitioning. Do not
      // expose a submit action that can silently lose the user's click.
      document.getElementById('hqBuildSubmitBtn').disabled = true;
      modal.show();
    }
    // Observational: Ori's HQ walkthrough uses this to advance to its final
    // step, where the existing form owns all editing and confirmation.
    if (modal) emitHQQuestSignal('build-form-opened');
  }

  // The submit target for the form that is currently open. Refreshed at open and
  // again at submit, because the relationship can change under a form left open.
  let buildTarget = hqBuildTarget(null);
  let buildModalStartedForPAF = false;

  async function refreshBuildTarget() {
    try {
      const res = await fetch('/api/personal-assistant', {
        headers: { Accept: 'application/json' }
      });
      if (!res.ok) {
        buildTarget = { ...hqBuildTarget(null), unavailable: true };
        return buildTarget;
      }
      const data = await res.json();
      buildTarget = hqBuildTarget(data && data.personal_assistant);
    } catch (_) {
      // Do not turn an unreadable relationship into a legacy create: that
      // could make a second HQ while a saved setup is still in progress.
      buildTarget = { ...hqBuildTarget(null), unavailable: true };
    }
    return buildTarget;
  }

  function applyBuildAssistantCopy() {
    const copy = hqBuildAssistantCopy(buildTarget);
    const title = document.getElementById('hqBuildModalTitle');
    const intro = document.getElementById('hqBuildAssistantIntro');
    const submit = document.getElementById('hqBuildSubmitBtn');
    const resumable = !!buildTarget.resuming;
    const root = document.getElementById('hqBuildWorkspaceRoot')?.closest('.hq-build-root');
    const name = document.getElementById('hqBuildName')?.closest('.mb-3');
    const timezone = document.getElementById('hqBuildTimezone')?.closest('.mb-3');
    const advanced = document.getElementById('hqBuildAdvancedToggle');
    const errorBox = document.getElementById('hqBuildError');
    if (root) root.hidden = resumable;
    if (name) name.hidden = resumable;
    if (timezone) timezone.hidden = resumable;
    if (advanced) advanced.hidden = resumable;
    if (submit) submit.disabled = !!buildTarget.unavailable;
    if (errorBox && buildTarget.unavailable) {
      errorBox.textContent = 'Could not verify the assistant setup. Close this window and retry.';
      errorBox.hidden = false;
    }
    if (intro) {
      // textContent, not innerHTML: the assistant's name is user-controlled.
      intro.textContent = copy.show ? copy.intro : '';
      intro.hidden = !copy.show;
    }
    if (title) title.textContent = copy.show ? copy.title : 'Build My HQ';
    if (submit) submit.textContent = copy.show ? copy.submitLabel : 'Build My HQ';
  }

  // Bounded local notices for Ori's deterministic HQ walkthrough.
  //
  // They are diagnostics, not a control channel: every one of them is safe to
  // ignore, and removing the walkthrough leaves this module unchanged. They
  // carry a stage name only — never the HQ name, the schedule, or any other
  // form data.
  function emitHQQuestSignal(stage, detail = {}) {
    try {
      window.dispatchEvent(
        new CustomEvent('ori:hq-quest-signal', { detail: { stage, ...detail } })
      );
    } catch (_) {
      // Never let a diagnostic break the build flow.
    }
  }

  function collectBuildRequest() {
    const name = (document.getElementById('hqBuildName')?.value || '').trim() || 'My HQ';
    const timezone = (document.getElementById('hqBuildTimezone')?.value || '').trim();
    const scheduleDays = Array.from(
      document.querySelectorAll('#hqBuildAdvanced .hq-build-days input:checked')
    ).map(i => i.value);
    const scheduleTime = document.getElementById('hqBuildTime')?.value || '';
    const scope = document.getElementById('hqBuildScope')?.value || 'all';
    const includeFuture = !!document.getElementById('hqBuildIncludeFuture')?.checked;
    const notify = !!document.getElementById('hqBuildNotify')?.checked;
    return {
      name,
      timezone,
      schedule_days: scheduleDays,
      schedule_time: scheduleTime,
      scope,
      include_future_workspaces: includeFuture,
      notify_on_ready: notify
    };
  }

  function wireBuildModal() {
    document.getElementById('hqBuildModal')?.addEventListener('shown.bs.modal', () => {
      document.getElementById('hqBuildSubmitBtn').disabled = !!buildTarget.unavailable;
    });
    document.getElementById('hqBuildModal')?.addEventListener('hidden.bs.modal', () => {
      const editor = reviewEditor;
      reviewEditor = null;
      if (editor)
        editor.onReturn(
          collectBuildRequest(),
          document.getElementById('hqBuildWorkspaceRoot').value.trim()
        );
    });
    const browseButton = document.getElementById('hqBuildWorkspaceRootBrowseBtn');
    if (browseButton) browseButton.addEventListener('click', () => browseBuildWorkspaceRoot());
    const workspaceRootInput = document.getElementById('hqBuildWorkspaceRoot');
    if (workspaceRootInput) {
      workspaceRootInput.addEventListener('input', () => {
        const status = document.getElementById('hqBuildWorkspaceRootStatus');
        if (!status) return;
        status.textContent = 'Changed. Build My HQ to confirm this directory.';
        status.classList.remove('is-confirmed');
        status.classList.add('is-unconfirmed');
      });
    }

    const toggle = document.getElementById('hqBuildAdvancedToggle');
    const advanced = document.getElementById('hqBuildAdvanced');
    if (toggle && advanced) {
      toggle.addEventListener('click', () => {
        const expanded = toggle.getAttribute('aria-expanded') === 'true';
        toggle.setAttribute('aria-expanded', String(!expanded));
        advanced.hidden = expanded;
      });
    }

    const submitBtn = document.getElementById('hqBuildSubmitBtn');
    if (!submitBtn) return;
    submitBtn.addEventListener('click', async () => {
      if (reviewEditor) {
        bootstrapModal('hqBuildModal')?.hide();
        return;
      }
      if (hasPendingHQRequest()) {
        bootstrapModal('hqBuildModal')?.hide();
        await checkHQSetup();
        return;
      }
      const errorBox = document.getElementById('hqBuildError');
      let modalClosed = null;
      const focusOwned = document.getElementById('hqBuildModal').contains(document.activeElement);
      submitBtn.disabled = true;
      if (errorBox) errorBox.hidden = true;
      try {
        // Re-read the relationship at submit time: a form left open while the
        // relationship changed must not post to the wrong consequence.
        const target = await refreshBuildTarget();
        if (target.unavailable)
          throw new Error('Could not verify the assistant setup. Retry before continuing.');
        if (buildModalStartedForPAF && !target.paf)
          throw new Error(
            'This Personal HQ setup has changed. Close and reopen this form to refresh its next step.'
          );
        if (target.resuming) applyBuildAssistantCopy();
        if (!target.resuming) {
          const workspaceRootSaved = await saveBuildWorkspaceRoot();
          if (!workspaceRootSaved) return;
        }
        if (target.paf) {
          const form = collectBuildRequest(); // Standalone still intentionally omits Notes.
          const element = document.getElementById('hqBuildModal');
          modalClosed = new Promise(resolve =>
            element.addEventListener('hidden.bs.modal', resolve, { once: true })
          );
          bootstrapModal('hqBuildModal')?.hide();
          const observed = await submitReviewedHQ(target, form, {
            root: document.getElementById('hqBuildWorkspaceRoot').value,
            focusOwned,
            reopen: true
          });
          if (observed.personal_assistant?.state === 'active') emitHQQuestSignal('setup-succeeded');
          if (!observed.presentation && observed.personal_assistant?.state === 'active')
            await completePAFHQTransition(observed.personal_assistant);
          return;
        }
        await postJSON(target.endpoint, hqBuildRequestPayload(target, collectBuildRequest(), ''));

        const modal = bootstrapModal('hqBuildModal');
        if (modal) modal.hide();
        emitHQQuestSignal('setup-succeeded');

        // Legacy path: unchanged, including its reload and omitted Notes.
        toast('Your Personal HQ is ready.', 'Personal HQ built');
        window.setTimeout(() => {
          window.location.href = '/';
        }, 700);
      } catch (err) {
        if (modalClosed) {
          await modalClosed;
          bootstrapModal('hqBuildModal')?.show();
        }
        if (errorBox) {
          errorBox.textContent =
            err && err.message ? err.message : 'Could not build your Personal HQ. Try again.';
          errorBox.hidden = false;
        }
      } finally {
        submitBtn.disabled = !!buildTarget.unavailable;
      }
    });
  }

  /*
   * completePAFHQTransition refreshes the surfaces the new HQ changes, in place.
   *
   * A hard reload here would be a lie about what happened: it would look
   * identical whether the build succeeded or the page simply navigated. So each
   * surface is refreshed through its existing seam, and if a refresh fails the
   * user is told the HQ *was* built and only the view is stale — never invited
   * to create a second one.
   */
  async function completePAFHQTransition(relationship) {
    const assistant = String(relationship?.display_name || '').trim() || 'Your assistant';
    let refreshFailed = false;

    // Personal HQ status drives the Map: the reserved site gives way to the real
    // workspace once this lands.
    try {
      await refreshHQStatus();
    } catch (_) {
      refreshFailed = true;
    }
    // The shared cockpit workspace tree and progression refresh through the
    // real event names those modules actually listen for.
    for (const event of [
      'ori:personal-hq-changed',
      'ori:workspaces-changed',
      'ori:progression-refresh'
    ]) {
      try {
        window.dispatchEvent(new CustomEvent(event, { detail: { source: 'personal_hq_setup' } }));
      } catch (_) {
        refreshFailed = true;
      }
    }
    try {
      if (window.OriHomeCockpit && typeof window.OriHomeCockpit.refresh === 'function') {
        await window.OriHomeCockpit.refresh();
      }
    } catch (_) {
      refreshFailed = true;
    }
    // The launcher/Today identity surfaces re-fetch through their own seam and
    // fan out via the personal-assistant:status event they already emit.
    try {
      if (
        window.PersonalAssistantPanel &&
        typeof window.PersonalAssistantPanel.refresh === 'function'
      ) {
        await window.PersonalAssistantPanel.refresh();
      }
    } catch (_) {
      refreshFailed = true;
    }

    if (refreshFailed) {
      toast(
        'HQ was built; reload to refresh the Map.',
        `${assistant}’s Personal HQ is ready`,
        'warning'
      );
      return;
    }
    toast(
      `${assistant} now has a home base. Plan my first day is ready on Home.`,
      `${assistant}’s Personal HQ is ready`
    );
  }

  async function fetchUpgradePreview() {
    const res = await fetch('/api/personal-hq/upgrade/preview', {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.plan ? data.plan : null;
  }

  function renderUpgrade(mount, view) {
    mount.innerHTML = '';
    if (!view || !view.show) {
      mount.hidden = true;
      return;
    }
    mount.hidden = false;

    const card = document.createElement('div');
    card.className = 'hq-upgrade-card';
    const heading = document.createElement('h4');
    heading.className = 'hq-upgrade-heading';
    heading.textContent = view.heading;
    card.appendChild(heading);

    if (view.blocked) {
      const ul = document.createElement('ul');
      (view.reasons || []).forEach(r => {
        const li = document.createElement('li');
        li.textContent = r;
        ul.appendChild(li);
      });
      card.appendChild(ul);
      mount.appendChild(card);
      return;
    }

    if (view.additions.length) {
      const subtitle = document.createElement('p');
      subtitle.className = 'hq-upgrade-subtitle';
      subtitle.textContent = 'This will add:';
      const ul = document.createElement('ul');
      view.additions.forEach(a => {
        const li = document.createElement('li');
        li.textContent = a;
        ul.appendChild(li);
      });
      card.append(subtitle, ul);
    }
    if (view.preserved.length) {
      const preserved = document.createElement('p');
      preserved.className = 'hq-upgrade-preserved';
      preserved.textContent = 'Your existing setup is preserved: ' + view.preserved.join('; ');
      card.appendChild(preserved);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'modern-btn modern-btn-primary modern-btn-sm';
    btn.textContent = view.applyLabel;
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await postJSON('/api/personal-hq/upgrade/apply');
        toast('Your Personal HQ is up to date.', 'Upgrade applied', 'success');
        await wireUpgrade();
      } catch (_) {
        toast(
          'The upgrade did not fully complete — you can retry.',
          'Upgrade incomplete',
          'danger'
        );
        btn.disabled = false;
      }
    });
    card.appendChild(btn);
    mount.appendChild(card);
  }

  // wireUpgrade shows an explicit, confirmable upgrade card for a VALID
  // designated HQ that is not yet on the current provisioning version. Additive:
  // a no-op when the page has no #hqUpgradeMount, or when there is no valid HQ,
  // or when the HQ is already up to date (upgradeView returns show:false).
  async function wireUpgrade() {
    const mount = document.getElementById('hqUpgradeMount');
    if (!mount) return;
    let status;
    try {
      status = await fetchStatus();
    } catch (_) {
      return;
    }
    if (!status || !status.valid) {
      mount.hidden = true;
      return;
    }
    let plan;
    try {
      plan = await fetchUpgradePreview();
    } catch (_) {
      return;
    }
    renderUpgrade(mount, upgradeView(plan));
  }

  async function fetchEmailStatus() {
    const res = await fetch('/api/personal-hq/email/status', {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data && data.status ? data.status : null;
  }

  // connectEmail opens the existing Vault email OAuth popup (least-privilege
  // read scope) and, on success, links the returned account to the HQ. It
  // depends on the Vault email OAuth being configured; failures surface as a
  // toast rather than a broken flow.
  function connectEmail() {
    const popup = window.open(
      '/api/vault/email-oauth/start?provider=gmail',
      'ori-hq-email',
      'width=520,height=680'
    );
    if (!popup) {
      toast('Allow pop-ups to connect your email.', 'Popup blocked', 'danger');
      return;
    }
    const onMessage = async event => {
      const data = event && event.data;
      if (!data || data.type !== 'ori:vault-email-oauth') return;
      window.removeEventListener('message', onMessage);
      if (!data.success || !data.account || !data.account.id) {
        toast(
          data && data.error ? data.error : 'Could not connect your email.',
          'Connect failed',
          'danger'
        );
        return;
      }
      try {
        await postJSON('/api/personal-hq/email/link', { account_id: data.account.id });
        toast('Email connected to your Personal HQ.', 'Connected', 'success');
        await wireEmail();
      } catch (_) {
        toast('Connected the account but could not link it to your HQ.', 'Link failed', 'danger');
      }
    };
    window.addEventListener('message', onMessage);
  }

  // renderEmail renders the Email inventory chip — a first-class HQ loadout item
  // with its own state and setup routing. The chip's action routes correctly:
  // 'settings' (server has no OAuth client) opens Settings, 'connect' opens the
  // OAuth popup, 'disconnect' unlinks.
  function renderEmail(mount, view) {
    mount.innerHTML = '';
    mount.hidden = false;

    const card = document.createElement('div');
    card.className = 'hq-loadout-chip hq-email-' + view.state;

    const head = document.createElement('div');
    head.className = 'hq-loadout-chip-head';
    const name = document.createElement('span');
    name.className = 'hq-loadout-chip-name';
    name.textContent = view.chip || 'Email';
    const state = document.createElement('span');
    state.className = 'hq-loadout-chip-state hq-loadout-chip-state-' + (view.chipState || 'empty');
    state.textContent = chipStateLabel(view.chipState);
    head.append(name, state);
    card.appendChild(head);

    if (view.detail) {
      const detail = document.createElement('p');
      detail.className = 'hq-loadout-chip-detail';
      detail.textContent = view.detail;
      card.appendChild(detail);
    }

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'modern-btn modern-btn-sm ' +
      (view.action === 'disconnect' ? 'modern-btn-secondary' : 'modern-btn-primary');
    btn.textContent = view.actionLabel;
    btn.addEventListener('click', async () => {
      if (view.action === 'settings') {
        window.location.href = '/settings#google-account';
        return;
      }
      if (view.action === 'disconnect') {
        btn.disabled = true;
        try {
          await postJSON('/api/personal-hq/email/unlink');
          toast('Email disconnected.', 'Disconnected', 'success');
          await wireEmail();
        } catch (_) {
          toast('Could not disconnect the email account.', 'Error', 'danger');
          btn.disabled = false;
        }
        return;
      }
      connectEmail();
    });
    card.appendChild(btn);
    mount.appendChild(card);
  }

  // wireEmail renders the Email loadout chip for a valid designated HQ. Additive:
  // a no-op when the page has no #hqEmailMount or no valid HQ.
  async function wireEmail() {
    const mount = document.getElementById('hqEmailMount');
    if (!mount) return;
    let status;
    try {
      status = await fetchStatus();
    } catch (_) {
      return;
    }
    if (!status || !status.valid) {
      mount.hidden = true;
      return;
    }
    const emailStatus = await fetchEmailStatus().catch(() => null);
    renderEmail(mount, emailSetupView(emailStatus));
  }

  async function fetchProposals() {
    const res = await fetch('/api/personal-hq/mail/proposals', {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.proposals) ? data.proposals : [];
  }

  // renderReplyCard builds one confirm-gated review card using textContent for
  // all user/email-derived fields (never innerHTML), so untrusted recipients,
  // subject, and body can never inject markup.
  function renderReplyCard(view) {
    const card = document.createElement('div');
    card.className = 'hq-reply-card';

    const heading = document.createElement('h4');
    heading.className = 'hq-reply-heading';
    heading.textContent = 'Review reply before sending';
    card.appendChild(heading);

    const meta = document.createElement('dl');
    meta.className = 'hq-reply-meta';
    [
      ['To', view.to],
      ['Subject', view.subject]
    ].forEach(([label, value]) => {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      meta.append(dt, dd);
    });
    card.appendChild(meta);

    const body = document.createElement('pre');
    body.className = 'hq-reply-body';
    body.textContent = view.body;
    card.appendChild(body);

    if (view.statusNote) {
      const note = document.createElement('p');
      note.className = 'hq-reply-note';
      note.textContent = view.statusNote;
      card.appendChild(note);
    }

    const actions = document.createElement('div');
    actions.className = 'hq-reply-actions';

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.className = 'modern-btn modern-btn-primary modern-btn-sm';
    sendBtn.textContent = view.actionLabel;
    sendBtn.addEventListener('click', async () => {
      sendBtn.disabled = true;
      try {
        await postJSON('/api/personal-hq/mail/confirm', {
          id: view.id,
          expected_hash: view.payloadHash
        });
        toast('Your reply was sent.', 'Sent', 'success');
        await wireMailReview();
      } catch (e) {
        toast(e && e.message ? e.message : 'The reply could not be sent.', 'Send failed', 'danger');
        sendBtn.disabled = false;
      }
    });

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'modern-btn modern-btn-secondary modern-btn-sm';
    cancelBtn.textContent = 'Discard';
    cancelBtn.addEventListener('click', async () => {
      try {
        await postJSON('/api/personal-hq/mail/cancel', { id: view.id });
        await wireMailReview();
      } catch (_) {
        toast('Could not discard the draft.', 'Error', 'danger');
      }
    });

    actions.append(sendBtn, cancelBtn);
    card.appendChild(actions);
    return card;
  }

  // wireMailReview shows confirm-gated review cards for actionable reply drafts.
  // Additive: a no-op without #hqMailReviewMount or a valid HQ.
  async function wireMailReview() {
    const mount = document.getElementById('hqMailReviewMount');
    if (!mount) return;
    let status;
    try {
      status = await fetchStatus();
    } catch (_) {
      return;
    }
    if (!status || !status.valid) {
      mount.hidden = true;
      return;
    }
    let proposals;
    try {
      proposals = await fetchProposals();
    } catch (_) {
      return;
    }
    const actionable = proposals.filter(p => p.status === 'draft' || p.status === 'failed');
    mount.innerHTML = '';
    if (!actionable.length) {
      mount.hidden = true;
      return;
    }
    mount.hidden = false;
    actionable.forEach(p => mount.appendChild(renderReplyCard(replyProposalView(p))));
  }

  async function fetchHomeFollowUps() {
    const res = await fetch('/api/personal-hq/followups/home', {
      headers: { Accept: 'application/json' }
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.followups) ? data.followups : [];
  }

  function renderFollowUpCard(view, mount) {
    const card = document.createElement('div');
    card.className = 'hq-followup-card';
    card.dataset.followupId = view.id;

    const cat = document.createElement('span');
    cat.className = 'hq-followup-category';
    cat.textContent = view.counterparty ? `${view.category}: ${view.counterparty}` : view.category;
    card.appendChild(cat);

    const title = document.createElement('p');
    title.className = 'hq-followup-title';
    title.textContent = view.title;
    card.appendChild(title);

    if (view.detail) {
      const detail = document.createElement('p');
      detail.className = 'hq-followup-detail';
      detail.textContent = view.detail;
      card.appendChild(detail);
    }
    // HQ does not close or snooze follow-ups (Mail spin-off FR20); management
    // lives in the Email Ops workspace. Make a ticket changes neither: it only adds
    // a link, and it is how an HQ commitment becomes a workspace's work (PRD 760).
    if (view.relatedTicket) {
      card.appendChild(renderRelatedTicket(document, view.relatedTicket));
    } else if (!view.isCandidate) {
      const actions = document.createElement('div');
      actions.className = 'hq-followup-actions';
      const make = document.createElement('button');
      make.type = 'button';
      make.className = 'modern-btn modern-btn-secondary modern-btn-sm';
      make.textContent = 'Make a ticket';
      make.addEventListener('click', () => {
        void startMakeTicket(document, card, make, view.id, {
          fetchImpl: (url, options) => fetch(url, options),
          onChanged: wireFollowUps,
          root: mount
        });
      });
      actions.appendChild(make);
      card.appendChild(actions);
    }
    return card;
  }

  // wireFollowUps renders the bounded Home follow-up projection. Additive:
  // no-op without #hqFollowUpMount or a valid HQ.
  async function wireFollowUps() {
    const mount = document.getElementById('hqFollowUpMount');
    if (!mount) return;
    let status;
    try {
      status = await fetchStatus();
    } catch (_) {
      return;
    }
    if (!status || !status.valid) {
      mount.hidden = true;
      return;
    }
    let items;
    try {
      items = await fetchHomeFollowUps();
    } catch (_) {
      return;
    }
    mount.innerHTML = '';
    if (!items.length) {
      mount.hidden = true;
      return;
    }
    mount.hidden = false;
    const heading = document.createElement('h4');
    heading.className = 'hq-followup-heading';
    heading.textContent = 'Follow-ups';
    mount.appendChild(heading);
    items.forEach(f => {
      const view = followUpView(f);
      if (view) mount.appendChild(renderFollowUpCard(view, mount));
    });
    // Read-only surfacing: send the user to the Email Ops workspace to act on
    // these (Mail spin-off FR20). Best-effort — omit the link if no Email Ops
    // workspace exists.
    try {
      const res = await fetch('/api/personal-hq/email-ops', {
        headers: { Accept: 'application/json' }
      });
      if (res.ok) {
        const eo = (await res.json()).status || {};
        if (eo.exists && eo.workspace_slug) {
          const link = document.createElement('a');
          link.className = 'hq-followup-manage-link';
          link.href = `/workspaces/${encodeURIComponent(eo.workspace_slug)}`;
          link.textContent = 'Manage in Email Ops →';
          mount.appendChild(link);
        }
      }
    } catch (_) {
      /* non-fatal: the read-only list still renders */
    }
  }

  function renderJournalEditor(mount, view) {
    mount.innerHTML = '';
    const card = document.createElement('div');
    card.className = 'hq-journal-card';

    const heading = document.createElement('h4');
    heading.className = 'hq-journal-heading';
    heading.textContent = 'End-of-day journal';
    card.appendChild(heading);

    if (view.degraded) {
      const note = document.createElement('p');
      note.className = 'hq-journal-note';
      note.textContent = 'Some activity could not be loaded — the draft may be incomplete.';
      card.appendChild(note);
    }

    const editor = document.createElement('textarea');
    editor.className = 'hq-journal-editor';
    editor.rows = 10;
    editor.value = view.draft;
    editor.setAttribute('aria-label', 'End-of-day journal draft');
    card.appendChild(editor);

    const actions = document.createElement('div');
    actions.className = 'hq-journal-actions';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'modern-btn modern-btn-primary modern-btn-sm';
    saveBtn.textContent = 'Save journal';
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        const saved = await postJSON('/api/personal-hq/journal/save', {
          local_date: view.localDate,
          content: editor.value
        });
        toast(
          journalSavedMessage(saved),
          'Saved',
          saved && saved.daily_note === 'failed' ? 'warning' : 'success'
        );
        mount.innerHTML = '';
        mount.appendChild(journalLauncher(mount));
      } catch (e) {
        toast(e && e.message ? e.message : 'Could not save the journal.', 'Save failed', 'danger');
        saveBtn.disabled = false;
      }
    });

    const dismissBtn = document.createElement('button');
    dismissBtn.type = 'button';
    dismissBtn.className = 'modern-btn modern-btn-secondary modern-btn-sm';
    dismissBtn.textContent = 'Not now';
    dismissBtn.addEventListener('click', async () => {
      // Dismiss is a pure no-op server-side; just collapse the editor.
      try {
        await postJSON('/api/personal-hq/journal/dismiss');
      } catch (_) {
        /* no-op */
      }
      mount.innerHTML = '';
      mount.appendChild(journalLauncher(mount));
    });

    actions.append(saveBtn, dismissBtn);
    card.appendChild(actions);
    mount.appendChild(card);
    editor.focus();
  }

  function journalLauncher(mount) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'modern-btn modern-btn-secondary modern-btn-sm hq-journal-launch';
    btn.textContent = 'Write your end-of-day journal';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await fetch('/api/personal-hq/journal/propose', {
          headers: { Accept: 'application/json' }
        });
        const data = res.ok ? await res.json() : null;
        renderJournalEditor(mount, journalPromptView(data && data.proposal));
      } catch (_) {
        toast('Could not open the journal.', 'Error', 'danger');
        btn.disabled = false;
      }
    });
    return btn;
  }

  // wireJournal shows an on-demand end-of-day journal launcher. Additive: no-op
  // without #hqJournalMount or a valid HQ. (A scheduled prompt is a future add.)
  async function wireJournal() {
    const mount = document.getElementById('hqJournalMount');
    if (!mount) return;
    let status;
    try {
      status = await fetchStatus();
    } catch (_) {
      return;
    }
    if (!status || !status.valid) {
      mount.hidden = true;
      return;
    }
    mount.hidden = false;
    mount.innerHTML = '';
    const launcher = journalLauncher(mount);
    mount.appendChild(launcher);
    // The Notes panel's "Write today's Journal" arrives here: open the editor,
    // then scrub the query so a reload does not open it again.
    if (journalRequested(window.location.search)) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('journal');
        window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      } catch (_) {
        /* a cosmetic tidy never blocks the editor */
      }
      // On Home the journal lives in the Updates flyout, closed until asked for.
      const updates = document.getElementById('cockpitRailToggle');
      if (updates?.getAttribute('aria-expanded') === 'false') updates.click();
      mount.scrollIntoView?.({ block: 'center' });
      launcher.click();
    }
  }

  async function initializeWorkspaceDerivedUI() {
    const onboardingStatus = await loadOnboardingStatus();
    if (!onboardingGateDecision(onboardingStatus).allowWorkspaceHydration) return;

    void refreshHQStatus().catch(() => {
      /* Status is additive; a degraded HQ service must not block the launcher. */
    });
    void wireUpgrade();
    void wireEmail();
    void wireMailReview();
    void wireFollowUps();
    void wireJournal();
  }

  // The Today card opens this same form for Adjust…, rather than maintaining a
  // second modal or a second submission controller.
  window.PersonalHQOnboarding = { openBuildModal, refreshHQStatus, resumeHQSetup };

  function init() {
    wireMapActions();
    wireBuildModal();
    void initializeWorkspaceDerivedUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
