import { openWorkspaceAction } from './helpers/workspace-action';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page
} from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';

// A workspace goal, from the moment it is written to the work its agents
// suggest for it, in a real browser against the real server and store.
//
// Run it with its own wrapper, which starts an isolated demo server backed by
// the fixture model (scripts/fixture-ollama.py) on a sandbox of its own:
//
//   ./scripts/e2e-goal-suggestions.sh
//
// The fixture answers every goal run with the sandbox file
// mission-response.txt, which these tests rewrite between runs, and holds the
// answer for a few seconds so a run is visibly in flight. No real model is
// called. Each test builds on the one before, so they run in order.
const sandbox = process.env.ORI_GOAL_E2E_SANDBOX || '';
test.skip(!sandbox, 'requires the sandbox that scripts/e2e-goal-suggestions.sh provides');
test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

const GOAL = 'Keep the brand voice consistent';
const IN_FLIGHT = 'Looking for things to work on…';

const THREE_TASKS_TWO_FINDINGS = JSON.stringify({
  items: [
    {
      kind: 'task',
      title: 'Draft a brand voice guide',
      why: 'Recent posts drift between a formal and a playful tone.',
      evidence: 'No style or voice note exists in this workspace yet.',
      priority: 'high',
      confidence: 'medium',
      effort: 'small',
      suggested_agent: LEAD_AGENT,
      first_step: 'Collect five posts that sound right.'
    },
    {
      kind: 'task',
      title: "Plan next week's posts",
      why: 'The goal needs a steady publishing rhythm.',
      evidence: 'The workspace has no open tasks or schedules.',
      priority: 'medium',
      confidence: 'high',
      effort: 'medium',
      first_step: 'List three topics.'
    },
    {
      kind: 'task',
      title: 'Write alt text for the hero images',
      why: 'Accessible images are part of a consistent brand.',
      evidence: 'Hero images are referenced without descriptions.',
      priority: 'low',
      confidence: 'medium',
      effort: 'small',
      first_step: 'List every hero image in use.'
    },
    {
      kind: 'finding',
      title: 'Brand voice drift across channels',
      why: 'Three recent posts read as if written by different brands.',
      evidence: 'Newsletter is formal, social posts are casual.',
      priority: 'high',
      confidence: 'medium',
      recommended_action: 'Review the last three posts against one agreed tone.'
    },
    {
      kind: 'finding',
      title: 'Logo files use the old palette',
      why: 'Mixed palettes undercut a consistent brand.',
      evidence: 'assets/logo-2023.svg is still the newest logo file.',
      priority: 'medium',
      confidence: 'high',
      recommended_action: 'Replace the logo files with the current palette.'
    }
  ]
});
const NOT_JSON = 'I looked around and <everything> seems fine to me.';

function answerGoalRunsWith(text: string) {
  writeFileSync(join(sandbox, 'mission-response.txt'), text);
}

async function ok(response: APIResponse) {
  const text = await response.text();
  expect(response.ok(), `${response.url()}: ${text}`).toBeTruthy();
  return text ? JSON.parse(text) : {};
}

type MissionRun = {
  origin?: string;
  succeeded: boolean;
  parse_status?: string;
  tasks_created: number;
  findings_created: number;
  duplicates_skipped: number;
  assessment?: string;
};
type MissionState = {
  mission: string;
  run_in_flight: boolean;
  needs_attention?: string;
  first_run_pending: boolean;
  mission_runs: MissionRun[];
};

async function missionState(request: APIRequestContext, id: string): Promise<MissionState> {
  return ok(await request.get(`/api/workspaces/${id}/mission`));
}

// waitForRuns waits until the workspace has `count` finished goal runs and
// none in flight, and returns the newest.
async function waitForRuns(request: APIRequestContext, id: string, count: number) {
  await expect
    .poll(
      async () => {
        const state = await missionState(request, id);
        return !state.run_in_flight && state.mission_runs.length >= count;
      },
      { timeout: 60_000 }
    )
    .toBe(true);
  return (await missionState(request, id)).mission_runs[0];
}

async function suggestedTitles(request: APIRequestContext, id: string) {
  const body = await ok(await request.get(`/api/orchestration/backlog?workspace_id=${id}`));
  return (body.items as { task: { description: string; source_type?: string } }[])
    .filter(item => item.task.source_type === 'goal_suggestion')
    .map(item => item.task.description)
    .sort();
}

function goalRunPrompts() {
  const log = join(sandbox, 'fixture-requests.jsonl');
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as { kind: string; messages: { content?: string }[] })
    .filter(entry => entry.kind === 'mission')
    .map(entry => entry.messages.map(message => message.content || '').join('\n'));
}

function cardByLabel(page: Page, label: string) {
  return page.locator('#templatePicker .workspace-template-card').filter({
    has: page.locator('.workspace-template-card-label', { hasText: new RegExp(`^${label}$`) })
  });
}

async function openWorkspaceCreator(page: Page) {
  await openWorkspaceAction(page);
  const manual = page.getByRole('button', { name: 'Set up manually', exact: true });
  if (await manual.isVisible()) await manual.click();
}

async function confirmReviewedCreation(page: Page, keyboard = false) {
  const review = page.locator('#workspaceCreationReviewPanel');
  const automatic = review.getByRole('button', { name: 'Use automatic placement', exact: true });
  if (keyboard) await automatic.press('Enter');
  else await automatic.click();
  const confirm = review.locator('[data-placement-action="confirm"]');
  if (keyboard) await confirm.press('Enter');
  else await confirm.click();
  // The caller inspects canonical run state before choosing Open workspace.
  await expect(page.getByRole('button', { name: 'Open workspace', exact: true })).toBeVisible();
}

async function createdWorkspace(request: APIRequestContext, name: string) {
  let found: { id: string; folder_slug: string } | undefined;
  await expect
    .poll(async () => {
      const body = await ok(await request.get('/api/workspaces'));
      found = (body.workspaces || body.folders || []).find(
        (item: { name: string }) => item.name === name
      );
      return Boolean(found?.id && found.folder_slug);
    })
    .toBe(true);
  return found!;
}

let workspaceId = '';
let workspaceSlug = '';

