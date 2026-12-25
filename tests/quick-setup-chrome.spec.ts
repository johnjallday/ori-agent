import { test, expect, chromium, type BrowserContext, type Page } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ORIGIN, chrome as talk, pair } from './helpers/downloads-chrome';
import { json } from './helpers/downloads-mailroom';
import { freshGuidedHQ } from './helpers/fresh-guided-hq';
import { installLocalCdn } from './helpers/offline-cdn';

// Quick setup's offer of Chrome, with the real extension and real downloads in
// Playwright's Chromium. Every journey needs its own fresh isolated demo, with
// the home apart from Ori's data:
//   ORI_DEMO_SPLIT_PROFILE=1 ./scripts/e2e-fresh.sh --sandbox-env ORI_QUICK_CHROME_SANDBOX \
//     tests/quick-setup-chrome.spec.ts -- -g 'from the card'
const sandbox = process.env.ORI_QUICK_CHROME_SANDBOX;
test.skip(!sandbox || process.platform !== 'darwin', 'Needs a fresh isolated Mac demo');
test.describe.configure({ mode: 'serial', retries: 0, timeout: 120000 });

const evidence = 'tasks/evidence-quick-setup-chrome';
const NAME = 'downloads-for-ori-chrome-extension';
const OFFER = 'Connect Chrome to Downloads';
const CONNECT = 'Connect Chrome and choose “When the browser finishes”';
const live = { timeout: 12000 };

