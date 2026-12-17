import { expect, test, type Page, type Route } from '@playwright/test';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import screenshotManifest from '../docs/readme-screenshots.json' with { type: 'json' };
import {
  assertReadmeSceneContract,
  README_CAPTURE_CLOCK,
  README_SCENES
} from './fixtures/readme-scenes';

const runDirectory = process.env.README_CAPTURE_RUN_DIR;
const rawDirectory = process.env.README_CAPTURE_RAW_DIR;
const sidecarDirectory = process.env.README_CAPTURE_SIDECAR_DIR;
const captureEnvironmentReady = Boolean(runDirectory && rawDirectory && sidecarDirectory);
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const captureAssets = {
  bootstrapCss: path.join(repositoryRoot, 'node_modules/bootstrap/dist/css/bootstrap.min.css'),
  bootstrapJs: path.join(repositoryRoot, 'node_modules/bootstrap/dist/js/bootstrap.bundle.min.js'),
  bootstrapIconsCss: path.join(
    repositoryRoot,
    'node_modules/bootstrap-icons/font/bootstrap-icons.min.css'
  ),
  bootstrapIconsFont: path.join(
    repositoryRoot,
    'node_modules/bootstrap-icons/font/fonts/bootstrap-icons.woff2'
  ),
  oriGuideStatic: path.join(repositoryRoot, 'internal/web/static/characters/ori-guide/static.svg')
};

const sceneStatuses: Array<{ id: string; status: 'passed' | 'failed'; detail?: string }> = [];
const privatePatterns = [
  /\/Users\//i,
  /\/home\//i,
  /\bsk-[a-z0-9]/i,
  /AKIA[0-9A-Z]{16}/,
  /BEGIN PRIVATE KEY/
];

test.skip(
  !captureEnvironmentReady,
  'Use scripts/readme-refresh.sh capture to supply an isolated staged run.'
);

function json(route: Route, payload: unknown, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(payload) });
}

function workspace(id: string) {
  // The Workspace Command scene swaps its fixture ID for the seeded real
  // workspace's UUID (see its test below), so resolve that UUID back to the
  // Product Launch summary; otherwise the header loses its name.
  const sceneID = id === README_SCENES.workspace_command.workspace_id ? 'ws-product-launch' : id;
  const summary =
    README_SCENES.workspaces.find(item => item.id === sceneID) || README_SCENES.workspace_command;
  return {
    ...summary,
    id,
    description: 'Coordinate the launch review, owners, and next decisions.',
    entry_agent_name: 'Mira',
    agents: README_SCENES.workspace_command.agents.map(agent => agent.name),
    agent_instances: README_SCENES.workspace_command.agents.map((agent, index) => ({
      ...agent,
      id: `agent-${index + 1}`,
      entry_point: index === 0,
      source: 'workspace'
    })),
    attachments: [
      {
        id: README_SCENES.workspace_command.files[0].id,
        title: README_SCENES.workspace_command.files[0].name,
        type: 'other',
        file_meta: {
          name: README_SCENES.workspace_command.files[0].name,
          size: 4096,
          status: 'synced'
        }
      }
    ],
    shape: 'managed',
    sidecar_path: `/fictional-workspaces/${sceneID.replace(/^ws-/, '')}`,
    directory_references: [],
    mcp_bindings: [],
    agent_mcp_access: [],
    shared_data: {},
    ticket_counts: ticketPayload().counts,
    workspace_settings: { execution_mode: 'guided' }
  };
}

function taskPayload() {
  return {
    tasks: README_SCENES.workspace_command.tasks.map((item, index) => ({
      ...item,
      description: item.title,
      workspace_id: README_SCENES.workspace_command.workspace_id,
      assigned_to: index === 0 ? 'Mira' : 'Theo',
      created_at: '2026-07-17T12:00:00.000Z',
      updated_at: '2026-07-17T14:00:00.000Z',
      tags: ['launch']
    }))
  };
}

/**
 * The canonical Ticket projection of the same scene work
 * (tasks/prd-workspace-ticket-management.md).
 *
 * Derived from the scene's tasks rather than invented, so the TICKETS count on
 * the workspace header can never disagree with the tasks the screenshot shows.
 * A ticket IS a task evolved in place — one record, one number — so the
 * fixture models it that way too.
 */
function ticketPayload() {
  const owner = README_SCENES.workspaces.find(
    item => item.id === README_SCENES.workspace_command.workspace_id
  );
  const tickets = README_SCENES.workspace_command.tasks.map((item, index) => ({
    id: item.id,
    number: index + 1,
    title: item.title,
    state: item.status === 'in_progress' ? 'in_progress' : 'ready',
    priority: 3,
    source: 'manual',
    workspace_id: README_SCENES.workspace_command.workspace_id,
    owning_workspace_id: README_SCENES.workspace_command.workspace_id,
    owning_workspace_name: owner ? owner.name : 'Workspace',
    version: 1,
    created_at: '2026-07-17T12:00:00.000Z',
    updated_at: '2026-07-17T14:00:00.000Z',
    linked_note_ids: [],
    state_history: []
  }));
  const counts = { backlog: 0, ready: 0, in_progress: 0, review: 0, done: 0, cancelled: 0 };
  for (const ticket of tickets) counts[ticket.state as keyof typeof counts]++;
  return {
    tickets,
    counts,
    count: tickets.length,
    total: tickets.length,
    truncated: false,
    partial_owners: [],
    include_descendants: false
  };
}

// These established fictional workspaces have no new welcome or filing work.
// Supply canonical-shaped read projections, never a seen/delivery mutation.
function workspaceUpdate(id: string) {
  const source = workspace(id);
  return {
    workspace_id: id,
    folder_slug:
      id === README_SCENES.workspace_command.workspace_id
        ? 'product-launch'
        : id.replace(/^ws-/, ''),
    name: source.name,
    observed_at: README_CAPTURE_CLOCK,
    welcome: { state: 'ready', unread_count: 0, messages: [] },
    review: {
      state: 'not_applicable',
      pending_count: 0,
      needs_review_count: 0,
      observed_at: README_CAPTURE_CLOCK
    }
  };
}

