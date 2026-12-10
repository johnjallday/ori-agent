import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { downloadsReportDesk } from './helpers/downloads-report-desk';
import { installLocalCdn } from './helpers/offline-cdn';

// look-further-with-a-job: a report offers a look only where the look has a
// job, named for it, and every finished report says when its look was. The
// acceptance demo, on the real server, real walks and real Claude turns:
//
//   1. Downloads, everything opened, the lead looked itself: no look button,
//      the places stay, one line says when the look was.
//   2. A folder too big for one walk: "Look in these 3 folders"; pressed, the
//      look carries on and the button is gone, with the new look's time.
//   3. A lead with no usable model: "Ask <Lead> to look"; given a model and
//      pressed, the lead looks and the sentence and button are gone. Then the
//      lead's question (seeded on disk, its words only): its folders and its
//      answer line, no look button, and answering starts the look.
//   4. A workspace's own folder: "It's something else" keeps "Tell <Lead> what
//      it is" and "Look again"; a failed look shows its reason and "Try again"
//      as its one primary button, and the lead's message in chat says Try again.
//   5. A refusal triggered for real (a folder that no longer verifies) names
//      no button.
//
// Needs a split-profile Mac sandbox and a Claude key in the server's
// environment; without them it is SKIPPED, which is not a pass:
//
//   with-keys env ORI_DEMO_SPLIT_PROFILE=1 ORI_REPORT_MODEL=claude-haiku-5-5 \
//     ./scripts/e2e-fresh.sh --port 19327 --sandbox-env ORI_SANDBOX \
//     tests/look-further-with-a-job.spec.ts -- --workers=1

const sandbox = process.env.ORI_SANDBOX || '';
const model = process.env.ORI_REPORT_MODEL || '';
const endpoint = '/api/personal-assistant/folder-agent';
const evidence = 'tasks/evidence-look-further-with-a-job';
const NO_SUCH_MODEL = 'claude-no-such-model-0';
const looked = /^Looked today at \d\d:\d\d$/;

test.describe.configure({ mode: 'serial' });
test.skip(
  !sandbox || process.platform !== 'darwin' || !model,
  'requires a disposable split-profile Mac sandbox and a Claude API model'
);

type View = {
  workspace_id: string;
  link?: string;
  folder_name: string;
  agent_name: string;
  route?: string;
  state: string;
  looked_at?: string;
  actions?: string[];
  look_offer?: { case: string; label?: string };
  model_sentence?: string;
  question?: string;
};

const home = () => join(sandbox, 'home');
const lookButtons = (scope: ReturnType<Page['locator']>) =>
  scope.locator('[data-folder-agent-action="look_further"]');

async function post(request: APIRequestContext, url: string, data: unknown) {
  const r = await request.post(url, { data });
  expect(r.ok(), `${url}: ${r.status()} ${(await r.text()).slice(0, 200)}`).toBe(true);
  return r.json();
}

async function linked(request: APIRequestContext, workspaceID: string, link: string) {
  const r = await request.get(`${endpoint}/${workspaceID}/links/${link}`);
  return (await r.json()).folder_agent as View;
}

async function own(request: APIRequestContext, folder: string) {
  const all = (await (await request.get(endpoint)).json()).folder_agents as View[];
  return all.find(v => v.folder_name === folder);
}

// A workspace with its lead, and folders linked to it.
async function desk(
  request: APIRequestContext,
  name: string,
  lead: string,
  provider: string,
  leadModel: string
) {
  await post(request, '/api/agents', { name: lead, llm_provider: provider, model: leadModel });
  const { folder } = await post(request, '/api/workspaces', { name, entry_agent_name: lead });
  return folder as { id: string; folder_slug: string };
}

async function link(request: APIRequestContext, workspaceID: string, name: string, path: string) {
  const { directory } = await post(request, `/api/workspaces/${workspaceID}/directories`, {
    name,
    path
  });
  return directory as { id: string };
}

async function lookAround(request: APIRequestContext, workspaceID: string, linkID: string) {
  await post(request, `${endpoint}/${workspaceID}/links/${linkID}/look`, {});
  await expect
    .poll(async () => (await linked(request, workspaceID, linkID))?.state, { timeout: 120_000 })
    .toBe('reported');
  return linked(request, workspaceID, linkID);
}

