import { test, expect } from '@playwright/test';
import { readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { makeZip } from './helpers/make-zip.mjs';
import { skipOnboarding } from './helpers/onboarding';

// Set ORI_UI_SANDBOX and PLAYWRIGHT_BASE_URL to the values printed by wt demo.
const sandbox = process.env.ORI_UI_SANDBOX;
test.skip(!sandbox, 'Only on a fresh isolated demo.');
test.beforeEach(async ({ request, baseURL }) => {
  expect(process.env.PLAYWRIGHT_BASE_URL).toBe(baseURL);
  expect(new URL(baseURL!).hostname).toBe('localhost');
  expect(readFileSync(join(sandbox!, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const settings = await (await request.get('/api/settings/workspace-root')).json();
  expect(settings.default_workspace_root).toBe(join(realpathSync(sandbox!), 'Ori Workspaces'));
});

test('welcome opens the importer without starting a hire or writing a place', async ({ page }) => {
  await installLocalCdn(page);
  await skipOnboarding(page);
  const writes: string[] = [];
  const takeout: string[] = [];
  await page.context().route('https://takeout.google.com/**', route => {
    takeout.push(route.request().url());
    return route.fulfill({ body: 'Test export instructions' });
  });
  page.on('request', req => {
    if (req.method() !== 'GET' && /\/api\/(saved-|personal-assistant\/hire)/.test(req.url())) {
      writes.push(req.url());
    }
  });
  await page.goto('/?quest=meet-assistant&briefing=1');
  const shortcut = page.getByRole('button', { name: 'Bring over my Google Maps lists' });
  await expect(shortcut).toBeVisible();
  await expect(page.locator('[data-home-welcome-action="primary"]')).toBeVisible();
  const modal = page.locator('#savedLinksModal');
  const panel = modal.locator('[data-import]');
  for (const [width, height, theme] of [
    [1360, 900, 'light'],
    [390, 844, 'dark']
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => (document.documentElement.dataset.bsTheme = value), theme);
    await shortcut.focus();
    await page.screenshot({ path: `tasks/evidence-my-places-welcome/welcome-${theme}.png` });
    await shortcut.press('Enter');
    await expect(
      panel.getByRole('heading', { name: 'Bring over Google Maps lists' })
    ).toBeFocused();
    await expect(panel.locator('input[type=file]')).toBeVisible();
    await page.screenshot({ path: `tasks/evidence-my-places-welcome/import-${theme}.png` });
    const guide = modal.locator('.my-places-export-help');
    await guide.locator('summary').press('Enter');
    await expect(guide.getByText(/Deselect all/)).toBeVisible();
    const link = guide.getByRole('link', { name: /Open Google Takeout/ });
    await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(link).toHaveAttribute('href', 'https://takeout.google.com/');
    await link.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `tasks/evidence-my-places-welcome/guide-${theme}.png` });
    await expect(guide.getByText(/Saved → My Places → Bring over Google Maps lists/)).toBeVisible();
    await guide.locator('summary').click();
    if (theme === 'light') {
      await shortcut.evaluate(node => node.replaceWith(node.cloneNode(true)));
      const add = modal.locator('[data-add-place-button]');
      await add.click();
      await modal.locator('[data-add-place]').getByRole('button', { name: 'Cancel' }).click();
      await expect(add).toBeFocused();
    }
    await panel.getByRole('button', { name: 'Cancel' }).click();
    await expect(guide).toBeHidden();
    await expect(modal.locator('[data-import-button]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(shortcut).toBeFocused();
  }
  await page.locator('[data-home-welcome-action="explore"]').click();
  await expect(shortcut).toBeHidden();
  await page.locator('[data-saved-links="library"]').click();
  await expect(modal.locator('[data-pane="library"]')).toBeVisible();
  await expect(panel).toBeEmpty();
  expect(writes).toEqual([]);
  expect(takeout).toEqual([]);
});

test('welcome and Saved share review and keep one destination in two lists', async ({
  page,
  request
}) => {
  await installLocalCdn(page);
  await skipOnboarding(page);
  await page.goto('/');
  const snapshot = async () => (await (await request.get('/api/saved-links')).json()).places ?? [];
  expect(await snapshot()).toHaveLength(0);
  const data = makeZip(
    ['Coffee', 'Weekend', 'Other'].map(name => ({
      name: `Takeout/Saved/${name}.csv`,
      text: 'Title,Note,URL\nBlue Bird,Try the toast,https://www.google.com/maps/place/Blue+Bird\n'
    }))
  );
  const panel = page.locator('#savedLinksModal [data-import]');
  const review = async () => {
    await panel
      .locator('input[type=file]')
      .setInputFiles({ name: 'lists.zip', mimeType: 'application/zip', buffer: data });
    await expect(page.locator('.my-places-export-help')).toBeHidden();
    for (const name of ['Coffee', 'Weekend']) await panel.getByRole('checkbox', { name }).check();
    await panel.getByRole('button', { name: 'Read the ticked lists' }).click();
    await expect(panel.getByText('Check what comes over')).toBeVisible();
  };
  await page.getByRole('button', { name: 'Bring over my Google Maps lists' }).click();
  await review();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  expect(await snapshot()).toHaveLength(0);
  const open = page.locator('[data-import-button]');
  await open.click();
  await review();
  await page.screenshot({ path: 'tasks/evidence-my-places-welcome/review.png' });
  await panel.getByRole('button', { name: 'Save 1' }).click();
  await expect(panel).toBeEmpty();
  const saved = await snapshot();
  expect(saved).toHaveLength(1);
  expect(saved[0].collections.map((c: { name: string }) => c.name).sort()).toEqual([
    'Coffee',
    'Weekend'
  ]);
  await page.reload();
  await page.locator('[data-saved-links="library"]').click();
  await page.locator('[data-pane-button="places"]').click();
  await expect(page.locator('.my-places-item')).toHaveCount(1);
  await open.click();
  await review();
  await expect(panel.getByText('Nothing to save', { exact: false }).first()).toBeVisible();
  expect(await snapshot()).toEqual(saved);
});