test.beforeAll(async ({ request }) => {
  await request.post('/api/onboarding/skip');
  await ok(
    await request.post('/api/settings/system-model', {
      data: { provider: 'ollama', model: 'fixture-model:latest' }
    })
  );
  await ensureLeadAgent(request, { provider: 'ollama', model: 'fixture-model:latest' });
});

test.beforeEach(async ({ page }) => {
  await installLocalCdn(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('a workspace created from the modal takes its description as its goal and runs only when first opened (SM2, FR25)', async ({
  page,
  request
}) => {
  answerGoalRunsWith('{"items": []}');
  await page.goto('/workspaces');
  await openWorkspaceCreator(page);
  await expect(cardByLabel(page, 'Blank')).toBeVisible();
  await cardByLabel(page, 'Blank').click();
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep2')).toBeVisible();
  await page.fill('#folderNameInput', 'Modal Goal Desk');
  await page.fill('#folderDescriptionInput', GOAL);
  // The untouched Goal field mirrors the description.
  await expect(page.locator('#folderGoalInput')).toHaveValue(GOAL);

  // Team: a Blank workspace starts with a manager of its own, already filled.
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep3')).toBeVisible();
  await expect(page.locator('#wizardStep3')).toContainText('Modal Goal Desk Manager');
  await page.locator('#wizardNextBtn').click();
  await expect(page.locator('#wizardStep4')).toBeVisible();

  // Creation uses the reviewed commit owner. Read its actual persisted record
  // at the receipt, before choosing Open workspace; do not assume a legacy POST.
  // Hold any first-open admission until that canonical at-create read finishes.
  let releaseFirstOpen: () => void = () => {};
  const firstOpenHeld = new Promise<void>(resolve => {
    releaseFirstOpen = resolve;
  });
  await page.route('**/mission/first-open', async route => {
    await firstOpenHeld;
    await route.continue().catch(() => {});
  });
  await confirmReviewedCreation(page);
  const folder = await createdWorkspace(request, 'Modal Goal Desk');

  // Nothing runs at create: the workspace has its goal and its first run
  // waits for the first open.
  const atCreate = await missionState(request, folder.id);
  expect(atCreate.mission).toBe(GOAL);
  expect(atCreate.first_run_pending).toBe(true);
  expect(atCreate.run_in_flight).toBe(false);
  expect(atCreate.mission_runs).toHaveLength(0);
  expect(goalRunPrompts()).toHaveLength(0);

  releaseFirstOpen();
  await page.unroute('**/mission/first-open');
  const id = folder.id;
  await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
  await expect
    .poll(async () => (await missionState(request, id)).first_run_pending, { timeout: 15_000 })
    .toBe(false);
  const run = await waitForRuns(request, id, 1);
  expect(run.origin).toBe('first_goal');
  expect(run.succeeded).toBe(true);
  // Approved navigation exception: the existing first-open owner runs once,
  // never a second time because shared views/history refresh it.
  const repeated: string[] = [];
  page.on('request', req => {
    if (
      req.method() === 'POST' &&
      /\/mission\/(first-open|trigger)$/.test(new URL(req.url()).pathname)
    )
      repeated.push(req.url());
  });
  for (const mode of ['map', 'tickets', 'details'])
    await page.locator(`[data-cmd-view-mode="${mode}"]`).click();
  await page.reload();
  await expect(page.locator('#workspace-command-mission-title')).toHaveText(GOAL);
  expect((await missionState(request, id)).mission_runs).toHaveLength(1);
  expect(goalRunPrompts()).toHaveLength(1);
  expect(repeated).toEqual([]);
});

test('saving the first goal starts a run whose suggestions reach the Backlog drawer (SM6, FR24, FR27)', async ({
  context,
  page,
  request
}) => {
  answerGoalRunsWith(THREE_TASKS_TWO_FINDINGS);
  const body = await ok(
    await request.post('/api/workspaces', {
      data: { name: 'Goal E2E Desk', entry_agent_name: LEAD_AGENT }
    })
  );
  workspaceId = body.folder.id;
  workspaceSlug = body.folder.folder_slug;

  await page.goto(`/workspaces/${workspaceSlug}`);
  await expect(page.locator('#workspace-command-mission-card')).toHaveCount(0);
  await page.locator('[data-cmd-settings]').click();
  await page.locator('[data-panel-section="automation"]').click();
  await page.getByRole('button', { name: 'Goal & findings', exact: true }).click();
  await expect(page.locator('#workspace-detail-goal-modal')).toBeVisible();
  await page.fill('#workspace-detail-goal-modal-text', GOAL);
  await page.locator('#workspace-detail-goal-modal-save').click();
  await expect(page.locator('#workspace-detail-goal-modal')).toBeHidden();
  await page.getByRole('button', { name: 'Close workspace panel', exact: true }).click();

  const status = page.locator('#workspace-command-mission-action-status');
  await expect(status).toHaveText(IN_FLIGHT);
  await expect(page.locator('#workspace-command-mission-run')).toBeDisabled();

  // A second start while the first is running is refused, not queued.
  const second = await request.post(`/api/workspaces/${workspaceId}/mission/trigger`);
  expect(second.status()).toBe(409);
  expect((await second.json()).code).toBe('goal_run_in_progress');

  // A second tab opened on the Backlog drawer follows the run it did not
  // start: it says a run is looking, then lists the suggestions by itself.
  const drawerTab = await context.newPage();
  await installLocalCdn(drawerTab);
  await drawerTab.goto(`/workspaces/${workspaceSlug}?panel=backlog`);
  await expect(drawerTab.locator('.ws-cmd-drawer-goal-run')).toHaveText(IN_FLIGHT);
  const suggested = drawerTab.locator('.ws-cmd-drawer-row.is-suggested');
  await expect(suggested).toHaveCount(3, { timeout: 60_000 });
  await expect(drawerTab.locator('.ws-cmd-drawer-goal-run')).toHaveCount(0);
  await expect(suggested.first().locator('.ws-cmd-drawer-row-suggested')).toHaveText('Suggested');

  // The card that started it reports the run's counts, and they stay.
  await expect(status).toHaveText('Run complete — 3 tickets suggested · 2 findings.');
  await page.waitForTimeout(3_000);
  await expect(status).toHaveText('Run complete — 3 tickets suggested · 2 findings.');
  await expect(page.locator('#workspace-command-mission-run')).toBeEnabled();
  await drawerTab.close();

  const run = await waitForRuns(request, workspaceId, 1);
  expect(run).toMatchObject({ origin: 'first_goal', succeeded: true, tasks_created: 3 });
  expect(run.findings_created).toBe(2);
  // goal-charter FR24: an answer in the older shape, with no assessment,
  // still parses cleanly and stores its items.
  expect(run.parse_status).toBe('ok');
  expect(run.assessment).toBeUndefined();
  expect(goalRunPrompts().at(-1)).toContain(GOAL);
});

test('Not useful removes a suggestion and the next run is told never to suggest it (SM8)', async ({
  page,
  request
}) => {
  await page.goto(`/workspaces/${workspaceSlug}?panel=backlog`);
  const row = page.locator('.ws-cmd-drawer-row', { hasText: 'Draft a brand voice guide' });
  await row.click();
  await expect(page.locator('.ws-cmd-suggestion-why')).toContainText('formal and a playful');
  await page.locator('[data-cmd-backlog-not-useful]').click();
  await page.fill('[data-cmd-backlog-not-useful-reason]', 'We already have one');
  await page.getByRole('button', { name: 'Remove suggestion' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.locator('.ws-cmd-drawer-row.is-suggested')).toHaveCount(2);

  // The ledger travels with the workspace folder, in its workspace.json.
  const record = ['workspace-staging', 'Ori Workspaces']
    .map(root => join(sandbox, root, workspaceSlug, 'workspace.json'))
    .find(path => existsSync(path));
  expect(record, 'workspace.json in the sandbox').toBeTruthy();
  const ledger = JSON.parse(readFileSync(record as string, 'utf8')).dismissed_suggestions as {
    normalized_title: string;
    reason: string;
  }[];
  expect(ledger[0]).toMatchObject({
    normalized_title: 'draft a brand voice guide',
    reason: 'We already have one'
  });

  // The same answer again adds nothing: two are open, one was dismissed.
  const started = await request.post(`/api/workspaces/${workspaceId}/mission/trigger`);
  expect(started.status()).toBe(202);
  const run = await waitForRuns(request, workspaceId, 2);
  expect(run).toMatchObject({ origin: 'manual', tasks_created: 0, duplicates_skipped: 3 });
  expect(await suggestedTitles(request, workspaceId)).toEqual([
    "Plan next week's posts",
    'Write alt text for the hero images'
  ]);
  const prompt = goalRunPrompts().at(-1) || '';
  expect(prompt).toContain('never suggest them again');
  expect(prompt).toContain('Draft a brand voice guide');
});

test('a run whose answer is not JSON is recorded as failed with its raw output (SM7)', async ({
  page,
  request
}, testInfo) => {
  answerGoalRunsWith(NOT_JSON);
  await page.goto(`/workspaces/${workspaceSlug}`);
  await page.locator('#workspace-command-mission-run').click();
  const status = page.locator('#workspace-command-mission-action-status');
  await expect(status).toHaveText(IN_FLIGHT);
  await expect(status).toHaveText(/^Run failed: .+\. See Goal Settings for details\.$/, {
    timeout: 60_000
  });

  const run = await waitForRuns(request, workspaceId, 3);
  expect(run).toMatchObject({ succeeded: false, parse_status: 'failed', tasks_created: 0 });

  // Goal Settings (quick goal modal → Advanced settings) keeps the raw answer.
  await page.locator('#workspace-command-mission-edit').click();
  await page.locator('#workspace-detail-goal-modal-advanced').click();
  const history = page.locator('.workspace-mission-history:visible');
  await expect(history.locator('.workspace-mission-runs > li').first()).toContainText('Failed');
  await history.locator('summary', { hasText: 'Show output' }).click();
  await expect(history.locator('pre')).toHaveText(NOT_JSON);
  await history.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('failed-run-history.png') });
});

test('Action Center shows the suggestion summary and each finding with its evidence (FR16, FR22, FR29)', async ({
  page
}) => {
  await page.goto(`/action-center?workspace=${workspaceId}`);
  await expect(page.getByText('3 suggested tickets in Goal E2E Desk')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Backlog' }).first()).toHaveAttribute(
    'href',
    new RegExp(`/workspaces/${workspaceSlug}\\?panel=backlog`)
  );
  await expect(page.getByText('Goal run answer could not be read')).toBeVisible();

  const finding = page.locator('details', {
    has: page.locator('summary', { hasText: 'Evidence and recommended action' })
  });
  const drift = finding.filter({ hasText: 'Newsletter is formal' });
  await drift.locator('summary').click();
  await expect(drift).toContainText('Review the last three posts against one agreed tone.');
});

// goal-charter FR9–FR16: a run reads the goal as a "## Goal" section, writes an
// assessment before its items, and the Goal card shows it; a run that assessed
// and found nothing new says so.
test('a goal run assesses the workspace and the Goal card shows the latest assessment', async ({
  page,
  request
}) => {
  answerGoalRunsWith(
    JSON.stringify({
      assessment:
        'Voice: the newsletter reads formal and the posts casual.\n\nThe guide was dismissed; one agreed tone is still missing.',
      items: [
        {
          kind: 'task',
          title: 'Agree one tone for the newsletter and posts',
          why: 'The assessment found two tones.',
          evidence: 'Newsletter is formal, social posts are casual.',
          priority: 'high',
          effort: 'small'
        }
      ]
    })
  );
  await page.goto(`/workspaces/${workspaceSlug}`);
  await page.locator('#workspace-command-mission-run').click();
  const status = page.locator('#workspace-command-mission-action-status');
  await expect(status).toHaveText('Run complete — 1 ticket suggested · 0 findings.', {
    timeout: 60_000
  });
  const assessment = page.locator('.ws-cmd-goal-assessment');
  await expect(assessment).toContainText('Latest assessment');
  await expect(assessment).toContainText('one agreed tone is still missing');
  const run = await waitForRuns(request, workspaceId, 4);
  expect(run).toMatchObject({ origin: 'manual', succeeded: true, parse_status: 'ok' });
  expect(run.assessment).toContain('Voice: the newsletter reads formal');
  const prompt = goalRunPrompts().at(-1) || '';
  expect(prompt).toContain(
    `## Goal\n${GOAL}\nThis goal is one plain statement; it has no parts yet.`
  );
  expect(prompt).toContain('{"assessment": string, "items": [ ... ]}');

  answerGoalRunsWith(JSON.stringify({ assessment: 'Nothing new since the last run.', items: [] }));
  await page.locator('#workspace-command-mission-run').click();
  await expect(status).toHaveText('Assessed the workspace; nothing to suggest right now.', {
    timeout: 60_000
  });
  await expect(assessment).toContainText('Nothing new since the last run.');
  const quiet = await waitForRuns(request, workspaceId, 5);
  expect(quiet).toMatchObject({ succeeded: true, parse_status: 'ok', tasks_created: 0 });
});

test('stock suggestions: a shipped goal reaches the model and starter tasks are not suggested twice', async ({
  page,
  request
}, testInfo) => {
  answerGoalRunsWith(
    JSON.stringify({
      items: [
        {
          kind: 'task',
          title: 'Draft a style guide',
          why: 'The goal needs a shared voice.',
          first_step: 'Collect examples.'
        },
        {
          kind: 'task',
          title: 'Review the content queue against the agreed voice',
          why: 'Keep the queue review-ready.',
          first_step: 'Review the first draft.'
        },
        {
          kind: 'finding',
          title: 'Publishing preferences need review',
          why: 'The publishing schedule is not agreed.',
          recommended_action: 'Choose the review rhythm.'
        }
      ]
    })
  );
  const before = goalRunPrompts().length;
  const created = await ok(
    await request.post('/api/workspaces', {
      data: {
        name: 'Stock Suggestions Desk',
        template_id: 'content-production'
      }
    })
  );
  const { id, folder_slug: slug } = created.folder;
  const state = await missionState(request, id);
  expect(state.mission_runs).toHaveLength(0);
  await page.goto(`/workspaces/${slug}?panel=backlog`);
  const run = await waitForRuns(request, id, 1);
  expect(run.tasks_created).toBe(1);
  expect(run.duplicates_skipped).toBe(1);
  expect(run.findings_created).toBe(1);
  expect(await suggestedTitles(request, id)).toEqual([
    'Review the content queue against the agreed voice'
  ]);
  expect(goalRunPrompts()).toHaveLength(before + 1);
  expect(goalRunPrompts().at(-1)).toContain(state.mission);
  expect(goalRunPrompts().at(-1)).toContain('Draft a style guide');
  await expect(page.locator('.ws-cmd-drawer-row.is-suggested')).toHaveCount(1);
  await expect(page.locator('#workspace-command-mission-action-status')).toContainText(
    '1 duplicate skipped'
  );
  await captureGoalState(page, testInfo.outputPath('stock-backlog-suggestion.png'));
  await page.goto('/action-center');
  await expect(page.getByText('Publishing preferences need review', { exact: true })).toBeVisible();
  await captureGoalState(page, testInfo.outputPath('stock-action-center-finding.png'));
});

test('stock authoring: preview, duplicate, edit and create preserve custom and empty goal intent', async ({
  page,
  request
}, testInfo) => {
  const stockGoal =
    'Understand this project, identify evidence-backed risks, and propose prioritized improvements before changing code.';
  const customGoal = 'Review 日本語 evidence <b>literally</b> before proposing changes.';
  const before = goalRunPrompts().length;
  await page.goto('/workspaces');
  await openWorkspaceCreator(page);
  await cardByLabel(page, 'Code Project').click();
  await expect(page.locator('#templateBriefingGoalValue')).toHaveText(stockGoal);
  await page.locator('#templateBriefingGoalValue').scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('stock-goal-preview.png'), fullPage: true });
  expect(goalRunPrompts()).toHaveLength(before);

  await page.goto('/templates');
  await page.locator('#tplList [role="listitem"]').filter({ hasText: 'Code Project' }).click();
  const goal = page.locator('#tplEditGoal');
  await expect(goal).toHaveValue(stockGoal);
  await expect(goal).toHaveAttribute('readonly', '');
  await goal.focus();
  await expect(goal).toBeFocused();
  await captureGoalState(page, testInfo.outputPath('stock-readonly-overview.png'));
  await page.locator('#tplDuplicateBtn').click();
  await page.locator('#tplNameModalInput').fill('Goal Review Copy');
  await page.locator('#tplNameModalInput').press('Enter');
  await expect(page.locator('#tplEditName')).toHaveValue('Goal Review Copy');
  await expect(goal).toBeEditable();
  await expect(goal).toHaveValue(stockGoal);
  await goal.fill(customGoal);
  await page.locator('#tplSaveBtn').click();
  await expect(page.getByText('Template saved.', { exact: true })).toBeVisible();
  await page.reload();
  await page.locator('#tplList [role="listitem"]').filter({ hasText: 'Goal Review Copy' }).click();
  await expect(goal).toHaveValue(customGoal);
  await goal.fill('Unsaved changes');
  await page.locator('#tplResetBtn').click();
  await expect(goal).toHaveValue(customGoal);
  await goal.focus();
  await captureGoalState(page, testInfo.outputPath('copy-saved-goal.png'));
  const catalog = await ok(await request.get('/api/project-templates'));
  expect(catalog.templates.find((t: { id: string }) => t.id === 'code-project').goal).toBe(
    stockGoal
  );
  const copy = catalog.templates.find((t: { id: string }) => t.id === 'goal-review-copy');
  expect(copy.builtin).toBeFalsy();
  expect(copy.behavior_profile).toBe('software_project');
  expect(copy.goal).toBe(customGoal);

  for (const [index, override] of ['My reviewed project outcome', ''].entries()) {
    await page.goto('/workspaces');
    await openWorkspaceCreator(page);
    await page.locator('[data-template-id="goal-review-copy"]').click();
    await expect(page.locator('#templateBriefingGoalValue')).toHaveText(customGoal);
    await expect(page.locator('#templateBriefingGoalValue b')).toHaveCount(0);
    await page.locator('#wizardNextBtn').click();
    await page.locator('#folderNameInput').fill(`Copy Goal Intent ${index}`);
    await expect(page.locator('#folderGoalInput')).toHaveValue(customGoal);
    await page.locator('#folderGoalInput').fill(override);
    // Re-selecting after Back and a real catalog reload must not erase edits.
    await page.locator('#wizardBackBtn').click();
    await page.evaluate(async () => {
      // @ts-expect-error picker is a page global
      await window.ProjectTemplateCard.populate();
    });
    await page.locator('[data-template-id="goal-review-copy"]').click();
    await page.locator('#wizardNextBtn').click();
    await expect(page.locator('#folderGoalInput')).toHaveValue(override);
    await page.locator('#wizardNextBtn').click();
    await page
      .getByRole('button', { name: 'Use an agent you have for Development Assistant', exact: true })
      .click();
    await page.locator(`[data-existing-agent-add="${LEAD_AGENT}"]`).click();
    await page.locator('#wizardNextBtn').click();
    await expect(page.locator('#wizardStep4')).toBeVisible();
    await confirmReviewedCreation(page);
    const folder = await createdWorkspace(request, `Copy Goal Intent ${index}`);
    const state = await missionState(request, folder.id);
    expect(state.mission).toBe(override);
    expect(state.mission_runs).toHaveLength(0);
    await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
    if (override)
      await expect(page.locator('#workspace-command-mission-title')).toHaveText(override);
    else await expect(page.locator('#workspace-command-mission-card')).toHaveCount(0);
    await captureGoalState(
      page,
      testInfo.outputPath(override ? 'copy-workspace-override.png' : 'copy-workspace-empty.png')
    );
    expect(goalRunPrompts()).toHaveLength(before);
  }
});