// The linked folder's report, from its building on the workspace's Map.
async function openReport(page: Page, slug: string, linkID: string) {
  // Tall enough for the whole card, so its screenshot shows the buttons (or
  // that there are none) rather than stopping at the window's edge.
  await page.setViewportSize({ width: 1280, height: 1800 });
  await page.goto(`/workspaces/${slug}?mode=map`);
  await page.locator(`[data-cmd-hq-station="folder:${linkID}"]`).first().click();
  const report = page.locator('dialog.linked-look-report');
  // The building opens the report, or selects the folder in Files, whose View
  // report is the other door to the same dialog.
  const viewReport = page
    .locator('#workspace-files-view')
    .getByRole('button', { name: 'View report' });
  await expect(report.or(viewReport).first()).toBeVisible();
  if (!(await report.isVisible())) await viewReport.click();
  await expect(report).toBeVisible();
  return report;
}

// The record file of a linked folder, found by its name in the sandbox.
function recordFile(linkID: string): string {
  const want = `${linkID}.json`;
  const walk = (dir: string): string => {
    for (const entry of readdirSync(dir)) {
      const path = join(dir, entry);
      if (entry === 'home') continue;
      if (statSync(path).isDirectory()) {
        if (entry === 'folder-agent-links' && readdirSync(path).includes(want))
          return join(path, want);
        const found = walk(path);
        if (found) return found;
      }
    }
    return '';
  };
  return walk(sandbox);
}

let deskWorkspace: { id: string; folder_slug: string };

test('setup: an assistant, an HQ and a system model on the Claude API', async ({ request }) => {
  await request.post('/api/onboarding/skip');
  const configured = await request.post('/api/settings/system-model', {
    data: { provider: 'claude', model }
  });
  test.skip(!configured.ok(), `no Claude model: ${(await configured.text()).slice(0, 120)}`);
  const assistant = (await (await request.get('/api/personal-assistant')).json())
    .personal_assistant;
  const hire = await post(request, '/api/personal-assistant/hire', {
    request_id: 'look-job-hire',
    if_version: assistant.state_version || 0,
    display_name: 'Atlas',
    mandate: 'Help me keep my folders.',
    focus_areas: ['plan_my_day']
  });
  await post(request, '/api/personal-assistant/hq', {
    request_id: 'look-job-hq',
    if_version: hire.personal_assistant.state_version,
    name: 'My HQ',
    timezone: 'UTC'
  });
});

test('1. a finished Downloads report offers no look and says when the look was', async ({
  page
}) => {
  test.setTimeout(180_000);
  const { folder, directory, links } = await downloadsReportDesk(page, sandbox, model);
  deskWorkspace = folder;
  const view = (await (await page.request.get(links)).json()).folder_agents[0] as View;
  expect(view.state).toBe('reported');
  expect(view.looked_at, 'the walk stamped its map').toBeTruthy();
  expect(view.actions || []).not.toContain('look_further');
  // The report's width stays 820; the window is tall enough for the whole card.
  await page.setViewportSize({ width: 820, height: 1800 });
  const report = page.locator('dialog.linked-look-report');
  await page.locator(`[data-cmd-hq-station="folder:${directory.id}"]`).first().click();
  await expect(report).toBeVisible();
  await expect(
    report.getByText('Where would you like to move these files?', { exact: true })
  ).toBeVisible();
  await expect(lookButtons(report)).toHaveCount(0);
  await expect(report.getByRole('button', { name: /Look further/ })).toHaveCount(0);
  await expect(report.locator('.folder-agent-card__looked')).toHaveText(looked);
  await report.screenshot({ path: join(evidence, '01-downloads-no-look.png') });
});

