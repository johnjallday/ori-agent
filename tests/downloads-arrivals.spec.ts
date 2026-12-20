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
