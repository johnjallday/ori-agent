import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';

// The Home's Songs dialog (tasks/prd-home-songs-list.md, Part B), against the
// seeded demo:
//   ./scripts/reaper-demo.sh serve --music-source <music 0.8.0> \
//     --reaper-source <reaper> --sandbox "$TMPDIR/ori-demo.songs" --port 8936
//   ./scripts/home-songs-demo.sh http://localhost:8936 "$TMPDIR/ori-demo.songs"
//   ./scripts/e2e.sh --port 8936 --env ORI_HOME_SONGS_SANDBOX="$TMPDIR/ori-demo.songs" \
//     tests/home-songs-dialog.spec.ts
// Model-free. Screenshots go to the feature's evidence folder.

const sandbox = process.env.ORI_HOME_SONGS_SANDBOX || '';
const evidence = 'tasks/evidence-home-songs-list';
const home = '/workspaces/music-production-home';
test.skip(!sandbox, 'Requires the seeded Songs demo (scripts/home-songs-demo.sh)');
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

const songsButton = (page: Page) => page.locator('[data-home-songs]');
const dialogOf = (page: Page) => page.locator('#projectLibraryDialog');
// Settled frames: CSS animations and transitions are finished first.
const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled', fullPage });
// The dialog removes its own request from the address once it has opened (the
// page may still add its view, ?mode=…).
const requestGone = (page: Page) => expect(page).not.toHaveURL(/[?&](panel=songs|song=|tab=)/);

// Writes to the Home's library: arriving and browsing must make none.
function libraryWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && request.url().includes('/assistant-program/library'))
      writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  return writes;
}

test('1.0 the Songs button is on every tab and opens the whole list in a dialog', async ({
  page
}) => {
  const writes = libraryWrites(page);
  await page.goto(home);
  const button = songsButton(page);
  await expect(button).toHaveText(/^\s*Songs\s*8\s*$/);
  for (const tab of ['Overview', 'Map', 'Tickets', 'Files']) {
    await page
      .locator(`[data-cmd-view-mode]`, { hasText: new RegExp(`^${tab}`) })
      .first()
      .click();
    await expect(button).toBeVisible();
    await expect(page.locator('[data-assistant-program-entry]')).toHaveText('Team and settings');
  }
  await shot(page, '1-button-files-tab');
  await button.click();
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectLibraryTitle')).toHaveText(/^\s*Songs\s*8\s*$/);
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(8);
  await expect(dialog.locator('#projectLibrarySearch')).toBeFocused();
  // What moved with the list: views, Collections, filters, selection.
  await expect(dialog.getByRole('group', { name: 'Project views' })).toBeVisible();
  await expect(dialog.locator('#projectLibraryCollections')).toBeVisible();
  await expect(dialog.locator('.project-library-filters > summary')).toHaveText('Filters');
  await shot(page, '1-dialog');
  await dialog.getByRole('checkbox', { name: 'Select Glass Hours' }).check();
  await expect(dialog.locator('#projectLibraryBulk')).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Select Glass Hours' }).uncheck();
  // A row's name opens its pane beside the list, inside the dialog (B10).
  await dialog.getByRole('button', { name: 'Inspect Glass Hours' }).click();
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Glass Hours');
  await expect(dialog.locator('#projectLibraryResults')).toBeVisible();
  await shot(page, '1-pane');
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
  expect(writes).toEqual([]);
});

test('1.0 Team and settings keeps the folder controls under Folders, numbered without a gap', async ({
  page
}) => {
  await page.goto(`${home}/assistant`);
  const folders = page.locator('#projectLibraryPanel');
  await expect(folders.getByRole('heading', { name: 'Folders', exact: true })).toBeVisible();
  await expect(page.locator('#projectLibraryRows')).toHaveCount(0);
  await expect(page.locator('#projectLibrarySearch')).toHaveCount(0);
  await expect(folders.locator('#projectLibraryAdd')).toBeVisible();
  await expect(folders.locator('#projectLibraryRescan')).toBeVisible();
  await expect(folders.locator('#projectLibraryRoots .project-library-root')).toHaveCount(1);
  const numbers = await page
    .locator('.assistant-program-panel:not([hidden]) .assistant-program-panel-index')
    .allTextContents();
  expect(numbers.map(text => text.slice(0, 2))).toEqual(
    numbers.map((_, index) => String(index + 1).padStart(2, '0'))
  );
  expect(numbers).toContain(
    `${String(numbers.findIndex(text => text.endsWith('FOLDERS')) + 1).padStart(2, '0')} / FOLDERS`
  );
  await shot(page, '1-folders', true);
  // The list is one press away, on the Home.
  await folders.getByRole('link', { name: 'Open Songs' }).click();
  await expect(dialogOf(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${home}(\\?|$)`));
  await requestGone(page);
});

test('1.0 a link opens the dialog on its song and tab, and arriving changes nothing', async ({
  page
}) => {
  const writes = libraryWrites(page);
  await page.goto(`${home}?panel=songs&song=glass-hours&tab=files`);
  const dialog = dialogOf(page);
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('#projectLibraryPaneTitle')).toHaveText('Glass Hours');
  await expect(dialog.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true');
  await expect(dialog.locator('#projectLibraryPaneTitle')).toBeFocused();
  await requestGone(page);
  await expect(dialog.locator('#projectLibraryRows input[type=checkbox]:checked')).toHaveCount(0);
  await shot(page, '1-link-song-tab');
  expect(writes).toEqual([]);
});

test('1.0 in a narrow window the dialog fills it and the pane replaces the list, with Back', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(home);
  await songsButton(page).click();
  const dialog = dialogOf(page);
  await expect(dialog.locator('#projectLibraryRows > tr')).toHaveCount(8);
  const box = await dialog.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(388);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await shot(page, '1-narrow-list');
  await dialog.getByRole('button', { name: 'Inspect Glass Hours' }).click();
  await expect(dialog.locator('#projectLibraryResults')).toBeHidden();
  const back = dialog.getByRole('button', { name: 'Back to projects' });
  await expect(back).toBeVisible();
  await shot(page, '1-narrow-pane');
  await back.click();
  await expect(dialog.locator('#projectLibraryResults')).toBeVisible();
});
