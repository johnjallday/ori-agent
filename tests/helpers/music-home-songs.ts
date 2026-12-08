import { expect, type FrameLocator, type Locator, type Page } from '@playwright/test';

// A Music Production Home's way into Ori's song list from its bar.
//
// Until music-project-management 0.10.0 that was Ori's own Songs button. From
// 0.10.0 the package brings its own Songs page, a tab on the Home, and Ori
// leaves its button off that Home's bar: the tab is the Home's one Songs
// entry, and the page's Manage songs button asks Ori to show Ori's list.
// Ori marks such a Home on its page (data-project-list-entry), so these
// helpers take whichever way the Home has, as a person would.

const PLUGIN = 'music-project-management';

/** Ori's own Songs button: only on a Home with no page standing in for it. */
export const songsButton = (page: Page): Locator => page.locator('[data-home-songs]');

/** The package's Songs tab on the Home's bar. */
export const songsTab = (page: Page): Locator =>
  page.locator(`[data-cmd-view-mode="plugin:${PLUGIN}"]`);

/** The package's page, inside the sandboxed frame Ori shows it in. */
export const songsPage = (page: Page): FrameLocator =>
  page.frameLocator('[data-cmd-plugin-dashboard-host] iframe');

/** Ori's song list. */
export const songsList = (page: Page): Locator => page.locator('#projectLibraryDialog');

/** Whether a package's page stands in for Ori's Songs button on this Home. */
export async function hasSongsPage(page: Page): Promise<boolean> {
  return (await page.locator('body').getAttribute('data-project-list-entry')) === '1';
}

/**
 * Shows the package's Songs page. Its tab is on the bar while it fits; in a
 * narrow window Ori moves a package's tabs under More. The bar is measured and
 * redrawn after the page loads, so the press is tried again until it holds.
 */
export async function showSongsPage(page: Page): Promise<void> {
  const tab = songsTab(page);
  const brief = { timeout: 2_000 };
  await expect(async () => {
    if ((await tab.getAttribute('aria-pressed', brief)) === 'true') return;
    if (await tab.isVisible()) {
      await tab.click(brief);
    } else {
      await page.locator('[data-cmd-plugin-more]').click(brief);
      await page.locator(`[data-cmd-plugin-more-item="plugin:${PLUGIN}"]`).click(brief);
    }
    await expect(tab).toHaveAttribute('aria-pressed', 'true', brief);
  }).toPass();
}

/** Opens Ori's song list from the Home's bar and returns it. */
export async function openSongsList(page: Page): Promise<Locator> {
  if (await hasSongsPage(page)) {
    await showSongsPage(page);
    await songsPage(page).getByRole('button', { name: 'Manage songs', exact: true }).click();
  } else {
    await songsButton(page).click();
  }
  const list = songsList(page);
  await expect(list).toBeVisible();
  return list;
}
