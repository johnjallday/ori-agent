import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORIGIN } from './helpers/downloads-chrome';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

// Connect Chrome with the real extension in Playwright's Chromium, on a fresh
// isolated demo:
//   ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX tests/downloads-chrome-connect.spec.ts
// The browser loads the folder Ori wrote, in a disposable profile.
requireMailroomDemo();
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120000 });

const evidence = 'tasks/evidence-downloads-chrome-connect';
const NAME = 'downloads-for-ori-chrome-extension';
const live = { timeout: 12000 };

let profile = '';
let chrome: BrowserContext | undefined;
test.afterEach(async () => {
  await chrome?.close();
  chrome = undefined;
  if (profile) rmSync(profile, { recursive: true, force: true });
});

async function start(folder: string) {
  profile = mkdtempSync(join(tmpdir(), 'ori-chrome-'));
  chrome = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1440, height: 900 },
    // Chrome's own popup blocker stays on, as a person has it.
    ignoreDefaultArgs: ['--disable-extensions', '--disable-popup-blocking'],
    args: [
      `--disable-extensions-except=${folder}`,
      `--load-extension=${folder}`,
      '--host-resolver-rules=MAP elsewhere.test 127.0.0.1'
    ]
  });
  return chrome;
}

// What a person does on Chrome's Extensions page.
async function extensions(act: 'reload' | 'turn off') {
  const page = await chrome!.newPage();
  await page.goto('chrome://extensions');
  if (act === 'reload') {
    await page.evaluate(() =>
      (globalThis as any).chrome.developerPrivate.updateProfileConfiguration({
        inDeveloperMode: true
      })
    );
    await page.locator('#dev-reload-button').click();
  } else
    await page.evaluate(
      id => (globalThis as any).chrome.management.setEnabled(id, false),
      new URL(ORIGIN).host
    );
  await page.close();
}

async function room(page: Page, base: string, id: string) {
  page.setDefaultTimeout(20000);
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  await page.goto(`${base}/?view=map`);
  // Before the sign has its title it has no handler, and a press opens the card.
  await page.locator(`.ws-map-tile[data-ws-id="${id}"] [data-mailroom][title]`).click();
  const dialog = page.getByRole('dialog', { name: 'Downloads mailroom' });
  await dialog.getByRole('button', { name: 'When to help' }).first().click();
  const section = dialog.locator('.dm-chrome');
  await expect(section).toBeVisible();
  const button = (name: string) => section.getByRole('button', { name, exact: true });
  return { dialog, section, button };
}

