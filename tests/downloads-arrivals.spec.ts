import { test, expect, type Page } from '@playwright/test';
import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installLocalCdn } from './helpers/offline-cdn';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';

// Help with finished downloads, on a fresh isolated `wt demo` per test. Files
// settle for a real 30 seconds here, so each test takes a few minutes.
requireMailroomDemo();
test.describe.configure({ retries: 0, timeout: 420000 });

const evidence = 'tasks/evidence-downloads-arrival-help';
const SETTLED = 45000;

async function open(page: Page, url = '/') {
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(url);
}

async function sandbox(page: Page) {
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const add = (name: string, text = name) => writeFileSync(join(src, name), text, { flag: 'wx' });
  const help = async () => json(await page.request.get('/api/downloads/help'));
  return { home, src, post, add, help };
}

const noticeOf = (page: Page) => page.getByRole('complementary', { name: 'New downloads' });

test('an anchored Downloads raises one notice for the files that finished', async ({ page }) => {
  const { home, src, post, add, help } = await sandbox(page);
  for (const name of ['Old plan.pdf', 'Old photo.png', 'Old notes.txt']) add(name);
  await post('/api/workspaces', { name: 'Downloads desk', blank: true, anchor_path: src });
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  // Nothing about an arrival asks a model or reads, opens or moves a file.
  const asked: string[] = [];
  page.on('request', r => {
    const { pathname } = new URL(r.url());
    // The drawer asks about its own delegated work on every page.
    if (pathname === '/api/chat/delegation') return;
    if (r.method() === 'POST' && /^\/api\/(chat|workspaces\/.+\/directories\/)/.test(pathname))
      asked.push(pathname);
  });
  await open(page, '/agents');
  const notice = noticeOf(page);

  const growing = join(src, 'Growing.zip');
  add('Album.zip.crdownload');
  writeFileSync(growing, 'a');
  const grow = setInterval(() => appendFileSync(growing, 'a'), 2000);
  try {
    add('Northstar-Invoice-1042.pdf');
    add('Session-Notes.txt');
    add('Boarding pass.pdf');
    await page.waitForTimeout(3000);
    mkdirSync(join(home, 'Travel'), { recursive: true });
    renameSync(join(src, 'Boarding pass.pdf'), join(home, 'Travel', 'Boarding pass.pdf'));
    await page.waitForTimeout(15000);
    await expect(notice).toBeHidden();
    await expect(notice).toContainText('2 new downloads', { timeout: SETTLED });
    await page.waitForTimeout(8000);
    await expect(notice).toContainText('2 new downloads');
  } finally {
    clearInterval(grow);
  }
  await page.screenshot({ path: join(evidence, '1-notice-agents-page.png') });

  await test.step('it waits on every page and joins a later file', async () => {
    await page.goto('/?view=map');
    await expect(notice).toContainText('2 new downloads');
    await expect(notice).toContainText('3 new downloads', { timeout: SETTLED });
    await page.screenshot({ path: join(evidence, '1-notice-home.png') });
    renameSync(growing, join(home, 'Travel', 'Growing.zip'));
    await expect(notice).toContainText('2 new downloads', { timeout: 15000 });
  });
  expect(asked).toEqual([]);

  await test.step('it opens the Mailroom, and closing it keeps the notice', async () => {
    await notice.getByRole('button', { name: /2 new downloads/ }).click();
    const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
    await expect(room).toContainText('Northstar-Invoice-1042.pdf');
    await page.screenshot({ path: join(evidence, '1-mailroom.png') });
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    await expect(notice.getByRole('button', { name: /2 new downloads/ })).toBeFocused();
  });

  await test.step('dismissing holds in another tab and after a reload', async () => {
    const other = await page.context().newPage();
    await open(other, '/usage');
    await expect(noticeOf(other)).toContainText('2 new downloads');
    await page.bringToFront();
    await notice.getByRole('button', { name: 'Dismiss download help' }).click();
    await expect(notice).toBeHidden();
    await expect(noticeOf(other)).toBeHidden({ timeout: 15000 });
    await page.reload();
    // Three old files, the two left ones and the partial: nothing was decided.
    await expect(page.locator('.ws-map-tile [data-mailroom]')).toContainText('6 loose files');
    await page.waitForTimeout(6000);
    await expect(notice).toBeHidden();
    await other.close();
  });

  await test.step('a later file gets a notice of its own, by name', async () => {
    add(
      'A very long file name that a bank or an airline likes to give its statement 2026-12-19.pdf'
    );
    await expect(notice).toContainText('statement 2026-12-19.pdf', { timeout: SETTLED });
    await page.screenshot({ path: join(evidence, '1-notice-one-file.png') });
  });
  expect(asked.filter(url => !url.endsWith('/download-batch'))).toEqual([]);
});

