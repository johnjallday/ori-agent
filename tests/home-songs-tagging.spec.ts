import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { openSongsList } from './helpers/music-home-songs';

// The Songs dialog's tagging round (tasks/tasks-home-songs-tagging.md): the
// acceptance demo end to end, then a song changed elsewhere before Save, Undo,
// and the round at a narrow width and by keyboard only:
//   ./scripts/reaper-demo.sh serve --music-source <music checkout> --music-ref v0.11.0 \
//     --reaper-source <reaper> --sandbox "$TMPDIR/ori-demo.tagging" --port 8938
//   ./scripts/home-songs-tagging-demo.sh seed http://127.0.0.1:8938 "$TMPDIR/ori-demo.tagging"
//   ./scripts/e2e.sh --port 8938 --env ORI_HOME_SONGS_TAGGING_SANDBOX="$TMPDIR/ori-demo.tagging" \
//     tests/home-songs-tagging.spec.ts
// Model-free, and no manager is hired. The tests write tags, so seed a fresh
// sandbox to run them again. Screenshots go to the feature's evidence folder.

const sandbox = process.env.ORI_HOME_SONGS_TAGGING_SANDBOX || '';
const evidence = 'tasks/evidence-passed-songs-count/spec';
const home = '/workspaces/music-production-home';
const api = '/api/workspaces/songs-home/assistant-program/library';
test.skip(!sandbox, 'Requires the seeded tagging demo (scripts/home-songs-tagging-demo.sh)');
test.describe.configure({ mode: 'serial' });
test.beforeAll(() => mkdirSync(evidence, { recursive: true }));

const shot = (page: Page, name: string, fullPage = false) =>
  page.screenshot({ path: `${evidence}/${name}.png`, animations: 'disabled', fullPage });
const line = (page: Page) => page.locator('#projectLibraryTagsLine');
const round = (page: Page) => page.locator('#projectLibraryTagRound');
const rows = (page: Page) => round(page).locator('.tag-round-row');
const rowOf = (page: Page, name: string) =>
  rows(page).filter({ has: page.locator('.tag-round-name', { hasText: new RegExp(`^${name}$`) }) });
const chip = (scope: Locator, tag: string) =>
  scope.locator('.tag-round-chips .tag-round-chip').filter({ hasText: `#${tag}` });

async function openSongs(page: Page) {
  await page.goto(home);
  await openSongsList(page);
  await expect(page.locator('#projectLibraryRows > tr').first()).toBeVisible();
}

async function headings(page: Page) {
  await page.locator('#projectLibraryGroup').selectOption('tags');
  await expect(page.locator('.project-library-heading').first()).toBeVisible();
  return (await page.locator('.project-library-heading').allInnerTexts()).map(text =>
    text.replace(/\s+/g, ' ').trim()
  );
}

test('the line, a batch from one folder, a tag for all and one for a single song', async ({
  page
}) => {
  await openSongs(page);
  await expect(line(page)).toBeVisible();
  await expect(line(page)).toContainText('20 songs have no tags.');
  await shot(page, '01-line');
  await page.locator('#projectLibraryTagsStart').click();
  await expect(round(page)).toBeVisible();
  await expect(page.locator('#projectLibraryContent')).toBeHidden();
  await expect(round(page).locator('.tag-round-sentence')).toContainText(
    'These 6 songs sit together in Album One'
  );
  await expect(round(page)).toContainText('It does not hear the songs');
  await expect(rows(page)).toHaveCount(6);
  await round(page).getByLabel('Add to all six').fill('ambient');
  await round(page).getByRole('button', { name: 'Add to all' }).click();
  for (const row of await rows(page).all())
    await expect(chip(row, 'ambient')).toHaveAttribute('aria-pressed', 'true');
  const last = rowOf(page, 'Second Wind');
  await chip(last, 'ambient').click();
  await expect(chip(last, 'ambient')).toHaveAttribute('aria-pressed', 'false');
  await last.getByLabel('A new one for Second Wind').fill('interlude');
  await last.getByLabel('A new one for Second Wind').press('Enter');
  await expect(chip(last, 'interlude')).toHaveAttribute('aria-pressed', 'true');
  await expect(round(page).locator('.tag-round-plan')).toHaveText(
    'Save adds #ambient to 5 songs and #interlude to 1.'
  );
  await shot(page, '02-album-one');
  await round(page).getByRole('button', { name: 'Save and show the next eight' }).click();
  await expect(round(page).locator('.tag-round-progress')).toHaveText('6 of 20 done.');
  await expect(round(page).locator('.tag-round-sentence')).toContainText('in Sketches');
  await expect(rows(page)).toHaveCount(8);
  const all = round(page).locator('.tag-round-all');
  await expect(all.getByRole('button', { name: 'ambient for all eight' })).toBeVisible();
  await expect(all.getByRole('button', { name: 'interlude for all eight' })).toBeVisible();
  await shot(page, '03-sketches');
});