test('Connect Chrome pairs with two presses and nothing copied', async ({ page, baseURL }) => {
  const port = new URL(baseURL!).port;
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const headers = { Origin: baseURL! };
  const { folder } = await json(
    await page.request.post('/api/workspaces', {
      data: { name: 'Downloads desk', blank: true, anchor_path: src }
    })
  );
  const status = async () => json(await page.request.get('/api/downloads/browser'));
  await expect.poll(async () => (await status()).available, { timeout: 15000 }).toBe(true);
  const mode = async () => (await json(await page.request.get('/api/downloads/help'))).mode;
  const chosen = await mode();
  await json(await page.request.post('/api/downloads/browser/folder', { data: {}, headers }));
  const extension = join(home, NAME);
  expect(existsSync(join(extension, 'manifest.json'))).toBe(true);

  await start(extension);
  const requests: string[] = [];
  chrome!.on('request', r => requests.push(r.url() + (r.postData() || '')));
  const logs: string[] = [];

  for (const host of ['localhost', '127.0.0.1'])
    await test.step(`from ${host}`, async () => {
      const ori = await chrome!.newPage();
      ori.on('console', m => logs.push(m.text()));
      const { section, button, dialog } = await room(ori, `http://${host}:${port}`, folder.id);
      await expect(button('Connect Chrome')).toBeVisible();
      await expect(section.locator('ol')).toHaveCount(0);
      if (host === 'localhost')
        for (const [size, width, height] of [
          ['wide', 1440, 900],
          ['narrow', 390, 844]
        ] as const)
          for (const theme of ['light', 'dark']) {
            await ori.setViewportSize({ width, height });
            await ori.evaluate(
              t => document.documentElement.setAttribute('data-bs-theme', t),
              theme
            );
            expect(
              await dialog.evaluate(el => el.scrollWidth - el.clientWidth)
            ).toBeLessThanOrEqual(0);
            await section.scrollIntoViewIfNeeded();
            await section.screenshot({ path: join(evidence, `1-connect-${size}-${theme}.png`) });
          }
      await ori.setViewportSize({ width: 1440, height: 900 });

      // By keyboard; the place is kept when the buttons change.
      const opening = chrome!.waitForEvent('page', { timeout: 10000 });
      await button('Connect Chrome').focus();
      await ori.keyboard.press('Enter');
      const options = await opening;
      await options.waitForLoadState();
      await expect(options.locator('#asked')).toContainText(`Ori on port ${port} asks to connect`);
      expect(options.url()).toBe(`${ORIGIN}/options.html`);
      const code = await options.locator('input').inputValue();
      expect(code).toMatch(new RegExp(`^${port}\\.[a-f0-9]{64}$`));
      await options.screenshot({ path: join(evidence, `2-options-${host}.png`) });
      await expect(section).toContainText('Chrome isn’t connected yet.');
      await expect(section).toContainText('Press Connect to Ori there within');
      // Ori’s tab is behind the one that opened, so ask the page itself.
      await expect
        .poll(() => ori.evaluate(() => (document.activeElement as HTMLElement).dataset.focus))
        .toBe('connect-again');
      await expect(button('Cancel pairing')).toBeVisible();
      await expect(section.getByRole('textbox')).toHaveCount(0);
      await ori.waitForTimeout(500);
      await section.screenshot({ path: join(evidence, `3-waiting-${host}.png`) });
      expect((await status()).connected).toBe(false);

      await options.getByRole('button', { name: 'Connect to Ori' }).click();
      await expect(options.getByRole('status')).toContainText('Connected.');
      await expect(section).toContainText('Chrome is connected.', live);
      expect(await mode()).toBe(chosen);
      const secret = code.split('.')[1];
      for (const kept of [...requests, ...logs]) expect(kept).not.toContain(secret);
      const stores = () =>
        JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]);
      expect(await ori.evaluate(stores)).not.toContain(secret);
      await options.reload();
      await expect(options.getByRole('status')).toContainText(`Connected to Ori on port ${port}`);
      await expect(options.locator('input')).toHaveValue('');
      await options.close();

      // Connecting again keeps Disconnect; a used link pairs nothing.
      const second = chrome!.waitForEvent('page', { timeout: 10000 });
      // While that request is under way Disconnect says that it waits.
      await ori.route('**/api/downloads/browser/pair', async route => {
        await new Promise(done => setTimeout(done, 700));
        await route.continue();
      });
      await button('Pair again').click();
      await expect(button('Disconnect')).toHaveAttribute('aria-disabled', 'true');
      const replacing = await second;
      await expect(replacing.locator('#asked')).toContainText('replaces the connection');
      await expect(button('Disconnect')).toBeVisible();
      await section.screenshot({ path: join(evidence, `4-again-${host}.png`) });
      await button('Cancel pairing').click();
      await expect(section).toContainText('Chrome is connected.');
      await replacing.getByRole('button', { name: 'Connect to Ori' }).click();
      await expect(replacing.getByRole('status')).toContainText('Couldn’t pair.');
      expect((await status()).connected).toBe(true);
      await replacing.close();
      await button('Disconnect').click();
      await expect(section).toContainText('Disconnected.');
      await ori.close();
    });

  await test.step('a page elsewhere cannot open it, and a frame here pairs nothing', async () => {
    const link = `${ORIGIN}/options.html#${port}.${'a'.repeat(64)}`;
    const server = createServer((_, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(
        `<button onclick="window.open('${link}')">go</button><iframe src="${link}"></iframe>`
      );
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', () => done()));
    try {
      const other = (server.address() as AddressInfo).port;
      const outside = await chrome!.newPage();
      await outside.goto(`http://elsewhere.test:${other}/`);
      const opening = chrome!.waitForEvent('page', { timeout: 10000 });
      await outside.getByRole('button').click();
      const blocked = await opening;
      await expect(blocked.locator('body')).toContainText('is blocked');
      await expect(blocked.locator('form')).toHaveCount(0);
      await blocked.close();
      await outside.goto(`http://localhost:${other}/`);
      await expect(outside.frameLocator('iframe').locator('body')).toContainText('refused');
      await expect(outside.frameLocator('iframe').locator('form')).toHaveCount(0);
      await outside.close();
    } finally {
      server.close();
    }
  });

  await test.step('the extension goes away before the press: no code, no tab, the steps', async () => {
    const ori = await chrome!.newPage();
    const { section, button } = await room(ori, baseURL!, folder.id);
    await expect(button('Connect Chrome')).toBeVisible();
    // Only the press may look again here.
    await ori.evaluate(() => {
      for (const kind of ['focus', 'visibilitychange'])
        addEventListener(kind, e => e.stopImmediatePropagation(), true);
    });
    await extensions('turn off');
    const tabs = chrome!.pages().length;
    await button('Connect Chrome').click();
    await expect(section.locator('ol')).toContainText('chrome://extensions');
    await expect(section).toContainText('Already in Chrome? Ori can’t see it from this browser.');
    await expect(button('Connect Chrome')).toHaveCount(0);
    await expect(button('Get pairing code')).toBeVisible();
    expect(chrome!.pages().length).toBe(tabs);
    expect((await status()).pairing).toBeFalsy();
    await section.screenshot({ path: join(evidence, '5-unseen.png') });
    await ori.close();
  });
});

