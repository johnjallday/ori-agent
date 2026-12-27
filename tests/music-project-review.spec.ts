import { expect, test, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  client,
  findBase,
  rememberScan,
  sandboxHome,
  seedMusicBase
} from './helpers/music-shortlist-base';

// Opt in on an isolated server with the reviewed Music and REAPER releases.
// Reuse the same sandbox for the sequential checkpoints.
const sandbox = process.env.ORI_PROJECT_SANDBOX;
test.skip(!sandbox, 'Disposable Music demo only');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120_000 });
const sheet = (page: Page) => page.locator('dialog.music-project[open]');
const press = (page: Page, name: string) =>
  sheet(page).getByRole('button', { name, exact: true }).click();
const shot = (page: Page, name: string) =>
  page.screenshot({
    path: `${process.env.ORI_PROJECT_SHOTS || 'test-results/music-review'}/${name}.png`,
    animations: 'disabled'
  });
const overview = async (page: Page, slug: string) => {
  await page.goto('/workspaces/' + slug + '?mode=details', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.music-base-shortlist')).toBeVisible({ timeout: 30000 });
};
const choose = (page: Page) =>
  page.locator('.music-base-shortlist').getByRole('button', { name: 'Choose a project' }).click();
test.beforeEach(async ({ page, request }) => {
  await sandboxHome(request, sandbox!);
  await installLocalCdn(page);
  page.setDefaultTimeout(12000);
});

test('prepare a disposable shortlist', async ({ page, request }) => {
  const base = await seedMusicBase(request, sandbox!);
  writeFileSync(join(base.home, 'Music', 'Music 02', 'Earlier.rpp'), 'earlier');
  await overview(page, base.slug);
  await choose(page);
  await press(page, 'Start from scratch');
  await expect(sheet(page)).toContainText('no linked folder');
  await shot(page, '01-scratch');
  await press(page, 'Cancel');
  await rememberScan(page, request, base.id);
  await page.locator('.music-add > summary').click();
  await page.getByRole('button', { name: /^Link folders\s*List/ }).click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  if (await page.getByRole('button', { name: 'Start song list' }).isVisible())
    await page.getByRole('button', { name: 'Start song list' }).click();
  await links.getByRole('checkbox', { name: /^Music/ }).check();
  await links.getByRole('button', { name: 'Review 1 folder' }).click();
  await links.getByRole('button', { name: 'Link & list songs' }).click();
  await expect(page.locator('.music-base-library')).toContainText('12 songs listed', {
    timeout: 30000
  });
  const { get, post } = client(request);
  const api = '/api/workspaces/' + base.id + '/assistant-program';
  const rows = (await get(api + '/library/projects?view=current&folder_sections=1&sort=name')).rows;
  for (const row of rows.slice(0, 3))
    await post(api + '/library/projects/' + row.id + '/star', { starred: true });
  await post(api + '/collected', {
    id: randomUUID(),
    kind: 'idea',
    title: 'Night bus',
    text: 'Try a quiet opening',
    entry_id: rows[0].id
  });
  await post(api + '/collected', {
    id: randomUUID(),
    kind: 'reference',
    title: 'Drum sound',
    address: 'https://example.com/withheld',
    text: 'Private link'
  });
});

test('review one exact file, go back and cancel without a grant', async ({ page, request }) => {
  const base = await findBase(request);
  await overview(page, base.slug);
  const summary = page.locator('.music-add > summary');
  await summary.click();
  await page.getByRole('button', { name: /^Choose a project\s*Review/ }).click();
  await sheet(page)
    .getByRole('button', { name: /^Music 02/ })
    .click();
  await expect(sheet(page).getByLabel('Project file')).toHaveValue('');
  await sheet(page).getByLabel('Project file').selectOption('Earlier.rpp');
  await expect(sheet(page).getByRole('button', { name: 'Review choices' })).toBeDisabled();
  await sheet(page)
    .getByLabel(/Allow project folder/)
    .check();
  await sheet(page).getByLabel(/Goal/).fill('Finish the bridge');
  await sheet(page)
    .getByLabel(/Night bus/)
    .check();
  await shot(page, '02-review');
  await press(page, 'Review choices');
  await expect(sheet(page)).toContainText('Earlier.rpp');
  await expect(sheet(page)).not.toContainText('Drum sound');
  await press(page, 'Back');
  await expect(sheet(page).getByLabel(/Goal/)).toHaveValue('Finish the bridge');
  await page.keyboard.press('Escape');
  await expect(summary).toBeFocused();
  await expect(page.getByRole('region', { name: 'Linked workspaces', exact: true })).toContainText(
    'No workspaces yet'
  );
  await page.getByRole('button', { name: /^All 12 songs/ }).click();
  await page.getByRole('button', { name: 'Review workspace for Music 01', exact: true }).click();
  await expect(sheet(page)).toContainText('Music 01.rpp');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sheet(page).getByRole('button', { name: 'Cancel' })).toBeVisible();
  expect(await sheet(page).evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, '03-song-list-narrow');
  await press(page, 'Cancel');
});