test('Skip passes a batch; a tag the name says is suggested; Stop keeps the place', async ({
  page
}) => {
  await openSongs(page);
  await page.locator('#projectLibraryTagsStart').click();
  await expect(rows(page)).toHaveCount(8);
  await round(page).getByRole('button', { name: 'Skip these eight' }).click();
  await expect(rows(page)).toHaveCount(3);
  for (const name of ['ambient sketch 4', 'ambient sketch 5']) {
    const suggested = chip(rowOf(page, name), 'ambient');
    await expect(suggested).toHaveAttribute('aria-pressed', 'true');
    await expect(suggested).toContainText('From the name');
  }
  await expect(chip(rowOf(page, 'old sketch'), 'ambient')).toHaveAttribute('aria-pressed', 'false');
  await expect(round(page).locator('.tag-round-plan')).toContainText('#ambient to 2 songs');
  await shot(page, '04-from-the-name');
  await round(page).getByRole('button', { name: 'Stop here' }).click();
  await expect(round(page)).toBeHidden();
  await expect(line(page)).toContainText('14 songs have no tags.');
  expect(await headings(page)).toEqual(['ambient 5 songs', 'interlude 1 song', 'No tags 14 songs']);
  await shot(page, '05-group-by-tags');
});

test('the line opens the same batch; Save; the songs in no folder come next', async ({ page }) => {
  await openSongs(page);
  await page.locator('#projectLibraryTagsStart').click();
  await expect(rows(page)).toHaveCount(3);
  await expect(chip(rowOf(page, 'ambient sketch 4'), 'ambient')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await round(page).getByRole('button', { name: /^Save/ }).click();
  await expect(round(page).locator('.tag-round-sentence')).toContainText(
    'are in no folder and were last saved in'
  );
  await expect(rows(page)).toHaveCount(3);
  await round(page).getByRole('button', { name: 'Stop here' }).click();
  await expect(line(page)).toContainText('12 songs have no tags.');
  const groups = await headings(page);
  expect(groups[0]).toBe('ambient 7 songs');
});

test('after an Open the line asks for tags; Not now is remembered; a tag is written at once', async ({
  page
}) => {
  await openSongs(page);
  const ask = page.locator('#projectLibraryTagAsk');
  const open = (id: string) => page.locator(`[data-library-row-action="${id}"]`);
  await expect(open('song-017')).toBeVisible();
  await open('song-017').click();
  await expect(page.locator('#projectLibraryStatus')).toContainText(
    'Desktop launches are disabled in this sandbox'
  );
  await expect(ask).toBeVisible();
  await expect(ask).toContainText('Add tags for Voice Memo?');
  // The status line and its question, in view together.
  await page.locator('#projectLibraryStatus').scrollIntoViewIfNeeded();
  await shot(page, '06-question');
  await ask.getByRole('button', { name: 'Not now' }).click();
  await expect(ask).toBeHidden();
  await expect(line(page)).toContainText('12 songs have no tags.');
  await open('song-017').click();
  await expect(page.locator('#projectLibraryStatus')).toContainText(
    'Desktop launches are disabled in this sandbox'
  );
  await expect(ask).toBeHidden();
  await open('song-018').click();
  await expect(ask).toContainText('Add tags for Loose Idea?');
  await ask.getByRole('button', { name: 'Add ambient to Loose Idea' }).click();
  await expect(ask).toBeHidden();
  await expect(page.locator('#projectLibraryStatus')).toContainText(
    'Added #ambient to Loose Idea.'
  );
  await expect(line(page)).toContainText('11 songs have no tags.');
  const loose = page.locator('#projectLibraryRows tr').filter({ hasText: 'Loose Idea' });
  await expect(loose.locator('.project-library-tag')).toContainText('ambient');
});

test('the last fresh song precedes old passes; that was all; again; changed elsewhere; Undo', async ({
  page
}) => {
  await openSongs(page);
  await page.locator('#projectLibraryTagsStart').click();
  await expect(rows(page)).toHaveCount(1);
  await expect(rowOf(page, 'Dust Motes')).toBeVisible();
  // One song has only its own row: no "for all" bar.
  await expect(round(page).locator('.tag-round-all')).toHaveCount(0);
  await round(page).getByRole('button', { name: 'Skip this one' }).click();
  // This sitting still has the ten songs passed in earlier sittings. They
  // come in pass-time order, without showing Dust Motes twice.
  await expect(rows(page)).toHaveCount(8);
  await round(page).getByRole('button', { name: 'Skip these eight' }).click();
  for (const name of ['old sketch', 'Voice Memo']) {
    await expect(rowOf(page, name)).toBeVisible();
    await round(page).getByRole('button', { name: 'Skip this one' }).click();
  }
  const end = round(page).locator('.tag-round-end');
  await expect(end).toContainText('That was all. 11 songs still have no tags');
  await expect(end.getByRole('button', { name: 'Go through them again' })).toBeVisible();
  await shot(page, '07-that-was-all');
  await expect(round(page).locator('.tag-round-progress')).toHaveText('11 of 11 done, 11 skipped.');
  // Go through them again, from the last screen: a song changed elsewhere
  // before Save is named and stays; Undo shows the batch again.
  await round(page).getByRole('button', { name: 'Go through them again' }).click();
  await expect(rowOf(page, 'Dust Motes')).toBeVisible();
  await round(page).getByRole('button', { name: 'Skip this one' }).click();
  await expect(rows(page)).toHaveCount(8);
  await expect(round(page).locator('.tag-round-sentence')).toContainText('in Sketches');
  // Another window tags the first song of the batch.
  const first = (await rows(page).first().locator('.tag-round-name').innerText()).trim();
  const listed = await page.request
    .get(`${api}/tags/round?time_zone=UTC&sitting=new`)
    .then(response => response.json());
  const batch = (listed.data ?? listed).batch.rows;
  const elsewhere = await page.request.post(`${api}/projects/fields/bulk`, {
    data: {
      entries: [{ entry_id: batch[0].id, if_fields_revision: batch[0].fields_revision }],
      patch: { tags: { id: 'tags', add: ['beat'] } },
      idempotency_key: `spec-elsewhere-${Date.now()}`
    }
  });
  expect(elsewhere.ok()).toBeTruthy();
  await round(page).getByLabel('Or a new one for all').fill('demo');
  await round(page).getByRole('button', { name: 'Add to all' }).click();
  await round(page).getByRole('button', { name: 'Save and show the next eight' }).click();
  const result = round(page).locator('.tag-round-result');
  await expect(result).toContainText('Saved: 7 songs tagged.');
  await expect(result).toContainText(`Not saved: ${first} (changed somewhere else).`);
  await shot(page, '08-changed-elsewhere');
  await result.getByRole('button', { name: 'Undo' }).click();
  await expect(result).toContainText('Undone: 7 songs back as they were.');
  await expect(rows(page)).toHaveCount(8);
  await expect(round(page).locator('.tag-round-sentence')).toContainText('in Sketches');
});

test('at a narrow width the round fits and works by keyboard alone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openSongs(page);
  await page.locator('#projectLibraryTagsStart').click();
  await expect(page.locator('#projectLibraryTagRoundTitle')).toBeFocused();
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
  for (const row of await rows(page).all()) {
    const right = await row.evaluate(element => element.getBoundingClientRect().right);
    expect(right).toBeLessThanOrEqual(390);
  }
  // Tab to the field for all, type, Enter; then Tab on to a song's chip and
  // turn it off with Space: focus stays on it.
  const field = round(page).getByRole('textbox', { name: 'Or a new one for all' });
  for (let i = 0; i < 30 && !(await field.evaluate(el => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(field).toBeFocused();
  await page.keyboard.type('keys');
  await page.keyboard.press('Enter');
  const target = chip(rows(page).first(), 'keys');
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  for (let i = 0; i < 60 && !(await target.evaluate(el => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  await page.keyboard.press('Space');
  await expect(target).toHaveAttribute('aria-pressed', 'false');
  await expect(target).toBeFocused();
  await expect(rows(page).first().locator('.tag-round-will')).toHaveText(
    /^(No tags: Save passes it|Gets #.+)$/
  );
  await shot(page, '09-narrow-keyboard', true);
  await round(page).getByRole('button', { name: 'Stop here' }).click();
  await expect(round(page)).toBeHidden();
});

test('six untagged songs: mixed save, skip, reopen oldest passes and count across profiles', async ({
  page,
  browser,
  baseURL
}) => {
  // Arrange the existing disposable Home, via owner writes, with four fresh
  // songs in Album One and two in Sketches. No browser storage or mock data.
  const listed = await page.request
    .get(`${api}/projects?folder_sections=1&page_size=50`)
    .then(r => r.json());
  const fresh = [
    'Harbor Lights',
    'Glass Hours',
    'Paper Moons',
    'Low Tide',
    'sketch 1',
    'beat idea'
  ];
  const entries = listed.rows.map((row: { id: string; name: string; fields_revision: number }) => ({
    entry_id: row.id,
    if_fields_revision: row.fields_revision,
    tags: { id: 'tags', set: fresh.includes(row.name) ? [] : ['demo'] },
    pass: false
  }));
  expect(entries).toHaveLength(20);
  const setup = await page.request.post(`${api}/projects/fields/bulk`, {
    data: { entries, idempotency_key: `six-${Date.now()}` }
  });
  expect((await setup.json()).updated).toHaveLength(20);
  await openSongs(page);
  await expect(line(page)).toContainText('6 songs have no tags.');
  await shot(page, '10-six-fresh');
  await page.locator('#projectLibraryTagsStart').click();
  await expect(rows(page)).toHaveCount(4);
  await expect(line(page)).toBeHidden();
  for (const name of fresh.slice(0, 2)) await chip(rowOf(page, name), 'demo').click();
  await round(page).getByRole('button', { name: /^Save/ }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(round(page).locator('.tag-round-progress')).toHaveText('4 of 6 done, 2 skipped.');
  await round(page).getByRole('button', { name: 'Skip these two' }).click();
  await expect(round(page)).toContainText('4 songs still have no tags');
  await shot(page, '11-four-still-untagged');
  await round(page).getByRole('button', { name: 'Back to the list' }).click();
  await expect(line(page)).toContainText('4 songs have no tags.');
  await page.locator('#projectLibraryTagsStart').click();
  await expect(rows(page).locator('.tag-round-name')).toHaveText(fresh.slice(2, 4));
  await shot(page, '12-oldest-passes');
  await chip(rowOf(page, 'Paper Moons'), 'demo').click();
  await round(page).getByRole('button', { name: /^Save/ }).click();
  await expect(round(page).locator('.tag-round-progress')).toHaveText('2 of 4 done, 1 skipped.');
  await round(page).getByRole('button', { name: 'Stop here' }).click();
  await expect(line(page)).toContainText('3 songs have no tags.');
  await openSongs(page); // reload
  await expect(line(page)).toContainText('3 songs have no tags.');
  const other = await browser.newContext({ baseURL, colorScheme: 'dark' });
  try {
    const freshPage = await other.newPage();
    await openSongs(freshPage);
    await expect(line(freshPage)).toContainText('3 songs have no tags.');
    await shot(freshPage, '13-second-profile');
    await freshPage.getByRole('button', { name: 'Inspect Low Tide' }).click();
    await freshPage.getByRole('button', { name: 'Add demo to tags' }).click();
    await expect(freshPage.locator('#projectLibraryTagsLineText')).toHaveText(
      '2 songs have no tags.'
    );
    await openSongs(freshPage);
    await freshPage.locator('#projectLibraryTagsStart').click();
    await expect(rows(freshPage)).toHaveCount(2);
    await round(freshPage).getByRole('button', { name: 'demo for all two' }).click();
    await round(freshPage).getByRole('button', { name: 'Save', exact: true }).click();
    await expect(round(freshPage)).toContainText('every song has tags now');
    await round(freshPage).getByRole('button', { name: 'Back to the list' }).click();
    await expect(line(freshPage)).toBeHidden();
  } finally {
    await other.close();
  }
});