test('1.0.0 in Chrome over 1.1.0 on disk still pairs by a pasted code, until a reload', async ({
  page,
  baseURL
}) => {
  const home = await demoHome(page);
  const workspaces = await json(await page.request.get('/api/workspaces'));
  const list = workspaces.folders || workspaces.workspaces || workspaces;
  const { id } = list.find((w: { name: string }) => w.name === 'Downloads desk');
  const folder = join(home, 'older-extension');
  const carried = join(home, NAME);
  cpSync(carried, folder, { recursive: true });
  // 1.0.0's manifest: no page may open anything in it.
  const manifest = JSON.parse(readFileSync(join(carried, 'manifest.json'), 'utf8'));
  delete manifest.web_accessible_resources;
  manifest.version = '1.0.0';
  manifest.content_security_policy.extension_pages =
    "script-src 'self'; object-src 'none'; connect-src ws://127.0.0.1:*";
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifest));
  await start(folder);
  const ori = await chrome!.newPage();
  const { section, button } = await room(ori, baseURL!, id);
  cpSync(carried, folder, { recursive: true });
  await expect(section).toContainText('press reload on Downloads for Ori');
  await expect(button('Connect Chrome')).toHaveCount(0);
  await button('Get pairing code').click();
  const code = await section.getByRole('textbox', { name: 'One-time pairing code' }).inputValue();
  const options = await chrome!.newPage();
  await options.goto(`${ORIGIN}/options.html`);
  await options.locator('input').fill(code);
  await options.getByRole('button', { name: 'Connect to Ori' }).click();
  await expect(options.getByRole('status')).toContainText('Connected.');
  await options.close();
  await expect(section).toContainText('Chrome is connected.', live);
  await button('Disconnect').click();
  await expect(button('Get pairing code')).toBeVisible();
  await extensions('reload');
  await ori.bringToFront();
  // One return is enough, also while Chrome is still loading the extension.
  await ori.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(button('Connect Chrome')).toBeVisible({ timeout: 10000 });
  await expect(section.locator('ol')).toHaveCount(0);
});
