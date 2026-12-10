// Run against a fresh scripts/base-learn-demo.sh sandbox with seven fillable songs.
import { test, expect } from '@playwright/test';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { showSongsPage, songsPage } from './helpers/music-home-songs';

const sandbox = process.env.ORI_SONG_FILL_SANDBOX;
test.skip(!sandbox, 'requires a disposable Base learn demo');

test('only a separately requested fill earns credit after song details are restored', async ({
  page,
  request
}) => {
  test.setTimeout(180_000);
  const root = realpathSync(sandbox!);
  expect(relative(realpathSync(tmpdir()), root)).toMatch(/^ori-base-learn\.[^/]+$/);
  const evidence = 'tasks/evidence-1031-song-fill-status';
  await installLocalCdn(page);
  const home = '/workspaces/ori-music-demo';
  await page.goto(home);
  const id = await page.locator('body').getAttribute('data-workspace-id');
  const library = `/api/workspaces/${id}/assistant-program/library`;
  const roots = await (await request.get(library + '/roots')).json();
  expect(roots.roots.map((r: { path: string }) => realpathSync(r.path))).toEqual([
    join(root, 'fixture', 'Ori Music Demo')
  ]);
  const summary = async () => (await request.get(library + '/summary')).json();
  expect((await summary()).fill_offer?.rows).toBe(7);
  const settings = home + '/assistant';
  await page.goto(settings);
  const line = page.locator('#projectLibraryFactsReadText');
  const learn = page.locator('#projectLibraryFactsReadRetry');
  const credit = '7 songs filled in · filled in by REAPER Assistant.';
  await learn.click();
  await page.locator('#projectLibraryLearnAllow').click();
  await expect(line).toHaveText(credit, { timeout: 60_000 });
  const first = (await summary()).fill.request.id;
  await line.screenshot({ path: join(evidence, 'first-fill.png') });

  const toggle = page.locator('#projectLibrarySongDetailsSwitch');
  await page.locator('#projectLibraryManagement > summary').click();
  await toggle.uncheck();
  await expect(page.locator('#projectLibraryFactsRead')).toBeHidden();
  expect((await summary()).fill).toBeUndefined();
  await page.locator('#projectLibrarySongDetails').screenshot({ path: join(evidence, 'off.png') });
  await toggle.click();
  await page.locator('#projectLibrarySongDetailsAllow').click();
  const waiting = '7 songs are not filled in yet.';
  await expect(line).toHaveText(waiting);
  expect((await summary()).fill).toEqual({ unfilled: 7 });
  await line.screenshot({ path: join(evidence, 'waiting.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await expect(line).toHaveText(waiting);
  await line.screenshot({ path: join(evidence, 'waiting-narrow-dark.png') });
  await page.setViewportSize({ width: 1280, height: 720 });

  await page.goto(home + '?mode=map');
  const card = page.locator('#musicHomeMapFolder');
  await expect(card.locator('[data-folder-fill-text]')).toHaveText(waiting);
  await expect(card.locator('[data-folder-fill-ranges]')).toBeHidden();
  await card.screenshot({ path: join(evidence, 'map-waiting.png') });
  await card.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(card).toBeHidden();
  await expect(page.getByText('Demo Manager', { exact: true }).first()).toBeAttached();
  await expect(page.locator('.commander-balloon-line:visible')).not.toContainText('filled in');
  await expect(page.locator('.base-learning-cue')).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'lead-quiet.png') });
  await showSongsPage(page);
  const songs = songsPage(page).locator('body');
  await expect(songs.getByRole('button', { name: 'Learn them' })).toBeVisible();
  await expect(songs).toContainText('Tempo, length and tracks are not filled in for 7 songs yet.');
  await expect(songs).not.toContainText('7 songs filled in');
  await songs.screenshot({ path: join(evidence, 'songs-waiting.png') });

  await page.goto(settings);
  await expect(line).toHaveText(waiting);
  await learn.click();
  await expect(line).toHaveText(credit, { timeout: 60_000 });
  expect((await summary()).fill.request.id).not.toBe(first);
  await line.screenshot({ path: join(evidence, 'new-fill.png') });
});