let profile = '';
let chrome: BrowserContext | undefined;
let files: Server | undefined;
test.afterEach(async () => {
  await chrome?.close();
  chrome = undefined;
  files?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

// The assistant hired, the HQ built, and three folders with a file in each.
async function room(page: Page) {
  const root = realpathSync(sandbox!);
  expect(readFileSync(join(root, '.ori-demo-owner'), 'utf8').trim()).toBe(
    `worktree=${realpathSync('.')}`
  );
  const home = join(root, 'home');
  const settings = await json(await page.request.get('/api/settings/workspace-root'));
  expect(settings.default_workspace_root).toBe(join(home, 'Ori Workspaces'));
  for (const name of ['Documents', 'Downloads', 'Desktop']) {
    mkdirSync(join(home, name));
    writeFileSync(join(home, name, 'untouched.txt'), 'unchanged', { flag: 'wx' });
  }
  mkdirSync(evidence, { recursive: true });
  await freshGuidedHQ(page.request);
  return { home, downloads: join(home, 'Downloads'), extension: join(root, 'data', NAME) };
}

const status = async (page: Page) => json(await page.request.get('/api/downloads/browser'));
const help = async (page: Page) => json(await page.request.get('/api/downloads/help'));

async function quickSetup(page: Page) {
  page.setDefaultTimeout(10000);
  await installLocalCdn(page);
  await page.goto('/');
  // By keyboard: an open drawer can lie over the button.
  await page.getByRole('button', { name: 'Quick setup', exact: true }).press('Enter');
  const card = page.locator('#everydayFolders');
  const button = (name: string) => card.getByRole('button', { name, exact: true });
  await expect(card.locator('h3')).toHaveText(/^(Add everyday folders|All three workspaces)/);
  await expect(card.locator('input[value="downloads"]')).toBeVisible();
  return { card, button };
}

// Quick setup with only Downloads ticked, up to the card after the team.
async function addDownloads(page: Page) {
  const { card, button } = await quickSetup(page);
  await expect(button(OFFER)).toHaveCount(0);
  await card.locator('input[value="documents"]').uncheck();
  await card.locator('input[value="desktop"]').uncheck();
  await button('Set up 1 workspace').click();
  await expect(button('Hire 1 manager')).toBeVisible();
  await button('Maybe later').click();
  await expect(button(OFFER)).toBeVisible(live);
  return { card, button };
}

// Chrome as a person has it: their Downloads, and its own popup blocker.
async function start(home: string, baseURL: string, extension: string) {
  profile = mkdtempSync(join(tmpdir(), 'ori-chrome-'));
  mkdirSync(join(profile, 'Default'));
  writeFileSync(
    join(profile, 'Default', 'Preferences'),
    JSON.stringify({
      download: { default_directory: join(home, 'Downloads'), prompt_for_download: false }
    })
  );
  chrome = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    baseURL,
    viewport: { width: 1440, height: 900 },
    ignoreDefaultArgs: ['--disable-extensions', '--disable-popup-blocking'],
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`]
  });
  return chrome;
}

// One real download, finished by Chrome into its Downloads folder.
async function download(home: string, name: string) {
  files ??= createServer((_, res) => {
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Content-Type', 'application/pdf');
    res.end('%PDF-1.4 a real download');
  });
  if (!files.listening)
    await new Promise<void>(done => files!.listen(0, '127.0.0.1', () => done()));
  const page = await chrome!.newPage();
  // Playwright keeps downloads to itself unless told that Chrome decides.
  const session = await chrome!.newCDPSession(page);
  await session.send('Browser.setDownloadBehavior', { behavior: 'default' });
  const { port } = files.address() as AddressInfo;
  await page.goto(`http://127.0.0.1:${port}/`).catch(() => {});
  await expect.poll(() => existsSync(join(home, 'Downloads', name)), live).toBe(true);
  await page.close();
}

async function extensionOn(on: boolean) {
  const page = await chrome!.newPage();
  await page.goto('chrome://extensions');
  await page.evaluate(
    ([id, enabled]) => (globalThis as any).chrome.management.setEnabled(id, enabled),
    [new URL(ORIGIN).host, on] as const
  );
  await page.close();
}

async function shots(page: Page, name: string) {
  const card = page.locator('#everydayFolders');
  for (const [size, width, height] of [
    ['wide', 1440, 900],
    ['narrow', 390, 844]
  ] as const)
    for (const theme of ['light', 'dark']) {
      await page.setViewportSize({ width, height });
      await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
      expect(await card.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await card.screenshot({ path: join(evidence, `${name}-${size}-${theme}.png`) });
    }
  await page.setViewportSize({ width: 1440, height: 900 });
}

test('from the card: steps, two presses, the choice made and a real download announced', async ({
  page,
  baseURL
}) => {
  const { home, downloads, extension } = await room(page);
  const asked: string[] = [];
  page.on('request', r => {
    if (/downloads\/browser|^chrome-extension:/.test(r.url())) asked.push(r.url());
  });
  await quickSetup(page);
  await page.waitForTimeout(1500);
  expect(asked, 'nothing is asked about Chrome before Downloads is there').toEqual([]);

  // A browser without the extension: the steps, and where the code way is.
  const { card, button } = await addDownloads(page);
  await expect(button('Review Downloads first look')).toHaveCount(0);
  await shots(page, '1-card');
  await button(OFFER).click();
  await expect(card.locator('h3')).toHaveText('Connect Chrome to Downloads?');
  await expect(card.locator('ol')).toContainText('chrome://extensions');
  await expect(card).toContainText('never sends web addresses');
  await expect(card).toContainText('get a pairing code from When to help');
  await expect(button(CONNECT)).toBeHidden();
  expect(page.context().pages()).toHaveLength(1);
  expect(existsSync(extension)).toBe(false);
  await button('Get Downloads for Ori').click();
  await expect(card.locator('.dm-chrome-path')).toHaveText(extension);
  expect(existsSync(join(extension, 'manifest.json'))).toBe(true);
  await shots(page, '2-steps');
  // Maybe later goes back to the card it came from; closing asks no more.
  await button('Maybe later').click();
  await expect(card.locator('h3')).toHaveText('Your team');
  await expect(button(OFFER)).toBeVisible();
  await button('Done').click();
  const before = asked.length;
  await page.waitForTimeout(6000);
  expect(asked).toHaveLength(before);

  await start(home, baseURL!, extension);
  // Loaded while the offer shows: Connect Chrome appears on coming back.
  await extensionOn(false);
  const ori = await chrome!.newPage();
  const again = await quickSetup(ori);
  // Documents and Desktop are still to be added, and keep what is ticked.
  await again.card.locator('input[value="desktop"]').uncheck();
  await again.button(OFFER).click();
  await expect(again.card.locator('ol')).toBeVisible();
  await again.button('Maybe later').click();
  await expect(again.card.locator('input[value="desktop"]')).not.toBeChecked();
  await expect(again.card.locator('input[value="documents"]')).toBeChecked();
  await again.button(OFFER).click();
  await expect(again.card.locator('ol')).toBeVisible();
  await again.button('Copy the folder’s path').focus();
  await extensionOn(true);
  await ori.bringToFront();
  await ori.evaluate(() => dispatchEvent(new Event('focus')));
  await expect(again.button(CONNECT)).toBeVisible({ timeout: 10000 });
  await expect(again.card.locator('ol')).toBeHidden();
  await expect(again.button(CONNECT)).toBeFocused();
  await shots(ori, '3-connect');

  // By keyboard.
  const opening = chrome!.waitForEvent('page', { timeout: 10000 });
  await ori.keyboard.press('Enter');
  const options = await opening;
  await expect(options.locator('#asked')).toContainText('asks to connect Chrome');
  await expect(again.card).toContainText('Press Connect to Ori there within');
  await expect(again.button('Open it again')).toBeVisible();
  await expect(again.button('Cancel pairing')).toHaveCount(1);
  await shots(ori, '4-waiting');
  expect((await help(page)).mode).toBe('manual');
  await options.getByRole('button', { name: 'Connect to Ori' }).click();
  await expect(options.getByRole('status')).toContainText('Connected.');
  await expect(again.card).toContainText('“When the browser finishes” is chosen', live);
  await expect(again.card).toContainText('When to help in the Downloads mailroom changes it');
  await expect
    .poll(() => ori.evaluate(() => document.activeElement?.textContent))
    .toBe('Back to setup');
  await shots(ori, '5-connected');
  await options.close();
  // When to help shows the choice, reached from the card with nobody hired.
  await again.button('Open Downloads mailroom').click();
  const mailroom = ori.getByRole('dialog', { name: 'Downloads mailroom' });
  await mailroom.getByRole('button', { name: 'When to help' }).first().click();
  await expect(mailroom.getByRole('radio', { name: /When the browser finishes/ })).toBeChecked();
  await ori.screenshot({ path: join(evidence, '7-when-to-help.png') });
  await ori.keyboard.press('Escape');
  await expect(mailroom.getByRole('radio')).toHaveCount(0);
  await ori.keyboard.press('Escape');
  await expect(mailroom).toBeHidden();
  await expect(again.button('Open Downloads mailroom')).toBeFocused();
  await again.button('Back to setup').click();
  await expect(again.card.locator('input[value="desktop"]')).not.toBeChecked();
  await ori.waitForTimeout(1500);
  await expect(again.button(OFFER)).toBeHidden();

  // Nothing watched or listed; Chrome's own report brings the notice.
  writeFileSync(join(downloads, 'Copied by hand.pdf'), 'x');
  await download(home, 'Invoice 1042.pdf');
  const notice = ori.locator('.dl-notice');
  await expect(notice).toContainText('Invoice 1042.pdf', live);
  await expect(notice).toContainText('Browser download');
  expect((await help(page)).notice.count).toBe(1);
  expect((await status(page)).last.name).toBe('Invoice 1042.pdf');
  await ori.screenshot({ path: join(evidence, '6-notice.png') });

  // Opening Quick setup again offers nothing.
  const last = await quickSetup(ori);
  await ori.waitForTimeout(1500);
  await expect(last.button(OFFER)).toBeHidden();
  expect(readdirSync(downloads).sort()).toEqual([
    'Copied by hand.pdf',
    'Invoice 1042.pdf',
    'untouched.txt'
  ]);
});

test('with every page of Ori closed before the press, the choice is made all the same', async ({
  page,
  baseURL
}) => {
  const { home, extension } = await room(page);
  await addDownloads(page);
  await json(
    await page.request.post('/api/downloads/browser/folder', {
      data: {},
      headers: { Origin: baseURL! }
    })
  );
  await start(home, baseURL!, extension);
  await page.goto('about:blank');
  const ori = await chrome!.newPage();
  const { button } = await quickSetup(ori);
  await button(OFFER).click();
  const opening = chrome!.waitForEvent('page', { timeout: 10000 });
  await button(CONNECT).click();
  const options = await opening;
  await expect(options.locator('#asked')).toContainText('asks to connect Chrome');
  await ori.close();
  await options.getByRole('button', { name: 'Connect to Ori' }).click();
  await expect(options.getByRole('status')).toContainText('Connected.');
  const back = await chrome!.newPage();
  await back.goto('/');
  expect((await help(page)).mode).toBe('browser');
  await download(home, 'After closing.pdf');
  await expect(back.locator('.dl-notice')).toContainText('After closing.pdf', live);
});

test('paired from When to help: no choice is made and Quick setup offers nothing', async ({
  page,
  baseURL
}) => {
  const { home, extension } = await room(page);
  const { card, button: on } = await quickSetup(page);
  await card.locator('input[value="documents"]').uncheck();
  await card.locator('input[value="desktop"]').uncheck();
  await on('Set up 1 workspace').click();
  await on('Hire 1 manager').click();
  // With a manager the offer stands beside the first look.
  await expect(on('Review Downloads first look')).toBeVisible({ timeout: 20000 });
  await expect(on(OFFER)).toBeVisible(live);
  await shots(page, '11-beside-first-look');
  await json(
    await page.request.post('/api/downloads/browser/folder', {
      data: {},
      headers: { Origin: baseURL! }
    })
  );
  await start(home, baseURL!, extension);
  const ori = await chrome!.newPage();
  await installLocalCdn(ori);
  const [link] = (await help(page)).links;
  await ori.goto(`/workspaces/${link.slug}?mode=details`);
  const enter = ori.locator('[data-interior="downloads"] [data-interior-action="open"]');
  await enter.click();
  await expect(enter).toHaveText('Review inbox');
  await enter.click();
  const mailroom = ori.getByRole('dialog', { name: 'Downloads mailroom' });
  await mailroom.getByRole('button', { name: 'When to help' }).first().click();
  const opening = chrome!.waitForEvent('page', { timeout: 10000 });
  await mailroom.getByRole('button', { name: 'Connect Chrome', exact: true }).click();
  const options = await opening;
  await options.getByRole('button', { name: 'Connect to Ori' }).click();
  await expect(options.getByRole('status')).toContainText('Connected.');
  await expect(mailroom.locator('.dm-chrome')).toContainText('Chrome is connected.', live);
  expect((await help(page)).mode).toBe('manual');
  const { button } = await quickSetup(ori);
  await ori.waitForTimeout(1500);
  await expect(button(OFFER)).toBeHidden();
  await download(home, 'Unannounced.pdf');
  await ori.waitForTimeout(4000);
  expect((await help(page)).notice).toBeUndefined();
  expect((await status(page)).last).toBeUndefined();
});

test('codes that end, codes from elsewhere, and a choice Ori did not make', async ({
  page,
  baseURL
}) => {
  const { extension } = await room(page);
  const headers = { Origin: baseURL! };
  const post = async (path: string, data = {}) =>
    json(await page.request.post(`/api/downloads/browser/${path}`, { data, headers }));
  // Ori sees an extension in this browser, and the tab it opens is only noted.
  await page.addInitScript(origin => {
    const real = window.fetch;
    window.fetch = (input, init) =>
      String(input).startsWith(origin)
        ? Promise.resolve(new Response('here'))
        : real(input as RequestInfo, init);
    (window as any).opened = [];
    window.open = url => ((window as any).opened.push(String(url)), null);
  }, ORIGIN);
  const { card, button } = await addDownloads(page);
  expect(existsSync(extension)).toBe(false);
  const linked = () =>
    page.evaluate(() => (window as any).opened.at(-1)?.split('#')[1].split('.')[1] as string);
  await button(OFFER).click();

  await button(CONNECT).click();
  await expect(button('Open it again')).toBeFocused();
  const cancelled = await linked();
  await button('Cancel pairing').click();
  await expect(card).toContainText('Pairing cancelled. Chrome isn’t connected, and nothing was');
  await expect(button(CONNECT)).toBeFocused();
  expect(await pair(baseURL!, cancelled)).toBeNull();

  // Chrome begins and does not finish.
  await button(CONNECT).click();
  await expect(button('Open it again')).toBeVisible();
  const begun = await talk(baseURL!, 'pair', await linked());
  expect(begun.answer).toBe('pair');
  begun.close!();
  await expect(card).toContainText('Chrome began pairing and didn’t finish.', live);
  await shots(page, '8-unfinished');

  // Another window's code, and it is withdrawn there.
  await button(CONNECT).click();
  await expect(button('Open it again')).toBeVisible();
  await post('pair');
  await expect(card).toContainText('A pairing is already waiting for Chrome.', live);
  await expect(button(CONNECT)).toBeVisible();
  await expect(button('Cancel pairing')).toHaveCount(1);
  await shots(page, '9-another');
  await post('cancel');
  await expect(card).toContainText('The pairing ended. Chrome isn’t connected, and', live);
  await post('pair');
  await expect(card).toContainText('A pairing is already waiting for Chrome.', live);
  await button('Cancel pairing').click();
  await expect(card).toContainText('Pairing cancelled.');

  // Maybe later and closing the card leave a waiting code, which still works
  // as its button said; the view opened again knows it.
  await button(CONNECT).click();
  await expect(button('Open it again')).toBeVisible();
  await button('Maybe later').click();
  await expect(button(OFFER)).toBeVisible();
  await button(OFFER).click();
  await expect(button('Open it again')).toBeVisible();
  expect((await status(page)).pairing).toBe(true);
  expect((await help(page)).mode).toBe('manual');
  await post('cancel');

  // Connected by a code from elsewhere: the card says how the choice stands.
  const { code } = await post('pair');
  expect(await pair(baseURL!, code)).toBeTruthy();
  await expect(card).toContainText('The choice is still “Only when I ask”', live);
  await expect(button(CONNECT)).toBeHidden();
  await shots(page, '10-not-chosen');
  await expect(card.locator('h3')).toHaveText('Chrome and Downloads');
  await post('disconnect');
  await expect(card).toContainText('Chrome isn’t connected.', live);
  await expect(card.locator('h3')).toHaveText('Connect Chrome to Downloads?');

  // A press Ori refused is not still explained when the view is opened again.
  await page.route('**/browser/pair', route =>
    route.fulfill({ status: 409, json: { message: 'Not now.' } })
  );
  await button(CONNECT).click();
  await expect(card).toContainText('Not now.');
  await button('Maybe later').click();
  await button(OFFER).click();
  await expect(button(CONNECT)).toBeVisible();
  await expect(card).not.toContainText('Not now.');
  await page.unroute('**/browser/pair');

  // Chrome used the code and was disconnected before the page asked again.
  await button(CONNECT).click();
  await expect(button('Open it again')).toBeVisible();
  let answers = false;
  await page.route('**/api/downloads/browser', async route => {
    while (!answers) await new Promise(done => setTimeout(done, 50));
    await route.continue();
  });
  expect(await pair(baseURL!, await linked())).toBeTruthy();
  await post('disconnect');
  answers = true;
  await expect(card).toContainText('so “When the browser finishes” waits for it', live);
  await expect(card).not.toContainText('nothing was chosen');
  await page.unroute('**/api/downloads/browser');

  // Ori stops answering: the view says so, and the card withdraws its offer.
  await button('Maybe later').click();
  await expect(button(OFFER)).toBeVisible();
  await page.route('**/api/downloads/browser', route =>
    route.fulfill({ status: 503, json: { message: 'Ori can’t read this now.' } })
  );
  await expect(button(OFFER)).toBeHidden(live);
  await page.unroute('**/api/downloads/browser');
  await expect(button(OFFER)).toBeVisible(live);
});

test('a page Ori will not answer is offered nothing and asks once', async ({ page }) => {
  await room(page);
  let asked = 0;
  await page.route('**/api/downloads/browser', route => {
    asked++;
    return route.fulfill({ status: 403, json: { message: 'Use Downloads on this Mac.' } });
  });
  const { card, button } = await quickSetup(page);
  await button('Set up 3 workspaces').click();
  await button('Maybe later').click();
  await expect(card.locator('h3')).toHaveText('Your team');
  await page.waitForTimeout(6000);
  await expect(button(OFFER)).toBeHidden();
  await expect(button('Explore my map')).toBeVisible();
  expect(asked).toBe(1);
});