test('2. a folder too big for one walk offers to look in the folders left, then stops', async ({
  page,
  request
}) => {
  test.setTimeout(300_000);
  test.skip(!deskWorkspace, 'requires the Downloads desk');
  // One project and 2,200 entries: the walk opens Part 1 and Part 2 (read in
  // name order) and runs out before the fourteen trays. A project makes the
  // folder recognised, so the lead has no reason to ask a question. Its own
  // turn may open up to eight trays itself; at least six stay unopened.
  const big = join(home(), 'Big');
  const trays = Array.from({ length: 14 }, (_, i) => `Tray ${String(i + 1).padStart(2, '0')}`);
  for (const part of ['Part 1', 'Part 2', ...trays])
    mkdirSync(join(big, part), { recursive: true });
  writeFileSync(join(big, 'Part 1', 'go.mod'), 'module big');
  for (let i = 0; i < 1100; i++) {
    writeFileSync(join(big, 'Part 1', `log-${i}.txt`), 'x');
    writeFileSync(join(big, 'Part 2', `scan-${i}.txt`), 'x');
  }
  for (const tray of trays) writeFileSync(join(big, tray, 'notes.txt'), tray);
  const dir = await link(request, deskWorkspace.id, 'Big', big);
  const first = await lookAround(request, deskWorkspace.id, dir.id);
  const label = first.look_offer?.label || '';
  expect(first.look_offer?.case, JSON.stringify(first.look_offer)).toBe('folders');
  // Six or more left: more than the report names, so it counts them.
  expect(label).toMatch(/^Look in \d+ more folders$/);
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const report = await openReport(page, deskWorkspace.folder_slug, dir.id);
  await expect(report.locator('.folder-agent-card__next').first()).toHaveText(
    /^Not opened yet: Tray \d\d(, Tray \d\d){4}$/
  );
  await expect(lookButtons(report)).toHaveText([label]);
  await expect(report.locator('.folder-agent-card__looked')).toHaveText(looked);
  await report.screenshot({ path: join(evidence, '02-ran-out-look-in-more.png') });
  await lookButtons(report).click();
  await expect
    .poll(
      async () => {
        const v = await linked(request, deskWorkspace.id, dir.id);
        return v.state === 'reported' && v.looked_at !== first.looked_at;
      },
      { timeout: 180_000 }
    )
    .toBe(true);
  const after = await linked(request, deskWorkspace.id, dir.id);
  expect(after.look_offer, JSON.stringify(after.look_offer)).toBeUndefined();
  expect(Date.parse(after.looked_at!)).toBeGreaterThan(Date.parse(first.looked_at!));
  // The dialog follows the look in place; reopened, the button is gone.
  const again = await openReport(page, deskWorkspace.folder_slug, dir.id);
  await expect(lookButtons(again)).toHaveCount(0);
  await expect(again.locator('.folder-agent-card__next')).toHaveCount(0);
  await expect(again.locator('.folder-agent-card__looked')).toHaveText(looked);
  await again.screenshot({ path: join(evidence, '03-ran-out-done.png') });
});

test('3. a lead that could not look is asked to; its question then sends the look with no button', async ({
  page,
  request
}) => {
  test.setTimeout(300_000);
  const notes = join(home(), 'Notes');
  mkdirSync(notes, { recursive: true });
  for (const name of ['ideas.txt', 'todo.md', 'meeting.txt', 'recipe.md'])
    writeFileSync(join(notes, name), name);
  mkdirSync(join(notes, 'Old'), { recursive: true });
  writeFileSync(join(notes, 'Old', 'draft.txt'), 'draft');
  // A model that does not exist: the lead cannot look itself, whatever keys
  // the server has.
  const ws = await desk(request, 'Notes desk', 'Notes Manager', 'claude', NO_SUCH_MODEL);
  const dir = await link(request, ws.id, 'Notes', notes);
  const first = await lookAround(request, ws.id, dir.id);
  expect(first.model_sentence, 'the lead could not look itself').toContain(
    'Notes Manager could not look itself'
  );
  expect(first.look_offer).toMatchObject({ case: 'ask_lead', label: 'Ask Notes Manager to look' });
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  let report = await openReport(page, ws.folder_slug, dir.id);
  await expect(report.locator('.folder-agent-card__degraded').first()).toContainText(
    'Notes Manager could not look itself'
  );
  await expect(lookButtons(report)).toHaveText(['Ask Notes Manager to look']);
  await expect(report.getByText(/press Look further/i)).toHaveCount(0);
  await report.screenshot({ path: join(evidence, '04-ask-lead.png') });
  // Give the lead a model (the workspace's own copy of it, which its look
  // runs on), then ask it to look.
  const patched = await request.patch(
    `/api/workspaces/${ws.id}/agents/${encodeURIComponent('Notes Manager')}`,
    { data: { llm_provider: 'claude', model } }
  );
  expect(patched.ok(), await patched.text()).toBe(true);
  await lookButtons(report).click();
  await expect
    .poll(
      async () => {
        const v = await linked(request, ws.id, dir.id);
        return v.state === 'reported' && !v.model_sentence;
      },
      { timeout: 180_000 }
    )
    .toBe(true);
  report = await openReport(page, ws.folder_slug, dir.id);
  await expect(report.getByText(/could not look itself/)).toHaveCount(0);
  await expect(report.getByRole('button', { name: 'Ask Notes Manager to look' })).toHaveCount(0);
  await report.screenshot({ path: join(evidence, '05-lead-looked.png') });

  // The lead's question, written into its words on disk (the model decides
  // whether to ask; the host's rule is what is checked): its folders and its
  // answer line, and no look button.
  const file = recordFile(dir.id);
  expect(file, 'the linked record').not.toBe('');
  const record = JSON.parse(readFileSync(file, 'utf8'));
  record.sections = { ...(record.sections || {}), question: 'Is Old still something you work on?' };
  record.ask_folders = [{ name: 'Old', ref: 'Old' }];
  writeFileSync(file, JSON.stringify(record));
  const asked = await linked(request, ws.id, dir.id);
  expect(asked.look_offer).toMatchObject({ case: 'question' });
  report = await openReport(page, ws.folder_slug, dir.id);
  await expect(report.locator('.folder-agent-card__question-text')).toHaveText(
    'Is Old still something you work on?'
  );
  await expect(report.locator('[data-folder-agent-chip="Old"]')).toBeVisible();
  await expect(report.locator('.folder-agent-card__answer-input')).toBeVisible();
  await expect(lookButtons(report)).toHaveCount(0);
  await report.screenshot({ path: join(evidence, '06-question-no-button.png') });
  await report.locator('.folder-agent-card__answer-input').fill('No, it is finished');
  await report.locator('[data-folder-agent-action="answer"]').click();
  // Answering started a look: one reported after it, with a new walk's time.
  await expect
    .poll(
      async () => {
        const v = await linked(request, ws.id, dir.id);
        return v.state === 'reported' && v.looked_at !== asked.looked_at;
      },
      { timeout: 180_000 }
    )
    .toBe(true);
});

