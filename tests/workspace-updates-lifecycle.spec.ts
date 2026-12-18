import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { ensureLeadAgent, LEAD_AGENT } from './helpers/lead-agent';

// Real tabs, BroadcastChannel, exact acknowledgements and deletion.
// ./scripts/e2e-goal-suggestions.sh --lead-welcome -- tests/workspace-updates-lifecycle.spec.ts --grep 'Updates lifecycle:'
const sandbox = process.env.ORI_GOAL_E2E_SANDBOX || '';
test.skip(!sandbox, 'requires the isolated goal fixture wrapper');
test.setTimeout(120_000);
test.describe.configure({ mode: 'serial' });
async function ok(response: Awaited<ReturnType<APIRequestContext['get']>>) {
  expect(response.ok(), `${response.status()}: ${await response.text()}`).toBe(true);
  return response.json();
}
const updates = (request: APIRequestContext, id: string) =>
  request.get(`/api/workspaces/${id}/updates`).then(ok);
function modelCalls() {
  const path = join(sandbox, 'fixture-requests.jsonl');
  return existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).length : 0;
}
function operations(page: Page) {
  const writes: string[] = [];
  page.on('request', req => {
    const path = new URL(req.url()).pathname;
    if (
      req.method() !== 'GET' &&
      /\/file-janitor\/(?:setup|scan|prepare-review|decisions|preview|apply|undo|batches\/[^/]+\/file)$|^\/api\/chat$|\/tasks\/execute$/.test(
        path
      )
    )
      writes.push(`${req.method()} ${path}`);
  });
  return writes;
}
async function home(page: Page) {
  await page.goto('/');
  await expect(page.locator('[data-cockpit-workspace-update-badge]')).toBeVisible();
  await page.getByRole('button', { name: 'Show Updates', exact: true }).click();
}
test.beforeAll(async ({ request }) => {
  await ok(await request.post('/api/onboarding/skip'));
  await ok(await request.post('/api/settings/workspace-root', { data: { workspace_root: '' } }));
  await ok(
    await request.post('/api/settings/system-model', {
      data: { provider: 'ollama', model: 'fixture-model:latest' }
    })
  );
  await ensureLeadAgent(request, { provider: 'ollama', model: 'fixture-model:latest' });
});
test.beforeEach(async ({ page }) => {
  await installLocalCdn(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('Updates lifecycle: real tabs reconcile exact exposure without sharing authority', async ({
  page,
  context,
  request
}, info) => {
  const ws = (
    await ok(
      await request.post('/api/workspaces', {
        data: { name: 'Two tabs · Filing', entry_agent_name: LEAD_AGENT }
      })
    )
  ).folder;
  await expect
    .poll(async () => (await updates(request, ws.id)).welcome.messages.length, { timeout: 45_000 })
    .toBe(1);
  const calls = modelCalls();
  const observer = await context.newPage();
  await installLocalCdn(observer);
  await observer.setViewportSize({ width: 1440, height: 1000 });
  const observerWrites = operations(observer);
  const writerWrites = operations(page);
  try {
    await home(observer);
    const row = observer.locator(`[data-update-row="${ws.id}"]`);
    await expect(row).toContainText('New message');
    await observer.evaluate(() => {
      window.__updateHints = [];
      window.__hintObserver = new BroadcastChannel('ori.workspace-updates');
      window.__hintObserver.onmessage = event => window.__updateHints.push(event.data);
    });
    await page.goto(`/workspaces/${ws.folder_slug}`);
    await page.bringToFront();
    await page.locator('[data-cmd-view-mode="details"]').click();
    await expect(page.locator('#personalAssistantPanel')).toBeHidden();
    const hintsBefore = await observer.evaluate(() => window.__updateHints.length);
    await page.locator('#personalAssistantLauncher').click();
    await expect(page.locator('#personalAssistantPanel')).toBeVisible();
    await page.locator('#personalAssistantScroll').hover();
    await page.mouse.wheel(0, -800);
    await expect.poll(async () => (await updates(request, ws.id)).welcome.unread_count).toBe(0);
    await expect
      .poll(() => observer.evaluate(() => window.__updateHints.length))
      .toBeGreaterThan(hintsBefore);
    await observer.bringToFront(); // hidden tabs reconcile on return, not by trusting the hint
    await expect(row).toHaveCount(0);
    expect(modelCalls()).toBe(calls);
    expect(writerWrites).toEqual([]);
    expect(observerWrites).toEqual([]);
    await observer.screenshot({
      path: info.outputPath('two-tabs-seen.png'),
      fullPage: true
    });
  } finally {
    await observer.close();
  }
});

test('Updates lifecycle: a deleted saved conversation makes an old destination unavailable without resurrection', async ({
  page,
  request
}, info) => {
  const ws = (
    await ok(
      await request.post('/api/workspaces', {
        data: { name: 'Deleted saved thread', entry_agent_name: LEAD_AGENT }
      })
    )
  ).folder;
  await expect
    .poll(async () => (await updates(request, ws.id)).welcome.session_id || '')
    .not.toBe('');
  const before = await updates(request, ws.id);
  const calls = modelCalls();
  const writes = operations(page);
  await home(page);
  const destination = await page
    .locator(`[data-update-row="${ws.id}"] [data-workspace-update="welcome"]`)
    .getAttribute('href');
  expect(destination).toContain('update=welcome');
  expect((await request.delete(`/api/sessions/${before.welcome.session_id}`)).status()).toBe(204);
  await page.goto(destination!);
  await expect(
    page.getByText(/This update is unavailable or its destination changed/)
  ).toBeVisible();
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
  expect(new URL(page.url()).searchParams.has('update')).toBe(false);
  expect((await ok(await request.get(`/api/sessions?folder_id=${ws.id}`))).sessions).toHaveLength(
    0
  );
  expect((await updates(request, ws.id)).welcome.state).toBe('unavailable');
  expect(writes).toEqual([]);
  expect(modelCalls()).toBe(calls);
  await page.screenshot({ path: info.outputPath('deleted-destination.png'), fullPage: true });
  await page.reload();
  await expect(page.locator('#personalAssistantPanel')).toBeHidden();
  expect((await ok(await request.get(`/api/sessions?folder_id=${ws.id}`))).sessions).toHaveLength(
    0
  );
});
