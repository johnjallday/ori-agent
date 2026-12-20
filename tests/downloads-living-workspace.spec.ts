import { test, expect, type Page } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  truncateSync,
  writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';

import { demoHome, evidence, json, requireMailroomDemo } from './helpers/downloads-mailroom';

requireMailroomDemo();

async function settled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.allSettled(
      document
        .getAnimations()
        .filter(a => a instanceof CSSAnimation && a.animationName === 'ws-cmd-rise')
        .map(a => a.finished)
    );
  });
}

async function setup(page: Page) {
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  const target = join(home, 'Night Drive');
  const other = join(home, 'Archive', 'Downloads');
  for (const dir of [src, target, other]) mkdirSync(dir, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const { folder } = await post('/api/workspaces', { name: 'Post office', blank: true });
  const base = `/api/workspaces/${folder.id}/directories`;
  const link = async (path: string, name: string) => (await post(base, { path, name })).directory;
  const directory = await link(src, 'Downloads');
  const destination = await link(target, 'Night Drive');
  const lookalike = await link(other, 'Old Downloads');
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  const url = `/workspaces/${folder.folder_slug}?mode=map`;
  await page.goto(url);
  const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]:visible`).first();
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  return {
    home,
    src,
    target,
    folder,
    base,
    link,
    directory,
    destination,
    lookalike,
    post,
    station,
    room,
    url
  };
}

test('Downloads mailroom uses the actual link, reviews one arrival and returns to the map', async ({
  page
}) => {
  const {
    src,
    station,
    room,
    lookalike,
    target,
    post,
    base,
    link,
    destination,
    url,
    directory,
    folder
  } = await setup(page);
  const button = (name: string) => room.getByRole('button', { name, exact: true });
  const capture = (name: string) =>
    room.screenshot({ path: join(evidence, name + '.png'), animations: 'disabled' });
  const open = async () => {
    await station.press('Enter');
    await expect(room.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  };
  await expect(station).toContainText('No loose files');
  const other = page.locator(`[data-cmd-hq-station="folder:${lookalike.id}"]`).first();
  await expect(other).not.toContainText('loose files');
  await station.press('Enter');
  await expect(room).toContainText('No loose files');
  await room.screenshot({ path: join(evidence, 'empty.png') });
  await page.keyboard.press('Escape');
  await expect(station).toBeFocused();
  writeFileSync(join(src, 'Demo.pdf'), 'local');
  await page.reload();
  await expect(station).toContainText('1 loose file');
  // Measure after the workspace has settled following the full page reload.
  await station.focus();
  await settled(page);
  const before = await station.boundingBox();
  await station.press('Enter');
  await expect(room).toContainText('1 loose file');
  await expect(room.locator('.dm-arrival')).toHaveCount(0);
  await room.screenshot({ path: join(evidence, 'first-review.png') });
  await room.getByRole('button', { name: 'Back to map' }).click();
  await expect(station).toBeFocused();
  await expect.poll(() => station.boundingBox()).toEqual(before);
  await station.click();
  await room.getByRole('button', { name: 'All files' }).click();
  await expect(page.locator('#workspace-files-view')).toContainText('Demo.pdf');

  const { folder: hq } = await post('/api/workspaces', { name: 'Zebra HQ', blank: true });
  await post('/api/personal-hq/designate', { workspace_id: hq.id });
  const zip = 'Night Drive - Vocals.zip';
  const original = join(src, zip);
  const into = join(target, zip);
  const bytes = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');
  const checkOriginal = () => {
    expect(readFileSync(original)).toEqual(bytes);
    expect(existsSync(into)).toBe(false);
  };
  const row = room.locator('.dm-item').filter({ hasText: zip });
  const review = async () => {
    await button('Review move to Night Drive').click();
    await expect(room.locator('.dm-path')).toHaveText(into);
  };
  const preview = async () => {
    await row.click();
    await review();
  };
  const title = 'Mix Night Drive vocals';
  const tickets = async () =>
    (await json(await page.request.get('/api/workspaces/' + hq.id + '/tickets'))).tickets.filter(
      (ticket: { title: string }) => ticket.title === title
    );
  const suggestions: string[] = [];
  page.on('request', r => {
    if (r.url().includes('suggest-folders')) suggestions.push(r.url());
  });
  await test.step('establish a review and add one real arrival', async () => {
    await page.goto(url);
    await open();
    await room.locator('.dm-item').filter({ hasText: 'Demo.pdf' }).click();
    await button('More').click();
    await room.getByRole('menuitem', { name: 'Keep here' }).click();
    await button('Review changes').click();
    await button('Confirm batch').click();
    await expect(room).toContainText('1 kept');
    await button('Back to inbox').click();
    await expect(room).toContainText('All caught up');
    await page.keyboard.press('Escape');
    await expect(station).toContainText('No new files');
    await settled(page);
    const previous = await station.elementHandle();
    writeFileSync(original, bytes, { flag: 'wx' });
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(station).toContainText('1 new file');
    expect(await previous!.evaluate(el => el.isConnected)).toBe(true);
    await expect(station).toHaveAccessibleName(/1 new file/);
    await page.screenshot({ path: join(evidence, 'one-arrival-map.png'), animations: 'disabled' });
    await station.press('Enter');
    await expect(room).toContainText('1 new file');
    await expect(room.locator('.dm-arrival')).toHaveCount(1);
    await capture('one-arrival');
    await expect(row).toContainText(zip);
    await expect(room.locator('.dm-item')).toHaveCount(1);
    await capture('inbox');
  });
  await test.step('cancel, disconnect after preview and confirm a fresh link', async () => {
    await preview();
    await capture('preview');
    await button('Cancel').click();
    await expect(room.getByRole('heading', { name: zip })).toBeVisible();
    checkOriginal();
    await review();
    await json(await page.request.delete(base + '/' + destination.id));
    await button('Confirm move').click();
    await expect(room).toContainText(/disconnected|changed/);
    checkOriginal();
    await capture('disconnect');
    await link(target, 'Night Drive');
    // Back on the card, the folder linked again is the one it offers.
    await button('Cancel').click();
    await review();
    await button('Confirm move').click();
    await expect(room).toContainText('Moved to ' + into);
    expect(readFileSync(into)).toEqual(bytes);
    expect(existsSync(original)).toBe(false);
    expect(await tickets()).toHaveLength(0);
    await capture('moved');
  });
  let ticketUrl = '';
  await test.step('approve an edited HQ ticket and retry a lost response', async () => {
    await button('Create ticket').click();
    await expect(room.getByRole('combobox')).toHaveValue(hq.id);
    await expect(room.locator('option:checked')).toContainText('Personal HQ');
    await room.getByLabel('Title').fill(title);
    await room.getByLabel('Details').fill('Balance the two vocal tracks.');
    await capture('ticket');
    await page.route(
      '**/download-ticket',
      async route => {
        const accepted = await route.fetch();
        expect(accepted.ok()).toBeTruthy();
        await route.abort('failed');
      },
      { times: 1 }
    );
    await button('Create ticket').click();
    await button('Retry ticket').click();
    await expect(room).toContainText('Ticket already saved');
    const saved = await tickets();
    expect(saved).toHaveLength(1);
    const href = await room.getByRole('link', { name: /Zebra HQ/ }).getAttribute('href');
    expect(href).toContain(hq.folder_slug);
    expect(href).toContain(saved[0].id);
    ticketUrl = href!;
    await capture('ticket-saved');
  });
  await test.step('Undo through History, verify the map, ticket and file', async () => {
    await button('History').click();
    await expect(button('Undo move')).toBeVisible();
    await capture('history');
    await button('Undo move').click();
    await expect(row).toBeVisible();
    checkOriginal();
    expect(await tickets()).toHaveLength(1);
    await page.keyboard.press('Escape');
    await expect(station).toBeFocused();
    await expect(station).toContainText('1 new file');
    await settled(page);
    await page.screenshot({ path: join(evidence, 'after-undo.png'), animations: 'disabled' });
    await station.click();
    await room.locator('[data-files]').click();
    const files = page.locator('#workspace-files-view');
    const download = files.getByRole('treeitem', { name: /^Downloads .*1 new file/ }).first();
    await expect(files.getByRole('treeitem', { name: zip, exact: true })).toBeVisible();
    await expect(download).toBeVisible();
    await download.evaluate(el => el.scrollIntoView({ block: 'center' }));
    await expect(download).toBeInViewport();
    await page.screenshot({ path: join(evidence, 'files.png'), animations: 'disabled' });
    await page.goto(ticketUrl);
    await expect(page.locator('.ticket-detail-description:visible')).toContainText(
      'Balance the two vocal tracks.'
    );
    await page.screenshot({
      path: join(evidence, 'hq-ticket.png'),
      animations: 'disabled',
      fullPage: true
    });
    await page.goto(url);
    await open();
    await row.click();
    await button('Create ticket').click();
    await room.getByRole('combobox').selectOption(folder.id);
    await room.getByLabel('Title').fill('Review this download later');
    await button('Create ticket').click();
    await expect(room).toContainText('Ticket created');
    checkOriginal();
    expect(suggestions).toEqual([]);
  });
  await test.step('a real anchor adds a door to one Home building', async () => {
    const { folder: anchor } = await post('/api/workspaces', {
      name: 'Downloads',
      blank: true,
      anchor_path: src
    });
    await page.goto('/?view=map');
    const tile = page.locator(`.ws-map-tile[data-ws-id="${anchor.id}"]`);
    await expect(tile).toHaveCount(1);
    await expect(page.locator('[data-mailroom]')).toHaveCount(1);
    await expect(tile.locator('[data-mailroom]')).toContainText('2 loose files');
    await tile.focus();
    await expect(tile.locator('[data-mailroom]')).toContainText('2 loose files');
    await page.screenshot({ path: join(evidence, 'home.png'), animations: 'disabled' });
    await tile.press('m');
    await expect(room).toContainText('Downloads workspace');
    await expect(room).toContainText('2 loose files');
    await capture('anchor');
    await page.keyboard.press('Escape');
    await expect(tile).toBeFocused();
    await tile.locator('[data-mailroom]').click();
    await room.locator('[data-files]').click();
    await expect(page.locator('#workspace-files-view')).toBeVisible();
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() => localStorage.setItem('ori-theme', 'dark'));
  await page.goto(url);
  await expect(station).toContainText('1 new file');
  await station.click();
  await expect(room.locator('.dm-arrival')).toHaveCount(1);
  await expect(room.locator('.dm-agent')).toHaveCSS('animation-name', 'none');
  await expect(room.locator('.dm-incoming')).toHaveCSS('animation-name', 'none');
  await capture('phone-reduced-motion');
  await page.keyboard.press('Escape');
  await test.step('a collapsed family counts each waiting file once', async () => {
    for (const name of ['Notes.txt', 'Proof.pdf', 'Proof (1).pdf', 'Movie.mov'])
      writeFileSync(join(src, name), name, { flag: 'wx' });
    truncateSync(join(src, 'Movie.mov'), 100 * 1024 * 1024);
    await open();
    await expect(room).toContainText('5 new files');
    await expect(room).toContainText('5 files · 1 group');
    await expect(room.locator('.dm-item')).toHaveCount(4);
    await room.getByRole('button', { name: /Proof.pdf · 2/ }).click();
    await expect(room.locator('.dm-item:not([aria-expanded])')).toHaveCount(5);
    await expect(room).toContainText('Similar names only. No duplicates verified.');
    await capture('all-groups');
    await page.keyboard.press('Escape');
  });
  for (let i = 0; i < 510; i++) writeFileSync(join(src, 'Photo ' + i + '.png'), 'photo');
  const writes: string[] = [];
  page.on('request', r => {
    // The Inbox reads remembered destinations through the batch endpoint.
    // Do not exempt suggestions, corrections, moves or any other batch action.
    if (
      r.method() === 'POST' &&
      r.url().endsWith('/download-batch') &&
      r.postData() === JSON.stringify({ action: 'learned' })
    )
      return;
    if (r.method() !== 'GET' && /directories|suggest-folders|file-janitor|\/tickets/.test(r.url()))
      writes.push(r.url());
  });
  await page.goto(url);
  await expect(station).toContainText('partial');
  await station.click();
  await expect(room.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  await expect(room).toContainText('Some items could not be listed');
  expect(await room.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expect(button('History')).toBeInViewport();
  await page.screenshot({ path: join(evidence, 'phone-partial.png') });
  await page.keyboard.press('Escape');
  expect(writes).toEqual([]);
  await page.route('**' + base + '/' + directory.id + '/asking-files', route =>
    route.fulfill({ status: 403, json: { message: 'Unavailable' } })
  );
  await page.reload();
  await expect(station).toContainText('Unavailable');
  await station.click();
  await expect(room).toContainText('Check access');
  await room.screenshot({ path: join(evidence, 'unavailable.png') });
  await page.keyboard.press('Escape');
  renameSync(src, src + '-away');
  try {
    await page.reload();
    await expect(station).toHaveAccessibleName(/Relink|missing|away/i);
    await page.screenshot({ path: join(evidence, 'missing-link.png') });
  } finally {
    renameSync(src + '-away', src);
  }
});