// A 2×2 PNG: an uploaded portrait is an image, whatever it shows.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP4z8DwHwyBNAMDAwMDAwAk6QP9Yv3nZQAAAABJRU5ErkJggg==',
  'base64'
);

test('the notice, the desk and the card show the workspace’s own lead', async ({ page }) => {
  const { src, post, add, help } = await sandbox(page);
  const long = 'Bartholomew the remarkably patient keeper of downloads';
  await post('/api/agents', {
    name: 'Avery',
    role: 'orchestrator',
    appearance: { mode: 'character', character: { catalog_id: 'operations-keeper' } }
  });
  await post('/api/agents', { name: long, role: 'orchestrator' });
  await post('/api/agents', { name: 'Casey', role: 'orchestrator' });
  const uploaded = await page.request.post('/api/agents/Casey/appearance/upload', {
    multipart: { image: { name: 'casey.png', mimeType: 'image/png', buffer: PNG } }
  });
  expect(uploaded.ok(), await uploaded.text()).toBe(true);
  const make = async (name: string, lead: string) => {
    const { folder } = await post('/api/workspaces', { name, entry_agent_name: lead });
    const { directory } = await post(`/api/workspaces/${folder.id}/directories`, {
      path: src,
      name: 'Downloads'
    });
    return { id: folder.id, slug: folder.folder_slug, link: directory.id };
  };
  const desk = await make('Post office', 'Avery');
  await make('Second desk', 'Casey'); // linked later: it does not speak
  await expect.poll(async () => (await help()).links?.length, { timeout: 15000 }).toBe(2);
  const swap = async (from: string, to: string) => {
    await post(`/api/workspaces/${desk.id}/agents`, { agent_name: to });
    const gone = await page.request.delete(
      `/api/workspaces/${desk.id}/agents/${encodeURIComponent(from)}`
    );
    expect(gone.ok(), await gone.text()).toBe(true);
  };
  await open(page, `/workspaces/${desk.slug}?mode=map`);
  const notice = noticeOf(page);
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const behind = room.locator('.dm-agent');
  add('Northstar-Invoice-1042.txt', 'Invoice 1042');
  await expect(notice).toContainText('Ori · Avery', { timeout: SETTLED });
  await expect(notice).toHaveCount(1); // for two workspaces
  await expect(notice).toContainText('Help with this file');
  await expect(notice.locator('[data-aa-character="operations-keeper"]')).toBeVisible();
  await page.screenshot({ path: join(evidence, '3-notice-character.png') });

  await notice.getByRole('button', { name: /Help with this file/ }).click();
  await expect(room.getByRole('heading', { name: 'Northstar-Invoice-1042.txt' })).toBeVisible();
  await expect(room.locator('.dm-who')).toHaveText('Avery');
  await expect(behind.locator('[data-aa-character="operations-keeper"]')).toBeVisible();
  await expect(room.locator('.dm-pip')).toHaveCount(0);
  await page.screenshot({ path: join(evidence, '3-card-character.png') });

  await test.step('another lead shows while the room and the notice are open', async () => {
    await swap('Avery', long);
    await expect(room.locator('.dm-who')).toHaveText(long, { timeout: 15000 });
    await expect(behind.locator('.agent-avatar--generated')).toBeVisible();
    await page.screenshot({ path: join(evidence, '3-card-long-name.png') });
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
    await expect(notice).toContainText('Ori · ' + long);
    await page.screenshot({ path: join(evidence, '3-notice-long-name.png') });
    await swap(long, 'Casey');
    await expect(notice).toContainText('Ori · Casey', { timeout: 15000 });
    await expect
      .poll(() =>
        notice
          .locator('img.agent-avatar__img')
          .evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBeGreaterThan(0);
  });

  await test.step('with nobody leading, the desk is empty and says so', async () => {
    const cleared = await page.request.delete(`/api/workspaces/${desk.id}/roles/manager`);
    expect(cleared.ok(), await cleared.text()).toBe(true);
    await expect(notice).toContainText('Ori · Downloads', { timeout: 15000 });
    await expect(notice).toContainText('File options');
    await notice.getByRole('button', { name: /File options/ }).click();
    await expect(room.locator('.dm-hero')).toHaveClass(/is-unstaffed/);
    await expect(room.locator('.dm-plate')).toHaveText('Inbox');
    await expect(behind).toBeEmpty();
    await page.screenshot({ path: join(evidence, '3-card-nobody.png') });
  });
});

// Playwright keeps every page focused, so say what a real window would.
async function leaveOri(page: Page) {
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event('blur'));
  });
}
async function returnToOri(page: Page) {
  await page.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event('focus'));
  });
}

