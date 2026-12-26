import { expect, test, type Page } from '@playwright/test';
import { installLocalCdn } from './helpers/offline-cdn';
import {
  client,
  findBase,
  rememberScan,
  sandboxHome,
  seedMusicBase
} from './helpers/music-shortlist-base';

// Opt-in: one disposable demo server with the Music and REAPER plugins staged,
//   ./scripts/reaper-demo.sh serve --music-source DIR --reaper-source DIR \
//     --sandbox "$TMPDIR/ori-demo.shortlist" --port 8941
// then ORI_SHORTLIST_SANDBOX=<that folder> BASE_URL=http://localhost:8941.
// The parts run in order on the same server.
const sandbox = process.env.ORI_SHORTLIST_SANDBOX;
const shots = process.env.ORI_SHORTLIST_SHOTS || 'test-results/music-base-shortlist';
test.skip(!sandbox, 'Requires an isolated Music demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 90_000 });

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const add = async (page: Page, item: RegExp) => {
  await page.locator('.music-add > summary').click();
  await button(page, item).click();
};
const library = (page: Page) => page.getByRole('region', { name: 'Song library' });
const workspaces = (page: Page) =>
  page.getByRole('region', { name: 'Linked workspaces', exact: true });
const links = (page: Page) => page.locator('dialog.music-links[open]');
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `${shots}/${name}.png`, animations: 'disabled', fullPage: true });
const noSideScroll = async (page: Page) =>
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);

let errors: string[] = [];
test.beforeEach(async ({ page, request }) => {
  await sandboxHome(request, sandbox!);
  await installLocalCdn(page);
  page.setDefaultTimeout(12_000);
  errors = [];
  page.on('pageerror', e => errors.push(e.message));
});
test.afterEach(() => expect(errors).toEqual([]));

test('an owner links folders now and later, with no project workspace', async ({
  page,
  request
}) => {
  const base = await seedMusicBase(request, sandbox!);
  const { get } = client(request);
  const roots = async () =>
    (await get(`/api/workspaces/${base.id}/assistant-program/library/roots`)).roots.filter(
      (r: any) => !r.revoked_at
    );
  await page.goto(`/workspaces/${base.slug}?mode=details`, { waitUntil: 'domcontentloaded' });
  await expect(library(page)).toContainText('No folders linked yet', { timeout: 30_000 });
  await expect(workspaces(page)).toContainText('No workspaces yet');
  await expect(workspaces(page)).toContainText('(0)');
  await shot(page, '01-empty');

  // Escape closes the menu and returns to its button.
  const summary = page.locator('.music-add > summary');
  await summary.click();
  await button(page, /^Link folders\s*List/).focus();
  await page.keyboard.press('Escape');
  await expect(summary).toBeFocused();

  // Cancelling a review links nothing.
  await rememberScan(page, request, base.id);
  await add(page, /^Link folders\s*List/);
  // An uninitialized list is started by its own reviewed press.
  await expect(links(page)).toContainText(/Start an empty song list|Which folders belong/);
  if (await button(page, 'Start song list').isVisible())
    await button(page, 'Start song list').click();
  for (const name of [/^Music/, /^Studio/, /^Sketches/])
    await links(page).getByRole('checkbox', { name }).check();
  await button(page, 'Review 3 folders').click();
  await shot(page, '02-review');
  await page.keyboard.press('Escape');
  await expect(links(page)).toHaveCount(0);
  expect(await roots()).toHaveLength(0);

  await add(page, /^Link folders\s*List/);
  for (const name of [/^Music/, /^Studio/, /^Sketches/])
    await links(page).getByRole('checkbox', { name }).check();
  await button(page, 'Review 3 folders').click();
  await button(page, 'Link & list songs').click();
  await expect(library(page)).toContainText('3 folders linked · 36 songs listed', {
    timeout: 30_000
  });

  // The fourth is linked now and listed later: unlisted is not "no songs".
  await button(page, 'Manage folders').click();
  await button(page, 'Link more folders').click();
  await links(page)
    .getByRole('checkbox', { name: /^Archive/ })
    .check();
  await button(page, 'Review 1 folder').click();
  await links(page)
    .getByRole('checkbox', { name: /List songs now/ })
    .uncheck();
  await button(page, 'Link 1 folder').click();
  await expect(library(page)).toContainText('4 folders linked · 36 songs listed');
  await expect(library(page)).toContainText('1 folder is not listed yet');
  await shot(page, '03-three-listed');
  await button(page, 'Manage folders').click();
  await links(page)
    .locator('.music-link-row')
    .filter({ hasText: 'Not listed yet' })
    .getByRole('button', { name: 'List songs' })
    .click();
  await button(page, 'List songs').click();
  await expect(library(page)).toContainText('4 folders linked · 48 songs listed', {
    timeout: 30_000
  });
  await expect(library(page)).not.toContainText('not listed yet');
  await expect(button(page, /^All 48 songs/)).toBeVisible();
  await expect(workspaces(page)).toContainText('No workspaces yet');
  await shot(page, '04-all-listed');
  await page.setViewportSize({ width: 390, height: 844 });
  await noSideScroll(page);
  await shot(page, '05-narrow');
  expect((await findBase(request)).id).toBe(base.id);
});