async function installFixtureRoutes(page: Page) {
  assertReadmeSceneContract();
  for (const [name, assetPath] of Object.entries(captureAssets)) {
    expect(existsSync(assetPath), `Missing required offline capture asset: ${name}`).toBe(true);
  }
  const unexpectedRequests: string[] = [];
  const consoleErrors: string[] = [];
  // Chrome's own automatic "Failed to load resource: the server responded
  // with a status of NNN" line fires for *any* non-2xx fetch response,
  // independent of whether the page's own JS handled it gracefully -- it is
  // categorically different from a real application bug (a thrown exception
  // or an explicit console.error(...) call from our own code), and several
  // fixture mocks in this file deliberately return a non-2xx status to match
  // a real handler's documented "not applicable"/"not ready" response
  // (e.g. Calendar Ops's capabilities probe on a non-Calendar-Ops
  // workspace). Filtering only this exact network-layer message keeps the
  // check strict for everything that actually indicates a bug.
  const resourceLoadStatusPattern =
    /^Failed to load resource: the server responded with a status of \d+/;
  page.on('console', message => {
    if (message.type() === 'error' && !resourceLoadStatusPattern.test(message.text())) {
      consoleErrors.push(message.text());
    }
  });
  await page.addInitScript(
    ({ clock }) => {
      const RealDate = Date;
      class FixedDate extends RealDate {
        constructor(...args: ConstructorParameters<typeof Date>) {
          super(args.length === 0 ? clock : args[0]);
        }
        static now() {
          return new RealDate(clock).valueOf();
        }
      }
      // @ts-expect-error deterministic capture clock
      window.Date = FixedDate;
    },
    { clock: README_CAPTURE_CLOCK }
  );
  await page.addInitScript(() => {
    const NativeEventSource = window.EventSource;
    class ReadmeCaptureEventSource extends EventTarget {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSED = 2;
      readyState = ReadmeCaptureEventSource.OPEN;
      url: string;
      withCredentials: boolean;

      constructor(url: string | URL, options?: EventSourceInit) {
        const resolved = new URL(String(url), window.location.origin);
        // Long-lived streams the captured pages open. The map's activity feed
        // (task-run show) receives one empty snapshot — nothing running, no
        // parcels — which is exactly an idle city, and then stays quiet.
        const fakedStreams: Record<string, string> = {
          '/api/orchestration/workflow/stream': '',
          '/api/workspace-map/activity/stream': JSON.stringify({ running: [], parcels: [] })
        };
        if (!(resolved.pathname in fakedStreams)) {
          return new NativeEventSource(url, options) as unknown as ReadmeCaptureEventSource;
        }
        super();
        this.url = resolved.toString();
        this.withCredentials = options?.withCredentials || false;
        const snapshot = fakedStreams[resolved.pathname];
        queueMicrotask(() => {
          this.dispatchEvent(new Event('open'));
          if (snapshot) this.dispatchEvent(new MessageEvent('snapshot', { data: snapshot }));
        });
      }

      close() {
        this.readyState = ReadmeCaptureEventSource.CLOSED;
      }
    }
    // @ts-expect-error deterministic API-boundary fixture for an otherwise long-lived stream
    window.EventSource = ReadmeCaptureEventSource;
  });
  await page.context().route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    const base = new URL(test.info().project.use.baseURL as string);
    if (url.origin !== base.origin) {
      // The production templates currently reference a few CDN assets. Serve
      // the pinned Bootstrap assets from node_modules so the real template can
      // initialize offline. All other third-party URLs receive a local stub;
      // the capture never contacts the network.
      if (
        url.hostname === 'cdn.jsdelivr.net' &&
        url.pathname.includes('/bootstrap@5.3.0/dist/css/bootstrap.min.css')
      ) {
        await route.fulfill({ path: captureAssets.bootstrapCss, contentType: 'text/css' });
        return;
      }
      if (
        url.hostname === 'cdn.jsdelivr.net' &&
        url.pathname.includes('/bootstrap@5.3.0/dist/js/bootstrap.bundle.min.js')
      ) {
        await route.fulfill({
          path: captureAssets.bootstrapJs,
          contentType: 'application/javascript'
        });
        return;
      }
      if (
        url.hostname === 'cdn.jsdelivr.net' &&
        url.pathname.includes('/bootstrap-icons@1.11.3/font/bootstrap-icons.css')
      ) {
        await route.fulfill({ path: captureAssets.bootstrapIconsCss, contentType: 'text/css' });
        return;
      }
      if (
        url.hostname === 'cdn.jsdelivr.net' &&
        url.pathname.includes('/bootstrap-icons@1.11.3/font/fonts/bootstrap-icons.woff2')
      ) {
        await route.fulfill({ path: captureAssets.bootstrapIconsFont, contentType: 'font/woff2' });
        return;
      }
      await route.fulfill({ status: 204, body: '' });
      return;
    }
    if (url.pathname === '/characters/ori-guide/sprite.svg') {
      // Chromium does not reliably propagate Playwright's emulated
      // prefers-reduced-motion value into an SVG loaded as an image document.
      // Serve Ori's real reduced-motion asset so the decorative head tilt
      // cannot land on different frames between the two capture passes.
      await route.fulfill({ path: captureAssets.oriGuideStatic, contentType: 'image/svg+xml' });
      return;
    }
    if (!url.pathname.startsWith('/api/')) {
      await route.continue();
      return;
    }
    const pathWithQuery = `${url.pathname}${url.search}`;
    if (url.pathname === '/api/personal-hq/status') {
      await json(route, {
        status: {
          valid: true,
          workspace_id: README_SCENES.personal_hq.id,
          // Keep this older top-level-ID projection: a missing nested id must
          // not match a missing creation intent and invent a first-action card.
          // The drawer's brief row links to the Daily Brief station by slug.
          workspace: { folder_slug: 'northstar-personal-hq' },
          hq_onboarding_state: 'complete'
        }
      });
      return;
    }
    if (url.pathname === '/api/onboarding/status') {
      await json(route, {
        needs_onboarding: false,
        user_name: 'Riley',
        assistant_name: 'Ori',
        timezone: 'UTC'
      });
      return;
    }
    if (url.pathname === '/api/user/profile') {
      // The HQ review reads the optional profile timezone even on a settled
      // visit. This is metadata only, consistent with the capture environment.
      await json(route, { profile: { timezone: 'UTC' } });
      return;
    }
    // No work originates in a chat in this scenario. Only the read-only
    // activity poll is expected; review and write requests must still fail.
    if (
      pathWithQuery === '/api/chat/delegation' &&
      request.method() === 'POST' &&
      request.postData() === JSON.stringify({ action: 'activity' })
    ) {
      await json(route, { work: [] });
      return;
    }
    // Home's README scenes use the established Personal HQ relationship so
    // the hero can intentionally photograph Today in its on-demand drawer.
    // Other routes keep the unbound state and avoid changing their scenes.
    if (url.pathname === '/api/personal-assistant') {
      const surfacePath = new URL(request.frame().url()).pathname;
      await json(route, {
        personal_assistant:
          surfacePath === '/'
            ? {
                state: 'active',
                state_version: 7,
                assistant_id: 'assistant-readme',
                display_name: 'Mira',
                hq_workspace_id: README_SCENES.personal_hq.id,
                availability: { model: { status: 'available', available: true } }
              }
            : { state: 'needs_hire', next_action: 'hire', availability: {} }
      });
      return;
    }
    // Assistant-led File Janitor setup is globally mounted for eligible
    // relationships. This fictional README user already dismissed that
    // recommendation, so the real controller keeps its card hidden while the
    // Home and Map scenes remain exhaustive and deterministic.
    if (url.pathname === '/api/personal-assistant/setup/file-janitor') {
      await json(route, {
        setup: {
          schema_version: 1,
          capability_id: 'file-janitor',
          view_state: 'recommendation_deferred',
          stale: false,
          status_message: 'Filing setup is saved for later.',
          relationship: {
            assistant_id: 'assistant-readme',
            display_name: 'Mira',
            state: 'active',
            eligible: true,
            proactive: true
          },
          actions: []
        }
      });
      return;
    }
    // "Show me a folder" loads its chooser for an active relationship. The
    // README user has no pending offer and no chip folders in this fixture,
    // so the section stays a single button and the scenes stay deterministic.
    if (url.pathname === '/api/personal-assistant/folder-digest') {
      await json(route, {
        folder_digest: {
          offer: null,
          chips: [],
          picker_available: false,
          picker_note:
            'Downloads, Documents and Desktop are not under this home, and the folder dialog is unavailable here.',
          paused: false
        }
      });
      return;
    }
    // The Workspace Map follows the folder agents' looks on their tiles. The
    // README user has started no agent on a folder, so the tiles stay as
    // photographed.
    if (url.pathname === '/api/personal-assistant/folder-agent') {
      await json(route, { folder_agents: [] });
      return;
    }
    // A workspace page asks for its own folder agent report. The README
    // workspace was not started from a folder, so there is none and the
    // report's host stays hidden.
    if (url.pathname.startsWith('/api/personal-assistant/folder-agent/')) {
      await json(route, { folder_agent: null });
      return;
    }
    // "Connect your second brain" reads its ask for an active relationship.
    // The README user already answered it and keeps no notes folder, so no
    // ask joins the drawer and the scenes stay as photographed.
    if (url.pathname === '/api/personal-assistant/second-brain') {
      await json(route, {
        second_brain: {
          status: 'not_connected',
          detected: [],
          ask: { state: 'declined' },
          version: 1
        }
      });
      return;
    }
    // Today checks for a report, but this owner has not started Away Mode.
    // A folder lookup or a state-changing action must still fail the scene.
    if (
      pathWithQuery === '/api/heading-out/review' &&
      request.method() === 'POST' &&
      request.postData() === JSON.stringify({ action: 'summary' })
    ) {
      await json(route, { revision: '', folders: null });
      return;
    }
    if (url.pathname === '/api/personal-assistant/today') {
      await json(route, {
        today: {
          state: 'active',
          relationship_state: 'active',
          display_name: 'Mira',
          hq_workspace_id: README_SCENES.personal_hq.id,
          hq_workspace_slug: 'northstar-personal-hq',
          model: { status: 'available', available: true },
          next_check_in: '2026-07-20T09:00:00.000Z',
          brief: { health: { status: 'available' }, items: [] },
          decisions: { health: { status: 'healthy_empty' }, items: [] },
          priorities: { health: { status: 'healthy_empty' }, items: [] },
          follow_ups: { health: { status: 'healthy_empty' }, items: [] },
          results: { health: { status: 'healthy_empty' }, items: [] },
          // What the one-view drawer shows: one thing needing the user, work
          // under way, and something finished today (the capture clock's day).
          needs_you: {
            health: { status: 'available' },
            items: [
              {
                kind: 'decision',
                title: 'Resolve launch readiness risks',
                detail: 'Two launch tasks need a named owner before the review.',
                route: '/workspaces/product-launch'
              }
            ]
          },
          working_on: {
            health: { status: 'available' },
            items: [
              { kind: 'hq_status', title: 'Northstar Personal HQ' },
              {
                kind: 'task',
                title: 'Review the launch checklist',
                detail: 'Product Launch',
                route: '/workspaces/product-launch'
              }
            ]
          },
          done: {
            health: { status: 'available' },
            items: [
              {
                kind: 'task_result',
                title: 'Drafted the launch decision brief',
                source_at: '2026-07-17T13:10:00.000Z'
              }
            ]
          },
          unavailable_sources: [],
          links: {
            personal_hq: '/workspaces/northstar-personal-hq',
            working_agreement: '/?personal-assistant=working-agreement',
            memory: '/workspaces/northstar-personal-hq#memory',
            advanced: '/agents'
          }
        }
      });
      return;
    }
    // The open drawer asks which workspace the page is about. The hero is the
    // app Home with nothing selected, so the real answer is app-wide: an
    // available context with no subject. The drawer then reads
    // "Context · App-wide" above the message box.
    if (url.pathname === '/api/home-assistant/context') {
      const projects = README_SCENES.workspaces.filter(item => item.kind !== 'group').length;
      await json(route, {
        version: 1,
        status: 'available',
        subject_explicit: false,
        read_at: '2026-07-17T14:00:00.000Z',
        discovery: { status: 'available', count: README_SCENES.workspaces.length },
        project_count: projects,
        group_count: README_SCENES.workspaces.length - projects
      });
      return;
    }
    if (url.pathname === '/api/onboarding/specialists') {
      await json(route, { specialists: [] });
      return;
    }
    // The drawer asks whether Add link is on. The accepted README pictures
    // predate it, and a feature branch cannot re-accept them, so the scenes
    // keep it off until the next README refresh shows it.
    if (url.pathname === '/api/home-assistant/link-context/availability') {
      await json(route, { available: false });
      return;
    }
    if (url.pathname === '/api/onboarding/detect') {
      await json(route, { specialist: null });
      return;
    }
    if (url.pathname === '/api/settings/workspace-root') {
      await json(route, {
        workspace_root: '',
        effective_workspace_root: '/Ori Workspaces',
        default_workspace_root: '/Ori Workspaces',
        source: 'default',
        confirmed: true
      });
      return;
    }
    if (url.pathname === '/api/personal-hq/brief/config') {
      await json(route, { config: README_SCENES.daily_brief.config });
      return;
    }
    if (url.pathname === '/api/personal-hq/brief/current') {
      await json(route, README_SCENES.daily_brief.current);
      return;
    }
    if (url.pathname === '/api/personal-hq/brief/status') {
      await json(route, README_SCENES.daily_brief.status);
      return;
    }
    if (url.pathname === '/api/action-center/opportunities') {
      await json(route, README_SCENES.action_center);
      return;
    }
    // The README scene shows mission findings only; no Home library cards.
    if (url.pathname === '/api/action-center/library') {
      await json(route, { items: [], total: 0 });
      return;
    }
    if (url.pathname === '/api/personal-hq/email-ops') {
      await json(route, {
        status: {
          exists: false,
          open_followup_count: 0
        }
      });
      return;
    }
    // Email Ops setup quest resume card: Home reads this non-creating status on
    // every load. The README user never started the quest, so the real API's
    // answer is exactly this and the card stays hidden.
    if (url.pathname === '/api/host-setup-quests/email_ops_setup/status') {
      await json(route, { exists: false });
      return;
    }
    // Calendar Ops portal: fired unconditionally by home-calendar-ops-portal.js
    // on every page load. None of these README fixtures have a Calendar Ops
    // workspace, so the real API's own "no workspace" shape is the accurate
    // mock (matches internal/calendarhttp.PortalSummary's has_workspace:false
    // branch) -- this keeps the Home scene's Calendar section hidden, same as
    // a genuinely unconfigured profile.
    if (url.pathname === '/api/calendar-ops/home-portal-summary') {
      await json(route, { has_workspace: false });
      return;
    }
    // The Plugins badge (Settings' Tools & integrations item) and the Plugins
    // page banner ask for this. The real API's answer for a Workspace
    // Directory with no Plugins.json keeps both hidden, same as a profile with
    // no plugin list.
    if (url.pathname === '/api/plugins/workspace-list') {
      await json(route, { pending: [], found: false });
      return;
    }
    // The top bar's Vaults launcher asks on every page load whether any vault
    // holds a record. A profile with no vault keeps it hidden, as the README
    // scenes' fictional profile has none.
    if (url.pathname === '/api/vault/vaults') {
      await json(route, { count: 0, vaults: [] });
      return;
    }
    // Overview checks for an existing design on the same vault-free profile.
    // Only the metadata lookup is expected, never a draft or record operation.
    if (url.pathname === '/api/workspace-app' && request.method() === 'POST') {
      const lookup = request.postDataJSON();
      if (
        lookup.action === 'start' &&
        lookup.workspace === README_SCENES.workspace_command.workspace_id
      ) {
        await json(route, { vaults: [], goal: '', advisor: null });
        return;
      }
    }
    if (
      [
        '/api/updates/check',
        '/api/location/current',
        '/api/settings/system-paths',
        '/api/settings/speech',
        '/api/evolution/assistant',
        '/api/personal-hq/upgrade/preview',
        '/api/personal-hq/email/status',
        '/api/settings/email-oauth',
        '/api/personal-hq/mail/proposals',
        '/api/personal-hq/followups/home'
      ].includes(url.pathname)
    ) {
      await json(route, {});
      return;
    }
    if (url.pathname === '/api/workspaces/sync-status') {
      await json(route, { in_sync: true });
      return;
    }
    // Match the fictional active Assistant's available-model state. The drawer
    // now reads the same configured default through its credential-free view.
    if (url.pathname === '/api/settings/system-model') {
      await json(route, { provider: 'openai', model: 'gpt-5', configured: true });
      return;
    }
    if (url.pathname === '/api/home-assistant/model') {
      await json(route, {
        recipient: 'personal',
        source: 'default',
        state: 'configured',
        provider: 'openai',
        model: 'gpt-5',
        settings_href: '/settings#system-model'
      });
      return;
    }
    if (url.pathname === '/api/workspaces/rescan') {
      await json(route, { started: false });
      return;
    }
    if (url.pathname === '/api/tags') {
      await json(route, { tags: [] });
      return;
    }
    if (url.pathname === '/api/workspaces' && url.searchParams.get('tree') === 'true') {
      await json(route, { folders: README_SCENES.workspaces });
      return;
    }
    if (url.pathname === '/api/workspaces') {
      await json(route, { folders: README_SCENES.workspaces });
      return;
    }
    if (
      request.method() === 'GET' &&
      url.pathname === '/api/workspace-updates' &&
      url.search === '?limit=100'
    ) {
      await json(route, {
        items: README_SCENES.workspaces.map(row => workspaceUpdate(row.id)),
        has_more: false
      });
      return;
    }
    const updateID = /^\/api\/workspaces\/([^/]+)\/updates$/.exec(url.pathname)?.[1];
    if (
      request.method() === 'GET' &&
      updateID &&
      !url.search &&
      (updateID === README_SCENES.workspace_command.workspace_id ||
        README_SCENES.workspaces.some(row => row.id === updateID))
    ) {
      await json(route, workspaceUpdate(updateID));
      return;
    }
    // Workspace Details asks whether the workspace is a Home's song (the Song
    // card). No README workspace is one, so the card stays hidden.
    const songCardID = /^\/api\/workspaces\/([^/]+)\/song-card$/.exec(url.pathname)?.[1];
    if (
      request.method() === 'GET' &&
      songCardID &&
      !url.search &&
      (songCardID === README_SCENES.workspace_command.workspace_id ||
        README_SCENES.workspaces.some(row => row.id === songCardID))
    ) {
      await json(route, { linked: false });
      return;
    }
    // Workspace Details asks whether the workspace has any plan, for the
    // "Existing plans" link under Tickets. No README workspace has one, so the
    // link stays hidden and the picture is the same as without the question.
    const planPresenceID = /^\/api\/workspaces\/([^/]+)\/plan-presence$/.exec(url.pathname)?.[1];
    if (
      request.method() === 'GET' &&
      planPresenceID &&
      !url.search &&
      (planPresenceID === README_SCENES.workspace_command.workspace_id ||
        README_SCENES.workspaces.some(row => row.id === planPresenceID))
    ) {
      await json(route, { studio_id: planPresenceID, has_plans: false, active: 0, history: 0 });
      return;
    }
    // The coordinate Workspace Map reads the current user's layout on mount
    // (#292). Fixturing it keeps the capture deterministic: without a saved
    // arrangement the three fictional workspaces would fall back to automatic
    // placement, which is correct but not the picture the README is meant to
    // show. Only GET is answered -- a capture that wrote would not be a capture.
    if (url.pathname === '/api/workspace-map/layout') {
      if (route.request().method() !== 'GET') {
        await json(route, { success: false }, 405);
        return;
      }
      await json(route, {
        success: true,
        layout: {
          schema_version: 1,
          revision: 1,
          snap_to_grid: true,
          positions: {
            'ws-personal-hq': { x: 38, y: 38 },
            'ws-product-launch': { x: 418, y: 38 },
            'ws-research-lab': { x: 228, y: 342 }
          }
        }
      });
      return;
    }
    if (url.pathname === '/api/orchestration/scheduled-tasks/upcoming') {
      await json(route, { tasks: [] });
      return;
    }
    if (url.pathname === '/api/activity/recent') {
      await json(route, { activities: [] });
      return;
    }
    if (url.pathname === '/api/progression') {
      await json(route, {});
      return;
    }
    // Learning mounts beside finite Getting Started and reads saved state.
    // This fictional owner has not enrolled: no offers, observations or earned
    // practice. Only GET is fixtured; a mutation remains an unexpected request.
    if (url.pathname === '/api/learning-missions' && request.method() === 'GET') {
      await json(route, {
        owner: {
          revision: 0,
          preferences: {
            mode: 'on_request',
            workspace_ids: [],
            observe: false,
            guidance: 'guided',
            effort: 'small',
            consent_version: 0
          }
        },
        instances: [],
        observations: []
      });
      return;
    }
    // City Economy: the Home HUD's chips and Energy bar, and the map's Farm
    // badge and harvest pile, all read from this one route.
    if (url.pathname === '/api/economy') {
      await json(route, README_SCENES.economy);
      return;
    }
    if (url.pathname === '/api/orchestration/workspace') {
      await json(
        route,
        workspace(url.searchParams.get('id') || README_SCENES.workspace_command.workspace_id)
      );
      return;
    }
    if (url.pathname === '/api/orchestration/tasks') {
      await json(route, taskPayload());
      return;
    }
    if (url.pathname === '/api/orchestration/backlog') {
      await json(route, { items: [], sync: null });
      return;
    }
    if (url.pathname === '/api/sessions') {
      await json(route, { sessions: [] });
      return;
    }
    // Home now loads the shared role catalog for its agent faces. The scene's
    // custom role labels have no catalog entry; answer deterministically rather
    // than letting this read escape the fictional fixture boundary.
    if (url.pathname === '/api/agents/catalog') {
      await json(route, { entries: [] });
      return;
    }
    if (url.pathname === '/api/agents/dashboard/list') {
      await json(route, {
        agents: README_SCENES.workspace_command.agents.map(agent => ({
          ...agent,
          type: 'cli',
          model: 'gpt-5',
          provider: 'openai'
        }))
      });
      return;
    }
    if (url.pathname === `/api/workspaces/${README_SCENES.workspace_command.workspace_id}/agents`) {
      await json(route, {
        agents: README_SCENES.workspace_command.agents.map(agent => ({
          ...agent,
          type: 'cli',
          model: 'gpt-5',
          provider: 'openai',
          source: 'workspace'
        }))
      });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/assistant-program$/.test(url.pathname)) {
      await json(route, { available: false });
      return;
    }
    // The workspace's role roster. This scene's workspace comes from no
    // blueprint, so it declares no roles — an empty roster is its real state,
    // it renders nothing, and the captured screenshot is unchanged. Its agents
    // are attached without a role id, which is what `unassigned` reports.
    if (/^\/api\/workspaces\/[^/]+\/roles$/.test(url.pathname)) {
      await json(route, {
        roles: {
          workspace_id: README_SCENES.workspace_command.workspace_id,
          roles: [],
          unassigned: [],
          filled_count: 0,
          total_count: 0
        }
      });
      return;
    }
    if (
      url.pathname === `/api/workspaces/${README_SCENES.workspace_command.workspace_id}/files/tree`
    ) {
      await json(route, { files: [] });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/notes$/.test(url.pathname)) {
      const id = url.pathname.split('/')[3];
      await json(route, {
        notes:
          id === README_SCENES.workspace_command.workspace_id
            ? README_SCENES.workspace_command.notes.map(note => ({
                ...note,
                content: 'Launch decision context is ready for review.'
              }))
            : []
      });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/followups$/.test(url.pathname)) {
      await json(route, { followups: [] });
      return;
    }
    // Every workspace page reads its portable checkpoint and shows the result
    // as a chip in the Command header. This is the real handler's answer for a
    // workspace created here whose folder is prepared: native, ready, as of
    // the fixture's last update.
    const continuity = /^\/api\/workspaces\/([^/]+)\/continuity$/.exec(url.pathname);
    if (continuity) {
      await json(route, {
        success: true,
        continuity: {
          workspace_id: decodeURIComponent(continuity[1]),
          state: 'ready',
          checkpoint_at: '2026-07-17T14:00:00.000Z',
          attachment: 'native',
          imported: false,
          background_allowed: true,
          manual_allowed: true,
          tree_ready: true
        }
      });
      return;
    }
    // A workspace's own Daily Brief history panel stays hidden unless it kept
    // briefs; an empty list is the answer for one that never had any.
    if (/^\/api\/workspaces\/[^/]+\/daily-briefs$/.test(url.pathname)) {
      await json(route, { history: [] });
      return;
    }
    // Every workspace page asks for its "Needs you" email list; a workspace
    // with no mailbox linked answers linked=false and the panel stays hidden.
    if (/^\/api\/workspaces\/[^/]+\/email\/needs-you$/.test(url.pathname)) {
      await json(route, { linked: false });
      return;
    }
    // Every workspace's Memory station reads its memory once for its badge.
    if (/^\/api\/workspaces\/[^/]+\/memory$/.test(url.pathname)) {
      await json(route, {
        entries: [],
        unstructured: [],
        raw_size: 0,
        char_budget: 8000,
        over_budget: false
      });
      return;
    }
    if (
      url.pathname === `/api/workspaces/${README_SCENES.workspace_command.workspace_id}/mission`
    ) {
      await json(route, {
        mission: README_SCENES.workspace_command.mission.title,
        cadence: null,
        autonomy_policy: 'watch',
        mission_enabled: false,
        mission_cadence_heartbeat: false,
        last_mission_run_at: null,
        next_mission_run_at: null,
        mission_execution_count: 0,
        mission_failure_count: 0,
        open_findings_count: 0,
        unclassified_mcp_ids: [],
        unclassified_skill_ids: [],
        bindings_ready: true
      });
      return;
    }
    if (
      url.pathname ===
      `/api/workspaces/${README_SCENES.workspace_command.workspace_id}/template-setup/start`
    ) {
      await json(route, { started: false });
      return;
    }
    // A workspace page also asks once whether a folder card left a first task to
    // start. These fictional workspaces came from no folder card.
    if (
      url.pathname ===
      `/api/workspaces/${README_SCENES.workspace_command.workspace_id}/folder-first-task/start`
    ) {
      await json(route, { started: false, reason: 'no_first_task' });
      return;
    }
    // Blueprint Setup Wizard: setup-wizard.js and workspace-map.js both read a
    // workspace's setup state on load, for every workspace regardless of
    // blueprint. These fictional workspaces come from no blueprint, so the
    // accurate mock is the real handler's own answer for that case --
    // setupwizard.Status with applicable:false and state:not_applicable, which
    // keeps the dialog closed and the banner hidden exactly as in production.
    // The GitHub approval panel asks every workspace page whether it has
    // changes awaiting approval. An empty list is the answer for a workspace
    // with no GitHub binding, and the panel then hides itself entirely --
    // which is what keeps this scene identical to before the panel existed.
    if (/^\/api\/workspaces\/[^/]+\/github\/proposals$/.test(url.pathname)) {
      await json(route, { proposals: [] });
      return;
    }
    // Every workspace page reads its effective planning policy on load. These
    // scenes' workspaces are fictional and have no folder on disk, so the
    // accurate mock is the real handler's answer for zero capabilities:
    // general/guided with planning off, and the folder-backed controls
    // reporting themselves unavailable rather than claiming enforcement
    // nothing performs. Planning being off keeps the scene identical to
    // before the Plans workflow existed.
    if (/^\/api\/workspaces\/[^/]+\/planning-policy$/.test(url.pathname)) {
      await json(route, {
        workspace_id: README_SCENES.workspace_command.workspace_id,
        previewed_preset: '',
        capabilities: { has_folder: false, is_repository: false, current_branch: '' },
        policy: {
          version: 1,
          profile: 'general',
          preset: 'guided',
          planning_enabled: false,
          guidance: {
            style: 'feature',
            clarification_depth: 'standard',
            preferred_artifacts: ['prd', 'task_list', 'note'],
            detail_level: 'standard',
            tone: 'practical'
          },
          enforced: [
            {
              key: 'artifact_write',
              label: 'Write planning documents',
              description:
                'Approved plans render their documents into the workspace, checked to stay inside it.',
              enabled: true,
              available: false,
              reason: 'no_workspace_folder',
              detail: 'This workspace has no folder to write documents into.'
            },
            {
              key: 'destructive_confirmation',
              label: 'Confirm destructive actions',
              description:
                'An action that deletes or overwrites stops for your confirmation first.',
              enabled: true,
              available: true
            },
            {
              key: 'execution_mode',
              label: 'Execution mode',
              description:
                'Approved work waits for you to start each step. Approval is still required either way.',
              enabled: true,
              available: true
            },
            {
              key: 'handoff_confirmation',
              label: 'Confirm specialist handoffs',
              description: 'Handing work to a specialist agent stops for your confirmation first.',
              enabled: true,
              available: true
            },
            {
              key: 'note_creation',
              label: 'Save outputs as notes',
              description: 'Useful results are written to workspace notes.',
              enabled: true,
              available: true
            },
            {
              key: 'plan_approval',
              label: 'Explicit plan approval',
              description:
                'No tasks, files, or runs are created until you approve one exact plan version.',
              enabled: true,
              available: true
            },
            {
              key: 'repo_scan',
              label: 'Repository inspection before code work',
              description:
                'Code-oriented execution does not begin until the repository inspection step has completed.',
              enabled: false,
              available: false,
              reason: 'no_workspace_folder',
              detail: 'This workspace has no folder, so there is no repository to inspect.'
            },
            {
              key: 'safe_branch',
              label: 'Branch precondition',
              description:
                'Code execution is blocked on a disallowed branch, and reports the current branch and what to do about it.',
              enabled: true,
              available: false,
              reason: 'no_workspace_folder',
              detail: 'This workspace has no folder, so there is no repository to inspect.'
            },
            {
              key: 'task_materialization',
              label: 'Approval creates the tasks',
              description:
                'Approved plan items become workspace tasks, with the approval recorded on each one.',
              enabled: true,
              available: true
            }
          ]
        }
      });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/setup-wizard$/.test(url.pathname)) {
      await json(route, {
        success: true,
        setup: {
          workspace_id: url.pathname.split('/')[3],
          applicable: false,
          state: 'not_applicable',
          dismissed: false,
          auto_open: false
        }
      });
      return;
    }
    // Calendar Ops: calendar-ops-setup.js and calendar-console.js are loaded
    // globally and both auto-check the current workspace on page load. This
    // fixture workspace isn't a Calendar Ops workspace, so the accurate mocks
    // are each real handler's own "not applicable"/"no binding" shape --
    // internal/calendarhttp.Setup's applicable:false and Capabilities'
    // resolveGateway connector_missing (409), matching production exactly and
    // keeping both modules dormant for this scene.
    if (
      url.pathname === '/api/calendar-ops/setup' &&
      url.searchParams.get('workspace_id') === README_SCENES.workspace_command.workspace_id
    ) {
      await json(route, { applicable: false });
      return;
    }
    if (
      url.pathname === '/api/calendar-ops/capabilities' &&
      url.searchParams.get('workspace_id') === README_SCENES.workspace_command.workspace_id
    ) {
      await json(
        route,
        {
          error: 'no calendar connector is configured for this workspace',
          code: 'connector_missing'
        },
        409
      );
      return;
    }
    // Selecting a map building reads its folder facts, even when the context
    // is then dismissed for capture. Only known fictional workspace GETs qualify.
    const detailID = /^\/api\/workspaces\/([^/]+)$/.exec(url.pathname)?.[1];
    if (
      request.method() === 'GET' &&
      detailID &&
      !url.search &&
      (detailID === README_SCENES.workspace_command.workspace_id ||
        README_SCENES.workspaces.some(row => row.id === detailID))
    ) {
      await json(route, workspace(detailID));
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/native-mcp$/.test(url.pathname)) {
      await json(route, { servers: [] });
      return;
    }
    // The File Janitor panel mounts on every workspace page and asks whether it
    // applies before it can know that it does not. The README fixture workspace
    // is not a Janitor workspace, so it answers no and the panel stays hidden —
    // which is what these screenshots should show.
    //
    // Both prefixes are matched: in-repo callers use the canonical one, and the
    // legacy alias is still served for this release.
    if (/^\/api\/workspaces\/[^/]+\/(file|downloads)-janitor$/.test(url.pathname)) {
      await json(route, { status: { applies: false } });
      return;
    }
    // The stored-only protection projection mounts beside that status check.
    // This fixture has no approved Janitor root, so no folder facts or destination
    // are available; do not fabricate backup evidence for README screenshots.
    if (/^\/api\/workspaces\/[^/]+\/(file|downloads)-janitor\/protection$/.test(url.pathname)) {
      await json(route, {
        workspace_id: url.pathname.split('/')[3],
        state: 'unavailable',
        reason: 'managed_folder_unavailable',
        as_of: README_CAPTURE_CLOCK
      });
      return;
    }
    // Blueprint Intake's Command-view status check also mounts on every
    // workspace page. This fixture has no intake provenance or pending proposal,
    // so its canonical empty response keeps the screenshot unchanged.
    if (/^\/api\/workspaces\/[^/]+\/blueprint-intakes\/pending$/.test(url.pathname)) {
      await json(route, { proposals: [] });
      return;
    }
    // Generic plugin capability and surface catalogs are likewise asked for
    // on every workspace page. This fixture has neither, so both stay empty.
    if (/^\/api\/workspaces\/[^/]+\/capabilities$/.test(url.pathname)) {
      await json(route, { capabilities: [] });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/surfaces$/.test(url.pathname)) {
      await json(route, { surfaces: [] });
      return;
    }
    // The Workshop panel (agent Toolbox tab) mounts for every agent tab that
    // renders, not just the one the user has open, so it loads on every
    // workspace page too. The fixture workspace has no saved Toolboxes.
    if (/^\/api\/workspaces\/[^/]+\/toolboxes$/.test(url.pathname)) {
      await json(route, { toolboxes: [], workspace_version: 0 });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/toolbox-workshop$/.test(url.pathname)) {
      await json(route, {
        workshop: {
          workspace_id: README_SCENES.workspace_command.workspace_id,
          core: [],
          agent_learned: [],
          workspace_provided: [],
          global_library: [],
          capacity: { used: 0, capacity: 0, full: false }
        },
        workspace: README_SCENES.workspace_command.workspace_id,
        workspace_version: 0
      });
      return;
    }
    // The Workshop checks for an available Undo right after it loads (its own
    // repaint, separate from the initial render). Nothing has been switched in
    // this fixture, so the real handler's own "nothing to undo" shape applies.
    if (/^\/api\/workspaces\/[^/]+\/agent-toolboxes\/[^/]+\/undo$/.test(url.pathname)) {
      await json(route, {
        available: false,
        message: 'There is nothing to undo for this agent.',
        workspace: README_SCENES.workspace_command.workspace_id
      });
      return;
    }
    // Goal Prepare loads unconditionally wherever its host exists in the DOM
    // (the shared config surface, relocated on demand into a stat-modal) --
    // see workspace-goal-prepare.js. Nothing has been accepted or recommended
    // yet in this fixture workspace.
    if (/^\/api\/workspaces\/[^/]+\/goal\/brief$/.test(url.pathname)) {
      await json(route, {
        accepted: null,
        proposed: null,
        policy: null,
        goal: README_SCENES.workspace_command.mission.title,
        workspace: README_SCENES.workspace_command.workspace_id,
        workspace_version: 0
      });
      return;
    }
    if (/^\/api\/workspaces\/[^/]+\/goal\/recommendations$/.test(url.pathname)) {
      await json(route, {
        recommendations: {
          message: 'Choose the agent that will carry out this goal to see recommendations.'
        },
        workspace: README_SCENES.workspace_command.workspace_id
      });
      return;
    }
    // The workspace header's TICKETS tile reads its number from the canonical
    // Ticket list, so this scene needs the endpoint even though the capture
    // never opens the Tickets view itself.
    if (/^\/api\/workspaces\/[^/]+\/tickets$/.test(url.pathname)) {
      await json(route, ticketPayload());
      return;
    }
    if (url.pathname === '/api/skills') {
      await json(route, { skills: [] });
      return;
    }
    if (url.pathname === '/api/providers') {
      await json(route, { providers: [] });
      return;
    }
    if (url.pathname === '/api/agents') {
      await json(route, { agents: README_SCENES.workspace_command.agents });
      return;
    }
    if (url.pathname === '/api/plugins') {
      await json(route, { plugins: [] });
      return;
    }
    // Home's Updates flyout reads only the process-local plugin update cache.
    // This screenshot scenario has no installed plugins, so an authoritative
    // empty snapshot keeps the capture unchanged and the fixture exhaustive.
    if (url.pathname === '/api/plugins/updates') {
      await json(route, { updates: [], checking: false });
      return;
    }
    // The workspace page resolves agent identities through the shared character
    // catalog. An empty catalog is a real, handled state — every agent falls
    // back to its deterministic identity — and none of this scene's fixture
    // agents has a curated character, so the captured screenshot is unchanged.
    if (url.pathname === '/api/characters') {
      await json(route, { catalog_version: '1.0.0', guide: null, characters: [] });
      return;
    }
    if (url.pathname === '/api/orchestration/workspace/activate') {
      await json(route, { activated: true });
      return;
    }
    // The Command view reads its linked folder's Protection fact. No scene
    // has an adopted folder, so the answer is the real "no fact" state and
    // the captured screenshots are unchanged.
    if (/^\/api\/workspaces\/[^/]+\/protection$/.test(url.pathname)) {
      await json(route, { protection: null });
      return;
    }
    // The task-run show's activity feed, in its idle state. The in-page
    // EventSource above normally answers the stream without a request; these
    // cover the snapshot endpoint and any stream request that still reaches
    // the network.
    if (url.pathname === '/api/workspace-map/activity') {
      await json(route, { running: [], parcels: [] });
      return;
    }
    if (url.pathname === '/api/workspace-map/activity/stream') {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: snapshot\ndata: {"running":[],"parcels":[]}\n\n'
      });
      return;
    }
    // Seeing the Daily Brief marks its parcels opened; there are none here.
    if (url.pathname === '/api/workspace-map/parcels/open-by-ref') {
      await json(route, { opened: 0 });
      return;
    }
    if (url.pathname === '/api/orchestration/workflow/stream') {
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: 'event: done\ndata: {}\n\n'
      });
      return;
    }
    unexpectedRequests.push(pathWithQuery);
    await json(route, { error: `Missing README fixture for ${pathWithQuery}` }, 503);
  });
  return { consoleErrors, unexpectedRequests };
}

