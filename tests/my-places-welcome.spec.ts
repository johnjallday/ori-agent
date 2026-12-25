import { test, expect } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import { skipOnboarding } from './helpers/onboarding';

// MY_PLACES_WELCOME_DEMO=1 PLAYWRIGHT_BASE_URL=http://localhost:<wt demo port>
test.skip(process.env.MY_PLACES_WELCOME_DEMO !== '1', 'Only on a fresh isolated demo.');

test('welcome opens the importer without starting a hire or writing a place', async ({ page }) => {
  await installLocalCdn(page);
  await skipOnboarding(page);
  const writes: string[] = [];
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
  for (const [width, height, theme] of [[1360, 900, 'light'], [390, 844, 'dark']] as const) {
    await page.setViewportSize({ width, height });
    await page.evaluate(value => document.documentElement.dataset.bsTheme = value, theme);
    await shortcut.focus();
    await page.screenshot({ path: `tasks/evidence-my-places-welcome/welcome-${theme}.png` });
    await shortcut.press('Enter');
    await expect(panel.getByRole('heading', { name: 'Bring over Google Maps lists' })).toBeFocused();
    await expect(panel.locator('input[type=file]')).toBeVisible();
    await page.screenshot({ path: `tasks/evidence-my-places-welcome/import-${theme}.png` });
    await panel.getByRole('button', { name: 'Cancel' }).click();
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
});
