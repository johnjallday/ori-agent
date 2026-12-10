import { expect, test, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { openSongsList } from './helpers/music-home-songs';

// The review of how the songs are organised (tasks/tasks-home-songs-habits.md),
// against a demo seeded with the scripted suggestion, at a narrow width and by
// keyboard only:
//   ./scripts/reaper-demo.sh serve --music-source <music checkout> --music-ref v0.11.0 \
//     --reaper-source <reaper> --sandbox "$TMPDIR/ori-demo.habits" --port 8940
//   ./scripts/home-songs-habits-demo.sh seed http://127.0.0.1:8940 "$TMPDIR/ori-demo.habits" --suggest
//   ./scripts/e2e.sh --port 8940 --env ORI_HOME_SONGS_HABITS_SANDBOX="$TMPDIR/ori-demo.habits" \
//     tests/home-songs-habits.spec.ts
// Model-free. The last test saves the review, so seed a fresh sandbox to run
// it again. Screenshots go to the feature's evidence folder.

const sandbox = process.env.ORI_HOME_SONGS_HABITS_SANDBOX || '';
const evidence = 'tasks/evidence-home-songs-habits/spec';
const home = '/workspaces/music-production-home';
const team = `${home}/assistant#projectLibraryReading`;
test.skip(
  !sandbox,
  'Requires the seeded habits demo (scripts/home-songs-habits-demo.sh --suggest)'
);
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled', fullPage });
const review = (page: Page) => page.locator('#projectLibraryReading .reading-review');

test('the Songs list says a review waits and opens it on Team and settings', async ({ page }) => {
  await page.goto(home);
  await openSongsList(page);
  const line = page.locator('#projectLibraryReadingLine');
  await expect(line).toBeVisible();
  await expect(line).toContainText('A review of how your songs are organised is waiting.');
  const open = page.locator('#projectLibraryReadingOpen');
  await expect(open).toHaveAttribute('href', /\/assistant#projectLibraryReading$/);
  await shot(page, '1-songs-line');
  await open.click();
  await expect(page.locator('#projectLibraryReadingTitle')).toBeFocused();
  await expect(page.locator('#projectLibraryReadingTitle')).toHaveText(
    'How your songs are organised'
  );
});

test('at a narrow width the review fits the window and says every fact in words', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(team);
  await expect(review(page)).toBeVisible();
  await expect(review(page).locator('.reading-review-picture')).toHaveCount(4);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
  // The drawings are hidden from a screen reader; the words say the same.
  await expect(review(page).locator('.reading-review-tiles').first()).toHaveAttribute(
    'aria-hidden',
    'true'
  );
  const words = review(page).locator('.reading-review-words');
  await expect(words.first()).toBeVisible();
  await expect(words.first()).toContainText('Blue Hour: 5 songs');
  await expect(review(page)).toContainText('Afterwards the list will show 34 songs (now 40).');
  await expect(review(page).locator('.reading-review-pair')).toHaveCount(6);
  for (const box of await review(page).locator('.reading-review-picture').all()) {
    const width = await box.evaluate(element => element.getBoundingClientRect().right);
    expect(width).toBeLessThanOrEqual(390);
  }
  await shot(page, '2-narrow-review', true);
});

test('by keyboard only the owner unticks a picture, turns a pair round and saves', async ({
  page
}) => {
  await page.goto(team);
  await expect(page.locator('#projectLibraryReadingTitle')).toBeFocused();
  const after = review(page).locator('.reading-review-after');
  await expect(after).toHaveText('Afterwards the list will show 34 songs (now 40).');
  // Tab to the Older versions tick and untick it: every pair stays.
  const pairsTick = review(page).locator('[data-reading-picture="pairs"]');
  for (let i = 0; i < 40 && !(await pairsTick.evaluate(el => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(pairsTick).toBeFocused();
  await page.keyboard.press('Space');
  await expect(after).toHaveText('Afterwards the list still shows 40 songs.');
  await page.keyboard.press('Space');
  await expect(after).toHaveText('Afterwards the list will show 34 songs (now 40).');
  // The first pair's buttons come next.
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveText('The other way round');
  await page.keyboard.press('Enter');
  const first = review(page).locator('.reading-review-pair').first();
  await expect(first.locator('.reading-review-pair-leaves')).toContainText('Glass Hours');
  await expect(page.locator(':focus')).toHaveText('The other way round');
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveText('Keep both');
  await page.keyboard.press('Enter');
  await expect(after).toHaveText('Afterwards the list will show 35 songs (now 40).');
  await shot(page, '3-keyboard-choices');
  // On to Save, by Tab alone.
  const save = review(page).getByRole('button', { name: 'Save these as rules' });
  for (let i = 0; i < 120 && !(await save.evaluate(el => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(save).toBeFocused();
  await page.keyboard.press('Enter');
  const notice = page.locator('#projectLibraryReading .reading-review-done');
  await expect(notice).toContainText('5 older versions left out');
  await expect(notice).toContainText('1 pair kept whole');
  await expect(notice).toContainText('This Base now has 4 of its 20 rules.');
  await expect(review(page)).toHaveCount(0);
  await shot(page, '3-saved');
  const summary = await page.request
    .get('/api/workspaces/songs-home/assistant-program/library/summary')
    .then(response => response.json());
  expect((summary.data ?? summary).kept).toBe(35);
  // Every song is read: the Songs list has no line.
  await page.goto(home);
  await openSongsList(page);
  await expect(page.locator('#projectLibraryRows > tr').first()).toBeVisible();
  await expect(page.locator('#projectLibraryReadingLine')).toBeHidden();
});
