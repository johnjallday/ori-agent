import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';

// One fresh wt demo, never a person's HQ. No extension, site access or model
// needed to exercise the real setup, invitation and lock subscription.
test.skip(process.env.ORI_OBSERVE_DEMO !== '1', 'Disposable Observe demo only');

test('deferral, invitation cancellation and lock after stream recovery', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  const current = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  expect(current.state, 'fresh profile required').toBe('needs_hire');
  const post = async (path: string, data: object = {}) => {
    const response = await request.post(path, { data });
    expect(response.ok(), path).toBeTruthy();
    return response;
  };
  await post('/api/onboarding/skip');
  await post('/api/settings/workspace-root', { workspace_root: '' });
  await post('/api/personal-assistant/hire', {
    request_id: randomUUID(),
    if_version: current.state_version || 0,
    display_name: 'Mira',
    mandate: 'Help me plan.',
    focus_areas: ['plan_my_day']
  });
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await page.goto('/');
  await page.locator('[data-home-welcome-action=primary]').click();
  await page.locator('#personalAssistantHQBuild').click();
  await press('Maybe later');
  await press('Skip for now');
  await press('First steps');
  await press('Other first steps');
  await press('Skip interview');
  await press('Optional: Observe in Chrome');
  const panel = page.locator('ori-observe');
  await expect(panel).toContainText('Choose an unlocked Personal Vault');
  if (process.env.ORI_OBSERVE_EVIDENCE)
    await page.screenshot({ path: 'tasks/evidence-browser-observe/optional.png' });
  await press('Maybe later');
  await expect(panel).toHaveCount(0);
  const { workspace } = (await (await request.get('/api/personal-hq/status')).json()).status;
  const { vault } = await (
    await post('/api/vault/vaults', {
      name: 'Fictional',
      vault_password: randomUUID(),
      storage: { mode: 'managed' }
    })
  ).json();
  // Set the local server selection without any default in this browser.
  const select = await page.evaluate(
    async ({ hq, id }) =>
      (
        await fetch('/api/observe', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'select', hq, vault: id })
        })
      ).ok,
    { hq: workspace.id, id: vault.id }
  );
  expect(select).toBe(true);
  await press('Optional: Observe in Chrome');
  await panel.getByRole('checkbox', { name: /Web/ }).check();
  await press('Get pairing code');
  await expect(panel.getByLabel('One-time pairing code')).toBeVisible();
  const cancelled = page.waitForResponse(
    r => r.url().endsWith('/api/observe') && r.request().postDataJSON()?.action === 'cancel'
  );
  await press('Maybe later');
  expect((await cancelled).ok()).toBe(true);
  await expect(panel).toHaveCount(0);

  const stream = '**/api/observe/changes';
  await page.route(stream, route => route.fulfill({ status: 403 }));
  await page.goto(`/workspaces/${workspace.folder_slug}?station=memory`);
  await expect(panel).toContainText('Connection lost');
  await page.unroute(stream);
  await panel.getByRole('button', { name: 'Refresh' }).click();
  await expect(panel).toContainText('Not connected');
  await post('/api/vault/lock?vault_id=' + vault.id);
  await expect(panel).toContainText('Unlock your Personal Vault');
  await press('Close manager');
  await expect(panel).toHaveCount(0);
});
