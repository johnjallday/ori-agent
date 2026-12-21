import { test, expect, type Locator, type Page } from '@playwright/test';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chrome, pair, report } from './helpers/downloads-chrome';
import { demoHome, json, requireMailroomDemo } from './helpers/downloads-mailroom';
import { installLocalCdn } from './helpers/offline-cdn';

// "When the browser finishes", on a fresh isolated demo for each test, since
// a pairing belongs to one Ori:
//   ./scripts/e2e-fresh.sh --sandbox-env ORI_MAILROOM_SANDBOX \
//     tests/downloads-browser-completion.spec.ts -- -g 'anchored'
// This test plays Chrome over the extension's own protocol
// (helpers/downloads-chrome.ts). Nothing here waits for a file to settle:
// in this mode only a report brings up help.
requireMailroomDemo();
test.describe.configure({ retries: 0, timeout: 240000 });

const evidence = 'tasks/evidence-downloads-browser-completion';
// The page asks every 5 seconds while Chrome can bring up help.
const live = { timeout: 15000 };
const PAUSED_INBOX = 'Help when the browser finishes is paused: Chrome isn’t connected.';

async function setUp(page: Page, anchored: boolean) {
  page.setDefaultTimeout(20000);
  page.setDefaultNavigationTimeout(90000);
  const home = await demoHome(page);
  const src = join(home, 'Downloads');
  mkdirSync(src, { recursive: true });
  mkdirSync(evidence, { recursive: true });
  const post = async (url: string, data: unknown) => json(await page.request.post(url, { data }));
  const add = (name: string, text = name) => writeFileSync(join(src, name), text, { flag: 'wx' });
  const help = async () => json(await page.request.get('/api/downloads/help'));
  const browser = async () => json(await page.request.get('/api/downloads/browser'));
  await installLocalCdn(page);
  await page.route('**/api/onboarding/status', r =>
    r.fulfill({ json: { completed: true, skipped: true, needs_onboarding: false } })
  );
  // No report may start a model turn.
  const asked: string[] = [];
  page.on('request', r => {
    const { pathname } = new URL(r.url());
    if (pathname === '/api/chat/delegation') return;
    if (r.method() === 'POST' && pathname.startsWith('/api/chat')) asked.push(pathname);
  });
  const room = page.getByRole('dialog', { name: 'Downloads mailroom' });
  let open: () => Promise<void>;
  if (anchored) {
    const { folder } = await post('/api/workspaces', {
      name: 'Downloads desk',
      blank: true,
      anchor_path: src
    });
    await page.goto('/?view=map');
    const sign = page.locator(`.ws-map-tile[data-ws-id="${folder.id}"] [data-mailroom]`);
    open = () => sign.click();
  } else {
    const { folder } = await post('/api/workspaces', { name: 'Post office', blank: true });
    const { directory } = await post(`/api/workspaces/${folder.id}/directories`, {
      path: src,
      name: 'Downloads'
    });
    await page.goto(`/workspaces/${folder.folder_slug}?mode=map`);
    const station = page.locator(`[data-cmd-hq-station="folder:${directory.id}"]:visible`).first();
    open = () => station.press('Enter');
  }
  await expect.poll(async () => (await browser()).available, { timeout: 15000 }).toBe(true);
  const section = room.locator('.dm-chrome');
  const button = (name: string) => section.getByRole('button', { name, exact: true });
  const inbox = async () => {
    if (!(await room.isVisible())) await open();
    await expect(room.getByRole('heading', { name: 'Inbox' })).toBeVisible();
  };
  const whenToHelp = async () => {
    await inbox();
    await room.getByRole('button', { name: 'When to help' }).first().click();
    await expect(section).toBeVisible();
  };
  // Escape steps back one view at a time; from the Inbox it closes the room.
  const close = async () => {
    for (let i = 0; i < 5 && (await room.isVisible()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);
    }
    await expect(room).toBeHidden();
  };
  const choose = async (name: string) => {
    await room.getByRole('radio', { name }).check();
    await room.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(room).toContainText(`Saved: ${name}.`);
  };
  const code = async () => {
    const field = section.getByRole('textbox', { name: 'One-time pairing code' });
    await expect(field).toHaveValue(/^\d+\.[a-f0-9]{64}$/);
    return (await field.inputValue()).split('.')[1];
  };
  const notice = page.getByRole('complementary', { name: 'New downloads' });
  const choice = room.getByRole('radio', { name: 'When the browser finishes' });
  return {
    home,
    src,
    add,
    help,
    browser,
    asked,
    room,
    section,
    button,
    inbox,
    whenToHelp,
    close,
    choose,
    code,
    notice,
    choice
  };
}