test('4. a workspace’s own folder: something else keeps its reply; a failed look offers Try again', async ({
  page,
  request
}) => {
  test.setTimeout(420_000);
  const root = join(home(), 'Music', 'Old Demos');
  // Five songs of one kind: a portfolio, so Ori asks what the folder is first.
  for (let n = 1; n <= 5; n++) {
    mkdirSync(join(root, `Song ${n}`), { recursive: true });
    writeFileSync(
      join(root, `Song ${n}`, 'Song.rpp'),
      `<REAPER_PROJECT 0.1 "7.27/macOS-arm64" 1760000000\n  TEMPO ${100 + n} 4 4\n>\n`
    );
  }
  await installLocalCdn(page);
  await page.goto('/?panel=today&folder=show');
  const entry = page.locator('#personalAssistantFolderPathEntry');
  await expect(entry).toBeVisible();
  await entry.locator('input').fill(root);
  await entry.getByRole('button').click();
  const card = page.locator('#personalAssistantFolderAgent');
  await expect(card).toContainText('Hire an agent for Old Demos');
  await card.locator('[data-folder-agent-action="start"]').click();
  await expect
    .poll(async () => (await own(request, 'Old Demos'))?.state, { timeout: 180_000 })
    .toBe('reported');
  let view = (await own(request, 'Old Demos'))!;

  const openThread = async () => {
    await page.goto(`${view.route}?view=details`);
    const closeAssistant = page.getByRole('button', {
      name: 'Close personal assistant',
      exact: true
    });
    if (await closeAssistant.isVisible()) await closeAssistant.click();
    await page.getByRole('button', { name: 'Open in chat', exact: true }).click();
    const thread = page.locator('#homeAssistantConversation');
    await expect(thread.locator('.folder-agent-card--report').last()).toBeVisible();
    return thread;
  };

  // "It's something else": the line that asks what it is, and Look again;
  // no look button.
  let thread = await openThread();
  const cardNow = thread.locator('.folder-agent-card--report').last();
  await expect(cardNow.locator('.folder-agent-card__looked')).toHaveText(looked);
  await cardNow.getByRole('button', { name: "It's something else" }).click();
  await expect(cardNow.getByPlaceholder(`Tell ${view.agent_name} what it is`)).toBeVisible();
  await expect(cardNow.getByRole('button', { name: 'Look again' })).toBeVisible();
  await expect(lookButtons(cardNow)).toHaveCount(0);
  await cardNow.screenshot({ path: join(evidence, '07-something-else.png') });
  await cardNow
    .getByPlaceholder(`Tell ${view.agent_name} what it is`)
    .fill('Old demos I keep for reference');
  const before = (await own(request, 'Old Demos'))?.looked_at;
  await cardNow.getByRole('button', { name: 'Look again' }).click();
  // Done when a new look has reported: its walk stamped a new time.
  await expect
    .poll(
      async () => {
        const v = await own(request, 'Old Demos');
        return v?.state === 'reported' && v.looked_at !== before;
      },
      { timeout: 180_000, intervals: [2000] }
    )
    .toBe(true);

  // The folder moves away; a look (the request every look button sends) fails.
  renameSync(root, `${root} (moved)`);
  await post(request, `${endpoint}/${view.workspace_id}/look-further`, {});
  await expect
    .poll(async () => (await own(request, 'Old Demos'))?.state, { timeout: 60_000 })
    .toBe('failed');
  view = (await own(request, 'Old Demos'))!;
  expect(view.look_offer).toMatchObject({ case: 'retry', label: 'Try again' });
  expect(view.looked_at).toBeUndefined();
  thread = await openThread();
  const failed = thread.locator('.folder-agent-card--report').last();
  await expect(failed.locator('.folder-agent-card__failure')).toHaveText(
    'Ori could not list this folder.'
  );
  await expect(failed.locator('.btn-primary')).toHaveText(['Try again']);
  await expect(failed.locator('.folder-agent-card__looked')).toHaveCount(0);
  await expect(thread.getByText('Press Try again below.')).toBeVisible();
  await expect(thread.getByText(/Look further/)).toHaveCount(0);
  await thread.screenshot({ path: join(evidence, '08-failed-try-again.png') });
  // Back where it was, Try again looks again.
  renameSync(`${root} (moved)`, root);
  await failed.getByRole('button', { name: 'Try again' }).click();
  await expect
    .poll(async () => (await own(request, 'Old Demos'))?.state, {
      timeout: 180_000,
      intervals: [2000]
    })
    .toBe('reported');
});