test('stock defaults: Writing and Code prefill from the real library and retain distinct first-open behavior', async ({
  page,
  request
}, testInfo) => {
  answerGoalRunsWith('{"items": []}');
  const before = goalRunPrompts().length;
  const cases = [
    {
      id: 'writing-project',
      name: 'Writing Project',
      goal: 'Develop this manuscript from outline into reviewed chapters with coherent structure and consistent voice.'
    },
    {
      id: 'code-project',
      name: 'Code Project',
      goal: 'Understand this project, identify evidence-backed risks, and propose prioritized improvements before changing code.'
    }
  ];
  for (const item of cases) {
    await page.goto('/workspaces');
    await openWorkspaceCreator(page);
    await cardByLabel(page, item.name).click();
    await page.locator('#wizardNextBtn').click();
    await expect(page.locator('#folderGoalInput')).toHaveValue(item.goal);
    await page.fill('#folderNameInput', `Stock ${item.name}`);
    await page.locator('#folderGoalInput').focus();
    await page.locator('#folderGoalInput').scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`${item.id}-prefilled.png`),
      fullPage: true
    });
    // The API omits mission altogether: this proves the shipped default also
    // reaches callers that do not send back the modal's prefilled value.
    const created = await ok(
      await request.post('/api/workspaces', {
        data: { name: `Stock ${item.name}`, template_id: item.id }
      })
    );
    const { id, folder_slug: slug } = created.folder;
    const state = await missionState(request, id);
    expect(state.mission).toBe(item.goal);
    expect(state.mission_runs).toHaveLength(0);
    expect(state.run_in_flight).toBe(false);
    await page.goto(`/workspaces/${slug}`);
    await expect(page.locator('#workspace-command-mission-title')).toHaveText(item.goal);
    if (item.id === 'writing-project') {
      await expect(page.locator('#workspace-command-mission-action-status')).toHaveText(IN_FLIGHT);
      await captureGoalState(page, testInfo.outputPath('writing-first-open.png'));
      await waitForRuns(request, id, 1);
      expect(goalRunPrompts()).toHaveLength(before + 1);
      expect(goalRunPrompts().at(-1)).toContain(item.goal);
    } else {
      await expect(page.locator('#workspace-command-mission-action-status')).toContainText(
        'Start first look'
      );
      await captureGoalState(page, testInfo.outputPath('code-explicit-action.png'));
      await page.reload();
      expect(goalRunPrompts()).toHaveLength(before + 1);
      await page.locator('#workspace-command-mission-run').click();
      await waitForRuns(request, id, 1);
      expect(goalRunPrompts()).toHaveLength(before + 2);
      expect(goalRunPrompts().at(-1)).toContain(item.goal);
    }
  }
});

