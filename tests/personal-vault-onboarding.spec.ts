import { test, expect } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { installLocalCdn } from './helpers/offline-cdn';

// Run against one fresh, isolated `wt demo`, never a normal profile.
test.skip(process.env.ORI_PRIVATE_HOME_DEMO !== '1', 'Disposable onboarding profile only');

test('deferral, cancellation, existing storage and cross-tab lock', async ({ page, request }) => {
  test.setTimeout(75000);
  await installLocalCdn(page);
  const post = async (path: string, data: object = {}) => {
    const res = await request.post(path, { data });
    expect(res.ok(), path).toBeTruthy();
    return res.json();
  };
  const list = async () => (await (await request.get('/api/vault/vaults')).json()).vaults;
  const pa = (await (await request.get('/api/personal-assistant')).json()).personal_assistant;
  expect(pa.state, 'fresh profile required').toBe('needs_hire');
  expect(await list()).toHaveLength(0);
  await request.post('/api/onboarding/skip');
  await post('/api/settings/workspace-root', { workspace_root: '' });
  await post('/api/personal-assistant/hire', {
    request_id: randomUUID(),
    if_version: pa.state_version || 0,
    display_name: 'Mira',
    mandate: 'Help me plan.',
    focus_areas: ['plan_my_day']
  });
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await page.goto('/');
  await page.locator('#cockpitWelcome [data-home-welcome-action="primary"]').click();
  await page.locator('#personalAssistantHQBuild').click();
  await expect(page.locator('[data-private-site]')).toHaveCount(1);
  await press('Maybe later');
  await press('Skip for now');
  await press('First steps');
  await press('Other first steps');
  await expect(page.getByRole('button', { name: /^Discover on my/ })).toBeVisible();
  await expect(page.locator('#everydayFolders')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Start with Mira', exact: true })).toBeVisible();
  await press('Skip interview');
  await expect(page.getByRole('heading', { name: 'Let’s start with your goal.' })).toBeVisible();
  await expect(page.locator('.pv-choices details button')).toHaveCount(7);
  await expect(page.locator('.pv-choices button:has(svg[aria-hidden="true"])')).toHaveCount(7);
  await press('Organize my thoughts');
  await expect(page).toHaveURL(/\/my-notes/);
  await page.goto('/');
  await press('First steps');
  await press('Manage my finances');
  await expect(page.getByLabel('Vault name', { exact: true })).toHaveValue('Personal');
  await expect(page.locator('dialog.pv-setup[open]')).not.toHaveAttribute('aria-busy', 'true');
  await page.keyboard.press('Escape');
  await expect(page.locator('.pv-sheet')).toHaveCount(0);
  expect(await list()).toHaveLength(0);
  // Exercise the actual setup chooser without asking for an OS keychain
  // credential or connecting an email account. Go covers the keyring policy.
  const vaults = '**/api/vault/vaults';
  await page.route(vaults, route =>
    route.fulfill({
      json: { vaults: [{ id: 'mail', name: 'Email', auto_unlock: true, password_protected: true }] }
    })
  );
  await press('First steps');
  await expect(page.getByRole('button', { name: 'Confirm and create' })).toBeEnabled();
  await expect(page.locator('#pv-form select').first().locator('option')).toHaveCount(1);
  await expect(page.getByLabel('Vault name', { exact: true })).toHaveValue('Personal');
  await press('Cancel');
  await page.unroute(vaults);
  const password = randomUUID();
  const { vault } = await post('/api/vault/vaults', { name: 'Personal', vault_password: password });
  await post('/api/vault/lock?vault_id=' + vault.id);
  await page.reload();
  await press('First steps');
  await expect(page.getByRole('button', { name: 'Unlock and use this Vault' })).toBeEnabled();
  const input = page.locator('#pv-form input[type=password]:visible');
  await input.fill('wrong');
  await press('Unlock and use this Vault');
  await expect(page.locator('.pv-error')).not.toBeEmpty();
  await input.fill(password);
  await press('Unlock and use this Vault');
  await press('Open private app');
  await expect(page.getByLabel('Describe the design')).toHaveValue(/statements/);
  await press('Propose locally');
  await press('Apply this version');
  await press('Add record');
  await page.getByLabel('Account *').fill('Fictional Pine');
  await page.getByLabel('Period *').fill('2026-03');
  await press('Save record');
  await expect(page.getByText('Statement saved in this Vault.')).toBeVisible();
  await expect(page.locator('body')).toContainText('Fictional Pine');
  const other = await page.context().newPage();
  await installLocalCdn(other);
  await other.setViewportSize({ width: 1366, height: 900 });
  await other.goto('/');
  const site = other.locator('[data-private-site]');
  await expect(site).toHaveAttribute('data-state', 'open');
  if (process.env.ORI_VAULT_EVIDENCE)
    await other.screenshot({ path: 'tasks/evidence-personal-vault-redesign/map.png' });
  await site.click();
  await expect(other.locator('.pv-quick')).toContainText('Vault contents');
  await expect(other.locator('.pv-quick')).not.toContainText('Fictional Pine');
  if (process.env.ORI_VAULT_EVIDENCE)
    await other.screenshot({ path: 'tasks/evidence-personal-vault-redesign/map-quick.png' });
  await other.getByRole('button', { name: 'Lock Vault' }).click();
  await expect(page.locator('body')).not.toContainText('Fictional Pine');
  await expect(site).toHaveAttribute('data-state', 'locked');
  await other.goto('/settings#vault-directory');
  await other.locator('[data-private-controls]:visible').first().click();
  await expect(other.locator('#privacyOverview')).toContainText('Locked');
  await expect(other.locator('#privacyOverview')).not.toContainText('Fictional Pine');
  await expect(other.locator('.pv-outside .pv-row')).toHaveCount(5);
  await other.mouse.move(0, 0);
  if (process.env.ORI_VAULT_EVIDENCE)
    await other.screenshot({ path: 'tasks/evidence-personal-vault-redesign/privacy-locked.png' });
  const rows = await list();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: vault.id, private_items: 1, record_count: 0 });
});