test('5. a refusal triggered for real names no button', async ({ page, request }) => {
  test.setTimeout(180_000);
  // A folder of several projects linked beside another: a place of its own is
  // offered. Its lead has no usable model, so nothing is sent to one.
  const sessions = join(home(), 'Sessions');
  for (const name of ['Alpha', 'Beta', 'Gamma']) {
    mkdirSync(join(sessions, name), { recursive: true });
    writeFileSync(join(sessions, name, 'go.mod'), `module ${name.toLowerCase()}`);
  }
  const spare = join(home(), 'Spare');
  mkdirSync(spare, { recursive: true });
  writeFileSync(join(spare, 'readme.txt'), 'spare');
  const ws = await desk(request, 'Sessions desk', 'Sessions Manager', 'claude', NO_SUCH_MODEL);
  await link(request, ws.id, 'Spare', spare);
  const dir = await link(request, ws.id, 'Sessions', sessions);
  await lookAround(request, ws.id, dir.id);
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', route =>
    route.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const report = await openReport(page, ws.folder_slug, dir.id);
  const place = report.getByRole('button', { name: 'Create its own workspace…' });
  await expect(place).toBeVisible();
  // The folder moves after the report was drawn; the press is refused.
  renameSync(sessions, `${sessions} (moved)`);
  await place.click();
  const refusal = report.getByText('This folder could not be verified. Nothing was created.');
  await expect(refusal).toBeVisible();
  await expect(report.getByText(/Look further|Look again/)).toHaveCount(0);
  await report.screenshot({ path: join(evidence, '09-refusal-names-no-button.png') });
  // The report as the server draws it now offers no look at all: it would be
  // refused. (The Map's building for a missing folder offers to find it, not
  // the report, so the report is read here.)
  await page.goto(`/workspaces/${ws.folder_slug}?mode=map`);
  await expect(page.locator(`[data-cmd-hq-station="folder:${dir.id}"]`).first()).toContainText(
    'Folder not found'
  );
  const view = await linked(request, ws.id, dir.id);
  expect(view.look_offer).toBeUndefined();
  expect(view.actions || []).not.toContain('look_further');
});
