import { test, expect } from '@playwright/test';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// Restore a real build's local presentation record. Show no first-note editor
// regardless of current Notes status; recovery of an older failed build is
// exercised with its actual saved record in hq-notes-onboarding.spec.ts.
let workspaceId: string;
let workspaceRoute: string;
test.describe.configure({ mode: 'serial' });
test.beforeAll(async ({ request }) => {
  workspaceRoute = await freshGuidedHQ(request);
  workspaceId = (await (await request.get('/api/personal-hq/status')).json()).status.workspace.id;
});
test.beforeEach(async ({ page }) => {
  await installLocalCdn(page);
  await page.addInitScript(id => {
    if (sessionStorage.getItem('result-seeded')) return;
    sessionStorage.setItem('result-seeded', '1');
    localStorage.setItem('ori.hq.firstAction.v1', JSON.stringify({ workspaceId: id }));
    sessionStorage.setItem('ori.hq.compactResult.v1', id);
  }, workspaceId);
});
for (const theme of ['light', 'dark'])
  for (const width of [1440, 820, 390, 320]) {
    test(`restored HQ choices fit at ${width}px in ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.goto('/');
      if ((await page.locator('html').getAttribute('data-bs-theme')) !== theme)
        await page.locator('#darkModeToggle').click();
      const host = page.locator('#personalHQResultHost');
      await expect(host).toBeVisible();
      await expect(page.locator('#personalAssistantPanel')).toBeHidden();
      await expect(host.locator('textarea')).toHaveCount(0);
      await expect(host.getByRole('button', { name: 'Set up my Vault' })).toBeVisible();
      await expect(host.getByRole('button', { name: 'Maybe later' })).toBeVisible();
      const explore = host.getByRole('link', { name: 'Explore HQ' });
      await expect(explore).toHaveAttribute('href', workspaceRoute + '?mode=details');
      await host.locator('summary').click();
      await expect(host.locator('#personalAssistantHQReceipt')).toBeVisible();
      expect(await host.evaluate(n => n.scrollWidth <= n.clientWidth + 1)).toBe(true);
      await page.addScriptTag({ url: 'https://cdn.jsdelivr.net/npm/axe-core@4.10.3/axe.min.js' });
      expect(
        await page.evaluate(async () =>
          (
            await (window as any).axe.run('#personalHQResultHost', {
              runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa'] }
            })
          ).violations.map((v: any) => v.id)
        )
      ).toEqual([]);
      await explore.press('Enter');
      await page.waitForURL(url => url.pathname === workspaceRoute);
      await expect(page.locator('[data-hq-office]')).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem('ori.hq.firstAction.v1'))).toBeNull();
    });
  }
