import { expect, test } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';

// Use a disposable demo server: the name-only creator opens a real workspace
// that supports manual work without first filling the Manager role.
for (const motion of ['no-preference', 'reduce'] as const) {
  test(`empty workspace map invites a hire without opening setup (${motion})`, async ({ page }) => {
    await installLocalCdn(page);
    await page.route('**/api/onboarding/status', route =>
      route.fulfill({ json: { needs_onboarding: false, completed: true, skipped: true } })
    );
    await page.emulateMedia({ reducedMotion: motion });
    await page.addInitScript(() => localStorage.setItem('oriWorkspaceCommandViewMode', 'map'));
    await page.goto('/?create=1');
    const creator = page.locator('#nameWorkspaceModal');
    await creator.getByLabel('Name', { exact: true }).fill(`Map hire ${motion} ${Date.now()}`);
    await creator.getByRole('button', { name: 'Create solo', exact: true }).click();
    await page.waitForURL('**/workspaces/*');
    const id = await page.locator('body').getAttribute('data-workspace-id');
    try {
      await expect(page.locator('.journey-welcome')).toBeVisible();
      await page.locator('[data-cmd-view-mode="map"]').click();
      const roster = page.locator('.ws-cmd-map-empty.is-agent-empty');
      const hire = roster.getByRole('button', { name: 'Hire a manager', exact: true });
      await expect(roster).toHaveText(/No one works here yet\.\s*Hire a manager$/);
      const reveal = () => hire.evaluate(el => el.scrollIntoView({ block: 'center' }));
      await reveal();
      await expect(page.locator('#addAgentModal')).toBeHidden();
      if (motion === 'reduce') {
        await expect(hire).toHaveCSS('animation-name', 'none');
        const borderMatchesAccent = await hire.evaluate(button => {
          const style = getComputedStyle(button);
          const probe = document.createElement('span');
          probe.style.color = 'var(--ws-faction)';
          button.appendChild(probe);
          const matches = style.borderColor === getComputedStyle(probe).color;
          probe.remove();
          return matches;
        });
        expect(borderMatchesAccent).toBe(true);
      } else {
        await expect(hire).toHaveCSS('animation-name', 'ws-hire-cue');
        await expect(hire).toHaveCSS('animation-duration', '1.5s');
        await expect(hire).toHaveCSS('animation-iteration-count', '2');
        await expect.poll(() => hire.evaluate(el => el.getAnimations().length)).toBe(0);
        await page.reload();
        await reveal();
        await expect(hire).toHaveCSS('animation-name', 'none');
      }
      await hire.click();
      await expect(page.locator('#addAgentModal')).toBeVisible();
    } finally {
      if (id) await page.request.delete(`/api/workspaces/${id}?confirm=true`);
    }
  });
}
