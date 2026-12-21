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
  // The Overview's words everywhere (music-base-active-songs).
  const credit = 'Details read for 7 songs · read by REAPER Assistant.';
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
  const waiting = 'Details aren’t read for 7 songs yet.';
  await expect(line).toHaveText(waiting);
  expect((await summary()).fill).toEqual({ unfilled: 7 });
  await line.screenshot({ path: join(evidence, 'waiting.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
  await expect(line).toHaveText(waiting);
  await line.screenshot({ path: join(evidence, 'waiting-narrow-dark.png') });
  await page.setViewportSize({ width: 1280, height: 720 });

  // The Base's Overview asks, so the Map's card says what was found and
  // points there, with no reading line of its own (music-base-active-songs).
  await page.goto(home + '?mode=map');
  const card = page.locator('#musicHomeMapFolder');
  await expect(card).toContainText('Choose the ones you’re working on from Overview.');
  await expect(card.locator('[data-folder-fill]')).toBeHidden();
  await card.screenshot({ path: join(evidence, 'map-waiting.png') });
  await card.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(card).toBeHidden();
  await expect(page.getByText('Demo Manager', { exact: true }).first()).toBeAttached();
  await expect(page.locator('.commander-balloon-line:visible')).not.toContainText('read for');
  await expect(page.locator('.base-learning-cue')).toHaveCount(0);
  await page.screenshot({ path: join(evidence, 'lead-quiet.png') });
  // Music 0.17.0's Songs page uses the same words.
  await showSongsPage(page);
  const songs = songsPage(page).locator('body');
  await expect(songs.getByRole('button', { name: 'Read song details' })).toBeVisible();
  await expect(songs).toContainText('Tempo, length and tracks are not read for 7 songs yet.');
  await expect(songs).not.toContainText('Details read for 7 songs');
  await songs.screenshot({ path: join(evidence, 'songs-waiting.png') });

  await page.goto(settings);
  await expect(line).toHaveText(waiting);
  await learn.click();
  await expect(line).toHaveText(credit, { timeout: 60_000 });
  expect((await summary()).fill.request.id).not.toBe(first);
  await line.screenshot({ path: join(evidence, 'new-fill.png') });
});