for (const theme of ['light', 'dark'] as const) {
  for (const [layout, width] of [
    ['desktop', 1280],
    ['narrow', 390]
  ] as const) {
    test(`delivery matrix: ${layout} ${theme} stock preview, keyboard create and first suggestions`, async ({
      page,
      request
    }, testInfo) => {
      await page.setViewportSize({ width, height: 844 });
      await page.addInitScript(value => localStorage.setItem('ori-theme', value), theme);
      const before = goalRunPrompts().length;
      const title = `Review the manuscript structure — ${layout} ${theme}`;
      answerGoalRunsWith(
        JSON.stringify({
          items: [
            {
              kind: 'task',
              title,
              why: 'Align chapters with the intended story.',
              first_step: 'Review the outline.'
            }
          ]
        })
      );
      await page.goto('/templates');
      await expect(page.locator('html')).toHaveAttribute('data-bs-theme', theme);
      await page
        .locator('#tplList [role="listitem"]')
        .filter({ hasText: 'Writing Project' })
        .click();
      const goalField = page.locator('#tplEditGoal');
      await expect(goalField).toHaveAttribute('readonly', '');
      const goal = await goalField.inputValue();
      expect(goal).toContain('reviewed chapters');
      await goalField.focus();
      await expect(goalField).toBeFocused();
      await goalField.scrollIntoViewIfNeeded();
      const rect = await goalField.boundingBox();
      expect(rect!.x).toBeGreaterThanOrEqual(0);
      expect(rect!.x + rect!.width).toBeLessThanOrEqual(width + 1);
      await page.screenshot({ path: testInfo.outputPath(`${layout}-${theme}-readonly.png`) });
      expect(goalRunPrompts()).toHaveLength(before);

      await page.goto('/workspaces');
      await openWorkspaceCreator(page);
      await cardByLabel(page, 'Writing Project').click();
      await expect(page.locator('#templateBriefingGoalValue')).toHaveText(goal);
      await page.locator('#wizardNextBtn').press('Enter');
      await page.locator('#folderNameInput').fill(`Manuscript ${layout} ${theme}`);
      await expect(page.locator('#folderGoalInput')).toHaveValue(goal);
      await page.locator('#wizardNextBtn').press('Enter');
      await page
        .getByRole('button', { name: 'Use an agent you have for Writing Coach', exact: true })
        .click();
      await page.locator(`[data-existing-agent-add="${LEAD_AGENT}"]`).click();
      await page.locator('#wizardNextBtn').press('Enter');

      let release!: () => void;
      const held = new Promise<void>(resolve => {
        release = resolve;
      });
      await page.route('**/mission/first-open', async route => {
        await held;
        await route.continue().catch(() => {});
      });
      await confirmReviewedCreation(page, true);
      const folder = await createdWorkspace(request, `Manuscript ${layout} ${theme}`);
      const initial = await missionState(request, folder.id);
      expect(initial.mission).toBe(goal);
      expect(initial.mission_runs).toHaveLength(0);
      expect(goalRunPrompts()).toHaveLength(before);
      release();
      await page.unroute('**/mission/first-open');
      await page.getByRole('button', { name: 'Open workspace', exact: true }).click();
      const run = await waitForRuns(request, folder.id, 1);
      expect(run.tasks_created).toBe(1);
      expect(await suggestedTitles(request, folder.id)).toEqual([title]);
      expect(goalRunPrompts()).toHaveLength(before + 1);
      expect(goalRunPrompts().at(-1)).toContain(goal);
      await expect(page.locator('#workspace-command-mission-action-status')).toContainText(
        '1 ticket suggested'
      );
      await page.locator('#workspace-command-mission-title').scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath(`${layout}-${theme}-first-suggestions.png`)
      });
    });
  }
}