test('an anchored Downloads offers help only for what Chrome finished', async ({
  page,
  baseURL
}) => {
  const base = baseURL!;
  const s = await setUp(page, true);
  const { src, add, help, browser, room, section, button, notice, choice } = s;
  const at = (name: string) => join(src, name);
  const shot = (name: string) => page.screenshot({ path: join(evidence, `${name}.png`) });

  await test.step('pairing in “Only when I ask” offers the browser and chooses nothing', async () => {
    await s.whenToHelp();
    await expect(choice).toHaveCount(0);
    await s.choose('Only when I ask');
    await s.whenToHelp();
    await button('Get pairing code').click();
    const key = await pair(base, await s.code());
    expect(key).toBeTruthy();
    await expect(section).toContainText('Chrome is connected.');
    await expect(choice).toBeVisible(live);
    await expect(choice).not.toBeChecked();
    await expect(section).toContainText('turns Chrome’s reports away');
    await room.locator('.dm-modes').evaluate(el => el.scrollIntoView({ block: 'start' }));
    await page.mouse.move(0, 0);
    await shot('1-offered');
    add('Before.pdf');
    expect(await report(base, key!, at('Before.pdf'))).toBe('skip');
    expect((await browser()).last).toBeUndefined();
    expect((await help()).mode).toBe('manual');

    await s.choose('When the browser finishes');
    expect((await help()).mode).toBe('browser');
    await s.whenToHelp();
    await expect(choice).toBeChecked();
    await expect(section).toContainText('offers help with each download Chrome finishes', live);
    await s.close();

    await test.step('two downloads that finish together share one notice', async () => {
      add('Northstar-Invoice-1042.pdf');
      add('Boarding pass.pdf');
      const answers = await Promise.all([
        report(base, key!, at('Northstar-Invoice-1042.pdf')),
        report(base, key!, at('Boarding pass.pdf'))
      ]);
      expect(answers).toEqual(['want', 'want']);
      await expect(notice).toContainText('2 new downloads', live);
      await expect(notice).toContainText('Browser download');
      await shot('2-notice');
      await page.waitForTimeout(3000);
      await expect(notice).toContainText('2 new downloads');
    });

    await test.step('it opens the usual choice and card, and leaving keeps both files', async () => {
      await notice.getByRole('button', { name: /2 new downloads/ }).click();
      await expect(room.locator('.dm-pick')).toHaveCount(2);
      await expect(room.locator('.dm-pick', { hasText: 'Before.pdf' })).toHaveCount(0);
      await shot('3-choice');
      await room.locator('.dm-pick', { hasText: 'Boarding pass.pdf' }).click();
      await expect(room.getByRole('heading', { name: 'Boarding pass.pdf' })).toBeVisible();
      await shot('4-card');
      await room.getByRole('button', { name: '← New downloads' }).click();
      await room.getByRole('button', { name: 'Leave all in Downloads' }).click();
      await expect(room).toBeHidden();
      await expect(notice).toBeHidden();
      for (const name of ['Northstar-Invoice-1042.pdf', 'Boarding pass.pdf'])
        expect(existsSync(at(name))).toBe(true);
    });

    await test.step('a copy, a repeat, an outside file and a file gone before its turn add nothing', async () => {
      add('Copied by hand.pdf');
      mkdirSync(join(s.home, 'Elsewhere'), { recursive: true });
      writeFileSync(join(s.home, 'Elsewhere', 'Outside.pdf'), 'x');
      expect(await report(base, key!, join(s.home, 'Elsewhere', 'Outside.pdf'))).toBe('want');
      expect(await report(base, key!, at('Boarding pass.pdf'))).toBe('want');
      add('Gone.pdf');
      expect(await report(base, key!, at('Gone.pdf'))).toBe('want');
      rmSync(at('Gone.pdf'));
      await page.waitForTimeout(7000);
      await expect(notice).toBeHidden();
      expect((await help()).notice).toBeUndefined();
    });

    await test.step('Disconnect pauses it and says why, with nothing watching instead', async () => {
      await s.whenToHelp();
      await button('Disconnect').click();
      await expect(section).toContainText('Disconnected.');
      await expect(choice).toBeDisabled(live);
      await expect(choice).toBeChecked();
      await expect(room).toContainText('Paused: Chrome isn’t connected.');
      await room.locator('.dm-modes').evaluate(el => el.scrollIntoView({ block: 'start' }));
      await page.mouse.move(0, 0);
      await shot('5-paused-choice');
      // Saving the paused choice as it is changes nothing and refuses nothing.
      await room.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(room).toContainText('Still “When the browser finishes”.');
      await expect(room).not.toContainText('Connect Chrome to Downloads first');
      await expect(room.locator('.dm-paused')).toContainText(PAUSED_INBOX, live);
      await shot('6-paused-inbox');
      const paused = await help();
      expect([paused.mode, paused.browser]).toEqual(['browser', 'disconnected']);
      add('While paused.pdf');
      await s.close();
      await page.waitForTimeout(6000);
      await expect(notice).toBeHidden();
    });
  });

  await test.step('paired again and back on “Only when I ask”, Chrome is turned away', async () => {
    await s.whenToHelp();
    await button('Get pairing code').click();
    const key = await pair(base, await s.code());
    await expect(section).toContainText('Chrome is connected.');
    await expect(choice).toBeEnabled(live);
    await s.choose('Only when I ask');
    add('After manual.pdf');
    expect(await report(base, key!, at('After manual.pdf'))).toBe('skip');
    expect((await browser()).last).toBeUndefined();
    await s.close();
    await page.waitForTimeout(4000);
    await expect(notice).toBeHidden();
  });
  expect(s.asked).toEqual([]);
});

