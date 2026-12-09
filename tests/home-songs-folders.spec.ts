import { expect, test, type Page } from '@playwright/test';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { openSongsList } from './helpers/music-home-songs';

// The folders on this Mac follow the Songs list's groups
// (tasks/tasks-home-songs-folders.md): the picture, a press with a folder
// unticked, the list after it with no Rescan, Undo all, and the picture at a
// narrow width and by keyboard only:
//   ./scripts/reaper-demo.sh serve --music-source <music checkout> --music-ref v0.11.0 \
//     --reaper-source <reaper> --sandbox "$TMPDIR/ori-demo.folders" --port 8938
//   ./scripts/home-songs-folders-demo.sh seed http://127.0.0.1:8938 "$TMPDIR/ori-demo.folders"
//   ./scripts/e2e.sh --port 8938 --env ORI_HOME_SONGS_FOLDERS_SANDBOX="$TMPDIR/ori-demo.folders" \
//     tests/home-songs-folders.spec.ts
// Model-free, and no manager is hired. The move is undone at the end, so the
// sandbox can run the spec again. Screenshots go to the feature's evidence folder.

const sandbox = process.env.ORI_HOME_SONGS_FOLDERS_SANDBOX || '';
const evidence = 'tasks/evidence-home-songs-folders/spec';
const home = '/workspaces/music-production-home';
const folder = join(sandbox, 'home-songs-folders-fixture', 'Music Projects');
test.skip(!sandbox, 'Requires the seeded folders demo (scripts/home-songs-folders-demo.sh)');
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled', fullPage });
const view = (page: Page) => page.locator('#projectLibraryFolders');
const dest = (page: Page, name: string) =>
  view(page)
    .locator('.folders-dest')
    .filter({ hasText: new RegExp(`^${name} · `) });
const onDisk = () => readdirSync(folder).sort();
const LOOSE_2023 = [
  'Dust Motes',
  'Interlude Part 1',
  'Interlude Part 2',
  'Night Drive v2',
  'Old Radio'
];

async function openSongs(page: Page, grouping = 'year') {
  await page.goto(home);
  await openSongsList(page);
  await expect(page.locator('#projectLibraryRows > tr').first()).toBeVisible();
  await page.locator('#projectLibraryGroup').selectOption(grouping);
  await expect(page.locator('#projectLibraryFoldersLine')).toBeVisible();
}

async function openPicture(page: Page) {
  await page.locator('#projectLibraryFoldersStart').click();
  await expect(
    view(page).getByRole('heading', { name: 'Make the folders in Music Projects match' })
  ).toBeVisible();
}