test('the person chooses when Ori helps, and nothing is listed behind that', async ({ page }) => {
  const { src, post, add, help } = await sandbox(page);
  add('Old plan.pdf');
  const { folder } = await post('/api/workspaces', {
    name: 'Downloads desk',
    blank: true,
    anchor_path: src
  });
  await expect.poll(async () => (await help()).mode).toBe('arrival');
  const requests: string[] = [];
  page.context().on('request', r => {
    if (/asking-files$|downloads\/help\/return$/.test(r.url()))
      requests.push(r.url().split('/').pop()!);
  });
  const listings = () => requests.filter(name => name === 'asking-files').length;
  await open(page, '/?view=map');
  const notice = noticeOf(page);
  const tile = page.locator(`.ws-map-tile[data-ws-id="${folder.id}"]`);
  const sign = tile.locator('[data-mailroom]');
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  const choose = async (mode: string) => {
    if (!(await room.isVisible())) await sign.click();
    await room.getByRole('button', { name: 'When to help' }).click();
    await room.getByRole('radio', { name: mode }).check();
    await room.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(room).toContainText(`Saved: ${mode}.`);
    await page.keyboard.press('Escape');
    await expect(room).toBeHidden();
  };
  await expect(sign).toContainText('1 loose file');

  await test.step('changing the mode withdraws an open notice at once', async () => {
    add('Waiting.pdf');
    await expect(notice).toContainText('Waiting.pdf', { timeout: SETTLED });
    await sign.click();
    await room.getByRole('button', { name: 'When to help' }).click();
    await expect(room.getByRole('radio', { name: 'As new files arrive' })).toBeChecked();
    await page.screenshot({ path: join(evidence, '2-when-to-help.png') });
    await room.getByRole('button', { name: 'Cancel' }).click();
    await expect(room.getByRole('heading', { name: 'Inbox' })).toBeVisible();
    await choose('Only when I ask');
    await expect(notice).toBeHidden();
    await expect(sign).toHaveText('Open to check');
  });

  await test.step('only when I ask lists nothing until Downloads is opened', async () => {
    const before = listings();
    add('Unasked.pdf');
    await page.waitForTimeout(34000);
    await leaveOri(page);
    await page.waitForTimeout(1500);
    await returnToOri(page);
    await page.reload();
    await expect(sign).toHaveText('Open to check');
    await page.waitForTimeout(2000);
    expect(listings()).toBe(before);
    await expect(notice).toBeHidden();
    await page.screenshot({ path: join(evidence, '2-manual-home.png') });
    await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
    const station = page.locator('[data-cmd-hq-station^="folder:"]:visible').first();
    await expect(station).toContainText('Open to check');
    await page.goto(`/workspaces/${folder.folder_slug}?mode=details`);
    await page.waitForTimeout(2000);
    expect(listings()).toBe(before);
    await page.goto('/?view=map');
    await sign.click();
    await expect(room).toContainText('Unasked.pdf');
    await page.keyboard.press('Escape');
    await expect(sign).toContainText('3 loose files');
    expect(listings()).toBe(before + 1);
  });

  await test.step('when I return to Ori checks once for each return', async () => {
    await choose('When I return to Ori');
    // The person just read this count; nothing has read a newer one.
    await expect(sign).toContainText('3 loose files');
    const other = await page.context().newPage();
    await open(other, '/usage');
    await page.waitForTimeout(3000);
    requests.length = 0;
    add('While away.pdf');
    await page.waitForTimeout(33000);
    await expect(notice).toBeHidden();
    expect(requests).toEqual([]);
    await leaveOri(other);
    await leaveOri(page);
    await page.waitForTimeout(1500);
    await returnToOri(page);
    await returnToOri(other);
    await expect(notice).toContainText('While away.pdf', { timeout: SETTLED });
    expect(requests.filter(name => name === 'return')).toHaveLength(1);
    expect(listings()).toBe(0);
    await page.screenshot({ path: join(evidence, '2-return-notice.png') });
    await other.close();
  });

  await test.step('trashing the workspace takes its notice; restoring starts over', async () => {
    await choose('As new files arrive');
    add('Last.pdf');
    await expect(notice).toContainText('Last.pdf', { timeout: SETTLED });
    const trashed = await page.request.delete(`/api/workspaces/${folder.id}?confirm=true`);
    expect((await json(trashed)).trashed).toBe(true);
    await expect(notice).toBeHidden({ timeout: 15000 });
    expect(await help()).toEqual({ available: false });
    add('While in the Trash.pdf');
    await post(`/api/workspaces/${folder.id}/restore`, {});
    await expect.poll(async () => (await help()).mode, { timeout: 40000 }).toBe('arrival');
    await page.waitForTimeout(34000);
    await expect(notice).toBeHidden();
  });
});
