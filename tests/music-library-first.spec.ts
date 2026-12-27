import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { changedFiles, client, rememberScan, seedMusicBase } from './helpers/music-shortlist-base';

const sandbox = process.env.ORI_MUSIC_LIBRARY_SANDBOX;
const shots = process.env.ORI_MUSIC_LIBRARY_SHOTS || 'test-results/music-library';
test.skip(!sandbox, 'Requires a fresh isolated demo with Music Project Management enabled');
test('a linked library can be organized before choosing any active songs', async ({
  page,
  request
}) => {
  test.setTimeout(100_000);
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(e.message));
  await installLocalCdn(page);
  const base = await seedMusicBase(request, sandbox!);
  const { get } = client(request);
  const api = `/api/workspaces/${base.id}/assistant-program`;
  const library = async () => (await get(api + '/experience')).experience.library;
  const shot = (name: string) =>
    page.screenshot({ path: `${shots}/${name}.png`, animations: 'disabled', fullPage: true });
  const additional: string[] = [];
  const add = (folder: string, name: string) => {
    const dir = join(base.home, folder, name);
    mkdirSync(dir);
    const project = join(dir, 'project.rpp');
    writeFileSync(project, 'demo project', { flag: 'wx' });
    additional.push(project);
  };
  add('Music', 'Ambient Dawn');
  add('Music', 'Ambient Dawn v2');
  const button = (name: string | RegExp) =>
    page.getByRole('button', { name, exact: typeof name === 'string' });
  const panel = page.getByRole('region', { name: 'Song library' });
  await page.goto(`/workspaces/${base.slug}?mode=details`, { waitUntil: 'domcontentloaded' });
  await expect(panel).toBeVisible({ timeout: 30000 });
  await rememberScan(page, request, base.id);
  await button('Link folders').click();
  const links = page.locator('dialog.music-links[open]');
  await expect(links).toContainText(/Start an empty song list|Which folders belong/);
  if (await button('Start song list').isVisible()) await button('Start song list').click();
  for (const name of [/^Music/, /^Studio/]) await links.getByRole('checkbox', { name }).check();
  await button('Review 2 folders').click();
  await button('Link & list songs').click();
  await expect(panel).toContainText('2 folders linked · 26 songs listed', { timeout: 30000 });
  await expect(button('Review suggested tags')).toHaveCount(0);
  await expect(button('Browse songs')).toBeVisible();
  await expect(button('2 songs with suggested tags')).toBeVisible();
  expect(await library()).toMatchObject({
    active: 0,
    highlights: { suggested: 2, similar: 1, untagged: 26 }
  });
  await panel.getByText(/Possible versions/).click();
  await expect(panel).toContainText('Ambient Dawn v2');
  await shot('01-library');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
    .toBeLessThanOrEqual(1);
  await shot('02-narrow');
  const asks: string[] = [];
  page.on('request', r => {
    if (r.method() === 'POST' && r.url().includes('/tags/round/ask')) asks.push(r.url());
  });
  await button('2 songs with suggested tags').click();
  const rows = page.locator('#projectLibraryRows');
  const filtered = button('Suggested tags (2)');
  await expect(filtered).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.locator('[data-library-entry]')).toHaveCount(2);
  await expect(button('Untagged (26)')).toBeVisible();
  await expect(page.locator('#projectLibraryTagRound')).toBeHidden();
  const firstTitle = button('Inspect Ambient Dawn');
  const accept = button('Accept suggested tags for Ambient Dawn');
  // On a phone the actions wrap within the song and keep a full touch target.
  await expect(accept).toBeVisible();
  expect((await accept.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(
    await rows
      .locator('.library-song-line')
      .evaluateAll(lines => lines.every(line => line.scrollWidth <= line.clientWidth + 1))
  ).toBe(true);
  await shot('03-filtered');
  await page.setViewportSize({ width: 1360, height: 920 });
  await expect
    .poll(async () =>
      rows
        .locator('[data-library-entry]')
        .evaluateAll(
          list => list.filter(el => el.getBoundingClientRect().bottom < window.innerHeight).length
        )
    )
    .toBeGreaterThanOrEqual(2);
  await shot('03-desktop');
  await firstTitle.click();
  await expect(page.locator('#projectLibraryPaneTitle')).toHaveText('Ambient Dawn');
  // The fixed save and app columns used to squeeze the name into a few letters.
  expect((await firstTitle.boundingBox())!.width).toBeGreaterThanOrEqual(150);
  await shot('03-inspector');
  await button('Back to projects').click();
  const undo = page.locator('#projectLibraryBulkUndo');
  await accept.click();
  await expect(button('Untagged (25)')).toBeVisible();
  await expect(button('Suggested tags (1)')).toBeVisible();
  await undo.click();
  await expect(filtered).toBeVisible();
  await button('Edit suggested tags for Ambient Dawn').click();
  const editor = rows.getByRole('textbox', {
    name: 'Tags for Ambient Dawn, separated by commas',
    exact: true
  });
  await expect(editor).toHaveValue('ambient');
  await editor.fill('chill, beat');
  await button('Save tags for Ambient Dawn').click();
  await expect(button('Untagged (25)')).toBeVisible();
  await undo.click();
  await expect(filtered).toBeVisible();
  await button('Dismiss suggested tags for Ambient Dawn').click();
  await expect(button('Suggested tags (1)')).toBeVisible();
  await expect(button('Untagged (26)')).toBeVisible();
  await undo.click();
  await expect(filtered).toBeVisible();
  await page.keyboard.press('Escape');
  await button('Browse songs').click();
  await expect(button('All songs (26)')).toHaveAttribute('aria-pressed', 'true');
  await button('Untagged (26)').click();
  await expect(button('Untagged (26)')).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.locator('[data-library-entry]')).toHaveCount(25);
  await filtered.click();
  await expect(rows.locator('[data-library-entry]')).toHaveCount(2);
  await button('Review in batches').click();
  const round = page.locator('#projectLibraryTagRound');
  await expect(round).toContainText('Ambient Dawn v2');
  await expect(round).toContainText(/ambient/i);
  await shot('03-review');
  await round.getByRole('button', { name: /^Save and show/ }).click();
  await expect(round.getByRole('button', { name: 'Undo' })).toBeVisible();
  expect((await library()).highlights.untagged).toBe(24);
  await round.getByRole('button', { name: 'Undo' }).click();
  await expect(round).toContainText('Ambient Dawn v2');
  expect((await library()).highlights.untagged).toBe(26);
  await round.getByRole('button', { name: /^Save and show/ }).click();
  await expect(round.getByRole('button', { name: 'Undo' })).toBeVisible();
  await button('Stop here').click();
  await page.keyboard.press('Escape');
  await expect(button('Browse songs')).toBeVisible();
  await expect(button('2 songs with suggested tags')).toHaveCount(0);
  expect(asks).toEqual([]);
  await page.setViewportSize({ width: 1360, height: 920 });
  add('Studio', 'Jazz Mixing');
  await button('Check for changes').click();
  await expect(links).toContainText('Check 2 folders for changes?');
  await shot('04-check');
  await button('Cancel').click();
  expect((await library()).listed).toBe(26);
  await button('Check for changes').click();
  await links.getByRole('checkbox', { name: /Keep checking/ }).check();
  await button('Check folders').click();
  await expect(panel).toContainText('27 songs listed', { timeout: 30000 });
  await expect(page.locator('.home-experience-status')).toContainText(
    '1 folder updated · 1 folder unchanged'
  );
  await button('Stop automatic checks').click();
  await panel.getByText('Suggested stages').click();
  await expect(panel).toContainText('Mixing?');
  await shot('05-updated');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(button('1 song with suggested tags')).toBeVisible({ timeout: 30000 });
  await expect(button('Choose active songs')).toBeVisible();
  const overview = await library();
  expect(overview).toMatchObject({
    active: 0,
    listed: 27,
    highlights: { suggested: 1, untagged: 25 }
  });
  await expect(page.getByRole('region', { name: 'Linked workspaces', exact: true })).toContainText(
    'No workspaces yet'
  );
  await button('Choose active songs').click();
  const picker = page.locator('dialog.home-active-songs[open]');
  await picker.getByLabel('Filter loaded songs').fill('Jazz Mixing');
  await picker.getByRole('checkbox', { name: 'Jazz Mixing', exact: true }).check();
  await expect(picker.locator('.active-songs-create input')).not.toBeChecked();
  await button('Review changes').click();
  await button('Save changes').click();
  await expect(button(/^Plan a session/)).toBeVisible();
  await shot('06-focus');
  expect(await library()).toMatchObject({ active: 1, listed: 27, highlights: overview.highlights });
  expect(changedFiles(base.home)).toEqual([]);
  for (const project of additional) expect(readFileSync(project, 'utf8')).toBe('demo project');
  expect(errors).toEqual([]);
});