test('the picture, a press with 2023 unticked, the list after it and Undo all', async ({
  page
}) => {
  test.setTimeout(120_000);
  const before = onDisk();
  expect(before).toEqual(expect.arrayContaining(['Albums', 'Clients', ...LOOSE_2023]));
  expect(before).toHaveLength(21);
  await openSongs(page);
  await expect(page.locator('#projectLibraryFoldersLineText')).toHaveText(
    'The folders on this Mac can follow these groups. Nothing moves until you say so.'
  );
  await shot(page, '01-foot-line');
  await openPicture(page);
  await expect(page.locator('#projectLibraryContent')).toBeHidden();
  await expect(dest(page, '2025')).toContainText('2025 · new folder · 4 songs move in');
  await expect(dest(page, '2024')).toContainText('2024 · new folder · 4 songs move in');
  await expect(dest(page, '2023')).toContainText('2023 · new folder · 5 songs move in');
  await expect(dest(page, 'Older versions')).toContainText(
    'Older versions · new folder · 6 older versions move in'
  );
  await expect(view(page).getByText('Albums · stays as it is')).toBeVisible();
  await expect(
    view(page).getByText(/^Drawn from the scan of .+\. Nothing has moved\.$/)
  ).toBeVisible();
  await expect(
    view(page).getByText(/^Close “Loose Idea”.* first, or it may be saved back to the old place\.$/)
  ).toBeVisible();
  await expect(view(page).getByRole('button', { name: 'Move 19 folders' })).toBeEnabled();
  await shot(page, '02-picture', true);
  expect(onDisk()).toEqual(before);

  await dest(page, '2023').getByRole('checkbox').uncheck();
  await expect(dest(page, '2023')).toContainText('2023 · not made · 5 songs stay where they are');
  await expect(view(page).locator('.folders-plan')).toHaveText(
    '4 folders go into 2025, 4 into 2024 and 6 into Older versions.'
  );
  await view(page).getByRole('button', { name: 'Move 14 folders' }).click();
  await expect(view(page).locator('.folders-receipt-line')).toContainText('14 folders moved', {
    timeout: 60_000
  });
  await expect(view(page).getByRole('button', { name: 'Undo all' })).toBeVisible();
  await shot(page, '03-receipt');
  expect(onDisk()).toEqual(
    ['2024', '2025', 'Albums', 'Clients', ...LOOSE_2023, 'Older versions'].sort()
  );
  expect(existsSync(join(folder, '2025', 'Loose Idea'))).toBe(true);
  expect(existsSync(join(folder, 'Older versions', 'Glass Hours v1'))).toBe(true);

  // Back to the list, with no Rescan: the same 34 songs, the year folders as
  // headings, no older version listed and no review waiting.
  await view(page).getByRole('button', { name: 'Back to the list' }).click();
  await expect(page.locator('#projectLibraryContent')).toBeVisible();
  await expect(page.locator('[data-songs-count]')).toHaveText(/34/);
  await page.locator('#projectLibraryGroup').selectOption('folder');
  const headings = page.locator('.project-library-heading');
  await expect(headings.filter({ hasText: /^2024\b/ })).toBeVisible();
  await expect(headings.filter({ hasText: /^2025\b/ })).toBeVisible();
  await expect(headings.filter({ hasText: /Not in a folder/ })).toContainText('5');
  await expect(page.locator('#projectLibraryReadingLineText')).not.toHaveText(/review/i);
  await page.locator('#projectLibrarySearch').fill('v1');
  await expect(page.locator('#projectLibraryRows')).not.toContainText('Glass Hours v1');
  await page.locator('#projectLibrarySearch').fill('');
  await shot(page, '04-list-after', true);

  // Files offers the same Undo, also after a reload.
  await page.goto(`${home}?mode=files`);
  const undo = page.getByRole('button', { name: /^Undo/ }).first();
  await expect(undo).toBeVisible({ timeout: 20_000 });
  await undo.click();
  await expect.poll(onDisk, { timeout: 60_000 }).toEqual(before);
  await shot(page, '05-files-undo');
});

test('the picture at a narrow width and by keyboard only', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSongs(page);
  await page.locator('#projectLibraryFoldersStart').focus();
  await page.keyboard.press('Enter');
  await expect(view(page).getByRole('heading', { name: /^Make the folders in/ })).toBeVisible();
  const columns = view(page).locator('.folders-column');
  const [now, after] = [await columns.nth(0).boundingBox(), await columns.nth(1).boundingBox()];
  expect(now && after && after.y > now.y).toBeTruthy(); // one column
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true
  );
  // Tab to the first tick and untick it with Space: focus stays on it.
  const first = dest(page, '2025').getByRole('checkbox');
  for (let i = 0; i < 40 && !(await first.evaluate(el => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Space');
  await expect(first).not.toBeChecked();
  await expect(first).toBeFocused();
  await expect(view(page).getByRole('button', { name: 'Move 15 folders' })).toBeVisible();
  await shot(page, '06-narrow-keyboard', true);
  await view(page).getByRole('button', { name: 'Leave the folders alone' }).click();
  await expect(page.locator('#projectLibraryContent')).toBeVisible();
  await expect(page.locator('#projectLibraryGroup')).toHaveValue('year');
});