async function captureScene(
  page: Page,
  id: string,
  route: string,
  selector: string,
  definingText: string,
  prepare?: (page: Page) => Promise<void>
) {
  const fixture = await installFixtureRoutes(page);
  try {
    // Set the preference before navigation so external SVG image documents see
    // it when they load. The page-level freeze below cannot reach animations
    // embedded inside assets such as Ori's launcher sprite.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const scene = screenshotManifest.screenshots.find(item => item.id === id);
    if (!scene) throw new Error(`Missing README scene: ${id}`);
    await page.setViewportSize(scene.viewport);
    await page.goto(route, { waitUntil: 'networkidle' });
    // Freeze the page before a scene-specific interaction. The Map preparation
    // opens and closes a Bootstrap modal; freezing afterwards allowed its body
    // resize, focus, and hover transitions to land on different Linux frames.
    await page.addStyleTag({
      content:
        '*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important;scroll-behavior:auto!important;}'
    });
    await page.evaluate(async () => document.fonts.ready);
    if (prepare) await prepare(page);
    await expect(page.locator(selector)).toBeVisible();
    await expect(page.locator('body')).toContainText(definingText);
    const readinessRoot = page.locator(
      id === 'hero'
        ? '#personalAssistantPanel'
        : id === 'action-center'
          ? '#action-center-list'
          : id === 'workspace-map'
            ? '#cockpitMap'
            : '#workspaceCommandView'
    );
    await expect(
      readinessRoot.locator(
        '.home-daily-brief-placeholder:visible, .workspace-detail-loading:visible, .ws-cmd-loadout-prompt.is-loading:visible, .is-error:visible, [role="alert"]:visible'
      )
    ).toHaveCount(0);
    await expect(page.locator('.modal.show')).toHaveCount(0);
    const visibleText = await page.locator('body').innerText();
    for (const pattern of privatePatterns) expect(visibleText).not.toMatch(pattern);
    expect(fixture.unexpectedRequests, `Unexpected fixture requests for ${id}`).toEqual([]);
    expect(fixture.consoleErrors, `Console errors for ${id}`).toEqual([]);
    // Production avatars deliberately decode asynchronously. Await every page
    // image here so screenshotting cannot race their final pixels; a broken
    // image can still use the application's delegated error fallback.
    await page.evaluate(async () => {
      await Promise.all(
        Array.from(document.images, image => image.decode().catch(() => undefined))
      );
    });
    // ResizeObserver callbacks run before paint. Two frames ensure a modal's
    // restored body width has reached the Map camera before bytes are captured.
    await page.evaluate(
      () =>
        new Promise<void>(resolve =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    mkdirSync(rawDirectory, { recursive: true });
    mkdirSync(sidecarDirectory, { recursive: true });
    await page.screenshot({
      path: path.join(rawDirectory, `${id}.png`),
      animations: 'disabled',
      caret: 'hide'
    });
    writeFileSync(
      path.join(sidecarDirectory, `${id}.json`),
      `${JSON.stringify({ id, route: page.url(), visible_text: visibleText }, null, 2)}\n`
    );
    sceneStatuses.push({ id, status: 'passed' });
  } catch (error) {
    sceneStatuses.push({
      id,
      status: 'failed',
      detail: error instanceof Error ? error.message : String(error)
    });
    throw error;
  }
}

// Wait for the fixture's relationship, not just the initially hidden button.
async function expectFinalHomePrimary(page: Page) {
  const primary = page.locator('#cockpitPrimaryActionBtn');
  await page.waitForFunction(
    () => window.OriHomeCockpit?.getState()?.personalAssistant?.state === 'active'
  );
  await expect(primary).toBeHidden();
  await expect(page.locator('#personalHQResultHost')).toBeHidden();
  await expect(page.locator('#personalAssistantHQCard')).not.toHaveAttribute(
    'data-result',
    'active'
  );
}

test.afterAll(() => {
  if (!captureEnvironmentReady) return;
  mkdirSync(sidecarDirectory, { recursive: true });
  writeFileSync(
    path.join(runDirectory, 'scene-statuses.json'),
    `${JSON.stringify(sceneStatuses, null, 2)}\n`
  );
});

// The Daily Brief itself is read in My HQ's Daily Brief station. Home's scene is
// the command bridge with the assistant's one-view drawer open: what needs the
// user, the row that links to today's brief, and the row that summarises work.
test('captures the Home command bridge and the Personal Assistant drawer', async ({ page }) => {
  await captureScene(
    page,
    'hero',
    '/',
    '.home-command-bridge',
    'Resolve launch readiness risks',
    async scenePage => {
      await expectFinalHomePrimary(scenePage);
      await scenePage.locator('#personalAssistantLauncher').click();
      await expect(scenePage.locator('#personalAssistantToday')).toBeVisible();
      await expect(scenePage.locator('#personalAssistantModelText')).toHaveText(
        'Model: openai / gpt-5'
      );
      await expect(scenePage.locator('#personalAssistantModelSettings')).toHaveAttribute(
        'href',
        '/settings#system-model'
      );
      // The context line settles after its own request; wait for its final text
      // so both captures photograph the same drawer.
      await expect(scenePage.locator('#personalAssistantWorkspaceContext')).toHaveText(
        'Context · App-wide'
      );
      // Every opening folds Today behind its strip; the scene opens it so the
      // brief row is in the photograph.
      const attention = scenePage.locator('#personalAssistantTodayStripToggle');
      await expect(attention).toHaveAttribute('aria-expanded', 'false');
      await attention.click();
      await expect(scenePage.locator('#personalAssistantBriefRow')).toBeVisible();
      await expect(scenePage.locator('#personalAssistantBriefRowStatus')).toContainText(
        'ready since'
      );
      await expect(scenePage.locator('#personalAssistantProgressRow')).toBeVisible();
      // The item that needs the user is under "Also needs you"; show it.
      await scenePage.locator('#personalAssistantNeedsYouQueueTitle').click();
      await expect(scenePage.locator('#personalAssistantNeedsYouItems')).toContainText(
        'Resolve launch readiness risks'
      );
    }
  );
});

test('captures exactly three Action Center findings', async ({ page }) => {
  await captureScene(
    page,
    'action-center',
    '/action-center',
    '#action-center-list',
    'Choose the research direction',
    async scenePage => {
      const rows = scenePage.locator('.action-center-row');
      await expect(rows).toHaveCount(3);
      for (const row of await rows.all()) {
        await expect(row).toBeInViewport({ ratio: 1 });
        await expect(row.getByRole('button', { name: 'Dismiss' })).toBeInViewport({ ratio: 1 });
      }
    }
  );
});

test('captures the Workspace Map with Personal HQ and fictional workspaces', async ({ page }) => {
  // The Workspace Map is Home's default view now, not a separate launcher page,
  // so this scene captures the canonical route rather than photographing a
  // redirect. It selects a site first: with nothing selected this is the same
  // picture as `hero`. Select a site to preserve the Map's selected state, then
  // dismiss its context modal so the canonical capture remains a full-width,
  // Map-only scene. Dismissal intentionally keeps selection and camera.
  await captureScene(
    page,
    'workspace-map',
    '/',
    '#cockpitMap',
    'Northstar Personal HQ',
    async scenePage => {
      await expectFinalHomePrimary(scenePage);
      const selectedTile = scenePage.locator('.ws-map-tile[data-ws-id]').first();
      await selectedTile.click();
      await expect(scenePage.locator('#cockpitContextModal')).toBeVisible();
      await scenePage.keyboard.press('Escape');
      await expect(scenePage.locator('#cockpitContextModal')).toBeHidden();
      // `toBeHidden` can observe Bootstrap's display state just before its
      // hidden event restores focus and removes the backdrop. Observe the full
      // lifecycle, then remove pointer/focus pseudo-states from the product
      // image while retaining the selected workspace itself.
      await expect(selectedTile).toBeFocused();
      await expect(scenePage.locator('.modal-backdrop')).toHaveCount(0);
      await expect(scenePage.locator('body')).not.toHaveClass(/modal-open/);
      await expect(selectedTile).toHaveClass(/is-selected/);
      await scenePage.mouse.move(1, 1);
      await selectedTile.evaluate(element => (element as HTMLElement).blur());
      await expect(selectedTile).not.toBeFocused();
      await expect(scenePage.locator('.ws-map-tile:hover')).toHaveCount(0);
    }
  );
  await expect(page.locator('.ws-map-tile.is-hq')).toHaveCount(1);
  await expect(page.locator('.ws-map-tile')).toHaveCount(3);
});

test('captures Workspace Command with agents, task state, note/file context, and mission', async ({
  page
}) => {
  // The page route now resolves `/workspaces/<slug>` against the real
  // workspace store (folder-slug cutover) rather than trusting the URL
  // token, so a synthetic ID with no backing workspace 404s. `page.request`
  // bypasses the `**/*` fixture interception installed below and hits the
  // real running server directly (see workspace-detail.a11y.spec.js for the
  // same pattern), seeding one real, blank workspace whose name slugifies to
  // the fixture's long-standing "ws-product-launch" scene id. Every other
  // API call the scene makes still flows through the rich fixture mocks in
  // README_SCENES -- swapping in the real UUID keeps those matches live.
  // The capture driver runs this spec twice per refresh (determinism check),
  // against the same live server, so reuse an already-seeded workspace
  // instead of colliding on the folder slug the second time.
  const existing = await page.request.get('/api/workspaces?tree=true');
  expect(existing.ok(), 'list real workspaces for the Workspace Command scene').toBeTruthy();
  const existingWorkspaces = ((await existing.json()).workspaces || []) as Array<{
    id: string;
    folder_slug?: string;
  }>;
  let seeded = existingWorkspaces.find(item => item.folder_slug === 'ws-product-launch');
  if (!seeded) {
    const created = await page.request.post('/api/workspaces', {
      data: { name: 'Ws Product Launch', blank: true }
    });
    expect(created.ok(), 'seed workspace for the Workspace Command scene').toBeTruthy();
    seeded = (await created.json()).folder;
  }
  expect(seeded?.id).toBeTruthy();
  expect(seeded?.folder_slug).toBe('ws-product-launch');
  (README_SCENES.workspace_command as { workspace_id: string }).workspace_id = seeded!.id;

  await captureScene(
    page,
    'workspace',
    `/workspaces/${seeded!.folder_slug}`,
    '#workspaceCommandView',
    'Mira',
    // Wait for the real portability read, but do not open Advanced or restore
    // retired header success chrome merely to imitate the accepted old photo.
    async scenePage => {
      await expect(scenePage.locator('#workspaceContinuityChip')).toHaveText(
        /^Ready to move as of /
      );
      await expect(scenePage.locator('.ws-cmd-team')).toBeVisible();
      await expect(scenePage.locator('[data-cmd-ticket-count]')).toHaveText(
        String(ticketPayload().tickets.length)
      );
      await expect(scenePage.locator('#workspaceNextActionRegion')).toHaveCount(0);
    }
  );
  await expect(page.locator('.ws-cmd-team')).toBeVisible();
  await expect(page.locator('[data-cmd-team-toggle]')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#workspace-command-mission-card')).toBeVisible();
  await expect(page.locator('[data-view="detailed"]')).toHaveCount(0);
});