async function captureGoalState(page: Page, path: string) {
  await expect(page.getByText('Loading tickets…', { exact: true })).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    window.scrollTo(0, 0);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.screenshot({ path, fullPage: true });
}

const FIVE_SUGGESTIONS = JSON.stringify({
  assessment: 'Three song folders have no clear name and none has a backup.',
  items: [
    ['Back up the song folders', 'Nothing here exists twice.', '3 folders, no copy found.'],
    ['Name the untitled takes', 'Takes are hard to tell apart.', 'Lantern/take 1.wav'],
    ['Group the Lantern mixes', 'Mixes sit beside raw takes.', 'Lantern/mix-a.wav'],
    ['Write a note for Tin Boat', 'Its state is written nowhere.', 'Tin Boat has no note.'],
    ['Archive the empty Kite folder', 'It holds nothing.', 'Kite has 0 files.']
  ].map(([title, why, evidence]) => ({
    kind: 'task',
    title,
    why,
    evidence,
    first_step: 'List what is there.',
    suggested_agent: LEAD_AGENT,
    effort: 'small',
    confidence: 'high'
  }))
});

async function captureWidthsAndThemes(page: Page, name: string, shot: (file: string) => string) {
  for (const [width, theme] of [
    [1280, 'light'],
    [1280, 'dark'],
    [390, 'light'],
    [390, 'dark']
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(
      value => document.documentElement.setAttribute('data-bs-theme', value),
      theme
    );
    await page.screenshot({
      path: shot(`${name}-${width}-${theme}.png`),
      fullPage: true,
      animations: 'disabled'
    });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test('the Goal card says how many suggestions wait and opens them in Tickets', async ({
  page,
  request
}, testInfo) => {
  page.setDefaultTimeout(15_000);
  answerGoalRunsWith(FIVE_SUGGESTIONS);
  const { folder } = await ok(
    await request.post('/api/workspaces', {
      data: { name: 'Song Tidy Desk', mission: 'Tidy my songs', entry_agent_name: LEAD_AGENT }
    })
  );
  const tickets = `/api/workspaces/${folder.id}/tickets`;
  const listed = async () => (await ok(await request.get(`${tickets}?state=backlog`))).tickets;
  // Every change below is made outside the page, as another tab would.
  const move = async (id: string, to: string) =>
    ok(await request.post(`${tickets}/${id}/transition`, { data: { to } }));

  await page.goto(`/workspaces/${folder.folder_slug}`);
  const waiting = page.locator('.ws-cmd-goal-waiting');
  const line = waiting.locator('span');
  const link = page.getByRole('button', { name: 'View in Tickets', exact: true });
  await expect(page.locator('#workspace-command-mission-action-status')).toHaveText(IN_FLIGHT);
  await expect(waiting).toHaveCount(0);
  await expect(line).toHaveText('5 suggestions waiting in Backlog', { timeout: 60_000 });
  await expect(page.locator('[data-cmd-ticket-count]')).toHaveText('0');
  await captureWidthsAndThemes(page, 'goal-card', file => testInfo.outputPath(file));

  await ok(await request.post(tickets, { data: { state: 'backlog', title: 'My own idea' } }));
  await page.reload();
  await expect(line).toHaveText('5 suggestions waiting in Backlog');

  const suggested = (await listed()).filter(
    (ticket: { source: string }) => ticket.source === 'goal_suggestion'
  );
  expect(suggested).toHaveLength(5);
  await move(suggested[0].id, 'ready');
  await expect(line).toHaveText('4 suggestions waiting in Backlog');
  await move(suggested[0].id, 'backlog');
  await expect(line).toHaveText('5 suggestions waiting in Backlog');
  await move(suggested[0].id, 'cancelled');
  await expect(line).toHaveText('4 suggestions waiting in Backlog');

  // Filters left in Tickets must not hide what the card counted.
  await page.locator('[data-cmd-view-mode="tickets"]').click();
  await page.locator('#hubTicketsArchive').check();
  await page.locator('#hubTicketsSearch').fill('nothing matches this');
  await expect(page.locator('#hubTicketsList .ticket-card')).toHaveCount(0);
  await page.locator('[data-cmd-view-mode="details"]').click();
  await link.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(link).toBeFocused();
  await page.keyboard.press('Enter');
  const backlogFilter = page.locator('[data-ticket-state-filter="backlog"]');
  await expect(backlogFilter).toBeFocused();
  await expect(backlogFilter).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#hubTicketsList .ticket-card')).toHaveCount(5);
  await expect(page.locator('#hubTicketsList')).toContainText('My own idea');

  // A suggested ticket reads as three plain lines, not its stored Markdown.
  await page.locator('.ticket-card-open', { hasText: 'Name the untitled takes' }).click();
  const detail = page.locator('#hubTicketDetailBody');
  const reasons = detail.locator('.ticket-detail-suggestion .ticket-detail-row');
  await expect(reasons).toHaveText([
    'WhyTakes are hard to tell apart.',
    'EvidenceLantern/take 1.wav',
    'First stepList what is there.'
  ]);
  await expect(detail).toContainText('Goal run');
  await expect(detail).not.toContainText('goal_suggestion');
  await expect(detail).not.toContainText('**');
  await expect(detail).not.toContainText('Suggested by a goal run');
  await expect(detail.locator('.ticket-detail-description')).toHaveCount(0);
  await captureWidthsAndThemes(page, 'detail', file => testInfo.outputPath(file));

  // Edit holds the whole text. Saving it as it was keeps the lines; changing
  // it shows what the person wrote.
  const editForm = detail.locator('.ticket-detail-edit');
  const details = editForm.locator('textarea[name="description"]');
  const save = async () => {
    const saved = page.waitForResponse(response => response.request().method() === 'PATCH');
    await editForm.getByRole('button', { name: 'Save', exact: true }).click();
    expect((await saved).ok()).toBe(true);
    await expect(editForm).not.toHaveAttribute('open');
  };
  await editForm.locator('summary').click();
  await expect(details).toHaveValue(/\*\*Why:\*\* Takes are hard[^]*Suggested by a goal run on/);
  await save();
  await expect(reasons).toHaveCount(3);
  await editForm.locator('summary').click();
  await details.fill('**Mine:** ask Sam which take is best.');
  await save();
  await expect(detail.locator('.ticket-detail-description')).toHaveText(
    '**Mine:** ask Sam which take is best.'
  );
  await expect(reasons).toHaveCount(0);

  // A person's own ticket looks as it always has. The board opens the same detail.
  await page.locator('.ticket-card-open', { hasText: 'My own idea' }).click();
  await expect(page.locator('#hubTicketDetailTitle')).toContainText('My own idea');
  await expect(reasons).toHaveCount(0);
  await page.locator('#hubTicketsViewBoard').click();
  await page
    .locator('#hubTicketsBoard')
    .locator('.ticket-card-open', { hasText: 'Group the Lantern mixes' })
    .click();
  await expect(reasons).toHaveCount(3);
  await detail.getByRole('button', { name: 'Start this', exact: true }).click();
  await detail.locator('[data-start-assignee]').selectOption(LEAD_AGENT);
  await detail.locator('[data-start-confirm]').click();
  await expect(detail.locator('.ticket-detail-outcome')).toContainText('has started');
  await page.locator('#hubTicketsViewList').click();
  await page.locator('[data-cmd-view-mode="details"]').click();
  await expect(line).toHaveText('3 suggestions waiting in Backlog');
  await page.locator('[data-cmd-view-mode="files"]').click();
  await expect(page.locator('#workspaceCommandView')).toHaveClass(/is-files/);
  await page.screenshot({ path: testInfo.outputPath('files.png'), fullPage: true });

  // The Map's goal window has the same line and the same way out. No button on
  // the Map opens that window today, so it is opened from code.
  await page.locator('[data-cmd-view-mode="map"]').click();
  await page.evaluate(() => {
    const view = (window as any).workspaceCommand;
    view.activeMapWindow = 'objective';
    view.render();
  });
  const goalWindow = page.locator('.ws-cmd-map-window');
  await expect(goalWindow.locator('.ws-cmd-goal-waiting')).toContainText('3 suggestions');
  await captureWidthsAndThemes(page, 'map-goal', file => testInfo.outputPath(file));
  await goalWindow.getByRole('button', { name: 'View in Tickets' }).click();
  await expect(backlogFilter).toBeFocused();
  await page.locator('[data-cmd-view-mode="map"]').click();
  await expect(goalWindow).toHaveCount(0);
  await page.locator('[data-cmd-view-mode="details"]').click();

  // Only one left reads in the singular; none left is no line.
  for (const at of [1, 3]) await move(suggested[at].id, 'cancelled');
  await expect(line).toHaveText('1 suggestion waiting in Backlog');
  await ok(await request.delete(`${tickets}/${suggested[4].id}`));
  await expect(waiting).toHaveCount(0);
  await expect(page.locator('.ws-cmd-goal-assessment')).toBeVisible();
});

test("a Base's page says how many suggestions wait", async ({ page, request }, testInfo) => {
  const headers = { 'X-Requested-With': 'XMLHttpRequest' };
  const post = async (url: string, data: object = {}) =>
    ok(await request.post(url, { headers, data }));
  await post('/api/plugins/install', {
    source: resolve('internal/plugin/testdata/writing-base'),
    confirm: true
  });
  await post('/api/plugins/writing-base/enable');
  const templates = '/api/workspaces/group-templates';
  const fixture = (await ok(await request.get(templates))).group_templates.find(
    (item: { provider?: { plugin_id: string } }) => item.provider?.plugin_id === 'writing-base'
  );
  const input = {
    group_template_id: fixture.id,
    revision: fixture.revision,
    name: fixture.proposed_group_name
  };
  const { group_template_review: review } = await post(`${templates}/review`, input);
  const { group_template: home } = await post(`${templates}/commit`, {
    ...input,
    group_review_token: review.review_token,
    idempotency_key: 'goal-suggestions-base'
  });
  const id = home.home_workspace_id;
  answerGoalRunsWith('{"items": []}');
  await ok(
    await request.put(`/api/workspaces/${id}/mission`, { data: { mission: 'Tidy my drafts' } })
  );
  for (const title of ['Name the drafts', 'Back up the drafts'])
    await post(`/api/workspaces/${id}/tickets`, {
      state: 'backlog',
      title,
      source: 'goal_suggestion'
    });
  const { folders } = await ok(await request.get('/api/workspaces'));
  const { folder_slug: slug } = folders.find((item: { id: string }) => item.id === id);
  await page.goto(`/workspaces/${slug}?mode=details`);
  const base = page.locator('.ws-cmd-overview.home-experience');
  await expect(base.locator('.ws-cmd-goal-waiting')).toContainText(
    '2 suggestions waiting in Backlog'
  );
  await captureWidthsAndThemes(page, 'base', file => testInfo.outputPath(file));
  await base.getByRole('button', { name: 'View in Tickets', exact: true }).click();
  await expect(page.locator('[data-ticket-state-filter="backlog"]')).toBeFocused();
  await expect(page.locator('#hubTicketsList .ticket-card')).toHaveCount(2);
});

test('first-goal lifecycle: readiness blocks once, repair needs an explicit retry, and tabs do not replay', async ({
  page,
  request,
  context
}, testInfo) => {
  answerGoalRunsWith('{"items": []}');
  const catalog = await ok(await request.get('/api/project-templates'));
  const root = catalog.templates_root || catalog.data?.templates_root;
  expect(typeof root).toBe('string');
  const within = relative(realpathSync(sandbox), realpathSync(root));
  expect(
    within.startsWith('..') || isAbsolute(within),
    'fixture must stay in the isolated library'
  ).toBe(false);
  const templateDir = join(root, 'goal-readiness-fixture');
  mkdirSync(templateDir, { recursive: true, mode: 0o750 });
  writeFileSync(
    join(templateDir, 'template.json'),
    JSON.stringify({
      name: 'Goal Readiness Fixture',
      description: 'A deterministic reviewed setup decision.',
      goal: 'Summarize the approved project decisions.',
      setup_wizard: {
        version: 1,
        title: 'Review goal setup',
        steps: [
          { id: 'summary', kind: 'summary', required: true, title: 'Review the setup boundary' }
        ]
      }
    }),
    { mode: 0o600 }
  );
  const body = await ok(
    await request.post('/api/workspaces', {
      data: {
        name: 'Goal Readiness Desk',
        template_id: 'goal-readiness-fixture',
        entry_agent_name: LEAD_AGENT,
        create_template_agents: false
      }
    })
  );
  const { id, folder_slug: slug } = body.folder;
  const before = goalRunPrompts().length;
  await page.goto(`/workspaces/${slug}`);
  await expect
    .poll(async () => (await missionState(request, id)).needs_attention || '')
    .toContain('workspace setup');
  await ok(await request.post(`/api/workspaces/${id}/setup-wizard/dismiss`));
  await page.reload();
  await expect(page.locator('#workspace-command-mission-action-status')).toContainText(
    'workspace setup'
  );
  await captureGoalState(page, testInfo.outputPath('setup-blocked.png'));
  for (let i = 0; i < 3; i++)
    await ok(await request.post(`/api/workspaces/${id}/mission/first-open`));
  expect(goalRunPrompts()).toHaveLength(before);
  await ok(
    await request.post(`/api/workspaces/${id}/setup-wizard/steps/summary/confirm`, { data: {} })
  );
  await page.reload();
  expect(goalRunPrompts()).toHaveLength(before);
  await page.locator('#workspace-command-mission-run').click();
  await expect(page.locator('#workspace-command-mission-action-status')).toHaveText(IN_FLIGHT);
  await captureGoalState(page, testInfo.outputPath('explicit-retry-running.png'));
  const second = await context.newPage();
  await installLocalCdn(second);
  await second.goto(`/workspaces/${slug}`);
  await expect(second.locator('#workspace-command-mission-run')).toBeDisabled();
  await waitForRuns(request, id, 1);
  await second.reload();
  await page.reload();
  expect(goalRunPrompts()).toHaveLength(before + 1);
  await second.close();
});

test('first-goal lifecycle: eligible opening runs once but Code opening and saving require Run now', async ({
  page,
  request,
  context
}, testInfo) => {
  answerGoalRunsWith('{"items": []}');
  const before = goalRunPrompts().length;
  const ordinary = await ok(
    await request.post('/api/workspaces', {
      data: {
        name: 'Eligible Goal Desk',
        mission: 'Prepare reviewed chapter suggestions.',
        entry_agent_name: LEAD_AGENT
      }
    })
  );
  expect((await missionState(request, ordinary.folder.id)).mission_runs).toHaveLength(0);
  await page.goto(`/workspaces/${ordinary.folder.folder_slug}`);
  await expect(page.locator('#workspace-command-mission-action-status')).toHaveText(IN_FLIGHT);
  await captureGoalState(page, testInfo.outputPath('eligible-first-open.png'));
  await waitForRuns(request, ordinary.folder.id, 1);
  expect(goalRunPrompts()).toHaveLength(before + 1);

  const code = await ok(
    await request.post('/api/workspaces', {
      data: {
        name: 'Code Consent Desk',
        template_id: 'code-project',
        mission: 'Understand this project before proposing changes.',
        create_template_agents: true
      }
    })
  );
  const base = `/api/workspaces/${code.folder.id}/mission`;
  await page.goto(`/workspaces/${code.folder.folder_slug}`);
  await expect(page.locator('#workspace-command-mission-action-status')).toContainText(
    'Start first look'
  );
  await captureGoalState(page, testInfo.outputPath('code-consent-required.png'));
  await ok(
    await request.put(base, {
      data: { mission: 'Identify evidence-backed project risks without changing code.' }
    })
  );
  const second = await context.newPage();
  await installLocalCdn(second);
  await second.goto(`/workspaces/${code.folder.folder_slug}`);
  await page.reload();
  expect(goalRunPrompts()).toHaveLength(before + 1);
  const writes: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST') writes.push(req.url());
  });
  await page.locator('#workspace-command-mission-run').click();
  await waitForRuns(request, code.folder.id, 1);
  expect(goalRunPrompts()).toHaveLength(before + 2);
  expect(goalRunPrompts().at(-1)).toContain('Identify evidence-backed project risks');
  expect(writes.some(url => url.includes('/folder-first-task/start'))).toBe(false);
  await second.reload();
  expect(goalRunPrompts()).toHaveLength(before + 2);
  await second.close();
});