test('a linked Downloads, by keyboard, on any screen', async ({ page, baseURL }) => {
  const base = baseURL!;
  const s = await setUp(page, false);
  const { src, add, room, section, button, notice, choice } = s;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const tabTo = async (target: Locator) => {
    for (let i = 0; i < 100; i++) {
      if (await target.evaluate(el => el === document.activeElement)) return;
      await page.keyboard.press('Tab');
    }
    throw new Error('Tab never reached the control');
  };
  const matrix = async (name: string, box: Locator) => {
    for (const [size, width, height] of [
      ['wide', 1440, 900],
      ['narrow', 390, 844]
    ] as const)
      for (const theme of ['light', 'dark']) {
        await page.setViewportSize({ width, height });
        await page.evaluate(t => document.documentElement.setAttribute('data-bs-theme', t), theme);
        const bounds = (await box.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(0);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
        await page.screenshot({ path: join(evidence, `${name}-${size}-${theme}.png`) });
      }
    await page.setViewportSize({ width: 1280, height: 800 });
  };

  await s.whenToHelp();
  await tabTo(button('Get pairing code'));
  await page.keyboard.press('Enter');
  const key = await pair(base, await s.code());
  await expect(section).toContainText('Chrome is connected.');
  await expect(choice).toBeVisible(live);
  await choice.focus();
  await page.keyboard.press('Space');
  await expect(choice).toBeChecked();
  await tabTo(room.getByRole('button', { name: 'Save', exact: true }));
  await page.keyboard.press('Enter');
  await expect(room).toContainText('Saved: When the browser finishes.');
  await s.whenToHelp();
  await choice.scrollIntoViewIfNeeded();
  await matrix('7-choice', room.locator('.dm-modes'));
  expect(await room.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  await s.close();

  add('Boarding pass.pdf');
  expect(await report(base, key!, join(src, 'Boarding pass.pdf'))).toBe('want');
  await expect(notice).toContainText('Boarding pass.pdf', live);
  await expect(notice).toContainText('Browser download');
  await matrix('8-notice', notice);
  await tabTo(notice.locator('.dl-notice-open'));
  await page.keyboard.press('Enter');
  await expect(room.getByRole('heading', { name: 'Boarding pass.pdf' })).toBeVisible();
  await s.close();

  // Chrome's own Disconnect: the open Inbox says so by itself.
  await s.inbox();
  const revoked = await chrome(base, 'revoke', key!);
  expect(revoked.answer).toBe('revoked');
  await expect(room.locator('.dm-paused')).toContainText(PAUSED_INBOX, { timeout: 40000 });
  await expect(notice).toBeHidden();
  await matrix('9-paused-inbox', room.locator('.dm-paused'));
  expect(s.asked).toEqual([]);
});
